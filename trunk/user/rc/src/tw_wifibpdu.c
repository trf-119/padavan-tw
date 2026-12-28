/*
 * padavan-tw：Wi-Fi BPDU 挡法（第二层保险）与触发纪录
 *
 * 背景：2026-11-18 D3 的 2.4G 被 STP 封锁约 50 秒（「卡住再恢复」）。根因是硬件 NAT 的残留标记，
 * 让有线端口送出的 BPDU 变成「ra0 收到」（内核 d333736 已修，见 docs/WIFI-STABILITY.md）。
 * 这里保留 Wi-Fi 接口的 BPDU 挡法当第二层保险，并把每一次拦截的原因与当下状态记下来；
 * 目标是收集到足够数据、把剩下的原因都修掉之后，拿掉这个挡法。
 *
 * nvram tw_wifi_bpdu（STP 开着才有作用；WDS、ApCli 不在范围内）：
 *   0＝不挡（标准 STP）
 *   1＝只挡收进来的并记录（BPDU 照常从 Wi-Fi 送出，可以观察 Wi-Fi 送出后被送回的情况）
 *   2＝收送都挡，收进来的记录（默认）
 *
 * 触发来源（watchdog 约每 30 秒检查一次，只读计数，不常驻抓数据包）：
 *   1. Wi-Fi 接口收到 BPDU：ebtables INPUT 规则的计数增加；内核日志有 TW-BPDU 前缀（含来源 MAC）
 *   2. 硬件 NAT 保险：/sys/module/hw_nat/parameters/tw_bogus_pingpong 增加（内核日志 HNAT: drop non-IP）
 * 有增加就运行 /sbin/tw-bpdu-snap，收集信息写进 /etc/storage/tw-diag/bpdu-events.log
 * 一次检查收到 10 个以上（可能有桥接设备一直送、或真的循环）：照样挡，但暂停逐笔记录 1 小时，避免洗版
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <net/if.h>

#include "rc.h"

#define TWB_BGA		"01:80:c2:00:00:00"
#define TWB_LOG_OPT	"--log-level notice --log-prefix TW-BPDU "
#define TWB_NOLOG_FLAG	"/tmp/tw-bpdu-nolog"
#define TWB_GUARD_FILE	"/sys/module/hw_nat/parameters/tw_bogus_pingpong"
#define TWB_CHECK_TICKS	3	/* watchdog 约 10 秒一轮 → 约 30 秒检查一次 */
#define TWB_FLOOD	10	/* 一次检查收到这么多就暂停逐笔记录 */
#define TWB_MUTE_CHECKS	120	/* 120 次 × 30 秒＝约 1 小时 */

/* ---------- STP 计时与急速连接 ----------
 * 原本 STP 开着时，连接端口激活到转送要 2 × forward_delay（15 秒）＝30 秒；Wi-Fi 每次重启（每日换频道、
 * 改 Wi-Fi 设置、驱动自己重启）那个频段就 30 秒不通，设备在这段时间连上会拿不到 DHCP
 * （Windows 会显示「没有互联网」好几分钟）。
 * - 计时缩短：hello 2、max_age 6、forward_delay 4 秒（802.1D：2×(4−1) ≥ 6、6 ≥ 2×(2+1)），30 秒 → 8 秒；
 *   家用网络只有一两层，短计时没问题，有线端口照常有循环保护
 * - 急速连接（nvram tw_wifi_fast，默认 1）：Wi-Fi AP 接口一激活就转送（内核 br_stp.c 的 br_tw_fast_port()）。
 *   只在 Wi-Fi BPDU 挡法有开时才开（Wi-Fi 本来就不参与 STP）
 * - 个别退回（只记在内存，重启就忘，遇到再说）：某个 Wi-Fi 接口收到「外部设备」的 BPDU
 *   （环境中有会送 BPDU 的桥接设备，真的可能成环）→ 只把那个接口改回标准 STP：放行它的 BPDU，
 *   让 STP 真的看得到循环，激活时等 8 秒（brport/tw_slow）；其他接口照样急速。
 *   来源是本机接口的 MAC（D3 内部回送，固件问题）不算冲突，不降级，只记录。
 *   判断与处理在 /sbin/tw-bpdu-snap，清单在 TWB_CONFLICT（每行：接口 来源MAC 时间） */
