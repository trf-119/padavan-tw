/*
 * padavan-tw：没有委派前缀时自动 NAT66（nvram ip6_nat66_auto，默认开）
 *
 * 二级路由器常见的情况：WAN 从上一层拿得到全球 IPv6（SLAAC），但上一层只有一段 /64、没有前缀可以再分
 * （例如 HiNet 只给主路由 /64），DHCPv6-PD 要不到前缀，局域网就没有 IPv6。
 * 这时在 br0 加一段 ULA（fdXX:XXXX:XXXX::/64，由 br0 的 MAC 算出，每台固定），
 * dnsmasq（constructor:br0）会自动用 RA 广播；再用 ip6tables MASQUERADE 经 WAN 的地址出去。
 *
 * 由 watchdog 每轮（约 10 秒）调用 tw_nat66_check()：
 * - 激活条件：路由器模式、IPv6 是原生 DHCPv6、LAN 前缀设自动、WAN 有全球 IPv6 地址、
 *   br0 连续 6 轮（约 60 秒）没有全球前缀
 * - 解除条件：开关关掉、拿到真正的前缀、WAN 没有全球 IPv6、模式改变
 * - 激活期间每 6 轮确认地址与规则还在；防火墙重启时 firewall_ex.c 的 ip6t_nat_rules() 会照 ip6_nat66_state 直接写回规则
 * 状态写在暂存 nvram ip6_nat66_state（空白＝没用；有值＝局域网用的 ULA 前缀），给后台显示
 *
 * 限制：手机、电脑依 RFC 6724，ULA 地址连外网时通常优先用 IPv4，NAT66 主要让「只有 IPv6」的服务连得到
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <net/ethernet.h>
#include <net/if.h>
#include <arpa/inet.h>

#include "rc.h"

#if defined (USE_IPV6)

#define NAT66_GRACE_TICKS	6
#define NAT66_REFRESH_TICKS	6

static int nat66_on = 0;
static int nat66_noprefix = 0;
static int nat66_refresh = 0;
static char nat66_ula[48];	/* "fdxx:xxxx:xxxx::" */
static char nat66_wan[IFNAMSIZ + 1];

/* 接口上有没有全球地址：want_ula＝0 只算非 ULA 的全球地址；1 只算 ULA */
static int
if_has_global6(const char *ifname, int want_ula)
{
	FILE *fp = fopen("/proc/net/if_inet6", "r");
	char addr[40], dev[IFNAMSIZ + 1];
	unsigned int idx, plen, scope, flags;
	int found = 0;

	if (!fp)
		return 0;
	while (fscanf(fp, "%32s %x %x %x %x %16s", addr, &idx, &plen, &scope, &flags, dev) == 6) {
		int is_ula;

		if (strcmp(dev, ifname) != 0 || scope != 0)	/* 0＝global */
			continue;
		is_ula = (addr[0] == 'f' && (addr[1] == 'c' || addr[1] == 'd'));
		if (is_ula == want_ula) {
			found = 1;
			break;
		}
	}
	fclose(fp);
	return found;
}

static int
nat66_wanted(char *wan_if, size_t wan_len)
{
	char *ifn;

	if (nvram_match("ip6_nat66_auto", "0"))
		return 0;
	if (get_ap_mode())
		return 0;
	if (get_ipv6_type() != IPV6_NATIVE_DHCP6)
		return 0;
	if (!nvram_match("ip6_lan_auto", "1"))
		return 0;

	ifn = get_wan_unit_value(0, "ifname6");
	if (!ifn || !*ifn || !is_interface_exist(ifn))
		return 0;
	if (!if_has_global6(ifn, 0))
		return 0;
	snprintf(wan_if, wan_len, "%s", ifn);
	return 1;
}

static void
nat66_rule(const char *op)
{
	doSystem("ip6tables -t nat %s POSTROUTING -s %s/64 -o %s -j MASQUERADE 2>/dev/null",
		op, nat66_ula, nat66_wan);
}

