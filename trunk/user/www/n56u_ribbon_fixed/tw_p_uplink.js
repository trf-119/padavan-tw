/*
 * padavan-tw：接回主路由器（docs/MULTI-AP.md 第 2 节）
 * 取代原始 Padavan 的「无线桥接 → STA SSID」。一页做完：怎幺接 → 选 Wi-Fi → 这台叫什幺 → 应用
 *  - 只选名称：2.4G、5G 一起设好，频道由驱动自动找；上层换频道时 rc 的 tw_apcli_keep() 会重新搜索
 *  - 同名的 AP 用「名字＋MAC 后六码」分辨，缺省接信号最好的，也可以指定一台
 *  - 连不到主路由器 5 分钟后自动还原（tw_ap_try_check()）
 */
var UL = { how: 'both', list: [], nets: [], hidden: 0, scanning: 0, idle: false, err: 0, region: '', pick: null, pin: '', manual: false, psk: '', same: true, name: '', tw: false, roam: null };

function ul_tail(b) { return (b || '').slice(-8); }
function ul_num(b) { return parseInt(b.replace(/:/g, '').slice(6), 16); }
/* 同一台 AP 的 2.4G／5G：后半段的号码只差一点点 */
function ul_samebox(a, b) { return Math.abs(ul_num(a) - ul_num(b)) <= 8; }
function ul_known(b) {
	var l = (UL.roam && UL.roam.aps) || [];
	for (var i = 0; i < l.length; i++) if (l[i].bssid_5 == b || l[i].bssid_24 == b) return l[i];
	return null;
}
function ul_apname(b) { var k = ul_known(b); return (k ? k.name + ' ' : 'AP ') + ul_tail(b); }

function page_init() {
	var U = TW, h = location.hash.slice(1), cur = NV.wl_sta || NV.rt_sta;
	UL.how = /^(both|wire|wifi)$/.test(h) ? h : NV.sw_mode == '3' && NV.uplink ? NV.uplink : 'both';
	UL.name = NV.ap_name;
	UL.pin = '';
	UL.same = !cur || cur == NV.rt_ssid;
	if (cur) UL.pick = cur;
	U.mount('<a class="tw-ap-back" href="tw_ap.asp">' + U.icon('chevron', 16) + (NV.sw_mode == '3' ? '这台 AP' : '多台 AP') + '</a>' +
		U.pageHead({ title: '接回主路由器', sub: NV.sw_mode == '3' ? '改这台 AP 的接法' : '把这台变成 AP，跟主路由器用同一个网络' }) +
		'<div id="ul-now"></div><div id="ul-body" class="tw-page"></div>');
	ul_render();
	ul_scan();
	U.poll(function () { return U.api('roam').then(function (r) { UL.roam = r; ul_now(); }); }, 5000);
}

/* 现在接到哪里（已经是 AP 才显示） */
function ul_now() {
	var U = TW, me = ((UL.roam && UL.roam.aps) || []).filter(function (a) { return a.self; })[0], h = '';
	if (NV.sw_mode == '3' && me && NV.uplink != 'wire' && (NV.wl_sta || NV.rt_sta)) {
		if (me.up_band) h = U.conclusion({ state: 'ok', title: (me.uplink == 'wifi' ? '正在用 ' : '备用已连上：') + (me.up_band == 5 ? '5G' : '2.4G') + ' 接到 ' + (NV.wl_sta || NV.rt_sta),
			sub: U.esc(ul_apname(me.up_bssid)) + (me.up_rssi ? ' · 信号' + U.signal(me.up_rssi).label + '（' + me.up_rssi + ' dBm）' : '') });
		else h = U.conclusion({ state: 'warn', title: '还没接上 ' + (NV.wl_sta || NV.rt_sta), sub: '正在自动搜索所有频道。一直接不上时，检查密码或移近一点' });
	}
	U.set('ul-now', h);
}

