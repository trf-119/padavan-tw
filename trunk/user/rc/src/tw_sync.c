/*
 * padavan-tw：多台 AP 的 Wi-Fi 名称／密码同步与统一管理（设计：docs/MULTI-AP.md 第 4 节）
 *
 * 角色（nvram tw_sync）：空白＝不同步、src＝以这台为准、follow＝跟着别台。
 * 主路由器是别的固件时，挑一台 AP 当 src 就好，不一定要是主路由器。
 *
 * 信任：
 * - 配对：src 开 5 分钟的配对时间；follow 用「两边相同的 Wi-Fi 名称＋密码」导出的密钥要一把家庭密钥（随机 32 bytes）。
 *   只有配对时间内、而且知道 Wi-Fi 密码的才拿得到。拿到之后就不再靠 Wi-Fi 密码，所以密码改了照样能同步。
 * - 之后每个消息都用家庭密钥加密＋签章，并带递增序号：旧的消息录下来重放没有用。
 *
 * 消息（UDP，跟 TWR2 同一个端口；旧版看不懂会略过）：
 *   TWS1 <类型> <送的人> <给谁，* 是全部> <随机数> <密文> <签章>
 *   J 要求加入｜K 给家庭密钥（这两个用 Wi-Fi 密码导出的密钥）
 *   C 设置｜M 指令（改名、换频道、重启）｜A 回报（这三个用家庭密钥）
 *
 * 改密码的顺序：src 的 Wi-Fi 重新启动之前先送 C、等回报（tw_sync_before_wifi），用 Wi-Fi 接回的 AP 才收得到。
 */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <stdarg.h>
#include <unistd.h>
#include <signal.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <netinet/in.h>
#include <arpa/inet.h>

#include "rc.h"
#include "tw_sync.h"
#include "tw_crypt.h"

#define TWS_PORT	27330
#define TWS_GROUP	"239.255.77.77"
#define TWS_PAIR_SEC	300
#define TWS_CFG_SEC	60	/* src 每隔多久重送一次设置 */
#define TWS_ACK_SEC	30	/* follow 每隔多久回报一次 */
#define TWS_ONLINE	95
#define TWS_MAX		16
#define TWS_PLAIN	640

enum { M_OFF, M_SRC, M_FOLLOW };
enum { ST_OK, ST_APPLIED, ST_ERR };

static unsigned char s_node[6], s_key[32];
static int s_mode, s_have, s_seq;
static char s_id[20];
static long s_pair_until;		/* src：配对时间到什么时候 */
static long s_push_until, s_next_cfg, s_next_ack, s_next_join, s_next_scan;
static long s_src_seen;
static unsigned char s_src[6];
static int s_state;
/* follow 正在要求加入：这一轮用的密钥与随机数，K 要对得上才收 */
static unsigned char j_key[32], j_nonce[16];
static int j_on, j_turn;
/* 延后应用：先让回报送出去，而且等 src 收齐其他台 */
static long s_apply_at;
static int s_apply_24, s_apply_5, s_reboot;

static struct tws_member { int used; unsigned char mac[6]; long seen; int seq, state; } s_mem[TWS_MAX];
static struct tws_cmd { int used, seq, tries; unsigned char to[6]; char text[200]; long next; } s_cmd[8];

/* ---------- 小工具 ---------- */

static void
m2s(const unsigned char *m, char *o)
{
	sprintf(o, "%02X:%02X:%02X:%02X:%02X:%02X", m[0], m[1], m[2], m[3], m[4], m[5]);
}

static int
s2m(const char *s, unsigned char *m)
{
	unsigned int v[6];
	int i;

	if (strlen(s) != 17 || sscanf(s, "%x:%x:%x:%x:%x:%x", &v[0], &v[1], &v[2], &v[3], &v[4], &v[5]) != 6)
		return -1;
	for (i = 0; i < 6; i++) {
		if (v[i] > 255)
			return -1;
		m[i] = v[i];
	}
	return 0;
}

static void
note(const char *fmt, ...)
{
	char b[200];
	va_list ap;

	va_start(ap, fmt);
	vsnprintf(b, sizeof(b), fmt, ap);
	va_end(ap);
	twr_note(b);
}

