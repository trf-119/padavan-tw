/* padavan 设备：谁在用网络？某台怎么了？（docs/HANDOFF-UI.md 5.5） */
var DV = { list: null, src: null, filter: 'all', q: '', mac: '' };
var DV_TYPE = { phone: ['phone', '手机／平板'], computer: ['computer', '电脑'], tv: ['tv', '电视'], game: ['game', '游戏机'], iot: ['iot', '智能家电'],
	nas: ['nas', 'NAS'], camera: ['camera', '摄像头／摄像机'], router: ['router', '路由器／AP'], other: ['other', '其他'] };
var DV_FILTERS = [['all', '全部'], ['wifi', 'Wi-Fi'], ['wired', '有线'], ['guest', 'IoT'], ['weak', '信号弱'], ['offline', '脱机／暂停']];

function page_init() {
	DV.mac = TW.macColon(TW.qs('mac'));
	DV.filter = TW.qs('filter') || 'all';
	if (DV.mac) dv_detail_init(); else dv_list_init();
}

/* 写入用的现况：直接来自 nvram（页面加载时） */
function dv_static_of(mac) {
	var k = TW.macKey(mac);
	for (var i = 0; i < MDHCP.length; i++) if (TW.macKey(MDHCP[i][0]) == k) return { index: i, ip: MDHCP[i][1], name: MDHCP[i][2] };
	return null;
}
function dv_pause_of(mac) {
	var k = TW.macKey(mac);
	if (NV.mf_mode != '2') return null;
	for (var i = 0; i < MFLIST.length; i++) if (TW.macKey(MFLIST[i][0]) == k) return { index: i };
	return null;
}
/* 定时恢复（tw_pause_until：「MAC=到期 Unix 秒」以空白分隔；路由器的 watchdog 到期时从封锁清单拿掉） */
function dv_pause_map() {
	var m = {};
	String(NV.pause_until || '').split(/\s+/).forEach(function (x) { var p = x.split('='); if (p.length == 2 && +p[1] > 0) m[TW.macKey(p[0])] = +p[1]; });
	return m;
}
function dv_pause_until(mac) { return dv_pause_map()[TW.macKey(mac)] || 0; }
function dv_pause_str(m) { return Object.keys(m).map(function (k) { return k + '=' + m[k]; }).join(' '); }
function dv_until_text(mac) {
	var t = dv_pause_until(mac);
	if (!t) return '';
	var d = new Date(t * 1000), now = new Date();
	return '（' + (d.toDateString() == now.toDateString() ? '' : (d.getMonth() + 1) + '/' + d.getDate() + ' ') + ('0' + d.getHours()).slice(-2) + ':' + ('0' + d.getMinutes()).slice(-2) + ' 自动恢复）';
}
function dv_name(d) { return d.name || d.hostname || (d.vendor ? d.vendor + '设备' : '未上报型号设备'); }
function dv_conn_text(d) {
	if (!d.online) return d.paused ? '已暂停上网' + dv_until_text(d.mac) : '脱机' + (d.last_seen_ts ? '（' + TW.fmtAgo(d.last_seen_ts) + '）' : '');
	if (d.conn == 'wired') return '有线';
	if (d.conn == 'wired_guess') return '有线，或刚离开 Wi-Fi';
	var s = d.conn == 'guest' ? 'IoT Wi-Fi' : 'Wi-Fi';
	if (d.band) s += ' ' + d.band + ' GHz';
	if (d.ap) s += ' · ' + d.ap;
	return s;
}