/* ---------- 搜索 ---------- */
/* Wi-Fi 关着的频段没办法搜索 */
function ul_off(p) { return NV[p + '_radio'] == '0'; }
function ul_alloff() { return ul_off('rt') && (!ul_has5() || ul_off('wl')); }
function ul_offbox(why) {
	return '<div class="tw-note tw-s-warn"><b>这台的 Wi-Fi 是关的，' + why + '。</b><div class="tw-actions" style="margin-top:8px">' +
		TW.button('打开 Wi-Fi', { small: true, primary: true, icon: 'wifi', onclick: 'ul_radio_on()' }) + '</div></div>';
}
function ul_radio_on() {
	TW.apply({ sid: 'WLANConfig11b;' + (ul_has5() ? 'WLANConfig11a;' : ''), fields: ul_has5() ? { rt_radio_x: '1', wl_radio_x: '1' } : { rt_radio_x: '1' }, title: '打开这台的 Wi-Fi？',
		impacts: ['约 30 秒后打开，附近会看到这台原本的 Wi-Fi 名称', '页面刷新后会自动搜索'], ok: '打开' })
		.then(function (y) { if (y) try { sessionStorage.setItem('tw_scan', '1'); } catch (e) {} });
}
function ul_scan() {
	var bands = [2, 5].filter(function (b) { return !ul_off(b == 5 ? 'wl' : 'rt') && (b == 2 || ul_has5()); });
	UL.list = []; UL.err = 0; UL.scanning = UL.bands = bands.length; UL.idle = false;
	ul_keep(); ul_nets(); ul_draw();
	/* 一次一个频段（约 6 秒）：2.4G 先回来就先显示 */
	bands.reduce(function (p, b) { return p.then(function () { return ul_scan1(b); }); }, Promise.resolve());
}
function ul_scan1(b) {
	return TW.api('apscan', { b: b }).then(function (r) {
		UL.scanning--;
		if (!r || !r.list) UL.err++;
		else {
			if (b == 5) UL.region = r.region || '';
			var seen = {};
			UL.list.forEach(function (a) { seen[a.bssid] = 1; });
			r.list.forEach(function (a) { if (!seen[a.bssid]) UL.list.push(a); });
		}
		ul_keep(); ul_nets(); ul_draw();
	});
}
/* 同名合成一列；隐藏的只数台数 */
function ul_nets() {
	var by = {}, hid = [];
	UL.nets = [];
	UL.list.forEach(function (a) {
		var g = by[a.ssid];
		if (!a.ssid) { if (!hid.some(function (b) { return ul_samebox(a.bssid, b); })) hid.push(a.bssid); return; }
		if (!g) UL.nets.push(g = by[a.ssid] = { ssid: a.ssid, lock: a.lock, bad: true, rssi: -999, b2: 0, b5: 0, aps: [] });
		if (a.bad) return;
		g.bad = false; g.lock = a.lock; g.wpa = Math.max(g.wpa || 0, a.wpa); g.enc = g.enc == 'aes' ? 'aes' : a.enc;
		if (a.band == 5) g.b5++; else g.b2++;
		if (a.rssi > g.rssi) g.rssi = a.rssi;
		var box = g.aps.filter(function (x) { return x.some(function (y) { return ul_samebox(y.bssid, a.bssid); }); })[0];
		if (box) box.push(a); else g.aps.push([a]);
	});
	UL.hidden = hid.length;
	UL.nets.sort(function (a, b) { return a.bad - b.bad || (b.ssid == UL.pick) - (a.ssid == UL.pick) || b.rssi - a.rssi; });
}
function ul_net() { return UL.nets.filter(function (n) { return n.ssid == UL.pick; })[0]; }