static int
rnd(unsigned char *b, size_t n)
{
	FILE *fp = fopen("/dev/urandom", "r");
	size_t r = fp ? fread(b, 1, n, fp) : 0;

	if (fp)
		fclose(fp);
	return r == n ? 0 : -1;
}

static char *
wl(int a, const char *p)
{
	char k[48];

	snprintf(k, sizeof(k), "%s_%s", a ? "wl" : "rt", p);
	return nvram_safe_get(k);
}

static void
wl_set(int a, const char *p, const char *v)
{
	char k[48];

	snprintf(k, sizeof(k), "%s_%s", a ? "wl" : "rt", p);
	nvram_set(k, v);
}

static void
set_seq(int v)
{
	char b[16];

	s_seq = v;
	snprintf(b, sizeof(b), "%d", v);
	nvram_set("tw_sync_seq", b);
}

/* ---------- 封装 ---------- */

static void
subkeys(const unsigned char *base, unsigned char *enc, unsigned char *mac)
{
	twc_hmac(base, 32, "tws-enc", 7, enc);
	twc_hmac(base, 32, "tws-mac", 7, mac);
}

static void
send_msg(int s, const char *bcast, const struct sockaddr_in *one, const unsigned char *base, char type, const unsigned char *to, const char *plain)
{
	unsigned char enc[32], mac[32], nonce[16], d[TWS_PLAIN], tag[32];
	char out[TWS_PLAIN * 2 + 200], me[18], dst[18] = "*", h[33];
	struct sockaddr_in a;
	size_t n = strlen(plain);
	int len;

	if (s < 0 || n >= sizeof(d) || rnd(nonce, 16) != 0)
		return;
	subkeys(base, enc, mac);
	memcpy(d, plain, n);
	twc_xor(enc, nonce, d, n);
	m2s(s_node, me);
	if (to)
		m2s(to, dst);
	twc_hex(nonce, 16, h);
	len = sprintf(out, "TWS1 %c %s %s %s ", type, me, dst, h);
	twc_hex(d, n, out + len);
	len += n * 2;
	twc_hmac(mac, 32, out, len, tag);
	out[len++] = ' ';
	twc_hex(tag, 16, out + len);
	len += 32;
#ifdef TWR_TEST		/* 主机测试：每台一个端口，全部送一遍（给谁由内容的 MAC 决定） */
	{
		const char *p = getenv("TWS_PEERS");

		(void)bcast;
		memset(&a, 0, sizeof(a));
		a.sin_family = AF_INET;
		a.sin_addr.s_addr = htonl(INADDR_LOOPBACK);
		for (; p && *p; p = strchr(p, ',') ? strchr(p, ',') + 1 : "") {
			a.sin_port = htons(atoi(p));
			sendto(s, out, len, 0, (struct sockaddr *)&a, sizeof(a));
		}
		return;
	}
#endif
	if (one) {
		sendto(s, out, len, 0, (const struct sockaddr *)one, sizeof(*one));
		return;
	}
	memset(&a, 0, sizeof(a));
	a.sin_family = AF_INET;
	a.sin_port = htons(TWS_PORT);
	inet_aton(TWS_GROUP, &a.sin_addr);
	sendto(s, out, len, 0, (struct sockaddr *)&a, sizeof(a));
	if (bcast && bcast[0] && inet_aton(bcast, &a.sin_addr))
		sendto(s, out, len, 0, (struct sockaddr *)&a, sizeof(a));
}

/* 核对签章再解密。msg 是整个消息；成功时 plain 是解开的文本 */
static int
open_msg(const char *msg, const unsigned char *base, const char *nonce_h, const char *ct, const char *tag_h, char *plain, size_t cap)
{
	unsigned char enc[32], mac[32], nonce[16], tag[32], want[16];
	int n;

	if (strlen(tag_h) != 32 || strlen(nonce_h) != 32 || twc_unhex(tag_h, want, 16) != 16 || twc_unhex(nonce_h, nonce, 16) != 16)
		return -1;
	subkeys(base, enc, mac);
	twc_hmac(mac, 32, msg, (size_t)(ct - msg) + strlen(ct), tag);
	if (!twc_same(tag, want, 16))
		return -1;
	n = twc_unhex(ct, (unsigned char *)plain, cap - 1);
	if (n < 0)
		return -1;
	twc_xor(enc, nonce, (unsigned char *)plain, n);
	plain[n] = 0;
	return strlen(plain) == (size_t)n ? 0 : -1;
}

