/*
 * padavan-tw：AP 互助漫游 tw-roamd（设计：docs/ROAM-COOP.md）
 *
 * 每台 AP 各跑一个，彼此在局域网用多播交换信息（TWR2）：
 * - 每 2 秒读自己的 Wi-Fi 设备信号表（驱动的 MAC table）
 * - 每 5 秒在 br0 多播一份报告（239.255.77.77:27330，TTL 1，只在局域网内）：
 *   自己的频段（BSSID、频道、带宽、SSID 哈希、k/v/r）、连着的设备、刚离开的设备
 * - 记录设备换 AP、换频段的时间点；记住 24 小时内连过 5G 的设备
 *
 * 模式（nvram tw_roam_enable）：
 *   1 观察：交换信息、写纪录，算「会怎么建议」，不送任何请求
 *   2 建议：决定层（问 → 比 → 建议 → 看结果）：
 *      11k Beacon Request 请设备量候选 AP → 设备量到的信号明显比较好（连续两次）→
 *      11v BTM 建议换过去（不设 Disassociation Imminent、不带断线计时）→ 15 秒内有没有过去；
 *      不理会就退避 10 分钟 → 1 小时 → 24 小时；每台每天 6 次、每台 AP 每小时 12 次（超过自动退回观察）。
 *      暂时掉到 2.4G 的手机回来后建议回 5G（第 6.3 节）。永远不踢人。
 *   各芯片能做到哪里看 tw_roam_drv.c；驱动不支持的频段自动只观察。
 *
 *   tw-roamd            以背景程序运行（由 watchdog 依 nvram tw_roam_enable 启停，改模式会重新启动）
 *   tw-roamd status     显示目前状态与最近的事件
 *
 * 输出：/tmp/tw-roamd.status（状态，每 5 秒更新）、/tmp/tw-roamd.events（最近 100 次事件）、
 *       /tmp/tw-roamd.neighbors（邻居清单）、/etc/storage/tw-diag/roam.log（决定纪录，循环 32 KB）、
 *       系统记录（换 AP 与建议，有频率限制）
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>
#include <errno.h>
#include <signal.h>
#include <poll.h>
#include <time.h>
#include <stdarg.h>
#include <syslog.h>
#include <sys/socket.h>
#include <sys/ioctl.h>
#include <sys/stat.h>
#include <dirent.h>
#include <fcntl.h>
#include <netinet/in.h>
#include <arpa/inet.h>
#ifdef TWR_TEST
#include <net/if.h>
#include <linux/wireless.h>
#else
/* 跟 rc 的 ralink.c 一样用 wireless-tools 的标头：musl 下 <net/if.h> 与 <linux/wireless.h> 会重复定义 */
#include <iwlib.h>
#endif

#include "rc.h"
#include "tw_roam.h"
#include "tw_sync.h"

#define TWR_GROUP		"239.255.77.77"
#define TWR_PORT		27330
#define TWR_POLL_SEC		2
#define TWR_REPORT_SEC		5
#define TWR_PEER_EXPIRE		20
#define TWR_ROAM_WINDOW		30	/* 设备在别台消失后几秒内出现在这台，算漫游 */
#define TWR_GONE_POLLS		2	/* 连续几次读不到才算离开 */
#define TWR_MAX_LOCAL		128
#define TWR_MAX_PEERS		32
#define TWR_MAX_PEER_CLI	96
#define TWR_MAX_EVENTS		100
#ifndef TWR_TEST
#define TWR_STATUS_FILE		"/tmp/tw-roamd.status"
#define TWR_EVENTS_FILE		"/tmp/tw-roamd.events"
#define TWR_EVAC_REQ		"/tmp/tw-roamd.evacuate"	/* tw-wifi-acs 要重启某个频段前写：内容「2」或「5」 */
#define TWR_EVAC_DONE		"/tmp/tw-roamd.evacuated"	/* 结果：done 送出 N 不支持 N 未送 N */
#define TWR_RETURN_REQ		"/tmp/tw-roamd.return"	/* tw-wifi-acs 换好频道后写：内容「5」，把刚才请走的设备请回 5G */
#define TWR_SCAN5_REQ		"/tmp/tw-roamd.scan5"	/* tw-wifi-acs 开始扫描 5G 前写：扫描期间掉到 2.4G 的设备记下来，之后一起请回 5G */
#define TWR_FORGET_REQ		"/tmp/tw-roamd.forget"	/* 后台「从图上移除」：内容是那台的 MAC（httpd 写） */
#define TWR_PID_FILE		"/var/run/tw-roamd.pid"
#else
#define TWR_STATUS_FILE		"tw-roamd.status"	/* 测试：写在目前目录 */
#define TWR_EVENTS_FILE		"tw-roamd.events"
#define TWR_EVAC_REQ		"tw-roamd.evacuate"
#define TWR_EVAC_DONE		"tw-roamd.evacuated"
#define TWR_RETURN_REQ		"tw-roamd.return"
#define TWR_SCAN5_REQ		"tw-roamd.scan5"
#define TWR_FORGET_REQ		"tw-roamd.forget"
#define TWR_PID_FILE		"tw-roamd.pid"
#endif

#define RTPRIV_IOCTL_GET_MAC_TABLE_STRUCT	(SIOCIWFIRSTPRIV + 0x1F)

/* 驱动回程的 MAC table 项目（三种驱动在 +0x1F 这个 ioctl 都是同一个 28 字节格式） */
struct twr_mac_entry {
	unsigned char	ApIdx;
	unsigned char	Addr[6];
	unsigned char	Aid;
	unsigned char	Psm;
	unsigned char	MimoPs;
	signed char	AvgRssi0;
	signed char	AvgRssi1;
	signed char	AvgRssi2;
	unsigned int	ConnectedTime;
	unsigned short	TxRate;
	unsigned int	LastRxRate;
};

struct twr_local {
	unsigned char mac[6];
	int band;		/* 2 或 5 */
	int guest;
	int rssi;		/* 最近一次 */
	int ema;		/* 平滑后（dBm） */
	int ema16;		/* 平滑值 ×16（避免整数舍入卡住） */
	unsigned int conn;	/* 已连接秒数（驱动） */
	long first_seen, last_seen;
	long weak_since;	/* 0＝目前不弱 */
	int missing;		/* 连续几次没读到 */
	long sug_weak_at, sug_band_at;
	int psm;		/* 省电中（屏幕关着、待机）：不打扰 */
	long band_since;	/* 到这个频段的时间 */
	int drop_rssi;		/* 刚到 2.4G 时的信号（回 5G 的备案规则用） */
	int fb_n;		/* 备案规则连续成立几次 */
	long fb_at;
	int used;
};

struct twr_peer_cli {
	unsigned char mac[6];
	int band;
	int rssi;
};

/* 一个频段（一个 BSS）：TWR2 的 R 行 */
struct twr_radio {
	int band;			/* 2 或 5 */
	unsigned char bssid[6];
	int ch, bw;			/* 频道、带宽（MHz） */
	int ncli;			/* 主网络的设备数（第一版只记录） */
	unsigned int ssid_hash;		/* SSID 的 CRC32：相同才算漫游候选 */
	char cap[4];			/* k／v／r，没有就是 "-" */
};

/* 这台怎么接回主路由器：I 行（docs/MULTI-AP.md 第 3 节） */
#define TWI_LOOP	1	/* 有线和 Wi-Fi 通往同一处，已挡下 Wi-Fi */
#define TWI_FAILOVER	2	/* 有线为主，现在改用 Wi-Fi */
#define TWI_BACKUP	4	/* 有开 Wi-Fi 备用 */
#define TWI_READY	8	/* 备用的 Wi-Fi 已经连着上层，随时可以接手 */
#define TWI_SYNCSRC	32	/* Wi-Fi 同步的来源（tw_sync.c） */
#define TWI_PAIRING	64	/* 来源正开放加入 */
#define TWI_WIFIONLY	16	/* 设成只用 Wi-Fi 接回（还没连上时 wifi=0，靠这个分辨） */
struct twr_info {
	int ok;				/* 0＝旧版，没有送 I 行 */
	int ap;				/* 1＝AP 模式、0＝主路由器 */
	int wifi;			/* 1＝用 Wi-Fi 接回 */
	unsigned char pbssid[6];	/* Wi-Fi 接到哪一台（全 0＝没有） */
	int band, rssi;
	int inet;			/* 这台自己确认得到网络：1 有、0 没有、-1 不知道 */
	int flags;
	char model[24], fw[32];
};

struct twr_peer {
	unsigned char node[6];
	struct twr_info info;
	long failover_at;
	char ip[16];
	char name[33];
	int ver;			/* 1＝TWR1（没有 R 行）、2＝TWR2 */
	int ch2, ch5;
	long last_seen;
	int nradio;
	struct twr_radio radio[2];
	int ncli;
	struct twr_peer_cli cli[TWR_MAX_PEER_CLI];
	/* 最近离开这台的设备（给漫游判断用） */
	int ngone;
	struct { unsigned char mac[6]; int band; int rssi; long at; } gone[32];
	int used;
};

static struct twr_local g_local[TWR_MAX_LOCAL];
static struct twr_peer g_peer[TWR_MAX_PEERS];
/* 最近 24 小时连过 5G 的设备（本机或别台 AP 的 C 行都算）：暂时掉到 2.4G 时用来建议回 5G */
#define TWR_SEEN5_MAX		128
#define TWR_SEEN5_KEEP		86400
static struct { unsigned char mac[6]; long at; } g_seen5[TWR_SEEN5_MAX];
static struct twr_info g_info;		/* 这台自己的 */
static long g_failover_at;
static char g_bcast[16];
static unsigned char g_forget[6];	/* 刚被移除的 AP：接下来一分钟用 X 行通知其他台一起忘掉 */
static long g_forget_until;
static struct twr_radio g_radio[2];	/* 这台自己的频段 */
static int g_nradio;
static char g_events[TWR_MAX_EVENTS][192];
static int g_ev_head, g_ev_count;
static unsigned char g_node[6];
static char g_ip[16], g_name[33];
static int g_weak_dbm = -75, g_strong24_dbm = -50;
static volatile sig_atomic_t g_stop;

static long
mono_sec(void)
{
	struct timespec ts;
	clock_gettime(CLOCK_MONOTONIC, &ts);
	return ts.tv_sec;
}

static const char *
band_str(int band)
{
	return band == 5 ? "5G" : "2.4G";
}

