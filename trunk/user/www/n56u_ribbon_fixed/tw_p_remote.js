/* padavan-tw 远程与分享：外出怎幺连回家？外面怎幺连进来？（docs/HANDOFF-UI.md 5.5） */
var RM = { cgnat: null, devices: [], purpose: null };
var RM_PURPOSE = [
	{ id: 'ps', title: 'PlayStation', ports: '3478:3480', proto: 'BOTH', desc: 'PS5／PS4 在线对战（NAT 类型 2）' },
	{ id: 'xbox', title: 'Xbox', ports: '3074', proto: 'BOTH', desc: 'Xbox Live 开放式 NAT' },
	{ id: 'switch', title: 'Nintendo Switch', ports: '45000:65535', proto: 'UDP', desc: '任天堂建议的 UDP 范围' },
	{ id: 'nas', title: 'NAS 远程访问', ports: '5001', proto: 'TCP', desc: 'Synology DSM HTTPS（QNAP 常用 8081）' },
	{ id: 'cam', title: '监视器／NVR', ports: '8000', proto: 'TCP', desc: '依机型而定，常见 8000、37777、554' },
	{ id: 'custom', title: '自定义', ports: '', proto: 'TCP', desc: '自己填连接端口' }
];

function page_init() {
	var U = TW;
	var h = U.pageHead({ title: '远程与分享', sub: '外出连回家（VPN）、让外面连到家里的设备（连接端口转送）' });
	h += '<div id="rm-cgnat"></div>';
	h += U.card({ id: 'vpn', title: '外出连回家（WireGuard）', bodyId: 'rm-vpn', body: U.stateBox('loading'), extra: '<a href="Advanced_wireguard.asp">完整设置</a>' });
	h += U.card({ id: 'portfwd', title: '外面连进来的连接', lead: '路由器由上往下比对，第一个符合的就决定这个连接去哪里。',
		body: rm_tier(1, '路由器自己用的', '这些连接端口由路由器自己处理，不能再转给别台') + '<div id="rm-own"></div>' +
			rm_tier(2, '转送给家里的设备', '指定的连接端口转给指定的设备（UPnP 自动开的也在这一层）') + '<div id="rm-pf">' + U.stateBox('loading') + '</div>' +
			'<div id="dmz">' + rm_tier(3, '其他所有连接', '上面都没有符合的连接') + '<div id="rm-dmz">' + U.stateBox('loading') + '</div></div>',
		extra: '<a href="Advanced_VirtualServer_Content.asp">转送完整清单</a> · <a href="Advanced_Exposed_Content.asp">DMZ</a>' });
	h += '<div class="tw-grid-2">' + U.card({ id: 'upnp', title: 'UPnP（自动开连接端口）', body: rm_upnp() }) +
		U.card({ id: 'domain', title: '域名与凭据', bodyId: 'rm-domain', body: U.stateBox('loading') }) + '</div>';
	U.mount(h);
	Promise.all([U.api('cgnat'), U.api('devices')]).then(function (a) {
		RM.cgnat = a[0]; RM.devices = (a[1].devices || []).filter(function (d) { return d.ip && d.conn != 'guest'; });
		rm_cgnat_note(); rm_own_render(); rm_pf_render(); rm_dmz_render();
	});
	U.api('dns').then(rm_domain);
	U.poll(function () { return U.api('vpn').then(rm_vpn); }, 10000);
}
function rm_cgnat_note() {
	var U = TW, c = RM.cgnat;
	if (!c || !c.cgnat) { U.set('rm-cgnat', ''); return; }
	U.set('rm-cgnat', '<div class="tw-note tw-s-' + (c.kind == 'double_nat' ? 'warn' : 'bad') + '"><b>' + (c.kind == 'double_nat' ? '前面还有一台路由器（双层 NAT）' : '运营商没有给公网 IP（CGNAT）') +
		'：</b>从外面连回家（WireGuard、连接端口转送）' + (c.kind == 'double_nat' ? '要先在前面那台设置 DMZ 或改成桥接模式' : '不会通，要向运营商申请公网 IP') + '。<a href="tw_internet.asp#cgnat">看说明</a></div>');
}
function rm_endpoint() {
	if (NV.wgs_host) return NV.wgs_host;
	if (NV.kuro_on == '1' && NV.kuro_ddns == '1' && NV.kuro_domain) return NV.kuro_domain;
	if (NV.ddns_on == '1' && NV.ddns_host) return NV.ddns_host;
	return NV.wan_ip && NV.wan_ip != '0.0.0.0' ? NV.wan_ip : '';
}

