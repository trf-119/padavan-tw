/*
 * padavan-tw：漫游中控的驱动接口（tw_roam_drv.c 实作，tw_roamd.c 的决定层调用）
 *
 * 决定层只用这几个函数，跟芯片无关；各芯片的 ioctl／事件细节都在 tw_roam_drv.c。
 * 原则（docs/ROAM-COOP.md 第 1 节）：只送 11k Beacon Request 与 11v BTM「建议」，
 * BTM 一律不设 Disassociation Imminent、不带断线计时，绝不送 Deauth／Disassoc。
 */
#ifndef TW_ROAM_H
#define TW_ROAM_H

/* 一个候选 BSS（邻居清单、BTM 候选共用） */
struct twr_nbr {
	unsigned char bssid[6];
	int band;		/* 2 或 5 */
	int ch;
	int bw;			/* MHz */
	int pref;		/* BTM 偏好值 1～255（越大越想要），邻居清单填 0 */
	int ft;			/* 有开 802.11r（同一个 Mobility Domain，可以快速漫游过去） */
};

/* 驱动送上来的事件 */
#define TWR_EV_BCN_REPORT	1	/* 设备回报量到某个 BSS */
#define TWR_EV_BTM_RESP		2	/* 设备回复 BTM（不是每颗驱动都有） */

struct twr_drv_ev {
	int type;
	int band;			/* 收到事件的频段（2 或 5），不知道时 0 */
	unsigned char sta[6];
	unsigned char bssid[6];		/* Beacon Report：量到的 BSS；BTM Response：设备要去的 BSS */
	int ch;
	int dbm;			/* Beacon Report 的信号（标准 RCPI 换成 dBm；超出范围时 0） */
	int rcpi;			/* Beacon Report 的原始 RCPI 字段（0～254；有些设备填的是有号数 dBm，由决定层判断） */
	int status;			/* BTM Response 的状态码（0＝接受） */
};

/* 这台机型的驱动支持到哪里（twr_drv_init 之后才有效） */
struct twr_drv_caps {
	const char *name;		/* 例："MT7603E＋MT7612E" */
	int bcn_req[2];			/* [0]＝2.4G、[1]＝5G：能送 Beacon Request */
	int bcn_rep[2];			/* 收得到 Beacon Report（含是哪台设备回的） */
	int btm[2];			/* 能送 BTM（不踢人的版本） */
	int nbr[2];			/* 能由程序设置 11k 邻居清单 */
	int sta_caps;			/* 能查每台设备支不支持 11k／11v */
};

int twr_drv_init(struct twr_drv_caps *caps);
/* 结束前调用：把交给程序处理的功能（邻居询问）交回驱动 */
void twr_drv_close(void);
/* 送 Beacon Request：只量一个频道（ch），bssid 为 NULL 时量该频道所有 BSS；回程 0＝已交给驱动 */
int twr_drv_bcn_req(int band, const unsigned char *sta, int ch, const unsigned char *bssid, int token);
/* 送 BTM 建议（Request Mode：Preferred Candidate List Included＋Abridged，不设 Disassociation Imminent） */
int twr_drv_btm_req(int band, const unsigned char *sta, const struct twr_nbr *cand, int n, int token);
void twr_drv_btm_imminent(int on);	/* 1＝之后的 BTM 加上 Disassociation Imminent（D3 的原始版本体才有效） */
/* 设置 11k 邻居清单（驱动回答设备的 Neighbor Report Request 时用） */
int twr_drv_set_nbr(int band, const struct twr_nbr *list, int n);
/* 查设备能力：*k、*v 为 1＝支持、0＝不支持、-1＝不知道 */
void twr_drv_sta_caps(int band, const unsigned char *sta, int *k, int *v);
/* 事件：回程可以 poll 的 fd（没有事件路径时 -1）；twr_drv_read 读出最多 max 次，回程笔数 */
int twr_drv_event_fd(void);
int twr_drv_read(struct twr_drv_ev *ev, int max);

#endif
