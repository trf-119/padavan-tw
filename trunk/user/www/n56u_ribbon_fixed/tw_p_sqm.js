/*
 * padavan：数据包排序（SQM）页
 * 每个选项、每个值的说明都写在 SQ_F（同一份内容也在 内核移植试编/SQM页面选项说明.md）。
 * 设置存 nvram twq_*，应用走防火墙重建（rc 会运行 tw-sqm start，约 1 秒、不断线）。
 * 状态：/tw_api.asp?q=sqm（/tmp/twq/status.json）
 * 注意：httpd 会处理 .js 里的范本标记，这个文件不能出现「小于号＋百分比」或「小于号＋井字号」的连续字符。
 */
var SQ = { st: null };

/* type：opt＝选项卡、num＝数字、text＝文本。v：每个值的说明；lo／hi：调小／调大会怎样 */
var SQ_F = {
	mode: { label: '模式', type: 'opt', def: '2', v: [
		{ val: '0', title: '关闭', desc: '完全不动，跟没有 SQM 一样。所有流量进同一个硬件队列，先到先送。', cost: 'CPU 0' },
		{ val: '1', title: '只排序', desc: '交互流量（游戏、通话、网页点击、ACK）走优先信道，大量传输（下载、更新、视频）走一般信道。没有任何速率上限。线路不塞时感觉不出差别，塞的时候交互流量先走。', cost: 'CPU 约 1%；实测 519／527 Mbps，延迟跟关闭一样' },
		{ val: '2', title: '排序＋自动介入', desc: '包含「只排序」，另外量延迟。线路塞车（延迟变高、流量又大）时，才暂时把那个方向压在实际速率下方一点，让优先信道有作用；延迟恢复就逐步放开，最后完全解除。', cost: '平常每 5 秒 1 个 ping；有负载时每秒 ping 全部目标（最多 4 个）' }
	] },
	threaded: { label: '多线程收包', type: 'opt', def: '1', v: [
		{ val: '1', title: '开：低延迟', desc: '有线网卡收到的数据包交给独立的处理线程，系统把它排到比较闲的 CPU0。原本处理收包的 CPU1 从约 70% 降到约 50%，数据包排队等处理的时间比较短。', cost: '实测：CPU 忙时延迟中位数较低（11～17 → 3～11 ms）；总 CPU 多约 7 个百分点、速率少约 2%' },
		{ val: '0', title: '关：最大速率', desc: '收包留在网卡中断所在的 CPU1 直接处理，少一次线程切换，总 CPU 用量最低、速率最高。', cost: '实测：下载 500 Mbps、路由器忙碌 35～37%' }
	], note: '硬件 NAT 开着时，大部分数据包不经过 CPU，两种差别很小；只开 SFE 或有软件整形时差别才明显。差别主要在延迟中位数，95% 延迟两种差不多。可以随时切换，不会断线。' },
	wifi: { label: 'Wi-Fi 也排序', type: 'opt', def: '1', v: [
		{ val: '1', title: '开', desc: 'Wi-Fi 设备的上传、下载也照类别进优先／一般信道（跟有线同一组硬件队列）。下载另外在无线接口上让小数据包先送，并把小数据包改成音视频等级（WMM），在空中抢到比较前面的发送机会。', cost: 'Wi-Fi 下载本来就经过 CPU，只多一个数据包大小比对。实测（D3）满载时延迟中位 16–22 ms（关：46–49 ms），速度 246–254 Mbps（关：228–234）' },
		{ val: '0', title: '关', desc: 'Wi-Fi 维持原样，只有有线设备排序。', cost: '' }
	], note: 'Wi-Fi 下载也经过硬件队列，自动介入限速时会跟有线一起被管住；关掉时 Wi-Fi 下载会绕过上限。' },
	plan_down: { label: '申装下载速率', type: 'num', unit: 'Mbps', min: 0, max: 1000, def: '0', only: 2,
		v: [{ val: '0', desc: '自动学习：记下最近观察到的最高速率，每小时自动降 2%（不确定就用 0）' }, { val: '1～1000', desc: '用你填的数字，不学习' }],
		lo: '比实际低：介入后上限只会加回到这个数字，等于多了一个自己设的上限', hi: '比实际高：比较晚才判定「满载」，介入变慢' },
	plan_up: { label: '申装上传速率', type: 'num', unit: 'Mbps', min: 0, max: 1000, def: '0', only: 2,
		v: [{ val: '0', desc: '自动学习（同上）' }, { val: '1～1000', desc: '用你填的数字' }], lo: '同下载', hi: '同下载' },
	down_mode: { label: '下载方向介入', type: 'opt', def: '1', only: 2, v: [
		{ val: '1', title: '介入', desc: '下载塞车时暂时限速，让优先信道生效。', cost: '实测：限速时交互延迟从 18～39 ms 降到 3 ms' },
		{ val: '0', title: '不介入', desc: '下载塞车时不处理（排序照常）。', cost: '' }
	] },
	up_mode: { label: '上传方向介入', type: 'opt', def: '0', only: 2, v: [
		{ val: '0', title: '不介入', desc: '只管下载方向；上传照常排序，但不限速。', cost: '' },
		{ val: '1', title: '介入（不丢包）', desc: '上传塞车时也暂时限速。其他设备的交互流量可能受益；正在大量上传的那台设备自己会变慢很多（交换机叫它暂停，它自己的数据包一起等）。', cost: '限上传时，正在上传的那台设备自己的延迟会升到数百 ms（实测 309～621 ms）' }
	] },

	class_method: { label: '判断方式', type: 'opt', def: 'avg', v: [
		{ val: 'avg', title: '看平均数据包大小', desc: '看这条连接到目前为止、这个方向的平均数据包大小。下载的数据方向平均约 1400 字节，归一般信道；同一条连接的 ACK 方向平均约 52～80，归优先信道。比较不会被偶然的小数据包骗。', cost: '会打开连接追踪的字节计数（nf_conntrack_acct），只对之后新建的连接有效' },
		{ val: 'len', title: '看单一数据包大小', desc: '只看硬件接手那一刻的那个数据包。大量下载碰巧在小数据包时被接手，整条下载会被错放进优先信道。', cost: '不用打开字节计数；连接交给硬件之后就不会再重新判断，判断错了要等这条连接结束' }
	] },
	small_len: { label: '小数据包门槛', type: 'num', unit: '字节', min: 64, max: 600, def: '256',
		v: [{ val: '64～128', desc: '很严格：只有纯 ACK、ping、极小的游戏数据包算交互。漏掉的多，错放的少' },
			{ val: '129～256', desc: '一般：ACK、SSH、大多数游戏、语音通话（不含视频）算交互' },
			{ val: '257～600', desc: '宽松：网页的小请求、部分游戏的大数据包也算交互；大量传输被错放的机会增加' }],
		note: 'Wi-Fi 下载的比对只能用 128／256／512，会取最接近的值。' },
	udp_rt_len: { label: 'UDP 实时流量门槛', type: 'num', unit: '字节', min: 0, max: 1400, def: '0',
		v: [{ val: '0', desc: '关闭，UDP 跟其他流量用同一个小数据包门槛' },
			{ val: '300～1400', desc: 'UDP（不含 443 端口，避开 QUIC 下载）平均数据包在这个值以下就算交互。1200 可以抓到大多数视频通话，但 BT 的 uTP 也是 UDP，可能被错放进优先信道' }] },
	trust_dscp: { label: '信任设备的优先标记（DSCP）', type: 'opt', def: '0', v: [
		{ val: '0', title: '不理会', desc: '只照数据包大小、连接端口、设备判断。', cost: '' },
		{ val: '1', title: '信任', desc: '局域网设备送出的数据包标了 EF、CS4～CS6、AF4x（游戏主机、视频会议软件常用）就直接算交互。只看上传方向；运营商送进来的标记通常已经被清掉。', cost: '' }
	] },
	prio_ports: { label: '交互连接端口', type: 'text', def: '', ph: 'tcp:22,udp:3074,udp:27000-27100',
		v: [{ val: '空白', desc: '不指定' }, { val: '协定:端口 或 协定:起-迄', desc: '逗号分隔，最多 15 段。列在这里的一律走优先信道，不看数据包大小（用在上面判断漏掉的进程）' }] },
	prio_ips: { label: '交互设备', type: 'text', def: '', ph: '192.168.1.50',
		v: [{ val: '空白', desc: '不指定' }, { val: '局域网 IP', desc: '逗号分隔，最多 8 个（IPv4、IPv6 都可以）。这些设备的所有流量都走优先信道；注意它下载更新时也会走优先信道' }] },
	bulk_ports: { label: '背景连接端口', type: 'text', def: '', ph: 'tcp:6881-6889,udp:6881-6889',
		v: [{ val: '空白', desc: '不指定' }, { val: '协定:端口', desc: '格式同交互连接端口。顺位最后（例如 BT、NAS 备份）；两条信道时并入一般信道，只保证不会被误判成交互。优先度高于上面所有判断' }] },
	bulk_ips: { label: '背景设备', type: 'text', def: '', ph: '192.168.1.20',
		v: [{ val: '空白', desc: '不指定' }, { val: '局域网 IP', desc: '逗号分隔，最多 8 个。这些设备的流量走背景信道' }] },

	classes: { label: '信道数', type: 'opt', def: '4', v: [
		{ val: '4', title: '四条信道', desc: '实时（ping、DNS、连接创建）＋交互＋一般＋背景。万一有大量传输被错放进交互信道，ping 和 DNS 还有自己的车道，量延迟的 ping 也不受影响。', cost: '' },
		{ val: '2', title: '两条信道', desc: '优先（交互与实时合并）＋一般（其他全部）。', cost: '被错放进优先信道的大量传输，会跟 ping、DNS 挤同一条信道' }
	] },
	prio_rate: { label: '交互信道保证带宽', type: 'num', unit: 'Mbps', min: 1, max: 200, def: '30',
		v: [{ val: '1～10', desc: '只够 ping、游戏、语音；交互流量超过这个量时，超过的部分跟一般流量一起排队' },
			{ val: '11～50', desc: '一般家用：游戏、语音、视频通话、网页都够' },
			{ val: '51～200', desc: '很宽；如果有大量传输被错放进交互信道，它也一起拿到优先权，反而挤到真正的交互流量' }],
		note: '这是下限，不是上限：交互流量用不完的部分，一般信道照用。自动介入时会自动降成「当时上限的 30%」以内。' },
	top_rate: { label: '实时信道保证带宽', type: 'num', unit: 'Mbps', min: 1, max: 50, def: '5', only4: 1,
		v: [{ val: '1～50', desc: '给 ping、DNS、连接创建。这类流量很小，通常 5 Mbps 就用不完' }] },
	bg_weight: { label: '背景信道权重', type: 'num', unit: '', min: 1, max: 8, def: '1', only4: 1,
		v: [{ val: '1', desc: '背景信道只分到约 1/9，一般流量一来就让出去' }, { val: '2～7', desc: '介于中间' }, { val: '8', desc: '跟一般信道平分，等于没有降级' }],
		note: '保证带宽都分完之后，剩下的带宽照权重分（其他信道固定 8）。' },

	cap_method: { label: '上限下在哪里', type: 'opt', def: 'B', only: 2, v: [
		{ val: 'B', title: '只限一般信道', desc: '只压一般和背景信道，交互、实时信道和路由器自己的数据包完全不受上限影响。', cost: '实测：下载限 150 Mbps 时延迟 3／8 ms（中位／95%）' },
		{ val: 'A', title: '限整个方向', desc: '整个方向一起压，交互信道靠保证带宽先走。', cost: '实测：下载限 150 Mbps 时延迟 4／7 ms' }
	] },
	reflectors: { label: '延迟检测目标', type: 'text', def: 'gw 223.5.5.5 119.29.29.29 180.76.76.76', only: 2,
		v: [{ val: '1 个', desc: '最省，但那个目标自己变慢会被当成线路塞车' }, { val: '2～3 个', desc: '建议' }, { val: '4 个', desc: '更稳，有负载时每秒 4 个 ping' }],
		note: '空格分隔的 IPv4 地址；写 gw 代表自动找运营商网关（换运营商、重新拨号都会跟着变）。默认是运营商网关、阿里 DNS（223.5.5.5）、腾讯 DNS（119.29.29.29）、百度 DNS（180.76.76.76），适用于中国大陆宽带。每轮同时检测全部目标并取最快的；闲置时每 5 秒只检测一个。' },
	idle_interval: { label: '闲置量测间隔', type: 'num', unit: '秒', min: 2, max: 60, def: '5', only: 2,
		lo: '2～4：基准延迟更新快，ping 比较多', hi: '16～60：最安静；运营商换路由后要比较久才学到新的正常延迟' },
	rtt_samples: { label: '延迟采样数', type: 'num', unit: '轮', min: 3, max: 15, def: '5', only: 2,
		lo: '3：反应快，偶发的一个慢数据包比较容易造成误判', hi: '8～15：很稳，但塞车要持续比较久才看得出来' },
	base_window: { label: '正常延迟的窗口', type: 'num', unit: '秒', min: 60, max: 3600, def: '600', only: 2,
		lo: '60～300：很快跟上路由变化；长时间有负载时基准容易被拉高', hi: '601～3600：很稳；运营商换路由后要比较久才更新' },
	rtt_high: { label: '介入门槛', type: 'num', unit: 'ms', min: 5, max: 200, def: '20', only: 2,
		lo: '5～15：很敏感，稍微排队就介入，介入次数多', hi: '41～200：只管严重塞车', note: '延迟比平常高出多少毫秒算「塞车」。16～40 是玩游戏、通话会开始感觉到的程度。' },
	rtt_low: { label: '恢复门槛', type: 'num', unit: 'ms', min: 2, max: 100, def: '8', only: 2,
		lo: '2～5：要降得很低才算恢复，上限放开得慢', hi: '16～100：很快就算恢复，上限容易放开又收紧', note: '必须小于介入门槛；两个门槛中间不动作，防止反复开关。' },
	load_pct: { label: '满载判断', type: 'num', unit: '% 峰值', min: 20, max: 95, def: '70', only: 2,
		lo: '20～40：流量不大也会介入', hi: '71～95：接近跑满才介入', note: '延迟高但流量不大，表示塞车不在这条在线（例如远程服务器慢），就不介入。' },
	min_load: { label: '最低负载', type: 'num', unit: 'Mbps', min: 1, max: 500, def: '20', only: 2,
		v: [{ val: '1～500', desc: '还没学到峰值、也没填申装速率时，流量超过这个值才算有负载' }] },
	confirm_n: { label: '确认轮数', type: 'num', unit: '轮', min: 3, max: 20, def: '6', only: 2,
		lo: '3：约 3 秒就决定', hi: '20：间歇性塞车也抓得到，但要 20 秒才决定', note: '连续量 N 轮（每轮 1 秒），其中至少 K 轮偏高才介入。' },
	confirm_k: { label: '其中偏高几轮', type: 'num', unit: '轮', min: 1, max: 20, def: '4', only: 2,
		lo: '接近 1：容易介入', hi: '等于确认轮数：要每一轮都偏高才介入' },
	ctl_interval: { label: '介入中调整间隔', type: 'num', unit: '秒', min: 1, max: 10, def: '2', only: 2,
		lo: '1：调得勤、收敛快，可能来回摆动', hi: '10：稳但收敛慢' },
	settle_sec: { label: '调整后观察', type: 'num', unit: '秒', min: 1, max: 15, def: '3', only: 2,
		lo: '1：硬件队列还没排空就下判断，容易压过头', hi: '15：慢但准' },
	step_down: { label: '每次往下压', type: 'num', unit: '%', min: 3, max: 30, def: '5', only: 2,
		lo: '3～5：压得温和，尽量保住速率，延迟降得慢一点', hi: '15～30：延迟降得快，速率掉得多' },
	step_up: { label: '每次加回', type: 'num', unit: '% 峰值', min: 1, max: 20, def: '5', only: 2,
		lo: '1～3：速率回升慢', hi: '10～20：放得快，容易又塞回去' },
	up_hold: { label: '几个正常周期才加回', type: 'num', unit: '周期', min: 1, max: 30, def: '3', only: 2,
		lo: '1：放得快', hi: '30：很保守' },
	floor_pct: { label: '最多压到', type: 'num', unit: '% 峰值', min: 20, max: 95, def: '75', only: 2,
		lo: '20～40：可以压得很深，适合运营商常大幅降速的线路', hi: '76～95：最多只少一点速率；塞车很严重时可能压不下来，会走到「放弃」',
		note: '不管延迟多高，上限最低只压到峰值的这个比例。默认 75%：不会变成大瓶颈。' },
	floor_min: { label: '绝对下限', type: 'num', unit: 'Mbps', min: 1, max: 100, def: '5', only: 2,
		v: [{ val: '1～100', desc: '上限永远不低于这个值' }] },
	min_hold: { label: '介入最短时间', type: 'num', unit: '秒', min: 5, max: 300, def: '10', only: 2,
		lo: '5：解除快，可能马上又介入', hi: '300：塞车结束后还多限一阵子' },
	release_pct: { label: '没需求的判断', type: 'num', unit: '% 上限', min: 10, max: 90, def: '50', only: 2,
		lo: '10～30：要几乎没流量才解除', hi: '60～90：流量一降就解除', note: '实际速率低于上限的这个比例，算「不需要上限了」。' },
	release_sec: { label: '没需求多久解除', type: 'num', unit: '秒', min: 5, max: 600, def: '15', only: 2,
		lo: '5：下载一停就解除', hi: '600：保留上限比较久' },
	giveup_sec: { label: '放弃等待', type: 'num', unit: '秒', min: 5, max: 120, def: '20', only: 2,
		lo: '5：很快放弃，不浪费速率', hi: '120：试比较久', note: '压到下限延迟还是高，表示塞车不在这段（Wi-Fi、远程、量测目标本身），就解除上限。' },
	lockout_min: { label: '放弃后暂停', type: 'num', unit: '分钟', min: 1, max: 120, def: '15', only: 2,
		lo: '1：很快又试', hi: '120：放弃后安静比较久' },
	max_per_hour: { label: '每小时最多介入', type: 'num', unit: '次', min: 1, max: 30, def: '6', only: 2,
		lo: '1：很少介入', hi: '30：线路不稳时频繁介入' },
	fail_rounds: { label: '量不到几轮算失联', type: 'num', unit: '轮', min: 2, max: 10, def: '3', only: 2,
		lo: '2：很快判定失联', hi: '10：容忍目标偶尔不回' },
	fail_hold: { label: '失联时上限保留', type: 'num', unit: '秒', min: 0, max: 60, def: '10', only: 2,
		v: [{ val: '0', desc: '一量不到就立刻解除上限' }, { val: '1～60', desc: '介入中量不到时，上限最多保留这么久，之后一律解除' }] }
};
var SQ_SECTIONS = [
	{ id: 'basic', title: '基本设置', keys: ['mode', 'threaded', 'wifi'] },
	{ id: 'rate', title: '速率管理', lead: '只有「排序＋自动介入」会用到。默认取向：低延迟、小数据包优先、尽量跑满速，最多只压到峰值的 75%。', keys: ['plan_down', 'plan_up', 'down_mode', 'up_mode'] },
	{ id: 'cls', title: '流量分类', lead: '分类只看每条连接开头的几十个数据包；硬件 NAT 接手后，整条连接固定在那条信道。', keys: ['class_method', 'small_len', 'udp_rt_len', 'trust_dscp', 'prio_ports', 'prio_ips', 'bulk_ports', 'bulk_ips'], fixed: 1 },
	{ id: 'q', title: '高端：排序', fold: 1, keys: ['classes', 'prio_rate', 'top_rate', 'bg_weight'] },
	{ id: 'auto', title: '高端：自动介入', fold: 1, lead: '这些设置决定什幺时候算塞车、要压到多少、多久放开。不确定时维持默认值；线路平常延迟就会跳动的，可以把「介入门槛」调大，减少误判。', keys: ['cap_method', 'reflectors', 'idle_interval', 'rtt_samples', 'base_window', 'rtt_high', 'rtt_low', 'load_pct', 'min_load', 'confirm_n', 'confirm_k', 'ctl_interval', 'settle_sec', 'step_down', 'step_up', 'up_hold', 'floor_pct', 'floor_min', 'min_hold', 'release_pct', 'release_sec', 'giveup_sec', 'lockout_min', 'max_per_hour', 'fail_rounds', 'fail_hold'] }
];