/* Wi-Fi 名称＋密码 → 配对密钥。算一次约几十毫秒，记住最近几组 */
static int
pair_key(const char *ssid, const char *psk, unsigned char *out)
{
	static struct { char ssid[33], psk[65]; unsigned char k[32]; } c[4];
	static int at;
	char salt[48];
	int i;

	if (!ssid[0] || strlen(ssid) > 32 || strlen(psk) < 8 || strlen(psk) > 64)
		return -1;
	for (i = 0; i < 4; i++)
		if (c[i].ssid[0] && !strcmp(c[i].ssid, ssid) && !strcmp(c[i].psk, psk)) {
			memcpy(out, c[i].k, 32);
			return 0;
		}
	i = at++ & 3;
	snprintf(salt, sizeof(salt), "tw-sync|%s", ssid);
	twc_pbkdf2(psk, salt, strlen(salt), 4096, c[i].k);
	strcpy(c[i].ssid, ssid);
	strcpy(c[i].psk, psk);
	memcpy(out, c[i].k, 32);
	return 0;
}

/* ---------- 设置内容 ---------- */

static const char *const cfg_keys[] = { "ssid", "wpa_psk", "auth_mode", "wpa_mode", "crypto", "closed" };
#define NKEY	((int)(sizeof(cfg_keys) / sizeof(cfg_keys[0])))

/* 没有密码、企业版（RADIUS）的网络不同步：前者不该自动盖掉别台的密码，后者还有服务器设置要处理 */
static int
band_ok(int a)
{
#if !BOARD_HAS_5G_RADIO
	if (a)
		return 0;
#endif
	return wl(a, "ssid")[0] && strcmp(wl(a, "auth_mode"), "psk") == 0 && strlen(wl(a, "wpa_psk")) >= 8;
}

static int
make_cfg(char *b, size_t cap)
{
	int a, i, n = 0, bands = 0;
	char h[140];

	b[0] = 0;
	for (a = 0; a < 2; a++) {
		if (!band_ok(a))
			continue;
		bands++;
		n += snprintf(b + n, cap - n, "%s", a ? "wl" : "rt");
		for (i = 0; i < NKEY; i++) {
			const char *v = wl(a, cfg_keys[i]);
			size_t l = strlen(v);

			if (l > 64)
				return 0;
			twc_hex((const unsigned char *)v, l, h);
			n += snprintf(b + n, cap - n, " %s", l ? h : "-");
			if (n >= (int)cap)
				return 0;
		}
		n += snprintf(b + n, cap - n, "\n");
	}
	return n < (int)cap ? bands : 0;
}

static void
cfg_id(const char *cfg, char *id)
{
	unsigned char t[32];

	twc_hmac(s_key, 32, cfg, strlen(cfg), t);
	twc_hex(t, 8, id);
}