#define TWB_BR_SYS	"/sys/class/net/" IFNAME_BR "/bridge/"
#define TWB_CONFLICT	"/tmp/tw-bpdu-conflict"

static void
twb_write_int(const char *path, int val)
{
	FILE *fp = fopen(path, "w");

	if (fp) {
		fprintf(fp, "%d\n", val);
		fclose(fp);
	}
}

static int
tw_wifi_fast_wanted(void)
{
	return !nvram_match("tw_wifi_fast", "0") && !nvram_match("lan_stp", "0") &&
	       tw_wifi_bpdu_mode() != 0;
}

/* STP 打开后调用（net_lan.c、services.c 原本 br_set_fd(IFNAME_BR, 15) 的位置） */
void
tw_stp_timers(void)
{
	twb_write_int(TWB_BR_SYS "hello_time", 200);
	twb_write_int(TWB_BR_SYS "max_age", 600);
	twb_write_int(TWB_BR_SYS "forward_delay", 400);
	twb_write_int(TWB_BR_SYS "tw_wifi_fast", tw_wifi_fast_wanted());
}

/* 读冲突清单，对每个接口调用 fn（接口名称只收英数字，避免拼进指令出事） */
static void
twb_for_conflicts(void (*fn)(const char *ifname))
{
	FILE *fp = fopen(TWB_CONFLICT, "r");
	char line[128], ifn[IFNAMSIZ + 1];

	if (!fp)
		return;
	while (fgets(line, sizeof(line), fp)) {
		const char *c;
		int ok = 1;

		if (sscanf(line, "%16s", ifn) != 1)
			continue;
		for (c = ifn; *c; c++)
			if (!((*c >= 'a' && *c <= 'z') || (*c >= '0' && *c <= '9')))
				ok = 0;
		if (ok)
			fn(ifn);
	}
	fclose(fp);
}

static void
twb_allow_bpdu(const char *ifn)
{
	doSystem("ebtables -A INPUT -i %s -d %s -j ACCEPT", ifn, TWB_BGA);
	doSystem("ebtables -A OUTPUT -o %s -d %s -j ACCEPT", ifn, TWB_BGA);
}

static void
twb_set_slow(const char *ifn)
{
	char path[80];

	snprintf(path, sizeof(path), "/sys/class/net/%s/brport/tw_slow", ifn);
	if (access(path, F_OK) == 0)
		twb_write_int(path, 1);
}

static int twb_tick = 0;
static int twb_mute = 0;
static unsigned long twb_prev_in = 0;
static unsigned long twb_prev_guard = 0;

int
tw_wifi_bpdu_mode(void)
{
	char *v = nvram_safe_get("tw_wifi_bpdu");
	int m;

	if (!*v)
		return 2;
	m = atoi(v);
	return (m < 0 || m > 2) ? 2 : m;
}

/* restart_guest_lan_isolation() 清空 ebtables 后调用 */
void
tw_wifi_bpdu_rules(void)
{
	int with_log = (access(TWB_NOLOG_FLAG, F_OK) != 0);

	twb_for_conflicts(twb_allow_bpdu);	/* 个别退回的接口照标准 STP（规则要在挡法前面） */
	if (with_log)
		module_smart_load("ebt_log", NULL);
	doSystem("ebtables -A INPUT -i ra+ -d %s %s-j DROP", TWB_BGA, with_log ? TWB_LOG_OPT : "");
	if (tw_wifi_bpdu_mode() == 2)
		doSystem("ebtables -A OUTPUT -o ra+ -d %s -j DROP", TWB_BGA);
}