/* ---------- 清单 ---------- */
function dv_list_init() {
	var U = TW;
	var h = U.pageHead({ title: '设备', sub: '<span id="dv-sub">读取中…</span>',
		actions: U.button('网络地图', { href: 'Main_NetMap.asp', icon: 'link' }) + U.button('固定 IP', { onclick: "TW.$('static').scrollIntoView()" }) });
	h += '<section class="tw-card"><div class="tw-toolbar"><div class="tw-seg" role="group" aria-label="筛选">' +
		DV_FILTERS.map(function (f) { return '<button type="button" data-f="' + f[0] + '" aria-pressed="' + (DV.filter == f[0]) + '" onclick="dv_set_filter(\'' + f[0] + '\')">' + f[1] + '</button>'; }).join('') +
		'</div><input type="search" class="tw-search" placeholder="搜索名称、IP、MAC" aria-label="搜索设备" oninput="DV.q=this.value;dv_render()"></div>' +
		'<div id="dv-list">' + U.stateBox('loading') + '</div><div id="dv-note"></div></section>';
	h += U.card({ id: 'static', title: '固定 IP', lead: '这些设备每次连上都拿到同一个地址（连接端口转送、NAS、打印机、监视器需要）',
		bodyId: 'dv-static', body: U.stateBox('loading'), extra: '<a href="Advanced_DHCP_Content.asp">完整设置</a>' });
	U.mount(h);
	if (location.hash == '#static') setTimeout(function () { var t = U.$('static'); if (t) t.scrollIntoView(); }, 50);
	U.poll(function () {
		return U.api('devices').then(function (r) { DV.src = r; DV.list = r.devices || null; dv_render(); });
	}, 10000);
}
function dv_set_filter(f) {
	DV.filter = f;
	var b = document.querySelectorAll('.tw-seg button');
	for (var i = 0; i < b.length; i++) b[i].setAttribute('aria-pressed', b[i].getAttribute('data-f') == f ? 'true' : 'false');
	dv_render();
}
function dv_match(d) {
	var f = DV.filter, sg = TW.signal(d.signal_dbm).state;
	if (f == 'wifi' && !(d.online && d.conn == 'wifi')) return false;
	if (f == 'wired' && !(d.online && (d.conn == 'wired' || d.conn == 'wired_guess'))) return false;
	if (f == 'guest' && !(d.online && d.conn == 'guest')) return false;
	if (f == 'weak' && !(d.online && sg == 'bad')) return false;
	if (f == 'offline' && d.online && !d.paused) return false;
	if (DV.q) {
		var q = DV.q.toLowerCase(), hay = [d.name, d.hostname, d.model, d.vendor, d.ip, d.mac, TW.macKey(d.mac)].join(' ').toLowerCase();
		if (hay.indexOf(q) < 0) return false;
	}
	return true;
}
function dv_render() {
	var U = TW, r = DV.src, g = U.guard(r);
	if (g) { U.set('dv-list', g); return; }
	var all = DV.list || [];
	var online = all.filter(function (d) { return d.online; }).length;
	var sub = U.$('dv-sub');
	if (sub) sub.textContent = online + ' 台在线' + (all.length > online ? '、' + (all.length - online) + ' 台脱机或暂停' : '');
	var list = all.filter(dv_match);
	/* 默认依「最近活动」：在线的在前、上线时间短的在前（刚连上的） */
	list.sort(function (a, b) {
		if (a.online != b.online) return a.online ? -1 : 1;
		var sa = a.since_s == null ? 1e12 : a.since_s, sb = b.since_s == null ? 1e12 : b.since_s;
		if (sa != sb) return sa - sb;
		return dv_name(a).localeCompare(dv_name(b), 'zh-Hant');
	});
	var rows = list.map(function (d) {
		var t = DV_TYPE[d.type] || DV_TYPE.other, sg = U.signal(d.signal_dbm);
		var signal = d.signal_dbm != null ? '<span class="tw-inline">' + U.chip(sg.state, sg.label) + '<span class="tw-num tw-muted">' + d.signal_dbm + ' dBm</span></span>' : (d.conn == 'wired' && d.online ? U.chip('ok', '有线') : '<span class="tw-muted">--</span>');
		var acts = U.button('详情', { small: true, href: 'tw_devices.asp?mac=' + encodeURIComponent(d.mac) });
		if (d.online && d.ip && !d.static_ip) acts += U.button('固定 IP', { small: true, onclick: "dv_fix('" + d.mac + "')", title: '让这台设备一直用 ' + d.ip });
		acts += d.paused ? U.button('恢复上网', { small: true, onclick: "dv_resume('" + d.mac + "')" }) : U.button('暂停', { small: true, onclick: "dv_pause('" + d.mac + "')" });
		return {
			_attr: '',
			dev: '<div class="tw-dev"><span class="tw-dev-ico" title="' + U.esc(t[1]) + '">' + U.brandIcon(d.brand, t[0]) + '</span><span class="tw-dev-text">' +
				'<a class="tw-dev-name" href="tw_devices.asp?mac=' + encodeURIComponent(d.mac) + '">' + U.esc(dv_name(d)) + '</a>' +
				'<span class="tw-dev-sub">' + U.esc(U.maskMac(d.mac)) + (d.vendor && !d.model ? ' · ' + U.esc(d.vendor) + '设备' : '') + (d.disconnects_today ? ' · 今天断线 ' + d.disconnects_today + ' 次' : '') + '</span></span></div>',
			conn: (d.paused && d.online ? '<span class="tw-inline">' + U.chip('warn', '已暂停上网' + dv_until_text(d.mac)) + '<span>' + U.esc(dv_conn_text(d)) + '</span></span>' : U.esc(dv_conn_text(d))),
			signal: signal,
			ip: d.ip ? '<span class="tw-inline"><span class="tw-num">' + U.esc(d.ip) + '</span>' + (d.static_ip ? U.chip('info', '固定') : '') + '</span>' : '<span class="tw-muted">--</span>',
			since: d.online && d.since_s != null ? U.fmtDur(d.since_s) : '<span class="tw-muted">--</span>',
			act: '<div class="tw-row-actions">' + acts + '</div>'
		};
	});
	U.set('dv-list', U.table({ cols: [{ key: 'dev', label: '设备', cls: 'tw-cell-main' }, { key: 'conn', label: '连接方式' }, { key: 'signal', label: '信号' },
		{ key: 'ip', label: 'IP 地址' }, { key: 'since', label: '这次上线' }, { key: 'act', label: '动作', cls: 'tw-right' }], rows: rows,
		empty: DV.q ? '找不到符合的设备' : '这个分类没有设备' }));
	U.set('dv-note', r.partial ? '<div class="tw-partial">' + U.icon('info', 14) + '<span>' + (r.wifi_detail ? '' : '暂时读不到 Wi-Fi 频段与上线时间。') +
		'路由器分不出「有线」和「刚离开 Wi-Fi」，所以 Wi-Fi 上找不到的设备都标成「有线，或刚离开 Wi-Fi」。断线记录在每台设备的详情页。</span></div>' : '');
	dv_static_render();
}

