/* padavan 互联网：连接方式对不对？（docs/HANDOFF-UI.md 5.5） */
var IN = { isp: null };
var IN_ISP = [
	{ id: 'hinet', proto: 'pppoe', title: '宽带拨号（PPPoE）', desc: '运营商提供宽带账号和密码，由这台路由器拨号' },
	{ id: 'cable', proto: 'dhcp', title: '自动获取 IP（DHCP）', desc: '光猫已开启路由拨号，或上级网络自动分配地址' },
	{ id: 'modem', proto: 'dhcp', title: '接在上级路由器后面', desc: '光猫或主路由器已经拨号，这台设备自动获取地址（双重 NAT）' },
	{ id: 'static', proto: 'static', title: '固定 IP 地址', desc: '运营商分配了固定公网或内网地址，需要填写 IP、掩码、网关和 DNS' },
	{ id: 'usb', title: '手机 USB 共享网络', desc: '手机通过 USB 线连接路由器，共享移动数据' },
	{ id: 'wifi', title: '无线中继（连接其他 Wi-Fi）', desc: '连接主路由器的 Wi-Fi、手机热点或附近可用的无线网络' }
];
var IN_WIRE = { pppoe: 'PPPoE 拨号', dhcp: '自动获取 IP', static: '固定 IP', pptp: 'PPTP', l2tp: 'L2TP' };

function page_init() {
	var U = TW;
	/* 这台没有 USB 口就不列手机 USB */
	if (typeof support_usb == 'function' && !support_usb()) IN_ISP = IN_ISP.filter(function (x) { return x.id != 'usb'; });
	WW.now = ww_cur(); UL.how = 'wan'; UL.idle = !!WW.now; if (WW.now) UL.pick = WW.now.ssid;
	var wp = in_wire(), scan = false, bk = NV.sw_mode != '3' && !WW.now;
	try { scan = sessionStorage.getItem('tw_scan') == '1'; sessionStorage.removeItem('tw_scan'); } catch (e) {}
	IN.wire = wp == 'pppoe' ? 'hinet' : (wp == 'static' ? 'static' : (wp == 'dhcp' ? 'cable' : null));
	IN.isp = in_usb() ? 'usb' : in_wisp() ? 'wifi' : IN.wire;
	var h = U.pageHead({ title: '互联网', sub: '<span id="in-sub">读取中…</span>', actions: U.button('重新连接', { icon: 'restart', onclick: 'TW.wanReconnect()' }) + U.button('原始 WAN 设置', { href: 'Advanced_WAN_Content.asp', icon: 'sliders' }) });
	if (NV.sw_mode == '3') h += '<div class="tw-note tw-s-warn"><b>这台路由器目前是 AP 模式</b>，互联网由前面的路由器负责，这页的设置不会生效。</div>';
	h += '<section class="tw-card" id="in-status">' + U.stateBox('loading') + '</section>';
	h += U.card({ id: 'cgnat', title: '外面连得进来吗？', bodyId: 'in-cgnat', body: U.stateBox('loading') });
	h += U.card({ id: 'isp', title: '连接方式', lead: '网络从哪里来？选一个，只会显示需要填的字段', body: in_isp_body() });
	if (bk) h += bk_card();
	h += U.card({ id: 'mod', title: '运营商 IPTV 接法', lead: '运营商 IPTV 机顶盒接在这台路由器后面时的接法', body: in_mod_body() });
	h += '<div class="tw-grid-2">' + U.card({ id: 'dns', title: 'DNS', bodyId: 'in-dns', body: U.stateBox('loading') }) + in_more_card() + '</div>';
	U.mount(h);
	var want = scan ? 'wifi' : location.hash.slice(1);
	want = NV.sw_mode != '3' && /^(usb|wifi)$/.test(want) && IN_ISP.some(function (x) { return x.id == want; }) ? want : '';
	in_isp_pick(want || IN.isp || 'cable', true);
	/* 卡片是刚画的，浏览器自己卷不到 */
	if (want || (bk && location.hash == '#backup')) U.$(want ? 'isp' : 'backup').scrollIntoView();
	in_chips(true);
	in_mod_pick(IN.mod, true);
	in_mod_link();
	U.api('cgnat').then(in_cgnat);
	if (bk) U.poll(bk_load, 5000);
	U.poll(function () { return Promise.all([U.api('wan').then(in_status), U.api('dns').then(in_dns)]); }, 10000);
}

