/*
 * padavan-tw：硬件看门狗（MT7621 芯片内置，/dev/watchdog）
 *
 * 为什么要有这个：2026-12-01 04:48 D3 压测时整台卡死（有线也不通），一直到有人拔电才恢复。
 * 内核有 mt7621_wdt 驱动，但从来没有程序打开 /dev/watchdog，所以看门狗没启动过。
 * 后台的「CPU 看门狗」（watchdog_cpu，默认开）原本要加载 rt_timer_wdg 模块，这版内核没有这个模块，等于没作用。
 *
 *   tw-wdt     背景程序：打开看门狗，逾时 TW_WDT_TIMEOUT 秒，每 TW_WDT_FEED 秒喂一次。
 *              系统卡到这个程序超过逾时都跑不到，硬件就重启。
 *              收到 SIGTERM／SIGINT／SIGHUP：写入「V」再关闭（magic close），看门狗停止，不会重启。
 *              被 SIGKILL 或当掉：看门狗继续倒数，到时间重启（这正是要的行为）。
 *
 * 内核把 SPI NOR Flash 切到 4-byte 地址模式时不启动（/sys/module/spi_nor/parameters/tw_4byte_mode 是 1）：
 *   只有正常关机（spi_nor_restore）才会切回 3-byte。看门狗重启只重设 CPU、不经过关机流程，Flash 还停在 4-byte，
 *   Breed 读不到固件就卡住，要拔电才会好（2026-12-01 D3 实测：看门狗 59 秒触发重启，之后卡住没开回来）。
 *   D3 的 W25Q256 已改用 4-byte 专用指令（spi-nor.c），Flash 不再切模式，tw_4byte_mode 是 0，可以激活。
 *   旧内核没有这个参数：有大于 16 MB 的 SPI NOR 就当作不安全。
 *
 * 刷机（rc.c flash_firmware）：写入约 70 秒，比最长逾时 65 秒还久，而且写到一半重启就会变砖。
 *   所以写入前调用 tw_wdt_disarm_for_flash()：停掉 tw-wdt，再自己开一次 /dev/watchdog 写「V」关闭，
 *   确定看门狗已停才写入；确定不了就不刷（回程 -1）。
 */

#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <errno.h>
#include <fcntl.h>
#include <unistd.h>
#include <signal.h>
#include <dirent.h>
#include <sys/mount.h>
#include <sys/ioctl.h>
#include <linux/watchdog.h>

#include "rc.h"

#define TW_WDT_DEV	"/dev/watchdog"
#define TW_WDT_PID	"/var/run/tw-wdt.pid"
/* padavan-tw：刷机中的旗标。tw_wdt_disarm_for_flash() 创建，有它就不启动看门狗：
 * 写入的约 70 秒里，WAN 重新获取地址会经 wan_up → 补启动 rc watchdog → tw_wdt_check 把看门狗叫回来，
 * 这时 squashfs 正被覆写，tw-wdt 若卡住，60 秒后重启进写一半的固件。写入失败也保留（可能已写了一部分） */
#define TW_WDT_FLASHING	"/tmp/.tw-flashing"
#define TW_WDT_TIMEOUT	60	/* MT7621 最长约 65 秒；取 60 秒，负载很重时也不会误重启 */
#define TW_WDT_FEED	5
#define TW_WDT_LOG	"看门狗"

static volatile sig_atomic_t tw_wdt_stop;

/* SPI NOR Flash 被切到 4-byte 地址模式（看门狗重启后会卡住）就回程 1 */
static int
tw_wdt_flash_unsafe(void)
{
	char path[64], type[16];
	unsigned long long size;
	FILE *fp;
	int i, mode, unsafe = 0;

	/* 内核直接回报有没有切模式 */
	if ((fp = fopen("/sys/module/spi_nor/parameters/tw_4byte_mode", "r")) != NULL) {
		if (fscanf(fp, "%d", &mode) != 1)
			mode = 1;
		fclose(fp);
		return mode != 0;
	}

	/* 没有这个参数（旧内核）：有大于 16 MB 的 SPI NOR 分割区就当作不安全 */
	for (i = 0; i < 32 && !unsafe; i++) {
		snprintf(path, sizeof(path), "/sys/class/mtd/mtd%d/type", i);
		if (!(fp = fopen(path, "r")))
			continue;
		type[0] = 0;
		if (!fgets(type, sizeof(type), fp))
			type[0] = 0;
		fclose(fp);
		if (strncmp(type, "nor", 3) != 0)
			continue;
		snprintf(path, sizeof(path), "/sys/class/mtd/mtd%d/size", i);
		if (!(fp = fopen(path, "r")))
			continue;
		if (fscanf(fp, "%llu", &size) == 1 && size > 0x1000000ULL)
			unsafe = 1;
		fclose(fp);
	}
	return unsafe;
}

static void
tw_wdt_on_signal(int sig)
{
	(void)sig;
	tw_wdt_stop = 1;
}

