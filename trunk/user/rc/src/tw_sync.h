/* padavan-tw：多台 AP 的 Wi-Fi 同步与统一管理（tw_sync.c；设计 docs/MULTI-AP.md 第 4 节） */
#ifndef TW_SYNC_H
#define TW_SYNC_H

#ifndef TWR_TEST
#define TWS_CMD_FILE	"/tmp/tw-sync.cmd"
#define TWS_PUSH_FILE	"/tmp/tw-sync.push"
#else
#define TWS_CMD_FILE	"tw-sync.cmd"
#define TWS_PUSH_FILE	"tw-sync.push"
#endif

/* 给 tw-roamd：同一个 socket、同一个循环 */
void tw_sync_init(const unsigned char *node);
void tw_sync_step(int s, const char *bcast, long now);
int  tw_sync_recv(int s, char *msg, const struct sockaddr_in *from, long now);	/* 1＝是同步消息，已处理 */
int  tw_sync_flags(long now, int src, int pairing);
void tw_sync_json(FILE *fp, long now);

/* 给 rc：Wi-Fi 要用新设置重新启动之前，先把新设置送给其他 AP（最多等 5 秒） */
void tw_sync_before_wifi(void);

/* tw-roamd 提供 */
void twr_note(const char *msg);

#endif