/* ---------- 网络从哪里来：网线、手机 USB 线、别人的 Wi-Fi ---------- */
function in_wisp() {
	return NV.sw_mode == '3' ? '' : /^[34]$/.test(NV.rt_mode) && NV.rt_wisp == '1' && NV.rt_sta ? NV.rt_sta : /^[34]$/.test(NV.wl_mode) && NV.wl_wisp == '1' && NV.wl_sta ? NV.wl_sta : '';
}
/* 手机 USB 网络共享＝USB 光猫的 NDIS／RNDIS（modem_type=3）；modem_prio 0 是禁用 */
function in_usb() { return NV.sw_mode != '3' && NV.modem_rule == '1' && NV.modem_type == '3' && NV.modem_prio != '0'; }
/* 从手机 USB 或别人的 Wi-Fi 改到其他来源：把原本那个关掉。回程要多送的设置群组（没有就是空字符串） */
function in_leave(f, imp) {
	var sid = '';
	if (in_usb()) { f.modem_rule = '0'; sid += 'General;'; imp.push('不再使用手机 USB 线的网络'); }
	if (in_wisp()) {
		if (/^[34]$/.test(NV.rt_mode)) { f.rt_mode_x = '0'; sid += 'WLANConfig11b;'; }
		if (/^[34]$/.test(NV.wl_mode)) { f.wl_mode_x = '0'; sid += 'WLANConfig11a;'; }
		imp.push('不再使用「' + in_wisp() + '」的网络。Wi-Fi 会断线约 30 秒，手机会自动连回来');
	}
	return sid;
}
/* 固件记的「次数 开始 最后一次」（开机后秒数）：最近 10 分钟内断 4 次以上才提醒 */
function in_usb_drops(r) {
	var a = String(r.usb_drop || '').split(' ').map(Number);
	return a[0] >= 4 && r.up_s && r.up_s - a[2] < 600 ? a[0] : 0;
}
function in_usb_form() {
	var U = TW, on = in_usb(), h = '<ol class="tw-small" style="margin:0;padding-left:20px">' +
		'<li>用<b>可以传数据的线</b>，把 Android 手机接到路由器的 USB 口</li>' +
		'<li>手机打开「设置 → 个人热点与网络共享 → <b>USB 网络共享</b>」（各厂牌名称略有不同）</li>' +
		(on ? '' : '<li>按下面的「改用手机 USB 线」</li>') + '</ol>';
	h += '<div class="tw-note tw-s-info">手机插着就用手机的网络，拔掉就自动回到网线（' + U.esc(IN_WIRE[in_wire()] || in_wire()) + '）。<br>iPhone 的 USB 共享不支持，请改用「别人的 Wi-Fi」连 iPhone 的个人热点。</div>';
	if (on) return h + '<div class="tw-actions">' + U.button('禁用，只用网线', { onclick: 'in_usb_apply(0)' }) + '</div>';
	return h + '<div class="tw-actions">' + U.button('改用手机 USB 线', { primary: true, onclick: 'in_usb_apply(1)' }) + '<span class="tw-cost">互联网会中断约 15～30 秒</span></div>';
}
/* 用别人的 Wi-Fi 上网时 wan_proto 会暂时改成 dhcp，原本的记在 tw_wire_proto */
function in_wire() { return in_wisp() ? NV.wire_proto || NV.wan_proto || 'dhcp' : NV.wan_proto; }
function in_usb_apply(on) {
	var f = { modem_rule: on ? '1' : '0' }, sid = 'General;', imp = ['互联网中断约 15～30 秒，所有设备都会断一下'];
	if (on) {
		f.modem_type = '3'; f.modem_prio = '1';
		if (in_wisp()) { f.wan_proto = in_wire(); sid += in_leave(f, imp) + 'Layer3Forwarding;IPConnection;'; }
		imp.push('原本的连接方式（' + (IN_WIRE[in_wire()] || in_wire()) + '）会留着，手机拔掉就自动回到网线', '会用到手机的移动数据');
	} else imp.push('改回网线（' + (IN_WIRE[in_wire()] || in_wire()) + '），之后插手机只会充电');
	TW.apply({ sid: sid, fields: f, title: on ? '改用手机 USB 共享网络？' : '禁用手机 USB 线？', impacts: imp });
}
/* ---------- 连接状态（白话） ---------- */
function in_status(r) {
	var U = TW, g, b = bk_now();
	if (arguments.length) IN.r = r; else if (!(r = IN.r)) return;
	/* 断线处理动作中：上面直接讲现在在做什幺（tw_p_backup.js） */
	if (b) { U.set('in-status', b); U.set('in-sub', '网线断了，自动处理中'); return; }
	g = U.guard(r);
	if (g) { U.set('in-status', g); return; }
	var t, st, sub = [];
	in_chips(/USB/.test(r.proto_label || ''));
	if (r.connected) {
		st = r.internet == 'bad' ? 'warn' : 'ok';
		t = '已连接 ' + U.fmtDur(r.uptime_s) + (r.ip4 ? (U.isPrivateIp(r.ip4) || U.isCgnatIp(r.ip4) ? '，拿到的地址是 ' + r.ip4 : '，公网 IP ' + r.ip4) : '');
		if (r.internet == 'bad') t = '已连上运营商，但连不到外面';
	} else {
		st = 'bad';
		t = '互联网没有连接';
	}
	if (r.proto_label) sub.push((r.isp ? r.isp + ' ' : '') + r.proto_label);
	if (r.ether && !/USB/.test(r.proto_label || '')) sub.push('网线 ' + r.ether);
	if (r.gw4) sub.push('网关 ' + r.gw4);
	if (r.dns && r.dns.length) sub.push('运营商 DNS ' + r.dns.join('、'));
	var h = U.conclusion({ state: st, title: t, sub: U.esc(sub.join(' · ')) });
	if (!r.connected && r.last_error) h += '<div class="tw-note tw-s-bad"><b>原因：</b>' + U.esc(r.last_error) + '<br>检查下面的账号密码；如果刚改过，按「重新连接」。</div>';
	else if (!r.connected && in_usb() && !r.usb_phone && !/USB/.test(r.proto_label || '')) h += '<div class="tw-note tw-s-bad">没看到手机的网络，网线也没有连接。确认手机插在 USB 口、「USB 网络共享」有打开；刚接上要等约 10 秒。</div>';
	else if (!r.connected && in_wisp()) h += '<div class="tw-note tw-s-bad">还没接上 Wi-Fi「' + U.esc(in_wisp()) + '」。正在自动搜索所有频道；一直接不上时，在下面检查密码或换一个。</div>';
	else if (!r.connected) h += '<div class="tw-note tw-s-bad">先确认网线接在路由器的 WAN 口、光猫灯号正常；PPPoE 请检查账号密码。</div>';
	if (in_usb() && r.usb_phone == 1) h += '<div class="tw-note tw-s-warn"><b>手机有插着，但没有打开「USB 网络共享」。</b>拔线或 USB 口断电后，手机会变回「传输文件」，要到手机重新打开。' +
		'<br>想让它一插上就自动共享：手机打开「开发人员选项」，把「默认 USB 设置」改成「USB 网络共享」，插线时手机要先解锁。没人在旁边的地方，建议改用手机的 Wi-Fi 热点。</div>';
	else if (in_usb() && r.usb_phone == 2) h += '<div class="tw-note tw-s-warn">插的是 iPhone，不支持 USB 共享。</div>';
	var drop = in_usb() ? in_usb_drops(r) : 0;
	if (drop) h += '<div class="tw-note tw-s-warn"><b>手机的 USB 线不稳：</b>10 分钟内断了 ' + drop + ' 次，通常是线或接头接触不良。路由器每次都会自动接回，但还是建议换一条可以传数据的短线。</div>';
	if (r.man_conflict) h += '<div class="tw-note tw-s-warn"><b>光猫给的地址跟家里局域网同一段：</b>光猫发给这台 ' + U.esc(r.man_conflict.ip) + '，局域网也是 ' + U.esc(r.man_conflict.lan) + '，所以这个地址没有应用。' +
		'<br>拨号上网不受影响；受影响的是：从家里连不到光猫的管理页；光猫那一侧的组播（IGMP 代理）也不会启动（运营商 IPTV 不受影响，它不经过这里）。' +
		'<br><b>要解决（择一）：</b><br>1. <a href="Advanced_LAN_Content.asp">把局域网改成别的网段</a>（例如 192.168.2.1，改完设备要重新连接）<br>2. 用不到光猫时，在<a href="Advanced_WAN_Content.asp">原始 WAN 设置</a>把「PPPoE 与 MAN 访问」设为「否」</div>';
	if (r.ip6) h += '<div class="tw-small tw-muted">IPv6：' + U.esc(r.ip6) + '</div>';
	/* WAN 的 MAC：运营商设置固定 IP、绑定设备时会问（12/16 用户遇到找不到） */
	if (NV.wan_mac) h += U.copyField(NV.wan_mac.toUpperCase(), 'WAN MAC 地址') + '<div class="tw-help">运营商设置固定 IP 或绑定设备时要的就是这个' +
		(NV.wan_mac_x ? '（目前用的是自定义 MAC，在<a href="Advanced_WAN_Content.asp">原始 WAN 设置</a>改）' : '') + '。</div>';
	U.set('in-status', h);
	var s = U.$('in-sub'); if (s) s.textContent = r.connected ? (r.proto_label || '') + ' 已连接 ' + U.fmtDur(r.uptime_s) : '没有连接';
}