function sq_cur(k) { var v = NV['twq_' + k]; return v == null || v === '' ? SQ_F[k].def : TW.unent(v); }
function sq_vals(f) {
	var h = '';
	if (f.v && f.type != 'opt') h += '<ul class="sq-vals">' + f.v.map(function (x) { return '<li><b>' + TW.esc(x.val) + '</b>' + TW.esc(x.desc) + '</li>'; }).join('') + '</ul>';
	if (f.lo || f.hi) h += '<ul class="sq-vals">' + (f.lo ? '<li><b>调小</b>' + TW.esc(f.lo) + '</li>' : '') + (f.hi ? '<li><b>调大</b>' + TW.esc(f.hi) + '</li>' : '') + '</ul>';
	if (f.note) h += '<div class="tw-help">' + TW.esc(f.note) + '</div>';
	return h;
}
function sq_field(k) {
	var U = TW, f = SQ_F[k], cur = sq_cur(k), h = '<div class="sq-field" id="sq-f-' + k + '">';
	var defTxt = f.type == 'opt' ? (f.v.filter(function (x) { return x.val == f.def; })[0] || {}).title : (f.def === '' ? '空白' : f.def + (f.unit ? ' ' + f.unit : ''));
	h += '<div class="sq-head"><span class="tw-field-label">' + U.esc(f.label) + '</span><span class="tw-small tw-muted">默认：' + U.esc(defTxt) + (f.type == 'num' ? '；范围 ' + f.min + '～' + f.max + (f.unit ? ' ' + U.esc(f.unit) : '') : '') + '</span></div>';
	if (f.type == 'opt') {
		h += '<div class="tw-options" role="group" aria-label="' + U.esc(f.label) + '">' + f.v.map(function (x) {
			return '<button type="button" class="tw-option" data-k="' + k + '" data-v="' + U.esc(x.val) + '" aria-pressed="' + (x.val == cur) + '" onclick="sq_pick(this)">' +
				'<span class="tw-option-title">' + U.esc(x.title) + (x.val == f.def ? ' ' + U.chip('info', '默认') : '') + '</span>' +
				'<span class="tw-option-desc">' + U.esc(x.desc) + '</span>' + (x.cost ? '<span class="tw-option-cost tw-muted">' + U.esc(x.cost) + '</span>' : '') + '</button>';
		}).join('') + '</div>';
	} else {
		h += '<div class="sq-input"><input type="' + (f.type == 'num' ? 'number' : 'text') + '" id="sq-' + k + '"' +
			(f.type == 'num' ? ' min="' + f.min + '" max="' + f.max + '" step="1" inputmode="numeric"' : ' maxlength="200"') +
			(f.ph ? ' placeholder="' + U.esc(f.ph) + '"' : '') + ' value="' + U.esc(cur) + '">' + (f.unit ? '<span class="tw-muted">' + U.esc(f.unit) + '</span>' : '') + '</div>';
	}
	return h + sq_vals(f) + '</div>';
}
function sq_section(s) {
	var U = TW, body = (s.lead ? '<p class="tw-lead">' + U.esc(s.lead) + '</p>' : '') + s.keys.map(sq_field).join('');
	if (s.fixed) body += '<div class="sq-field"><span class="tw-field-label">固定规则（不能改）</span><ul class="sq-vals">' +
		'<li><b>最优先</b>ping、DNS（53）、DoT（853）、NTP（123）、TCP 连接创建／结束；四条信道时走「实时」，两条时走优先信道</li>' +
		'<li><b>路由器自己</b>往外送的数据包（智能 DNS 查找、量延迟的 ping）照上传方向分类；往局域网送的不分类</li>' +
		'<li><b>局域网对局域网</b>不分类（不经过这组队列）</li></ul></div>';
	if (s.fold) return '<details class="tw-adv-box sq-fold" id="sq-s-' + s.id + '"' + (location.hash == '#adv' ? ' open' : '') + '><summary>' + U.esc(s.title) + '</summary><div class="tw-adv-body">' + body + '</div></details>';
	return U.card({ title: s.title, id: 'sq-s-' + s.id, body: body });
}