/* 有变才写；回程：1 有变、0 一样、-1 内容不对 */
static int
apply_band(int a, char v[][66])
{
	static const char *const cr[] = { "aes", "tkip", "tkip+aes" };
	int i, changed = 0;
	size_t l = strlen(v[1]);

	if (!v[0][0] || strlen(v[0]) > 32 || l < 8 || l > 64 || strcmp(v[2], "psk") != 0 ||
	    strlen(v[3]) != 1 || v[3][0] < '0' || v[3][0] > '2' || (strcmp(v[5], "0") != 0 && strcmp(v[5], "1") != 0))
		return -1;
	for (i = 0; i < 3 && strcmp(v[4], cr[i]) != 0; i++)
		;
	if (i == 3)
		return -1;
	for (i = 0; i < NKEY; i++)
		if (strcmp(wl(a, cfg_keys[i]), v[i]) != 0)
			changed = 1;
	/* 用 Wi-Fi 接回同一个名称的：上层的名称、密码也一起换，不然改完就接不回去。
	 * 要在改自己的名称之前比对；名称已经相同、只有密码旧的也要换 */
	if (wl(a, "sta_ssid")[0] && (strcmp(wl(a, "sta_ssid"), wl(a, "ssid")) == 0 || strcmp(wl(a, "sta_ssid"), v[0]) == 0) &&
	    (strcmp(wl(a, "sta_ssid"), v[0]) != 0 || strcmp(wl(a, "sta_wpa_psk"), v[1]) != 0)) {
		wl_set(a, "sta_ssid", v[0]);
		wl_set(a, "sta_wpa_psk", v[1]);
		changed = 1;
	}
	if (changed)
		for (i = 0; i < NKEY; i++)
			wl_set(a, cfg_keys[i], v[i]);
	return changed;
}

static void
apply_cfg(char *cfg, long now)
{
	char *line, *save = NULL;
	int r, any = 0;

	for (line = strtok_r(cfg, "\n", &save); line; line = strtok_r(NULL, "\n", &save)) {
		char v[NKEY][66], *f, *sv = NULL;
		int a, i, n;

		f = strtok_r(line, " ", &sv);
		if (!f || (strcmp(f, "rt") != 0 && strcmp(f, "wl") != 0))
			continue;
		a = f[0] == 'w';
#if !BOARD_HAS_5G_RADIO
		if (a)
			continue;
#endif
		for (i = 0; i < NKEY; i++) {
			f = strtok_r(NULL, " ", &sv);
			n = !f ? -1 : strcmp(f, "-") == 0 ? 0 : twc_unhex(f, (unsigned char *)v[i], 65);
			if (n < 0 || (n && memchr(v[i], 0, n)))
				break;
			v[i][n] = 0;
		}
		if (i < NKEY || (r = apply_band(a, v)) < 0) {
			s_state = ST_ERR;
			note("收到的 %s Wi-Fi 设置不能用，没有应用", a ? "5G" : "2.4G");
			return;
		}
		if (r) {
			any = 1;
			if (a)
				s_apply_5 = 1;
			else
				s_apply_24 = 1;
		}
	}
	if (any) {
		nvram_commit();
		note("Wi-Fi 名称或密码已跟着来源更新，几秒后应用");
		s_apply_at = now + 4;
		s_state = ST_APPLIED;
	} else if (!s_apply_at)
		s_state = ST_OK;
}

/* ---------- 指令 ---------- */

static int
chan_ok(int a, int ch)
{
	if (!a)
		return ch >= 1 && ch <= 13;
	return (ch >= 36 && ch <= 64 && ch % 4 == 0) || (ch >= 100 && ch <= 144 && ch % 4 == 0) || (ch >= 149 && ch <= 165 && ch % 4 == 1);
}

/* 这个频段拿来接上层：频道跟着上层，不能改 */
static int
band_uplinked(int a)
{
	int m = atoi(wl(a, "mode_x"));

	return (m == 3 || m == 4) && wl(a, "sta_ssid")[0];
}

static void
do_cmd(const char *t, long now)
{
	unsigned char nm[33];
	char h[80], b[8];
	int a, ch, n;

	if (strcmp(t, "reboot") == 0) {
		note("收到来源的指令：重启");
		s_reboot = 1;
		s_apply_at = now + 3;
	} else if (sscanf(t, "name %79s", h) == 1 && (n = twc_unhex(h, nm, 32)) > 0 && !memchr(nm, 0, n)) {
		nm[n] = 0;
		for (a = 0; a < n; a++)
			if (nm[a] < ' ')
				return;
		nvram_set("tw_ap_name", (char *)nm);
		nvram_commit();
	} else if (sscanf(t, "chan %d %d", &a, &ch) == 2) {
		a = a == 5;
#if !BOARD_HAS_5G_RADIO
		if (a)
			return;
#endif
		if (!chan_ok(a, ch) || band_uplinked(a))
			return;
		snprintf(b, sizeof(b), "%d", ch);
		if (strcmp(wl(a, "channel"), b) == 0)
			return;
		wl_set(a, "channel", b);
		nvram_commit();
		note("来源把这台的 %s 改到频道 %d", a ? "5G" : "2.4G", ch);
		if (a)
			s_apply_5 = 1;
		else
			s_apply_24 = 1;
		s_apply_at = now + 3;
	}
}

