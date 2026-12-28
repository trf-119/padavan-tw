/*
 * padavan-tw：升级时把「还是旧出厂默认值」的设置换成新的默认（每个版本每台只做一次）
 *
 * nvram_restore_defaults() 只补不存在的键，已经存在的旧默认值不会变；有实测证据、而且
 * 不会让用户觉得少了功能的稳定性设置，才放进下面的表。
 * 条件：不是整份回复出厂；升级前的 tw_defaults_ver（没有＝0）比表的版本小才应用，套完写成最新版本。
 * 限制：分不出「用户刻意设成旧值」和「旧默认刚好是这个值」，所以只放证据强的项目，Release 说明要写。
 */
#include <stdio.h>
#include <string.h>

#include "rc.h"

#define TW_DEFAULTS_VER_NOW	6	/* 跟 defaults.c 的 tw_defaults_ver 一致 */

struct tw_mig {
	const char *name;
	const char *old_val;
	const char *new_val;
	const char *why;
};

static const struct tw_mig tw_mig_v1[] = {
	/* 5G Greenfield 关：D3 两晚 15 轮，开着 5 轮 1 次断线、关闭 5 轮 0 次（docs/WIFI-STABILITY.md） */
	{ "wl_HT_OpMode", "1", "0", "5G Greenfield 改成关闭（实测较稳）" },
	/* 2.4G 跟着关：默认 g/n 模式下驱动本来就写 0，只有改成纯 N 时才有差 */
	{ "rt_HT_OpMode", "1", "0", "2.4G Greenfield 改成关闭" },
	{ NULL, NULL, NULL, NULL }
};

static const struct tw_mig tw_mig_v2[] = {
	/* 原本这里把 hw_nat_mode 1→2（只卸载有线，绕开 Wi-Fi 下载卡住）。根本原因找到并修好之后（硬件 NAT 表 4K），
	 * 第 3 版改回 1；这里拿掉，免得从更旧的版本升级时先改成 2 又改回 1 */
	/* 上游留下的 NTP 默认（中国阿里云、HE 的 IPv6 地址）换成台湾国家时间与频率标准实验室 */
	{ "ntp_server0", "ntp1.aliyun.com", DEF_NTP_SERVER0, "NTP 服务器换成台湾的 time.stdtime.gov.tw" },
	{ "ntp_server1", "2001:470:0:50::2", DEF_NTP_SERVER1, "第二台 NTP 服务器换成 tock.stdtime.gov.tw" },
	{ NULL, NULL, NULL, NULL }
};

static const struct tw_mig tw_mig_v3[] = {
	/* 硬件 NAT 改回有线与 Wi-Fi 都卸载：Wi-Fi 下载卡住的根本原因是硬件 NAT 表 16K、交回 CPU 的条目编号只有 12 比特，
	 * 表改成 4K 并锁死后，D3 Wi-Fi 卸载开着 30 分钟 165 次＋25 分钟 294 次下载 0 次卡住（2026-12-01，docs/WIFI-STABILITY.md）。
	 * 默认以性能为准（用户决定）；分不出刻意选 2 和 v2026.12.01 改的，一律改回 1 */
	{ "hw_nat_mode", "2", "1", "硬件 NAT 改回卸载有线与 Wi-Fi（Wi-Fi 下载卡住的根本原因已修正）" },
	/* 2.4G 改成 40 MHz：用户决定（都很壅挤，硬挤还是比较快）。旧默认 20 MHz 一律换掉 */
	{ "rt_HT_BW", "0", "1", "2.4G 带宽改成 40 MHz" },
	{ NULL, NULL, NULL, NULL }
};

static const struct tw_mig tw_mig_v4[] = {
	/* 量延迟／检测连外的目标不绑运营商：换别家运营商时，HiNet DNS 的延迟会包含跨运营商的路径，不代表自己的线路 */
	{ "twq_reflectors", "1.1.1.1 168.95.1.1 101.101.101.101", "gw 1.1.1.1 8.8.8.8 101.101.101.101", "数据包排序量延迟的目标改成运营商网关＋Cloudflare＋Google＋TWNIC" },
	{ "di_addr0", "168.95.1.1", "1.1.1.1", "连外检测的第一个目标改成 Cloudflare 1.1.1.1" },
	{ NULL, NULL, NULL, NULL }
};

static const struct tw_mig tw_mig_v5[] = {
	/* 从上游 Padavan 升级上来的机器，连外检测还是上游的中国大陆目标（114DNS、腾讯 14.17.42.40:80），
	 * padavan-tw 创建时改了出厂默认却没有迁移；换成跟出厂默认一样（第 2 个的连接端口在下面一起改成 53） */
	{ "di_addr0", "114.114.114.114", "1.1.1.1", "连外检测的第一个目标从 114DNS 改成 Cloudflare 1.1.1.1" },
	{ "di_addr2", "14.17.42.40", "101.101.101.101", "连外检测的第三个目标从腾讯改成 TWNIC 101.101.101.101" },
	{ NULL, NULL, NULL, NULL }
};

static const struct tw_mig tw_mig_v6[] = {
	/* 从别的 Padavan 刷过来会沿用简体接口（2026-12-23 小米 Mini 遇到）；要用简体的，换一次之后可以再选回来 */
	{ "preferred_lang", "CN", "TW", "后台语言从简体中文改成繁体中文" },
	{ NULL, NULL, NULL, NULL }
};

