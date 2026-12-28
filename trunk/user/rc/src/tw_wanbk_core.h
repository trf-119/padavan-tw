/*
 * padavan-tw：断线自动处理的调度（docs/WAN-BACKUP.md）。只有判断，不碰硬件，tests/tw-wanbk-host-test.sh 在电脑上测。
 *
 * 确认断线后三件事同时进行：
 *   修网线：重新连接 → 重启网口 → 重启 ONU → 重启路由器，一次一件
 *   监控恢复：上网走手机时每 30 秒在背景测网线；走网线时由主程序直接看能不能连外
 *   找手机  ：约每 40 秒找一次，直到接上或网线恢复
 */
#ifndef _TW_WANBK_CORE_H_
#define _TW_WANBK_CORE_H_

#include <string.h>

enum { WB_READY, WB_SEARCH, WB_UP, WB_BACK, WB_VERIFY };
enum { WB_REDIAL, WB_PORT, WB_ONU, WB_BOOT, WB_NSTEP, WB_IDLE = WB_NSTEP, WB_END };
enum { WB_S_NONE, WB_S_RUN, WB_S_FAIL, WB_S_OK, WB_S_SKIP };
enum { WB_ONU_OK, WB_ONU_FAIL, WB_ONU_SKIP };

/* wb_step() 要主程序开始做的事 */
#define WB_DO_REDIAL	0x001
#define WB_DO_PORT	0x002
#define WB_DO_ONU	0x004
#define WB_DO_BOOT	0x008
#define WB_DO_PROBE	0x010	/* 背景测网线 */
#define WB_DO_SCAN	0x020
#define WB_DO_SCAN5	0x040	/* 这次连 5G 也找 */
#define WB_DO_PHONE	0x080	/* 上网改走手机 */
#define WB_DO_WIRE	0x100	/* 上网改走网线 */
#define WB_DO_CLEAN	0x200	/* 放掉手机、停止寻找 */

#define WB_T_PROBE	30
#define WB_T_SCAN	40
#define WB_T_VERIFY	90
#define WB_T_BLOCK	600	/* 切回后不通：这段时间不再自动切回 */
#define WB_T_STABLE	1800	/* 稳定多久次数才归零 */
#define WB_T_ONUGAP	1800	/* 两次重启 ONU 至少隔多久 */
#define WB_T_BOOTED	600	/* 开机后多久内不重启 ONU（复电时 ONU 自己也在开机） */
#define WB_ROUNDS	3

struct wb_cfg {
	int sw_wire, sw_phone, sw_onu, sw_boot;
	int phone_after;	/* 秒 */
	int hold;		/* 接上手机后至少用几秒才切回；0＝立刻，-1＝不自动切回 */
	int onu_after, onu_len;	/* onu_len＝断电＋最多等开机的秒数 */
	int onu_max;
};

struct wb_in {
	long now;		/* 开机后秒数 */
	int down;		/* 平常状态下：确认断线 */
	int main_ok;		/* 目前走的这条能连外（切换后要重新量过才算） */
	int link;		/* 网口有信号 */
	int wire_busy;		/* 正在做修复动作或背景测试 */
	int phone_busy;		/* 正在找或接手机 */
	int phone_ready;	/* 事件：手机接上了，可以改走手机 */
	int phone_lost;		/* 事件：手机断了或不能上网 */
	int wire_ok, wire_bad;	/* 事件：背景测试的结果 */
	int go_back;		/* 用户按「现在就切回」 */
};

struct wb {
	int state;
	long down_at, ok_at, used_at, verify_at, block_until;
	long next_scan, next_probe;
	int scans;
	/* 修网线 */
	int cur, round;
	int st[WB_NSTEP];
	long base, due, onu_at;
	int onu_n, onu_err, booted;
};

static void
wb_init(struct wb *s, long now)
{
	memset(s, 0, sizeof(*s));
	s->ok_at = now;
	s->cur = WB_END;
}

static void
wb_round(struct wb *s, long now)
{
	memset(s->st, 0, sizeof(s->st));
	s->cur = WB_REDIAL;
	s->base = s->due = now;
	s->onu_err = 0;
}

static void
wb_end_run(struct wb *s, int r)
{
	int i;

	for (i = 0; i < WB_NSTEP; i++)
		if (s->st[i] == WB_S_RUN)
			s->st[i] = r;
}

/* 主程序回报重启 ONU 的结果：FAIL＝插座控制不到；SKIP＝电信端有响应，ONU 没坏 */
static void
wb_onu_result(struct wb *s, long now, int res)
{
	if (s->st[WB_ONU] != WB_S_RUN || res == WB_ONU_OK)
		return;
	if (s->onu_n > 0)
		s->onu_n--;
	s->onu_at = 0;
	if (res == WB_ONU_FAIL && ++s->onu_err < 5) {
		s->st[WB_ONU] = WB_S_NONE;
		s->cur = WB_ONU;
		s->due = now + 60;
		return;
	}
	s->st[WB_ONU] = WB_S_SKIP;
	s->cur = WB_BOOT;
	s->due = now;
}