/* ---------- 固定 IP 清单（ManualDHCPList：MAC 不含冒号、IP、名称） ---------- */
function dv_static_render() {
	var U = TW, h = '', byMac = {};
	(DV.list || []).forEach(function (d) { byMac[U.macKey(d.mac)] = d; });
	if (NV.dhcp_static != '1' && MDHCP.length) h += '<div class="tw-note tw-s-warn">固定 IP 清单目前<b>关闭</b>，下面的设置不会生效。 ' + U.button('打开', { small: true, onclick: 'dv_static_on()' }) + '</div>';
	h += U.table({ cols: [{ key: 'dev', label: '设备', cls: 'tw-cell-main' }, { key: 'ip', label: '固定 IP' }, { key: 'st', label: '目前' }, { key: 'act', label: '动作', cls: 'tw-right' }],
		rows: MDHCP.map(function (e, i) {
			var d = byMac[U.macKey(e[0])], st;
			if (!d || !d.online) st = U.chip('unknown', '脱机');
			else if (d.ip == e[1]) st = U.chip('ok', '使用中');
			else st = '<span class="tw-inline">' + U.chip('warn', '目前是 ' + (d.ip || '--')) + '<span class="tw-small tw-muted">重新连接后换成固定地址</span></span>';
			return {
				dev: '<div class="tw-dev-text"><span class="tw-dev-name">' + U.esc(e[2] || (d && dv_name(d)) || '（未命名）') + '</span><span class="tw-dev-sub">' + U.esc(U.maskMac(U.macColon(e[0]))) + '</span></div>',
				ip: '<span class="tw-num">' + U.esc(e[1]) + '</span>', st: st,
				act: '<div class="tw-row-actions">' + U.button('修改', { small: true, onclick: 'dv_static_edit(' + i + ')' }) + U.button('取消固定', { small: true, onclick: 'dv_static_del(' + i + ')' }) + '</div>'
			};
		}), empty: '还没有固定 IP 的设备。在上面的清单按「固定 IP」，或用下面的按钮挑一台。' });
	h += '<div class="tw-actions">' + U.button('挑一台在线设备固定 IP', { primary: true, icon: 'plus', onclick: 'dv_static_pick()' }) +
		'<span class="tw-cost">最多 64 台；DHCP 服务重新启动几秒钟，已连接的设备不受影响</span></div>';
	U.set('dv-static', h);
}
function dv_static_on() {
	TW.apply({ sid: 'LANHostConfig;', fields: { dhcp_static_x: '1' }, title: '打开固定 IP 清单？', impacts: ['DHCP 服务重新启动（几秒钟，已连接的设备不受影响）'] });
}
function dv_static_pick() {
	var U = TW, list = (DV.list || []).filter(function (d) { return d.online && d.ip && !dv_static_of(d.mac); });
	if (!list.length) { U.toast('在线的设备都已经固定 IP 了', 'ok'); return; }
	U.dialog({ title: '要固定哪台设备？', ok: '下一步', body: '<div class="tw-field"><label for="dv-pick">在线设备</label><select id="dv-pick">' + list.map(function (d) {
		return '<option value="' + U.esc(d.mac) + '">' + U.esc(dv_name(d) + '（' + d.ip + '）') + '</option>';
	}).join('') + '</select><div class="tw-help">下一步可以改名称和地址；默认沿用它现在的地址，不用重新连接。</div></div>',
		onOk: function () { DV.pick = U.$('dv-pick').value; return true; } }).then(function (y) { if (y) dv_fix(DV.pick); });
}
function dv_fix(mac) { var d = dv_find(mac); dv_static_dialog(d, dv_static_of(d.mac)); }
function dv_static_edit(i) {
	var e = MDHCP[i], d = dv_find(TW.macColon(e[0]));
	if (!d.mac) d = { mac: TW.macColon(e[0]) };
	dv_static_dialog(d, { index: i, ip: e[1], name: e[2] });
}
function dv_static_del(i) {
	var U = TW, e = MDHCP[i];
	U.listDel({ sid: 'LANHostConfig;', group: 'ManualDHCPList', title: '取消固定 IP？', ok: '取消固定', danger: true,
		body: '<p><b>' + U.esc(e[2] || e[1]) + '</b> 之后改由路由器自动分配地址。现在的地址不会马上变，但下次重新连接可能换成别的。</p>' +
			'<p class="tw-small tw-muted">有连接端口转送、DMZ 指到 ' + U.esc(e[1]) + ' 的话，地址变了就会失效。</p>',
		impacts: ['DHCP 服务重新启动（几秒钟，已连接的设备不受影响）'], fields: { ManualDHCPList_s: i }, extra: { dhcp_staticnum_x_0: MDHCP.length } });
}