/* 后台写进来的要求，一行一个：pair｜<MAC> reboot｜<MAC> name <hex>｜<MAC> chan <2|5> <频道> */
static void
read_cmds(long now)
{
	char l[240], tmp[64];
	FILE *fp;

	snprintf(tmp, sizeof(tmp), "%s.now", TWS_CMD_FILE);
	if (rename(TWS_CMD_FILE, tmp) != 0)
		return;
	fp = fopen(tmp, "r");
	unlink(tmp);
	if (!fp)
		return;
	while (fgets(l, sizeof(l), fp)) {
		unsigned char m[6];
		int i;

		l[strcspn(l, "\r\n")] = 0;
		if (s_mode != M_SRC || !s_have)
			continue;
		if (strcmp(l, "pair") == 0) {
			s_pair_until = now + TWS_PAIR_SEC;
			continue;
		}
		if (strlen(l) < 20 || l[17] != ' ')
			continue;
		l[17] = 0;
		if (s2m(l, m) != 0)
			continue;
		if (memcmp(m, s_node, 6) == 0) {	/* 这台自己：直接做 */
			do_cmd(l + 18, now);
			continue;
		}
		for (i = 0; i < 8 && s_cmd[i].used; i++)
			;
		if (i == 8)
			break;
		memset(&s_cmd[i], 0, sizeof(s_cmd[i]));
		s_cmd[i].used = 1;
		memcpy(s_cmd[i].to, m, 6);
		snprintf(s_cmd[i].text, sizeof(s_cmd[i].text), "%.190s", l + 18);
	}
	fclose(fp);
}

/* ---------- src ---------- */

static struct tws_member *
member(const unsigned char *mac, int add)
{
	int i, f = -1;

	for (i = 0; i < TWS_MAX; i++) {
		if (s_mem[i].used && memcmp(s_mem[i].mac, mac, 6) == 0)
			return &s_mem[i];
		if (f < 0 || (s_mem[f].used && (!s_mem[i].used || s_mem[i].seen < s_mem[f].seen)))
			f = i;
	}
	if (!add)
		return NULL;
	memset(&s_mem[f], 0, sizeof(s_mem[f]));
	s_mem[f].used = 1;
	memcpy(s_mem[f].mac, mac, 6);
	return &s_mem[f];
}

static void
send_cfg(int s, const char *bcast)
{
	char cfg[TWS_PLAIN - 40], p[TWS_PLAIN];

	if (!make_cfg(cfg, sizeof(cfg)))
		return;
	snprintf(p, sizeof(p), "cfg %d\n%s", s_seq, cfg);
	send_msg(s, bcast, NULL, s_key, 'C', NULL, p);
}

/* 设置变了就加序号、马上送 */
static void
check_cfg(long now)
{
	char cfg[TWS_PLAIN - 40], id[20];

	if (!make_cfg(cfg, sizeof(cfg)))
		return;
	cfg_id(cfg, id);
	if (strcmp(id, s_id) == 0)
		return;
	strcpy(s_id, id);
	nvram_set("tw_sync_cfgid", id);
	set_seq(s_seq + 1);
	nvram_commit();
	s_push_until = now + 4;
}