/* 打开看门狗再写「V」关闭：看门狗若在跑就会停下。成功回程 0 */
static int
tw_wdt_magic_close(void)
{
	int fd = open(TW_WDT_DEV, O_WRONLY);
	if (fd < 0)
		return -1;
	if (write(fd, "V", 1) != 1) {
		close(fd);
		return -1;
	}
	close(fd);
	return 0;
}

/*
 * 上次重启的原因（2026-12-01）。D3 的开机程序（Breed）会清掉芯片的重启原因寄存器，WDIOF_CARDRESET 永远不会出现；
 * 改看 pstore／ramoops（内核设置与 DTS 保留 1 MB 内存，目前只有 NEWIFI3）：
 *   dmesg-ramoops-*（内核死机时写的）       → 内核死机
 *   console-ramoops 有「Restarting system」等 → 正常重启
 *   console-ramoops 没有                      → 看门狗重启（或其他没有经过正常关机的重启）
 *   都没有                                    → 断电后开机（内存断电后内容是乱的，ramoops 认不出签章）
 * 上一次的内核消息存到 /tmp/kernel-last.log，读完就删掉 pstore 里的纪录。每次开机只做一次（tw-wdt 可能被重新启动）
 */
#define TW_PSTORE_DIR		"/sys/fs/pstore"
#define TW_BOOT_CAUSE_DONE	"/tmp/.tw-boot-cause"
#define TW_LAST_KLOG		"/tmp/kernel-last.log"

static int
tw_copy_append(const char *src, FILE *out, const char *needle1, const char *needle2, const char *needle3)
{
	char line[512];
	int found = 0;
	FILE *in = fopen(src, "r");

	if (!in)
		return 0;
	while (fgets(line, sizeof(line), in)) {
		if (out)
			fputs(line, out);
		if ((needle1 && strstr(line, needle1)) || (needle2 && strstr(line, needle2)) || (needle3 && strstr(line, needle3)))
			found = 1;
	}
	fclose(in);
	return found;
}

static void
tw_boot_cause(int t)
{
	char path[300];
	struct dirent *e;
	DIR *d;
	FILE *out, *fp;
	int console = 0, clean = 0, panic = 0, oops = 0;

	if (access(TW_BOOT_CAUSE_DONE, F_OK) == 0)
		return;
	if ((fp = fopen(TW_BOOT_CAUSE_DONE, "w")))
		fclose(fp);
	if (access(TW_PSTORE_DIR, F_OK) != 0)
		return;		/* 内核没有 pstore（其他机型） */
	mount("pstore", TW_PSTORE_DIR, "pstore", 0, NULL);	/* 已经挂好会回 EBUSY，没关系 */
	if (!(d = opendir(TW_PSTORE_DIR)))
		return;
	out = fopen(TW_LAST_KLOG, "w");
	/* 先读死机纪录，再读主控台消息 */
	while ((e = readdir(d)) != NULL) {
		if (strncmp(e->d_name, "dmesg-", 6) != 0)
			continue;
		snprintf(path, sizeof(path), "%s/%s", TW_PSTORE_DIR, e->d_name);
		if (out)
			fprintf(out, "===== %s =====\n", e->d_name);
		if (tw_copy_append(path, out, "Panic", "Kernel panic", NULL))
			panic = 1;
		else
			oops = 1;
	}
	rewinddir(d);
	while ((e = readdir(d)) != NULL) {
		if (strncmp(e->d_name, "console-", 8) != 0)
			continue;
		snprintf(path, sizeof(path), "%s/%s", TW_PSTORE_DIR, e->d_name);
		if (out)
			fprintf(out, "===== %s =====\n", e->d_name);
		console = 1;
		if (tw_copy_append(path, out, "Restarting system", "System halted", "Power down"))
			clean = 1;
	}
	/* 读完就删（ramoops 会清掉那一段内存），下次开机只看到这一次的 */
	rewinddir(d);
	while ((e = readdir(d)) != NULL) {
		if (e->d_name[0] == '.')
			continue;
		snprintf(path, sizeof(path), "%s/%s", TW_PSTORE_DIR, e->d_name);
		unlink(path);
	}
	closedir(d);
	if (out)
		fclose(out);

	if (panic)
		logmessage(TW_WDT_LOG, "上次重启原因：内核死机（panic）。死机前的内核消息存在 %s", TW_LAST_KLOG);
	else if (console && !clean)
		logmessage(TW_WDT_LOG, "上次重启原因：硬件看门狗（系统卡住超过 %d 秒，没有经过正常关机）%s。最后的内核消息存在 %s",
			   t, oops ? "；之前还有内核错误（oops）" : "", TW_LAST_KLOG);
	else if (console)
		logmessage(TW_WDT_LOG, "上次重启原因：正常重启%s", oops ? "（之前有内核错误 oops，消息存在 " TW_LAST_KLOG "）" : "");
	else {
		unlink(TW_LAST_KLOG);
		logmessage(TW_WDT_LOG, "上次重启原因：断电后开机（或第一次开机）");
	}
}