/* ---------- 详情 ---------- */
function dv_detail_init() {
	var U = TW;
	U.mount(U.pageHead({ title: '设备', crumbs: [{ label: '设备', href: 'tw_devices.asp' }, { label: '读取中…' }] }) + U.stateBox('loading'));
	U.api('devices').then(function (r) {
		var d = null;
		(r.devices || []).forEach(function (x) { if (U.macKey(x.mac) == U.macKey(DV.mac)) d = x; });
		if (!d) {
			var st = dv_static_of(DV.mac);
			var vendor = U.vendorName(DV.mac);
			d = { mac: DV.mac, name: st ? st.name : (vendor ? vendor + '设备' : ''), hostname: '', model: '', vendor: vendor, online: false, ip: st ? st.ip : '', static_ip: !!st, paused: !!dv_pause_of(DV.mac), type: U.guessType(st && st.name) };
		}
		DV.dev = d;
		dv_detail_render(d, r);
		U.poll(function () { return U.api('device', { mac: d.mac }).then(dv_history); }, 60000);
	});
}
function dv_detail_render(d, r) {
	var U = TW, sg = U.signal(d.signal_dbm), t = DV_TYPE[d.type] || DV_TYPE.other;
	var chip = !d.online ? U.chip(d.paused ? 'warn' : 'unknown', d.paused ? '已暂停上网' + dv_until_text(d.mac) : '脱机') : (d.signal_dbm != null ? U.chip(sg.state, '信号' + sg.label) : U.chip('ok', '在线'));
	var sub = [dv_conn_text(d)];
	if (d.ip) sub.push(d.ip + (d.static_ip ? '（固定）' : '（DHCP）'));
	sub.push(U.maskMac(d.mac));
	if (d.online && d.since_s != null) sub.push('这次已连接 ' + U.fmtDur(d.since_s));
	var st = dv_static_of(d.mac);
	var acts = U.button(st ? '修改名称／IP' : '取名并固定 IP', { icon: 'edit', onclick: 'dv_rename()' }) +
		(st ? U.button('取消固定 IP', { onclick: 'dv_static_del(' + st.index + ')' }) : '') +
		(d.paused ? U.button('恢复上网', { icon: 'play', onclick: "dv_resume('" + d.mac + "')" }) : U.button('暂停上网', { icon: 'pause', onclick: "dv_pause('" + d.mac + "')" })) +
		U.button('唤醒（WOL）', { icon: 'power', onclick: 'dv_wake()', title: '对有线电脑送出网络唤醒数据包' });
	var h = U.pageHead({ title: dv_name(d), chip: chip, crumbs: [{ label: '设备', href: 'tw_devices.asp' }, { label: dv_name(d) }],
		sub: '<span class="tw-num">' + U.esc(sub.join(' · ')) + '</span>', actions: acts });
	h += '<div class="tw-grid-metrics">';
	h += U.metric({ label: '信号强度', value: d.signal_dbm != null ? d.signal_dbm : '--', unit: d.signal_dbm != null ? 'dBm' : '', state: d.signal_dbm != null ? sg.state : '',
		ref: d.signal_dbm != null ? '建议 -65 dBm 以上' : (d.conn == 'wired' ? '有线连接' : '') });
	h += U.metric({ label: '连接速率（下行／上行）', value: d.tx_rate_mbps != null ? d.tx_rate_mbps + ' / ' + (d.rx_rate_mbps == null ? '--' : d.rx_rate_mbps) : '--', unit: d.tx_rate_mbps != null ? 'Mbps' : '',
		ref: d.tx_rate_mbps == null ? (d.conn == 'wifi' || d.conn == 'guest' ? '驱动没有回报速率' : '只有 Wi-Fi 设备有') : 'Wi-Fi 协商速率，不是实际流量' });
	h += U.metric({ label: '今天断线', value: d.disconnects_today != null ? d.disconnects_today : '--', unit: d.disconnects_today != null ? '次' : '', state: d.disconnects_today > 2 ? 'bad' : (d.disconnects_today ? 'warn' : ''),
		ref: d.disconnects_today == null ? (d.conn == 'wifi' || d.conn == 'guest' ? '漫游中控有记录才看得到' : '只有 Wi-Fi 设备有') : '从今天 0 点算' });
	h += U.metric({ label: '今天用量', value: d.usage_today_bytes != null ? U.fmtBytes(d.usage_today_bytes) : '--',
		ref: d.usage_today_bytes == null ? '硬件 NAT 会绕过计数，只有 Wi-Fi 驱动统计得到' : 'Wi-Fi 驱动统计' });
	h += '</div>';
	h += U.card({ title: '信号强度与断线（24 小时）', bodyId: 'dv-signal', body: U.stateBox('loading') });
	h += '<div class="tw-grid-2">' + U.card({ title: '怎么改善', bodyId: 'dv-advice', body: U.stateBox('loading') }) +
		U.card({ title: '断线与漫游记录', bodyId: 'dv-events', body: U.stateBox('loading') }) + '</div>';
	h += U.card({ title: '设备数据', body: '<dl class="tw-kv"><dt>类型</dt><dd>' + U.esc(t[1]) + '</dd><dt>MAC</dt><dd>' + U.esc(d.mac) + '</dd>' +
		'<dt>设备型号</dt><dd>' + U.esc(d.model || (d.vendor ? d.vendor + '设备（具体型号未上报）' : '设备未上报型号')) + '</dd><dt>主机名称</dt><dd>' + U.esc(d.hostname || '--') + '</dd><dt>IP 地址</dt><dd>' + U.esc(d.ip || '--') + (d.static_ip ? '（固定 IP）' : '') + '</dd></dl>' });
	U.mount(h);
}
function dv_history(r) {
	var U = TW, g = U.guard(r, { unavailable: '漫游中控关闭时没有信号历史、断线与漫游记录（Wi-Fi 页「多台 AP 与漫游」可以打开）' });
	if (g) { ['dv-signal', 'dv-advice', 'dv-events'].forEach(function (id) { U.set(id, g); }); return; }
	var d = DV.dev;
	/* 今天断线：漫游中控的 24 小时断线记录里、今天 0 点以后的 */
	if (d && r.disconnects) {
		var t0 = new Date(); t0.setHours(0, 0, 0, 0);
		var n = r.disconnects.filter(function (x) { return x.ts * 1000 >= t0.getTime(); }).length;
		if (d.disconnects_today !== n) { d.disconnects_today = n; dv_detail_render(d); }
	}
	if (r.signal && r.signal.values) {
		U.set('dv-signal', U.chart({ series: [{ values: r.signal.values, color: 'var(--text)', label: '信号（dBm）' }], step: r.signal.step, start: r.signal.start,
			height: 180, min: -95, max: -40, bands: [{ from: -65, to: -40, color: 'var(--good-soft)' }, { from: -75, to: -65, color: 'var(--warn-soft)' }, { from: -95, to: -75, color: 'var(--bad-soft)' }],
			marks: (r.disconnects || []).map(function (x) { return x.ts; }), fmt: function (v) { return Math.round(v) + ' dBm'; },
			label: '24 小时信号强度，红线是断线时间' }) +
			'<div class="tw-legend"><span><i style="background:var(--good-soft);height:10px"></i>强（-65 dBm 以上）</span><span><i style="background:var(--warn-soft);height:10px"></i>普通</span>' +
			'<span><i style="background:var(--bad-soft);height:10px"></i>弱（-75 dBm 以下）</span><span><i style="background:var(--bad);width:2px;height:12px"></i>断线</span></div>');
	} else if (d && d.conn == 'wired') {
		U.set('dv-signal', U.stateBox('empty', '有线设备没有信号强度'));
	} else {
		U.set('dv-signal', U.stateBox('warming', '信号记录收集中'));
	}
	var adv = r.advice || [];
	U.set('dv-advice', adv.length ? adv.map(function (a, i) {
		return '<div class="tw-notice" style="cursor:default"><span class="tw-dev-ico tw-num" style="border-radius:50%">' + (i + 1) + '</span><span class="tw-notice-text"><span class="tw-notice-title">' +
			U.esc(a.title) + '</span><span class="tw-notice-ev">' + U.esc(a.detail) + '</span></span>' + (a.href ? U.button(a.action || '前往', { small: true, href: a.href }) : '') + '</div>';
	}).join('') : U.stateBox('empty', '这台设备目前没有需要改善的地方'));
	var ev = [];
	(r.disconnects || []).forEach(function (x) { ev.push({ ts: x.ts, type: 'device', level: 'warn', text: '断线：' + x.reason }); });
	(r.roams || []).forEach(function (x) { ev.push({ ts: x.ts, type: 'roam', level: 'ok', text: '从 ' + x.from + ' 换到 ' + x.to + '（' + x.rssi_from + ' → ' + x.rssi_to + ' dBm）' }); });
	ev.sort(function (a, b) { return b.ts - a.ts; });
	U.set('dv-events', U.timeline(ev, '最近 24 小时没有断线或漫游'));
}