static void
nat66_ensure(void)
{
	if (!if_has_global6(IFNAME_BR, 1))
		doSystem("ip -6 addr add %s1/64 dev %s 2>/dev/null", nat66_ula, IFNAME_BR);
	doSystem("ip6tables -t nat -C POSTROUTING -s %s/64 -o %s -j MASQUERADE 2>/dev/null || "
		 "ip6tables -t nat -A POSTROUTING -s %s/64 -o %s -j MASQUERADE",
		nat66_ula, nat66_wan, nat66_ula, nat66_wan);
}

/* 每台固定的局域网 ULA 前缀 "fdXX:XXXX:XXXX::"：RFC 4193 的 fd＋40 比特全域 ID，这里用 br0 MAC 的后 5 个字节。
 * NAT66 与黑潮 DNS 积极劫持共用同一段（路由器自己是 ::1） */
void
tw_lan_ula(char *buf, size_t len)
{
	unsigned char ea[ETHER_ADDR_LEN];

	if (!ether_atoe(nvram_safe_get("lan_hwaddr"), ea))
		memset(ea, 0x5a, sizeof(ea));
	snprintf(buf, len, "fd%02x:%02x%02x:%02x%02x::", ea[1], ea[2], ea[3], ea[4], ea[5]);
}

static void
nat66_enable(const char *wan_if)
{
	char prefix[64];

	tw_lan_ula(nat66_ula, sizeof(nat66_ula));
	snprintf(nat66_wan, sizeof(nat66_wan), "%s", wan_if);

	module_smart_load("ip6table_nat", NULL);
	module_smart_load("ip6t_MASQUERADE", NULL);
	nat66_ensure();

	snprintf(prefix, sizeof(prefix), "%s/64", nat66_ula);
	nvram_set_temp("ip6_nat66_state", prefix);
	nat66_on = 1;
	nat66_refresh = 0;
	logmessage("IPv6", "上一层没有给可分配的前缀，局域网改用 NAT66（%s，经 %s 出去）", prefix, nat66_wan);
}

static void
nat66_disable(const char *why)
{
	/* 不只删记下来的 WAN：WAN 换接口时（例如改成 PPPoE），防火墙重启会照 ip6_nat66_state
	 * 用新的接口写回规则，接着拿到前缀就禁用，只删旧接口会留下一条。这个 ULA 的规则全部删掉 */
	nat66_rule("-D");
	doSystem("ip6tables -t nat -S POSTROUTING 2>/dev/null | grep -F -- '-s %s/64 ' | grep MASQUERADE"
		 " | sed 's/^-A /-D /' | while read r; do ip6tables -t nat $r; done", nat66_ula);
#if defined (APP_KUROSHIO)
	/* 黑潮积极劫持用过这个地址（设备记住的 IPv6 DNS 是它）：留到重启，见 tw_kuro_ula_check() */
	if (nvram_match("kuroshio_ula", ""))
#endif
	doSystem("ip -6 addr del %s1/64 dev %s 2>/dev/null", nat66_ula, IFNAME_BR);
	nvram_set_temp("ip6_nat66_state", "");
	nat66_on = 0;
	logmessage("IPv6", "停止 NAT66（%s）", why);
}

#if defined (APP_KUROSHIO)
/*
 * 黑潮 DNS 积极劫持的 IPv6 部分（照黑潮 OpenWrt：IPv6 导向 ULA，没有 ULA 就创建）：
 * 路由器在 br0 上的 ULA "fdXX:XXXX:XXXX::1/64"（tw_lan_ula），dnsmasq（constructor:br0）会一并用 RA 广播这段前缀，
 * 设备一定连得到；防火墙把 IPv6 的 53 端口 DNAT 到它，RA／DHCPv6 也发它当 DNS（services_ex.c、firewall_ex.c）。
 * 地址可能被 IPv6 重启（flush scope global）拿掉：watchdog 每轮（约 10 秒）经 tw_nat66_check() 补回。
 * 关掉积极劫持时地址留到重启（同 OpenWrt 的 ULA 一直都在）：设备经 DHCPv6／RA 记住的 DNS 就是这个地址，
 * 要等它们下次更新才换掉（Windows 的 DHCPv6 信息最久一天），拿掉的话这段期间它们的 IPv6 DNS 查不到。
 * 留着时 dnsmasq 照常在这个地址回答（不劫持）。暂存 nvram kuroshio_ula＝这次开机加过的地址
 * （调用的有 watchdog 与 rc 的防火墙、DHCP 进程，状态不能放在进程自己的变量）
 */