static void
src_step(int s, const char *bcast, long now)
{
	static long last;
	int i, wait = 0;

	if (now >= s_next_scan || access(TWS_PUSH_FILE, F_OK) == 0) {
		check_cfg(now);
		s_next_scan = now + 5;
	}
	/* 一次只送一个指令：频道、重启都会让那台断一下，不要全家一起断 */
	for (i = 0; i < 8; i++) {
		struct tws_cmd *c = &s_cmd[i];
		char p[TWS_PLAIN];

		if (!c->used)
			continue;
		if (!c->seq) {
			set_seq(s_seq + 1);
			nvram_commit();
			c->seq = s_seq;
		}
		if (now >= c->next) {
			if (c->tries++ >= 5) {
				char m[18];
				m2s(c->to, m);
				note("%s 无响应指令", m);
				c->used = 0;
				break;
			}
			snprintf(p, sizeof(p), "cmd %d\n%s", c->seq, c->text);
			send_msg(s, bcast, NULL, s_key, 'M', c->to, p);
			c->next = now + 2;
		}
		break;
	}
	if (s_push_until) {
		for (i = 0; i < TWS_MAX; i++)
			if (s_mem[i].used && s_mem[i].seen && now - s_mem[i].seen < TWS_ONLINE && s_mem[i].seq < s_seq)
				wait = 1;
		if (now > s_push_until || (!wait && last == s_seq)) {
			s_push_until = 0;
			unlink(TWS_PUSH_FILE);
		} else {
			send_cfg(s, bcast);
			last = s_seq;
			s_next_cfg = now + TWS_CFG_SEC;
		}
	} else {
		unlink(TWS_PUSH_FILE);
		if (now >= s_next_cfg) {
			send_cfg(s, bcast);
			s_next_cfg = now + TWS_CFG_SEC;
		}
	}
}

/* ---------- follow ---------- */

static void
send_ack(int s, const char *bcast, long now)
{
	char p[48];

	snprintf(p, sizeof(p), "ack %d %d", s_seq, s_state);
	send_msg(s, bcast, NULL, s_key, 'A', s_src, p);
	s_next_ack = now + TWS_ACK_SEC;
}

/* 轮流用：这台自己的两个频段、接上层用的两组（刚设成 AP 时只有这组跟主路由器相同） */
static void
send_join(int s, const char *bcast, long now)
{
	char p[48];
	int i;

	s_next_join = now + 3;
	for (i = 0; i < 4; i++) {
		int t = j_turn++ & 3, a = t & 1;
		const char *id = wl(a, t & 2 ? "sta_ssid" : "ssid"), *pw = wl(a, t & 2 ? "sta_wpa_psk" : "wpa_psk");

		if (pair_key(id, pw, j_key) != 0)
			continue;
		if (rnd(j_nonce, 16) != 0)
			return;
		strcpy(p, "join ");
		twc_hex(j_nonce, 16, p + 5);
		j_on = 1;
		send_msg(s, bcast, NULL, j_key, 'J', NULL, p);
		return;
	}
}

static void
apply_now(long now)
{
	if (!s_apply_at || now < s_apply_at)
		return;
	s_apply_at = 0;
	if (s_reboot) {
		s_reboot = 0;
		sys_exit();
		return;
	}
	if (s_apply_24)
		notify_rc(RCN_RESTART_WIFI2);
	if (s_apply_5)
		notify_rc(RCN_RESTART_WIFI5);
	s_apply_24 = s_apply_5 = 0;
	s_state = ST_OK;
	s_next_ack = now + 15;
}

/* ---------- 对外 ---------- */

static void
load(void)
{
	const char *m = nvram_safe_get("tw_sync");
	int mode = strcmp(m, "src") == 0 ? M_SRC : strcmp(m, "follow") == 0 ? M_FOLLOW : M_OFF;
	unsigned char k[33];
	int have = twc_unhex(nvram_safe_get("tw_sync_key"), k, 32) == 32;

	if (mode != s_mode || have != s_have || (have && memcmp(k, s_key, 32) != 0)) {
		if (mode != s_mode) {
			memset(s_mem, 0, sizeof(s_mem));
			memset(s_cmd, 0, sizeof(s_cmd));
			s_pair_until = s_push_until = s_src_seen = 0;
			s_next_cfg = s_next_join = s_next_ack = 0;
			j_on = 0;
		}
		s_mode = mode;
		s_have = have;
		if (have)
			memcpy(s_key, k, 32);
	}
	s_seq = atoi(nvram_safe_get("tw_sync_seq"));
	snprintf(s_id, sizeof(s_id), "%.16s", nvram_safe_get("tw_sync_cfgid"));
	if (s2m(nvram_safe_get("tw_sync_src"), s_src) != 0)
		memset(s_src, 0, 6);
	if (s_mode == M_SRC && !s_have && rnd(s_key, 32) == 0) {
		char h[65];

		twc_hex(s_key, 32, h);
		nvram_set("tw_sync_key", h);
		if (s_seq < 1)
			set_seq(1);
		nvram_commit();
		s_have = 1;
	}
}

