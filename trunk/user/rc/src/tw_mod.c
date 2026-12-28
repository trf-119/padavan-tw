/*
 * padavan-tw：运营商 MOD 机顶盒自动设置（tw_mod_auto）
 *
 * 运营商光纤宽带的上网（PPPoE）和 MOD 走同一条线；MOD 机顶盒要直接向运营商获取地址，
 * 所以要把它接的 LAN 口在交换机上桥接到 WAN（wan_stb_x）。用户通常不知道接在哪个网口（机身没有标号），
 * 这里让路由器自己处理：
 *   1. 认出机顶盒：监听局域网（br0）的 DHCP 要地址数据包；Vendor Class（option 60）以「CHT-」开头的就是 MOD 机顶盒
 *      （2026-11-20 实测 CHT-VSM-505）。记下它的 MAC（nvram tw_mod_mac，最多 4 台）
 *   2. 找孔：查交换机的 MAC 表（switch dump），看那个 MAC 在哪个 LAN 口——机顶盒一直在发数据包（就算只是找网关），
 *      交换机一定记得它在哪，不用等它重新要地址
 *   3. 每 30 秒追踪记得的机顶盒：
 *      - 还没有 MOD 孔、看到它在某个孔（例如路由器重启、机顶盒没重启）→ 设成 MOD 孔
 *      - 它换到别的孔 → MOD 孔跟着搬
 *      - MOD 孔上出现别的设备、机顶盒 10 分钟以上没出现在那个网口 → 取消 MOD 孔
 *        （机顶盒只是关机、孔上没有别的设备就不动）
 *      - 那个网口上还有别的设备（机顶盒接在另一台 AP、分享器或交换机后面）→ 不设。设了会把整条线接到 WAN，
 *        后面的 AP 和设备全部离开局域网（2026-12-25 用小米 Mini 接在 CR6608 后面时发现）
 *      每个动作要连续两次（间隔 30 秒）看到才做，做完冷却 2 分钟；每次都写系统记录
 *   4. 5.10 的 MT7621 机型（有 /usr/bin/tw-modbr）改用「只转送机顶盒」：不用把整个孔改成 MOD 专用，
 *      认出机顶盒之后，路由器只把它的数据包桥接到 WAN。插哪个网口、接在交换机或另一台 AP 后面都可以，外线也不用重连。
 *      已经设好 MOD 专用网口、机顶盒也在那个网口上的不动；它换了孔、或专用网口改接别的设备，才取消专用网口改成这个做法。
 *      有设 WAN VLAN（vlan_filter）时不用，照旧走专用网口
 * 用户在后台手动改成「没有接 MOD」时，后台会清掉记得的机顶盒（不再自动设回来）。AP 模式不动作。
 * 交换机端口号与 LAN 口的对应依机型（内核设置 CONFIG_RAETH_ESW_PORT_LANn，cflags.mk 传进来）。
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>
#include <unistd.h>
#include <fcntl.h>
#include <errno.h>
#include <syslog.h>
#include <sys/socket.h>
#include <sys/ioctl.h>
#include <net/if.h>
#include <arpa/inet.h>
#include <netinet/in.h>
#include <linux/filter.h>

#include "rc.h"
#include "switch.h"

#if defined (USE_MTK_GSW)

#if defined (TW_ESW_PORT_LAN1) && defined (TW_ESW_PORT_LAN2) && defined (TW_ESW_PORT_LAN3) && defined (TW_ESW_PORT_LAN4)
#define TWMOD_ARL	1
#endif

#define TWMOD_SOFT_BIN	"/usr/bin/tw-modbr"
#define TWMOD_PORTS	4		/* wan_stb_x 1～4 对应 LAN1～LAN4 */
#define TWMOD_MAXMAC	4
#define TWMOD_ABSENT	600		/* MOD 孔上有别的设备、机顶盒这么久没出现就取消 */
#define TWMOD_COOL	120		/* 改过交换机之后这段时间不再动作（MAC 表要时间更新） */
#define TWMOD_STALE	15		/* 机顶盒同时在两个孔时，比最新的旧 30 秒以上的就是更换网口前留下的 */
#define TWMOD_FRESH	89		/* MAC 表的 age 从 149 开始、每 2 秒减 1：大于等于 89 ＝ 2 分钟内出现过 */