int
is_kuroshio_hijack6(void)
{
	return (is_kuroshio_hijack() && get_ipv6_type() != IPV6_DISABLED) ? 1 : 0;
}

int
kuroshio_ula6(char *buf, size_t len)
{
	char pfx[48];

	tw_lan_ula(pfx, sizeof(pfx));
	snprintf(buf, len, "%s1", pfx);
	return 1;
}

/* br0 上有没有这个地址（/proc/net/if_inet6 是 32 个十六进位字符） */
static int
br_has_addr6(const char *addr)
{
	struct in6_addr a;
	char want[33], hex[40], dev[IFNAMSIZ + 1];
	unsigned int idx, plen, scope, flags;
	int i, found = 0;
	FILE *fp;

	if (inet_pton(AF_INET6, addr, &a) != 1)
		return 0;
	for (i = 0; i < 16; i++)
		sprintf(want + i * 2, "%02x", a.s6_addr[i]);
	fp = fopen("/proc/net/if_inet6", "r");
	if (!fp)
		return 0;
	while (fscanf(fp, "%32s %x %x %x %x %16s", hex, &idx, &plen, &scope, &flags, dev) == 6) {
		if (strcmp(dev, IFNAME_BR) == 0 && strcmp(hex, want) == 0) {
			found = 1;
			break;
		}
	}
	fclose(fp);
	return found;
}

void
tw_kuro_ula_check(void)
{
	char ula[48];

	if (!is_kuroshio_hijack6())
		return;
	kuroshio_ula6(ula, sizeof(ula));
	if (!br_has_addr6(ula)) {
		doSystem("ip -6 addr add %s/64 dev %s 2>/dev/null", ula, IFNAME_BR);
		logmessage("黑潮DNS", "积极劫持：局域网加上 IPv6 ULA %s（IPv6 的 DNS 导向这个地址）", ula);
	}
	if (!nvram_match("kuroshio_ula", ula))
		nvram_set_temp("kuroshio_ula", ula);
}
#endif

void
tw_nat66_check(void)
{
	char wan_if[IFNAMSIZ + 1];
	int want;

#if defined (APP_KUROSHIO)
	tw_kuro_ula_check();
#endif
	want = nat66_wanted(wan_if, sizeof(wan_if));

	if (nat66_on) {
		if (!want) {
			nat66_disable(nvram_match("ip6_nat66_auto", "0") ? "已关闭自动 NAT66" : "WAN 没有 IPv6 或设置已变更");
			nat66_noprefix = 0;
			return;
		}
		if (if_has_global6(IFNAME_BR, 0)) {
			nat66_disable("已经拿到可分配的前缀");
			nat66_noprefix = 0;
			return;
		}
		if (strcmp(wan_if, nat66_wan) != 0) {
			/* WAN 接口换了（例如 PPPoE 重拨）：规则改到新接口 */
			nat66_rule("-D");
			snprintf(nat66_wan, sizeof(nat66_wan), "%s", wan_if);
			nat66_ensure();
			return;
		}
		if (++nat66_refresh >= NAT66_REFRESH_TICKS) {
			nat66_refresh = 0;
			nat66_ensure();
		}
		return;
	}

	if (!want || if_has_global6(IFNAME_BR, 0)) {
		nat66_noprefix = 0;
		return;
	}
	if (++nat66_noprefix < NAT66_GRACE_TICKS)
		return;
	nat66_enable(wan_if);
}

#else

void
tw_nat66_check(void)
{
}

#endif