/* ---------- CGNAT ---------- */
function in_cgnat(r) {
	var U = TW, g = U.guard(r);
	if (g) { U.set('in-cgnat', g); return; }
	var h;
	if (r.cgnat === null) h = U.conclusion({ state: 'unknown', title: '还无法判断', sub: U.esc(r.reason || '') });
	else if (!r.cgnat) h = U.conclusion({ state: 'ok', title: '可以：你有公网 IP', sub: U.esc(r.reason) + '。连接端口转送与 WireGuard 都能用。' });
	else if (r.kind == 'double_nat') {
		h = U.conclusion({ state: 'warn', title: '可能不行：前面还有一台路由器', sub: U.esc(r.reason) });
		h += '<div class="tw-note tw-s-warn"><b>怎么办（择一）：</b><br>1. 把运营商的光猫改成「桥接模式」，由这台拨号（运营商可打 0800-080-123 请客服改）<br>' +
			'2. 在前面那台路由器设置 DMZ 指到这台（' + U.esc(r.wan_ip) + '）<br>3. 如果是运营商共用 IP（CGNAT），要向运营商申请公网 IP</div>';
	} else {
		h = U.conclusion({ state: 'bad', title: '不行：运营商没有给你公网 IP（CGNAT）', sub: U.esc(r.reason) });
		h += '<div class="tw-note tw-s-bad">外面的人连不到你家：<b>连接端口转送、WireGuard 从外面连回家都不会通</b>。要向运营商申请「公网 IP」（运营商动态 IP 本来就是公网；有线电视运营商常需要另外申请）。</div>';
	}
	if (r.public_ip && r.public_ip != r.wan_ip) h += '<div class="tw-small tw-muted">对外看到的地址：' + U.esc(r.public_ip) + '</div>';
	if (r.method == 'wan_ip') h += '<div class="tw-partial">' + U.icon('info', 14) + '<span>依路由器拿到的地址判断（路由器不另外连到外面查找对外地址）。</span></div>';
	U.set('in-cgnat', h);
}