/* ---------- 画面 ---------- */
function ul_render() {
	var U = TW;
	var how = [['both', 'link', '网络线＋Wi-Fi 备用', '平常走网络线，线断了自动改用 Wi-Fi'], ['wire', 'link', '只用网络线', '最单纯。线断了就没有网络'], ['wifi', 'wifi', '只用 Wi-Fi', '拉不到线的地方。速度比网络线慢']];
	var h = U.card({ title: '1. 怎幺接', body: '<div class="tw-options" role="group" aria-label="怎幺接">' + how.map(function (o) {
		return '<button type="button" class="tw-option" aria-pressed="' + (UL.how == o[0]) + '" onclick="ul_how(\'' + o[0] + '\')"><span class="tw-option-title"><span class="tw-inline">' + U.icon(o[1], 18) + o[2] + '</span>' + (o[0] == 'both' ? U.chip('ok', '建议') : '') + '</span><span class="tw-option-desc">' + o[3] + '</span></button>'; }).join('') + '</div>' });
	h += U.card({ title: '2. 选主路由器的 Wi-Fi', bodyId: 'ul-pick', body: '' });
	h += U.card({ title: '3. 这台 AP 的名字', body: '<div class="tw-field"><label for="ul-name">放在哪里就叫什幺，拓扑图上比较好认</label><input type="text" id="ul-name" maxlength="16" value="' + U.esc(UL.name) + '" placeholder="例如：客厅">' +
		'<div class="tw-ap-sug">' + ['客厅', '主卧', '二楼', '书房', '顶楼'].map(function (n) { return '<button type="button" class="tw-btn tw-btn-sm" onclick="TW.$(\'ul-name\').value=\'' + n + '\'">' + n + '</button>'; }).join('') + '</div></div>' });
	h += '<div id="ul-err" role="alert"></div><div class="tw-actions tw-ap-foot">' + U.button('取消', { href: 'tw_ap.asp' }) + U.button('应用', { primary: true, onclick: 'ul_apply()' }) + '</div>';
	U.set('ul-body', h);
	ul_draw();
}
function ul_keep() {
	var U = TW;
	if (U.$('ul-name')) UL.name = U.$('ul-name').value;
	if (U.$('ul-psk')) UL.psk = U.$('ul-psk').value;
	if (U.$('ul-same')) UL.same = U.$('ul-same').checked;
	if (U.$('ul-tw')) UL.tw = U.$('ul-tw').checked;
	if (UL.manual && U.$('ul-ssid')) UL.pick = U.$('ul-ssid').value;
}
function ul_how(v) { ul_keep(); UL.how = v; ul_render(); }
function ul_choose(i) { ul_keep(); UL.manual = false; if (UL.pick != UL.nets[i].ssid) UL.pin = UL.psk = ''; UL.pick = UL.nets[i].ssid; ul_draw(); }
function ul_man(on) { ul_keep(); UL.manual = on; UL.pick = on ? '' : null; UL.pin = ''; ul_draw(); if (on) TW.$('ul-ssid').focus(); }
function ul_saved() { return UL.pick && (UL.pick == NV.wl_sta || UL.pick == NV.rt_sta || UL.pick == NV.rt_ssid); }

