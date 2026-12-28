/*
 * padavan-tw：压缩内存（zram）开关，5.10 才有（/usr/bin/tw-zram）
 *
 * nvram tw_zram：0 关、1 一直开、2 自动（默认）：内存快满才开
 * 自动模式怎么避免反复开关（看门狗每 10 秒看一次）：
 *   开  可用内存低于 10%，连续 3 次（约 30 秒）
 *   关  先算「压缩的数据全部搬回来之后还剩多少」，剩 20% 以上而且一直维持 10 分钟才关。
 *       只看现在的可用内存不行：关掉那一刻数据要放回来，刚空出来的又会被吃光，马上又要开
 *   关掉不到 1 小时又要开：表示这台真的不够用，下次要维持的时间加倍，最长 6 小时
 * 用户改成「关」时也一样先算，放得下（剩 10% 以上）才关，放不下就等到放得下。
 * 目前有没有开写在暂存 nvram tw_zram_st（1＝开），网页显示用
 */
#include <stdio.h>
#include <string.h>
#include <unistd.h>
#include <time.h>

#include "rc.h"

#ifndef ZR_BIN
#define ZR_BIN		"/usr/bin/tw-zram"
#define ZR_MEMINFO	"/proc/meminfo"
#define ZR_SWAPS	"/proc/swaps"
#define ZR_MMSTAT	"/sys/block/zram0/mm_stat"
#endif

#define ZR_LOW_PCT	10
#define ZR_LOW_TIMES	3
#define ZR_ROOM_PCT	20
#define ZR_WAIT		600
#define ZR_WAIT_MAX	21600
#define ZR_AGAIN	3600

static long
zr_now(void)
{
	struct timespec ts;

	clock_gettime(CLOCK_MONOTONIC, &ts);	/* 不用 time()：校时会跳 */
	return (long)ts.tv_sec + 1;
}

static int
zr_is_on(void)
{
	char line[160];
	int on = 0;
	FILE *fp = fopen(ZR_SWAPS, "r");

	if (!fp)
		return 0;
	while (fgets(line, sizeof(line), fp))
		if (!strncmp(line, "/dev/zram0", 10))
			on = 1;
	fclose(fp);
	return on;
}

/* 单位 KB；读不到回 -1 */
static int
zr_mem(long *total, long *avail)
{
	char line[128];
	FILE *fp = fopen(ZR_MEMINFO, "r");

	*total = *avail = -1;
	if (!fp)
		return -1;
	while (fgets(line, sizeof(line), fp)) {
		sscanf(line, "MemTotal: %ld", total);
		if (sscanf(line, "MemAvailable: %ld", avail) == 1)
			break;
	}
	fclose(fp);
	return (*total > 0 && *avail >= 0) ? 0 : -1;
}

/* 关掉之后会多用掉多少 KB：原始大小减掉现在压缩着占的 */
static long
zr_back(void)
{
	unsigned long long orig = 0, compr = 0, used = 0;
	FILE *fp = fopen(ZR_MMSTAT, "r");

	if (!fp)
		return 0;
	if (fscanf(fp, "%llu %llu %llu", &orig, &compr, &used) != 3)
		orig = used = 0;
	fclose(fp);
	return orig > used ? (long)((orig - used) / 1024) : 0;
}

static void
zr_publish(int on)
{
	if (nvram_get_int("tw_zram_st") != on)
		nvram_set_temp("tw_zram_st", on ? "1" : "0");
}

/* 看门狗每 10 秒调用 */
void
tw_zram_check(void)
{
	static int low;
	static long room_since, closed_at, failed_at, hold = ZR_WAIT;
	int mode = nvram_get_int("tw_zram"), on;
	long total, avail, left, now;

	if (access(ZR_BIN, X_OK) != 0)
		return;

	on = zr_is_on();
	if (mode == 1 || (mode != 2 && !on)) {
		low = 0;
		room_since = 0;
		zr_publish(on);
		return;
	}
	if (zr_mem(&total, &avail) != 0)
		return;
	now = zr_now();

	if (!on) {
		room_since = 0;
		low = (avail * 100 < total * ZR_LOW_PCT) ? low + 1 : 0;
		if (low >= ZR_LOW_TIMES && (!failed_at || now - failed_at >= ZR_AGAIN)) {
			low = 0;
			hold = (closed_at && now - closed_at < ZR_AGAIN) ? hold * 2 : ZR_WAIT;
			if (hold > ZR_WAIT_MAX)
				hold = ZR_WAIT_MAX;
			logmessage("tw-zram", "可用内存剩 %ld MB，自动打开压缩内存", avail / 1024);
			doSystem(ZR_BIN " on");
			on = zr_is_on();
			failed_at = on ? 0 : now;
		}
	} else {
		low = 0;
		left = avail - zr_back();
		if (left * 100 < total * (mode == 2 ? ZR_ROOM_PCT : ZR_LOW_PCT))
			room_since = 0;
		else if (!room_since)
			room_since = now;
		if (room_since && now - room_since >= (mode == 2 ? hold : 0)) {
			logmessage("tw-zram", "搬回压缩的数据后还有 %ld MB，关闭压缩内存", left / 1024);
			doSystem(ZR_BIN " off");
			room_since = 0;
			on = zr_is_on();
			if (!on)
				closed_at = now;
		}
	}
	zr_publish(on);
}

/* 开机、改设置时（rc）。自动模式交给看门狗判断 */
void
tw_zram_apply(void)
{
	if (access(ZR_BIN, X_OK) != 0)
		return;
	if (nvram_get_int("tw_zram") == 1) {
		if (!zr_is_on())
			doSystem(ZR_BIN " on");
		zr_publish(zr_is_on());
	} else if (nvram_get_int("tw_zram") != 2)
		tw_zram_check();
}
