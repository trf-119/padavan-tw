/*
 * padavan-tw：多台 AP（docs/MULTI-AP.md）
 * 主路由器：拓朴图＋点节点看细节、进后台＋这台的角色
 * AP 模式：精简接口（拓朴图、接回方式与备援、Wi-Fi、这台）；菜单也只剩用得到的（state.js）
 */
var AP_ROLE = {
	router: { t: '主路由器', ico: 'globe', d: '负责上网、分配 IP，并协调所有 AP。家里只要一台。' },
	wire: { t: '有线 AP', ico: 'link', d: '用网络线接回主路由器，最快最稳。线断了可以自动改用 Wi-Fi。' },
	wifi: { t: '无线 AP', ico: 'wifi', d: '拉不到线时，用 Wi-Fi 接回信号最好的 AP，再把信号发出去。' }
};

function ap_role() {
	var s = ap_self();
	if (s && s.role) return s.role;
	if (NV.sw_mode != '3') return 'router';
	return (NV.wl_mode > '2' || NV.rt_mode > '2') ? 'wifi' : 'wire';
}

function page_init() {
	AP.draw = ap_render;
	var U = TW, ap = NV.sw_mode == '3';
	U.mount(U.pageHead({ title: ap ? '这台 AP' : '多台 AP', sub: ap ? U.esc(NV.ap_name || NV.name) : '家里的 AP 会自动互相找到，点一台看细节' }) + '<div id="ap-body" class="tw-page">' + U.stateBox('loading') + '</div>');
	U.poll(function () {
		return U.api('roam').then(function (r) {
			AP.r = r;
			if (!AP.w && !AP.drag) ap_render();	/* 拖曳地图中先不重画 */
		});
	}, 5000);
}
function ap_render() {
	var U = TW, r = AP.r, g = U.guard(r), role = ap_role(), h = '';
	if (g) h = g;
	else {
		h = ap_conclusion(role) + '<section class="tw-card tw-ap-mapcard" id="map" aria-label="AP 拓朴图">' + ap_map() + '<div id="ap-detail">' + ap_detail() + '</div></section>';
		h += as_plan_card();
		if (role != 'router') h += ap_uplink();
		h += as_card(role);
	}
	h += role == 'router' ? U.card({ id: 'role', title: '这台的角色', body: ap_roles(role) }) : ap_this(role);
	U.set('ap-body', h);
}

/* ---------- 结论 ---------- */
function ap_conclusion(role) {
	var U = TW, l = ap_list(), kids = l.filter(function (a) { return a.role != 'router'; }), bad = kids.filter(ap_issue), me = ap_self(), is;
	if (NV.reverted == '1') return U.conclusion({ state: 'warn', title: '已自动改回原本的设置', sub: '刚才的切换 5 分钟内连不到主路由器。常见原因是密码错、信号太弱或网络线没接好。<a href="tw_uplink.asp">再试一次</a>' });
	if (role != 'router') {
		is = ap_issue(me);
		if (is) return U.conclusion({ state: is.s, title: is.t, sub: U.esc(is.d) });
		return U.conclusion({ state: 'ok', title: '已接上' + (ap_main() ? '主路由器「' + ap_main().name + '」' : '主路由器，可以上网'), sub: me.uplink == 'wifi' ? '用 Wi-Fi 接回，信号' + U.signal(me.up_rssi).label : '用网络线接回' });
	}
	if (l.filter(function (a) { return a.role == 'router' && a.online; }).length > 1) return U.conclusion({ state: 'bad', title: '家里有两台主路由器', sub: '两台都在分配 IP，设备可能连不上网络。请把其中一台改成 AP。' });
	if (!kids.length) return U.conclusion({ state: 'off', title: '目前只有这一台', sub: '把另一台 padavan-tw 设成 AP，接上后约 10 秒会自动出现在图上。' });
	if (bad.length) return U.conclusion({ state: U.worst(bad.map(function (a) { return ap_issue(a).s; })), title: bad.length + ' 台 AP 需要注意', sub: bad.map(function (a) { return U.esc(a.name) + '：' + ap_issue(a).t; }).join('、') });
	return U.conclusion({ state: 'ok', title: l.length + ' 台都正常', sub: l.reduce(function (n, a) { return n + a.clients_24 + a.clients_5; }, 0) + ' 台设备用 Wi-Fi 连着' });
}