function ul_draw() {
	var U = TW, n = UL.nets, busy = UL.scanning > 0, h = '';
	if (!U.$('ul-pick')) return;
	h += '<p class="tw-lead">' + (UL.how == 'wan' ? '选饭店、店家或手机分享的 Wi-Fi。频道会自动找。' : UL.how == 'wire' ? '用来统一名称，手机走动时才会自动换到比较近的 AP。这台原本的名称就好的话，可以不选。' : '只要选名称。频道会自动找，主路由器换频道也会自动跟上。') + '</p>';
	if (ul_alloff()) return U.set('ul-pick', h + ul_offbox('所以搜索不到附近的 Wi-Fi'));
	if (UL.manual) h += '<div class="tw-ap-form"><div class="tw-field"><label for="ul-ssid">Wi-Fi 名称（大小写要一样）</label><input type="text" id="ul-ssid" maxlength="32" value="' + U.esc(UL.pick || '') + '"></div>' + ul_form(null) + '</div>';
	else {
		h += '<div class="tw-ap-scan" role="radiogroup" aria-label="附近的 Wi-Fi">' + n.map(function (a, i) {
			var s = U.signal(a.rssi), on = UL.pick == a.ssid;
			if (a.bad) return '<div class="tw-ap-net off"><span class="tw-ap-net-n"><b>' + U.esc(a.ssid) + '</b></span><span class="tw-ap-net-m">加密方式接不上（企业版、WEP 或只开 WPA3）</span></div>';
			return '<button type="button" role="radio" aria-checked="' + on + '" class="tw-ap-net" onclick="ul_choose(' + i + ')"><span class="tw-ap-net-n"><b>' + U.esc(a.ssid) + '</b>' + (a.ssid == NV.wl_sta || a.ssid == NV.rt_sta ? U.chip('info', (UL.how == 'wan' ? WW.now : NV.sw_mode == '3') ? '目前' : '上次用过') : '') + '</span>' +
				'<span class="tw-ap-net-m">' + [a.b2 ? '2.4G' : '', a.b5 ? '5G' : ''].filter(Boolean).join('＋') + (a.aps.length > 1 ? ' · ' + a.aps.length + ' 台 AP' : ' · ' + U.esc(ul_apname(a.aps[0][0].bssid))) + (a.lock ? '' : ' · 没有密码') + '</span>' +
				'<span class="tw-ap-net-s tw-v-' + s.state + '">' + s.label + '</span></button>' + (on ? '<div class="tw-ap-form">' + ul_form(a) + '</div>' : '');
		}).join('') + '</div>';
		if (busy) h += U.stateBox('loading', n.length ? '还在搜索 5G…' : '搜索附近的 Wi-Fi，约 15 秒');
		else if (UL.idle) h += '<p>目前设置的是 <b>' + U.esc(UL.pick) + '</b>。要换别的 Wi-Fi 再搜索；搜索时网络会顿几秒。</p>';
		else if (!n.length) h += U.stateBox('error', UL.err >= UL.bands ? '搜索失败，请再试一次' : '附近没有找到 Wi-Fi');
		if (!busy && !UL.idle && ul_has5() && (ul_off('rt') || ul_off('wl'))) h += '<p class="tw-small tw-muted">这台的 ' + (ul_off('wl') ? '5G' : '2.4G') + ' 是关的，只搜索了 ' + (ul_off('wl') ? '2.4G' : '5G') + '。</p>';
	}
	h += '<div class="tw-actions">' + (UL.manual ? U.button('回到清单', { small: true, onclick: 'ul_man(false)' }) : U.button(UL.idle ? '搜索附近的 Wi-Fi' : '重新搜索', { small: true, icon: 'restart', disabled: busy, onclick: 'ul_scan()' }) + U.button('手动输入名称', { small: true, onclick: 'ul_man(true)' })) +
		(!UL.manual && !busy && UL.hidden ? '<span class="tw-small tw-muted">另有 ' + UL.hidden + ' 个隐藏名称的网络没列出</span>' : '') + '</div>';
	U.set('ul-pick', h);
}
/* 选了一个之后：密码、指定哪一台、名称 */
function ul_form(a) {
	var U = TW, h = '', bk = UL.how != 'wire', wan = UL.how == 'wan';
	if (!a || a.lock) h += '<div class="tw-field"><label for="ul-psk">Wi-Fi 密码</label><div class="tw-pwd"><input type="password" id="ul-psk" maxlength="63" autocomplete="new-password" value="' + U.esc(UL.psk) + '"' + (ul_saved() ? ' placeholder="沿用已存的密码"' : a ? '' : ' placeholder="没有密码就留空白"') + '><button type="button" class="tw-btn tw-btn-sm" onclick="TW.reveal(\'ul-psk\', this)">显示</button></div></div>';
	if (a && bk && UL.scanning <= 0) {
		if (!a.b5 && UL.region && UL.region != 'TW') h += '<div class="tw-note tw-s-warn">只找到 2.4G。这台的地区是 ' + U.esc(UL.region) + '，5G 有些频道不会搜索。<br><label class="tw-switch"><input type="checkbox" id="ul-tw"' + (UL.tw ? ' checked' : '') + '><span class="tw-track"></span>地区改成中国内地（你在中国内地才开）</label></div>';
		else if (!a.b5 && !wan) h += '<div class="tw-note tw-s-info">这次只找到 2.4G。应用后会继续找同名的 5G，找到就优先用。</div>';
	}
	if (wan) return h + ww_band(a);
	if (a && bk && a.aps.length > 1) h += '<div class="tw-field"><label for="ul-pin">接哪一台</label><select id="ul-pin" onchange="UL.pin=this.value"><option value="">自动，接信号最好的（建议）</option>' + a.aps.map(function (x) {
		var b = x.slice().sort(function (p, q) { return q.band - p.band; }), v = b.map(function (y) { return y.band + '=' + y.bssid; }).join(',');
		return '<option value="' + v + '"' + (UL.pin == v ? ' selected' : '') + '>' + U.esc(ul_apname(b[0].bssid)) + '（' + b.map(function (y) { return (y.band == 5 ? '5G ' : '2.4G ') + U.signal(y.rssi).label; }).join('、') + '）</option>'; }).join('') + '</select><div class="tw-help">名称都一样，用 MAC 后六码分辨。指定之后，那台关机时不会改接别台。</div></div>';
	h += '<div class="tw-field"><label class="tw-switch"><input type="checkbox" id="ul-same"' + (UL.same ? ' checked' : '') + '><span class="tw-track"></span>这台也用同样的名称和密码（建议）</label><div class="tw-help">手机走动时会自动换到比较近的 AP</div></div>';
	return h;
}