function page_init() {
	var U = TW;
	var h = U.pageHead({ title: '数据包排序（SQM）', crumbs: [{ label: '流量管理' }, { label: '数据包排序' }],
		sub: '调整数据包的先后顺序：游戏、通话、网页点击这类小数据包先走，大量下载照跑。平常不限速，也不额外丢包。' });
	if (NV.sw_mode == '3') { U.mount(h + U.stateBox('unavailable', 'AP 模式没有互联网连接，不需要数据包排序')); return; }
	if (NV.hw_nat_mode == '0') h += '<div class="tw-note tw-s-warn" style="margin-bottom:16px">硬件 NAT 目前关闭，排序不会生效（只有硬件 NAT 转送的连接才进硬件队列）。到 <a href="Advanced_WAN_Content.asp">原始 WAN 设置</a> 打开。</div>';
	h += U.card({ title: '目前状态', id: 'sq-status-card', bodyId: 'sq-status', body: U.stateBox('loading') });
	h += SQ_SECTIONS.map(sq_section).join('');
	h += '<div class="tw-actions sq-bar">' + U.button('应用', { primary: true, onclick: 'sq_apply()' }) + U.button('全部改回默认值', { ghost: true, onclick: 'sq_defaults()' }) + '</div>';
	U.mount(h);
	sq_dim();
	U.poll(sq_poll, 3000);
}
function sq_pick(b) {
	var k = b.getAttribute('data-k');
	var bs = document.querySelectorAll('.tw-option[data-k="' + k + '"]');
	for (var i = 0; i < bs.length; i++) bs[i].setAttribute('aria-pressed', bs[i] === b ? 'true' : 'false');
	if (k == 'mode' || k == 'classes') sq_dim();
}
function sq_get(k) {
	var f = SQ_F[k];
	if (f.type == 'opt') { var b = document.querySelector('.tw-option[data-k="' + k + '"][aria-pressed="true"]'); return b ? b.getAttribute('data-v') : f.def; }
	var el = TW.$('sq-' + k); return el ? String(el.value).trim() : f.def;
}
/* 用不到的选项变淡（例如模式 1 时，自动介入的参数） */
function sq_dim() {
	var mode = sq_get('mode'), cls = sq_get('classes');
	Object.keys(SQ_F).forEach(function (k) {
		var f = SQ_F[k], el = TW.$('sq-f-' + k); if (!el) return;
		var off = (k != 'mode' && mode == '0') || (f.only == 2 && mode != '2') || (!!f.only4 && cls != '4');
		el.classList.toggle('sq-off', !!off);
	});
}
function sq_apply() {
	var U = TW, fields = {}, bad = [], changed = 0;
	Object.keys(SQ_F).forEach(function (k) {
		var f = SQ_F[k], v = sq_get(k);
		if (f.type == 'num') {
			if (!/^\d+$/.test(v) || +v < f.min || +v > f.max) { bad.push(f.label + '（' + f.min + '～' + f.max + '）'); return; }
			if (k == 'udp_rt_len' && +v > 0 && +v < 300) { bad.push(f.label + '（0 或 300～1400）'); return; }
		}
		if (k == 'reflectors' && !/^(gw|\d{1,3}(\.\d{1,3}){3})( +(gw|\d{1,3}(\.\d{1,3}){3})){0,3}$/.test(v)) { bad.push(f.label + '（1～4 个 IPv4 或 gw，空白分隔）'); return; }
		if ((k == 'prio_ports' || k == 'bulk_ports') && v && !/^((tcp|udp):\d{1,5}(-\d{1,5})?)(,(tcp|udp):\d{1,5}(-\d{1,5})?){0,14}$/.test(v.replace(/\s+/g, ''))) { bad.push(f.label + '（例如 tcp:22,udp:27000-27100）'); return; }
		if ((k == 'prio_ips' || k == 'bulk_ips') && v && !/^[0-9a-fA-F:.]+(,[0-9a-fA-F:.]+){0,7}$/.test(v.replace(/\s+/g, ''))) { bad.push(f.label + '（IP，逗号分隔，最多 8 个）'); return; }
		if (k.indexOf('ports') > 0 || k.indexOf('ips') > 0) v = v.replace(/\s+/g, '');
		fields['twq_' + k] = v;
		if (v != sq_cur(k)) changed++;
	});
	if (+fields.twq_rtt_low >= +fields.twq_rtt_high) bad.push('恢复门槛要小于介入门槛');
	if (+fields.twq_confirm_k > +fields.twq_confirm_n) bad.push('「其中偏高几轮」不能大于确认轮数');
	if (bad.length) { U.toast('请修正：' + bad.join('、'), 'bad'); return; }
	if (!changed) { U.toast('没有变更'); return; }
	var imp = ['重新应用分类规则与硬件队列约 1 秒，不会断线', '已经在传的连接会重新分类一次（瞬间改走 CPU，之后回到硬件）'];
	if (fields.twq_threaded != sq_cur('threaded')) imp.push('多线程收包改成「' + (fields.twq_threaded == '1' ? '开：低延迟' : '关：最大速率') + '」');
	U.apply({ sid: 'TwqConf;', fields: fields, title: '应用数据包排序设置？', impacts: imp });
}
function sq_defaults() {
	Object.keys(SQ_F).forEach(function (k) {
		var f = SQ_F[k];
		if (f.type == 'opt') { var b = document.querySelector('.tw-option[data-k="' + k + '"][data-v="' + f.def + '"]'); if (b) sq_pick(b); }
		else { var el = TW.$('sq-' + k); if (el) el.value = f.def; }
	});
	sq_dim();
	TW.toast('已填回默认值，按「应用」才会生效');
}

