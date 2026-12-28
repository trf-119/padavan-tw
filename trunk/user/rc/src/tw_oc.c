/*
 * padavan-tw：自动超频（tw-oc）的用户空间部分。设计见 docs/AUTO-OC.md。
 *
 * 内核（arch/mips/ralink/tw-oc.c）负责开机很早的「这次用哪个频率」，靠一页保留内存（/proc/tw_oc）跟这里交接：
 * 热重启时内存内容还在，断电后是乱的（内核认不出签章就当冷开机，一律用基准 1000 MHz）。
 *
 * 规则（最后计划）：
 *   - 基准 1000 MHz 也是下限，冷开机直接用 1000；校准过、高于 1000 的机器冷开机后热重启一次应用目标频率。
 *   - 一级＝PLL 的一个倍频（40 MHz 晶振 20 MHz、25 MHz 晶振 25 MHz），没有人为上限。
 *   - 校准：从 1000 往上一级一级试，每级热重启进「校准模式」（精简开机：不挂 rwfs、不跑自定义脚本、黑潮不启动），
 *     热机 3 分钟＋压力测试与验算 10 分钟。第一个出问题的频率 F：算错 → 候选 F−1 级；死机 → 候选 F−2 级。
 *     候选确认 1 小时：算错再降 1 级、死机再降 2 级，最低 1000。
 *     校准期间不写 Flash（内核直接挡住 MTD 写入），进度只放保留页；最后回到 1000 MHz 才写 nvram。
 *     例外：每一级热重启去试下一个频率之前，在刚通过测试的频率（或基准频率）短暂解锁，把进度记到 nvram 的 tw_oc_cald。
 *     频率太高时 CPU 整个停住、看门狗也跟着停（CR6608 实测 1120 MHz），只能拔电；冷开机后靠这份记录知道是哪一级，
 *     记成死机、降两级自动继续确认（cal_resume_after_power）。
 *   - 日常：每 10 分钟背景验算一次（低优先权、约 4 秒），算错一次降 1 级；开机 10 分钟内连续死机 2 次降 2 级；
 *     断电冷开机不算死机，除非是在换频率后 10 分钟内。只往下降，不会自己往上；要重新找频率请按「再次完整测试」。
 *
 *   tw-oc status-json        网页用的状态（tw_api.asp?q=cpuoc）
 *   tw-oc api-start [quick]  网页按「开始」：背景运行 start，马上回 JSON
 *   tw-oc api-cancel         网页按「取消」
 *   tw-oc start [--quick] [--inject calc@1060,crash@1080]   开始校准（--inject 只给实机测试状态机用）
 *   tw-oc cancel             同 api-cancel
 *   tw-oc bgcheck [inject]   背景验算一次（rc watchdog 每 10 分钟叫；inject＝假装算错，测试用）
 *   tw-oc calrun             校准模式开机后由 init 启动，跑这一级的测试然后热重启
 */

#include <stdio.h>
#include <stdlib.h>
#include <stdarg.h>
#include <string.h>
#include <strings.h>
#include <errno.h>
#include <fcntl.h>
#include <signal.h>
#include <time.h>
#include <unistd.h>
#include <sys/file.h>
#include <sys/klog.h>
#include <sys/reboot.h>
#include <sys/stat.h>
#include <sys/types.h>
#include <sys/wait.h>

#include "rc.h"

#define OC_PROC		"/proc/tw_oc"
#define OC_DIR		"/tmp/tw_oc"
#define OC_CAL_FLAG	OC_DIR "/cal"		/* 这次是校准模式开机（看门狗、定时重启、LAN 自我修复看这个） */
#define OC_CANCEL	OC_DIR "/cancel"	/* 用户按了取消 */
#define OC_START_JSON	OC_DIR "/start.json"	/* 开始前的检查进度 */
#define OC_TEST_JSON	OC_DIR "/test.json"	/* tw-octest 每 2 秒写的状态 */
#define OC_BG_JSON	OC_DIR "/bg.json"	/* 上次背景验算结果 */
#define OC_EARLY_LOG	OC_DIR "/early.log"	/* syslogd 起来之前的记录 */
#define OC_NOPAGE	OC_DIR "/nopage"	/* 保留页热重启后没有留下来：这台暂时不能超频 */
#define OC_LOCK		OC_DIR "/lock"
#define OC_OCTEST	"/sbin/tw-octest"
#define OC_LOG		"自动超频"

#define OC_UP_WARM	180	/* 每级热机 */
#define OC_UP_DUR	600	/* 每级压力测试与验算 */
#define OC_CF_DUR	3600	/* 候选确认 */
#define OC_Q_WARM	30	/* --quick（实机测试状态机用） */
#define OC_Q_UP		90
#define OC_Q_CF		240
#define OC_GOOD_UP	600	/* 开机 10 分钟内死机才算「开机后死机」 */
#define OC_BG_EVERY	600	/* 背景验算间隔 */
#define OC_DOWN_MAX	8	/* 降频记录最多留几笔 */

struct oc_info {
	int enabled, usable, xtal, step, base, max, applied, cpu, cold, locked, wdt_early;
	int tries, max_tries, target, boot_count;
	char reason[32], state[16], purpose[16], fail[16];
	char data[4100];
};

static int oc_early;	/* 1＝init 早期（syslogd 还没起来，记录先写档） */

/* ---------- 小工具 ---------- */