/* ---------- 运营商精灵 ---------- */
function in_isp_body() {
	var U = TW;
	return '<div class="tw-options" role="group" aria-label="连接方式">' + IN_ISP.map(function (o) {
		return '<button type="button" class="tw-option" id="in-isp-' + o.id + '" aria-pressed="false" onclick="in_isp_pick(\'' + o.id + '\');in_isp_show()">' +
			'<span class="tw-option-title">' + U.esc(o.title) + '<span id="in-chip-' + o.id + '"></span></span><span class="tw-option-desc">' + U.esc(o.desc) + '</span></button>';
	}).join('') + '<a class="tw-option" href="tw_ap.asp"><span class="tw-option-title">AP 模式' + (NV.sw_mode == '3' ? ' ' + U.chip('info', '目前') : '') + '</span><span class="tw-option-desc">这台接在主路由器下面，只负责 Wi-Fi 和网口</span></a>' +
		'</div><div id="in-isp-form" style="display:grid;gap:12px;margin-top:12px"></div>';
}
/* 目前是哪一个：手机 USB 打开但没插手机时，实际上是网线在用 */
function in_chips(phone) {
	var U = TW, wire = IN.isp == 'usb' && !phone ? IN.wire : '';
	if (NV.sw_mode == '3') return;	/* AP 模式的「目前」标在 AP 那一格 */
	IN_ISP.forEach(function (o) {
		U.set('in-chip-' + o.id, o.id == IN.isp ? ' ' + U.chip(wire ? 'off' : 'info', wire ? '等手机插上' : '目前') : o.id == wire ? ' ' + U.chip('info', '目前') : '');
	});
}
/* 手机版选项排成一直排，选了以后把要填的字段卷进画面 */
function in_isp_show() { var e = TW.$('in-isp-form'); if (e && e.scrollIntoView && e.getBoundingClientRect().bottom > window.innerHeight - 70) e.scrollIntoView({ block: 'center', behavior: 'smooth' }); }
function in_isp_pick(id, init) {
	var U = TW, o = IN_ISP.filter(function (x) { return x.id == id; })[0];
	if (IN.pick && IN.pick.id == 'wifi') ul_keep();
	IN.pick = o;
	IN_ISP.forEach(function (x) { var b = U.$('in-isp-' + x.id); if (b) b.setAttribute('aria-pressed', x.id == id ? 'true' : 'false'); });
	if (id == 'usb') { U.set('in-isp-form', in_usb_form()); return; }
	if (id == 'wifi') { U.set('in-isp-form', NV.sw_mode == '3' ? '<div class="tw-small">这台目前是 AP，网络由主路由器负责。</div>' : ww_form()); if (NV.sw_mode != '3') ww_show(); return; }
	var away = in_usb() || !!in_wisp(), same = in_wire() == o.proto, h = '';
	if (o.proto == 'pppoe') {
		h += '<div class="tw-fields"><div class="tw-field"><label for="in-user">宽带账号</label><input type="text" id="in-user" maxlength="64" autocomplete="off" value="' + U.esc(same ? NV.pppoe_user : '') + '" placeholder="请输入运营商提供的宽带账号">' +
			'<div class="tw-help">请填写运营商开通宽带时提供的账号和密码。账号是否带 @ 后缀取决于当地运营商，以开通信息为准。</div></div>' +
			'<div class="tw-field"><label for="in-pass">PPPoE 密码</label><div class="tw-pwd"><input type="password" id="in-pass" maxlength="64" autocomplete="new-password" placeholder="' + (same ? '（不变）' : '') + '">' +
			'<button type="button" class="tw-btn tw-btn-sm" onclick="wf_peek_in(\'in-pass\', this)">显示</button></div>' + (same ? '<div class="tw-help">留空就是沿用目前的密码。</div>' : '') + '</div></div>';
		h += '<div class="tw-field"><label for="in-mtu">MTU（每个数据包的最大大小）</label><div class="tw-inline"><input type="number" id="in-mtu" min="1280" max="1492" style="width:120px" value="' + U.esc(NV.pppoe_mtu || '1480') + '">' +
			'<button type="button" class="tw-btn tw-btn-sm" id="in-mtu-btn" onclick="in_mtu_detect()">自动检测</button></div>' +
			'<div class="tw-help" id="in-mtu-res">运营商光纤宽带建议 1480（PPPoE 理论上限 1492）；部分网站打不开、IPv6 时好时坏时，按「自动检测」找出最适合的值（约 20 秒，要已经连接）。</div></div>';
		/* J5：运营商光纤宽带的 IPv6 是 PPPoE＋DHCPv6 获取前缀（ip6_service=dhcp6，padavan 出厂默认就是这样） */
		h += '<div class="tw-field"><label class="tw-switch"><input type="checkbox" id="in-ip6"' + (NV.ipv6 ? ' checked' : '') + '><span class="tw-track"></span>IPv6</label>' +
			'<div class="tw-help">' + (/hinet/.test(id) ? '运营商光纤宽带有提供 IPv6（拨号后自动获取前缀），建议开着。' : '运营商有提供 IPv6 才有作用。') +
			'运营商没有给可分配的前缀时，局域网自动改用 NAT66。细项在 <a href="Advanced_IPv6_Content.asp">原始 IPv6 设置</a>。</div></div>';
	} else if (o.proto == 'static') {
		h += '<div class="tw-fields">' + [['in-ip', 'IP 地址', 'wan_ip'], ['in-mask', '子网络掩码', 'wan_mask'], ['in-gw', '默认网关', 'wan_gw'], ['in-dns1', 'DNS 服务器 1', 'dns1'], ['in-dns2', 'DNS 服务器 2（选填）', 'dns2']].map(function (f) {
			return '<div class="tw-field"><label for="' + f[0] + '">' + f[1] + '</label><input type="text" id="' + f[0] + '" maxlength="15" value="' + U.esc(same ? NV[f[2]] : '') + '"></div>';
		}).join('') + '</div><div class="tw-help">照运营商给的数据填写。</div>';
	} else {
		h += '<div class="tw-small">不用填任何东西：路由器会自动向' + (id == 'modem' ? '前面的路由器' : '运营商') + '获取地址。</div>';
		if (id == 'modem') h += '<div class="tw-note tw-s-warn">接在别人的路由器后面是「双层 NAT」：上网没问题，但从外面连回家（WireGuard、连接端口转送）要另外在前面那台设置。可以的话，请把前面的光猫改成桥接模式。</div>';
	}
	var cur = !away && same;
	h += '<div id="in-isp-err" class="tw-small" style="color:var(--bad)"></div><div class="tw-actions">' + U.button(cur ? '应用变更' : '改用这个连接方式', { primary: true, onclick: 'in_isp_apply()' }) +
		'<span class="tw-cost">互联网会中断约 15～30 秒</span></div>';
	U.set('in-isp-form', h);
}
function wf_peek_in(id, btn) { var i = TW.$(id); i.type = i.type == 'password' ? 'text' : 'password'; btn.textContent = i.type == 'password' ? '显示' : '隐藏'; }
function in_ipok(s) { return /^(25[0-5]|2[0-4]\d|1?\d?\d)(\.(25[0-5]|2[0-4]\d|1?\d?\d)){3}$/.test(s); }
function in_isp_apply() {
	var U = TW, o = IN.pick, err = U.$('in-isp-err'), f = { wan_proto: o.proto }, imp = ['互联网中断约 15～30 秒，所有设备都会断一下'];
	err.textContent = '';
	if (o.proto == 'pppoe') {
		var user = U.$('in-user').value.trim(), pass = U.$('in-pass').value, mtu = parseInt(U.$('in-mtu').value, 10);
		if (!user) { err.textContent = '请输入 PPPoE 账号'; return; }
		/* 不同运营商账号格式不同，不强制要求 @ 后缀。 */
		if (!pass && in_wire() != 'pppoe') { err.textContent = '请输入 PPPoE 密码'; return; }
		if (!(mtu >= 1280 && mtu <= 1492)) { err.textContent = 'MTU 要在 1280～1492 之间'; return; }
		f.wan_pppoe_username = user;
		if (pass) f.wan_pppoe_passwd = pass;
		f.wan_pppoe_mtu = mtu; f.wan_pppoe_mru = mtu;
		f.wan_dnsenable_x = '1';
		if (U.$('in-ip6')) {
			var ip6 = U.$('in-ip6').checked;
			/* 开：没有设置过就用 dhcp6（光纤宽带）；原本有别的设置（例如 6rd）就保留；关：空字符串 */
			f.ip6_service = ip6 ? (NV.ipv6 || 'dhcp6') : '';
		}
	} else if (o.proto == 'static') {
		var v = {}, bad = null;
		[['in-ip', 'wan_ipaddr', 1], ['in-mask', 'wan_netmask', 1], ['in-gw', 'wan_gateway', 1], ['in-dns1', 'wan_dns1_x', 1], ['in-dns2', 'wan_dns2_x', 0]].forEach(function (x) {
			var s = U.$(x[0]).value.trim();
			if ((x[2] || s) && !in_ipok(s)) bad = bad || x[0];
			v[x[1]] = s;
		});
		if (bad) { err.textContent = '请检查地址格式（例如 1.2.3.4）'; U.$(bad).focus(); return; }
		Object.keys(v).forEach(function (k) { f[k] = v[k]; });
		f.wan_dnsenable_x = '0';
	} else {
		f.wan_dnsenable_x = '1';
	}
	/* 没有任何变更就不要吓人说「会中断」（httpd 也不会重启 WAN） */
	var nvOf = { wan_proto: NV.wan_proto, wan_pppoe_username: NV.pppoe_user, wan_pppoe_mtu: NV.pppoe_mtu, wan_pppoe_mru: NV.pppoe_mru, wan_dnsenable_x: NV.dns_auto,
		wan_ipaddr: NV.wan_ip, wan_netmask: NV.wan_mask, wan_gateway: NV.wan_gw, wan_dns1_x: NV.dns1, wan_dns2_x: NV.dns2, ip6_service: NV.ipv6 };
	var away = in_leave(f, imp);
	if (!away && Object.keys(f).every(function (k) { return k != 'wan_pppoe_passwd' && String(f[k]) == String(nvOf[k] == null ? '' : nvOf[k]); })) { U.toast('没有变更'); return; }
	if (!in_wisp() && NV.wan_proto != o.proto) imp.push('连接方式从 ' + ({ pppoe: 'PPPoE', dhcp: '自动获取 IP', static: '固定 IP' }[NV.wan_proto] || NV.wan_proto) + ' 改成 ' + ({ pppoe: 'PPPoE', dhcp: '自动获取 IP', static: '固定 IP' }[o.proto]));
	imp.push('设置错了不会影响登录后台（局域网络不变），可以再改回来');
	if (f.ip6_service != null && f.ip6_service != NV.ipv6) imp.push(f.ip6_service ? '打开 IPv6（拨号后自动获取前缀）' : '关闭 IPv6');
	U.apply({ sid: away + 'Layer3Forwarding;IPConnection;PPPConnection;' + (f.ip6_service != null ? 'IP6Connection;' : ''), fields: f, title: '应用连接方式？', impacts: imp });
}
function in_mtu_detect() {
	var U = TW, b = U.$('in-mtu-btn'), r = U.$('in-mtu-res');
	if (typeof login_safe == 'function' && !login_safe()) { U.toast('只能在局域网络登录时使用', 'bad'); return; }
	U.dialog({ title: '自动检测 MTU？', ok: '开始检测', impacts: ['约 10～20 秒，期间网络可能短暂不稳', 'PPPoE 要已经连接'] }).then(function (yes) {
		if (!yes) return;
		b.disabled = true; r.textContent = '检测中，请稍候…';
		var body = 'action_mode=+SystemCmd+&current_page=console_response.asp&next_page=console_response.asp&SystemCmd=tw-mtu-probe';
		fetch('/apply.cgi', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body })
			.then(function () { return fetch('/console_response.asp', { cache: 'no-store', credentials: 'same-origin' }); })
			.then(function (x) { return x.text(); })
			.then(function (t) {
				var m = /MTU=(\d+)/.exec(t), v = m ? parseInt(m[1], 10) : 0;
				b.disabled = false;
				if (v >= 1280 && v <= 1492) { U.$('in-mtu').value = v; r.innerHTML = '<b>测得 ' + v + '</b>，已填入，按「应用」才会生效。'; }
				else r.textContent = '测不出结果，维持原本的设置。';
			}, function () { b.disabled = false; r.textContent = '检测失败（登录逾时？），请刷新再试。'; });
	});
}