void
tw_sync_init(const unsigned char *node)
{
	memcpy(s_node, node, 6);
	load();
}

void
tw_sync_step(int s, const char *bcast, long now)
{
	static long next_load;

	if (now >= next_load) {
		load();
		next_load = now + 5;
	}
	read_cmds(now);
	apply_now(now);
	if (s_mode == M_SRC && s_have)
		src_step(s, bcast, now);
	else if (s_mode == M_FOLLOW && s_have) {
		if (now >= s_next_ack)
			send_ack(s, bcast, now);
	} else if (s_mode == M_FOLLOW && now >= s_next_join)
		send_join(s, bcast, now);
}

int
tw_sync_recv(int s, char *msg, const struct sockaddr_in *from, long now)
{
	char type, src[24], dst[24], nh[40], plain[TWS_PLAIN], *ct, *tag, *body;
	unsigned char sm[6];
	int off = 0, seq, st, i;

	if (strncmp(msg, "TWS1 ", 5) != 0)
		return 0;
	if (sscanf(msg, "TWS1 %c %23s %23s %39s %n", &type, src, dst, nh, &off) != 4 || !off || s2m(src, sm) != 0)
		return 1;
	if (memcmp(sm, s_node, 6) == 0)
		return 1;
	if (strcmp(dst, "*") != 0) {
		unsigned char dm[6];
		if (s2m(dst, dm) != 0 || memcmp(dm, s_node, 6) != 0)
			return 1;
	}
	ct = msg + off;
	tag = strchr(ct, ' ');
	if (!tag)
		return 1;
	*tag++ = 0;

	if (type == 'J') {
		unsigned char k[32];
		char h[65], p[140];

		if (s_mode != M_SRC || !s_have || now >= s_pair_until)
			return 1;
		for (i = 0; i < 2; i++) {
			if (!band_ok(i) || pair_key(wl(i, "ssid"), wl(i, "wpa_psk"), k) != 0 ||
			    open_msg(msg, k, nh, ct, tag, plain, sizeof(plain)) != 0)
				continue;
			if (strncmp(plain, "join ", 5) != 0 || strlen(plain) != 37)
				return 1;
			twc_hex(s_key, 32, h);
			snprintf(p, sizeof(p), "key %s %s %d", h, plain + 5, s_seq);
			send_msg(s, NULL, from, k, 'K', sm, p);
			if (!member(sm, 0)) {
				member(sm, 1);
				note("%s 加入 Wi-Fi 同步", src);
			}
			s_next_cfg = now + 2;
			return 1;
		}
		return 1;
	}
	if (type == 'K') {
		char kh[65], rn[33], mine[33];
		unsigned char k[32];

		if (s_mode != M_FOLLOW || s_have || !j_on || open_msg(msg, j_key, nh, ct, tag, plain, sizeof(plain)) != 0)
			return 1;
		twc_hex(j_nonce, 16, mine);
		if (sscanf(plain, "key %64s %32s %d", kh, rn, &seq) != 3 || strcmp(rn, mine) != 0 || twc_unhex(kh, k, 32) != 32)
			return 1;
		memcpy(s_key, k, 32);
		memcpy(s_src, sm, 6);
		s_have = 1;
		j_on = 0;
		set_seq(seq);
		nvram_set("tw_sync_key", kh);
		nvram_set("tw_sync_src", src);
		nvram_commit();
		s_src_seen = now;
		note("已加入 %s 的 Wi-Fi 同步", src);
		s_next_ack = now;
		return 1;
	}

	if (!s_have || open_msg(msg, s_key, nh, ct, tag, plain, sizeof(plain)) != 0)
		return 1;
	if (type == 'A') {
		struct tws_member *m;

		if (s_mode != M_SRC || sscanf(plain, "ack %d %d", &seq, &st) != 2)
			return 1;
		m = member(sm, 1);
		m->seen = now;
		m->seq = seq;
		m->state = st;
		for (i = 0; i < 8; i++)
			if (s_cmd[i].used && s_cmd[i].seq && memcmp(s_cmd[i].to, sm, 6) == 0 && seq >= s_cmd[i].seq)
				s_cmd[i].used = 0;
		return 1;
	}
	if (s_mode != M_FOLLOW || memcmp(sm, s_src, 6) != 0)
		return 1;
	body = strchr(plain, '\n');
	if (!body)
		return 1;
	*body++ = 0;
	if (type == 'C' && sscanf(plain, "cfg %d", &seq) == 1 && seq >= s_seq) {
		s_src_seen = now;
		if (seq > s_seq) {
			set_seq(seq);
			nvram_commit();
		}
		apply_cfg(body, now);
		send_ack(s, NULL, now);
		/* 组播之外直接回给来源，应用后 Wi-Fi 会断，要确定送到 */
	} else if (type == 'M' && sscanf(plain, "cmd %d", &seq) == 1) {
		s_src_seen = now;
		if (seq > s_seq) {	/* 做过的（重送、重放）只回报，不再做一次 */
			set_seq(seq);
			nvram_commit();
			do_cmd(body, now);
		}
		send_ack(s, NULL, now);
	}
	return 1;
}