/* ---------- AP 模式：接回方式与备援 ---------- */
function ap_uplink() {
	var U = TW, me = ap_self(), b = me.backup || {}, mode = me.role == 'wifi' ? 'wifi' : b.on ? 'both' : 'wire';
	var row = function (ico, t, st, tx, d) { return '<li><span class="tw-dev-ico">' + U.icon(ico, 20) + '</span><span class="tw-ap-up-t"><b>' + t + '</b><span class="tw-dev-sub">' + d + '</span></span>' + U.chip(st, tx) + '</li>'; };
	var h = '<ul class="tw-ap-up">';
	if (mode != 'wifi') h += row('link', '网络线', me.failover != null ? 'bad' : 'ok', me.failover != null ? '断线' : '使用中', me.failover != null ? '等它恢复，稳定 30 秒后换回来' : '主要');
	if (mode != 'wire') h += row('wifi', 'Wi-Fi', me.uplink == 'wifi' ? 'ok' : 'info', me.uplink == 'wifi' ? '使用中' : '待命', me.uplink == 'wifi' ? '接到 ' + U.esc(ap_up(me)) + '，' + me.up_rssi + ' dBm' : '网络线断了就自动接上');
	h += '</ul>';
	if (mode != 'wire' && AP.r.cands && AP.r.cands.length) h += '<details><summary class="tw-small">可以接的 AP（' + AP.r.cands.length + '）</summary><ul class="tw-ap-devs">' + AP.r.cands.map(function (c, i) {
		var s = U.signal(c.rssi); return '<li><span>' + (i + 1) + '. ' + U.esc(c.name) + '（' + c.band + 'G）</span><span class="' + (c.inet ? 'tw-muted' : 'tw-v-bad') + '">' + (c.inet ? '有网络' : '没有网络，略过') + '</span><span class="tw-v-' + s.state + '">' + s.label + '</span></li>'; }).join('') + '</ul></details>';
	h += '<div class="tw-actions">' + U.button('改接法或换 Wi-Fi', { href: 'tw_uplink.asp', small: true }) + '</div>';
	return U.card({ id: 'uplink', title: '怎么接回主路由器', body: h });
}
function ap_this(role) {
	var U = TW;
	return '<div class="tw-grid-2">' + U.card({ title: 'Wi-Fi', body: '<dl class="tw-kv"><dt>名称</dt><dd>' + U.esc(NV.rt_ssid) + '</dd><dt>漫游</dt><dd>' + ((ap_self() || {}).same_ssid === false ? '名称跟主路由器不同，不会自动换' : '跟主路由器同名，会自动换') + '</dd></dl><div class="tw-actions">' + U.button('修改 Wi-Fi', { href: 'tw_wifi.asp', small: true }) + '</div>' }) +
		U.card({ title: '这台', body: '<p class="tw-small tw-muted">上网、防火墙、连接端口转送、DNS（含黑潮）都由主路由器负责，这台已禁用。设置还在，改回主路由器就会恢复。</p><div class="tw-actions">' +
			U.button('系统与更新', { href: 'tw_system.asp', small: true }) + U.button('重新开机', { small: true, onclick: 'TW.rebootRouter()' }) + U.button('改回主路由器', { small: true, onclick: 'ap_to_router()' }) + '</div>' }) + '</div>';
}
function ap_roles(role) {
	var U = TW;
	return '<div class="tw-options" role="group" aria-label="这台的角色">' + ['router', 'wire', 'wifi'].map(function (k) {
		var o = AP_ROLE[k], on = k == role;
		return '<button type="button" class="tw-option" aria-pressed="' + on + '"' + (on ? '' : ' onclick="location.href=\'tw_uplink.asp#' + (k == 'wire' ? 'both' : k) + '\'"') + '><span class="tw-option-title"><span class="tw-inline">' + U.icon(o.ico, 18) + o.t + '</span>' + (on ? U.chip('info', '目前') : '') + '</span><span class="tw-option-desc">' + o.d + '</span></button>';
	}).join('') + '</div>';
}

/* ---------- 切换角色：变成 AP 在 tw_uplink.asp；改回主路由器在这里 ---------- */
function ap_to_router() {
	var U = TW;
	U.dialog({ title: '改回主路由器？', body: '<p><b>先拔掉接到其他路由器的线</b>，避免两台都在分配 IP。</p>', ok: '改回主路由器',
		impacts: ['重新开机，约 2 分钟不能上网', '这台会开始负责上网、分配 IP、防火墙与 DNS，用原本保留的设置', '后台网址变回 http://' + NV.lan_ip] }).then(function (y) {
		if (!y) return;
		U.hiddenForm({ current_page: '', next_page: '', group_id: '', action_script: '', action_mode: ' Apply ', sid_list: 'WLANConfig11a;WLANConfig11b;IPConnection;', sw_mode: '1', tw_uplink: '', wl_mode_x: '0', rt_mode_x: '0' }).submit();
		window.showLoading = function () {};
		AP.w = 1;
		U.set('ap-body', U.card({ title: '正在改回主路由器', body: U.stateBox('loading', '重新开机中，约 2 分钟') + '<p>完成后打开 <b>http://' + U.esc(NV.lan_ip) + '</b></p>' }));
	});
}