int
tw_wdt_main(int argc, char *argv[])
{
	struct sigaction sa;
	FILE *fp;
	int fd, t, bootstatus = 0;

	(void)argc; (void)argv;

	if (access(TW_WDT_FLASHING, F_OK) == 0)
		return 1;

	if (daemon(0, 0) < 0)
		return 1;

	fd = open(TW_WDT_DEV, O_WRONLY);
	if (fd < 0) {
		logmessage(TW_WDT_LOG, "无法打开 %s（%s），硬件看门狗没有启动", TW_WDT_DEV, strerror(errno));
		return 1;
	}

	memset(&sa, 0, sizeof(sa));
	sa.sa_handler = tw_wdt_on_signal;
	sigemptyset(&sa.sa_mask);
	sigaction(SIGTERM, &sa, NULL);
	sigaction(SIGINT, &sa, NULL);
	sigaction(SIGHUP, &sa, NULL);
	signal(SIGPIPE, SIG_IGN);

	/* 不让 OOM 选中它：被 OOM 杀掉会在 60 秒后重启 */
	oom_score_adjust(getpid(), OOM_SCORE_ADJ_MIN);

	if ((fp = fopen(TW_WDT_PID, "w")) != NULL) {
		fprintf(fp, "%d", getpid());
		fclose(fp);
	}

	t = TW_WDT_TIMEOUT;
	ioctl(fd, WDIOC_SETTIMEOUT, &t);
	ioctl(fd, WDIOC_GETTIMEOUT, &t);
	if (ioctl(fd, WDIOC_GETBOOTSTATUS, &bootstatus) == 0 && (bootstatus & WDIOF_CARDRESET))
		logmessage(TW_WDT_LOG, "上次重启是硬件看门狗触发的（系统曾经卡住超过 %d 秒）", t);
	tw_boot_cause(t);
	logmessage(TW_WDT_LOG, "硬件看门狗已启动：系统卡住超过 %d 秒会自动重启", t);

	while (!tw_wdt_stop) {
		ioctl(fd, WDIOC_KEEPALIVE, 0);
		sleep(TW_WDT_FEED);	/* 收到信号会提早醒来 */
	}

	/* 正常停止：magic close，看门狗停下，不重启 */
	if (write(fd, "V", 1) != 1)
		logmessage(TW_WDT_LOG, "停止时写入失败，看门狗可能还在倒数");
	close(fd);
	unlink(TW_WDT_PID);
	logmessage(TW_WDT_LOG, "硬件看门狗已停止");
	return 0;
}

int
is_tw_wdt_run(void)
{
	return pids("tw-wdt");
}

void
start_tw_wdt(void)
{
	/* 锁定打开（tw_migrate.c 的锁定表），不看 watchdog_cpu */
	if (is_tw_wdt_run() || access(TW_WDT_FLASHING, F_OK) == 0)
		return;
	if (tw_wdt_flash_unsafe()) {
		logmessage(TW_WDT_LOG, "这台的 SPI Flash 使用 4-byte 地址模式，看门狗重启后开机程序会读不到固件而卡住，所以不启动硬件看门狗");
		/* 自动超频时内核可能已经先开了看门狗（tw-oc.c）：关掉，不然内核代喂到 watchdog.open_timeout 后会重启 */
		tw_wdt_magic_close();
		return;
	}
	eval("/sbin/tw-wdt");
}

void
stop_tw_wdt(void)
{
	char *svcs[] = { "tw-wdt", NULL };

	if (!is_tw_wdt_run())
		return;
	kill_services(svcs, 3, 1);
	/* 被 SIGKILL 的话看门狗还在倒数，这里补一次 magic close */
	tw_wdt_magic_close();
}

/* rc watchdog 每 10 秒调用：设置开着但程序不在（例如被误杀）就补开 */
void
tw_wdt_check(void)
{
	if (!is_tw_wdt_run() && !tw_wdt_flash_unsafe() && access(TW_WDT_FLASHING, F_OK) != 0)
		eval("/sbin/tw-wdt");
}

/* 刷机前调用。确定看门狗已停止回程 0；确定不了回程 -1（调用端不可刷机） */
int
tw_wdt_disarm_for_flash(void)
{
	int i;
	char *svcs[] = { "tw-wdt", NULL };

	close(open(TW_WDT_FLASHING, O_WRONLY | O_CREAT, 0644));
	kill_services(svcs, 3, 1);
	for (i = 0; i < 5; i++) {
		if (!is_tw_wdt_run() && tw_wdt_magic_close() == 0) {
			logmessage(TW_WDT_LOG, "刷机前已停止硬件看门狗");
			return 0;
		}
		sleep(1);
	}
	/* 驱动不存在（其他机型）就没有看门狗会中途重启，可以刷 */
	if (access(TW_WDT_DEV, F_OK) != 0)
		return 0;
	logmessage(TW_WDT_LOG, "刷机前无法确定看门狗已停止（%s），这次不刷机", strerror(errno));
	unlink(TW_WDT_FLASHING);	/* 什么都没写，看门狗可以照常补开 */
	return -1;
}