static void
mac2str(const unsigned char *m, char *out)
{
	sprintf(out, "%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5]);
}

static int
str2mac(const char *s, unsigned char *m)
{
	unsigned int b[6];
	int i;
	if (sscanf(s, "%x:%x:%x:%x:%x:%x", &b[0], &b[1], &b[2], &b[3], &b[4], &b[5]) != 6)
		return -1;
	for (i = 0; i < 6; i++)
		m[i] = (unsigned char)b[i];
	return 0;
}

static int
read_if_mac(const char *ifname, unsigned char *mac)
{
	char path[64], s[32];
	FILE *fp;
	snprintf(path, sizeof(path), "/sys/class/net/%s/address", ifname);
	fp = fopen(path, "r");
	if (!fp)
		return -1;
	if (!fgets(s, sizeof(s), fp)) {
		fclose(fp);
		return -1;
	}
	fclose(fp);
	return str2mac(s, mac);
}

/* SSID 只送哈希（CRC32，IEEE 802.3），不在网络上送明文 */
static unsigned int
ssid_crc32(const char *s)
{
	unsigned int crc = 0xFFFFFFFFu;
	int k;
	while (*s) {
		crc ^= (unsigned char)*s++;
		for (k = 0; k < 8; k++)
			crc = (crc >> 1) ^ (0xEDB88320u & (0u - (crc & 1u)));
	}
	return ~crc;
}

static void
seen5_note(const unsigned char *mac, long now)
{
	int i, oldest = 0;
	for (i = 0; i < TWR_SEEN5_MAX; i++) {
		if (g_seen5[i].at && memcmp(g_seen5[i].mac, mac, 6) == 0) {
			g_seen5[i].at = now;
			return;
		}
		if (g_seen5[i].at < g_seen5[oldest].at)
			oldest = i;
	}
	memcpy(g_seen5[oldest].mac, mac, 6);
	g_seen5[oldest].at = now;
}

/* 这台设备最近 24 小时有没有连过 5G？回程距今几秒，没有就回程 -1 */
static long
seen5_ago(const unsigned char *mac, long now)
{
	int i;
	for (i = 0; i < TWR_SEEN5_MAX; i++)
		if (g_seen5[i].at && memcmp(g_seen5[i].mac, mac, 6) == 0 && now - g_seen5[i].at <= TWR_SEEN5_KEEP)
			return now - g_seen5[i].at;
	return -1;
}

/* DHCP 租约里的设备名称（找不到就回程 MAC） */
static const char *
client_name(const unsigned char *mac, char *buf, size_t len)
{
	char line[256], m[18], lm[24], ip[48], host[64];
	FILE *fp;

	mac2str(mac, m);
	snprintf(buf, len, "%s", m);
	fp = fopen("/tmp/dnsmasq.leases", "r");
	if (!fp)
		return buf;
	while (fgets(line, sizeof(line), fp)) {
		if (sscanf(line, "%*s %23s %47s %63s", lm, ip, host) == 3 && strcasecmp(lm, m) == 0) {
			if (strcmp(host, "*") != 0)
				snprintf(buf, len, "%s（%s）", host, m);
			break;
		}
	}
	fclose(fp);
	return buf;
}

static void
event(int to_syslog, const char *fmt, ...)
{
	char msg[160], ts[16];
	time_t now = time(NULL);
	struct tm *tm = localtime(&now);
	va_list ap;
	FILE *fp;
	int i, idx;

	va_start(ap, fmt);
	vsnprintf(msg, sizeof(msg), fmt, ap);
	va_end(ap);
	strftime(ts, sizeof(ts), "%m-%d %H:%M:%S", tm);

	snprintf(g_events[g_ev_head], sizeof(g_events[0]), "%s  %s", ts, msg);
	g_ev_head = (g_ev_head + 1) % TWR_MAX_EVENTS;
	if (g_ev_count < TWR_MAX_EVENTS)
		g_ev_count++;

	fp = fopen(TWR_EVENTS_FILE ".tmp", "w");
	if (fp) {
		for (i = 0; i < g_ev_count; i++) {
			idx = (g_ev_head - g_ev_count + i + TWR_MAX_EVENTS) % TWR_MAX_EVENTS;
			fprintf(fp, "%s\n", g_events[idx]);
		}
		fclose(fp);
		rename(TWR_EVENTS_FILE ".tmp", TWR_EVENTS_FILE);
	}
	if (to_syslog)
		logmessage("漫游", "%s", msg);
}

/* ---------- 读本机的设备信号表 ---------- */

static int
iw_ioctl(const char *ifname, int cmd, struct iwreq *wrq)
{
	int s, ret;
	s = socket(AF_INET, SOCK_DGRAM, 0);
	if (s < 0)
		return -1;
	strncpy(wrq->ifr_name, ifname, IFNAMSIZ - 1);
	wrq->ifr_name[IFNAMSIZ - 1] = 0;
	ret = ioctl(s, cmd, wrq);
	close(s);
	return ret;
}

static int
entry_rssi(const struct twr_mac_entry *e)
{
	int r = -127;
	if (e->AvgRssi0 && e->AvgRssi0 > r) r = e->AvgRssi0;
	if (e->AvgRssi1 && e->AvgRssi1 > r) r = e->AvgRssi1;
	if (e->AvgRssi2 && e->AvgRssi2 > r) r = e->AvgRssi2;
	return r;
}

#ifndef TWR_TEST
/* 中继接口收到上层的信号（dBm）；读不到回 0 */
static int
apcli_rssi(const char *ifname)
{
	struct iw_statistics st;
	struct iwreq wrq;
	int v;

	memset(&st, 0, sizeof(st));
	memset(&wrq, 0, sizeof(wrq));
	wrq.u.data.pointer = &st;
	wrq.u.data.length = sizeof(st);
	wrq.u.data.flags = 1;
	if (iw_ioctl(ifname, SIOCGIWSTATS, &wrq) < 0)
		return 0;
	v = (signed char)st.qual.level;
	return (v < -10 && v > -110) ? v : 0;
}
#endif

typedef void (*twr_entry_cb)(const struct twr_mac_entry *e, int band, int guest, long now);

static void
read_table(const char *ifname, int fixed_band, twr_entry_cb cb, long now)
{
	static unsigned char buf[4096];
	struct iwreq wrq;
	unsigned long num;
	size_t max, i;

	if (!ifname || !*ifname)
		return;
#ifdef TWR_TEST
	/* 测试用：从文件读假的信号表（每行「MAC 信号 ApIdx」），正式固件不编入 */
	{
		char path[128], line[64], ms[24];
		int r, idx, nf;
		unsigned int ct;
		FILE *tf;
		struct twr_mac_entry fe;
		snprintf(path, sizeof(path), "%s.%s", getenv("TWR_FAKE") ? getenv("TWR_FAKE") : "/tmp/twr", ifname);
		tf = fopen(path, "r");
		if (!tf)
			return;
		while (fgets(line, sizeof(line), tf)) {
			/* 第 4 栏（选填）：连接时间（秒） */
			nf = sscanf(line, "%23s %d %d %u", ms, &r, &idx, &ct);
			if (nf < 3)
				continue;
			memset(&fe, 0, sizeof(fe));
			str2mac(ms, fe.Addr);
			fe.AvgRssi0 = (signed char)r;
			fe.ApIdx = (unsigned char)idx;
			fe.ConnectedTime = nf >= 4 ? ct : 0;
			cb(&fe, fixed_band, idx != 0, now);
		}
		fclose(tf);
		return;
	}
#endif
	memset(buf, 0, sizeof(buf));
	memset(&wrq, 0, sizeof(wrq));
	wrq.u.data.pointer = buf;
	wrq.u.data.length = sizeof(buf);
	if (iw_ioctl(ifname, RTPRIV_IOCTL_GET_MAC_TABLE_STRUCT, &wrq) < 0)
		return;

	memcpy(&num, buf, sizeof(num));
	max = (sizeof(buf) - sizeof(unsigned long)) / sizeof(struct twr_mac_entry);
	if (num > max)
		num = max;
	for (i = 0; i < num; i++) {
		const struct twr_mac_entry *e = (const struct twr_mac_entry *)
			(buf + sizeof(unsigned long) + i * sizeof(struct twr_mac_entry));
		int band = fixed_band, guest;
#if defined (BOARD_MT7915_DBDC)
		/* DBDC：一次回程两个频段；ApIdx 0/1＝2.4G 主／访客，2/3＝5G 主／访客 */
		band = (e->ApIdx >= 2) ? 5 : 2;
		guest = (e->ApIdx == 1 || e->ApIdx == 3);
#else
		guest = (e->ApIdx != 0);
#endif
		cb(e, band, guest, now);
	}
}

static struct twr_local *
local_find(const unsigned char *mac, int create)
{
	int i, free_i = -1;
	for (i = 0; i < TWR_MAX_LOCAL; i++) {
		if (g_local[i].used && memcmp(g_local[i].mac, mac, 6) == 0)
			return &g_local[i];
		if (!g_local[i].used && free_i < 0)
			free_i = i;
	}
	if (!create || free_i < 0)
		return NULL;
	memset(&g_local[free_i], 0, sizeof(g_local[0]));
	memcpy(g_local[free_i].mac, mac, 6);
	g_local[free_i].used = 1;
	return &g_local[free_i];
}

static int g_peer_count(long now);
static void roam_note(const unsigned char *mac, const char *type, const char *from, const char *to, int rf, int rt);

/* 这台设备最近是不是在别台 AP（刚离开或还在报告里）？回程那台与当时信号 */
static struct twr_peer *
peer_had(const unsigned char *mac, long now, int *band, int *rssi)
{
	int i, j;
	for (i = 0; i < TWR_MAX_PEERS; i++) {
		struct twr_peer *p = &g_peer[i];
		if (!p->used || now - p->last_seen > TWR_PEER_EXPIRE)
			continue;
		for (j = 0; j < p->ngone; j++) {
			if (memcmp(p->gone[j].mac, mac, 6) == 0 && now - p->gone[j].at <= TWR_ROAM_WINDOW) {
				*band = p->gone[j].band;
				*rssi = p->gone[j].rssi;
				p->gone[j].at = -1000000;	/* 用过了 */
				return p;
			}
		}
		for (j = 0; j < p->ncli; j++) {
			if (memcmp(p->cli[j].mac, mac, 6) == 0) {
				*band = p->cli[j].band;
				*rssi = p->cli[j].rssi;
				return p;
			}
		}
	}
	return NULL;
}

/*
 * 每日选频要请回 5G 的设备：真的送出、请走的（evacuate_step），以及 5G 扫描期间自己掉到 2.4G 的。
 * 观察模式（出厂默认）不会做平常的「回 5G」，这些要自己请回来（return_step）。
 * 5G 扫描（SiteSurvey）时 AP 要离开自己的频道几秒，有些手机收不到 beacon 就换到 2.4G
 * （2026-12-02 04:01:06 D3：Mi-10T 在 -37 dBm 的 5G 扫描那一秒换到 2.4G）。
 */
#define TWR_SCAN5_WINDOW	45	/* 5G 扫描开始后几秒内掉到 2.4G 的，算扫描造成的 */
static unsigned char g_evac_moved[TWR_MAX_LOCAL][6];
static int g_evac_moved_n, g_evac_moved_band;
static long g_scan5_at = -100000;	/* 最近一次 5G 扫描开始的时间 */

/* tw-wifi-acs 要扫描 5G 了：记下时间；之前的名单是别的频段的就清掉 */
static void
scan5_step(long now)
{
	if (access(TWR_SCAN5_REQ, F_OK) != 0)
		return;
	unlink(TWR_SCAN5_REQ);
	if (g_evac_moved_band != 5 || now - g_scan5_at > 600)
		g_evac_moved_n = 0;
	g_evac_moved_band = 5;
	g_scan5_at = now;
}

static void
scan5_note_drop(const unsigned char *mac, const char *name, int rssi, long now)
{
	int i;

	if (now - g_scan5_at > TWR_SCAN5_WINDOW || g_evac_moved_band != 5)
		return;
	for (i = 0; i < g_evac_moved_n; i++)
		if (!memcmp(g_evac_moved[i], mac, 6))
			return;
	if (g_evac_moved_n >= TWR_MAX_LOCAL)
		return;
	memcpy(g_evac_moved[g_evac_moved_n++], mac, 6);
	event(1, "5G 扫描时 %s 掉到 2.4G（%d dBm），扫完请它回 5G", name, rssi);
}

static void
on_entry(const struct twr_mac_entry *e, int band, int guest, long now)
{
	struct twr_local *c;
	int rssi = entry_rssi(e);
	char name[96];

	/* 还没有信号样本（AvgRssi 全是 0：刚开始认证、802.11r 交换密钥中）：不创建、不算换频段、不拿 -127 当信号。
	 * 2026-11-22 实机：电脑 FT 换到 2.4G 失败的那一刻被记成「5G → 2.4G（-127 dBm）」、「离开前信号 -127 dBm」 */
	if (rssi == -127) {
		c = local_find(e->Addr, 0);
		if (c && c->band == band)
			c->missing = 0;
		return;
	}
	c = local_find(e->Addr, 1);
	if (!c)
		return;
	if (c->first_seen == 0) {
		int pband = 0, prssi = 0;
		struct twr_peer *p = peer_had(e->Addr, now, &pband, &prssi);
		c->first_seen = now;
		c->band = band;
		c->band_since = now;
		c->drop_rssi = rssi;
		c->ema16 = rssi * 16;
		if (p) {
			char fr[28], to[28];
			event(1, "换 AP：%s 从 %s %s（%s，%d dBm）到这台（%s，%d dBm）",
			      client_name(e->Addr, name, sizeof(name)), p->name, p->ip, band_str(pband), prssi, band_str(band), rssi);
			snprintf(fr, sizeof(fr), "%.20s %s", p->name, band_str(pband));
			snprintf(to, sizeof(to), "%.20s %s", g_name, band_str(band));
			roam_note(e->Addr, "roam", fr, to, prssi, rssi);
		}
	} else if (c->band != band && c->missing < TWR_GONE_POLLS) {
		event(1, "换频段：%s %s → %s（%d dBm）",
		      client_name(e->Addr, name, sizeof(name)), band_str(c->band), band_str(band), rssi);
		roam_note(e->Addr, "band", band_str(c->band), band_str(band), c->ema, rssi);
		if (c->band == 5 && band == 2 && !guest)
			scan5_note_drop(e->Addr, name, rssi, now);
		c->band = band;
		c->band_since = now;
		c->drop_rssi = rssi;
		c->fb_n = 0;
		c->ema16 = rssi * 16;
		c->weak_since = 0;
	}
	c->guest = guest;
	c->psm = e->Psm ? 1 : 0;
	c->rssi = rssi;
	c->ema16 += (rssi * 16 - c->ema16) / 4;
	c->ema = (c->ema16 >= 0 ? c->ema16 + 8 : c->ema16 - 8) / 16;
	c->conn = e->ConnectedTime;
	c->last_seen = now;
	c->missing = 0;
	if (band == 5 && !guest)
		seen5_note(e->Addr, now);
}

/* 一次读表的结果：两个频段都读完才处理，才能挑掉驱动留下的旧纪录 */
#define TWR_MAX_POLLED		(TWR_MAX_LOCAL * 2)
struct twr_polled {
	struct twr_mac_entry e;
	int band;
	int guest;
};
static struct twr_polled g_polled[TWR_MAX_POLLED];
static int g_npolled;

static void
collect_entry(const struct twr_mac_entry *e, int band, int guest, long now)
{
	(void)now;
	if (g_npolled >= TWR_MAX_POLLED)
		return;
	g_polled[g_npolled].e = *e;
	g_polled[g_npolled].band = band;
	g_polled[g_npolled].guest = guest;
	g_npolled++;
}

/* 同一台设备同时出现在两个频段时，第 i 次是不是旧纪录（要略过）。
 * 2026-11-25 D3 长测：04:01 每日选频时手机从 5G 快速漫游到 2.4G 失败（PMKID is invalid），改用一般连接上 2.4G；
 * 驱动的 5G 表还留着它的旧纪录约 5 分钟，每次读表两边都看到它，就来回记「换频段」，5 分钟记了 289 次。
 * 规则：连接时间比较长的是旧纪录；一样长时留目前记着的频段（还没记过就留先读到的）。
 * 还没有信号样本的那笔（刚开始连接、-127）不拿来比，照原本 on_entry 的处理。 */
static int
polled_is_stale(int i)
{
	const struct twr_polled *a = &g_polled[i];
	struct twr_local *c = NULL;
	int j, looked = 0;

	if (entry_rssi(&a->e) == -127)
		return 0;
	for (j = 0; j < g_npolled; j++) {
		const struct twr_polled *b = &g_polled[j];
		if (j == i || b->band == a->band || memcmp(b->e.Addr, a->e.Addr, 6) != 0)
			continue;
		if (entry_rssi(&b->e) == -127)
			continue;
		if (b->e.ConnectedTime < a->e.ConnectedTime)
			return 1;
		if (b->e.ConnectedTime > a->e.ConnectedTime)
			continue;
		if (!looked) {
			c = local_find(a->e.Addr, 0);
			looked = 1;
		}
		if (c && c->first_seen) {
			if (c->band == b->band)
				return 1;
		} else if (j < i) {
			return 1;
		}
	}
	return 0;
}

static void
poll_local(long now)
{
	int i;
	char name[96];

	for (i = 0; i < TWR_MAX_LOCAL; i++)
		if (g_local[i].used)
			g_local[i].missing++;

	g_npolled = 0;
#if defined (BOARD_MT7915_DBDC)
	read_table(IFNAME_5G_MAIN, 5, collect_entry, now);
#else
	read_table(IFNAME_2G_MAIN, 2, collect_entry, now);
#if BOARD_HAS_5G_RADIO
	read_table(IFNAME_5G_MAIN, 5, collect_entry, now);
#endif
#endif
	for (i = 0; i < g_npolled; i++)
		if (!polled_is_stale(i))
			on_entry(&g_polled[i].e, g_polled[i].band, g_polled[i].guest, now);

	for (i = 0; i < TWR_MAX_LOCAL; i++) {
		struct twr_local *c = &g_local[i];
		if (!c->used)
			continue;
		if (c->missing >= TWR_GONE_POLLS) {
			/* 离开：记到报告里的「最近离开」，让接到它的那台判断是漫游 */
			if (c->weak_since)
				event(0, "离开：%s（离开前信号 %d dBm，弱信号持续 %ld 秒）",
				      client_name(c->mac, name, sizeof(name)), c->ema, now - c->weak_since);
			c->used = 0;
			continue;
		}
		if (c->missing)
			continue;

		/* 弱信号计时 */
		if (c->ema <= g_weak_dbm) {
			if (!c->weak_since)
				c->weak_since = now;
		} else if (c->ema > g_weak_dbm + 3) {
			c->weak_since = 0;	/* 3 dB 迟滞，避免来回跳 */
		}

		/* 建议一：信号太弱超过 20 秒，而且家里还有别台 AP */
		if (c->weak_since && now - c->weak_since >= 20 && g_peer_count(now) > 0 &&
		    (!c->sug_weak_at || now - c->sug_weak_at >= 600)) {
			c->sug_weak_at = now;
			event(1, "建议：%s 在这台信号 %d dBm 已 %ld 秒，家里还有 %d 台 AP，换过去可能比较好",
			      client_name(c->mac, name, sizeof(name)), c->ema, now - c->weak_since, g_peer_count(now));
		}
#if BOARD_HAS_5G_RADIO
		/* 建议二：2.4G 信号很好，可以用 5G（同一个 SSID 时手机应该自己会换） */
		if (c->band == 2 && !c->guest && c->ema >= g_strong24_dbm && now - c->first_seen >= 60 &&
		    (!c->sug_band_at || now - c->sug_band_at >= 1800)) {
			c->sug_band_at = now;
			event(0, "建议：%s 在 2.4G 信号 %d dBm，很强，可以用 5G（设备不支持 5G 时可忽略）",
			      client_name(c->mac, name, sizeof(name)), c->ema);
		}
#endif
	}
}

/* ---------- 局域网交换 ---------- */

static int
g_peer_count(long now)
{
	int i, n = 0;
	for (i = 0; i < TWR_MAX_PEERS; i++)
		if (g_peer[i].used && now - g_peer[i].last_seen <= TWR_PEER_EXPIRE)
			n++;
	return n;
}

static int
if_channel(const char *ifname)
{
	struct iwreq wrq;
	memset(&wrq, 0, sizeof(wrq));
	if (iw_ioctl(ifname, SIOCGIWFREQ, &wrq) < 0)
		return 0;
	if (wrq.u.freq.e == 0 && wrq.u.freq.m > 0 && wrq.u.freq.m < 200)
		return wrq.u.freq.m;
	{
		double f = wrq.u.freq.m;
		int e = wrq.u.freq.e;
		while (e-- > 0)
			f *= 10;
		f /= 1e6;	/* MHz */
		if (f >= 2412 && f <= 2484)
			return (f == 2484) ? 14 : (int)((f - 2407) / 5);
		if (f >= 5000 && f <= 5900)
			return (int)((f - 5000) / 5);
	}
	return 0;
}

/* 这台自己的频段（每 5 秒报告前更新）：BSSID、频道、带宽、设备数、SSID 哈希、k/v/r */
static void
fill_radio(struct twr_radio *r, int band, const char *ifname, int is_aband)
{
	int i, bw, n = 0;
	char *p = r->cap;

	memset(r, 0, sizeof(*r));
	r->band = band;
	r->ch = if_channel(ifname);
#ifdef TWR_TEST
	{
		char key[32];
		snprintf(key, sizeof(key), "TWR_BSSID_%d", band);
		if (getenv(key))
			str2mac(getenv(key), r->bssid);
		if (!r->ch)
			r->ch = band == 5 ? 36 : 1;
	}
#else
	read_if_mac(ifname, r->bssid);
#endif
	bw = nvram_wlan_get_int(is_aband, "HT_BW");
	r->bw = bw >= 3 ? 160 : bw == 2 ? 80 : bw == 1 ? 40 : 20;
	if (band == 2 && r->bw > 40)
		r->bw = 40;
	r->ssid_hash = ssid_crc32(nvram_wlan_get(is_aband, "ssid"));
	for (i = 0; i < TWR_MAX_LOCAL; i++)
		if (g_local[i].used && !g_local[i].missing && !g_local[i].guest && g_local[i].band == band)
			n++;
	r->ncli = n;
	/* k／v 是同一个开关（HT_80211KV）；驱动有没有编进去看机型（见 docs/ROAM-COOP.md 第 8 节） */
	if (nvram_wlan_get_int(is_aband, "HT_80211KV")) {
		*p++ = 'k';
		*p++ = 'v';
	}
	if (nvram_wlan_get_int(is_aband, "HT_80211R"))
		*p++ = 'r';
	if (p == r->cap)
		*p++ = '-';
	*p = 0;
}

static void
update_radios(void)
{
	g_nradio = 0;
	fill_radio(&g_radio[g_nradio], 2, IFNAME_2G_MAIN, 0);
	if (g_radio[g_nradio].ch > 0)
		g_nradio++;
#if BOARD_HAS_5G_RADIO
	fill_radio(&g_radio[g_nradio], 5, IFNAME_5G_MAIN, 1);
	if (g_radio[g_nradio].ch > 0)
		g_nradio++;
#endif
}

/* br0 现在的地址。AP 模式的 IP 是上层发的，跟 nvram lan_ipaddr 不同：
 * 2026-12-22 实测用 lan_ipaddr 加入组播会失败，AP 之间收不到彼此的报告 */
static void
br_addr(char *ip, char *bcast)
{
#ifdef TWR_TEST
	snprintf(ip, 16, "%s", nvram_safe_get("lan_ipaddr"));
	bcast[0] = 0;
#else
	struct ifreq ifr;
	int s = socket(AF_INET, SOCK_DGRAM, 0);

	ip[0] = bcast[0] = 0;
	if (s < 0)
		return;
	memset(&ifr, 0, sizeof(ifr));
	strncpy(ifr.ifr_name, IFNAME_BR, sizeof(ifr.ifr_name) - 1);
	if (ioctl(s, SIOCGIFADDR, &ifr) == 0)
		snprintf(ip, 16, "%s", inet_ntoa(((struct sockaddr_in *)&ifr.ifr_addr)->sin_addr));
	if (ioctl(s, SIOCGIFBRDADDR, &ifr) == 0)
		snprintf(bcast, 16, "%s", inet_ntoa(((struct sockaddr_in *)&ifr.ifr_broadaddr)->sin_addr));
	close(s);
#endif
}

/* 字段之间用空白隔开：内容里的空白、控制字符换成 _ */
static void
one_word(char *dst, size_t len, const char *src)
{
	size_t i;

	for (i = 0; src[i] && i < len - 1; i++)
		dst[i] = ((unsigned char)src[i] <= ' ' || src[i] == '"' || src[i] == '\\') ? '_' : src[i];
	dst[i] = 0;
	if (!i)
		snprintf(dst, len, "-");
}

#if !defined (TWR_TEST) && (BOARD_HAS_5G_RADIO || !defined (USE_RT3352_MII))
#define TWR_HAS_APCLI	1
#endif

/* 这台的名字：在后台改了不用重启就生效 */
static void
load_name(void)
{
	snprintf(g_name, sizeof(g_name), "%s", nvram_safe_get("tw_ap_name"));
	if (!g_name[0])
		snprintf(g_name, sizeof(g_name), "%s", nvram_safe_get("computer_name"));
	if (!g_name[0])
		snprintf(g_name, sizeof(g_name), "%s", BOARD_NAME);
}

static void
update_info(long now)
{
	struct twr_info n;
	const char *up = nvram_safe_get("tw_uplink");
	const char *inet = nvram_safe_get("link_internet");

	load_name();
	memset(&n, 0, sizeof(n));
	n.ok = 1;
	n.ap = nvram_get_int("sw_mode") == 3;
	n.inet = inet[0] == '1' ? 1 : inet[0] == '0' ? 0 : -1;
	one_word(n.model, sizeof(n.model), BOARD_NAME);
	one_word(n.fw, sizeof(n.fw), nvram_safe_get("firmver_sub"));
	n.flags = tw_sync_flags(now, TWI_SYNCSRC, TWI_PAIRING);
	if (n.ap) {
		if (nvram_get_int("tw_apcli_loop") && strcmp(up, "both") != 0)
			n.flags |= TWI_LOOP;	/* 有开备用时，挡着待命是正常的 */
		if (strcmp(up, "both") == 0)
			n.flags |= TWI_BACKUP;
		else if (strcmp(up, "wifi") == 0)
			n.flags |= TWI_WIFIONLY;
#ifdef TWR_HAS_APCLI
		{
			static const struct { const char *ifname; int band; } c[] = {
#if BOARD_HAS_5G_RADIO
				{ IFNAME_5G_APCLI, 5 },
#endif
#if !defined (USE_RT3352_MII)
				{ IFNAME_2G_APCLI, 2 },
#endif
			};
			size_t i;

			for (i = 0; i < sizeof(c) / sizeof(c[0]); i++) {
				struct iwreq wrq;
				char path[64];
				int bridged;

				snprintf(path, sizeof(path), "/sys/class/net/%s/brport", c[i].ifname);
				bridged = access(path, F_OK) == 0;
				if (n.wifi || (!bridged && n.band))
					continue;
				memset(&wrq, 0, sizeof(wrq));
				if (iw_ioctl(c[i].ifname, SIOCGIWAP, &wrq) < 0 ||
				    memcmp(wrq.u.ap_addr.sa_data, "\0\0\0\0\0\0", 6) == 0)
					continue;
				n.wifi = bridged;
				n.band = c[i].band;
				memcpy(n.pbssid, wrq.u.ap_addr.sa_data, 6);
				n.rssi = apcli_rssi(c[i].ifname);
			}
		}
#endif
		if (n.band && !n.wifi && (n.flags & TWI_BACKUP))
			n.flags |= TWI_READY;
		if (n.wifi && (n.flags & TWI_BACKUP))
			n.flags |= TWI_FAILOVER;
	}
	if ((n.flags & TWI_FAILOVER) && !(g_info.flags & TWI_FAILOVER)) {
		g_failover_at = now;
		event(1, "网线不通，改用 %s Wi-Fi 接回", band_str(n.band));
	} else if (!(n.flags & TWI_FAILOVER) && (g_info.flags & TWI_FAILOVER))
		event(1, "网线恢复，换回有线");
	g_info = n;
}

/* 忘掉一台脱机的 AP。还在在线的不动（下一次报告又会出现，没有意义） */
static int
forget_peer(const unsigned char *mac, long now)
{
	int i;

	for (i = 0; i < TWR_MAX_PEERS; i++)
		if (g_peer[i].used && memcmp(g_peer[i].node, mac, 6) == 0 && now - g_peer[i].last_seen > TWR_PEER_EXPIRE) {
			event(1, "已移除脱机的 AP：%s", g_peer[i].name);
			memset(&g_peer[i], 0, sizeof(g_peer[i]));
			return 1;
		}
	return 0;
}

static int
forget_step(long now)
{
	char m[24] = "";
	FILE *fp = fopen(TWR_FORGET_REQ, "r");
	int ok;

	if (!fp)
		return 0;
	ok = fgets(m, sizeof(m), fp) != NULL;
	fclose(fp);
	unlink(TWR_FORGET_REQ);
	m[strcspn(m, "\r\n")] = 0;
	if (!ok || str2mac(m, g_forget) != 0)
		return 0;
	g_forget_until = now + 60;
	return forget_peer(g_forget, now);
}

static int
make_socket(void)
{
	struct sockaddr_in a;
	struct ip_mreq mr;
	struct in_addr ifaddr;
	unsigned char ttl = 1, loop = 0;
#ifdef TWR_TEST
	loop = 1;
#endif
	int s, on = 1;

	s = socket(AF_INET, SOCK_DGRAM, 0);
	if (s < 0)
		return -1;
	setsockopt(s, SOL_SOCKET, SO_REUSEADDR, &on, sizeof(on));
	memset(&a, 0, sizeof(a));
	a.sin_family = AF_INET;
	a.sin_port = htons(TWR_PORT);
	a.sin_addr.s_addr = htonl(INADDR_ANY);
	if (bind(s, (struct sockaddr *)&a, sizeof(a)) < 0) {
		close(s);
		return -1;
	}
	setsockopt(s, SOL_SOCKET, SO_BROADCAST, &on, sizeof(on));
	inet_aton(g_ip, &ifaddr);
	memset(&mr, 0, sizeof(mr));
	inet_aton(TWR_GROUP, &mr.imr_multiaddr);
	mr.imr_interface = ifaddr;
	setsockopt(s, IPPROTO_IP, IP_ADD_MEMBERSHIP, &mr, sizeof(mr));
	setsockopt(s, IPPROTO_IP, IP_MULTICAST_IF, &ifaddr, sizeof(ifaddr));
	setsockopt(s, IPPROTO_IP, IP_MULTICAST_TTL, &ttl, sizeof(ttl));
	setsockopt(s, IPPROTO_IP, IP_MULTICAST_LOOP, &loop, sizeof(loop));
#ifndef TWR_TEST
	setsockopt(s, SOL_SOCKET, SO_BINDTODEVICE, IFNAME_BR, strlen(IFNAME_BR) + 1);
#endif
	return s;
}

/* 报告格式（文本，一行一笔；docs/ROAM-COOP.md 第 4 节）：
 *   TWR2 <节点 MAC> <IP> <2.4G 频道> <5G 频道>
 *   N <名称>
 *   R <频段> <BSSID> <频道> <带宽> <设备数> <SSID 哈希> <能力>    每个频段一行（TWR2 添加）
 *   C <设备 MAC> <频段> <信号>
 *   G <设备 MAC> <频段> <信号> <几秒前离开>      （最近 30 秒内离开的设备）
 * 收的时候 TWR1、TWR2 都接受（TWR1 没有 R 行）。
 */
static struct { unsigned char mac[6]; int band, rssi; long at; } g_recent_gone[32];
static int g_recent_n;

static void
note_gone(const struct twr_local *c, long now)
{
	int i = g_recent_n < 32 ? g_recent_n++ : (int)(now % 32);
	memcpy(g_recent_gone[i].mac, c->mac, 6);
	g_recent_gone[i].band = c->band;
	g_recent_gone[i].rssi = c->ema;
	g_recent_gone[i].at = now;
}

static void
send_report(int s, long now)
{
	char buf[1400], m[18];
	struct sockaddr_in to;
	int len, i, ch2, ch5 = 0;

	ch2 = if_channel(IFNAME_2G_MAIN);
#if BOARD_HAS_5G_RADIO
	ch5 = if_channel(IFNAME_5G_MAIN);
#endif
	mac2str(g_node, m);
	len = snprintf(buf, sizeof(buf), "TWR2 %s %s %d %d\nN %s\n", m, g_ip, ch2, ch5, g_name);
	mac2str(g_info.pbssid, m);
	len += snprintf(buf + len, sizeof(buf) - len, "I %s %s %s %d %d %d %d %s %s\n", g_info.ap ? "ap" : "main",
			g_info.wifi ? "wifi" : "wire", m, g_info.band, g_info.rssi, g_info.inet, g_info.flags,
			g_info.model, g_info.fw);
	if (now < g_forget_until) {
		mac2str(g_forget, m);
		len += snprintf(buf + len, sizeof(buf) - len, "X %s\n", m);
	}
	for (i = 0; i < g_nradio; i++) {
		mac2str(g_radio[i].bssid, m);
		len += snprintf(buf + len, sizeof(buf) - len, "R %d %s %d %d %d %08x %s\n", g_radio[i].band, m,
				g_radio[i].ch, g_radio[i].bw, g_radio[i].ncli, g_radio[i].ssid_hash, g_radio[i].cap);
	}
	for (i = 0; i < TWR_MAX_LOCAL && len < (int)sizeof(buf) - 40; i++) {
		if (!g_local[i].used || g_local[i].missing)
			continue;
		mac2str(g_local[i].mac, m);
		len += snprintf(buf + len, sizeof(buf) - len, "C %s %d %d\n", m, g_local[i].band, g_local[i].ema);
	}
	for (i = 0; i < g_recent_n && len < (int)sizeof(buf) - 48; i++) {
		if (now - g_recent_gone[i].at > TWR_ROAM_WINDOW)
			continue;
		mac2str(g_recent_gone[i].mac, m);
		len += snprintf(buf + len, sizeof(buf) - len, "G %s %d %d %ld\n", m,
				g_recent_gone[i].band, g_recent_gone[i].rssi, now - g_recent_gone[i].at);
	}

	memset(&to, 0, sizeof(to));
	to.sin_family = AF_INET;
	to.sin_port = htons(TWR_PORT);
	inet_aton(TWR_GROUP, &to.sin_addr);
	sendto(s, buf, len, 0, (struct sockaddr *)&to, sizeof(to));
	/* 主路由器是别的固件（OpenWrt…）时，中间的交换机可能因为 IGMP snooping 挡掉组播：同一份再用广播送。
	 * 收到两次没有副作用（内容相同，直接覆盖） */
	if (g_bcast[0] && inet_aton(g_bcast, &to.sin_addr))
		sendto(s, buf, len, 0, (struct sockaddr *)&to, sizeof(to));
}

static void
recv_report(int s, long now)
{
	char buf[1500], *line, *save = NULL;
	char m[24], ip[24];
	unsigned char node[6];
	struct twr_peer *p = NULL;
	int n, i, ch2, ch5, ver, free_i = -1;
	struct twr_radio prev[2];
	int nprev;
	struct sockaddr_in from;
	socklen_t fl = sizeof(from);

	n = recvfrom(s, buf, sizeof(buf) - 1, MSG_DONTWAIT, (struct sockaddr *)&from, &fl);
	if (n <= 0)
		return;
	buf[n] = 0;
	if (tw_sync_recv(s, buf, &from, now))
		return;
	if (sscanf(buf, "TWR%d %23s %23s %d %d", &ver, m, ip, &ch2, &ch5) != 5 || ver < 1 || str2mac(m, node) != 0)
		return;
	if (memcmp(node, g_node, 6) == 0)
		return;

	for (i = 0; i < TWR_MAX_PEERS; i++) {
		if (g_peer[i].used && memcmp(g_peer[i].node, node, 6) == 0) {
			p = &g_peer[i];
			break;
		}
		/* 脱机的一直留着（图上看得到坏掉的那台），要空位时先用没用过的，再用脱机最久的 */
		if (!g_peer[i].used) {
			if (free_i < 0 || g_peer[free_i].used)
				free_i = i;
		} else if (now - g_peer[i].last_seen > 300 && (free_i < 0 ||
			   (g_peer[free_i].used && g_peer[i].last_seen < g_peer[free_i].last_seen)))
			free_i = i;
	}
	if (!p) {
		if (free_i < 0)
			return;
		p = &g_peer[free_i];
		memset(p, 0, sizeof(*p));
		memcpy(p->node, node, 6);
		p->used = 1;
		event(1, "找到另一台 AP：%s（%s）", m, ip);
	}
	snprintf(p->ip, sizeof(p->ip), "%.15s", ip);
	snprintf(p->name, sizeof(p->name), "%.15s", ip);
	p->ch2 = ch2;
	p->ch5 = ch5;
	p->last_seen = now;
	nprev = p->nradio;
	memcpy(prev, p->radio, sizeof(prev));
	p->ver = ver;
	p->ncli = 0;
	p->nradio = 0;

	line = strtok_r(buf, "\n", &save);
	while ((line = strtok_r(NULL, "\n", &save)) != NULL) {
		char cm[24], cap[8];
		int band, rssi, rch, rbw, rn;
		unsigned int rh;
		long ago;
		unsigned char cmac[6];

		if (line[0] == 'N' && line[1] == ' ') {
			snprintf(p->name, sizeof(p->name), "%s", line + 2);
		} else if (line[0] == 'X' && line[1] == ' ') {
			unsigned char x[6];
			if (str2mac(line + 2, x) == 0 && memcmp(x, node, 6) != 0)
				forget_peer(x, now);
		} else if (line[0] == 'I' && line[1] == ' ') {
			struct twr_info v;
			char role[8], up[8];

			memset(&v, 0, sizeof(v));
			if (sscanf(line, "I %7s %7s %23s %d %d %d %d %23s %31s", role, up, cm, &v.band, &v.rssi, &v.inet,
				   &v.flags, v.model, v.fw) == 9 && str2mac(cm, v.pbssid) == 0) {
				one_word(v.model, sizeof(v.model), v.model);
				one_word(v.fw, sizeof(v.fw), v.fw);
				v.ok = 1;
				v.ap = strcmp(role, "ap") == 0;
				v.wifi = strcmp(up, "wifi") == 0;
				p->info = v;
				if (!(v.flags & TWI_FAILOVER))
					p->failover_at = 0;
				else if (!p->failover_at)
					p->failover_at = now;
			}
		} else if (sscanf(line, "R %d %23s %d %d %d %x %7s", &band, cm, &rch, &rbw, &rn, &rh, cap) == 7 &&
			   str2mac(cm, cmac) == 0 && (band == 2 || band == 5)) {
			if (p->nradio < 2) {
				struct twr_radio *r = &p->radio[p->nradio++];
				int changed = 0, k;
				for (k = 0; k < nprev; k++)
					if (prev[k].band == band &&
					    (prev[k].ch != rch || memcmp(prev[k].bssid, cmac, 6) != 0))
						changed = 1;
				memset(r, 0, sizeof(*r));
				r->band = band;
				memcpy(r->bssid, cmac, 6);
				r->ch = rch;
				r->bw = rbw;
				r->ncli = rn;
				r->ssid_hash = rh;
				snprintf(r->cap, sizeof(r->cap), "%.3s", cap);
				if (changed)
					event(0, "%s 的 %s 换到频道 %d", p->name, band_str(band), rch);
			}
		} else if (sscanf(line, "C %23s %d %d", cm, &band, &rssi) == 3 && str2mac(cm, cmac) == 0) {
			if (p->ncli < TWR_MAX_PEER_CLI) {
				memcpy(p->cli[p->ncli].mac, cmac, 6);
				p->cli[p->ncli].band = band;
				p->cli[p->ncli].rssi = rssi;
				p->ncli++;
			}
			if (band == 5)
				seen5_note(cmac, now);
		} else if (sscanf(line, "G %23s %d %d %ld", cm, &band, &rssi, &ago) == 4 && str2mac(cm, cmac) == 0) {
			int k, found = 0;
			for (k = 0; k < p->ngone; k++) {
				if (memcmp(p->gone[k].mac, cmac, 6) == 0) {
					found = 1;
					break;
				}
			}
			if (!found) {
				k = p->ngone < 32 ? p->ngone++ : (int)(now % 32);
				memcpy(p->gone[k].mac, cmac, 6);
				p->gone[k].band = band;
				p->gone[k].rssi = rssi;
				p->gone[k].at = now - ago;
			}
		}
	}
}

/* ---------- 决定层：问 → 比 → 建议 → 看结果（docs/ROAM-COOP.md 第 6 节） ---------- */

#define TWR_MODE_OBSERVE	1
#define TWR_MODE_SUGGEST	2

#define K_CROSS		1	/* 换到别台 AP */
#define K_TO5		2	/* 同一台 2.4G → 5G */
#define K_TO24		3	/* 同一台 5G → 2.4G */
#define K_BACK5		4	/* 暂时掉到 2.4G，回到 5G */

#define TWR_MAX_HIST	128
#define TWR_MAX_REP	8
#define TWR_MAX_CAND	8
#define TWR_RESULT_SEC	15	/* 建议后几秒内要在目标出现 */
#define TWR_DAY_MAX	6	/* 每台设备每天最多建议几次 */
#define TWR_HOUR_MAX	12	/* 每台 AP 每小时最多建议几次，超过就退回观察模式 */

#ifndef TWR_TEST
#define TWR_ROAMLOG	"/etc/storage/tw-diag/roam.log"
#else
#define TWR_ROAMLOG	"roam.log"
#endif
#define TWR_ROAMLOG_MAX	16384	/* 超过就换到 roam.log.1，两个合计最多 32 KB */
#define TWR_SIG_N	96	/* 24 小时 × 每 15 分钟 */
#define TWR_SIG_STEP	900
#define TWR_DEV_LOG	12	/* 每台设备保留几笔断线／漫游 */
#define TWR_MAX_REV	50	/* 漫游页的事件 */
#ifndef TWR_TEST
#define TWR_JSON_FILE	"/tmp/tw-roamd.json"
#define TWR_DEV_FILE	"/tmp/tw-roamd.devices"
#else
#define TWR_JSON_FILE	"tw-roamd.json"
#define TWR_DEV_FILE	"tw-roamd.devices"
#endif

/* 每台设备的决定纪录：设备离开这台也保留（退避、次数要一直算到重启） */
struct twr_hist {
	unsigned char mac[6];
	int used;
	long last;
	int k, v;			/* 支持 11k／11v：1 是、0 否、-1 不知道 */
	int k_noreply[2];		/* 各频段连续几次问了没回报 */
	int k_dead[2];			/* 在这个频段问了 3 次都没回：先不在这个频段问（另一个频段照常） */
	int rcpi_signed;		/* 这台把 RSSI（有号数 dBm）填在 RCPI 字段 */
	long ask_at;			/* 上次送 Beacon Request */
	int ask_rssi, ask_ch, ask_band, ask_seq, ask_counted;
	long rep_at;			/* 上次收到回报 */
	int rep_new;			/* 有新回报还没比 */
	int nrep;
	struct { unsigned char bssid[6]; int ch, dbm; long at; } rep[TWR_MAX_REP];
	unsigned char cand[6];		/* 确认中的目标 */
	int cand_kind, cand_n;
	long cand_at;
	int pend;			/* 已建议、等结果 */
	unsigned char pend_bssid[6];
	int pend_band, pend_kind, pend_cur, pend_dbm, pend_real;
	long pend_at;
	int ignore_n;			/* 连续不理会次数 */
	long backoff_until;
	int day_n;
	long day_start;
	long back5_at;			/* 上次成功回到 5G */
	int n_sug, n_ok;
	/* 设备页（/tw_api.asp?q=device&mac=）：24 小时信号（每 15 分钟一点）、断线、漫游；时间都是 Unix 秒 */
	long sig_s[TWR_SIG_N];		/* 这一格是第几个 15 分钟（time/900），0＝没有 */
	short sig_v[TWR_SIG_N];
	long sig_cur;			/* 正在累计的格子 */
	int sig_sum, sig_cnt;
	long gone_at;			/* 离开这台的时间（Unix 秒），20 秒后确认是不是换到别台 */
	int gone_rssi, gone_weak;
	int ndisc;
	struct { long ts; char reason[48]; } disc[TWR_DEV_LOG];
	int nroam;
	struct { long ts; char from[28], to[28]; int rf, rt; } roam[TWR_DEV_LOG];
	int dirty;			/* 设备档要重写 */
};

static struct twr_hist g_hist[TWR_MAX_HIST];
static struct twr_drv_caps g_caps;
static int g_mode = TWR_MODE_OBSERVE;	/* 实际模式（超过上限时会自动降回观察） */
static int g_mode_cfg = TWR_MODE_OBSERVE;	/* nvram 设置的模式 */
static int g_token = 1;
/* 同一个频段一次只有一个 Beacon Request／BTM 在等响应：MT7603 的量测表会把 500 ms 以前的请求挤掉，
 * BTM 回复的对应也只认清单第一笔（驱动的毛病），所以排队一个一个来 */
static long g_ask_busy[2], g_btm_busy[2];
static long g_hour_start;
static int g_hour_n;
static struct { int ask, rep, sug, ok, ign, rej, back5; } g_st;

static const char *
kind_str(int k)
{
	switch (k) {
	case K_CROSS:	return "换 AP";
	case K_TO5:	return "2.4G→5G";
	case K_TO24:	return "5G→2.4G";
	case K_BACK5:	return "回 5G";
	}
	return "?";
}

static int
bidx(int band)
{
	return band == 5 ? 1 : 0;
}

static int
next_token(void)
{
	g_token = g_token % 255 + 1;
	return g_token;
}

/* 决定纪录：系统日志＋事件＋ roam.log（循环） */
static void
roam_log(const char *fmt, ...)
{
	char msg[160], ts[24];
	time_t t = time(NULL);
	va_list ap;
	FILE *fp;
	long sz = 0;

	va_start(ap, fmt);
	vsnprintf(msg, sizeof(msg), fmt, ap);
	va_end(ap);
	event(1, "%s", msg);

	fp = fopen(TWR_ROAMLOG, "a");
	if (!fp) {
#ifndef TWR_TEST
		mkdir("/etc/storage/tw-diag", 0755);
#endif
		fp = fopen(TWR_ROAMLOG, "a");
	}
	if (!fp)
		return;
	strftime(ts, sizeof(ts), "%Y-%m-%d %H:%M:%S", localtime(&t));
	fprintf(fp, "%s ROAM %s\n", ts, msg);
	sz = ftell(fp);
	fclose(fp);
	if (sz > TWR_ROAMLOG_MAX)
		rename(TWR_ROAMLOG, TWR_ROAMLOG ".1");
}

static struct twr_hist *
hist_find(const unsigned char *mac, int create, long now)
{
	int i, oldest = -1;
	for (i = 0; i < TWR_MAX_HIST; i++) {
		if (g_hist[i].used && memcmp(g_hist[i].mac, mac, 6) == 0) {
			g_hist[i].last = now;
			return &g_hist[i];
		}
	}
	if (!create)
		return NULL;
	/* 先用空的；满了就挤掉最久没用、而且没在等结果的 */
	for (i = 0; i < TWR_MAX_HIST; i++) {
		if (!g_hist[i].used) {
			oldest = i;
			break;
		}
		if (!g_hist[i].pend && (oldest < 0 || g_hist[i].last < g_hist[oldest].last))
			oldest = i;
	}
	if (oldest < 0)
		return NULL;
	memset(&g_hist[oldest], 0, sizeof(g_hist[0]));
	memcpy(g_hist[oldest].mac, mac, 6);
	g_hist[oldest].used = 1;
	g_hist[oldest].last = now;
	g_hist[oldest].k = g_hist[oldest].v = -1;
	g_hist[oldest].day_start = now;
	return &g_hist[oldest];
}

/* ---------- 给网页的数据（漫游页、设备页） ---------- */

/* 漫游页的事件（新的在后） */
static struct {
	long ts;
	unsigned char mac[6];
	char type[8];			/* roam（换 AP）／band（同一台换频段） */
	char from[28], to[28];
	int rf, rt;
} g_rev[TWR_MAX_REV];
static int g_rev_n, g_rev_head;

static void
roam_note(const unsigned char *mac, const char *type, const char *from, const char *to, int rf, int rt)
{
	long wall = (long)time(NULL);
	struct twr_hist *h = hist_find(mac, 1, mono_sec());
	int i = g_rev_head;

	memcpy(g_rev[i].mac, mac, 6);
	g_rev[i].ts = wall;
	snprintf(g_rev[i].type, sizeof(g_rev[i].type), "%s", type);
	snprintf(g_rev[i].from, sizeof(g_rev[i].from), "%s", from);
	snprintf(g_rev[i].to, sizeof(g_rev[i].to), "%s", to);
	g_rev[i].rf = rf;
	g_rev[i].rt = rt;
	g_rev_head = (g_rev_head + 1) % TWR_MAX_REV;
	if (g_rev_n < TWR_MAX_REV)
		g_rev_n++;
	if (h) {
		int k;
		if (h->nroam < TWR_DEV_LOG) {
			k = h->nroam++;
		} else {
			memmove(&h->roam[0], &h->roam[1], sizeof(h->roam[0]) * (TWR_DEV_LOG - 1));
			k = TWR_DEV_LOG - 1;
		}
		h->roam[k].ts = wall;
		snprintf(h->roam[k].from, sizeof(h->roam[k].from), "%s", from);
		snprintf(h->roam[k].to, sizeof(h->roam[k].to), "%s", to);
		h->roam[k].rf = rf;
		h->roam[k].rt = rt;
		h->dirty = 1;
	}
}

static void
dev_disc(struct twr_hist *h, long ts, const char *reason)
{
	int k;
	if (h->ndisc < TWR_DEV_LOG) {
		k = h->ndisc++;
	} else {
		memmove(&h->disc[0], &h->disc[1], sizeof(h->disc[0]) * (TWR_DEV_LOG - 1));
		k = TWR_DEV_LOG - 1;
	}
	h->disc[k].ts = ts;
	snprintf(h->disc[k].reason, sizeof(h->disc[k].reason), "%s", reason);
	h->dirty = 1;
}

/* 每 2 秒记一次信号，累计成 15 分钟一点（平均） */
static void
sig_note(struct twr_hist *h, int rssi)
{
	long slot = (long)time(NULL) / TWR_SIG_STEP;
	if (slot != h->sig_cur) {
		if (h->sig_cur && h->sig_cnt) {
			int i = h->sig_cur % TWR_SIG_N;
			h->sig_s[i] = h->sig_cur;
			h->sig_v[i] = (short)(h->sig_sum / h->sig_cnt);
			h->dirty = 1;
		}
		h->sig_cur = slot;
		h->sig_sum = h->sig_cnt = 0;
	}
	h->sig_sum += rssi;
	h->sig_cnt++;
}

/* 离开这台：先记下，20 秒后看是不是出现在别台（那是漫游，不算断线） */
static void
dev_gone(const struct twr_local *c)
{
	struct twr_hist *h;
	if (c->guest)
		return;
	h = hist_find(c->mac, 0, mono_sec());
	if (!h)
		return;
	h->gone_at = (long)time(NULL);
	h->gone_rssi = c->ema;
	h->gone_weak = c->weak_since != 0;
}

static int
on_some_peer(const unsigned char *mac, long now)
{
	int i, j;
	for (i = 0; i < TWR_MAX_PEERS; i++) {
		const struct twr_peer *p = &g_peer[i];
		if (!p->used || now - p->last_seen > TWR_PEER_EXPIRE)
			continue;
		for (j = 0; j < p->ncli; j++)
			if (memcmp(p->cli[j].mac, mac, 6) == 0)
				return 1;
	}
	return 0;
}

static void
gone_check(struct twr_hist *h, long now)
{
	long wall = (long)time(NULL);
	struct twr_local *c;
	char r[48];

	if (!h->gone_at || wall - h->gone_at < 20)
		return;
	c = local_find(h->mac, 0);
	if (!(c && !c->missing) && !on_some_peer(h->mac, now)) {
		if (h->gone_weak)
			snprintf(r, sizeof(r), "信号太弱（%d dBm）", h->gone_rssi);
		else
			snprintf(r, sizeof(r), "脱机（最后 %d dBm）", h->gone_rssi);
		dev_disc(h, h->gone_at, r);
	}
	h->gone_at = 0;
}

/* DHCP 租约的主机名称（没有就空字符串） */
static const char *
client_host(const unsigned char *mac, char *buf, size_t len)
{
	char line[256], m[18], lm[24], ip[48], host[64];
	FILE *fp;

	buf[0] = 0;
	mac2str(mac, m);
	fp = fopen("/tmp/dnsmasq.leases", "r");
	if (!fp)
		return buf;
	while (fgets(line, sizeof(line), fp)) {
		if (sscanf(line, "%*s %23s %47s %63s", lm, ip, host) == 3 && strcasecmp(lm, m) == 0) {
			if (strcmp(host, "*") != 0)
				snprintf(buf, len, "%s", host);
			break;
		}
	}
	fclose(fp);
	return buf;
}

/* JSON 字符串（含引号）；控制字符与引号、反斜线都跳脱 */
static void
json_str(FILE *fp, const char *s)
{
	fputc('"', fp);
	for (; *s; s++) {
		unsigned char ch = (unsigned char)*s;
		if (ch == '"' || ch == '\\')
			fprintf(fp, "\\%c", ch);
		else if (ch < 0x20)
			fprintf(fp, "\\u%04x", ch);
		else
			fputc(ch, fp);
	}
	fputc('"', fp);
}

/* 自己的频段（radio） */
static const struct twr_radio *
own_radio(int band)
{
	int i;
	for (i = 0; i < g_nradio; i++)
		if (g_radio[i].band == band)
			return &g_radio[i];
	return NULL;
}

/* 某个 BSSID 是谁的：本机（*peer＝NULL）或哪台 AP；找不到回程 NULL */
static const struct twr_radio *
radio_by_bssid(const unsigned char *bssid, long now, const struct twr_peer **peer)
{
	int i, j;
	*peer = NULL;
	for (i = 0; i < g_nradio; i++)
		if (memcmp(g_radio[i].bssid, bssid, 6) == 0)
			return &g_radio[i];
	for (i = 0; i < TWR_MAX_PEERS; i++) {
		const struct twr_peer *p = &g_peer[i];
		if (!p->used || now - p->last_seen > TWR_PEER_EXPIRE)
			continue;
		for (j = 0; j < p->nradio; j++)
			if (memcmp(p->radio[j].bssid, bssid, 6) == 0) {
				*peer = p;
				return &p->radio[j];
			}
	}
	return NULL;
}

/* 设备目前频段的候选：同 SSID 的本机另一个频段＋别台 AP 的频段 */
static int
cands_for(int band, struct twr_nbr *out, int max, long now)
{
	const struct twr_radio *me = own_radio(band);
	int i, j, n = 0, my_r;

	if (!me)
		return 0;
	/* Mobility Domain 比特：目前这个频段跟候选都开 802.11r 才算（同 SSID 时 Mobility Domain 一样，见 ralink.c） */
	my_r = strchr(me->cap, 'r') != NULL;
	for (i = 0; i < g_nradio && n < max; i++) {
		if (g_radio[i].band == band || g_radio[i].ssid_hash != me->ssid_hash)
			continue;
		memcpy(out[n].bssid, g_radio[i].bssid, 6);
		out[n].band = g_radio[i].band;
		out[n].ch = g_radio[i].ch;
		out[n].bw = g_radio[i].bw;
		out[n].pref = 0;
		out[n].ft = my_r && strchr(g_radio[i].cap, 'r') != NULL;
		n++;
	}
	for (i = 0; i < TWR_MAX_PEERS; i++) {
		const struct twr_peer *p = &g_peer[i];
		if (!p->used || now - p->last_seen > TWR_PEER_EXPIRE)
			continue;
		for (j = 0; j < p->nradio && n < max; j++) {
			if (p->radio[j].ssid_hash != me->ssid_hash || !p->radio[j].ch)
				continue;
			memcpy(out[n].bssid, p->radio[j].bssid, 6);
			out[n].band = p->radio[j].band;
			out[n].ch = p->radio[j].ch;
			out[n].bw = p->radio[j].bw;
			out[n].pref = 0;
			out[n].ft = my_r && strchr(p->radio[j].cap, 'r') != NULL;
			n++;
		}
	}
	return n;
}

/* 设备回报的某个 BSS 信号（只算这次问之后的），没有就回程 0 */
static int
rep_dbm(const struct twr_hist *h, const unsigned char *bssid)
{
	int i;
	for (i = 0; i < h->nrep; i++)
		if (memcmp(h->rep[i].bssid, bssid, 6) == 0 && h->rep[i].at >= h->ask_at)
			return h->rep[i].dbm;
	return 0;
}

static void
on_bcn_report(const struct twr_drv_ev *ev, long now)
{
	struct twr_hist *h = hist_find(ev->sta, 0, now);
	int i, slot = -1, oldest = 0, dbm = ev->dbm;
	char name[96], b[18];

	if (!h)
		return;
	/* 空的报告（BSSID 全 0 或频道 0）：设备有回（支持 11k），只是这次什么都没量到。
	 * 实测 Mi 10T（2026-11-21 10:09）：RCPI 0 → 照标准是 -110 dBm，以前会被当成一笔量测存起来 */
	if (!ev->ch || !memcmp(ev->bssid, "\0\0\0\0\0\0", 6)) {
		i = bidx(ev->band ? ev->band : h->ask_band);
		h->k_noreply[i] = 0;
		h->k_dead[i] = 0;
		if (ev->band && g_ask_busy[bidx(ev->band)] > now + 1)
			g_ask_busy[bidx(ev->band)] = now + 1;
		event(0, "回报：%s 这次没量到（空的报告）", client_name(ev->sta, name, sizeof(name)));
		return;
	}
	/* 有些设备把 RSSI（有号数 dBm）直接填进 RCPI 字段（实测 Mi 10T：贴近 AP 时报 218，照标准是 -1 dBm，
	 * 当有号数是 -38 dBm，跟它在 2.4G 的信号相符）。照标准换出 -10 dBm 以上（RCPI 200 以上）只有贴着天线
	 * 才可能，看到一次就记住这台、之后一律当有号数；判断错时只会把信号看得比较弱（少建议），不会乱建议。
	 * 不这样做的话，这种设备量到 -80 dBm（176）会被当成 -22 dBm，建议它去收不好的 5G */
	if (!h->rcpi_signed && ev->rcpi >= 200 && ev->rcpi < 255) {
		h->rcpi_signed = 1;
		event(0, "%s 回报的 RCPI 是有号数 dBm（收到 %d），之后照这个换算", client_name(ev->sta, name, sizeof(name)), ev->rcpi);
	}
	if (h->rcpi_signed)
		dbm = (ev->rcpi >= 128 && ev->rcpi < 255) ? ev->rcpi - 256 : 0;
	if (dbm >= 0 || dbm < -110)
		return;
	for (i = 0; i < h->nrep; i++) {
		if (memcmp(h->rep[i].bssid, ev->bssid, 6) == 0)
			slot = i;
		if (h->rep[i].at < h->rep[oldest].at)
			oldest = i;
	}
	if (slot < 0)
		slot = h->nrep < TWR_MAX_REP ? h->nrep++ : oldest;
	memcpy(h->rep[slot].bssid, ev->bssid, 6);
	h->rep[slot].ch = ev->ch;
	h->rep[slot].dbm = dbm;
	h->rep[slot].at = now;
	h->rep_at = now;
	h->rep_new = 1;
	i = bidx(ev->band ? ev->band : h->ask_band);
	h->k_noreply[i] = 0;
	h->k_dead[i] = 0;
	if (ev->band && g_ask_busy[bidx(ev->band)] > now + 1)
		g_ask_busy[bidx(ev->band)] = now + 1;	/* 回来了：再等 1 秒收完同一份报告的其他笔 */
	if (h->k != 1) {
		h->k = 1;
		event(0, "%s 会回 Beacon Report（支持 11k）", client_name(ev->sta, name, sizeof(name)));
	}
	g_st.rep++;
	mac2str(ev->bssid, b);
	event(0, "回报：%s 量到 %s 频道 %d %d dBm", client_name(ev->sta, name, sizeof(name)), b, ev->ch, dbm);
}

static void
on_btm_resp(const struct twr_drv_ev *ev, long now)
{
	struct twr_hist *h = hist_find(ev->sta, 0, now);
	char name[96];

	if (!h || !h->pend || !h->pend_real)
		return;
	if (ev->status != 0) {
		/* 拒绝＝不理会，一样退避 */
		roam_log("结果 %s 拒绝建议（状态 %d）", client_name(ev->sta, name, sizeof(name)), ev->status);
		g_st.rej++;
		h->pend_at = now - TWR_RESULT_SEC - 1;	/* 下一轮当作不理会处理 */
	} else {
		event(0, "%s 接受建议（BTM 回复 0），等它换过去", client_name(ev->sta, name, sizeof(name)));
	}
}

/* 送出建议（或观察模式下只记录） */
static void
suggest(struct twr_local *c, struct twr_hist *h, int kind, const unsigned char *target, int tband, int tdbm, int cur, long now)
{
	const struct twr_peer *peer;
	const struct twr_radio *tr = radio_by_bssid(target, now, &peer);
	struct twr_nbr cand;
	char name[96], where[48];
	int bi = bidx(c->band), real = 0;

	if (!tr)
		return;
	snprintf(where, sizeof(where), "%s%s", peer ? peer->name : "本机", band_str(tr->band));
	if (h->ignore_n >= 3 || now < h->backoff_until)
		return;
	if (now - h->day_start >= 86400) {
		h->day_start = now;
		h->day_n = 0;
	}
	if (h->day_n >= TWR_DAY_MAX)
		return;
	if (h->v == 0 || !g_caps.btm[bi]) {
		/* 设备不支持 11v 或这颗驱动不能送：什么都不做，等它自己换 */
		h->cand_n = 0;
		return;
	}
	if (now - g_hour_start >= 3600) {
		g_hour_start = now;
		g_hour_n = 0;
	}
	if (g_hour_n >= TWR_HOUR_MAX) {
		if (g_mode == TWR_MODE_SUGGEST) {
			g_mode = TWR_MODE_OBSERVE;
			roam_log("这一小时已建议 %d 次，超过上限，自动退回观察模式（重新启动 tw-roamd 才会恢复）", g_hour_n);
		}
		return;
	}

	client_name(c->mac, name, sizeof(name));
	memset(&cand, 0, sizeof(cand));
	memcpy(cand.bssid, tr->bssid, 6);
	cand.band = tr->band;
	cand.ch = tr->ch;
	cand.bw = tr->bw;
	cand.pref = 255;
	cand.ft = own_radio(c->band) && strchr(own_radio(c->band)->cap, 'r') && strchr(tr->cap, 'r');
	if (g_mode == TWR_MODE_SUGGEST) {
		if (now < g_btm_busy[bi])
			return;		/* 另一台的建议还在等响应，下一轮再说（确认次数保留） */
		if (twr_drv_btm_req(c->band, c->mac, &cand, 1, next_token()) == 0) {
			real = 1;
			g_btm_busy[bi] = now + 12;
		} else {
			event(0, "送 BTM 给 %s 失败（驱动不接受）", name);
		}
	}
	if (kind == K_BACK5)
		roam_log("%s %s 在 2.4G 待了 %ld 秒，%s %d dBm → %s%s，今日第 %d 次", real ? "回5G" : "（观察）会建议回5G",
			 name, now - c->band_since, where, tdbm, where, real ? "" : "（没有送出）", h->day_n + 1);
	else
		roam_log("%s %s %s：目前 %s %d dBm → %s %d dBm（强 %d dB，第 %d 次确认）今日第 %d 次",
			 real ? "建议" : "（观察）会建议", name, kind_str(kind), band_str(c->band), cur, where, tdbm,
			 tdbm - cur, h->cand_n, h->day_n + 1);
	h->pend = 1;
	h->pend_real = real;
	memcpy(h->pend_bssid, tr->bssid, 6);
	h->pend_band = tr->band;
	h->pend_kind = kind;
	h->pend_cur = cur;
	h->pend_dbm = tdbm;
	h->pend_at = now;
	h->cand_n = 0;
	h->day_n++;
	h->n_sug++;
	g_hour_n++;
	g_st.sug++;
	(void)tband;
}

/* 建议之后有没有到目标：本机另一个频段，或目标那台 AP 的 C 行 */
static int
arrived(const struct twr_hist *h, long now)
{
	const struct twr_peer *peer;
	const struct twr_radio *tr = radio_by_bssid(h->pend_bssid, now, &peer);
	int i;

	if (!tr)
		return 0;
	if (!peer) {
		struct twr_local *c = local_find(h->mac, 0);
		return c && !c->missing && c->band == h->pend_band;
	}
	for (i = 0; i < peer->ncli; i++)
		if (memcmp(peer->cli[i].mac, h->mac, 6) == 0 && peer->cli[i].band == tr->band)
			return 1;
	return 0;
}

static void
check_result(struct twr_hist *h, long now)
{
	char name[96];

	if (!h->pend)
		return;
	if (arrived(h, now)) {
		roam_log("结果 %s %ld 秒后到 %s（%s）%s", client_name(h->mac, name, sizeof(name)), now - h->pend_at,
			 band_str(h->pend_band), kind_str(h->pend_kind), h->pend_real ? "" : "（观察模式，设备自己换的）");
		if (h->pend_real) {
			h->ignore_n = 0;
			h->backoff_until = 0;
			h->n_ok++;
			g_st.ok++;
			if (h->pend_kind == K_BACK5)
				g_st.back5++;
		}
		if (h->pend_kind == K_BACK5 || h->pend_kind == K_TO5)
			h->back5_at = now;
		h->pend = 0;
		return;
	}
	if (now - h->pend_at <= TWR_RESULT_SEC)
		return;
	h->pend = 0;
	if (!h->pend_real) {
		/* 观察模式：没送出，不算不理会；10 分钟内不再重复同样的「会建议」 */
		h->backoff_until = now + 600;
		return;
	}
	h->ignore_n++;
	g_st.ign++;
	h->backoff_until = now + (h->ignore_n == 1 ? 600 : h->ignore_n == 2 ? 3600 : 86400);
	roam_log("结果 %s 不理会（第 %d 次）→ %s内不再建议%s", client_name(h->mac, name, sizeof(name)), h->ignore_n,
		 h->ignore_n == 1 ? "10 分钟" : h->ignore_n == 2 ? "1 小时" : "24 小时",
		 h->ignore_n >= 3 ? "；这次开机期间不再建议它" : "");
}

static int
prio(int k)
{
	return k == K_BACK5 ? 4 : k == K_CROSS ? 3 : k == K_TO5 ? 2 : k == K_TO24 ? 1 : 0;
}

/* 用设备量到的数字比：回程目标种类，target／tdbm／cur 填结果；没有就回程 0 */
static int
compare(const struct twr_local *c, const struct twr_hist *h, unsigned char *target, int *tdbm, int *cur, long now)
{
	const struct twr_radio *me = own_radio(c->band);
	const struct twr_peer *peer;
	int i, best_k = 0, best_d = -200, d, own = 0;

	if (!me)
		return 0;
	/* 目前连接的信号：设备量到自己这台的值优先，没有就用 AP 听到的 */
	d = rep_dbm(h, me->bssid);
	*cur = d ? d : c->ema;

	for (i = 0; i < h->nrep; i++) {
		const struct twr_radio *r;
		int k = 0;
		if (h->rep[i].at < h->ask_at || memcmp(h->rep[i].bssid, me->bssid, 6) == 0)
			continue;
		r = radio_by_bssid(h->rep[i].bssid, now, &peer);
		if (!r || r->ssid_hash != me->ssid_hash)
			continue;
		d = h->rep[i].dbm;
		own = (peer == NULL);
		if (c->band == 2 && r->band == 5 && seen5_ago(c->mac, now) >= 0 && now - c->band_since >= 60 && d >= -67)
			k = K_BACK5;
		else if (!own && d >= *cur + 10 && d >= -72)
			k = K_CROSS;
		else if (own && c->band == 2 && r->band == 5 && d >= -65)
			k = K_TO5;
		else if (own && c->band == 5 && r->band == 2 && *cur <= -75 && d >= *cur + 15 &&
			 (now - h->back5_at >= 600 || *cur <= -78))
			k = K_TO24;
		/* 优先级：回 5G ＞ 换 AP ＞ 2.4G→5G ＞ 5G→2.4G；同一种选设备量到最强的 */
		if (k && (best_k == 0 || prio(k) > prio(best_k) || (k == best_k && d > best_d))) {
			best_k = k;
			best_d = d;
			memcpy(target, h->rep[i].bssid, 6);
		}
	}
	*tdbm = best_d;
	return best_k;
}

/* 选这次要量的频道：确认中的目标优先；2.4G 上连过 5G 的量 5G；其他轮流 */
static int
pick_channel(const struct twr_local *c, struct twr_hist *h, const struct twr_nbr *cand, int n, long now)
{
	int i, chs[TWR_MAX_CAND], nch = 0, j;

	if (h->cand_n == 1) {
		const struct twr_peer *peer;
		const struct twr_radio *r = radio_by_bssid(h->cand, now, &peer);
		if (r)
			return r->ch;
	}
	for (i = 0; i < n; i++) {
		if (c->band == 2 && seen5_ago(c->mac, now) >= 0 && cand[i].band != 5)
			continue;
		for (j = 0; j < nch; j++)
			if (chs[j] == cand[i].ch)
				break;
		if (j == nch)
			chs[nch++] = cand[i].ch;
	}
	if (!nch)
		for (i = 0; i < n; i++) {
			for (j = 0; j < nch; j++)
				if (chs[j] == cand[i].ch)
					break;
			if (j == nch)
				chs[nch++] = cand[i].ch;
		}
	if (!nch)
		return 0;
	return chs[(h->ask_seq++) % nch];
}

static void
decide_one(struct twr_local *c, long now)
{
	struct twr_hist *h;
	struct twr_nbr cand[TWR_MAX_CAND];
	int n, bi = bidx(c->band), k, tdbm, cur, min_conn;
	unsigned char target[6];
	char name[96];

	if (c->guest || c->missing)
		return;
	h = hist_find(c->mac, 1, now);
	if (!h)
		return;
	sig_note(h, c->ema);
	h->gone_at = 0;		/* 还在（或又回来了） */
	if (h->k < 0 || h->v < 0) {
		int kk = -1, vv = -1;
		twr_drv_sta_caps(c->band, c->mac, &kk, &vv);
		if (h->k < 0 && kk >= 0)
			h->k = kk;
		if (h->v < 0 && vv >= 0)
			h->v = vv;
	}
	check_result(h, now);
	if (h->pend)
		return;
	n = cands_for(c->band, cand, TWR_MAX_CAND, now);
	if (!n) {
		h->cand_n = 0;
		return;
	}

	/* 有新回报：比 */
	if (h->rep_new) {
		h->rep_new = 0;
		k = compare(c, h, target, &tdbm, &cur, now);
		if (!k) {
			h->cand_n = 0;
		} else if (h->cand_n && memcmp(h->cand, target, 6) == 0 && now - h->cand_at >= 8 && now - h->cand_at <= 120) {
			h->cand_n++;
			h->cand_at = now;
		} else {
			memcpy(h->cand, target, 6);
			h->cand_kind = k;
			h->cand_n = 1;
			h->cand_at = now;
		}
		if (k && h->cand_n >= 2 && !c->psm)
			suggest(c, h, k, target, 0, tdbm, cur, now);
		if (h->pend)
			return;
	}

	/* 问了没回：同一个频段连续 3 次就先不在这个频段问；两个频段都这样才当作不支持 11k
	 * （只在这颗驱动收得到回报时才判断）。2026-11-21 实测：Mi 10T 在 D3 的 2.4G 每次都回，
	 * 在 5G（MT7612）问 3 次都没回；以前整台当作不支持，回到 2.4G 后也不再问，回 5G 的建议就没了 */
	if (h->ask_at && !h->ask_counted && now - h->ask_at >= 10 && h->rep_at < h->ask_at && g_caps.bcn_rep[bidx(h->ask_band)]) {
		int ab = bidx(h->ask_band);
		h->ask_counted = 1;
		if (++h->k_noreply[ab] >= 3 && h->k < 0 && !h->k_dead[ab]) {
			h->k_dead[ab] = 1;
			event(0, "%s 在 %s 问了 3 次都没回 Beacon Report，这个频段先不问（另一个频段照常）",
				client_name(c->mac, name, sizeof(name)), ab ? "5G" : "2.4G");
		}
		if (h->k < 0 && h->k_dead[0] && h->k_dead[1]) {
			h->k = 0;
			event(0, "%s 两个频段都没回 Beacon Report，当作不支持 11k", client_name(c->mac, name, sizeof(name)));
		}
	}

	/* 备案（设备不回 Beacon Report、驱动收不到回报）：只做回 5G，用 AP 听到的 2.4G 信号估 */
	if ((h->k == 0 || h->k_dead[bi] || !g_caps.bcn_rep[bi]) && c->band == 2 && seen5_ago(c->mac, now) >= 0 &&
	    now - c->band_since >= 60 && !c->psm) {
		const struct twr_radio *r5 = own_radio(5);
		if (r5 && c->ema >= -58 && c->ema >= c->drop_rssi + 8) {
			if (now - c->fb_at >= 10) {
				c->fb_n++;
				c->fb_at = now;
			}
			if (c->fb_n >= 2) {
				h->cand_n = 2;
				suggest(c, h, K_BACK5, r5->bssid, 5, c->ema - 8, c->ema, now);
				c->fb_n = 0;
			}
		} else {
			c->fb_n = 0;
		}
		return;
	}

	/* 问（送 Beacon Request） */
	if (h->k == 0 || h->k_dead[bi] || !g_caps.bcn_req[bi] || c->psm || h->ignore_n >= 3 || now < h->backoff_until)
		return;
	min_conn = (c->band == 2 && seen5_ago(c->mac, now) >= 0) ? 60 : 120;
	if (now - c->band_since < min_conn)
		return;
	if (!(h->cand_n == 1 && now - h->ask_at >= 10) &&
	    !(now - h->ask_at >= 60 && (!h->ask_at || abs(c->ema - h->ask_rssi) >= 6 || now - h->ask_at >= 600)))
		return;
	if (g_mode == TWR_MODE_SUGGEST && now < g_ask_busy[bi])
		return;		/* 这个频段有一个 Beacon Request 还在等，下一轮再问 */
	{
		int ch = pick_channel(c, h, cand, n, now);
		if (!ch)
			return;
		h->ask_at = now;
		h->ask_rssi = c->ema;
		h->ask_ch = ch;
		h->ask_band = c->band;
		h->ask_counted = 0;
		if (g_mode == TWR_MODE_SUGGEST) {
			if (twr_drv_bcn_req(c->band, c->mac, ch, NULL, next_token()) == 0) {
				g_ask_busy[bi] = now + 6;
				g_st.ask++;
				event(0, "问：%s 目前 %s %d dBm，量频道 %d", client_name(c->mac, name, sizeof(name)),
				      band_str(c->band), c->ema, ch);
			}
		}
	}
}

/*
 * 每日自动选频要重新启动某个频段前（tw-wifi-acs），先请这个频段上支持 11v 的设备移到本机另一个频段，
 * 重启时才不会断线；之后由平常的「回 5G」把设备请回来。只对同名（SSID 相同）的主网络有效，IoT 网络不动。
 * 驱动一次只能等一个 BTM 回复（g_btm_busy），所以每轮送一台，最多 60 秒；做完写 TWR_EVAC_DONE。
 */
static int g_evac_band;
static long g_evac_until;
static unsigned char g_evac_sent[TWR_MAX_LOCAL][6];
static int g_evac_n, g_evac_skip;
/* g_evac_moved：请回 5G 的名单（声明在 on_entry 前面） */

static void
evacuate_step(long now)
{
	const struct twr_radio *from, *to;
	struct twr_nbr cand;
	char name[64];
	FILE *fp;
	int i, j, left = 0;

	if (!g_evac_band) {
		int band = 0;
		if (!(fp = fopen(TWR_EVAC_REQ, "r")))
			return;
		if (fscanf(fp, "%d", &band) != 1)
			band = 0;
		fclose(fp);
		unlink(TWR_EVAC_REQ);
		unlink(TWR_EVAC_DONE);
		if (band != 2 && band != 5)
			return;
		g_evac_band = band;
		g_evac_until = now + 60;
		g_evac_n = g_evac_skip = 0;
		/* 同一轮 5G 扫描时掉到 2.4G 的已经在名单里，保留（之后一起请回 5G） */
		if (!(band == 5 && g_evac_moved_band == 5 && now - g_scan5_at <= 600))
			g_evac_moved_n = 0;
		g_evac_moved_band = band;
	}
	from = own_radio(g_evac_band);
	to = own_radio(g_evac_band == 5 ? 2 : 5);
	if (from && to && from->ssid_hash == to->ssid_hash && g_caps.btm[bidx(g_evac_band)] && now < g_evac_until) {
		for (i = 0; i < TWR_MAX_LOCAL; i++) {
			struct twr_local *c = &g_local[i];
			struct twr_hist *h;
			int done = 0;
			if (!c->used || c->guest || c->band != g_evac_band)
				continue;
			for (j = 0; j < g_evac_n; j++)
				if (!memcmp(g_evac_sent[j], c->mac, 6))
					done = 1;
			if (done)
				continue;
			h = hist_find(c->mac, 0, now);
			if (h && h->v == 0)
				continue;		/* 确定不支持 11v：换频道时会断线几秒，之后自己连回来 */
			/* 不知道（-1）也送：MT7612 的驱动不回报设备能力；BTM 只是建议，不支持的设备会忽略 */
			left++;
			if (now < g_btm_busy[bidx(g_evac_band)] || g_evac_n >= TWR_MAX_LOCAL)
				continue;
			memset(&cand, 0, sizeof(cand));
			memcpy(cand.bssid, to->bssid, 6);
			cand.band = to->band;
			cand.ch = to->ch;
			cand.bw = to->bw;
			cand.pref = 255;
			cand.ft = strchr(from->cap, 'r') && strchr(to->cap, 'r');
			client_name(c->mac, name, sizeof(name));
			twr_drv_btm_imminent(1);
			j = twr_drv_btm_req(c->band, c->mac, &cand, 1, next_token());
			twr_drv_btm_imminent(0);
			if (j == 0) {
				g_btm_busy[bidx(g_evac_band)] = now + 6;
				memcpy(g_evac_sent[g_evac_n++], c->mac, 6);
				memcpy(g_evac_moved[g_evac_moved_n++], c->mac, 6);
				left--;
				roam_log("每日选频：%s 要换频道或重新启动，请 %s 先移到 %s", band_str(g_evac_band), name, band_str(to->band));
			} else {
				memcpy(g_evac_sent[g_evac_n++], c->mac, 6);
				g_evac_skip++;
				left--;
			}
		}
		if (left > 0)
			return;		/* 还有设备要送，下一轮再送 */
	}
	/* 做完、逾时，或两个频段不同名、驱动不能送：都算结束 */
	if ((fp = fopen(TWR_EVAC_DONE, "w"))) {
		fprintf(fp, "done %d %d %d\n", g_evac_n - g_evac_skip, g_evac_skip, left);
		fclose(fp);
	}
	g_evac_band = 0;
}

/*
 * 每日自动选频把 5G 换好频道（或重新启动完）后（tw-wifi-acs 写 TWR_RETURN_REQ），把刚才 evacuate_step 请到 2.4G
 * 的设备请回 5G。平常的「回 5G」只在建议模式做，观察模式（出厂默认）下被请走的设备会一直留在 2.4G
 * （2026-12-01 D3：每天 04:01 之后手机、电脑都停在 2.4G）。不论模式都做，因为是我们自己请走的；
 * 只送给还在 2.4G 的，最多 90 秒，每台只送一次；设备不理会也不再追。
 */
static int g_ret_on;
static long g_ret_until;
static unsigned char g_ret_done[TWR_MAX_LOCAL];

static void
return_step(long now)
{
	const struct twr_radio *r2, *r5;
	struct twr_nbr cand;
	char name[64];
	FILE *fp;
	int i, left = 0;

	if (!g_ret_on) {
		int band = 0;
		if (!(fp = fopen(TWR_RETURN_REQ, "r")))
			return;
		if (fscanf(fp, "%d", &band) != 1)
			band = 0;
		fclose(fp);
		unlink(TWR_RETURN_REQ);
		if (band != 5 || g_evac_moved_band != 5 || g_evac_moved_n == 0)
			return;
		g_ret_on = 1;
		g_ret_until = now + 90;
		memset(g_ret_done, 0, sizeof(g_ret_done));
		update_radios();	/* 5G 刚换频道，建议里要带新的频道 */
	}
	r2 = own_radio(2);
	r5 = own_radio(5);
	if (r2 && r5 && r2->ssid_hash == r5->ssid_hash && g_caps.btm[bidx(2)] && now < g_ret_until) {
		for (i = 0; i < g_evac_moved_n; i++) {
			struct twr_local *c;
			if (g_ret_done[i])
				continue;
			c = local_find(g_evac_moved[i], 0);
			if (!c || !c->used || c->band != 2) {
				g_ret_done[i] = 1;	/* 已经回 5G、或已经离开 */
				continue;
			}
			left++;
			if (now < g_btm_busy[bidx(2)])
				continue;
			memset(&cand, 0, sizeof(cand));
			memcpy(cand.bssid, r5->bssid, 6);
			cand.band = r5->band;
			cand.ch = r5->ch;
			cand.bw = r5->bw;
			cand.pref = 255;
			cand.ft = strchr(r2->cap, 'r') && strchr(r5->cap, 'r');
			client_name(c->mac, name, sizeof(name));
			if (twr_drv_btm_req(2, c->mac, &cand, 1, next_token()) == 0) {
				g_btm_busy[bidx(2)] = now + 6;
				roam_log("每日选频：5G 换好频道了（%d），请 %s 回 5G", r5->ch, name);
			}
			g_ret_done[i] = 1;
			left--;
		}
		if (left > 0)
			return;
	}
	g_ret_on = 0;
	g_evac_moved_n = 0;
}

static void
decide_all(long now)
{
	int i;

	if (g_mode_cfg < TWR_MODE_OBSERVE)
		return;
	for (i = 0; i < TWR_MAX_LOCAL; i++)
		if (g_local[i].used)
			decide_one(&g_local[i], now);
	/* 离开这台的设备也要看建议结果（换到别台 AP 的情况）；离开 20 秒后确认是断线还是漫游 */
	for (i = 0; i < TWR_MAX_HIST; i++) {
		if (!g_hist[i].used)
			continue;
		if (g_hist[i].pend && !local_find(g_hist[i].mac, 0))
			check_result(&g_hist[i], now);
		gone_check(&g_hist[i], now);
	}
}

/* 11k 邻居清单：有变动才送给驱动（建议模式才做） */
static void
feed_neighbors(long now)
{
	static unsigned int last_sum[2];
	struct twr_nbr list[TWR_MAX_CAND];
	int i, j, n;

	for (i = 0; i < g_nradio; i++) {
		unsigned int sum = 0;
		int bi = bidx(g_radio[i].band);
		if (!g_caps.nbr[bi] || g_mode != TWR_MODE_SUGGEST)
			continue;
		n = cands_for(g_radio[i].band, list, TWR_MAX_CAND, now);
		for (j = 0; j < n; j++)
			sum = sum * 31 + list[j].bssid[5] + (list[j].bssid[4] << 8) + list[j].ch * 65537u;
		sum += n;
		if (sum == last_sum[bi])
			continue;
		if (twr_drv_set_nbr(g_radio[i].band, list, n) == 0) {
			last_sum[bi] = sum;
			event(0, "%s 的邻居清单更新：%d 个", band_str(g_radio[i].band), n);
		}
	}
}

static void
drv_events(long now)
{
	struct twr_drv_ev ev[16];
	int i, n = twr_drv_read(ev, 16);
	for (i = 0; i < n; i++) {
		if (ev[i].type == TWR_EV_BCN_REPORT)
			on_bcn_report(&ev[i], now);
		else if (ev[i].type == TWR_EV_BTM_RESP)
			on_btm_resp(&ev[i], now);
	}
}

/* ---------- 状态档 ---------- */

#ifndef TWR_TEST
#define TWR_NEIGHBORS_FILE	"/tmp/tw-roamd.neighbors"
#else
#define TWR_NEIGHBORS_FILE	"tw-roamd.neighbors"
#endif

static void
radio_line(FILE *fp, const char *indent, const struct twr_radio *r)
{
	char m[18];
	mac2str(r->bssid, m);
	fprintf(fp, "%s%-4s %s  频道 %3d  %3d MHz  %2d 台  SSID %08x  能力 %s\n",
		indent, band_str(r->band), m, r->ch, r->bw, r->ncli, r->ssid_hash, r->cap);
}

/* 11k 邻居清单（docs/ROAM-COOP.md 第 5 节）：每个自己的频段，列出同一个 SSID 的其他频段与别台 AP。
 * 格式：<这台的频段> <候选 BSSID> <频道> <候选频段> <带宽> <来源>；之后由驱动的邻居报告使用 */
static void
write_neighbors(long now)
{
	FILE *fp = fopen(TWR_NEIGHBORS_FILE ".tmp", "w");
	char m[18];
	int i, j, k;

	if (!fp)
		return;
	for (i = 0; i < g_nradio; i++) {
		const struct twr_radio *me = &g_radio[i];
		for (j = 0; j < g_nradio; j++) {
			if (j == i || g_radio[j].ssid_hash != me->ssid_hash)
				continue;
			mac2str(g_radio[j].bssid, m);
			fprintf(fp, "%d %s %d %d %d 本机\n", me->band, m, g_radio[j].ch, g_radio[j].band, g_radio[j].bw);
		}
		for (j = 0; j < TWR_MAX_PEERS; j++) {
			const struct twr_peer *p = &g_peer[j];
			if (!p->used || now - p->last_seen > TWR_PEER_EXPIRE)
				continue;
			for (k = 0; k < p->nradio; k++) {
				if (p->radio[k].ssid_hash != me->ssid_hash)
					continue;
				mac2str(p->radio[k].bssid, m);
				fprintf(fp, "%d %s %d %d %d %s\n", me->band, m, p->radio[k].ch, p->radio[k].band,
					p->radio[k].bw, p->ip);
			}
		}
	}
	fclose(fp);
	rename(TWR_NEIGHBORS_FILE ".tmp", TWR_NEIGHBORS_FILE);
}

/* 设备清单（AP 拓扑图点开看的） */
static void
json_dev(FILE *fp, int *first, const unsigned char *mac, int band, int rssi)
{
	char m[18], host[64];

	mac2str(mac, m);
	client_host(mac, host, sizeof(host));
	fprintf(fp, "%s{\"name\":", *first ? "" : ",");
	json_str(fp, host[0] ? host : m);
	fprintf(fp, ",\"band\":%d,\"rssi\":%d}", band, rssi);
	*first = 0;
}

/* 一台 AP 的角色与接回方式。parent＝接到哪一台（Wi-Fi 用 BSSID 对照得出来；有线看不出来，不写） */
static void
json_info(FILE *fp, const unsigned char *node, const struct twr_info *v, const struct twr_radio *r, int nr, long failover)
{
	const struct twr_radio *mine = g_radio;
	char m[18];
	int i, j, k, same = -1, ch2 = 0, ch5 = 0;

	mac2str(node, m);
	fprintf(fp, ",\"id\":\"%s\"", m);
	for (i = 0; i < nr; i++) {
		if (r[i].band == 5)
			ch5 = r[i].ch;
		else
			ch2 = r[i].ch;
		mac2str(r[i].bssid, m);
		fprintf(fp, ",\"bssid_%s\":\"%s\"", r[i].band == 5 ? "5" : "24", m);
		for (j = 0; j < g_nradio; j++)
			if (mine[j].band == r[i].band)
				same = same == 0 ? 0 : mine[j].ssid_hash == r[i].ssid_hash;
	}
	fprintf(fp, ",\"ch24\":%d,\"ch5\":%d", ch2, ch5);
	if (same >= 0)
		fprintf(fp, ",\"same_ssid\":%s", same ? "true" : "false");
	if (!v->ok)
		return;
	fprintf(fp, ",\"role\":\"%s\",\"fw\":", !v->ap ? "router" : (v->flags & TWI_WIFIONLY) || (v->wifi && !(v->flags & TWI_BACKUP)) ? "wifi" : "wire");
	json_str(fp, v->fw);
	if (v->inet >= 0)
		fprintf(fp, ",\"inet\":%s", v->inet ? "true" : "false");
	if (v->flags & TWI_SYNCSRC)
		fprintf(fp, ",\"sync_src\":true,\"pairing\":%s", (v->flags & TWI_PAIRING) ? "true" : "false");
	if (!v->ap)
		return;
	fprintf(fp, ",\"uplink\":\"%s\",\"loop\":%s,\"backup\":{\"on\":%s,\"ready\":%s}", v->wifi || (v->flags & TWI_WIFIONLY) ? "wifi" : "wire",
		(v->flags & TWI_LOOP) ? "true" : "false", (v->flags & TWI_BACKUP) ? "true" : "false",
		(v->flags & TWI_READY) ? "true" : "false");
	if (v->band) {
		mac2str(v->pbssid, m);
		fprintf(fp, ",\"up_band\":%d,\"up_rssi\":%d,\"up_bssid\":\"%s\"", v->band, v->rssi, m);
	}
	if (v->flags & TWI_FAILOVER)
		fprintf(fp, ",\"failover\":%ld", failover);
	if (v->wifi) {
		const unsigned char *pn = NULL;

		for (j = 0; j < g_nradio; j++)
			if (memcmp(g_radio[j].bssid, v->pbssid, 6) == 0)
				pn = g_node;
		for (k = 0; k < TWR_MAX_PEERS && !pn; k++)
			for (j = 0; g_peer[k].used && j < g_peer[k].nradio; j++)
				if (memcmp(g_peer[k].radio[j].bssid, v->pbssid, 6) == 0)
					pn = g_peer[k].node;
		if (pn && memcmp(pn, node, 6) != 0) {
			mac2str(pn, m);
			fprintf(fp, ",\"parent\":\"%s\"", m);
		}
	}
}

/* 漫游页的数据（/tw_api.asp?q=roam，字段见 docs/HANDOFF-UI.md 第 6 节） */
static void
write_json(long now)
{
	FILE *fp = fopen(TWR_JSON_FILE ".tmp", "w");
	char m[18], host[64];
	int i, j, n24 = 0, n5 = 0, first, peers = g_peer_count(now);
	const struct twr_radio *r2 = own_radio(2), *r5 = own_radio(5);

	if (!fp)
		return;
	for (i = 0; i < TWR_MAX_LOCAL; i++)
		if (g_local[i].used && !g_local[i].missing && !g_local[i].guest) {
			if (g_local[i].band == 5)
				n5++;
			else
				n24++;
		}
	fprintf(fp, "{\"ok\":true,\"available\":true,\"ts\":%ld,\"mode\":\"%s\",\"mode_cfg\":\"%s\",\"weak_dbm\":%d,",
		(long)time(NULL), g_mode == TWR_MODE_SUGGEST ? "steer" : "observe",
		g_mode_cfg == TWR_MODE_SUGGEST ? "steer" : "observe", g_weak_dbm);
	fprintf(fp, "\"driver\":{\"name\":");
	json_str(fp, g_caps.name ? g_caps.name : "");
	for (i = 0; i < 2; i++)
		fprintf(fp, ",\"%s\":{\"ask\":%s,\"report\":%s,\"steer\":%s,\"neighbor\":%s}", i ? "b5" : "b24",
			g_caps.bcn_req[i] ? "true" : "false", g_caps.bcn_rep[i] ? "true" : "false",
			g_caps.btm[i] ? "true" : "false", g_caps.nbr[i] ? "true" : "false");
	fprintf(fp, "},\"stats\":{\"ask\":%d,\"report\":%d,\"suggest\":%d,\"moved\":%d,\"back5\":%d,\"ignored\":%d,\"rejected\":%d,\"hour\":%d,\"hour_max\":%d},",
		g_st.ask, g_st.rep, g_st.sug, g_st.ok, g_st.back5, g_st.ign, g_st.rej, g_hour_n, TWR_HOUR_MAX);

	fprintf(fp, "\"gateway\":\"%s\",", g_info.ap ? nvram_safe_get("lan_gateway_t") : g_ip);
	if (g_info.inet >= 0)
		fprintf(fp, "\"internet\":%s,", g_info.inet ? "true" : "false");
	tw_sync_json(fp, now);
	/* AP 清单：这台在最前面 */
	fprintf(fp, ",\"aps\":[{\"name\":");
	json_str(fp, g_name);
	fprintf(fp, ",\"model\":\"%s\",\"ip\":\"%s\",\"online\":true,\"self\":true,\"clients_24\":%d,\"clients_5\":%d,\"steer_capable\":%s,\"ft\":%s",
		BOARD_NAME, g_ip, n24, n5, (g_caps.btm[0] || g_caps.btm[1]) ? "true" : "false",
		((r2 && strchr(r2->cap, 'r')) || (r5 && strchr(r5->cap, 'r'))) ? "true" : "false");
	json_info(fp, g_node, &g_info, g_radio, g_nradio, now - g_failover_at);
	fprintf(fp, ",\"devs\":[");
	for (i = 0, first = 1; i < TWR_MAX_LOCAL; i++)
		if (g_local[i].used && !g_local[i].missing && !g_local[i].guest)
			json_dev(fp, &first, g_local[i].mac, g_local[i].band, g_local[i].ema);
	fprintf(fp, "]}");
	for (i = 0; i < TWR_MAX_PEERS; i++) {
		const struct twr_peer *p = &g_peer[i];
		int c24 = 0, c5 = 0, v = 0, ft = 0;
		if (!p->used)
			continue;
		for (j = 0; j < p->ncli; j++) {
			if (p->cli[j].band == 5)
				c5++;
			else
				c24++;
		}
		for (j = 0; j < p->nradio; j++) {
			if (strchr(p->radio[j].cap, 'v'))
				v = 1;
			if (strchr(p->radio[j].cap, 'r'))
				ft = 1;
		}
		fprintf(fp, ",{\"name\":");
		json_str(fp, p->name);
		fprintf(fp, ",\"model\":");
		json_str(fp, p->info.ok ? p->info.model : "");
		fprintf(fp, ",\"ip\":");
		json_str(fp, p->ip);
		fprintf(fp, ",\"online\":%s,\"self\":false,\"clients_24\":%d,\"clients_5\":%d,\"steer_capable\":%s,\"ft\":%s",
			 now - p->last_seen <= TWR_PEER_EXPIRE ? "true" : "false", c24, c5, v ? "true" : "false", ft ? "true" : "false");
		json_info(fp, p->node, &p->info, p->radio, p->nradio, now - p->failover_at);
		fprintf(fp, ",\"devs\":[");
		for (j = 0, first = 1; j < p->ncli; j++)
			json_dev(fp, &first, p->cli[j].mac, p->cli[j].band, p->cli[j].rssi);
		fprintf(fp, "]}");
	}

	/* 事件：新的在前 */
	fprintf(fp, "],\"events\":[");
	for (i = 0, first = 1; i < g_rev_n; i++) {
		int k = (g_rev_head - 1 - i + TWR_MAX_REV * 2) % TWR_MAX_REV;
		mac2str(g_rev[k].mac, m);
		client_host(g_rev[k].mac, host, sizeof(host));
		fprintf(fp, "%s{\"ts\":%ld,\"mac\":\"%s\",\"name\":", first ? "" : ",", g_rev[k].ts, m);
		json_str(fp, host[0] ? host : m);
		fprintf(fp, ",\"from\":");
		json_str(fp, g_rev[k].from);
		fprintf(fp, ",\"to\":");
		json_str(fp, g_rev[k].to);
		fprintf(fp, ",\"rssi_from\":%d,\"rssi_to\":%d,\"type\":\"%s\"}", g_rev[k].rf, g_rev[k].rt, g_rev[k].type);
		first = 0;
	}

	/* 建议（设置面的提醒） */
	fprintf(fp, "],\"advice\":[");
	first = 1;
	if (r2 && r5 && r2->ssid_hash != r5->ssid_hash) {
		fprintf(fp, "{\"level\":\"warn\",\"title\":\"2.4G 和 5G 的名称不一样\",\"detail\":\"频段引导与「回 5G」只对同名同密码的网络有效；名称不同时手机会把建议当成换网络而不理会。\"}");
		first = 0;
	}
	if (g_mode_cfg != TWR_MODE_SUGGEST && (g_caps.btm[0] || g_caps.btm[1])) {
		fprintf(fp, "%s{\"level\":\"info\",\"title\":\"可以改成建议模式\",\"detail\":\"这台的驱动能用 11k 请手机量附近的 AP、用 11v 建议它换过去（不会踢人）。目前是观察模式，只记录。\"}", first ? "" : ",");
		first = 0;
	}
	if (g_mode != g_mode_cfg) {
		fprintf(fp, "%s{\"level\":\"warn\",\"title\":\"已自动退回观察模式\",\"detail\":\"这一小时建议次数超过 %d 次；重新启动 tw-roamd（或改一次模式）才会恢复。\"}", first ? "" : ",", TWR_HOUR_MAX);
		first = 0;
	}
	if (peers && !((r2 && strchr(r2->cap, 'r')) || (r5 && strchr(r5->cap, 'r')))) {
		fprintf(fp, "%s{\"level\":\"info\",\"title\":\"家里有 %d 台 AP，快速漫游（802.11r）没开\",\"detail\":\"打开后换 AP 时省掉重新验证；连不上的旧设备请改连 IoT 网络。\"}", first ? "" : ",", peers + 1);
		first = 0;
	}

	/* 连在这台的设备与决定状态 */
	fprintf(fp, "],\"clients\":[");
	for (i = 0, first = 1; i < TWR_MAX_LOCAL; i++) {
		struct twr_local *c = &g_local[i];
		struct twr_hist *h;
		if (!c->used || c->missing || c->guest)
			continue;
		h = hist_find(c->mac, 0, now);
		mac2str(c->mac, m);
		client_host(c->mac, host, sizeof(host));
		fprintf(fp, "%s{\"mac\":\"%s\",\"name\":", first ? "" : ",", m);
		json_str(fp, host[0] ? host : m);
		fprintf(fp, ",\"band\":%d,\"rssi\":%d,\"psm\":%s,\"seen5\":%s,\"k\":%d,\"v\":%d,\"state\":\"%s\",\"suggested\":%d,\"moved\":%d}",
			c->band, c->ema, c->psm ? "true" : "false", seen5_ago(c->mac, now) >= 0 ? "true" : "false",
			h ? h->k : -1, h ? h->v : -1,
			!h ? "" : h->pend ? "pending" : h->ignore_n >= 3 ? "stopped" : now < h->backoff_until ? "backoff" : "",
			h ? h->n_sug : 0, h ? h->n_ok : 0);
		first = 0;
	}
	fprintf(fp, "]}\n");
	fclose(fp);
	rename(TWR_JSON_FILE ".tmp", TWR_JSON_FILE);
}

/* 设备页的数据：每台一行「MAC JSON」（/tw_api.asp?q=device&mac= 找到那一行就原样送出）。
 * 字段：signal{step,start,values[96]}（没有数据的格子是 null）、disconnects[{ts,reason}]、roams[{ts,from,to,rssi_from,rssi_to}] */
static void
write_devices(void)
{
	FILE *fp;
	char m[18];
	long wall = (long)time(NULL), cur = wall / TWR_SIG_STEP;
	int i, j;

	fp = fopen(TWR_DEV_FILE ".tmp", "w");
	if (!fp)
		return;
	for (i = 0; i < TWR_MAX_HIST; i++) {
		struct twr_hist *h = &g_hist[i];
		if (!h->used || (!h->sig_cur && !h->ndisc && !h->nroam))
			continue;
		mac2str(h->mac, m);
		fprintf(fp, "%s {\"ok\":true,\"available\":true,\"mac\":\"%s\",\"signal\":{\"step\":%d,\"start\":%ld,\"values\":[",
			m, m, TWR_SIG_STEP, (cur - TWR_SIG_N + 1) * TWR_SIG_STEP);
		for (j = 0; j < TWR_SIG_N; j++) {
			long s = cur - TWR_SIG_N + 1 + j;
			int k = s % TWR_SIG_N;
			if (s == h->sig_cur && h->sig_cnt)
				fprintf(fp, "%s%d", j ? "," : "", h->sig_sum / h->sig_cnt);
			else if (h->sig_s[k] == s)
				fprintf(fp, "%s%d", j ? "," : "", h->sig_v[k]);
			else
				fprintf(fp, "%snull", j ? "," : "");
		}
		fprintf(fp, "]},\"disconnects\":[");
		for (j = 0; j < h->ndisc; j++) {
			fprintf(fp, "%s{\"ts\":%ld,\"reason\":", j ? "," : "", h->disc[j].ts);
			json_str(fp, h->disc[j].reason);
			fprintf(fp, "}");
		}
		fprintf(fp, "],\"roams\":[");
		for (j = 0; j < h->nroam; j++) {
			fprintf(fp, "%s{\"ts\":%ld,\"from\":", j ? "," : "", h->roam[j].ts);
			json_str(fp, h->roam[j].from);
			fprintf(fp, ",\"to\":");
			json_str(fp, h->roam[j].to);
			fprintf(fp, ",\"rssi_from\":%d,\"rssi_to\":%d}", h->roam[j].rf, h->roam[j].rt);
		}
		/* 改善建议：最近 2 小时的平均信号、今天断线次数、2.4G 上的 5G 设备 */
		fprintf(fp, "],\"advice\":[");
		{
			int sum = 0, cnt = 0, today = 0, first = 1, k;
			struct twr_local *c = local_find(h->mac, 0);
			for (j = 0; j < 8; j++) {
				long s = cur - j;
				k = s % TWR_SIG_N;
				if (s == h->sig_cur && h->sig_cnt) {
					sum += h->sig_sum / h->sig_cnt;
					cnt++;
				} else if (h->sig_s[k] == s) {
					sum += h->sig_v[k];
					cnt++;
				}
			}
			for (j = 0; j < h->ndisc; j++)
				if (wall - h->disc[j].ts < 86400)
					today++;
			if (cnt >= 2 && sum / cnt <= -75) {
				fprintf(fp, "{\"title\":\"信号偏弱（最近 2 小时平均 %d dBm）\",\"detail\":\"%s\",\"action\":\"看 Wi-Fi 设置\",\"href\":\"tw_wifi.asp#roam\"}",
					sum / cnt, g_peer_count(mono_sec()) ? "家里有其他 AP：可以把漫游中控改成建议模式，支持 11v 的设备会被建议换到比较近的 AP。" :
					"把路由器放高、放在比较中间的位置，或在信号弱的地方加一台 padavan-tw AP（同名同密码）。");
				first = 0;
			}
			if (today >= 3) {
				fprintf(fp, "%s{\"title\":\"今天断线 %d 次\",\"detail\":\"常在信号弱的地方断线时，先改善信号；旧设备看到 802.11r 连不上时，请改连 IoT 网络。\",\"action\":\"看 Wi-Fi 设置\",\"href\":\"tw_wifi.asp\"}",
					first ? "" : ",", today);
				first = 0;
			}
			if (c && !c->missing && !c->guest && c->band == 2 && seen5_ago(h->mac, mono_sec()) >= 0 && c->ema >= -55) {
				fprintf(fp, "%s{\"title\":\"可以用 5G\",\"detail\":\"这台设备连过 5G，现在在 2.4G 而且信号很好（%d dBm）；5G 通常快很多。建议模式会自动建议它回 5G。\",\"action\":\"看漫游设置\",\"href\":\"tw_wifi.asp#roam\"}",
					first ? "" : ",", c->ema);
				first = 0;
			}
		}
		fprintf(fp, "]}\n");
		h->dirty = 0;
	}
	fclose(fp);
	rename(TWR_DEV_FILE ".tmp", TWR_DEV_FILE);
}

static void
write_status(long now)
{
	FILE *fp = fopen(TWR_STATUS_FILE ".tmp", "w");
	char name[96], m[18];
	int i, j, n = 0;

	if (!fp)
		return;
	mac2str(g_node, m);
	fprintf(fp, "这台 AP：%s（%s，%s）\n", g_name, g_ip, m);
	if (g_mode == TWR_MODE_SUGGEST)
		fprintf(fp, "建议模式：用 11k 问设备、11v 建议换 AP／频段，永远不踢人\n");
	else if (g_mode_cfg == TWR_MODE_SUGGEST)
		fprintf(fp, "观察模式（设置是建议模式，但%s）\n", (g_caps.btm[0] || g_caps.btm[1]) ? "这一小时建议次数超过上限，已自动退回" : "驱动还不能送 11v 建议");
	else
		fprintf(fp, "观察模式：只记录，不引导设备。弱信号门槛 %d dBm\n", g_weak_dbm);
	fprintf(fp, "驱动：%s｜2.4G 问 %s 回报 %s 建议 %s 邻居清单 %s｜5G 问 %s 回报 %s 建议 %s 邻居清单 %s\n", g_caps.name,
		g_caps.bcn_req[0] ? "✓" : "✗", g_caps.bcn_rep[0] ? "✓" : "✗", g_caps.btm[0] ? "✓" : "✗", g_caps.nbr[0] ? "✓" : g_caps.btm[0] ? "驱动自动" : "✗",
		g_caps.bcn_req[1] ? "✓" : "✗", g_caps.bcn_rep[1] ? "✓" : "✗", g_caps.btm[1] ? "✓" : "✗", g_caps.nbr[1] ? "✓" : g_caps.btm[1] ? "驱动自动" : "✗");
	fprintf(fp, "开机以来：问 %d 次、收到回报 %d 次、建议 %d 次、换过去 %d 次（回 5G %d 次）、不理会 %d 次、拒绝 %d 次；这一小时建议 %d／%d 次\n",
		g_st.ask, g_st.rep, g_st.sug, g_st.ok, g_st.back5, g_st.ign, g_st.rej, g_hour_n, TWR_HOUR_MAX);
	for (i = 0; i < g_nradio; i++)
		radio_line(fp, "  ", &g_radio[i]);
	fprintf(fp, "\n");
	fprintf(fp, "连在这台的设备：\n");
	for (i = 0; i < TWR_MAX_LOCAL; i++) {
		struct twr_local *c = &g_local[i];
		if (!c->used || c->missing)
			continue;
		n++;
		fprintf(fp, "  %-40s %-4s%s  %4d dBm  已连接 %u 秒%s%s%s",
			client_name(c->mac, name, sizeof(name)), band_str(c->band), c->guest ? "（IoT）" : "",
			c->ema, c->conn, c->psm ? "  省电中" : "", c->weak_since ? "  ⚠ 信号弱" : "",
			(c->band == 2 && seen5_ago(c->mac, now) >= 0) ? "  24 小时内连过 5G" : "");
		{
			struct twr_hist *h = hist_find(c->mac, 0, now);
			if (h && !c->guest)
				fprintf(fp, "  11k %s 11v %s%s", h->k > 0 ? "✓" : h->k == 0 ? "✗" : "?", h->v > 0 ? "✓" : h->v == 0 ? "✗" : "?",
					h->pend ? "  等建议结果" : h->ignore_n >= 3 ? "  不再建议" : now < h->backoff_until ? "  退避中" : "");
			if (h && !c->guest && h->k != 0 && (h->k_dead[0] || h->k_dead[1]))
				fprintf(fp, "（%s不回）", h->k_dead[0] ? (h->k_dead[1] ? "两边都" : "2.4G ") : "5G ");
			if (h && h->n_sug)
				fprintf(fp, "  建议 %d 次、换过去 %d 次", h->n_sug, h->n_ok);
		}
		fprintf(fp, "\n");
	}
	if (!n)
		fprintf(fp, "  （无）\n");

	fprintf(fp, "\n局域网内的其他 AP：\n");
	n = 0;
	for (i = 0; i < TWR_MAX_PEERS; i++) {
		struct twr_peer *p = &g_peer[i];
		if (!p->used || now - p->last_seen > TWR_PEER_EXPIRE)
			continue;
		n++;
		fprintf(fp, "  %s（%s）2.4G 频道 %d、5G 频道 %d，%d 台设备%s\n", p->name, p->ip, p->ch2, p->ch5, p->ncli,
			p->ver < 2 ? "（旧版，没有频段数据）" : "");
		for (j = 0; j < p->nradio; j++)
			radio_line(fp, "    ", &p->radio[j]);
		for (j = 0; j < p->ncli; j++)
			fprintf(fp, "    %-38s %-4s  %4d dBm\n",
				client_name(p->cli[j].mac, name, sizeof(name)), band_str(p->cli[j].band), p->cli[j].rssi);
	}
	if (!n)
		fprintf(fp, "  （没有找到；其他 AP 也要是 padavan-tw 并打开漫游中控）\n");

	n = 0;
	for (i = 0; i < TWR_SEEN5_MAX; i++)
		if (g_seen5[i].at && now - g_seen5[i].at <= TWR_SEEN5_KEEP)
			n++;
	fprintf(fp, "\n最近 24 小时连过 5G 的设备：%d 台\n", n);
	fclose(fp);
	rename(TWR_STATUS_FILE ".tmp", TWR_STATUS_FILE);
	write_neighbors(now);
	write_json(now);
	{
		static long last_dev;
		if (!last_dev || now - last_dev >= 60) {
			write_devices();
			last_dev = now;
		}
	}
}

/* ---------- 主程序 ---------- */

/* tw_sync.c 的消息记到同一份事件 */
void
twr_note(const char *msg)
{
	event(1, "%s", msg);
}

static void
on_term(int sig)
{
	g_stop = 1;
}

static int
read_br_mac(unsigned char *mac)
{
	return read_if_mac(IFNAME_BR, mac);
}

static void
cat_file(const char *path)
{
	char line[256];
	FILE *fp = fopen(path, "r");
	if (!fp)
		return;
	while (fgets(line, sizeof(line), fp))
		fputs(line, stdout);
	fclose(fp);
}

#ifndef TWR_TEST
/* 有没有别的常驻 tw-roamd（命令行只有程序名称的；tw-roamd status 不算） */
static int
other_instance(void)
{
	DIR *d = opendir("/proc");
	struct dirent *e;
	pid_t self = getpid();
	int found = 0;

	if (!d)
		return 0;
	while (!found && (e = readdir(d))) {
		char path[32], buf[64];
		const char *base;
		pid_t pid = atoi(e->d_name);
		ssize_t n;
		int fd;

		if (pid <= 0 || pid == self)
			continue;
		snprintf(path, sizeof(path), "/proc/%d/cmdline", (int)pid);
		fd = open(path, O_RDONLY);
		if (fd < 0)
			continue;
		n = read(fd, buf, sizeof(buf) - 1);
		close(fd);
		if (n <= 0)
			continue;
		buf[n] = 0;
		base = strrchr(buf, '/');
		base = base ? base + 1 : buf;
		if (strcmp(base, "tw-roamd") == 0 && (size_t)n == strlen(buf) + 1)
			found = 1;
	}
	closedir(d);
	return found;
}
#endif

int
tw_roamd_main(int argc, char **argv)
{
	long now, next_poll = 0, next_report = 0, next_status = 0;
	int s, i;
	FILE *fp;

	if (argc > 1 && strcmp(argv[1], "status") == 0) {
		cat_file(TWR_STATUS_FILE);
		printf("\n最近的事件：\n");
		cat_file(TWR_EVENTS_FILE);
		return 0;
	}
	if (argc > 1) {
		fprintf(stderr, "用法：tw-roamd status（看状态）；常驻程序由 watchdog 依 tw_roam_enable 启动\n");
		return 1;
	}
#ifndef TWR_TEST
	/* 2026-11-22 实机：直接打 tw-roamd（或打错参数）以前会多开一个，两个抢着写状态档、重复送 11k 请求，
	 * 多开的那个结束时还把 pid 档删掉 */
	if (other_instance()) {
		fprintf(stderr, "tw-roamd 已经在运行；看状态用 tw-roamd status\n");
		return 0;
	}
#endif

#ifdef TWR_TEST
	if (getenv("TWR_NODE")) str2mac(getenv("TWR_NODE"), g_node); else
#endif
	if (read_br_mac(g_node) != 0) {
		fprintf(stderr, "tw-roamd：读不到 %s 的 MAC\n", IFNAME_BR);
		return 1;
	}
	br_addr(g_ip, g_bcast);
	/* 名称：「多台 AP」页取的名字（可用中文）优先；computer_name 会拿去当主机名称，只能用英文 */
	load_name();
	i = nvram_get_int("tw_roam_weak");
	if (i <= -50 && i >= -95)
		g_weak_dbm = i;

#ifndef TWR_TEST
	if (daemon(0, 0) < 0)
		return 1;
#endif
	fp = fopen(TWR_PID_FILE, "w");
	if (fp) {
		fprintf(fp, "%d\n", getpid());
		fclose(fp);
	}
	signal(SIGTERM, on_term);
	signal(SIGINT, on_term);
	signal(SIGPIPE, SIG_IGN);

	tw_sync_init(g_node);
	s = make_socket();
	g_mode_cfg = nvram_get_int("tw_roam_enable") >= TWR_MODE_SUGGEST ? TWR_MODE_SUGGEST : TWR_MODE_OBSERVE;
	twr_drv_init(&g_caps);
	g_mode = g_mode_cfg;
	if (g_mode == TWR_MODE_SUGGEST && !g_caps.btm[0] && !g_caps.btm[1]) {
		g_mode = TWR_MODE_OBSERVE;
		event(1, "这台的驱动（%s）还不能送 11v 建议，先用观察模式", g_caps.name);
	}
	g_hour_start = mono_sec();
	event(0, "漫游中控（%s模式）启动：%s %s；驱动 %s", g_mode == TWR_MODE_SUGGEST ? "建议" : "观察", g_name, g_ip, g_caps.name);

	while (!g_stop) {
		struct pollfd pfd[2] = { { s, POLLIN, 0 }, { twr_drv_event_fd(), POLLIN, 0 } };
		now = mono_sec();
		if (now >= next_poll) {
			int before[TWR_MAX_LOCAL];
			for (i = 0; i < TWR_MAX_LOCAL; i++)
				before[i] = g_local[i].used;
			scan5_step(now);
			if (forget_step(now))
				write_json(now);
			poll_local(now);
			for (i = 0; i < TWR_MAX_LOCAL; i++)
				if (before[i] && !g_local[i].used) {
					note_gone(&g_local[i], now);
					dev_gone(&g_local[i]);
				}
			if (g_nradio) {
				decide_all(now);
				evacuate_step(now);
				return_step(now);
			}
			next_poll = now + TWR_POLL_SEC;
		}
		if (s >= 0 && now >= next_report) {
			char ip[16], bc[16];

			br_addr(ip, bc);
			if (ip[0] && strcmp(ip, g_ip) != 0) {
				event(0, "这台的地址换成 %s", ip);
				snprintf(g_ip, sizeof(g_ip), "%s", ip);
				close(s);
				s = make_socket();
			}
			snprintf(g_bcast, sizeof(g_bcast), "%s", bc);
			update_radios();
			update_info(now);
			if (s >= 0)
				send_report(s, now);
			feed_neighbors(now);
			next_report = now + TWR_REPORT_SEC;
		}
		if (s >= 0)
			tw_sync_step(s, g_bcast, now);
		if (now >= next_status) {
			write_status(now);
			next_status = now + TWR_REPORT_SEC;
		}
		if (s < 0) {
			sleep(1);
			s = make_socket();	/* br0 还没有地址时稍后再试 */
			continue;
		}
		if (poll(pfd, pfd[1].fd >= 0 ? 2 : 1, 1000) > 0) {
			if (pfd[0].revents & POLLIN)
				recv_report(s, mono_sec());
			if (pfd[1].fd >= 0 && (pfd[1].revents & POLLIN))
				drv_events(mono_sec());
		}
	}

	if (s >= 0)
		close(s);
	twr_drv_close();
	unlink(TWR_PID_FILE);
	return 0;
}