static int twmod_fd = -1;
static int twmod_tick;
static time_t twmod_cool_until, twmod_on_mod_at;
static int twmod_pend_act, twmod_pend_port;	/* 等第二次确认的动作 */

static char twmod_soft_key[96];		/* 目前应用的机顶盒与组播设置；空字符串＝没有应用 */

/* 这台能不能「只转送机顶盒」（tw-modbr）。结果不会变，只问一次 */
static int
twmod_soft_ok(void)
{
	static int ok = -1;

	if (ok < 0)
		ok = (access(TWMOD_SOFT_BIN, X_OK) == 0 && system(TWMOD_SOFT_BIN " ok") == 0);
	return ok && nvram_get_int("vlan_filter") != 1;
}

/* on＝1：让转送规则跟记得的机顶盒一致（没变、规则也还在就什么都不做）；on＝0：拿掉 */
static void
twmod_soft_sync(int on)
{
	static int tick;
	char key[96], cmd[160];

	key[0] = 0;
	if (on && *nvram_safe_get("tw_mod_mac"))
		snprintf(key, sizeof(key), "%s|%d|%d", nvram_safe_get("tw_mod_mac"),
			nvram_get_int("mr_enable_x"), nvram_get_int("udpxy_enable_x"));
	if (strcmp(key, twmod_soft_key) == 0) {
		if (!key[0] || ++tick < 6)
			return;
		tick = 0;		/* 每分钟看一次规则还在不在 */
		if (system(TWMOD_SOFT_BIN " check") == 0)
			return;
	}
	tick = 0;
	if (!key[0]) {
		system(TWMOD_SOFT_BIN " off");
		twmod_soft_key[0] = 0;
		nvram_set_temp("tw_mod_soft", "1");
		logmessage("MOD", "%s", "停止转送 MOD 机顶盒");
		return;
	}
	snprintf(cmd, sizeof(cmd), TWMOD_SOFT_BIN " on %s", nvram_safe_get("tw_mod_mac"));
	if (system(cmd) == 0) {
		strcpy(twmod_soft_key, key);
		nvram_set_temp("tw_mod_soft", "2");
		logmessage("MOD", "%s", "开始转送 MOD 机顶盒：插哪个 LAN 口、接在交换机后面都可以");
	} else {
		twmod_soft_key[0] = 0;	/* 10 秒后再试 */
	}
}

static int
twmod_enabled(void)
{
	return nvram_get_int("tw_mod_auto") == 1 && !get_ap_mode();
}

/*
 * 只收送到本机、UDP 目的端口 67（DHCP 服务器）的数据包。
 *
 * 用 AF_INET 的 raw socket，不用 AF_PACKET（2026-12-24 改）：AF_PACKET 绑在 br0、协定 ETH_P_IP 时，
 * 每一个从 br0 进来的 IPv4 数据包都会同时交给这个 socket 和 IP 层。内核交给 IP 层的那份因为「有别人也拿着」
 * 要先拷贝 skb；之后 NAT 要改标头，又得把整个数据包的数据拷贝一份。过滤器把数据包丢掉也省不了这些成本。
 * 小米 Mini（5.10、不加速、有线）实测：有这个 socket 时 83 Mbps／CPU 90～96%，关掉后 91 Mbps（线路上限）／CPU 55～61%；
 * 上传、Wi-Fi 进来的流量、路由器自己收的 DNS 查询都受影响，4.4 与 5.10 都一样（SFE、硬件 NAT 接手的连接不经过这里）。
 * raw socket 只会拿到「送到本机的 UDP」的副本（DHCP 广播与续约都算），转送的数据包完全不经过它。
 * 收到的数据从 IP 标头开始（没有以太网络标头），机顶盒的 MAC 从 DHCP 的 chaddr 取。
 */