/* ---------- 状态 ---------- */
var SQ_STATE = {
	off: ['off', '关闭', '数据包排序没有激活'],
	sort: ['ok', '排序中', '交互流量走优先信道；没有速率上限'],
	normal: ['ok', '排序中，线路正常', '没有速率上限；有塞车时才会自动介入'],
	confirm: ['warn', '确认中', '延迟变高、流量很大，确认几秒是不是真的塞车'],
	control: ['warn', '自动介入中', '暂时压住大量传输，让交互流量先走；延迟恢复就放开'],
	unsupported: ['off', '这台不支持', '没有硬件队列（QDMA）']
};
function sq_mbps(k) { return k == null ? '--' : TW.num(k / 1000, k >= 100000 ? 0 : 1); }
function sq_poll() {
	return TW.api('sqm').then(function (r) { SQ.st = r; sq_status(r); });
}
function sq_status(r) {
	var U = TW;
	var g = U.guard(r, { warming: '刚应用，状态几秒后出现', unavailable: '这个固件还没有数据包排序' });
	if (g) { U.set('sq-status', g); return; }
	var s = SQ_STATE[r.state] || ['unknown', r.state, ''];
	var sub = s[2];
	if (r.note == 'nowan') { s = ['bad', '没有互联网连接', '连接恢复后自动继续']; sub = s[2]; }
	if (r.note == 'inactive') { s = ['warn', '未生效', '硬件排序被关闭（硬件 NAT 关了或模块重新加载），等防火墙重建后恢复']; sub = s[2]; }
	if (r.lock_s > 0) sub = '上次介入没有改善（塞车不在这段），' + U.fmtDur(r.lock_s) + '后才会再试';
	var h = U.conclusion({ state: s[0], title: s[1], sub: U.esc(sub) });
	h += '<div class="tw-grid tw-grid-metrics" style="margin-top:12px">';
	if (r.mode == 2) {
		h += U.metric({ label: '延迟（目前／平常）', value: r.rtt_ms == null ? '--' : U.num(r.rtt_ms, 1), unit: 'ms', ref: '平常 ' + (r.base_ms == null ? '学习中' : U.num(r.base_ms, 1) + ' ms') + (r.delta_ms != null ? '，高出 ' + U.num(r.delta_ms, 1) + ' ms' : '') });
		h += U.metric({ label: '下载', value: sq_mbps(r.dn_kbps), unit: 'Mbps', ref: (r.cap_dn_kbps ? '上限 ' + sq_mbps(r.cap_dn_kbps) + ' Mbps' : '没有上限') + '；峰值 ' + sq_mbps(r.peak_dn_kbps) });
		h += U.metric({ label: '上传', value: sq_mbps(r.up_kbps), unit: 'Mbps', ref: (r.cap_up_kbps ? '上限 ' + sq_mbps(r.cap_up_kbps) + ' Mbps' : '没有上限') + '；峰值 ' + sq_mbps(r.peak_up_kbps) });
	}
	var th = String(r.threaded) == 'Y' || String(r.threaded) == '1';
	h += U.metric({ label: '多线程收包', value: r.threaded == null || r.threaded === '' ? '不支持' : th ? '开' : '关', ref: th ? '低延迟' : '最大速率' });
	h += U.metric({ label: 'Wi-Fi 下载排序', value: { ok: '运行中', nomod: '固件不支持', notc: '固件不支持', off: '关' }[r.wifi] || '--', ref: r.wifi == 'ok' ? '小数据包先送＋WMM 音视频等级' : '' });
	h += '</div>';
	if (r.events && r.events.length) {
		var ACT = { cap: '开始介入', release: '解除', giveup: '放弃' }, DIR = { dn: '下载', up: '上传', all: '全部' };
		h += '<h3 class="sq-sub">最近的介入纪录</h3>' + U.timeline(r.events.slice().reverse().map(function (e) {
			return { ts: e.t, level: e.act == 'cap' ? 'warn' : 'ok', type: 'info',
				text: (DIR[e.dir] || e.dir) + ' ' + (ACT[e.act] || e.act) + '：' + e.why + (e.cap_kbps ? '（上限 ' + sq_mbps(e.cap_kbps) + ' Mbps）' : '') };
		}));
	} else if (r.mode == 2) h += '<div class="tw-small tw-muted" style="margin-top:10px">还没有介入纪录（纪录只放在内存，重启清掉）</div>';
	U.set('sq-status', h);
}