/* 修网线：回程要开始的动作 */
static int
wb_wire(struct wb *s, const struct wb_cfg *c, const struct wb_in *in)
{
	if (in->wire_busy || in->now < s->due)
		return 0;

	switch (s->cur) {
	case WB_REDIAL:
		s->cur = WB_PORT;
		if (!c->sw_wire || !in->link) {	/* 网口没信号：重拨没有意义，直接重启网口 */
			s->st[WB_REDIAL] = WB_S_SKIP;
			return 0;
		}
		s->st[WB_REDIAL] = WB_S_RUN;
		s->due = in->now + 60;
		return WB_DO_REDIAL;

	case WB_PORT:
		wb_end_run(s, WB_S_FAIL);
		s->cur = WB_ONU;
		s->due = s->base + (s->round > 1 ? 180 : c->onu_after);
		if (!c->sw_wire) {
			s->st[WB_PORT] = WB_S_SKIP;
			return 0;
		}
		if (s->due < in->now + 60)
			s->due = in->now + 60;
		s->st[WB_PORT] = WB_S_RUN;
		return WB_DO_PORT;

	case WB_ONU:
		wb_end_run(s, WB_S_FAIL);
		if (!c->sw_onu || s->onu_n >= c->onu_max) {
			s->st[WB_ONU] = WB_S_SKIP;
			s->cur = WB_BOOT;
			s->due = s->round > 1 ? in->now : s->base + 900;
			return 0;
		}
		if (in->now < WB_T_BOOTED) {
			s->due = WB_T_BOOTED;
			return 0;
		}
		if (s->onu_at && in->now < s->onu_at + WB_T_ONUGAP) {
			s->due = s->onu_at + WB_T_ONUGAP;
			return 0;
		}
		/* 正在接手机：接上时会换频道，插座会短暂脱机，最多等 1 分钟 */
		if (in->phone_busy && in->now < s->due + 60)
			return 0;
		s->st[WB_ONU] = WB_S_RUN;
		s->onu_n++;
		s->onu_at = in->now;
		s->cur = WB_BOOT;
		s->due = in->now + c->onu_len;
		return WB_DO_ONU;

	case WB_BOOT:
		wb_end_run(s, WB_S_FAIL);
		if (s->round >= WB_ROUNDS) {
			s->cur = WB_END;
		} else {
			s->cur = WB_IDLE;
			s->due = in->now + (s->round == 1 ? 1800 : 7200);
		}
		if (!c->sw_boot || s->booted || s->state != WB_SEARCH || in->phone_busy) {
			s->st[WB_BOOT] = WB_S_SKIP;
			return 0;
		}
		s->st[WB_BOOT] = WB_S_RUN;
		s->booted = 1;
		return WB_DO_BOOT;

	case WB_IDLE:
		s->round++;
		wb_round(s, in->now);
		return 0;
	}
	return 0;
}

static void
wb_recovered(struct wb *s, long now)
{
	wb_end_run(s, WB_S_OK);
	s->state = WB_READY;
	s->ok_at = now;
	s->cur = WB_END;
}

/* 每秒调用一次 */
static int
wb_step(struct wb *s, const struct wb_cfg *c, const struct wb_in *in)
{
	long now = in->now;
	int act = 0;

	switch (s->state) {
	case WB_READY:
		if (!in->down) {
			if (now - s->ok_at >= WB_T_STABLE)
				s->onu_n = s->booted = 0;
			break;
		}
		s->state = WB_SEARCH;
		s->down_at = now;
		s->round = 1;
		s->scans = 0;
		s->block_until = 0;
		s->next_scan = now + c->phone_after;
		s->next_probe = now + WB_T_PROBE;
		wb_round(s, now);
		act |= wb_wire(s, c, in);
		break;

	case WB_SEARCH:
		if (in->main_ok) {
			wb_recovered(s, now);
			return WB_DO_CLEAN;
		}
		if (in->phone_ready && c->sw_phone) {
			s->state = WB_UP;
			s->used_at = now;
			s->next_probe = now + WB_T_PROBE;
			return WB_DO_PHONE;
		}
		if (c->sw_phone && !in->phone_busy && now >= s->next_scan) {
			s->next_scan = now + WB_T_SCAN;
			act |= WB_DO_SCAN;
			if (++s->scans % 3 == 0)
				act |= WB_DO_SCAN5;
		}
		act |= wb_wire(s, c, in);
		break;

	case WB_UP:
	case WB_BACK:
		if (in->phone_lost || !c->sw_phone) {
			s->state = WB_SEARCH;
			s->next_scan = now + 3;
			return WB_DO_WIRE;
		}
		if (in->wire_ok && s->state == WB_UP) {
			s->state = WB_BACK;
			wb_end_run(s, WB_S_OK);
			s->cur = WB_END;
		} else if (in->wire_bad && s->state == WB_BACK) {
			s->state = WB_UP;
			s->cur = s->round < WB_ROUNDS ? WB_IDLE : WB_END;	/* 又断了：下一轮再修 */
			s->due = now + 300;
		}
		if (s->state == WB_BACK &&
		    (in->go_back || (c->hold >= 0 && now - s->used_at >= c->hold && now >= s->block_until))) {
			s->state = WB_VERIFY;
			s->verify_at = now;
			return WB_DO_WIRE;
		}
		if (s->state == WB_UP)
			act |= wb_wire(s, c, in);
		if (!act && !in->wire_busy && now >= s->next_probe) {
			s->next_probe = now + WB_T_PROBE;
			act |= WB_DO_PROBE;
		}
		break;

	case WB_VERIFY:	/* 刚切回网线，手机先不放掉 */
		if (in->main_ok) {
			wb_recovered(s, now);
			return WB_DO_CLEAN;
		}
		if (now - s->verify_at >= WB_T_VERIFY) {
			s->state = WB_UP;
			s->block_until = now + WB_T_BLOCK;
			s->next_probe = now + WB_T_PROBE;
			s->cur = s->round < WB_ROUNDS ? WB_IDLE : WB_END;
			s->due = now + 300;
			return WB_DO_PHONE;
		}
		break;
	}
	return act;
}

#endif