static int
twmod_open(void)
{
	/* 从 IP 标头算起：不是分段、目的端口 67 才收 */
	struct sock_filter code[] = {
		{ 0x28, 0, 0, 0x00000006 },	/* ldh [6]：旗标与分段位移 */
		{ 0x45, 4, 0, 0x00001fff },	/* 是分段（位移不为 0）→ 不收 */
		{ 0xb1, 0, 0, 0x00000000 },	/* ldxb 4*([0]&0xf)：IP 标头长度 */
		{ 0x48, 0, 0, 0x00000002 },	/* ldh [x+2]：UDP 目的端口 */
		{ 0x15, 0, 1, 0x00000043 },	/* 67 才收 */
		{ 0x06, 0, 0, 0x00040000 },
		{ 0x06, 0, 0, 0x00000000 },
	};
	struct sock_fprog prog = { sizeof(code) / sizeof(code[0]), code };
	int fd;

	fd = socket(AF_INET, SOCK_RAW, IPPROTO_UDP);
	if (fd < 0)
		return -1;
	if (setsockopt(fd, SOL_SOCKET, SO_ATTACH_FILTER, &prog, sizeof(prog)) < 0 ||
	    setsockopt(fd, SOL_SOCKET, SO_BINDTODEVICE, IFNAME_BR, strlen(IFNAME_BR) + 1) < 0) {
		close(fd);
		return -1;
	}
	fcntl(fd, F_SETFL, fcntl(fd, F_GETFL) | O_NONBLOCK);
	fcntl(fd, F_SETFD, FD_CLOEXEC);
	return fd;
}

static void
twmod_close(void)
{
	if (twmod_fd >= 0)
		close(twmod_fd);
	twmod_fd = -1;
}

/* DHCP DISCOVER／REQUEST 而且 option 60 以 CHT- 开头：回程 1，并带出 MAC 与 Vendor Class。p 从 IP 标头开始 */
static int
twmod_parse(const unsigned char *p, int len, unsigned char *mac, char *vendor, size_t vlen)
{
	int ihl, i, is_req = 0;
	const unsigned char *d, *o, *end;
	char vc[48] = {0};

	if (len < 20 + 8 + 240)
		return 0;
	ihl = (p[0] & 0x0f) * 4;
	if (ihl < 20)
		return 0;
	d = p + ihl + 8;			/* BOOTP */
	end = p + len;
	if (d + 240 > end || d[0] != 1)		/* op = BOOTREQUEST */
		return 0;
	if (d[236] != 0x63 || d[237] != 0x82 || d[238] != 0x53 || d[239] != 0x63)
		return 0;
	for (o = d + 240; o < end && *o != 0xff; ) {
		if (*o == 0) { o++; continue; }
		if (o + 2 > end || o + 2 + o[1] > end)
			break;
		if (o[0] == 53 && o[1] >= 1 && (o[2] == 1 || o[2] == 3))
			is_req = 1;
		if (o[0] == 60) {
			int n = o[1] < (int)sizeof(vc) - 1 ? o[1] : (int)sizeof(vc) - 1;
			memcpy(vc, o + 2, n);
			vc[n] = 0;
		}
		o += 2 + o[1];
	}
	if (!is_req || strncmp(vc, "CHT-", 4) != 0)
		return 0;
	for (i = 0; vc[i]; i++)
		if ((unsigned char)vc[i] < 0x20 || (unsigned char)vc[i] > 0x7e)
			vc[i] = '?';
	memcpy(mac, d + 28, 6);
	snprintf(vendor, vlen, "%s", vc);
	return 1;
}

/* 记得的机顶盒 MAC：nvram tw_mod_mac，小写 12 位十六进位、空白分隔 */
static int
twmod_known(const char *mac12)
{
	char list[64], *p, *save = NULL;

	snprintf(list, sizeof(list), "%s", nvram_safe_get("tw_mod_mac"));
	for (p = strtok_r(list, " ", &save); p; p = strtok_r(NULL, " ", &save))
		if (strcasecmp(p, mac12) == 0)
			return 1;
	return 0;
}