/* ---------- DNS（智能 DNS 的白话设置） ---------- */
function in_dns(r) {
	var U = TW;
	if (r && r.available === false) { U.set('in-dns', U.stateBox('unavailable', '这个固件没有智能 DNS，使用运营商的 DNS')); return; }
	var g = U.guard(r);
	if (g) { U.set('in-dns', g); return; }
	var on = NV.kuro_on == '1';
	var st = !on ? 'off' : (r.healthy ? 'ok' : (r.running ? 'warn' : 'bad'));
	var h = '<div class="tw-inline">' + U.dot(st) + '<b>' + (!on ? '使用运营商的 DNS' : r.healthy ? '智能 DNS 运行中' : r.running ? '智能 DNS 暂时改用运营商 DNS' : '智能 DNS 没有运行') + '</b></div>';
	h += '<label class="tw-switch"><input type="checkbox" id="in-kuro"' + (on ? ' checked' : '') + '><span class="tw-track"></span>使用智能 DNS</label>';
	h += '<ul class="tw-small" style="margin:-6px 0 0;padding-left:18px">' +
		'<li>挡广告与追踪：' + (r.filter_ads == null ? (on ? '内置' : '--') : r.filter_ads ? '打开' : '关闭') + '</li>' +
		'<li>音视频、更新换到中国内地 CDN 节点：' + (r.cdn_tw == null ? (on ? '内置' : '--') : r.cdn_tw ? '打开' : '关闭') + '</li>' +
		'<li>加密 DNS（DoT／DoH）给手机用：' + (NV.kuro_dot == '1' || NV.kuro_doh == '1' ? '打开' + (NV.kuro_domain ? '（' + U.esc(NV.kuro_domain) + '）' : '') : '关闭（要先设置域名）') + '</li></ul>';
	if (r.upstreams) {
		h += U.table({ cols: [{ key: 'n', label: '上游', cls: 'tw-cell-main' }, { key: 's', label: '状态' }, { key: 'ms', label: '响应' }],
			rows: r.upstreams.map(function (u) { return { n: U.esc(u.name) + '<span class="tw-dev-sub">' + U.esc(u.addr) + '</span>', s: u.paused ? U.chip('warn', '暂停中') : u.ok ? U.chip('ok', '正常') : U.chip('bad', '失败'), ms: u.ms == null ? '--' : u.ms + ' ms' }; }) });
	}
	if (r.cert_expiry_ts) {
		var days = Math.round((r.cert_expiry_ts - Date.now() / 1000) / 86400);
		h += '<div class="tw-small ' + (days < 14 ? '' : 'tw-muted') + '"' + (days < 14 ? ' style="color:var(--warn)"' : '') + '>凭据 ' + days + ' 天后到期' + (days < 14 ? '（会自动更新；如果一直没更新，检查智能 DNS 设置里 DNS 运营商的 token）' : '') + '</div>';
	}
	if (r.partial && on) h += '<div class="tw-partial">' + U.icon('info', 14) + '<span>' + (r.running ? '智能 DNS 的统计暂时读不到（可能正在重新启动），稍后刷新。' : '智能 DNS 没有运行，没有上游状态。') + '</span></div>';
	if (r.queries != null) h += '<div class="tw-small tw-muted">今天 ' + U.num(r.queries) + ' 次查询、拦截 ' + U.num(r.blocked) + ' 次、切换 CDN ' + U.num(r.cdn_rewrites) + ' 次' + (r.chained ? '；跟主路由器的智能 DNS 级联中' : '') + '</div>';
	h += '<div class="tw-actions">' + U.button('应用', { primary: true, onclick: 'in_dns_apply()' }) + U.button('智能 DNS 完整设置', { small: true, ghost: true, href: 'tw_kuroshio.asp' }) + '</div>';
	U.set('in-dns', h);
}
function in_dns_apply() {
	var U = TW, on = U.$('in-kuro').checked ? '1' : '0';
	if (on == NV.kuro_on) { U.toast('没有变更'); return; }
	U.apply({ sid: 'KuroshioConf;', fields: { kuroshio_enable: on }, title: on == '1' ? '改用智能 DNS？' : '改回运营商的 DNS？',
		impacts: ['DNS 服务重新启动约 3 秒，期间网页可能打不开', '设备会在下次查找时自动改用'] });
}