/* 读 INPUT 规则的数据包计数；logged＝规则有没有带记录 */
static int
twb_read_input(unsigned long *pcnt, int *logged)
{
	FILE *fp;
	char line[256];
	int found = 0;

	fp = popen("ebtables -L INPUT --Lc 2>/dev/null", "r");
	if (!fp)
		return 0;
	while (fgets(line, sizeof(line), fp)) {
		char *p;

		if (!strstr(line, "-i ra+"))
			continue;
		p = strstr(line, "pcnt = ");
		if (!p)
			continue;
		*pcnt = strtoul(p + 7, NULL, 10);
		*logged = (strstr(line, "--log-prefix") != NULL);
		found = 1;
		break;
	}
	pclose(fp);
	return found;
}

static unsigned long
twb_read_guard(void)
{
	FILE *fp = fopen(TWB_GUARD_FILE, "r");
	unsigned long v = 0;

	if (fp) {
		if (fscanf(fp, "%lu", &v) != 1)
			v = 0;
		fclose(fp);
	}
	return v;
}

/* 换成有记录／没记录的 INPUT 规则（挡法不变） */
static void
twb_swap_input(int to_log)
{
	doSystem("ebtables -D INPUT -i ra+ -d %s %s-j DROP", TWB_BGA, to_log ? "" : TWB_LOG_OPT);
	if (to_log)
		module_smart_load("ebt_log", NULL);
	/* 加在最后：个别退回接口的放行规则要留在前面 */
	doSystem("ebtables -A INPUT -i ra+ -d %s %s-j DROP", TWB_BGA, to_log ? TWB_LOG_OPT : "");
}

void
tw_wifi_bpdu_check(void)
{
	unsigned long in = 0, guard, d_in = 0, d_guard;
	int has_in = 0, logged = 0;

	if (++twb_tick < TWB_CHECK_TICKS)
		return;
	twb_tick = 0;

	if (!nvram_match("lan_stp", "0") && tw_wifi_bpdu_mode() != 0 && is_module_loaded("ebtable_filter"))
		has_in = twb_read_input(&in, &logged);

	if (has_in) {
		if (in < twb_prev_in)	/* 规则重建（Wi-Fi 重启等），计数从 0 开始 */
			twb_prev_in = 0;
		d_in = in - twb_prev_in;
		twb_prev_in = in;
	} else
		twb_prev_in = 0;

	guard = twb_read_guard();
	if (guard < twb_prev_guard)	/* hw_nat 重新加载 */
		twb_prev_guard = 0;
	d_guard = guard - twb_prev_guard;
	twb_prev_guard = guard;

	twb_for_conflicts(twb_set_slow);	/* Wi-Fi 接口重建（驱动重载）后旗标会不见，每次补上 */
	if (d_in || d_guard)
		doSystem("/sbin/tw-bpdu-snap %lu %lu %lu %lu &", d_in, in, d_guard, guard);

	/* 洗版保护 */
	if (twb_mute > 0) {
		if (--twb_mute == 0) {
			unlink(TWB_NOLOG_FLAG);
			if (has_in && !logged)
				twb_swap_input(1);
			logmessage("Wi-Fi BPDU", "恢复逐笔记录 Wi-Fi 收到的 BPDU");
		}
	} else if (has_in && logged && d_in >= TWB_FLOOD) {
		FILE *fp = fopen(TWB_NOLOG_FLAG, "w");

		if (fp)
			fclose(fp);
		twb_swap_input(0);
		twb_mute = TWB_MUTE_CHECKS;
		logmessage("Wi-Fi BPDU", "30 秒内 Wi-Fi 收到 %lu 个 BPDU（可能有桥接设备或真的循环），照样挡，暂停逐笔记录 1 小时", d_in);
	}
}