static void
twmod_remember(const char *mac12)
{
	char list[64], out[64], *p, *save = NULL;
	int n = 1;

	if (twmod_known(mac12))
		return;
	snprintf(out, sizeof(out), "%s", mac12);
	snprintf(list, sizeof(list), "%s", nvram_safe_get("tw_mod_mac"));
	for (p = strtok_r(list, " ", &save); p && n < TWMOD_MAXMAC; p = strtok_r(NULL, " ", &save), n++) {
		strncat(out, " ", sizeof(out) - strlen(out) - 1);
		strncat(out, p, sizeof(out) - strlen(out) - 1);
	}
	nvram_set("tw_mod_mac", out);
}

static void
twmod_set(int port, const char *msg)
{
	logmessage("MOD", "%s", msg);
	nvram_set_int("wan_stb_x", port);
	nvram_set_int("wan_stb_iso", 1);
	nvram_set("tw_mod_auto_last", msg);
	nvram_commit();
	notify_rc(RCN_RESTART_SWITCH_VLAN);
	twmod_cool_until = time(NULL) + TWMOD_COOL;
	twmod_on_mod_at = time(NULL);
	twmod_pend_act = 0;
}

#if defined (TWMOD_ARL)
static int twmod_shared_port;	/* 已经提醒过「机顶盒后面还有别的设备」的孔 */

/* 交换机端口号 → LAN 口（1～4），不是 LAN 口回 0 */
static int
twmod_gsw_to_lan(int gsw)
{
	if (gsw == TW_ESW_PORT_LAN1) return 1;
	if (gsw == TW_ESW_PORT_LAN2) return 2;
	if (gsw == TW_ESW_PORT_LAN3) return 3;
	if (gsw == TW_ESW_PORT_LAN4) return 4;
	return 0;
}

/*
 * 读交换机 MAC 表（switch dump）：
 *   *stb_ports：记得的机顶盒出现在哪些 LAN 口（比特 n = LANn）。刚更换网口时旧孔的记录还会留 5 分钟，
 *     只留比较新的那个（差 30 秒以上），不然要等旧的过期才会跟着改；这段时间插进旧孔的电脑会上不了网（2026-12-25 实测）
 *   *shared：2 分钟内有「不是记得的机顶盒」出现过的 LAN 口（比特 n = LANn）；刚拔掉的旧设备过 2 分钟就不算
 *   *other_on：LAN 口 other_port 上有没有「不是记得的机顶盒」的设备；只有一台时 other_mac 是它的 MAC，不只一台时是空字符串
 * 一行的格式：「138:   ---1 ----    0     2  145  58c41e734d7b     -     -」（端口 0～7 各一个字符）
 */
static int
twmod_read_arl(unsigned int *stb_ports, unsigned int *shared, int other_port, int *other_on, char *other_mac)
{
	FILE *fp;
	char line[160], g1[8], g2[8], mac[16], pm[9], *c;
	int fid, vid, age, i, lan, best = 0, stb_age[TWMOD_PORTS + 1] = {0};

	*stb_ports = 0;
	*shared = 0;
	*other_on = 0;
	fp = popen("/sbin/switch dump 2>/dev/null", "r");
	if (!fp)
		return -1;
	while (fgets(line, sizeof(line), fp)) {
		c = strchr(line, ':');
		if (!c || sscanf(c + 1, "%7s %7s %d %d %d %15s", g1, g2, &fid, &vid, &age, mac) != 6)
			continue;
		if (strlen(g1) != 4 || strlen(g2) != 4 || strlen(mac) != 12)
			continue;
		snprintf(pm, sizeof(pm), "%s%s", g1, g2);
		for (i = 0; i < 8; i++) {
			if (pm[i] != '1')
				continue;
			lan = twmod_gsw_to_lan(i);
			if (!lan)
				continue;
			if (twmod_known(mac)) {
				*stb_ports |= 1u << lan;
				if (age > stb_age[lan])
					stb_age[lan] = age;
				if (age > best)
					best = age;
				continue;
			}
			if (age >= TWMOD_FRESH)
				*shared |= 1u << lan;
			if (lan == other_port) {
				if (*other_on == 0 || strcasecmp(other_mac, mac) == 0)
					strcpy(other_mac, mac);
				else
					other_mac[0] = 0;	/* 不只一台 */
				*other_on = 1;
			}
		}
	}
	pclose(fp);
	for (i = 1; i <= TWMOD_PORTS; i++)
		if (stb_age[i] < best - TWMOD_STALE)
			*stb_ports &= ~(1u << i);
	return 0;
}