/* ---------- IPv6、运营商 IPTV ---------- */
function in_more_card() {
	var U = TW;
	var V6 = { dhcp6: '原生（自动获取）', static: '原生（固定地址）', '6in4': '6in4 信道', '6to4': '6to4 信道', '6rd': '6rd 信道' };
	var nat66 = NV.nat66_auto != '0', auto = NV.ipv6 == 'dhcp6' && NV.ip6_lan_auto == '1';
	var b = '<dl class="tw-kv"><dt>IPv6</dt><dd>' + (NV.ipv6 ? '打开（' + U.esc(V6[NV.ipv6] || NV.ipv6) + '）' : '关闭') + ' · <a href="Advanced_IPv6_Content.asp">设置</a></dd>';
	if (auto) {
		b += '<dt>局域网 IPv6</dt><dd>' + (NV.nat66_state ? '上一层没有给可分配的前缀，目前用 NAT66（' + U.esc(NV.nat66_state) + '）' : '使用上一层分配的前缀（或还在等待）') + '</dd></dl>' +
			'<label class="tw-switch"><input type="checkbox" id="in-nat66"' + (nat66 ? ' checked' : '') + '><span class="tw-track"></span>拿不到前缀时自动改用 NAT66</label>' +
			'<div class="tw-help">这台接在另一台路由器后面、上一层只有一段 /64 时，局域网设备拿不到 IPv6；打开后约 1 分钟内自动改用 NAT66（局域网用 fd 开头的地址）。' +
			'手机、电脑这时通常仍优先走 IPv4，NAT66 主要让只有 IPv6 的服务也连得到。拿到真正的前缀后会自动禁用。</div>' +
			'<div class="tw-actions">' + U.button('应用', { small: true, onclick: 'in_nat66_apply()' }) + '</div><dl class="tw-kv">';
	}
	b += '<dt>数据包排序</dt><dd>游戏、通话、网页点击这类小数据包先走，大量下载照跑 · <a href="tw_sqm.asp">设置</a></dd>';
	b +=
		'<dt>MAC 地址</dt><dd>运营商绑定网卡地址时，可以在 <a href="Advanced_WAN_Content.asp">原始 WAN 设置</a> 拷贝电脑的 MAC</dd></dl>';
	return U.card({ id: 'ipv6', title: 'IPv6 与其他', body: b });
}

/* ----------运营商 IPTV 接法 ----------
 * 运营商光纤宽带：上网（PPPoE）和运营商 IPTV 走同一条线、不加 VLAN；运营商 IPTV 机顶盒要直接向运营商获取地址，
 * 所以把一个 LAN 口在交换机上直接桥接到 WAN（wan_stb_x），并跟局域网隔离（wan_stb_iso=1）。华硕的「HiNet运营商 IPTV」设置档也是这样做。
 * 线路要求 VLAN 时（少数 ONU 设置），上网用 vlan_vid_cpu、运营商 IPTV 口用 vlan_vid_lanN（送到机顶盒不加标签）。
 * IGMP 代理（mr_enable_x）与 udpxy 是给「组播经过路由器」的其他运营商 IPTV；运营商 IPTV 桥接时用不到，但照默认不动。 */