/* ---------- 应用 ---------- */
function ul_bytes(s) { return unescape(encodeURIComponent(s)).length; }
function ul_apply() {
	var U = TW, e = '', a, f, ssid, psk, lock, imp, want, wifi = UL.how != 'wire', ap = NV.sw_mode == '3';
	ul_keep();
	ssid = UL.pick || ''; a = UL.manual ? null : ul_net();
	psk = UL.psk || (ul_saved() ? (ssid == NV.rt_ssid && ssid != NV.wl_sta && ssid != NV.rt_sta ? NV.rt_psk : null) : '');
	lock = a ? a.lock : psk !== '';
	want = wifi || !!ssid;
	if (want) {
		if (wifi && ul_alloff()) e = '要用 Wi-Fi 接回主路由器，先打开这台的 Wi-Fi';
		else if (!ssid) e = UL.manual ? '请输入 Wi-Fi 名称' : '请先选主路由器的 Wi-Fi';
		else if (ul_bytes(ssid) > 32) e = 'Wi-Fi 名称太长';
		else if (lock && psk !== null && (psk.length < 8 || psk.length > 63)) e = 'Wi-Fi 密码要 8 到 63 个字';
		else if (psk && /[^\x20-\x7e]/.test(psk)) e = '密码只能用英文本母、数字与一般符号';
	}
	if (ul_bytes(UL.name) > 32) e = '这台的名字太长（中文最多 10 个字）';
	U.set('ul-err', e ? '<div class="tw-note tw-s-bad">' + e + '</div>' : '');
	if (e) return;

	f = { sw_mode: '3', tw_uplink: UL.how, tw_ap_name: UL.name.trim(), tw_ap_try: '1' };
	(ul_has5() ? ['rt', 'wl'] : ['rt']).forEach(function (p) {
		if (!wifi) f[p + '_mode_x'] = '0';
		else {
			var pin = UL.pin.split(',').filter(function (x) { return x[0] == (p == 'wl' ? '5' : '2'); })[0];
			f[p + '_mode_x'] = '4';
			f[p + '_sta_ssid'] = ssid;
			f[p + '_sta_bssid'] = pin ? pin.slice(2) : '';
			f[p + '_sta_auto'] = '1';	/* 频道自动找 */
			f[p + '_sta_wisp'] = '0';
			f[p + '_sta_auth_mode'] = lock ? 'psk' : 'open';
			if (lock) { f[p + '_sta_wpa_mode'] = a && a.wpa == 1 ? '1' : '2'; f[p + '_sta_crypto'] = a && a.enc == 'tkip' ? 'tkip' : 'aes'; }
			if (lock && psk !== null) f[p + '_sta_wpa_psk'] = psk;
			/* 指定了只有一个频段的 AP：另一个频段不接 */
			if (UL.pin && !pin) f[p + '_mode_x'] = '0';
		}
		if (UL.same && ssid) {
			f[p + '_ssid'] = ssid;
			f[p + '_auth_mode'] = lock ? 'psk' : 'open';
			if (lock) { f[p + '_wpa_mode'] = '2'; f[p + '_crypto'] = 'aes'; }
			if (lock && psk !== null) f[p + '_wpa_psk'] = psk;
		}
	});
	if (UL.tw) { f.wl_country_code = 'TW'; f.rt_country_code = 'TW'; }

	imp = ap ? ['这台的 Wi-Fi 会断线约 30 秒'] : ['这台会重启，约 2 分钟不能上网', '上网、防火墙、连接端口转送、DNS（含智能 DNS）改由主路由器负责，这台禁用。设置会保留', '后台网址会变，由主路由器重新分配'];
	imp.push('5 分钟内连不到主路由器，会自动改回现在的设置');
	U.dialog({ title: ap ? '换成新的接法？' : '把这台变成 AP？', body: '<dl class="tw-kv"><dt>接法</dt><dd>' + ({ both: '网络线＋Wi-Fi 备用', wire: '只用网络线', wifi: '只用 Wi-Fi' })[UL.how] + '</dd>' + (want ? '<dt>主路由器的 Wi-Fi</dt><dd>' + U.esc(ssid) + (UL.pin ? '（只接 ' + U.esc(ul_apname(UL.pin.split(',')[0].slice(2))) + '）' : '') + '</dd>' : '') + '<dt>这台的 Wi-Fi</dt><dd>' + (UL.same && ssid ? '跟主路由器相同' : '不变') + '</dd></dl>',
		impacts: imp, ok: '应用' }).then(function (y) { if (y) ul_send(f, ap, UL.same && ssid ? ssid : NV.rt_ssid); });
}
function ul_has5() { return typeof support_5g_radio != 'function' || support_5g_radio(); }
function ul_send(f, ap, ssid) {
	var U = TW;
	var x = { current_page: '', next_page: '', group_id: '', action_script: '', action_mode: ' Apply ', sid_list: 'WLANConfig11b;' + (ul_has5() ? 'WLANConfig11a;' : '') + 'IPConnection;' };
	Object.keys(f).forEach(function (k) { x[k] = f[k]; });
	U.hiddenForm(x).submit();
	window.showLoading = function () {};	/* 回应页会盖上倒数掩码，这里改用下面的说明 */
	U.set('ul-now', '');
	U.set('ul-body', U.card({ title: ap ? '正在换成新的接法' : '正在变成 AP', body: U.stateBox('loading', ap ? '约 30 秒' : '重启中，约 2 分钟') + (ap ? '<p>这页没有自动更新的话，重新连上「<b>' + U.esc(ssid) + '</b>」再打开后台。</p>' :
		'<h3 style="margin-top:16px">接下来怎幺找到这台</h3><ol class="tw-ap-next"><li>手机或电脑连上 <b>' + U.esc(ssid) + '</b></li><li>打开<b>任何一台</b> padavan-tw 的后台，拓扑图上会出现这台，点它就能进后台</li><li>这是第一台的话：到主路由器的设备清单找「' + U.esc(NV.name) + '」的 IP</li></ol>' +
		'<p class="tw-help">5 分钟后还是找不到，这台会自动改回原本的设置，用 http://' + U.esc(NV.lan_ip) + ' 进来。</p>') }));
	if (ap) setTimeout(function () { location.href = 'tw_ap.asp'; }, 45000);
}