/* 同一个动作要连续两次（间隔 30 秒）看到才做 */
static int
twmod_confirm(int act, int port)
{
	if (twmod_pend_act == act && twmod_pend_port == port)
		return 1;
	twmod_pend_act = act;
	twmod_pend_port = port;
	return 0;
}

/* 只出现在一个孔：回程孔号；没有或不只一个：0 */
static int
twmod_single(unsigned int ports)
{
	int i, found = 0;

	for (i = 1; i <= TWMOD_PORTS; i++) {
		if (ports & (1u << i)) {
			if (found)
				return 0;
			found = i;
		}
	}
	return found;
}

/* 机顶盒接在 LANn，但同一个孔还有别的设备：不能设成 MOD 孔。提醒一次，更换网口或别的设备离开后才会再提醒 */
static int
twmod_is_shared(int port, unsigned int shared)
{
	char msg[240];

	if (!(shared & (1u << port))) {
		twmod_shared_port = 0;
		return 0;
	}
	twmod_pend_act = 0;
	if (twmod_shared_port != port) {
		twmod_shared_port = port;
		snprintf(msg, sizeof(msg), "MOD 机顶盒接在 LAN%d 后面的另一台 AP、分享器或交换机上，没有自动设置；请把机顶盒直接接到这台的 LAN 口", port);
		logmessage("MOD", "%s", msg);
		nvram_set("tw_mod_auto_last", msg);
	}
	return 1;
}
#endif

