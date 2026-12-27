/*
 * padavan-tw：怎么上网（docs/TRAVEL-MODE.md）：网络线，或用别人的 Wi-Fi（饭店、店家、手机分享）
 * 放在「互联网 → 连接方式 → 别人的 Wi-Fi」（12/25 并进来，原本是单独的 tw_wifiwan.asp）。
 * 搜索、清单、密码栏沿用 tw_p_uplink.js（UL.how='wan'），这里只有表单与套用。
 * Wi-Fi 上网＝中继频段的 mode_x=4、sta_wisp=1：rc 会把 WAN 换成 apcli 接口并做 NAT，设备都在这台后面。
 * WAN 只能是一个频段（get_apcli_wisp_ifname() 先看 2.4G），所以另一个频段的中继要关掉。
 */
var WW = { band: '', now: null, wan: null };
var WW_PROTO = { pppoe: 'PPPoE 拨号', dhcp: '自动取得 IP', static: '固定 IP', pptp: 'PPTP', l2tp: 'L2TP' };

function ww_cur() {
	function on(p) { return NV[p + '_radio'] != '0' && /^[34]$/.test(NV[p + '_mode']) && NV[p + '_wisp'] == '1' && NV[p + '_sta']; }
	return NV.sw_mode == '3' ? null : on('rt') ? { band: 2, ssid: NV.rt_sta } : on('wl') ? { band: 5, ssid: NV.wl_sta } : null;
}

/* 「连接方式」选了「别人的 Wi-Fi」：在下面展开 */
function ww_form() {
	var U = TW, w = WW.now, h = '<div class="tw-card-body" id="ul-pick"></div><div id="ul-err" role="alert"></div>';
	if (!ul_alloff()) h += '<div class="tw-actions">' + U.button(w ? '换成选的 Wi-Fi' : '用这个 Wi-Fi 上网', { primary: true, onclick: 'ww_apply()' }) +
		(w ? U.button('改回网络线（' + (WW_PROTO[ww_wire()] || ww_wire()) + '）', { onclick: 'ww_back()' }) : '') + '<span class="tw-cost">Wi-Fi 会断线约 30 秒</span></div>';
	return h;
}
/* 正在用 Wi-Fi 上网就不自动搜索：搜索会让目前的连接顿几秒，还没接上时也会打断驱动自己的搜索 */
function ww_show() {
	WW.how = 'wifi';
	ul_draw();
	if (!UL.idle && !UL.list.length && UL.scanning <= 0 && !ul_alloff()) ul_scan();
}
function ww_back() { WW.how = 'wire'; ww_apply(); WW.how = 'wifi'; }
/* 这页不用 AP 名单 */
function ul_now() {}
function ww_wire() { return WW.now ? NV.wire_proto || NV.wan_proto || 'dhcp' : NV.wan_proto; }
function ul_saved() { return UL.pick && (UL.pick == NV.wl_sta || UL.pick == NV.rt_sta); }

/* 两个频段都有时：5G 信号够好（-70 以上）就用 5G，不然 2.4G 比较稳 */
function ww_best(a) {
	var r = { 2: -999, 5: -999 };
	if (!a) return ul_has5() && WW.now && WW.now.ssid == UL.pick ? WW.now.band : 2;
	a.aps.forEach(function (x) { x.forEach(function (y) { if (y.rssi > r[y.band]) r[y.band] = y.rssi; }); });
	return r[5] >= -70 || r[2] == -999 ? 5 : 2;
}
function ww_band(a) {
	var two = a ? a.b2 && a.b5 : ul_has5(), b = ww_best(a), t = { 2: '2.4G', 5: '5G' };
	if (!two) return '';
	return '<div class="tw-field"><label for="ww-band">用哪个频段接</label><select id="ww-band" onchange="WW.band=this.value">' +
		(a ? '<option value="">自动：这里用 ' + t[b] + '（建议）</option>' : '') + [2, 5].map(function (x) { return '<option value="' + x + '"' + (String(WW.band || (a ? '' : b)) == String(x) ? ' selected' : '') + '>' + t[x] + '</option>'; }).join('') +
		'</select><div class="tw-help">5G 比较快，2.4G 传得比较远</div></div>';
}