/* 放进 I 行的旗标，让其他台知道谁是来源 */
int
tw_sync_flags(long now, int src, int pairing)
{
	return s_mode != M_SRC || !s_have ? 0 : src | (s_pair_until > now ? pairing : 0);
}

void
tw_sync_json(FILE *fp, long now)
{
	static const char *const mn[] = { "off", "src", "follow" };
	char m[18];
	int i, n = 0;

	fprintf(fp, "\"sync\":{\"mode\":\"%s\",\"can\":%s", mn[s_mode], band_ok(0) || band_ok(1) ? "true" : "false");
	if (s_mode == M_SRC) {
		fprintf(fp, ",\"pairing\":%ld,\"members\":[", s_pair_until > now ? s_pair_until - now : 0);
		for (i = 0; i < TWS_MAX; i++) {
			if (!s_mem[i].used)
				continue;
			m2s(s_mem[i].mac, m);
			fprintf(fp, "%s{\"id\":\"%s\",\"state\":\"%s\"}", n++ ? "," : "", m,
				!s_mem[i].seen || now - s_mem[i].seen >= TWS_ONLINE ? "off" : s_mem[i].state == ST_ERR ? "err" :
				s_mem[i].seq < s_seq || s_mem[i].state == ST_APPLIED ? "wait" : "ok");
		}
		fprintf(fp, "]");
	} else if (s_mode == M_FOLLOW) {
		fprintf(fp, ",\"joined\":%s", s_have ? "true" : "false");
		if (s_have) {
			m2s(s_src, m);
			fprintf(fp, ",\"src\":\"%s\",\"ago\":%ld,\"state\":\"%s\"", m, s_src_seen ? now - s_src_seen : -1,
				s_state == ST_ERR ? "err" : s_state == ST_APPLIED ? "wait" : "ok");
		}
	}
	fprintf(fp, "}");
}

void
tw_sync_before_wifi(void)
{
	char cfg[TWS_PLAIN - 40], id[20];
	FILE *fp;
	int i;

	if (strcmp(nvram_safe_get("tw_sync"), "src") != 0 || twc_unhex(nvram_safe_get("tw_sync_key"), s_key, 32) != 32 ||
	    !make_cfg(cfg, sizeof(cfg)))
		return;
	cfg_id(cfg, id);
	if (strcmp(id, nvram_safe_get("tw_sync_cfgid")) == 0 || !pids("tw-roamd"))
		return;
	fp = fopen(TWS_PUSH_FILE, "w");
	if (!fp)
		return;
	fclose(fp);
	for (i = 0; i < 60 && access(TWS_PUSH_FILE, F_OK) == 0; i++)
		usleep(100000);
	unlink(TWS_PUSH_FILE);
}