static const struct {
	int ver;
	const struct tw_mig *tab;
} tw_mig_all[] = {
	{ 1, tw_mig_v1 },
	{ 2, tw_mig_v2 },
	{ 3, tw_mig_v3 },
	{ 4, tw_mig_v4 },
	{ 5, tw_mig_v5 },
	{ 6, tw_mig_v6 },
};

/* 这时 syslogd 还没启动，先记下来，start_logger() 之后由 tw_migrate_log() 写进系统记录 */
static const struct tw_mig *g_done[16];
static int g_ndone;

/* old_ver：升级前的 tw_defaults_ver（没有＝0；整份回复出厂时传最新版本、什么都不做）
 * 回程改了几项（有改就要 commit） */
int
tw_migrate_defaults(int old_ver)
{
	const struct tw_mig *m;
	char buf[8];
	int i, n = 0;

	if (old_ver >= TW_DEFAULTS_VER_NOW)
		return 0;
	for (i = 0; i < (int)(sizeof(tw_mig_all) / sizeof(tw_mig_all[0])); i++) {
		if (old_ver >= tw_mig_all[i].ver)
			continue;
		for (m = tw_mig_all[i].tab; m->name; m++) {
			if (!nvram_match((char *)m->name, (char *)m->old_val))
				continue;
			nvram_set(m->name, m->new_val);
			if (g_ndone < (int)(sizeof(g_done) / sizeof(g_done[0])))
				g_done[g_ndone++] = m;
			n++;
		}
	}
	/* 第 5 版：腾讯那个目标用的是 80 端口，换成 TWNIC 之后要改回 DNS 的 53（TWNIC 没有开 80） */
	if (old_ver < 5 && nvram_match("di_addr2", "101.101.101.101") && nvram_match("di_port2", "80")) {
		nvram_set("di_port2", "53");
		n++;
	}
	snprintf(buf, sizeof(buf), "%d", TW_DEFAULTS_VER_NOW);
	nvram_set("tw_defaults_ver", buf);
	return n + 1;	/* 版本号也改了，要存进 Flash */
}

/*
 * padavan-tw：锁定的稳定性设置（2026-12-01 用户决定）。每次开机都应用，后台不给改；
 * 用 SSH 或还原旧设置档改掉的，下次开机改回来。读设置的程序也直接用锁定值（ralink.c、tw_wdt.c、net.c），
 * 所以开机前就算被改掉也不会生效。
 */
static const struct {
	const char *name;
	const char *val;
	const char *why;
} tw_lock_tab[] = {
	/* D3 两晚 15 轮：5G 开 Greenfield 5 轮 1 次断线、关闭 5 轮 0 次（docs/WIFI-STABILITY.md） */
	{ "wl_HT_OpMode", "0", "5G Greenfield 锁定关闭" },
	{ "rt_HT_OpMode", "0", "2.4G Greenfield 锁定关闭" },
	/* 系统卡死 60 秒自动重启（tw_wdt.c）；刷机时由刷机流程自己停 */
	{ "watchdog_cpu", "1", "硬件看门狗锁定打开" },
	{ NULL, NULL, NULL }
};

static char g_lockmsg[8][128];
static int g_nlock;

static void
tw_lock_note(const char *why, const char *name, const char *old_val, const char *new_val)
{
	if (g_nlock < (int)(sizeof(g_lockmsg) / sizeof(g_lockmsg[0])))
		snprintf(g_lockmsg[g_nlock++], sizeof(g_lockmsg[0]), "%s（%s %s→%s）", why, name, old_val, new_val);
}

/* 回程改了几项（有改就要 commit） */
int
tw_lock_apply(void)
{
	char buf[16];
	const char *v;
	int i, n = 0;

	for (i = 0; tw_lock_tab[i].name; i++) {
		if (nvram_match((char *)tw_lock_tab[i].name, (char *)tw_lock_tab[i].val))
			continue;
		v = nvram_safe_get((char *)tw_lock_tab[i].name);
		tw_lock_note(tw_lock_tab[i].why, tw_lock_tab[i].name, (*v) ? v : "（空）", tw_lock_tab[i].val);
		nvram_set(tw_lock_tab[i].name, tw_lock_tab[i].val);
		n++;
	}
	/* 连接追踪上限：只能调高。压测时表满了会整台卡住（v2026.11.27 的负载保护） */
	if (nvram_get_int("nf_max_conn") < TW_NF_CONN_MIN) {
		v = nvram_safe_get("nf_max_conn");
		snprintf(buf, sizeof(buf), "%d", TW_NF_CONN_MIN);
		tw_lock_note("连接追踪上限不得低于出厂值", "nf_max_conn", (*v) ? v : "（空）", buf);
		nvram_set("nf_max_conn", buf);
		n++;
	}
	return n;
}

void
tw_migrate_log(void)
{
	int i;

	for (i = 0; i < g_ndone; i++)
		logmessage("padavan-tw", "升级：%s（%s %s→%s）", (char *)g_done[i]->why, (char *)g_done[i]->name,
			(char *)g_done[i]->old_val, (char *)g_done[i]->new_val);
	g_ndone = 0;
	for (i = 0; i < g_nlock; i++)
		logmessage("padavan-tw", "锁定：%s", g_lockmsg[i]);
	g_nlock = 0;
}