static void oc_log(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static void oc_log(const char *fmt, ...)
{
	char msg[512];
	va_list ap;
	FILE *fp;

	va_start(ap, fmt);
	vsnprintf(msg, sizeof(msg), fmt, ap);
	va_end(ap);
	if (oc_early) {
		if ((fp = fopen(OC_EARLY_LOG, "a"))) {
			fprintf(fp, "%s\n", msg);
			fclose(fp);
		}
		return;
	}
	logmessage(OC_LOG, "%s", msg);
}

static int oc_read(struct oc_info *o)
{
	char line[4200], *v;
	FILE *fp;

	memset(o, 0, sizeof(*o));
	if (!(fp = fopen(OC_PROC, "r")))
		return -1;
	while (fgets(line, sizeof(line), fp)) {
		line[strcspn(line, "\n")] = 0;
		if (!(v = strchr(line, '=')))
			continue;
		*v++ = 0;
#define I(k, f) else if (!strcmp(line, k)) o->f = atoi(v)
#define S(k, f) else if (!strcmp(line, k)) snprintf(o->f, sizeof(o->f), "%s", v)
		if (0) ;
		I("enabled", enabled); I("usable", usable); I("xtal_mhz", xtal); I("step_mhz", step);
		I("base_mhz", base); I("max_mhz", max); I("applied_mhz", applied); I("cpu_mhz", cpu);
		I("flash_locked", locked); I("wdt_early", wdt_early); I("tries", tries); I("max_tries", max_tries);
		I("target_mhz", target); I("boot_count", boot_count);
		S("reason", reason); S("state", state); S("purpose", purpose); S("fail", fail); S("data", data);
		else if (!strcmp(line, "boot")) o->cold = !strcmp(v, "cold");
#undef I
#undef S
	}
	fclose(fp);
	if (o->step <= 0)
		o->enabled = 0;
	return 0;
}

static int oc_cmd(const char *fmt, ...) __attribute__((format(printf, 1, 2)));
static int oc_cmd(const char *fmt, ...)
{
	char buf[4200];
	va_list ap;
	int fd, n, ok;

	va_start(ap, fmt);
	n = vsnprintf(buf, sizeof(buf), fmt, ap);
	va_end(ap);
	if (n <= 0 || n >= (int)sizeof(buf))
		return -1;
	if ((fd = open(OC_PROC, O_WRONLY)) < 0)
		return -1;
	ok = write(fd, buf, n) == n;
	close(fd);
	return ok ? 0 : -1;
}

/* 保留页的 rc 数据：「k=v;k=v」 */
static int kv_get(const char *d, const char *k, char *out, size_t len)
{
	size_t kl = strlen(k);
	const char *p = d, *e;

	if (len)
		out[0] = 0;
	while (p && *p) {
		if (!strncmp(p, k, kl) && p[kl] == '=') {
			p += kl + 1;
			e = strchr(p, ';');
			if (!e)
				e = p + strlen(p);
			snprintf(out, len, "%.*s", (int)(e - p), p);
			return 1;
		}
		p = strchr(p, ';');
		if (p)
			p++;
	}
	return 0;
}

static long kv_int(const char *d, const char *k)
{
	char v[32];

	return kv_get(d, k, v, sizeof(v)) ? atol(v) : 0;
}

static void kv_set(char *d, size_t len, const char *k, const char *v)
{
	char out[4100], item[4100];
	const char *p = d, *e;
	size_t kl = strlen(k);

	out[0] = 0;
	while (p && *p) {
		e = strchr(p, ';');
		if (!e)
			e = p + strlen(p);
		if (!(strncmp(p, k, kl) == 0 && p[kl] == '=') && e > p) {
			snprintf(item, sizeof(item), "%s%.*s", out[0] ? ";" : "", (int)(e - p), p);
			strncat(out, item, sizeof(out) - strlen(out) - 1);
		}
		p = *e ? e + 1 : NULL;
	}
	if (v && *v) {
		snprintf(item, sizeof(item), "%s%s=%s", out[0] ? ";" : "", k, v);
		strncat(out, item, sizeof(out) - strlen(out) - 1);
	}
	snprintf(d, len, "%s", out);
}

static void kv_seti(char *d, size_t len, const char *k, long v)
{
	char b[24];

	snprintf(b, sizeof(b), "%ld", v);
	kv_set(d, len, k, b);
}

static void kv_append(char *d, size_t len, const char *k, const char *item)
{
	char v[3000], nv[3100];

	kv_get(d, k, v, sizeof(v));
	snprintf(nv, sizeof(nv), "%s%s%s", v, v[0] ? "," : "", item);
	kv_set(d, len, k, nv);
}

/* 这个时间可不可信（还没对时的话是 1970 或编译日期附近） */
static long oc_now(void)
{
	time_t t = time(NULL);

	return t > 1735689600L ? (long)t : 0;	/* 2025-01-01 以后才算 */
}

static void write_text(const char *path, const char *s)
{
	char tmp[128];
	FILE *fp;

	snprintf(tmp, sizeof(tmp), "%s.tmp", path);
	if (!(fp = fopen(tmp, "w")))
		return;
	fputs(s, fp);
	fclose(fp);
	rename(tmp, path);
}

static int read_text(const char *path, char *buf, size_t len)
{
	FILE *fp = fopen(path, "r");
	size_t n;

	buf[0] = 0;
	if (!fp)
		return 0;
	n = fread(buf, 1, len - 1, fp);
	fclose(fp);
	buf[n] = 0;
	while (n && (buf[n - 1] == '\n' || buf[n - 1] == '\r'))
		buf[--n] = 0;
	return n > 0;
}

static void start_status(const char *stage, const char *msg)
{
	char b[512];

	snprintf(b, sizeof(b), "{\"stage\":\"%s\",\"msg\":\"%s\",\"t\":%ld}\n", stage, msg, uptime());
	write_text(OC_START_JSON, b);
}

/* 不经过 rc 的关机流程直接热重启（关机流程会存设置到 Flash；在还没证明算得对的频率不写）。
 * 走 kernel_restart，内核的重启通知会把尝试次数归零（这是「正常重启」，不算死机） */
static void oc_reboot_now(void)
{
	oc_log("热重启以应用新的频率设置");
	sleep(1);
	reboot(RB_AUTOBOOT);
	_exit(0);
}

/* nvram 的降频记录：「时间:从:到:原因」以空白分隔，最新的在后面，最多 OC_DOWN_MAX 次 */
static void down_append(long t, int from, int to, const char *why)
{
	char *old = nvram_safe_get("tw_oc_down"), buf[512], item[64];
	char *p, *ent[OC_DOWN_MAX + 1], tmp[512];
	int n = 0, i;

	snprintf(tmp, sizeof(tmp), "%s", old);
	for (p = strtok(tmp, " "); p && n < OC_DOWN_MAX + 1; p = strtok(NULL, " "))
		ent[n++] = p;
	snprintf(item, sizeof(item), "%ld:%d:%d:%s", t, from, to, why);
	buf[0] = 0;
	for (i = (n >= OC_DOWN_MAX ? n - OC_DOWN_MAX + 1 : 0); i < n; i++) {
		strncat(buf, ent[i], sizeof(buf) - strlen(buf) - 1);
		strncat(buf, " ", sizeof(buf) - strlen(buf) - 1);
	}
	strncat(buf, item, sizeof(buf) - strlen(buf) - 1);
	nvram_set("tw_oc_down", buf);
}

/* 时间不明（0）的降频记录补上大约的时间（开机当下还没对时） */
static int down_fix_time(void)
{
	char tmp[512], buf[512], item[64];
	char *p;
	long now = oc_now(), t;
	int from, to, changed = 0;
	char why[16];

	if (!now || !nvram_match("ntp_ready", "1"))
		return 0;
	snprintf(tmp, sizeof(tmp), "%s", nvram_safe_get("tw_oc_down"));
	buf[0] = 0;
	for (p = strtok(tmp, " "); p; p = strtok(NULL, " ")) {
		if (sscanf(p, "%ld:%d:%d:%15s", &t, &from, &to, why) == 4 && t == 0) {
			snprintf(item, sizeof(item), "%ld:%d:%d:%s", now - uptime(), from, to, why);
			p = item;
			changed = 1;
		}
		if (buf[0])
			strncat(buf, " ", sizeof(buf) - strlen(buf) - 1);
		strncat(buf, p, sizeof(buf) - strlen(buf) - 1);
	}
	if (changed)
		nvram_set("tw_oc_down", buf);
	return changed;
}

/* nvram 里要用的频率（不合理就回基准） */
static int oc_desired(const struct oc_info *o)
{
	int d = nvram_get_int("tw_cpu_mhz");

	if (d <= o->base || d > o->max || (d - o->base) % o->step)
		return o->base;
	return d;
}

/* 热重启到某个频率（日常） */
static int oc_arm_daily(const struct oc_info *o, int mhz, int tries)
{
	if (mhz <= o->base)
		return oc_cmd("idle");
	return oc_cmd("arm daily %d %d", mhz, tries);
}

static void oc_reset_results(const char *why)
{
	nvram_set("tw_cpu_mhz", "1000");
	nvram_set("tw_oc_state", "");
	nvram_set("tw_oc_errmin", "");
	nvram_set("tw_oc_stablemax", "");
	nvram_set("tw_oc_hist", "");
	nvram_set("tw_oc_date", "");
	nvram_set("tw_oc_last", why);
	nvram_set("tw_oc_newfreq", "0");
	nvram_set("tw_oc_bounce", "0");
	nvram_unset("tw_oc_cald");
}

/* ---------- 校准的状态推进（保留页数据） ---------- */

/*
 * 这一级测完之后：kind 0＝通过、1＝算错类（验算不符、性能异常、内核错误消息）、2＝死机类（死机、看门狗、子进程异常结束）、
 * 3＝整台停住（看门狗也没救回来，用户拔电重插后才知道；规则同死机，降两级）
 * 决定下一步并写回 d。回程下一次要开机的「用途」与频率
 */
enum { NX_STEP, NX_CONFIRM, NX_FINISH };
enum { K_OK, K_CALC, K_CRASH, K_HANG };

static int cal_next(const struct oc_info *o, char *d, size_t len, int kind, int *next)
{
	char item[32];
	int F = kv_int(d, "cur"), cand, err;
	char ph[16];
	const char *kn = kind == K_OK ? "ok" : kind == K_CALC ? "calc" : kind == K_CRASH ? "crash" : "hang";

	kv_get(d, "ph", ph, sizeof(ph));
	snprintf(item, sizeof(item), "%d:%s%s", F, strcmp(ph, "confirm") ? "" : "c-", kn);
	kv_append(d, len, "log", item);

	if (kind) {
		err = kv_int(d, "err");
		if (!err || F < err)
			kv_seti(d, len, "err", F);
		if (!kv_int(d, "F")) {
			kv_seti(d, len, "F", F);
			kv_set(d, len, "Ft", kn);
		}
	}

	if (!strcmp(ph, "up")) {
		if (kind == 0) {
			kv_seti(d, len, "pass", F);
			if (F + o->step > o->max) {
				/* 到了 PLL 能表示的上限都没出错（实际上不会发生）：直接确认这个频率 */
				cand = F;
			} else {
				kv_seti(d, len, "cur", F + o->step);
				*next = F + o->step;
				return NX_STEP;
			}
		} else
			cand = F - (kind == 1 ? 1 : 2) * o->step;
	} else {
		/* 确认阶段 */
		if (kind == 0) {
			kv_seti(d, len, "res", F);
			kv_set(d, len, "end", "ok");
			kv_set(d, len, "ph", "finish");
			*next = o->base;
			return NX_FINISH;
		}
		cand = F - (kind == 1 ? 1 : 2) * o->step;
	}

	if (cand <= o->base) {
		kv_seti(d, len, "res", o->base);
		kv_set(d, len, "end", "ok");
		kv_set(d, len, "ph", "finish");
		*next = o->base;
		return NX_FINISH;
	}
	kv_seti(d, len, "cand", cand);
	kv_seti(d, len, "cur", cand);
	kv_set(d, len, "ph", "confirm");
	*next = cand;
	return NX_CONFIRM;
}

static int cal_arm(int nx, int mhz)
{
	if (nx == NX_STEP)
		return oc_cmd("arm cal_step %d 1", mhz);
	if (nx == NX_CONFIRM)
		return oc_cmd("arm cal_confirm %d 1", mhz);
	return oc_cmd("arm cal_finish %d 1", mhz);
}

/*
 * 把校准进度（保留页数据：ph＝阶段、cur＝接下来要试的频率、log＝已经测过的各级）记到 nvram 的 tw_oc_cald。
 * 保留页断电就没了；频率太高时 CPU 整个停住、看门狗也跟着停，只能拔电，这份记录让冷开机后知道是哪一级出事。
 * 只在「刚通过测试的频率」或基准频率调用（算错的频率不写 Flash）。校准模式下内核锁住 Flash，写入那一刻暂时解锁，写完锁回去
 */
static int cal_record(const struct oc_info *o, const char *d)
{
	char rec[4100];
	int r;

	snprintf(rec, sizeof(rec), "%s", d);
	kv_set(rec, sizeof(rec), "relay", NULL);
	nvram_set("tw_oc_cald", rec);
	if (o->locked)
		oc_cmd("unlock");
	r = nvram_commit();
	if (o->locked)
		oc_cmd("lock");
	if (r < 0)
		oc_log("校准：进度写不进 nvram（%d），断电的话只能回到原本的频率", r);
	return r;
}

/*
 * 校准结束（已经在基准频率，证明算得对、Flash 没锁）：写 nvram，再决定日常频率。
 * 回程 1＝已经热重启（不会回来）、0＝继续正常开机
 */
static int cal_finish(const struct oc_info *o, const char *d)
{
	char end[16], why[48], hist[1024];
	int res = kv_int(d, "res"), prev = kv_int(d, "prev"), err = kv_int(d, "err");
	int cand = kv_int(d, "cand"), F = kv_int(d, "F"), use;
	long t0 = kv_int(d, "t0"), el = kv_int(d, "el");

	kv_get(d, "end", end, sizeof(end));
	kv_get(d, "why", why, sizeof(why));
	kv_get(d, "log", hist, sizeof(hist));
	if (prev < o->base || prev > o->max)
		prev = o->base;

	if (!strcmp(end, "ok") && res >= o->base) {
		use = res;
		nvram_set_int("tw_cpu_mhz", use);
		nvram_set_int("tw_oc_stablemax", use);
		if (err)
			nvram_set_int("tw_oc_errmin", err);
		else
			nvram_set("tw_oc_errmin", "");
		nvram_set("tw_oc_hist", hist);
		nvram_set("tw_oc_state", "done");
		nvram_set("tw_oc_last", "ok");
		oc_log("校准完成：稳定极限 %d MHz%s，之后使用 %d MHz", res,
		       err ? "" : "（没有找到出错的频率）", use);
		if (err)
			oc_log("从 %d MHz 开始出错", err);
	} else {
		/* 取消或出错：回到原本的频率；这次测到出错的频率比原本还低的话，用比较低的候选 */
		use = prev;
		if (F && cand && cand < use)
			use = cand < o->base ? o->base : cand;
		if (F && !cand && F <= use)
			use = F - o->step < o->base ? o->base : F - o->step;
		nvram_set_int("tw_cpu_mhz", use);
		if (!strcmp(end, "cancel")) {
			nvram_set("tw_oc_last", "cancel");
			oc_log("校准已取消，回到 %d MHz", use);
		} else {
			snprintf(hist, sizeof(hist), "error:%s", why[0] ? why : "unknown");
			nvram_set("tw_oc_last", hist);
			oc_log("校准没有完成（%s），回到 %d MHz", why[0] ? why : "原因不明", use);
		}
		nvram_set("tw_oc_state", nvram_get_int("tw_oc_stablemax") ? "done" : "");
	}
	nvram_set_int("tw_oc_date", t0 ? t0 + el : oc_now());
	nvram_set("tw_oc_dev", nvram_safe_get("il0macaddr"));
	nvram_set("tw_oc_newfreq", use != prev && use > o->base ? "1" : "0");
	nvram_set("tw_oc_bounce", "0");
	nvram_unset("tw_oc_prev");
	nvram_unset("tw_oc_cald");
	nvram_commit();

	oc_cmd("data ");
	if (use > o->base) {
		oc_arm_daily(o, use, 2);
		oc_reboot_now();
		return 1;
	}
	oc_cmd("idle");
	return 0;
}

/* 校准中在目标频率死机（内核判定 FAILED，现在在基准频率）：推进到下一步 */
static int cal_after_crash(const struct oc_info *o)
{
	char d[4100];
	int nx, next = 0;
	long el;

	snprintf(d, sizeof(d), "%s", o->data);
	el = kv_int(d, "el");
	kv_seti(d, sizeof(d), "el", el + 90);	/* 死机前跑了多久不知道，大约算一次开机 */
	oc_log("校准：%ld MHz 死机或卡住（看门狗重启），开机后改用 %d MHz", kv_int(d, "cur"), o->base);
	nx = cal_next(o, d, sizeof(d), K_CRASH, &next);
	if (nx == NX_FINISH)
		return cal_finish(o, d);
	cal_record(o, d);	/* 现在在基准频率、Flash 没锁 */
	oc_cmd("data %s", d);
	cal_arm(nx, next);
	oc_reboot_now();
	return 1;
}

/*
 * 算错之后要进确认阶段：算错的频率不写 Flash，先热重启回基准频率（cal_finish＋relay=1），
 * 在这里把「接下来确认哪个频率」记到 nvram，再热重启进确认阶段
 */
static int cal_relay(const struct oc_info *o)
{
	char d[4100];
	int cur;

	snprintf(d, sizeof(d), "%s", o->data);
	kv_set(d, sizeof(d), "relay", NULL);
	cur = kv_int(d, "cur");
	cal_record(o, d);
	oc_cmd("data %s", d);
	if (cur <= o->base || cal_arm(NX_CONFIRM, cur)) {
		kv_set(d, sizeof(d), "end", "error");
		kv_set(d, sizeof(d), "why", "relay");
		return cal_finish(o, d);
	}
	oc_log("校准：进度已记录，热重启进确认阶段（%d MHz）", cur);
	oc_reboot_now();
	return 1;
}

/*
 * 冷开机（保留页没了）但 nvram 还在校准中，而且有进度记录：
 * 记录的 cur 是断电前正在试（或正要试）的频率。照「死机断电降两级」：记成整台停住，接着自动继续（确认阶段或结束）。
 * 回程 1＝已处理（可能已经热重启）、0＝没有可用的记录（照旧回到 tw_oc_prev）
 */
static int cal_resume_after_power(const struct oc_info *o)
{
	char d[4100], ph[16], lg[16];
	int F, nx, next = 0;

	snprintf(d, sizeof(d), "%s", nvram_safe_get("tw_oc_cald"));
	kv_get(d, "ph", ph, sizeof(ph));
	F = kv_int(d, "cur");
	if (!strcmp(ph, "finish")) {
		/* 确认已经通过、正要回基准频率写结果时断电：直接写结果 */
		oc_log("校准：确认阶段已经通过，开机后补写结果");
		cal_finish(o, d);
		return 1;
	}
	/*
	 * 还没测完任何一级（第一次热重启就断电）：分不出是第一级就整台停住，还是这台的开机程序会清掉保留页，
	 * 照旧当成被打断（回到原本的频率），不把第一级记成死机
	 */
	if (strcmp(ph, "up") && strcmp(ph, "confirm"))
		return 0;
	if (F <= o->base || F > o->max || (F - o->base) % o->step)
		return 0;
	if (!strcmp(ph, "up") && !kv_get(d, "log", lg, sizeof(lg)))
		return 0;

	oc_log("校准：测试 %d MHz 时整台停住（看门狗没有救回来，是拔电重插后才开机），记成死机", F);
	nx = cal_next(o, d, sizeof(d), K_HANG, &next);
	if (nx == NX_FINISH) {
		cal_finish(o, d);
		return 1;
	}
	cal_record(o, d);	/* 冷开机一律是基准频率、Flash 没锁 */
	oc_cmd("data %s", d);
	if (cal_arm(nx, next)) {
		kv_set(d, sizeof(d), "end", "error");
		kv_set(d, sizeof(d), "why", "kernel");
		cal_finish(o, d);
		return 1;
	}
	oc_log("校准：自动继续，热重启确认 %d MHz（%s）", next, nx == NX_CONFIRM ? "1 小时" : "往上找");
	oc_reboot_now();
	return 1;
}

/* ---------- 开机早期（init_router，syslogd 之前） ---------- */

/*
 * 回程 1＝校准模式开机（init 要精简开机、之后启动 tw-oc calrun）；0＝正常开机。
 * 需要换频率时直接热重启，不会回来
 */
int tw_oc_boot_early(void)
{
	struct oc_info o;
	int desired, newfreq, bounce, to;
	int is_step, is_finish;

	mkdir(OC_DIR, 0755);
	oc_early = 1;
	if (oc_read(&o) < 0) {
		oc_early = 0;
		return 0;
	}
	if (!o.enabled) {
		if (!o.usable)
			oc_log("这次开机不能调整 CPU 频率（%s），使用开机程序设置的频率", o.reason);
		else
			oc_log("没有可用的保留内存页（dts 的 tw_oc_addr），只用 %d MHz", o.base);
		oc_early = 0;
		return 0;
	}

	is_step = !strcmp(o.purpose, "cal_step") || !strcmp(o.purpose, "cal_confirm");
	is_finish = !strcmp(o.purpose, "cal_finish");

	/* 1. 校准进行中 */
	if (is_step) {
		if (!strcmp(o.state, "running") && o.applied == o.target && o.target > o.base) {
			create_file(OC_CAL_FLAG);
			oc_log("校准模式开机：测试 %d MHz（Flash 写入已锁住、精简开机、黑潮暂停）", o.applied);
			oc_early = 0;
			return 1;
		}
		if (!strcmp(o.state, "failed") && !strcmp(o.fail, "tries")) {
			cal_after_crash(&o);
			oc_early = 0;
			return 0;
		}
		/* 其他（频率超出范围等）：结束校准 */
		{
			char d[4100];

			snprintf(d, sizeof(d), "%s", o.data);
			kv_set(d, sizeof(d), "end", "error");
			kv_set(d, sizeof(d), "why", o.fail[0] && strcmp(o.fail, "none") ? o.fail : o.reason);
			cal_finish(&o, d);
			oc_early = 0;
			return 0;
		}
	}
	if (is_finish && strcmp(o.state, "failed") && strcmp(o.state, "idle")) {
		if (kv_int(o.data, "relay"))
			cal_relay(&o);
		else
			cal_finish(&o, o.data);
		oc_early = 0;
		return 0;
	}

	/* 2. nvram 说在校准，保留页却不是：中途断电或被打断。冷开机而且有进度记录 → 记下是哪一级、自动继续 */
	if (nvram_match("tw_oc_state", "cal") && o.cold && nvram_safe_get("tw_oc_cald")[0] &&
	    cal_resume_after_power(&o)) {
		oc_early = 0;
		return 0;
	}
	if (nvram_match("tw_oc_state", "cal")) {
		int prev = nvram_get_int("tw_oc_prev");

		if (prev < o.base || prev > o.max || (prev - o.base) % o.step)
			prev = o.base;
		nvram_set_int("tw_cpu_mhz", prev);
		nvram_set("tw_oc_state", nvram_get_int("tw_oc_stablemax") ? "done" : "");
		nvram_set("tw_oc_last", "interrupted");
		nvram_set_int("tw_oc_date", oc_now());
		nvram_unset("tw_oc_prev");
		nvram_unset("tw_oc_cald");
		nvram_commit();
		oc_log("上次的校准在中途被打断（断电或重启），回到原本的 %d MHz", prev);
	}

	/* 3. 设置是从别台路由器还原的：结果不适用这台 */
	if (nvram_get_int("tw_cpu_mhz") > o.base &&
	    strcasecmp(nvram_safe_get("tw_oc_dev"), nvram_safe_get("il0macaddr"))) {
		oc_reset_results("moved");
		nvram_commit();
		oc_log("超频结果是别台路由器的（设置是还原来的），这台改用 %d MHz，需要重新校准", o.base);
	}

	desired = oc_desired(&o);
	if (nvram_get_int("tw_cpu_mhz") > o.base && desired == o.base) {
		oc_log("设置的 %d MHz 不在这台能用的范围（每级 %d MHz、最高 %d MHz），改用 %d MHz",
		       nvram_get_int("tw_cpu_mhz"), o.step, o.max, o.base);
		oc_reset_results("range");
		nvram_commit();
	}
	newfreq = nvram_get_int("tw_oc_newfreq");
	bounce = nvram_get_int("tw_oc_bounce");

	/* 4. 冷开机（断电、第一次）：一律先用基准频率 */
	if (o.cold) {
		if (bounce) {
			/* 上次冷开机后热重启要应用目标频率，结果保留页没留下来：开机程序会清内存，这台不能用 */
			nvram_set("tw_oc_bounce", "0");
			nvram_commit();
			create_file(OC_NOPAGE);
			oc_log("保留内存页在热重启后没有留下来（开机程序可能会清内存），这次维持 %d MHz", o.base);
			oc_early = 0;
			return 0;
		}
		if (desired <= o.base) {
			oc_early = 0;
			return 0;
		}
		to = desired;
		if (newfreq == 1) {
			/* 换频率后 10 分钟内就断电：算一次死机；再一次（内核尝试次数 1）就降频 */
			nvram_set("tw_oc_newfreq", "2");
			oc_log("换成 %d MHz 后 10 分钟内就断电重启，算一次死机", desired);
		} else if (newfreq >= 2) {
			to = desired - 2 * o.step;
			if (to < o.base)
				to = o.base;
			down_append(0, desired, to, "power");
			nvram_set_int("tw_cpu_mhz", to);
			nvram_set("tw_oc_newfreq", to > o.base ? "1" : "0");
			oc_log("换成 %d MHz 后又在 10 分钟内断电或死机，自动降到 %d MHz", desired, to);
		}
		if (to <= o.base) {
			nvram_commit();
			oc_early = 0;
			return 0;
		}
		nvram_set("tw_oc_bounce", "1");
		nvram_commit();
		oc_cmd("data ");
		oc_arm_daily(&o, to, newfreq == 1 ? 1 : 2);
		oc_log("冷开机用 %d MHz，热重启一次应用 %d MHz", o.base, to);
		oc_reboot_now();
		return 0;
	}

	/* 5. 热开机 */
	if (!strcmp(o.state, "failed")) {
		if (!strcmp(o.purpose, "daily") && !strcmp(o.fail, "tries") && o.target > o.base) {
			to = o.target - 2 * o.step;
			if (to < o.base)
				to = o.base;
			down_append(0, o.target, to, "crash");
			nvram_set_int("tw_cpu_mhz", to);
			nvram_set("tw_oc_newfreq", to > o.base ? "1" : "0");
			nvram_set("tw_oc_bounce", "0");
			nvram_commit();
			oc_log("%d MHz 在开机 10 分钟内连续死机，自动降到 %d MHz", o.target, to);
			oc_cmd("data ");
			if (to > o.base) {
				oc_arm_daily(&o, to, 2);
				oc_reboot_now();
			}
			oc_cmd("idle");
		} else {
			oc_log("内核没有应用 %d MHz（%s），改用 %d MHz", o.target, o.fail, o.base);
			if (nvram_get_int("tw_cpu_mhz") > o.base) {
				oc_reset_results(o.fail);
				nvram_commit();
			}
			oc_cmd("idle");
		}
		oc_early = 0;
		return 0;
	}

	/* 保留页有效但 nvram 的热重启旗标还在：等第一次背景验算通过再清（现在的频率还没证明） */
	if (o.applied == desired || kv_int(o.data, "dnto") == o.applied) {
		if (o.applied > o.base)
			oc_log("使用 %d MHz（热开机）", o.applied);
		oc_early = 0;
		return 0;
	}
	/* 现在的频率跟设置不同（刚冷开机后的热重启以外，例如设置被改、还原默认） */
	if (desired > o.base) {
		oc_cmd("data ");
		oc_arm_daily(&o, desired, 2);
		oc_log("设置是 %d MHz，现在是 %d MHz，热重启应用", desired, o.applied);
		oc_reboot_now();
	} else if (o.applied > o.base) {
		oc_cmd("idle");
		oc_cmd("data ");
		oc_log("设置是 %d MHz，现在是 %d MHz，热重启回到 %d MHz", desired, o.applied, o.base);
		oc_reboot_now();
	}
	oc_cmd("idle");
	oc_early = 0;
	return 0;
}

/* syslogd 起来之后补记开机早期的记录 */
void tw_oc_early_log(void)
{
	char line[600];
	FILE *fp = fopen(OC_EARLY_LOG, "r");

	if (!fp)
		return;
	while (fgets(line, sizeof(line), fp)) {
		line[strcspn(line, "\n")] = 0;
		if (line[0])
			logmessage(OC_LOG, "%s", line);
	}
	fclose(fp);
	unlink(OC_EARLY_LOG);
}

int tw_oc_cal_mode(void)
{
	return access(OC_CAL_FLAG, F_OK) == 0;
}

/* init 在校准模式开机、服务都起来之后调用 */
void tw_oc_start_calrun(void)
{
	doSystem("/sbin/tw-oc calrun >/dev/null 2>&1 &");
}

/* ---------- 跑 tw-octest ---------- */

/* 回程 tw-octest 的结束码；被信号杀掉回程 100＋信号。out（outlen ≥ 2）收到 key=value 输出 */
static int run_octest(char *const argv[], char *out, size_t outlen, int watch_cancel)
{
	int pfd[2], st = 0;
	size_t n = 0;
	ssize_t r;
	pid_t p;

	out[0] = 0;
	if (pipe(pfd) < 0)
		return 5;
	p = fork();
	if (p < 0) {
		close(pfd[0]);
		close(pfd[1]);
		return 5;
	}
	if (p == 0) {
		int nul = open("/dev/null", O_RDWR);

		dup2(nul, 0);
		dup2(pfd[1], 1);
		dup2(nul, 2);
		close(pfd[0]);
		execv(argv[0], argv);
		_exit(5);
	}
	close(pfd[1]);
	fcntl(pfd[0], F_SETFL, O_NONBLOCK);
	for (;;) {
		char junk[256];

		if (n < outlen - 1)
			r = read(pfd[0], out + n, outlen - 1 - n);
		else
			r = read(pfd[0], junk, sizeof(junk));
		if (r > 0) {
			if (n < outlen - 1)
				n += r;
		} else if (r == 0)
			break;
		else if (errno != EAGAIN && errno != EINTR)
			break;
		if (watch_cancel && access(OC_CANCEL, F_OK) == 0) {
			kill(p, SIGTERM);
			watch_cancel = 0;
		}
		if (r <= 0)
			usleep(500000);
	}
	close(pfd[0]);
	out[n] = 0;
	while (waitpid(p, &st, 0) < 0 && errno == EINTR)
		;
	if (WIFSIGNALED(st))
		return 100 + WTERMSIG(st);
	return WIFEXITED(st) ? WEXITSTATUS(st) : 5;
}

static void out_get(const char *out, const char *k, char *v, size_t len)
{
	size_t kl = strlen(k);
	const char *p = out;

	v[0] = 0;
	while (p && *p) {
		if (!strncmp(p, k, kl) && p[kl] == '=') {
			p += kl + 1;
			snprintf(v, len, "%.*s", (int)strcspn(p, "\n"), p);
			return;
		}
		p = strchr(p, '\n');
		if (p)
			p++;
	}
}

/* 内核消息里「CPU 可能算错」的强烈信号数（不含驱动的一般警告，避免误判） */
static int klog_bad_count(void)
{
	static const char *const pat[] = { "Oops", "BUG:", "Unhandled kernel unaligned access", "Cache error",
					   "Reserved instruction in kernel", "Kernel bug detected", NULL };
	int size = klogctl(10, NULL, 0), n, i, cnt = 0;
	char *buf, *p;

	if (size <= 0)
		size = 1 << 17;
	if (!(buf = malloc(size + 1)))
		return 0;
	n = klogctl(3, buf, size);
	if (n > 0) {
		buf[n] = 0;
		for (i = 0; pat[i]; i++)
			for (p = buf; (p = strstr(p, pat[i])); p++)
				cnt++;
	}
	free(buf);
	return cnt;
}

/* ---------- 日常背景验算 ---------- */

static int oc_lock(void)
{
	int fd;

	mkdir(OC_DIR, 0755);
	fd = open(OC_LOCK, O_RDWR | O_CREAT, 0644);
	if (fd < 0)
		return -1;
	if (flock(fd, LOCK_EX | LOCK_NB) < 0) {
		close(fd);
		return -1;
	}
	return fd;	/* 程序结束自动解锁 */
}

/* 目前频率算错：降一级（只改保留页，热重启；新频率开机后第一次验算通过才写 nvram） */
static void daily_calc_error(const struct oc_info *o, const char *detail)
{
	char d[200];
	int to = o->applied - o->step;

	if (to < o->base)
		to = o->base;
	oc_log("背景检查发现计算错误（%s），自动从 %d 降到 %d MHz", detail, o->applied, to);
	snprintf(d, sizeof(d), "dnfrom=%d;dnto=%d;dnt=%ld;dnwhy=calc", o->applied, to, oc_now());
	oc_cmd("data %s", d);
	oc_arm_daily(o, to, 2);
	/* 不经过关机流程（不在算错的频率写 Flash） */
	oc_reboot_now();
}

static int cmd_bgcheck(int inject)
{
	struct oc_info o;
	char *argv[6], out[1024], res[16], detail[256], js[700];
	int rc, commit = 0, lockfd;
	long up = uptime();

	if ((lockfd = oc_lock()) < 0)
		return 0;
	if (oc_read(&o) < 0 || !o.enabled || tw_oc_cal_mode())
		return 0;
	argv[0] = OC_OCTEST;
	argv[1] = "--bg";
	argv[2] = inject ? "--inject-calc" : NULL;
	argv[3] = inject ? "0" : NULL;
	argv[4] = NULL;
	rc = run_octest(argv, out, sizeof(out), 0);
	out_get(out, "result", res, sizeof(res));
	out_get(out, "detail", detail, sizeof(detail));
	snprintf(js, sizeof(js), "{\"t\":%ld,\"up\":%ld,\"mhz\":%d,\"rc\":%d,\"result\":\"%s\"}\n",
		 oc_now(), up, o.applied, rc, res[0] ? res : "error");
	write_text(OC_BG_JSON, js);

	if (rc == 1 || rc == 2 || rc == 4 || (rc >= 100 && rc != 100 + SIGTERM && rc != 100 + SIGKILL)) {
		if (o.applied > o.base)
			daily_calc_error(&o, rc >= 100 ? "测试程序异常结束" : detail);
		else
			oc_log("背景检查在 %d MHz 发现错误（%s）。已经是最低频率，没有再降；若一直出现，可能是硬件问题",
			       o.applied, rc >= 100 ? "测试程序异常结束" : detail);
		return 1;
	}
	if (rc != 0)
		return 0;	/* 内存不足等：这次不算 */

	/* 通过：这个频率证明算得对，待写的 nvram 现在写 */
	if (kv_int(o.data, "dnto") == o.applied && o.applied != nvram_get_int("tw_cpu_mhz")) {
		down_append(kv_int(o.data, "dnt"), kv_int(o.data, "dnfrom"), o.applied, "calc");
		nvram_set_int("tw_cpu_mhz", o.applied);
		nvram_set("tw_oc_newfreq", o.applied > o.base ? "1" : "0");
		commit = 1;
	}
	if (kv_int(o.data, "dnto"))
		oc_cmd("data ");
	if (nvram_get_int("tw_oc_bounce")) {
		nvram_set("tw_oc_bounce", "0");
		commit = 1;
	}
	if (up >= OC_GOOD_UP) {
		oc_cmd("good");
		if (nvram_get_int("tw_oc_newfreq")) {
			nvram_set("tw_oc_newfreq", "0");
			commit = 1;
		}
		if (commit || nvram_get("tw_oc_down"))
			commit |= down_fix_time();
	}
	if (commit)
		nvram_commit();
	return 0;
}

/* rc watchdog 每 10 秒调用 */
void tw_oc_check(void)
{
	static long next_at = -1;
	static int checked, need;
	struct oc_info o;
	long up;

	if (tw_oc_cal_mode() || access(OC_PROC, F_OK))
		return;
	up = uptime();
	if (!checked) {
		/* 开机后第一次：有待确认的降频或冷开机旗标，1 分钟后就验算；否则只有超频时才需要 */
		if (oc_read(&o) < 0 || !o.enabled) {
			checked = 1;
			need = 0;
			return;
		}
		checked = 1;
		need = o.applied > o.base ? 1 : 0;
		if (kv_int(o.data, "dnto") || nvram_get_int("tw_oc_bounce"))
			need = 2;
	}
	if (!need)
		return;
	if (next_at < 0)
		next_at = need == 2 ? 60 : OC_GOOD_UP;
	if (up < next_at)
		return;
	/* 第一次在 60 秒跑的话，10 分钟时要再跑一次（确认开机成功）；之后每 10 分钟 */
	next_at = up < OC_GOOD_UP ? OC_GOOD_UP : up + OC_BG_EVERY;
	doSystem("/sbin/tw-oc bgcheck >/dev/null 2>&1 &");
}

/* ---------- 开始校准 ---------- */

static int cmd_start(int quick, const char *inj)
{
	struct oc_info o;
	char *argv[4], out[1024], v[64], d[1024];
	int rc, lockfd, desired, first;
	long hb, bpm;

	mkdir(OC_DIR, 0755);
	unlink(OC_CANCEL);
	if ((lockfd = oc_lock()) < 0) {
		start_status("error", "busy");
		return 1;
	}
	if (oc_read(&o) < 0 || !o.enabled) {
		start_status("error", access(OC_NOPAGE, F_OK) == 0 ? "nopage" : "disabled");
		return 1;
	}
	if (tw_oc_cal_mode()) {
		start_status("error", "running");
		return 1;
	}
	if (o.base + o.step > o.max) {
		start_status("error", "range");
		return 1;
	}

	/* 1. 目前的频率先快速检查一次（也量性能基准） */
	start_status("check", "");
	oc_log("开始自动超频校准：先检查目前的 %d MHz", o.applied);
	argv[0] = OC_OCTEST;
	argv[1] = "--quick";
	argv[2] = NULL;
	rc = run_octest(argv, out, sizeof(out), 1);
	if (access(OC_CANCEL, F_OK) == 0) {
		unlink(OC_CANCEL);
		start_status("cancel", "");
		oc_log("校准在开始前取消，什么都没改");
		return 1;
	}
	if (rc != 0) {
		out_get(out, "detail", v, sizeof(v));
		start_status("error", rc == 1 || rc == 2 || rc == 4 || rc >= 100 ? "precheck" : "setup");
		oc_log("开始前的检查没通过（%s），不开始校准", v[0] ? v : "测试程序无法运行");
		if ((rc == 1 || rc == 4) && o.applied > o.base) {
			close(lockfd);
			daily_calc_error(&o, v);
		}
		return 1;
	}
	out_get(out, "hash_bps", v, sizeof(v));
	hb = atol(v);
	bpm = o.applied > 0 ? hb / o.applied : 0;

	/* 2. 停黑潮（它停的时候会存缓存，现在的频率证明算得对，可以写） */
	start_status("stop", "");
	if (access("/usr/bin/kuroshio.sh", X_OK) == 0)
		doSystem("/usr/bin/kuroshio.sh stop >/dev/null 2>&1");

	if (access(OC_CANCEL, F_OK) == 0) {
		unlink(OC_CANCEL);
		start_status("cancel", "");
		oc_log("校准在开始前取消，什么都没改");
		if (access("/usr/bin/kuroshio.sh", X_OK) == 0)
			doSystem("/usr/bin/kuroshio.sh start >/dev/null 2>&1 &");
		return 1;
	}

	/* 3. 记下原本的频率与「校准中」，写 nvram（现在的频率证明算得对） */
	desired = oc_desired(&o);
	first = o.base + o.step;
	snprintf(d, sizeof(d), "m=%s;ph=up;cur=%d;pass=%d;t0=%ld;el=%ld;bpm=%ld;prev=%d%s%s",
		 quick ? "quick" : "full", first, o.base, oc_now(), 0L, bpm, desired,
		 inj && *inj ? ";inj=" : "", inj && *inj ? inj : "");
	nvram_set_int("tw_oc_prev", desired);
	nvram_set("tw_oc_state", "cal");
	nvram_set("tw_oc_cald", d);	/* 断电后知道正在试哪一级（cal_record） */
	nvram_commit();

	if (oc_cmd("data %s", d) || oc_cmd("arm cal_step %d 1", first)) {
		nvram_set("tw_oc_state", nvram_get_int("tw_oc_stablemax") ? "done" : "");
		nvram_unset("tw_oc_prev");
		nvram_unset("tw_oc_cald");
		nvram_commit();
		start_status("error", "kernel");
		oc_log("内核不接受校准设置，不开始校准");
		return 1;
	}
	start_status("reboot", "");
	oc_log("校准开始：热重启进校准模式，测试 %d MHz（每级约 15 分钟，找到极限后再确认 1 小时）", first);
	close(lockfd);
	sleep(2);	/* 让网页拿到「重启中」 */
	sys_exit();	/* 正常关机（存设置）后重启 */
	return 0;
}

/* ---------- 校准模式：测这一级 ---------- */

static int cmd_calrun(void)
{
	struct oc_info o;
	char d[4100], ph[16], inj[128], f[16], warm_s[16], dur_s[16], bpm_s[24], inj_s[16], out[1024], why[64];
	char *argv[16];
	int F, quick, rc, kind, nx, next = 0, k0, k1, i = 0, crash_inj = 0;
	pid_t cp = -1;

	if (oc_read(&o) < 0 || !tw_oc_cal_mode())
		return 1;
	if (strcmp(o.purpose, "cal_step") && strcmp(o.purpose, "cal_confirm"))
		return 1;
	snprintf(d, sizeof(d), "%s", o.data);
	F = o.applied;
	kv_seti(d, sizeof(d), "cur", F);
	kv_get(d, "ph", ph, sizeof(ph));
	kv_get(d, "m", f, sizeof(f));
	quick = !strcmp(f, "quick");
	kv_get(d, "inj", inj, sizeof(inj));

	/* 开机 40 秒内服务可能还在起来，等一下再开始热机（压力测试本身是低优先权） */
	while (uptime() < 40)
		sleep(2);

	snprintf(f, sizeof(f), "%d", F);
	snprintf(warm_s, sizeof(warm_s), "%d", quick ? OC_Q_WARM : OC_UP_WARM);
	snprintf(dur_s, sizeof(dur_s), "%d", !strcmp(ph, "confirm") ? (quick ? OC_Q_CF : OC_CF_DUR) : (quick ? OC_Q_UP : OC_UP_DUR));
	snprintf(bpm_s, sizeof(bpm_s), "%ld", kv_int(d, "bpm"));
	argv[i++] = OC_OCTEST;
	argv[i++] = "--cal";
	argv[i++] = "--warmup";
	argv[i++] = warm_s;
	argv[i++] = "--duration";
	argv[i++] = dur_s;
	argv[i++] = "--freq";
	argv[i++] = f;
	argv[i++] = "--bpm";
	argv[i++] = bpm_s;
	argv[i++] = "--status";
	argv[i++] = OC_TEST_JSON;
	/* 故障注入（实机测试状态机用）：inj=calc@1060,crash@1080 */
	{
		char pat[24];

		snprintf(pat, sizeof(pat), "calc@%d", F);
		if (strstr(inj, pat)) {
			snprintf(inj_s, sizeof(inj_s), "%d", atoi(warm_s) + 10);
			argv[i++] = "--inject-calc";
			argv[i++] = inj_s;
		}
		snprintf(pat, sizeof(pat), "crash@%d", F);
		crash_inj = strstr(inj, pat) != NULL;
	}
	argv[i] = NULL;

	oc_log("校准：开始测试 %d MHz（%s，热机 %s 秒＋测试 %s 秒）", F, strcmp(ph, "confirm") ? "往上找" : "确认候选", warm_s, dur_s);
	k0 = klog_bad_count();
	if (crash_inj) {
		cp = fork();
		if (cp == 0) {
			sleep(atoi(warm_s) + 10);
			oc_log("故障注入：在 %d MHz 仿真死机", F);
			sleep(1);
			write_text("/proc/sys/kernel/sysrq", "1");
			write_text("/proc/sysrq-trigger", "c");
			_exit(0);
		}
	}
	rc = run_octest(argv, out, sizeof(out), 1);
	if (cp > 0) {
		kill(cp, SIGKILL);
		waitpid(cp, NULL, 0);
	}
	k1 = klog_bad_count();

	/* 累计经过时间（没对时的时候网页用这个）：这次开机到现在 */
	kv_seti(d, sizeof(d), "el", kv_int(d, "el") + uptime());

	why[0] = 0;
	if (access(OC_CANCEL, F_OK) == 0) {
		kv_set(d, sizeof(d), "end", "cancel");
		kv_set(d, sizeof(d), "ph", "finish");
		oc_log("校准已取消（测试 %d MHz 时），热重启回到 %d MHz", F, o.base);
		oc_cmd("data %s", d);
		cal_arm(NX_FINISH, o.base);
		oc_reboot_now();
		return 0;
	}
	if (rc == 0 && k1 > k0) {
		kind = 1;
		snprintf(why, sizeof(why), "内核出现错误消息");
	} else if (rc == 0)
		kind = 0;
	else if (rc == 1 || rc == 2 || rc == 3) {
		kind = 1;
		out_get(out, "detail", why, sizeof(why));
	} else if (rc == 4 || rc == 100 + SIGSEGV || rc == 100 + SIGILL || rc == 100 + SIGBUS || rc == 100 + SIGFPE) {
		kind = 2;
		snprintf(why, sizeof(why), "程序异常结束");
	} else {
		/* 测试程序无法运行：结束校准（回到原本的频率） */
		kv_set(d, sizeof(d), "end", "error");
		kv_set(d, sizeof(d), "why", "setup");
		kv_set(d, sizeof(d), "ph", "finish");
		oc_log("校准：测试程序无法运行（%d），结束校准", rc);
		oc_cmd("data %s", d);
		cal_arm(NX_FINISH, o.base);
		oc_reboot_now();
		return 1;
	}
	if (kind)
		oc_log("校准：%d MHz %s（%s）", F, kind == 1 ? "算错" : "死机类错误", why);
	else
		oc_log("校准：%d MHz 通过", F);
	nx = cal_next(&o, d, sizeof(d), kind, &next);
	if (kind == K_OK) {
		/* 刚通过测试的频率：把「接下来要试的频率」记到 nvram（断电型死机后才知道是哪一级） */
		cal_record(&o, d);
	} else if (nx == NX_CONFIRM) {
		/* 算错的频率不写 Flash：先回基准频率记录进度，再进确认阶段（cal_relay） */
		kv_set(d, sizeof(d), "relay", "1");
		nx = NX_FINISH;
		next = o.base;
	}
	if (oc_cmd("data %s", d) || cal_arm(nx, next)) {
		/* 内核不接受（不应该发生）：回到基准频率；下次开机发现 nvram 还是「校准中」会当成被打断，回到原本的频率 */
		oc_log("校准：内核不接受下一步的设置，结束校准");
		oc_cmd("idle");
	}
	oc_reboot_now();
	return 0;
}

/* ---------- 取消 ---------- */

static int cmd_cancel(void)
{
	char b[256];

	if (tw_oc_cal_mode() || (read_text(OC_START_JSON, b, sizeof(b)) &&
				 (strstr(b, "\"check\"") || strstr(b, "\"stop\"")))) {
		create_file(OC_CANCEL);
		return 0;
	}
	return 1;
}

/* ---------- 网页用的状态 ---------- */

static void js_str(FILE *fp, const char *k, const char *v)
{
	fprintf(fp, "\"%s\":\"", k);
	for (; v && *v; v++) {
		if (*v == '"' || *v == '\\')
			fputc('\\', fp);
		if ((unsigned char)*v >= 0x20)
			fputc(*v, fp);
	}
	fputs("\",", fp);
}

static int cmd_status_json(void)
{
	struct oc_info o;
	char b[2048], v[3000];
	FILE *fp = stdout;
	int have = oc_read(&o) == 0;
	int cal = tw_oc_cal_mode();

	fputc('{', fp);
	fprintf(fp, "\"ok\":1,\"have\":%d,\"enabled\":%d,\"cal\":%d,\"nopage\":%d,", have, have && o.enabled, cal,
		access(OC_NOPAGE, F_OK) == 0);
	if (have) {
		js_str(fp, "reason", o.reason);
		fprintf(fp, "\"xtal\":%d,\"step\":%d,\"base\":%d,\"max\":%d,\"cpu\":%d,\"applied\":%d,"
			"\"cold\":%d,\"locked\":%d,\"wdt_early\":%d,\"target\":%d,\"tries\":%d,",
			o.xtal, o.step, o.base, o.max, o.cpu, o.applied, o.cold, o.locked, o.wdt_early, o.target, o.tries);
		js_str(fp, "pstate", o.state);
		js_str(fp, "purpose", o.purpose);
		if (cal || !strncmp(o.purpose, "cal_", 4)) {
			/* 校准进度（保留页）：cur、ph、pass、F、Ft、err、cand、log、el、t0、m */
			static const char *const keys[] = { "ph", "cur", "pass", "F", "Ft", "err", "cand", "log", "el", "t0", "m", "prev", NULL };
			int i;

			fputs("\"calp\":{", fp);
			for (i = 0; keys[i]; i++) {
				kv_get(o.data, keys[i], v, sizeof(v));
				js_str(fp, keys[i], v);
			}
			fprintf(fp, "\"up\":%ld,\"warm\":%d,\"dur_up\":%d,\"dur_cf\":%d},",
				uptime(), OC_UP_WARM, OC_UP_DUR, OC_CF_DUR);
		}
		if (kv_int(o.data, "dnto"))
			fprintf(fp, "\"dn\":{\"from\":%ld,\"to\":%ld,\"t\":%ld},", kv_int(o.data, "dnfrom"),
				kv_int(o.data, "dnto"), kv_int(o.data, "dnt"));
	}
	js_str(fp, "want", nvram_safe_get("tw_cpu_mhz"));
	js_str(fp, "state", nvram_safe_get("tw_oc_state"));
	js_str(fp, "stablemax", nvram_safe_get("tw_oc_stablemax"));
	js_str(fp, "errmin", nvram_safe_get("tw_oc_errmin"));
	js_str(fp, "date", nvram_safe_get("tw_oc_date"));
	js_str(fp, "last", nvram_safe_get("tw_oc_last"));
	js_str(fp, "hist", nvram_safe_get("tw_oc_hist"));
	js_str(fp, "down", nvram_safe_get("tw_oc_down"));
	if (read_text(OC_TEST_JSON, b, sizeof(b)) && b[0] == '{' && cal)
		fprintf(fp, "\"test\":%s,", b);
	if (read_text(OC_START_JSON, b, sizeof(b)) && b[0] == '{')
		fprintf(fp, "\"start\":%s,", b);
	if (read_text(OC_BG_JSON, b, sizeof(b)) && b[0] == '{')
		fprintf(fp, "\"bg\":%s,", b);
	fprintf(fp, "\"now\":%ld,\"uptime\":%ld}\n", oc_now(), uptime());
	return 0;
}

/* ---------- 进入点 ---------- */

static int api_out(int ok, const char *err)
{
	printf("{\"ok\":%d%s%s%s}\n", ok, err ? ",\"err\":\"" : "", err ? err : "", err ? "\"" : "");
	return ok ? 0 : 1;
}

int tw_oc_main(int argc, char **argv)
{
	const char *cmd = argc > 1 ? argv[1] : "";

	mkdir(OC_DIR, 0755);
	if (!strcmp(cmd, "status-json"))
		return cmd_status_json();
	if (!strcmp(cmd, "bgcheck"))
		return cmd_bgcheck(argc > 2 && !strcmp(argv[2], "inject"));
	if (!strcmp(cmd, "calrun")) {
		if (daemon(0, 0) < 0)
			return 1;
		return cmd_calrun();
	}
	if (!strcmp(cmd, "cancel") || !strcmp(cmd, "api-cancel")) {
		int r = cmd_cancel();

		if (!strcmp(cmd, "api-cancel"))
			return api_out(r == 0, r ? "not-running" : NULL);
		return r;
	}
	if (!strcmp(cmd, "start") || !strcmp(cmd, "api-start")) {
		struct oc_info o;
		const char *inj = NULL;
		char b[256];
		int quick = 0, i;

		for (i = 2; i < argc; i++) {
			if (!strcmp(argv[i], "quick") || !strcmp(argv[i], "--quick"))
				quick = 1;
			else if (!strcmp(argv[i], "--inject") && i + 1 < argc)
				inj = argv[++i];
		}
		if (inj && (strlen(inj) > 100 || strspn(inj, "0123456789@,calcrsh") != strlen(inj)))
			inj = NULL;
		if (!strcmp(cmd, "api-start")) {
			if (oc_read(&o) < 0 || !o.enabled)
				return api_out(0, access(OC_NOPAGE, F_OK) == 0 ? "nopage" : "disabled");
			if (tw_oc_cal_mode())
				return api_out(0, "running");
			if (read_text(OC_START_JSON, b, sizeof(b)) &&
			    (strstr(b, "\"check\"") || strstr(b, "\"stop\"") || strstr(b, "\"reboot\"")))
				return api_out(0, "running");
			start_status("check", "");
			if (fork() == 0) {
				setsid();
				daemon(0, 0);
				_exit(cmd_start(quick, NULL));
			}
			return api_out(1, NULL);
		}
		return cmd_start(quick, inj);
	}
	fprintf(stderr, "用法：tw-oc status-json | start [--quick] [--inject calc@MHz,crash@MHz] | cancel | bgcheck [inject]\n");
	return 1;
}