function ww_apply() {
	var U = TW, f = {}, e = '', a, ssid, psk, lock, band, imp;
	ul_keep();
	if (WW.how == 'wire') {
		['rt', 'wl'].forEach(function (p) { if (/^[34]$/.test(NV[p + '_mode'])) f[p + '_mode_x'] = '0'; });
		f.wan_proto = ww_wire();
		return ww_send(f, '改回用网络在线网？', ['Wi-Fi 会断线约 30 秒，手机会自动连回来', '连接方式改回 ' + (WW_PROTO[f.wan_proto] || f.wan_proto)]);
	}
	ssid = UL.pick || ''; a = UL.manual ? null : ul_net();
	psk = UL.psk || (ul_saved() ? null : '');
	lock = a ? a.lock : psk !== '';
	band = a && !a.b5 ? 2 : a && !a.b2 ? 5 : parseInt(U.$('ww-band') && U.$('ww-band').value || ww_best(a), 10);
	if (UL.idle && !UL.manual) e = '目前已经设置用「' + U.esc(ssid) + '」上网。要换别的，先按「搜索附近的 Wi-Fi」';
	else if (!ssid) e = UL.manual ? '请输入 Wi-Fi 名称' : '请先选一个 Wi-Fi';
	else if (ul_bytes(ssid) > 32) e = 'Wi-Fi 名称太长';
	else if (lock && psk !== null && (psk.length < 8 || psk.length > 63)) e = 'Wi-Fi 密码要 8 到 63 个字';
	else if (psk && /[^\x20-\x7e]/.test(psk)) e = '密码只能用英文本母、数字与一般符号';
	else if (NV[(band == 5 ? 'wl' : 'rt') + '_radio'] == '0') e = '这台的 ' + (band == 5 ? '5G' : '2.4G') + ' Wi-Fi 是关的，先到 <a href="tw_wifi.asp">Wi-Fi</a> 页打开';
	U.set('ul-err', e ? '<div class="tw-note tw-s-bad">' + e + '</div>' : '');
	if (e) return;

	var p = band == 5 ? 'wl' : 'rt', q = band == 5 ? 'rt' : 'wl';
	f[p + '_mode_x'] = '4';
	f[p + '_sta_ssid'] = ssid;
	f[p + '_sta_bssid'] = '';
	f[p + '_sta_auto'] = '1';
	f[p + '_sta_wisp'] = '1';
	f[p + '_sta_auth_mode'] = lock ? 'psk' : 'open';
	if (lock) { f[p + '_sta_wpa_mode'] = a && a.wpa == 1 ? '1' : '2'; f[p + '_sta_crypto'] = a && a.enc == 'tkip' ? 'tkip' : 'aes'; }
	/* 沿用密码但换了频段：那个频段可能没存过，要重新输入 */
	if (lock && psk === null && NV[p + '_sta'] != ssid) { U.set('ul-err', '<div class="tw-note tw-s-bad">换了频段，请再输入一次密码</div>'); return; }
	if (lock && psk !== null) f[p + '_sta_wpa_psk'] = psk;
	if (/^[34]$/.test(NV[q + '_mode'])) f[q + '_mode_x'] = '0';
	if (!WW.now) f.tw_wire_proto = NV.wan_proto;
	f.wan_proto = 'dhcp';
	/* 手机 USB 线优先于 Wi-Fi：没关掉的话，插着手机就不会用 Wi-Fi 上网 */
	if (NV.modem_rule == '1' && NV.modem_type == '3') f.modem_rule = '0';
	if (UL.tw) { f.wl_country_code = 'TW'; f.rt_country_code = 'TW'; }
	imp = ['Wi-Fi 会断线约 30 秒，手机会自动连回来', '这台的 Wi-Fi 名称和密码不变'];
	if (!WW.now) imp.push('网络线不再当上网来源。原本的连接方式（' + (WW_PROTO[NV.wan_proto] || NV.wan_proto) + '）会记住，随时可以改回来');
	ww_send(f, '改用「' + ssid + '」上网？', imp);
}
function ww_send(f, title, imp) {
	TW.apply({ sid: (f.modem_rule ? 'General;' : '') + 'WLANConfig11b;' + (ul_has5() ? 'WLANConfig11a;' : '') + 'Layer3Forwarding;IPConnection;', fields: f, title: title, impacts: imp });
}
