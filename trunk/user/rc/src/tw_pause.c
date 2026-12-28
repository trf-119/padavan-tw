/*
 * padavan-tw：设备「暂停上网」的定时恢复
 *
 * 暂停上网沿用 MAC 过滤的封锁清单（MFList：macfilter_list_x／time_x／date_x、macfilter_num_x）。
 * 清单本身的时段是「每周重复」的调度，不能拿来做「暂停 1 小时」这种一次性的事，所以另外记：
 *   nvram tw_pause_until＝「MAC=到期时间（Unix 秒）」以空白分隔；MAC 跟 macfilter_list_x 一样是 12 位十六进位
 * watchdog 每 30 秒看一次，到期的就从封锁清单拿掉（后面的往前移）、存进 Flash、重新加载防火墙。
 * - 时钟还没对时（刚开机、D3 没有 RTC）不动作，对时后再处理（重启期间到期的会在对时后恢复）
 * - 用户已经手动恢复（清单里找不到）的，只把记录拿掉
 * - 写 Flash 只在真的有到期时（一次暂停只写一次）
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <ctype.h>
#include <time.h>

#include "rc.h"

#define TW_PAUSE_TIME_OK	1700000000L	/* 时钟大于这个（2023-11）才算对时 */
#define TW_PAUSE_TICKS		3		/* watchdog 每 10 秒一次 → 30 秒看一次 */

/* 只比较十六进位字符（不分大小写、忽略冒号） */
static int
mac_same(const char *a, const char *b)
{
	for (;;) {
		while (*a && !isxdigit((unsigned char)*a))
			a++;
		while (*b && !isxdigit((unsigned char)*b))
			b++;
		if (!*a || !*b)
			return !*a && !*b;
		if (toupper((unsigned char)*a) != toupper((unsigned char)*b))
			return 0;
		a++;
		b++;
	}
}

/* 从封锁清单拿掉这个 MAC（后面的往前移），有拿掉回程 1 */
static int
mflist_remove(const char *mac)
{
	int i, j, n = nvram_get_int("macfilter_num_x");
	char k1[32], k2[32];
	static const char *keys[] = { "macfilter_list_x", "macfilter_time_x", "macfilter_date_x" };

	for (i = 0; i < n; i++) {
		snprintf(k1, sizeof(k1), "macfilter_list_x%d", i);
		if (!mac_same(nvram_safe_get(k1), mac))
			continue;
		for (j = i; j < n - 1; j++) {
			int k;
			for (k = 0; k < 3; k++) {
				snprintf(k1, sizeof(k1), "%s%d", keys[k], j);
				snprintf(k2, sizeof(k2), "%s%d", keys[k], j + 1);
				nvram_set(k1, nvram_safe_get(k2));
			}
		}
		for (j = 0; j < 3; j++) {
			snprintf(k1, sizeof(k1), "%s%d", keys[j], n - 1);
			nvram_unset(k1);
		}
		nvram_set_int("macfilter_num_x", n - 1);
		return 1;
	}
	return 0;
}

void
tw_pause_check(void)
{
	static int tick;
	char buf[2048], out[2048], *p, *save = NULL;
	time_t now;
	int changed = 0, removed = 0;
	size_t len = 0;

	if (++tick < TW_PAUSE_TICKS)
		return;
	tick = 0;

	p = nvram_safe_get("tw_pause_until");
	if (!*p)
		return;
	now = time(NULL);
	if (now < TW_PAUSE_TIME_OK)
		return;

	snprintf(buf, sizeof(buf), "%s", p);
	out[0] = 0;
	for (p = strtok_r(buf, " ", &save); p; p = strtok_r(NULL, " ", &save)) {
		char *eq = strchr(p, '=');
		long ts;

		if (!eq) {
			changed = 1;	/* 格式不对的丢掉 */
			continue;
		}
		*eq = 0;
		ts = atol(eq + 1);
		if (ts > 0 && now < ts) {
			int w = snprintf(out + len, sizeof(out) - len, "%s%s=%ld", len ? " " : "", p, ts);
			if (w > 0 && (size_t)w < sizeof(out) - len)
				len += w;
			continue;
		}
		changed = 1;
		if (mflist_remove(p)) {
			removed++;
			logmessage("暂停上网", "时间到，恢复 %s 上网", p);
		}
	}
	if (!changed)
		return;
	nvram_set("tw_pause_until", out);
	nvram_commit();
	if (removed)
		notify_rc("restart_firewall");
}