var IN_MOD = [
	{ id: 'none', title: '没有接运营商 IPTV', desc: '机顶盒直接接光猫／ONU，或没有运营商 IPTV' },
	{ id: 'hinet', title: '运营商 IPTV（建议）', desc: '机顶盒接这台的 LAN 口，直接向运营商获取地址' },
	{ id: 'hinet_vlan', title: '运营商 IPTV＋VLAN', desc: '只有客服或 ONU 设置要求 VLAN 时才用' }
];
/* tw_mod_soft（rc 的 tw_mod.c 写）：1 支持「只转送机顶盒」、2 转送中；空的或 0 ＝这台只能用专用网口 */
function in_mod_soft() { return NV.mod_soft == '1' || NV.mod_soft == '2'; }
if (in_mod_soft()) {
	IN_MOD[0].desc = '不用运营商 IPTV，关掉自动认机顶盒';
	IN_MOD[1] = { id: 'hinet', title: '固定一个运营商 IPTV 专用网口', desc: '指定的 LAN 口整个接到运营商，只能插机顶盒' };
	IN_MOD.unshift({ id: 'soft', title: '自动（建议）', desc: '机顶盒插哪个 LAN 口都可以，也可以接在交换机后面' });
}
function in_mod_ports() {
	var n = typeof support_num_ephy == 'function' ? support_num_ephy() - 1 : 4;
	n = Math.max(1, Math.min(4, n || 4));
	var a = []; for (var i = 1; i <= n; i++) a.push(i);
	return a;
}
function in_mod_cur() {
	var stb = parseInt(NV.stb, 10) || 0;
	if (stb >= 5) return 'custom';		/* 原始页面设了两个以上的口 */
	if (!stb) return NV.vlan_on == '1' ? 'vlan_only' : (in_mod_soft() && NV.mod_auto != '0' ? 'soft' : 'none');
	return NV.vlan_on == '1' ? 'hinet_vlan' : 'hinet';
}
function in_mod_body() {
	var U = TW, cur = in_mod_cur();
	IN.mod = cur == 'hinet_vlan' || cur == 'hinet' || cur == 'soft' ? cur : 'none';
	IN.modPort = (parseInt(NV.stb, 10) >= 1 && parseInt(NV.stb, 10) <= 4) ? parseInt(NV.stb, 10) : in_mod_ports().slice(-1)[0];
	var h = '<div id="in-mod-state"></div>';
	if (cur == 'custom') h += '<div class="tw-note tw-s-warn">目前在原始 WAN 设置里把两个以上的 LAN 口桥接给机顶盒，这里无法完整显示；在这里应用会改成只用一个口。</div>';
	if (cur == 'vlan_only') h += '<div class="tw-note tw-s-info">上网目前有设置 VLAN（原始 WAN 设置的「VLAN 过滤」）。选「没有接运营商 IPTV」不会动到它。</div>';
	if (!in_mod_soft()) h += '<label class="tw-switch"><input type="checkbox" id="in-mod-auto"' + (NV.mod_auto != '0' ? ' checked' : '') + ' onchange="in_mod_auto_apply()"><span class="tw-track"></span>自动检测运营商 IPTV 机顶盒（建议）</label>' +
		'<div class="tw-help">机顶盒插在任何一个 LAN 口、开机要地址时，路由器会认出它（运营商机顶盒的识别码）并记住，自动把那个网口设成运营商 IPTV 专用，约 1 分钟内完成，不用知道网口编号。之后路由器重启、机顶盒更换网口都会自动跟着；运营商 IPTV 网口改接其他设备、机顶盒 10 分钟没出现在那个网口，会自动取消。</div>';
	h += (NV.mod_mac ? '<div class="tw-small tw-muted">记得的机顶盒：' + U.esc(NV.mod_mac.split(' ').map(function (m) { return m.replace(/(..)(?!$)/g, '$1:').toUpperCase(); }).join('、')) + '</div>' : '') +
		(NV.mod_auto_last ? '<div class="tw-small tw-muted">上次自动设置：' + U.esc(NV.mod_auto_last) + '</div>' : '');
	h += '<div class="tw-options" role="group" aria-label="运营商 IPTV 接法">' + IN_MOD.map(function (o) {
		return '<button type="button" class="tw-option" id="in-mod-' + o.id + '" aria-pressed="false" onclick="in_mod_pick(\'' + o.id + '\')">' +
			'<span class="tw-option-title">' + U.esc(o.title) + (o.id == IN.mod && cur != 'custom' ? ' ' + U.chip('info', '目前') : '') + '</span><span class="tw-option-desc">' + U.esc(o.desc) + '</span></button>';
	}).join('') + '</div><div id="in-mod-form"></div>';
	/* 组播：其他运营商的 IPTV（运营商 IPTV 用不到） */
	h += '<details style="margin-top:12px"><summary class="tw-small">组播设置（其他运营商的 IPTV、在电脑或手机上看组播频道）</summary>' +
		'<label class="tw-switch" style="margin-top:8px"><input type="checkbox" id="in-mr"' + (NV.mr_on == '1' ? ' checked' : '') + '><span class="tw-track"></span>IGMP 代理（把运营商的组播送到局域网）</label>' +
		'<div class="tw-field"><label for="in-udpxy">udpxy 连接端口（组播转成 HTTP，给手机或电脑播放器用；0 = 关闭）</label><input type="number" id="in-udpxy" min="0" max="65535" style="width:120px" value="' + U.esc(NV.udpxy || '0') + '"></div>' +
		'<div class="tw-help">运营商 IPTV 用上面的「接 LAN 口」就好，不需要这两项。</div>' +
		'<div class="tw-actions">' + U.button('应用组播设置', { small: true, onclick: 'in_mr_apply()' }) + U.button('原始 IPTV 设置', { small: true, ghost: true, href: 'Advanced_IPTV_Content.asp' }) + '</div></details>';
	return h;
}
function in_mod_pick(id, init) {
	var U = TW;
	IN.modPick = id;
	IN_MOD.forEach(function (x) { var b = U.$('in-mod-' + x.id); if (b) b.setAttribute('aria-pressed', x.id == id ? 'true' : 'false'); });
	var h = '';
	if (id == 'soft') h += '<div class="tw-help" style="margin:4px 0 12px">机顶盒接上电、开机要地址时，路由器会认出它并记住，之后只把<b>这一台</b>接到运营商，同一个口、同一台交换机上的电脑照常上网。更换网口、路由器重启都不用再设置。机顶盒要用网线一路接回这台路由器，中间可以经过交换机或用网线接的 AP。</div>';
	if (id == 'hinet' || id == 'hinet_vlan') {
		h += '<div class="tw-field"><label>机顶盒接哪个 LAN 口</label><div class="tw-seg" role="group" aria-label="LAN 口">' + in_mod_ports().map(function (p) {
			return '<button type="button" id="in-mod-p' + p + '" aria-pressed="' + (p == IN.modPort) + '" onclick="in_mod_port(' + p + ')">LAN' + p + '</button>';
		}).join('') + '</div><div class="tw-help">这个网口会变成运营商 IPTV 专用：插在这里的设备直接向运营商要地址，<b>不能再接电脑或交换机</b>（拿不到这台路由器的网络）。其他 LAN 口与 Wi-Fi 照常。</div></div>';
	}
	if (id == 'hinet_vlan') {
		var vp = NV['vlan_lan' + IN.modPort] || '';
		h += '<div class="tw-fields"><div class="tw-field"><label for="in-vmod">运营商 IPTV 的 VLAN ID</label><input type="number" id="in-vmod" min="2" max="4094" style="width:120px" value="' + U.esc(vp) + '"><div class="tw-help">送到机顶盒时会拿掉标签。</div></div>' +
			'<div class="tw-field"><label for="in-vnet">上网的 VLAN ID（选填）</label><input type="number" id="in-vnet" min="2" max="4094" style="width:120px" value="' + U.esc(NV.vlan_on == '1' ? NV.vlan_cpu : '') + '"><div class="tw-help">空白 = 上网不加 VLAN 标签。</div></div></div>' +
			'<div class="tw-note tw-s-warn">一般光纤宽带<b>不需要</b> VLAN。数值要向运营商客服确认，填错运营商 IPTV 和上网都可能不通（可以再改回「运营商 IPTV（建议）」）。</div>';
	}
	h += '<div id="in-mod-err" class="tw-small" style="color:var(--bad)"></div><div class="tw-actions">' + U.button('应用', { primary: true, onclick: 'in_mod_apply()' }) +
		'<span class="tw-cost">' + (id == 'hinet_vlan' || in_mod_cur() == 'hinet_vlan' ? '有线网络中断约 5～10 秒，互联网重新连接约 15～30 秒' : in_mod_soft() && !parseInt(NV.stb, 10) && id != 'hinet' ? '网络不会中断' : '有线网络中断约 5～10 秒') + '</span></div>';
	U.set('in-mod-form', h);
}
function in_mod_port(p) {
	var U = TW;
	IN.modPort = p;
	in_mod_ports().forEach(function (x) { var b = U.$('in-mod-p' + x); if (b) b.setAttribute('aria-pressed', x == p ? 'true' : 'false'); });
	var v = U.$('in-vmod'); if (v && !v.value) v.value = NV['vlan_lan' + p] || '';
}
/*运营商 IPTV 口的连接状态：用现有的 status_lanlink.asp（ether_link_status(idx)，idx 0 = WAN、1～ = LAN） */
function in_mod_link() {
	var U = TW, stb = parseInt(NV.stb, 10) || 0, el = U.$('in-mod-state');
	if (!el) return;
	var cur = in_mod_cur();
	if (cur == 'soft') {
		el.innerHTML = NV.mod_soft == '2' && NV.mod_mac ? U.conclusion({ state: 'ok', title: '自动：已认得运营商 IPTV 机顶盒', sub: '插哪个 LAN 口、接在交换机后面都可以' }) :
			U.conclusion({ state: 'off', title: '自动：还没看到运营商 IPTV 机顶盒', sub: '没有接运营商 IPTV 就不用理会；接上并开机后会自动认出' });
		return;
	}
	if (cur == 'none' || cur == 'vlan_only') { el.innerHTML = U.conclusion({ state: 'off', title: '没有指定运营商 IPTV 口', sub: '所有 LAN 口都是一般的局域网' }); return; }
	if (stb >= 5) { el.innerHTML = U.conclusion({ state: 'info', title: '原始设置：多个 LAN 口桥接给机顶盒', sub: '' }); return; }
	fetch('/status_lanlink.asp', { cache: 'no-store', credentials: 'same-origin' }).then(function (x) { return x.text(); }).then(function (t) {
		var m = new RegExp('if\\(idx==' + stb + '\\) return \'([^\']*)\'').exec(t), s = m ? m[1] : '';
		var up = s && !/no link/i.test(s);
		el.innerHTML = U.conclusion({ state: up ? 'ok' : 'warn', title: 'LAN' + stb + ' 是运营商 IPTV 专用网口' + (cur == 'hinet_vlan' ? '（VLAN ' + U.esc(NV['vlan_lan' + stb] || '-') + '）' : ''),
			sub: up ? '机顶盒有接上（' + U.esc(s) + '）' : '这个网口现在没有接东西：机顶盒的网线要插在 LAN' + stb });
	}, function () { el.innerHTML = U.conclusion({ state: 'info', title: 'LAN' + stb + ' 是运营商 IPTV 专用网口', sub: '读不到连接端口状态' }); });
}
function in_mod_apply() {
	var U = TW, id = IN.modPick, p = IN.modPort, err = U.$('in-mod-err'), f = {}, imp = [];
	err.textContent = '';
	if (id == 'soft') {
		f.wan_stb_x = '0'; f.tw_mod_auto = '1';
		if (in_mod_cur() == 'hinet_vlan') f.vlan_filter = '0';
		if (parseInt(NV.stb, 10)) imp.push('原本的运营商 IPTV 专用网口恢复成一般局域网，有线网络中断约 5～10 秒');
		imp.push('运营商 IPTV 的画面会停约 10～30 秒，之后自己恢复');
	} else if (id == 'none') {
		f.wan_stb_x = '0';
		if (in_mod_soft()) f.tw_mod_auto = '0';
		if (in_mod_cur() == 'hinet_vlan') f.vlan_filter = '0';	/* 只关掉这里设的；上网自己的 VLAN（vlan_only）不动 */
		f.tw_mod_mac = '';	/* 忘记记得的机顶盒：不然自动检测看到它又会把网口设置回来 */
		imp.push('所有 LAN 口恢复成一般局域网，有线网络中断约 5～10 秒');
		if (NV.mod_mac) imp.push(in_mod_soft() ? '路由器会忘记记得的机顶盒，机顶盒会连不到运营商，直到改回「自动」' : '路由器会忘记记得的机顶盒，不会再自动设回运营商 IPTV 口（机顶盒重启要地址时才会再认出它）');
	} else {
		f.wan_stb_x = String(p); f.wan_stb_iso = '1';
		f['vlan_tag_lan' + p] = '0'; f['vlan_pri_lan' + p] = '0';
		if (id == 'hinet_vlan') {
			var vm = parseInt(U.$('in-vmod').value, 10), vnRaw = U.$('in-vnet').value.trim(), vn = parseInt(vnRaw, 10);
			if (!(vm >= 2 && vm <= 4094)) { err.textContent = '运营商 IPTV 的 VLAN ID 要在 2～4094 之间'; U.$('in-vmod').focus(); return; }
			if (vnRaw && !(vn >= 2 && vn <= 4094)) { err.textContent = '上网的 VLAN ID 要在 2～4094 之间，或留空'; U.$('in-vnet').focus(); return; }
			if (vnRaw && vn == vm) { err.textContent = '上网和运营商 IPTV 的 VLAN ID 不能一样'; return; }
			f.vlan_filter = '1'; f.vlan_vid_cpu = vnRaw ? String(vn) : ''; f.vlan_pri_cpu = '0'; f['vlan_vid_lan' + p] = String(vm);
			imp.push('上网' + (vnRaw ? '改用 VLAN ' + vn : '不加 VLAN') + '、LAN' + p + ' 的运营商 IPTV 走 VLAN ' + vm + '，互联网重新连接约 15～30 秒');
		} else {
			if (in_mod_cur() == 'hinet_vlan') f.vlan_filter = '0';
			f['vlan_vid_lan' + p] = '';
		}
		imp.push('LAN' + p + ' 变成运营商 IPTV 专用，接在那里的电脑会断线（改插其他口或用 Wi-Fi）');
		imp.push('有线网络中断约 5～10 秒，Wi-Fi 不受影响');
	}
	var same = Object.keys(f).every(function (k) {
		var nv = { wan_stb_x: NV.stb, wan_stb_iso: NV.stb_iso, vlan_filter: NV.vlan_on, vlan_vid_cpu: NV.vlan_cpu, tw_mod_auto: NV.mod_auto, tw_mod_mac: NV.mod_mac }[k];
		if (/^vlan_vid_lan/.test(k)) nv = NV[k.replace('vlan_vid_', 'vlan_')];
		if (/^vlan_(tag|pri)_lan/.test(k)) return true;
		return String(nv == null ? '' : nv) == String(f[k]);
	});
	if (same) { U.toast('没有变更'); return; }
	U.apply({ sid: 'Layer3Forwarding;', fields: f, title: id == 'soft' ? '运营商 IPTV 改用自动？' : id == 'none' ? '改成没有接运营商 IPTV？' : '把 LAN' + p + ' 设成运营商 IPTV 专用？', impacts: imp });
}
function in_mod_auto_apply() {
	var U = TW, on = U.$('in-mod-auto').checked ? '1' : '0';
	U.apply({ sid: 'Layer3Forwarding;', fields: { tw_mod_auto: on }, title: on == '1' ? '打开运营商 IPTV 自动检测？' : '关闭运营商 IPTV 自动检测？',
		impacts: on == '1' ? ['不会中断网络；之后检测到运营商机顶盒时，它接的口会自动变成运营商 IPTV 专用（有线网络中断约 5～10 秒）'] : ['不会中断网络；已经设好的运营商 IPTV 专用网口不变'] })
		.then(function (ok) { if (!ok) U.$('in-mod-auto').checked = !U.$('in-mod-auto').checked; });
}
function in_mr_apply() {
	var U = TW, mr = U.$('in-mr').checked ? '1' : '0', ux = parseInt(U.$('in-udpxy').value, 10) || 0;
	if (ux && (ux < 1024 || ux > 65535)) { TW.toast('udpxy 连接端口要在 1024～65535 之间，或填 0 关闭', 'bad'); return; }
	if (mr == NV.mr_on && String(ux) == String(parseInt(NV.udpxy, 10) || 0)) { U.toast('没有变更'); return; }
	U.apply({ sid: 'RouterConfig;LANHostConfig;', fields: { mr_enable_x: mr, udpxy_enable_x: String(ux) }, title: '应用组播设置？',
		impacts: ['组播服务重新启动约 3 秒，正在看的组播频道会停顿一下', mr == '1' ? 'IGMP 代理把运营商的组播转到局域网' : 'IGMP 代理关闭：局域网的设备收不到运营商的组播（运营商 IPTV 用专用网口，不受影响）'] });
}
function in_nat66_apply() {
	var U = TW, v = U.$('in-nat66').checked ? '1' : '0';
	if (v == (NV.nat66_auto == '0' ? '0' : '1')) { U.toast('没有变更'); return; }
	U.apply({ sid: 'IP6Connection;', fields: { ip6_nat66_auto: v }, title: v == '1' ? '打开自动 NAT66？' : '关闭自动 NAT66？',
		impacts: v == '1' ? ['拿不到前缀时，约 1 分钟内局域网设备会拿到 fd 开头的 IPv6 地址', '不影响 IPv4'] : ['如果目前正在用 NAT66，局域网设备的 IPv6 会在约 10 秒内停止', '不影响 IPv4'] });
}