/* ---------- WireGuard ---------- */
function rm_vpn(r) {
	var U = TW, on = NV.wgs_on == '1', h = '';
	if (typeof found_app_wireguard == 'function' && !found_app_wireguard()) { U.set('rm-vpn', U.stateBox('unavailable', '这个固件没有 WireGuard')); return; }
	/* 即时数据（/tw_api.asp?q=vpn）；down＝设置开着、但 wg1 没有在运行 */
	var hasLive = !!(r && r.available !== false && r.peers), down = on && hasLive && r.running === false;
	h += '<div class="tw-inline">' + U.dot(down ? 'bad' : (on ? 'ok' : 'off')) + '<b>' + (down ? 'VPN 服务器没有在运行' : (on ? 'VPN 服务器打开中' : 'VPN 服务器关闭')) + '</b>' +
		(on ? '<span class="tw-small tw-muted">连接地址 ' + U.esc(rm_endpoint() || '（未设置）') + ':' + U.esc(NV.wgs_port || '51820') + '</span>' : '') + '</div>';
	if (!on) {
		h += '<p class="tw-small">打开后，手机、笔记本在外面也能连回家里的 NAS、摄影机，或通过家里的网络上网。</p>';
		h += '<div class="tw-actions">' + U.button('打开 VPN 服务器', { primary: true, onclick: 'rm_vpn_enable()' }) + '<span class="tw-cost">防火墙重新加载约 2 秒</span></div>';
		U.set('rm-vpn', h);
		return;
	}
	var ep = rm_endpoint();
	if (ep && !NV.wgs_host && ep == NV.wan_ip) h += '<div class="tw-note tw-s-warn">用的是目前的 IP（' + U.esc(ep) + '），浮动 IP 会变。建议在 <a href="tw_kuroshio.asp#settings">智能 DNS</a> 设置域名并打开 DDNS。</div>';
	/* 依名称对应 WGSPeerList，名称对不到时用 VPN 地址 */
	var byName = {}, byIp = {};
	if (hasLive) r.peers.forEach(function (p) { byName[p.name] = p; if (p.ip) byIp[p.ip] = p; });
	if (down) h += '<div class="tw-note tw-s-bad">设置是打开的，但启动失败。请看 <a href="Main_LogStatus_Content.asp">系统记录</a> 里「WireGuard」的消息，或到完整设置重新应用一次。</div>';
	var nOnline = 0;
	var rows = WGPEERS.map(function (p) {
		var ip = rm_vpn_net() + '.' + p[3], L = byName[p[0]] || byIp[ip];
		var st = rm_vpn_state(L);
		if (st.online) nOnline++;
		var sub = '<span class="tw-dev-sub tw-num">' + U.esc(ip) + (st.online && L.endpoint ? ' · 从 ' + U.esc(L.endpoint) : '') + '</span>';
		return {
			n: '<b>' + U.esc(p[0]) + '</b>' + sub,
			s: st.html,
			t: L && L.rx_bytes != null ? '<span class="tw-num">↓ ' + U.fmtBytes(L.tx_bytes) + ' ↑ ' + U.fmtBytes(L.rx_bytes) + '</span>' : '<span class="tw-muted">--</span>'
		};
	});
	if (hasLive && !down && WGPEERS.length) h += '<div class="tw-small">' + (nOnline ? '<b>' + nOnline + ' 台</b>设备正在连接（共 ' + WGPEERS.length + ' 台）' : '目前没有设备连接（共 ' + WGPEERS.length + ' 台）') + '</div>';
	h += U.table({ cols: [{ key: 'n', label: '设备', cls: 'tw-cell-main' }, { key: 's', label: '连接状态' }, { key: 't', label: '流量（下载／上传）' }], rows: rows, empty: '还没有设备。按「添加设备」产生设置，用手机扫 QR 码。' });
	if (!hasLive) h += '<div class="tw-partial">' + U.icon('info', 14) + '<span>读不到谁正在连接（VPN 状态数据暂时没有回应），稍后刷新。</span></div>';
	else if (!down && WGPEERS.length) h += '<div class="tw-small tw-muted">3 分钟内有握手就算连接中；流量从 VPN 服务器上次启动起算。</div>';
	h += '<div class="tw-actions">' + U.button('添加设备', { primary: true, icon: 'plus', onclick: 'rm_vpn_add()' }) + U.button('删除设备', { small: true, ghost: true, href: 'Advanced_wireguard.asp' }) + '</div>';
	U.set('rm-vpn', h);
}
/* 一台设备的连接状态：最后握手在 3 分钟内＝连接中（WireGuard 有流量时约每 2 分钟重新握手） */
var RM_VPN_ONLINE_S = 180;
function rm_vpn_state(L) {
	var U = TW;
	if (!L || L.last_handshake_ts == null) return { online: false, html: '<span class="tw-muted">--</span>' };
	if (!L.last_handshake_ts) return { online: false, html: '<span class="tw-muted">从未连接</span>' };
	var online = Date.now() / 1000 - L.last_handshake_ts < RM_VPN_ONLINE_S;
	if (online) return { online: true, html: U.chip('ok', '连接中') + '<span class="tw-dev-sub">' + U.esc(U.fmtAgo(L.last_handshake_ts)) + '握手</span>' };
	return { online: false, html: '<span class="tw-muted">上次 ' + U.esc(U.fmtAgo(L.last_handshake_ts)) + '</span>' };
}
function rm_vpn_net() { var a = (NV.wgs_addr || '10.66.0.1').split('.'); return a[0] + '.' + a[1] + '.' + a[2]; }
function rm_vpn_enable() {
	TW.apply({ sid: 'WIREGUARD;', fields: { wgs_enable: '1' }, title: '打开 VPN 服务器？',
		impacts: ['开放 UDP ' + (NV.wgs_port || '51820') + ' 连接端口给外面连接', '路由器产生服务器密钥，防火墙重新加载约 2 秒'] });
}
function rm_vpn_add() {
	var U = TW;
	if (!tw_wg.supported()) { U.toast('这个浏览器不支持产生密钥，请改用较新的浏览器', 'bad'); return; }
	if (!NV.wgs_pub) { U.toast('还没有服务器密钥：请先应用一次 VPN 设置', 'bad'); return; }
	if (!rm_endpoint()) { U.toast('请先在完整设置填「设备连接地址」', 'bad'); return; }
	var body = '<div class="tw-field"><label for="rm-wg-n">设备名称</label><input type="text" id="rm-wg-n" maxlength="32" placeholder="例如：我的手机"></div>' +
		'<div class="tw-field"><span class="tw-field-label">这台设备的网络</span><div class="tw-seg" role="group"><button type="button" id="rm-wg-lan" aria-pressed="true" onclick="rm_wg_mode(0)">只连家里（建议）</button>' +
		'<button type="button" id="rm-wg-full" aria-pressed="false" onclick="rm_wg_mode(1)">全部经过家里</button></div>' +
		'<div class="tw-help">「全部经过家里」在外面用公共 Wi-Fi 比较安全，但速度受家里上传带宽限制。</div></div><div id="rm-wg-err" class="tw-small" style="color:var(--bad)"></div>';
	RM.wgFull = 0;
	U.dialog({ title: '添加 VPN 设备', body: body, ok: '产生设置', onOk: function () {
		var n = U.$('rm-wg-n').value.trim(), err = U.$('rm-wg-err');
		if (!n) { err.textContent = '请输入名称'; return false; }
		if (/[<>"'\\,;]/.test(n)) { err.textContent = '名称不能有 < > " \' \\ , ; 这些符号'; return false; }
		for (var i = 0; i < WGPEERS.length; i++) if (WGPEERS[i][0] == n) { err.textContent = '已经有叫「' + n + '」的设备了'; return false; }
		if (WGPEERS.length >= 32) { err.textContent = '最多 32 台设备'; return false; }
		RM.wgName = n;
		return true;
	} }).then(function (yes) { if (yes) setTimeout(rm_vpn_show, 0); });
}
function rm_wg_mode(f) { RM.wgFull = f; TW.$('rm-wg-lan').setAttribute('aria-pressed', !f); TW.$('rm-wg-full').setAttribute('aria-pressed', !!f); }
function rm_vpn_show() {
	var U = TW, used = {}, host = 0;
	WGPEERS.forEach(function (p) { used[p[3]] = 1; });
	for (var i = 2; i < 255; i++) if (!used[i] && String(i) != (NV.wgs_addr || '').split('.')[3]) { host = i; break; }
	if (!host) { U.toast('VPN 网段的地址用完了', 'bad'); return; }
	var k = tw_wg.keypair();
	var conf = tw_wg.client_conf({ priv: k.priv, psk: k.psk, addr: rm_vpn_net() + '.' + host, dns: NV.lan_ip, serverPub: NV.wgs_pub,
		endpoint: rm_endpoint() + ':' + (NV.wgs_port || '51820'), full: !!RM.wgFull, lanCidr: tw_wg.lan_cidr(NV.lan_ip, NV.lan_mask), vpnNet: rm_vpn_net() + '.0/24' });
	var fname = (RM.wgName.replace(/[^\w\-]+/g, '_').replace(/^_+|_+$/g, '') || 'padavan-tw') + '-wg.conf';
	var body = '<div class="tw-note tw-s-warn"><b>这份设置只会出现这一次。</b>私钥只在这个浏览器产生，路由器不会保存。</div>' +
		'<div class="tw-share">' + U.qrSvg(conf, 4) + '<div class="tw-share-info"><div class="tw-small">手机：安装 WireGuard App → 添加 → 扫描 QR 码</div>' +
		'<div class="tw-small">电脑：下载设置档后导入 WireGuard</div><a class="tw-btn tw-btn-sm" download="' + U.esc(fname) + '" href="data:text/plain;charset=utf-8,' + encodeURIComponent(conf) + '">' + U.icon('download', 16) + '<span>下载设置档</span></a></div></div>';
	U.listAdd({ sid: 'WIREGUARD;', group: 'WGSPeerList', title: '把「' + RM.wgName + '」加进 VPN', body: body, ok: '已经扫好，保存这台设备',
		impacts: ['WireGuard 重新加载约 2 秒，已连接的设备会重新握手'],
		fields: { wgs_name_x_0: RM.wgName, wgs_pub_x_0: k.pub, wgs_psk_x_0: k.psk, wgs_ip_x_0: host }, extra: { wgs_num_x_0: WGPEERS.length } });
}

/* ---------- 路由器自己对外的连接端口（防火墙顺序：路由器 → 转送 → UPnP → DMZ） ---------- */
function rm_tier(n, t, sub) {
	return '<div class="tw-tier"><span class="tw-tier-n">' + n + '</span><span><span class="tw-tier-t">' + TW.esc(t) + '</span><span class="tw-tier-sub">' + TW.esc(sub) + '</span></span></div>';
}
function rm_own_ports() {
	var o = [], hp = +(NV.http_proto || 0);
	function add(name, proto, port, href) { port = parseInt(port, 10); if (port > 0) o.push({ name: name, proto: proto, port: port, href: href }); }
	if (NV.wgs_on == '1') add('WireGuard（外出连回家）', 'UDP', NV.wgs_port || 51820, '#vpn');
	if (NV.kuro_on == '1' && NV.kuro_wan == '1') {
		if (NV.kuro_doh == '1') {
			add('智能 DNS 加密 DNS（DoH）', 'BOTH', NV.kuro_doh_wan || 443, 'tw_kuroshio.asp');
			if ((NV.kuro_doh_port || 8443) != (NV.kuro_doh_wan || 443)) add('智能 DNS DoH（路由器上的端口）', 'BOTH', NV.kuro_doh_port || 8443, 'tw_kuroshio.asp');
		}
		if (NV.kuro_dot == '1') add('智能 DNS 加密 DNS（DoT）', 'TCP', 853, 'tw_kuroshio.asp');
		if (NV.kuro_doq == '1') add('智能 DNS 加密 DNS（DoQ）', 'UDP', 853, 'tw_kuroshio.asp');
	}
	if ((hp == 0 || hp == 2) && NV.http_wopen == '1') add('从外面管理路由器（HTTP）', 'TCP', NV.http_wport, 'Advanced_Services_Content.asp');
	if ((hp == 1 || hp == 2) && NV.https_wopen == '1') add('从外面管理路由器（HTTPS）', 'TCP', NV.https_wport, 'Advanced_Services_Content.asp');
	if (NV.sshd_on && NV.sshd_on != '0' && NV.sshd_wopen == '1') add('从外面 SSH 登录路由器', 'TCP', NV.sshd_wport, 'Advanced_Services_Content.asp');
	return o;
}
function rm_proto_text(p) { return p == 'BOTH' ? 'TCP＋UDP' : p; }
function rm_own_render() {
	var U = TW, own = rm_own_ports();
	U.set('rm-own', own.length ? U.table({ cols: [{ key: 'n', label: '服务', cls: 'tw-cell-main' }, { key: 'p', label: '连接端口' }],
		rows: own.map(function (x) { return { n: '<a href="' + x.href + '">' + U.esc(x.name) + '</a>', p: '<span class="tw-num">' + x.port + '</span> ' + rm_proto_text(x.proto) }; }) }) :
		'<p class="tw-small tw-muted">目前没有。开了 WireGuard、智能 DNS 对外服务或远程管理，会列在这里。</p>');
}
/* 外面的连接端口（8080、3478:3480、80,443）跟路由器自己的撞到：回程撞到的服务 */
function rm_ranges(port) { return String(port).split(',').map(function (x) { var a = x.split(':'), p = +a[0], q = +(a[1] || a[0]); return [Math.min(p, q), Math.max(p, q)]; }); }
function rm_overlap(p1, proto1, p2, proto2) {
	if (!(proto1 == 'BOTH' || proto2 == 'BOTH' || proto1 == proto2)) return false;
	var a = rm_ranges(p1), b = rm_ranges(p2);
	return a.some(function (x) { return b.some(function (y) { return x[0] <= y[1] && y[0] <= x[1]; }); });
}
function rm_own_clash(port, proto) { return rm_own_ports().filter(function (o) { return rm_overlap(port, proto, o.port, o.proto); })[0]; }

/* ---------- 连接端口转送（依用途）；VSList：外面的端口、设备 IP、设备的端口、协定、协定号码、来源 IP、名称 ---------- */
function rm_dev_label(ip) {
	var d = RM.devices.filter(function (x) { return x.ip == ip; })[0];
	return d ? (d.name || d.hostname || '') : '';
}
function rm_pf_render() {
	var U = TW, h = '';
	if (NV.vts_on != '1' && VSLIST.length) h += '<div class="tw-note tw-s-warn">连接端口转送目前<b>关闭</b>，下面的规则不会生效。 ' + U.button('打开', { small: true, onclick: 'rm_pf_onoff(1)' }) + '</div>';
	h += U.table({ cols: [{ key: 'd', label: '用途', cls: 'tw-cell-main' }, { key: 't', label: '转到' }, { key: 'p', label: '连接端口' }, { key: 's', label: '状态' }, { key: 'a', label: '动作', cls: 'tw-right' }],
		rows: VSLIST.map(function (v, i) {
			var n = rm_dev_label(v[1]), on = RM.devices.some(function (x) { return x.ip == v[1] && x.online; });
			return { d: '<b>' + U.esc(v[6] || '（未命名）') + '</b>', t: (n ? U.esc(n) + ' ' : '') + '<span class="tw-num tw-muted">' + U.esc(v[1]) + '</span>',
				p: '<span class="tw-num">' + U.esc(v[0]) + (v[2] && v[2] != v[0] ? ' → ' + U.esc(v[2]) : '') + '</span> ' + U.esc(v[3] == 'BOTH' ? 'TCP＋UDP' : v[3]),
				s: on ? U.chip('ok', '设备在线') : U.chip('warn', '设备不在线'),
				a: '<div class="tw-row-actions">' + U.button('修改', { small: true, onclick: 'rm_pf_add(' + i + ')' }) + U.button('删除', { small: true, onclick: 'rm_pf_del(' + i + ')' }) + '</div>' };
		}), empty: '还没有规则。' });
	h += '<div class="tw-actions">' + U.button('添加：我要让外面连到…', { primary: true, icon: 'plus', onclick: 'rm_pf_add()' }) +
		(NV.vts_on == '1' && VSLIST.length ? U.button('全部暂停', { onclick: 'rm_pf_onoff(0)', title: '规则保留，之后可以再打开' }) : '') + '</div>';
	h += '<div class="tw-small tw-muted">「状态」只看设备是否在线；外面是否真的连得到，要从外面测试（例如用手机移动网络）。</div>';
	U.set('rm-pf', h);
}
function rm_pf_onoff(on) {
	TW.apply({ sid: 'IPConnection;', fields: { vts_enable_x: on ? '1' : '0' }, title: on ? '打开连接端口转送？' : '暂停全部连接端口转送？',
		body: on ? '' : '<p>规则会保留，外面暂时连不进来。之后按「打开」就恢复。</p>', impacts: ['防火墙重新加载约 2 秒'] });
}
function rm_pf_del(i) {
	var U = TW, v = VSLIST[i];
	U.listDel({ sid: 'IPConnection;', group: 'VSList', title: '删除这条转送规则？', ok: '删除', danger: true,
		body: '<p><b>' + U.esc(v[6] || v[0]) + '</b>（连接端口 ' + U.esc(v[0]) + ' → ' + U.esc(v[1]) + '）删除后，外面就连不到这台设备的这些连接端口。</p>',
		impacts: ['防火墙重新加载约 2 秒'], fields: { VSList_s: i }, extra: { vts_num_x_0: VSLIST.length } });
}
/* 添加（i 没给）或修改第 i 条 */
function rm_pf_add(i) {
	var U = TW, v = i == null ? null : VSLIST[i], devs = RM.devices.slice();
	if (v && !devs.some(function (d) { return d.ip == v[1]; })) devs.unshift({ ip: v[1], name: '目前的设置（设备不在线）' });
	if (!devs.length) { U.toast('找不到可以转送的设备', 'bad'); return; }
	var body = '<div class="tw-field"><label for="rm-pf-dev">要连到哪台设备</label><select id="rm-pf-dev">' + devs.map(function (d) {
		return '<option value="' + U.esc(d.ip) + '">' + U.esc((d.name || d.hostname || d.mac) + '（' + d.ip + '）') + (d.online === false ? '　脱机' : (d.static_ip === false ? '　未固定 IP' : '')) + '</option>';
	}).join('') + '</select><div class="tw-help" id="rm-pf-devhelp"></div></div>';
	if (!v) body += '<div class="tw-field"><span class="tw-field-label">用途</span><div class="tw-options">' + RM_PURPOSE.map(function (p) {
		return '<button type="button" class="tw-option" id="rm-pp-' + p.id + '" aria-pressed="false" onclick="rm_pf_purpose(\'' + p.id + '\')"><span class="tw-option-title">' + U.esc(p.title) + '</span><span class="tw-option-desc">' + U.esc(p.desc) + '</span></button>';
	}).join('') + '</div></div>';
	body += '<div class="tw-fields"><div class="tw-field"><label for="rm-pf-port">外面的连接端口</label><input type="text" id="rm-pf-port" maxlength="12" placeholder="例如 8080 或 3478:3480"></div>' +
		'<div class="tw-field"><label for="rm-pf-lport">设备上的连接端口（选填）</label><input type="text" id="rm-pf-lport" maxlength="5" placeholder="跟外面一样"></div>' +
		'<div class="tw-field"><label for="rm-pf-proto">协定</label><select id="rm-pf-proto"><option value="TCP">TCP</option><option value="UDP">UDP</option><option value="BOTH">TCP＋UDP</option></select></div>' +
		'<div class="tw-field"><label for="rm-pf-name">名称</label><input type="text" id="rm-pf-name" maxlength="20"></div></div><div id="rm-pf-err" class="tw-small" style="color:var(--bad)"></div>';
	var extra = NV.vts_on != '1' ? { vts_num_x_0: VSLIST.length, vts_enable_x: '1' } : { vts_num_x_0: VSLIST.length };
	var o = { sid: 'IPConnection;', group: 'VSList', title: v ? '修改转送规则' : '让外面连到家里的设备', body: body, ok: v ? '保存修改' : '添加并应用',
		impacts: ['防火墙重新加载约 2 秒', '外面的人可以连到这台设备的这些连接端口：请确认设备有设密码'].concat(NV.vts_on != '1' ? ['同时打开连接端口转送功能'] : []),
		extra: extra,
		onOk: function () {
			var port = U.$('rm-pf-port').value.trim(), lport = U.$('rm-pf-lport').value.trim(), err = U.$('rm-pf-err'), name = U.$('rm-pf-name').value.trim();
			if (!/^\d{1,5}(:\d{1,5})?(,\d{1,5}(:\d{1,5})?)*$/.test(port)) { err.textContent = '连接端口格式：8080、3478:3480 或 80,443'; return false; }
			if (port.split(/[:,]/).some(function (x) { return +x < 1 || +x > 65535; })) { err.textContent = '连接端口要在 1～65535'; return false; }
			if (lport && (!/^\d{1,5}$/.test(lport) || +lport < 1 || +lport > 65535)) { err.textContent = '设备上的连接端口要是 1～65535 的单一数字'; return false; }
			if (lport && !/^\d+$/.test(port)) { err.textContent = '外面是范围或多个连接端口时，设备上的连接端口要留空'; return false; }
			if (/[<>"'\\,;]/.test(name)) { err.textContent = '名称不能有 < > " \' \\ , ; 这些符号'; return false; }
			var dev = U.$('rm-pf-dev').value, proto = U.$('rm-pf-proto').value;
			var own = rm_own_clash(port, proto);
			if (own) { err.textContent = '连接端口 ' + own.port + ' 是路由器自己的「' + own.name + '」在用，请换一个外面的连接端口'; return false; }
			for (var k = 0; k < VSLIST.length; k++) {
				if (k === i || !rm_overlap(port, proto, VSLIST[k][0], VSLIST[k][3] || 'TCP')) continue;
				err.textContent = '连接端口跟「' + (VSLIST[k][6] || VSLIST[k][1]) + '」的 ' + VSLIST[k][0] + ' 重叠了，同一个连接端口只能转给一台'; return false;
			}
			RM.pf = { vts_port_x_0: port, vts_ipaddr_x_0: dev, vts_lport_x_0: lport, vts_proto_x_0: proto, vts_protono_x_0: '', vts_srcip_x_0: v ? v[5] : '', vts_desc_x_0: name || 'padavan-tw' };
			return true;
		},
		fields: function () { return RM.pf; } };
	if (v) { o.del = { VSList_s: i }; U.listEdit(o); } else U.listAdd(o);
	TW.$('rm-pf-dev').onchange = rm_pf_devhelp;
	if (v) {
		TW.$('rm-pf-dev').value = v[1]; TW.$('rm-pf-port').value = v[0]; TW.$('rm-pf-lport').value = v[2] && v[2] != v[0] ? v[2] : '';
		TW.$('rm-pf-proto').value = v[3] || 'TCP'; TW.$('rm-pf-name').value = v[6] || '';
		rm_pf_devhelp();
	} else rm_pf_purpose('ps');
}
function rm_pf_devhelp() {
	var ip = TW.$('rm-pf-dev').value, d = RM.devices.filter(function (x) { return x.ip == ip; })[0], el = TW.$('rm-pf-devhelp');
	if (!el) return;
	el.innerHTML = d && d.static_ip === false ? '这台设备还没 <a href="tw_devices.asp#static">固定 IP</a>：地址变了转送就失效，建议先固定。' : '';
}
function rm_pf_purpose(id) {
	var p = RM_PURPOSE.filter(function (x) { return x.id == id; })[0];
	RM_PURPOSE.forEach(function (x) { var b = TW.$('rm-pp-' + x.id); if (b) b.setAttribute('aria-pressed', x.id == id ? 'true' : 'false'); });
	TW.$('rm-pf-port').value = p.ports; TW.$('rm-pf-proto').value = p.proto; TW.$('rm-pf-name').value = p.id == 'custom' ? '' : p.title;
	if (p.id == 'custom') TW.$('rm-pf-port').focus();
	var name = { ps: /ps[45]|playstation/i, xbox: /xbox/i, switch: /switch|nintendo/i, nas: /nas|synology|diskstation|qnap/i, cam: /cam|nvr|ipc/i }[id];
	if (name) RM.devices.some(function (d) { if (name.test((d.name || '') + ' ' + (d.hostname || '')) || (d.type == { ps: 'game', xbox: 'game', switch: 'game', nas: 'nas', cam: 'camera' }[id])) { TW.$('rm-pf-dev').value = d.ip; return true; } return false; });
}

/* ---------- DMZ（dmz_ip：空白＝关闭；没有转送规则的连接全部转给这台） ---------- */
function rm_dmz_render() {
	var U = TW, ip = NV.dmz_ip, h;
	if (!ip) {
		h = U.conclusion({ state: 'ok', title: '挡掉（建议）', sub: '外面的人连不进来；家里的设备照常上网，不受影响' }) +
			'<p class="tw-small">也可以改成「全部转给一台设备」（DMZ）。适合：这台路由器后面还接了<b>另一台路由器</b>，或游戏主机要开放式 NAT 但查不到要开哪些连接端口。' +
			'第 1、2 层照样优先，WireGuard、智能 DNS 和上面的转送规则都不受影响。</p>' +
			'<div class="tw-actions">' + U.button('改成全部转给一台设备（DMZ）', { onclick: 'rm_dmz_set()' }) + '</div>';
	} else {
		var d = RM.devices.filter(function (x) { return x.ip == ip; })[0], n = d ? (d.name || d.hostname || '') : '';
		var sub = !d || !d.online ? '这台设备现在不在线，外面连进来会连不到' : (d.static_ip === false ? '这台设备还没固定 IP，地址变了会转给别台：请先到设备页固定' : '这台设备在线');
		h = U.conclusion({ state: d && d.online && d.static_ip !== false ? 'warn' : 'bad', title: '全部转给 ' + (n ? n + '（' + ip + '）' : ip) + '（DMZ）', sub: U.esc(sub) }) +
			'<p class="tw-small">这台设备等于直接放在互联网上：请确认它有设密码、系统有更新。第 1、2 层照样优先。</p>' +
			'<div class="tw-actions">' + U.button('换一台', { onclick: 'rm_dmz_set()' }) + U.button('改回挡掉', { onclick: 'rm_dmz_off()' }) + '</div>';
	}
	U.set('rm-dmz', h);
}
function rm_dmz_set() {
	var U = TW, devs = RM.devices.slice();
	if (NV.dmz_ip && !devs.some(function (d) { return d.ip == NV.dmz_ip; })) devs.unshift({ ip: NV.dmz_ip, name: '目前的设置（设备不在线）' });
	if (!devs.length) { U.toast('找不到在线的设备', 'bad'); return; }
	var body = '<div class="tw-field"><label for="rm-dmz-dev">全部转给哪台设备</label><select id="rm-dmz-dev">' + devs.map(function (d) {
		return '<option value="' + U.esc(d.ip) + '"' + (d.ip == NV.dmz_ip ? ' selected' : '') + '>' + U.esc((d.name || d.hostname || d.mac) + '（' + d.ip + '）') + (d.online === false ? '　脱机' : (d.static_ip === false ? '　未固定 IP' : '')) + '</option>';
	}).join('') + '</select><div class="tw-help">这台设备最好先 <a href="tw_devices.asp#static">固定 IP</a>，不然地址变了 DMZ 会转给别台。</div></div>';
	U.apply({ sid: 'IPConnection;', title: '其他所有连接都转给一台设备？', body: body, ok: '应用', danger: true,
		impacts: ['防火墙重新加载约 2 秒', '外面所有没有符合第 1、2 层的连接，都会转到这台设备'], confirmText: '我知道这台设备会直接暴露在互联网上',
		onOk: function () { RM.dmz = U.$('rm-dmz-dev').value; return true; }, fields: function () { return { dmz_ip: RM.dmz }; } });
}
function rm_dmz_off() {
	TW.apply({ sid: 'IPConnection;', fields: { dmz_ip: '' }, title: '改回挡掉？', body: '<p>没有转送规则的连接改回挡掉；第 1、2 层不受影响。</p>', impacts: ['防火墙重新加载约 2 秒'] });
}

/* ---------- UPnP、域名 ---------- */
function rm_upnp() {
	var U = TW, on = NV.upnp == '1';
	return '<div class="tw-inline">' + U.dot(on ? 'ok' : 'off') + '<b>' + (on ? '打开' : '关闭') + '</b></div>' +
		'<p class="tw-small">游戏机、BT、视频软件会自己请路由器开连接端口，不用手动设置。方便但比较不安全：家里的任何进程都能开。</p>' +
		'<label class="tw-switch"><input type="checkbox" id="rm-upnp"' + (on ? ' checked' : '') + '><span class="tw-track"></span>允许设备自动开连接端口</label>' +
		'<div class="tw-actions">' + U.button('应用', { onclick: 'rm_upnp_apply()' }) + '</div>' +
		'<div class="tw-small tw-muted">目前由 UPnP 打开的连接端口可以在 <a href="Main_IPTStatus_Content.asp">转送状态</a> 查看。</div>';
}
function rm_upnp_apply() {
	var v = TW.$('rm-upnp').checked ? '1' : '0';
	if (v == NV.upnp) { TW.toast('没有变更'); return; }
	TW.apply({ sid: 'IPConnection;', fields: { upnp_enable_x: v }, title: v == '1' ? '打开 UPnP？' : '关闭 UPnP？', impacts: ['UPnP 服务重新启动', v == '1' ? '家里的进程可以自己开连接端口' : '靠 UPnP 开的连接端口会关闭，游戏 NAT 类型可能变严格'] });
}
function rm_domain(r) {
	var U = TW, h = '<dl class="tw-kv">';
	var dom = NV.kuro_on == '1' && NV.kuro_domain ? NV.kuro_domain : (NV.ddns_on == '1' ? NV.ddns_host : '');
	h += '<dt>域名</dt><dd>' + (dom ? U.esc(dom) : '没有设置') + '</dd>';
	h += '<dt>自动更新 IP</dt><dd>' + (NV.kuro_on == '1' && NV.kuro_ddns == '1' ? '智能 DNS DDNS 打开' : NV.ddns_on == '1' ? 'DDNS 打开' : '关闭') + '</dd>';
	if (r && r.cert_expiry_ts) h += '<dt>凭据</dt><dd>' + Math.round((r.cert_expiry_ts - Date.now() / 1000) / 86400) + ' 天后到期（自动更新）</dd>';
	else h += '<dt>凭据</dt><dd class="tw-muted">' + (r && r.available === false ? '--' : (r && r.running === false ? '智能 DNS 没有运行' : '读不到到期日（还没有凭据，或智能 DNS 暂时没有回应）')) + '</dd>';
	h += '</dl><p class="tw-small">有了域名，WireGuard 和连接端口转送就不怕浮动 IP 改变。</p><div class="tw-actions">' + U.button('设置域名与 DDNS', { small: true, href: 'tw_kuroshio.asp#settings' }) + '</div>';
	U.set('rm-domain', h);
}