/* ---------- 动作（都走 /start_apply.htm 的清单机制） ---------- */
function dv_find(mac) {
	var d = null;
	(DV.list || [DV.dev]).forEach(function (x) { if (x && TW.macKey(x.mac) == TW.macKey(mac)) d = x; });
	return d || DV.dev || { mac: mac };
}
function dv_ip_ok(ip) {
	var a = String(ip).split('.'), l = String(NV.lan_ip).split('.'), m = String(NV.lan_mask).split('.');
	if (a.length != 4) return false;
	for (var i = 0; i < 4; i++) {
		var x = parseInt(a[i], 10);
		if (isNaN(x) || x < 0 || x > 255 || String(x) != a[i]) return false;
		if ((x & m[i]) != (l[i] & m[i])) return false;
	}
	return ip != NV.lan_ip && a[3] != '0' && a[3] != '255';
}
function dv_rename() { dv_fix(DV.dev.mac); }
/* 添加或修改固定 IP：st 是现有的设置（修改）或 null（添加） */
function dv_static_dialog(d, st) {
	var U = TW;
	if (!st && MDHCP.length >= 64) { U.toast('固定 IP 清单已满（64 次）', 'bad'); return; }
	var name = st ? st.name : (d.name || d.hostname || ''), ip = st ? st.ip : (d.ip || '');
	var body = '<div class="tw-field"><label for="dv-n">名称</label><input type="text" id="dv-n" maxlength="24" value="' + U.esc(name) + '" placeholder="例如：客厅电视"></div>' +
		'<div class="tw-field"><label for="dv-ip">固定 IP 地址</label><input type="text" id="dv-ip" maxlength="15" value="' + U.esc(ip) + '">' +
		'<div class="tw-help">要在 ' + U.esc(NV.lan_ip) + ' 同一个网段。' + (d.online && d.ip ? '这台设备现在是 ' + U.esc(d.ip) + '，沿用就不用重新连接。' : '') + '</div></div>' +
		'<div class="tw-small tw-muted">' + U.esc(U.maskMac(d.mac)) + '</div><div id="dv-err" class="tw-small" style="color:var(--bad)"></div>';
	var extra = { dhcp_staticnum_x_0: MDHCP.length };
	if (NV.dhcp_static != '1') extra.dhcp_static_x = '1';
	var o = { sid: 'LANHostConfig;', group: 'ManualDHCPList', title: st ? '修改固定 IP' : '固定这台设备的 IP', body: body, ok: st ? '保存修改' : '固定 IP',
		impacts: ['DHCP 服务重新启动（几秒钟，已连接的设备不受影响）', '地址跟现在不同时，设备要重新连接（关掉 Wi-Fi 再打开，或重插网线）才会换过去']
			.concat(NV.dhcp_static != '1' ? ['同时打开「固定 IP 清单」功能'] : []),
		fields: function () { return DV.pending; }, extra: extra,
		onOk: function () {
			var n = U.$('dv-n').value.trim(), v = U.$('dv-ip').value.trim(), err = U.$('dv-err'), i;
			if (!n) n = d.hostname || ('设备-' + U.macKey(d.mac).slice(-4));
			if (/[<>"'\\,;]/.test(n)) { err.textContent = '名称不能有 < > " \' \\ , ; 这些符号'; return false; }
			if (!dv_ip_ok(v)) { err.textContent = 'IP 地址要在 ' + NV.lan_ip + '/' + NV.lan_mask + ' 网段内，而且不能是路由器自己'; return false; }
			for (i = 0; i < MDHCP.length; i++) if (MDHCP[i][1] == v && (!st || i != st.index)) { err.textContent = '这个地址已经固定给 ' + (MDHCP[i][2] || '别的设备') + ' 了'; return false; }
			var other = (DV.list || []).filter(function (x) { return x.online && x.ip == v && U.macKey(x.mac) != U.macKey(d.mac); })[0];
			if (other) { err.textContent = dv_name(other) + ' 现在正在用 ' + v + '，请换一个地址'; return false; }
			DV.pending = { dhcp_staticmac_x_0: U.macKey(d.mac), dhcp_staticip_x_0: v, dhcp_staticname_x_0: n };
			return true;
		}
	};
	if (st) { o.del = { ManualDHCPList_s: st.index }; U.listEdit(o); } else U.listAdd(o);
}
function dv_pause(mac) {
	var U = TW, d = dv_find(mac);
	if (NV.mf_mode == '1') {
		U.dialog({ title: '无法暂停', body: '<p>MAC 过滤目前是「只允许清单内的设备」（白名单）模式，暂停上网要用「封锁清单」模式。请到高级设置调整。</p>', ok: '前往 MAC 过滤' })
			.then(function (y) { if (y) location.href = 'Advanced_MACFilter_Content.asp'; });
		return;
	}
	if (MFLIST.length >= 64) { U.toast('封锁清单已满（64 次）', 'bad'); return; }
	var night = new Date(); night.setHours(22, 0, 0, 0);
	var late = Date.now() > night.getTime() - 30 * 60 * 1000;	/* 21:30 以后「到今晚 10 点」没意义 */
	var body = '<p><b>' + U.esc(dv_name(d)) + '</b> 会立刻不能上网，也连不到家里其他设备；随时可以恢复。</p>' +
		'<div class="tw-field"><span class="tw-field-label">暂停多久</span><div class="tw-seg" id="dv-pause-for"><button type="button" aria-pressed="true" onclick="dv_pause_pick(this,0)">直到我恢复</button>' +
		'<button type="button" aria-pressed="false" onclick="dv_pause_pick(this,3600)">1 小时</button>' +
		'<button type="button" aria-pressed="false"' + (late ? ' disabled title="已经过了 9 点半"' : '') + ' onclick="dv_pause_pick(this,-1)">到今晚 10 点</button></div>' +
		'<div class="tw-help">时间到路由器会自动恢复（路由器要开着；刚开机、时间还没对好时会稍晚一点）。</div></div>';
	var extra = { macfilter_num_x_0: MFLIST.length };
	var until = dv_pause_map();
	delete until[U.macKey(d.mac)];
	extra.tw_pause_until = dv_pause_str(until);
	DV.pauseExtra = extra; DV.pauseMac = U.macKey(d.mac);
	if (NV.mf_mode != '2') extra.macfilter_enable_x = '2';
	U.listAdd({ sid: 'FirewallConfig;', group: 'MFList', title: '暂停上网？', body: body, ok: '暂停上网', danger: true,
		impacts: ['防火墙重新加载（约 2 秒，其他设备不受影响）'].concat(NV.mf_mode != '2' ? ['同时打开 MAC 过滤的「封锁清单」模式'] : []),
		fields: { macfilter_list_x_0: U.macKey(d.mac), macfilter_time_x_0: '00002359', macfilter_date_x_0: '1111111' }, extra: extra });
}
function dv_pause_pick(btn, secs) {
	[].forEach.call(btn.parentNode.children, function (b) { b.setAttribute('aria-pressed', b == btn ? 'true' : 'false'); });
	var m = dv_pause_map(), t;
	delete m[DV.pauseMac];
	if (secs) {
		if (secs < 0) { var n = new Date(); n.setHours(22, 0, 0, 0); t = Math.floor(n.getTime() / 1000); }
		else t = Math.floor(Date.now() / 1000) + secs;
		m[DV.pauseMac] = t;
	}
	DV.pauseExtra.tw_pause_until = dv_pause_str(m);
}
function dv_resume(mac) {
	var U = TW, d = dv_find(mac), p = dv_pause_of(mac);
	if (!p) { U.toast('在封锁清单里找不到这台设备，请刷新', 'bad'); return; }
	U.listDel({ sid: 'FirewallConfig;', group: 'MFList', title: '恢复上网？', body: '<p><b>' + U.esc(dv_name(d)) + '</b> 会恢复上网。</p>', ok: '恢复上网',
		impacts: ['防火墙重新加载（约 2 秒）'], fields: { MFList_s: p.index }, extra: { macfilter_num_x_0: MFLIST.length, tw_pause_until: (function () { var m = dv_pause_map(); delete m[U.macKey(d.mac)]; return dv_pause_str(m); })() } });
}
function dv_wake() {
	var U = TW, d = DV.dev;
	U.dialog({ title: '唤醒这台设备？', body: '<p>对 <b>' + U.esc(dv_name(d)) + '</b> 送出网络唤醒（Wake-on-LAN）数据包。设备要用网线连接，并在 BIOS／网卡设置打开网络唤醒。</p>', ok: '送出' }).then(function (y) {
		if (!y) return;
		fetch('/wol_action.asp', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: 'dstmac=' + encodeURIComponent(d.mac) })
			.then(function (r) { return r.text(); })
			.then(function (t) { U.toast(/null/.test(t) ? '送出失败' : '已送出唤醒数据包', /null/.test(t) ? 'bad' : 'ok'); }, function () { U.toast('送出失败', 'bad'); });
	});
}