/* watchdog 每 10 秒调用一次 */
void
tw_mod_check(void)
{
	unsigned char buf[1600], mac[6];
	char vendor[48], mac12[16];
	int n, cur, soft;
#if defined (TWMOD_ARL)
	char msg[200], other_mac[16] = {0};
	unsigned int ports = 0, shared = 0;
	int other_on = 0, stb;
	time_t now;
#endif

	if (!twmod_enabled()) {
		if (twmod_fd >= 0)
			twmod_close();
		if (twmod_soft_key[0])
			twmod_soft_sync(0);
		return;
	}
	soft = twmod_soft_ok();
	if (!*nvram_safe_get("tw_mod_soft"))
		nvram_set_temp("tw_mod_soft", soft ? "1" : "0");	/* 后台依这个显示：0 不支持、1 支持、2 转送中 */
	cur = nvram_get_int("wan_stb_x");
	if (cur < 0 || cur > TWMOD_PORTS)
		return;		/* 原始页面设了两个以上的孔：不动 */

	/* 1. 听局域网的 DHCP，认出新的机顶盒并记住。已经有 MOD 孔也要听：旧版固件或手动留下的 MOD 孔
	 *    可能不是机顶盒现在接的孔（12/16 CR6608 从旧版 padavan 刷过来，MOD 孔是空着的 LAN3、机顶盒在 LAN1），
	 *    只在没有 MOD 孔时听，就永远认不出来。接在 MOD 孔上的机顶盒直接通到 WAN，它的 DHCP 不会进 br0 */
	{
		if (twmod_fd < 0)
			twmod_fd = twmod_open();
		while (twmod_fd >= 0 && (n = recv(twmod_fd, buf, sizeof(buf), 0)) > 0) {
			if (!twmod_parse(buf, n, mac, vendor, sizeof(vendor)))
				continue;
			snprintf(mac12, sizeof(mac12), "%02x%02x%02x%02x%02x%02x", mac[0], mac[1], mac[2], mac[3], mac[4], mac[5]);
			if (!twmod_known(mac12)) {
				twmod_remember(mac12);
				nvram_commit();
				logmessage("IPTV", "认出运营商 IPTV 机顶盒（%s，%02X:%02X:%02X:%02X:%02X:%02X）%s", vendor,
					mac[0], mac[1], mac[2], mac[3], mac[4], mac[5], soft && cur == 0 ? "" : "，找它接在哪个网口");
				twmod_tick = 2;		/* 下一次就查 MAC 表 */
			}
		}
	}

	/* WAN 孔没插线（例如这台用 LAN 口接在主路由器后面当交换机用）：机顶盒要走的是主路由器，
	 * 在这里设专用网口或转送会把它送进没接线的 WAN。已经在用的不动，WAN 线暂时松脱不会来回切 */
	if (cur == 0 && !nvram_get_int("link_wan") && !twmod_soft_key[0])
		return;

	/* 没有 MOD 专用网口：只转送机顶盒就好。有专用网口时不能同时开（电视组播会从 WAN 再送进局域网） */
	if (soft && cur == 0) {
		twmod_soft_sync(1);
		return;
	}
	if (twmod_soft_key[0])
		twmod_soft_sync(0);

#if defined (TWMOD_ARL)
	/* 2. 每 30 秒查 MAC 表，追踪记得的机顶盒 */
	if ((cur == 0 && !*nvram_safe_get("tw_mod_mac")) || ++twmod_tick < 3)
		return;
	twmod_tick = 0;
	now = time(NULL);
	if (now < twmod_cool_until)
		return;
	if (twmod_read_arl(&ports, &shared, cur, &other_on, other_mac) != 0)
		return;
	/* 已经有 MOD 孔、但还没记住机顶盒（例如手动设的、或旧版固件设的）：孔上只有一台设备就记成机顶盒 */
	if (cur && !*nvram_safe_get("tw_mod_mac")) {
		if (other_on && other_mac[0]) {
			twmod_remember(other_mac);
			nvram_commit();
			logmessage("MOD", "记住 LAN%d（MOD 专用网口）上的机顶盒，之后更换网口、路由器重启会自动跟着", cur);
		}
		return;
	}
	stb = twmod_single(ports);
	if (!twmod_on_mod_at)
		twmod_on_mod_at = now;		/* 开机后先给 10 分钟 */

	if (cur == 0) {
		if (stb && !twmod_is_shared(stb, shared)) {
			if (twmod_confirm(1, stb)) {
				snprintf(msg, sizeof(msg), "MOD 机顶盒接在 LAN%d，自动设为 MOD 专用网口", stb);
				twmod_set(stb, msg);
			}
		} else {
			twmod_pend_act = 0;
		}
		return;
	}

	if (ports & (1u << cur)) {
		twmod_on_mod_at = now;		/* 机顶盒在 MOD 孔上：正常 */
		twmod_pend_act = 0;
		return;
	}
	if (soft && ports) {
		/* 不在专用网口上（换了孔，或接到交换机后面、同时出现在别的孔）：改用只转送机顶盒 */
		if (twmod_confirm(2, 0))
			twmod_set(0, "MOD 机顶盒不在专用网口上，改成只转送机顶盒：插哪个 LAN 口、接在交换机后面都可以");
		return;
	}
	if (stb && stb != cur && !twmod_is_shared(stb, shared)) {
		if (twmod_confirm(2, stb)) {
			snprintf(msg, sizeof(msg), "MOD 机顶盒从 LAN%d 换到 LAN%d，MOD 专用网口跟着改", cur, stb);
			twmod_set(stb, msg);
		}
		return;
	}
	if (other_on && now - twmod_on_mod_at >= TWMOD_ABSENT) {
		if (twmod_confirm(3, cur)) {
			snprintf(msg, sizeof(msg), "LAN%d 接了其他设备、机顶盒超过 10 分钟没出现在这个网口，取消 MOD 专用网口", cur);
			twmod_set(0, msg);
		}
		return;
	}
	twmod_pend_act = 0;
#endif
}

#else

void
tw_mod_check(void)
{
}

#endif
