/* padavan Wi-Fi：好不好？怎么分享？（docs/HANDOFF-UI.md 5.5） */
var WF = { share: 'main', scan: {}, api: null };
var WF_CH = {
	'2.4': [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13],
	'5': [0, 36, 40, 44, 48, 52, 56, 60, 64, 100, 104, 108, 112, 116, 120, 124, 128, 132, 136, 140, 149, 153, 157, 161, 165]
};

function wf_has5() { return typeof support_5g_radio != 'function' || support_5g_radio(); }
function wf_same_name() { return !wf_has5() || NV.rt_ssid == NV.wl_ssid || NV.wl_ssid == NV.rt_ssid + '_5G'; }

function page_init() {
	var U = TW;
	var h = U.pageHead({ title: 'Wi-Fi', sub: wf_sub(), actions: U.button('原始 Wi-Fi 设置', { href: 'Advanced_Wireless_Content.asp', icon: 'sliders' }) });
	if (NV.sync == 'follow') h += '<div class="tw-note tw-s-info">这台跟着来源的 Wi-Fi 名称和密码，在这里改会被换回来。请到来源那台改，或先<a href="tw_ap.asp#sync">停止同步</a>。</div>';
	if (NV.sync == 'src') h += '<div class="tw-note tw-s-info">这台是 Wi-Fi 同步的来源，改名称或密码会一起更新其他 AP。</div>';
	h += '<div class="tw-grid-2">' + wf_name_card() + wf_share_card() + '</div>';
	h += wf_guest_card();
	h += U.card({ id: 'channel', title: '频道与干扰', bodyId: 'wf-channel', body: U.stateBox('loading') });
	h += U.card({ id: 'roam', title: '多台 AP 与漫游', bodyId: 'wf-roam', body: U.stateBox('loading') });
	U.mount(h);
	wf_share_render();
	U.poll(function () {
		return Promise.all([U.api('wifi').then(function (r) { WF.api = r; wf_channel_render(); }), U.api('roam').then(wf_roam_render)]);
	}, 30000);
}
function wf_sub() {
	var on = [];
	if (NV.rt_radio == '1') on.push('2.4 GHz');
	if (wf_has5() && NV.wl_radio == '1') on.push('5 GHz');
	return on.length ? '打开中：' + on.join('、') + (NV.rt_g_on == '1' || NV.wl_g_on == '1' ? ' · IoT 网络打开' : '') : 'Wi-Fi 目前关闭';
}

/* ---------- 名称与密码 ---------- */
function wf_name_card() {
	var U = TW, same = wf_same_name() && NV.rt_ssid == NV.wl_ssid;
	var b = '<div class="tw-field"><label class="tw-switch"><input type="checkbox" id="wf-same"' + (same || !wf_has5() ? ' checked' : '') + (wf_has5() ? '' : ' disabled') + ' onchange="wf_same_toggle()"><span class="tw-track"></span>2.4 GHz 和 5 GHz 用同一个名称</label>' +
		'<div class="tw-help">同一个名称时，手机会自己挑比较好的频段；旧设备只支持 2.4 GHz 也能连。</div></div>';
	b += '<div class="tw-field"><label for="wf-ssid">Wi-Fi 名称' + (wf_has5() ? '<span id="wf-ssid-band">（2.4 GHz）</span>' : '') + '</label><input type="text" id="wf-ssid" maxlength="32" value="' + U.esc(NV.rt_ssid) + '"></div>';
	if (wf_has5()) b += '<div class="tw-field" id="wf-ssid5-row"' + (same ? ' hidden' : '') + '><label for="wf-ssid5">Wi-Fi 名称（5 GHz）</label><input type="text" id="wf-ssid5" maxlength="32" value="' + U.esc(NV.wl_ssid) + '"></div>';
	var open = NV.rt_auth == 'open';
	b += '<div class="tw-field"><label for="wf-psk">密码</label><div class="tw-pwd"><input type="password" id="wf-psk" maxlength="63" autocomplete="new-password" value="' + U.esc(open ? '' : NV.rt_psk) + '">' +
		'<button type="button" class="tw-btn tw-btn-sm" onclick="wf_peek(\'wf-psk\', this)">显示</button></div>' +
		'<div class="tw-help">' + (open ? '<b>目前没有密码</b>，任何人都能连。输入密码后会改成 WPA2 加密。' : '8～63 个字符。两个频段用同一组密码。') +
		(['psk', 'open'].indexOf(NV.rt_auth) < 0 ? '<br>目前使用高端的加密方式（' + U.esc(NV.rt_auth) + '），请到原始设置页修改。' : '') + '</div></div>';
	b += '<div id="wf-name-err" class="tw-small" style="color:var(--bad)"></div>';
	b += '<div class="tw-actions">' + U.button('应用', { primary: true, onclick: 'wf_name_apply()', disabled: ['psk', 'open'].indexOf(NV.rt_auth) < 0 }) + '<span class="tw-cost">所有 Wi-Fi 设备会断线，要用新名称或密码重新连接</span></div>';
	return U.card({ id: 'basic', title: '名称与密码', body: b });
}
function wf_peek(id, btn) {
	var i = TW.$(id);
	i.type = i.type == 'password' ? 'text' : 'password';
	btn.textContent = i.type == 'password' ? '显示' : '隐藏';
}
function wf_same_toggle() {
	var on = TW.$('wf-same').checked, r = TW.$('wf-ssid5-row'), lb = TW.$('wf-ssid-band');
	if (r) r.hidden = on;
	if (lb) lb.textContent = on ? '' : '（2.4 GHz）';
}
function wf_bytes(s) { return unescape(encodeURIComponent(s)).length; }
function wf_name_apply() {
	var U = TW, err = U.$('wf-name-err');
	var ssid = U.$('wf-ssid').value, same = U.$('wf-same').checked;
	var ssid5 = same ? ssid : (U.$('wf-ssid5') ? U.$('wf-ssid5').value : ssid), psk = U.$('wf-psk').value;
	err.textContent = '';
	if (!ssid.trim() || !ssid5.trim()) { err.textContent = '名称不能空白'; return; }
	if (wf_bytes(ssid) > 32 || wf_bytes(ssid5) > 32) { err.textContent = '名称太长（中文一个字占 3 个字节，最多 32 个字节）'; return; }
	if (psk && (psk.length < 8 || psk.length > 63)) { err.textContent = '密码要 8～63 个字符'; return; }
	if (!psk && NV.rt_auth != 'open') { err.textContent = '请输入密码（要取消密码请到原始设置页）'; return; }
	if (/[^\x20-\x7e]/.test(psk)) { err.textContent = '密码只能用英文本母、数字与一般符号'; return; }
	var f = { rt_ssid: ssid, rt_wpa_psk: psk };
	if (wf_has5()) { f.wl_ssid = ssid5; f.wl_wpa_psk = psk; }
	var imp = ['2.4 GHz' + (wf_has5() ? ' 与 5 GHz' : '') + ' 重新启动，约 10 秒', '所有 Wi-Fi 设备会断线，要用新的名称或密码重新连接', '有线设备不受影响'];
	if (NV.rt_auth == 'open' && psk) {
		f.rt_auth_mode = 'psk'; f.rt_wpa_mode = '2'; f.rt_crypto = 'aes';
		if (wf_has5()) { f.wl_auth_mode = 'psk'; f.wl_wpa_mode = '2'; f.wl_crypto = 'aes'; }
		imp.push('加密方式改成 WPA2-Personal（AES）');
	}
	U.apply({ sid: 'WLANConfig11b;' + (wf_has5() ? 'WLANConfig11a;' : ''), fields: f, title: '更改 Wi-Fi 名称与密码？', impacts: imp,
		confirmText: '我知道要用新的名称或密码重新连接' });
}

/* ---------- 分享 ---------- */
function wf_share_card() {
	var b = '<div class="tw-seg" role="group" aria-label="要分享哪个网络"><button type="button" id="wf-sh-main" aria-pressed="true" onclick="wf_share_pick(\'main\')">家用网络</button>' +
		'<button type="button" id="wf-sh-guest" aria-pressed="false" onclick="wf_share_pick(\'guest\')">IoT 网络</button></div><div id="wf-share"></div>';
	return TW.card({ id: 'share', title: '分享 Wi-Fi', lead: '手机相机扫描 QR 码就能连接，不用念密码', body: b });
}
function wf_share_pick(w) {
	WF.share = w;
	TW.$('wf-sh-main').setAttribute('aria-pressed', w == 'main');
	TW.$('wf-sh-guest').setAttribute('aria-pressed', w == 'guest');
	wf_share_render();
}
function wf_share_render() {
	var U = TW, ssid, psk, auth;
	if (WF.share == 'guest') {
		if (NV.rt_g_on != '1' && NV.wl_g_on != '1') {
			U.set('wf-share', U.stateBox('empty', 'IoT 网络还没打开') + '<div class="tw-actions">' + U.button('设置 IoT 网络', { small: true, href: '#guest' }) + '</div>');
			return;
		}
		var useRt = NV.rt_g_on == '1';
		ssid = useRt ? NV.rt_g_ssid : NV.wl_g_ssid; psk = useRt ? NV.rt_g_psk : NV.wl_g_psk; auth = useRt ? NV.rt_g_auth : NV.wl_g_auth;
	} else {
		var rt = NV.rt_radio == '1' || !wf_has5();
		ssid = rt ? NV.rt_ssid : NV.wl_ssid; psk = rt ? NV.rt_psk : NV.wl_psk; auth = rt ? NV.rt_auth : NV.wl_auth;
	}
	U.set('wf-share', '<div class="tw-share">' + U.qrSvg(U.wifiQrText(ssid, psk, auth)) + '<div class="tw-share-info">' + U.copyField(ssid, '名称') +
		(auth != 'open' && psk ? U.copyField(psk, '密码', true) : '<div class="tw-small">这个网络没有密码</div>') + '<div class="tw-actions">' +
		U.button('打印', { small: true, icon: 'download', onclick: 'window.print()' }) + '</div></div></div>');
}

/* ---------- IoT 网络（用原本的访客网络那一格） ---------- */
/* 给智能家电、打印机、出单机等旧设备：这个 SSID 固定不声明 802.11k／v／r（rc 的 ralink.c 写 dat 时处理） */
function wf_iot_default_name(main) {
	return (main || '').replace(/_IoT$/, '') + '_IoT';
}
function wf_guest_card() {
	var U = TW, on2 = NV.rt_g_on == '1', on5 = NV.wl_g_on == '1', has5 = wf_has5(), any = on2 || on5;
	/* 还没开过（或是原本访客网络的名称）就默认「家用名称＋_IoT」 */
	var name2 = on2 && NV.rt_g_ssid ? NV.rt_g_ssid : wf_iot_default_name(NV.rt_ssid);
	var name5 = on5 && NV.wl_g_ssid ? NV.wl_g_ssid : name2;
	var same = !has5 || name5 == name2;
	var psk = (NV.rt_g_auth != 'open' && NV.rt_g_psk) ? NV.rt_g_psk : (NV.rt_auth != 'open' ? NV.rt_psk : '');
	var lan = any ? NV.rt_g_iso != '1' : true, peer = any ? NV.rt_g_apiso != '1' : true;
	var sw = function (id, checked, text, extra) {
		return '<label class="tw-switch"><input type="checkbox" id="' + id + '"' + (checked ? ' checked' : '') + (extra || '') + '><span class="tw-track"></span>' + text + '</label>';
	};
	var b = sw('wf-g-on2', on2, '2.4G 打开 IoT 网络', ' onchange="wf_iot_sync()"');
	if (has5) b += sw('wf-g-on5', on5, '5G 也打开（大多数 IoT 只有 2.4G）', ' onchange="wf_iot_sync()"');
	b += '<div id="wf-g-form"' + (any ? '' : ' hidden') + ' style="display:flex;flex-direction:column;gap:14px">';
	b += '<div class="tw-fields"><div class="tw-field"><label for="wf-g-ssid">名称</label><input type="text" id="wf-g-ssid" maxlength="32" value="' + U.esc(name2) + '"></div>' +
		'<div class="tw-field"><label for="wf-g-psk">密码</label><div class="tw-pwd"><input type="password" id="wf-g-psk" maxlength="63" autocomplete="new-password" value="' + U.esc(psk) + '">' +
		'<button type="button" class="tw-btn tw-btn-sm" onclick="wf_peek(\'wf-g-psk\', this)">显示</button></div><div class="tw-help">默认跟家用网络相同，旧设备改连新名称时密码照旧。留空就是不用密码（不建议）。</div></div></div>';
	if (has5) {
		b += sw('wf-g-same', same, '2.4G 和 5G 用同一个名称', ' onchange="wf_iot_sync()"').replace('<label class="tw-switch">', '<label class="tw-switch"' + (on2 && on5 ? '' : ' hidden') + '>');
		b += '<div class="tw-field" id="wf-g-f5"' + (same || !on5 ? ' hidden' : '') + '><label for="wf-g-ssid5">5G 的名称</label><input type="text" id="wf-g-ssid5" maxlength="32" value="' + U.esc(same ? name2 + '_5G' : name5) + '"></div>';
	}
	b += sw('wf-g-lan', lan, '可以连到家里的设备（手机 App 控制、打印机、出单机）');
	b += '<div class="tw-help" style="margin-top:-8px">关闭时，IoT 设备只能上网，看不到家里的电脑、NAS 和摄影机；手机 App 要在家里直接控制的设备要打开。</div>';
	b += sw('wf-g-peer', peer, 'IoT 设备之间可以互相连接');
	b += '<div class="tw-help" style="margin-top:-8px">例如出单机和收银平板都连 IoT 网络时要打开。</div>';
	b += '<div class="tw-note">这个网络固定不声明 802.11k／v／r（快速漫游），看不懂这些新功能的旧设备也连得上。手机、电脑请连家用网络，才有漫游加速。</div>';
	b += '</div><div id="wf-g-err" class="tw-small" style="color:var(--bad)"></div><div class="tw-actions">' + U.button('应用', { primary: true, onclick: 'wf_guest_apply()' }) +
		U.button('每天开放时段、更多设置', { small: true, ghost: true, href: 'Advanced_WGuest2g_Content.asp' }) + '</div>';
	return U.card({ id: 'guest', title: 'IoT 网络', lead: '给智能家电、打印机、出单机等旧设备用的 Wi-Fi：名称加上 _IoT，不声明快速漫游功能', body: b });
}
function wf_iot_sync() {
	var U = TW, on5 = U.$('wf-g-on5'), same = U.$('wf-g-same');
	U.$('wf-g-form').hidden = !(U.$('wf-g-on2').checked || (on5 && on5.checked));
	if (same) {
		same.parentNode.hidden = !(on5 && on5.checked && U.$('wf-g-on2').checked);
		U.$('wf-g-f5').hidden = same.checked || !(on5 && on5.checked);
	}
}
function wf_guest_apply() {
	var U = TW, err = U.$('wf-g-err'), has5 = wf_has5();
	var on2 = U.$('wf-g-on2').checked, on5 = has5 && U.$('wf-g-on5').checked;
	var ssid = U.$('wf-g-ssid').value, psk = U.$('wf-g-psk').value;
	var same = !has5 || !on2 || U.$('wf-g-same').checked, ssid5 = same ? ssid : U.$('wf-g-ssid5').value;
	var iso = U.$('wf-g-lan').checked ? '0' : '1', apiso = U.$('wf-g-peer').checked ? '0' : '1';
	err.textContent = '';
	var names = [];
	if (on2 || (on5 && same)) names.push(ssid);
	if (on5 && !same) names.push(ssid5);
	for (var k = 0; k < names.length; k++) {
		if (!names[k].trim()) { err.textContent = '名称不能空白'; return; }
		if (wf_bytes(names[k]) > 32) { err.textContent = '名称太长'; return; }
		if (names[k] == NV.rt_ssid || names[k] == NV.wl_ssid) { err.textContent = '名称不能跟家用网络一样'; return; }
	}
	if ((on2 || on5) && psk && (psk.length < 8 || psk.length > 63)) { err.textContent = '密码要 8～63 个字符'; return; }
	var f = {}, sid = 'WLANConfig11b;';
	var fill = function (p, on, name) {
		f[p + '_guest_enable'] = on ? '1' : '0';
		if (!on) return;
		f[p + '_guest_ssid'] = name; f[p + '_guest_lan_isolate'] = iso; f[p + '_guest_ap_isolate'] = apiso;
		if (psk) { f[p + '_guest_auth_mode'] = 'psk'; f[p + '_guest_wpa_mode'] = '2'; f[p + '_guest_crypto'] = 'aes'; f[p + '_guest_wpa_psk'] = psk; }
		else f[p + '_guest_auth_mode'] = 'open';
	};
	fill('rt', on2, ssid);
	if (has5) { sid += 'WLANConfig11a;'; fill('wl', on5, ssid5); }
	var any = on2 || on5;
	U.apply({ sid: sid, fields: f, title: any ? '应用 IoT 网络？' : '关闭 IoT 网络？',
		impacts: ['Wi-Fi 重新启动约 10 秒，所有 Wi-Fi 设备会短暂断线'].concat(any ? (psk ? [] : ['没有设密码：附近任何人都能连上 IoT 网络（建议设置密码）']).concat(['原本连家用网络的旧设备要改连「' + names.join('」「') + '」']) : ['正在用 IoT 网络的设备会断线']) });
}

/* ---------- 频道与干扰 ---------- */
function wf_hint(band, c) {
	c = parseInt(c, 10);
	if (band == '5') {
		if (c == 0) return '自动选频只会选免 DFS 的常规频道（36–48、149–165）。';
		if ((c >= 52 && c <= 64) || (c >= 100 && c <= 140)) return 'DFS 频段（52–64、100–140）：当地法规通常要求雷达检测并限制功率，本固件没有启用雷达检测，可能不符合当地无线电管理规定，请自行评估。';
		if (c >= 169) return '不在当前监管域开放的频段内。';
		return '当前监管域常规频道，免雷达检测。';
	}
	if (c == 0) return '自动选频只会选 1–11。';
	if (c >= 12) return '当地允许使用，但部分美规设备扫不到 12、13 频道。';
	return c == 1 || c == 6 || c == 11 ? '当地可用频道；1、6、11 互不重叠，最推荐。' : '当地可用频道；建议用 1、6、11（互不重叠）。';
}
function wf_channel_render() {
	var U = TW, r = WF.api, h = '';
	var bands = [['2.4', '2.4 GHz', NV.rt_channel, NV.rt_radio]];
	if (wf_has5()) bands.push(['5', '5 GHz', NV.wl_channel, NV.wl_radio]);
	var apiBands = {};
	if (r && r.bands) r.bands.forEach(function (b) { apiBands[b.id] = b; });
	h += '<div class="tw-grid-2">';
	bands.forEach(function (bd) {
		var id = bd[0], ab = apiBands[id], cur = bd[2];
		var x = '<div class="tw-field"><div class="tw-inline"><b>' + bd[1] + '</b>' + (bd[3] == '1' ? U.chip('ok', '打开') : U.chip('off', '关闭')) +
			(ab && ab.busy_pct != null ? U.chip(ab.busy_pct > 70 ? 'bad' : ab.busy_pct > 50 ? 'warn' : 'ok', '空中忙碌 ' + ab.busy_pct + ' %') : '') + '</div>';
		x += '<label for="wf-ch-' + id.replace('.', '') + '" class="tw-small tw-muted">频道' + (ab ? '（目前 ' + ab.channel + '）' : '') + '</label>' +
			'<select id="wf-ch-' + id.replace('.', '') + '" onchange="TW.$(\'wf-hint-' + id.replace('.', '') + '\').textContent=wf_hint(\'' + id + '\', this.value)">' +
			WF_CH[id].map(function (c) { return '<option value="' + c + '"' + (String(c) == String(cur) ? ' selected' : '') + '>' + (c ? c : '自动') + '</option>'; }).join('') + '</select>' +
			'<div class="tw-help" id="wf-hint-' + id.replace('.', '') + '">' + wf_hint(id, cur) + '</div>';
		if (ab && ab.acs_last) x += '<div class="tw-small tw-muted">上次自动选频（' + U.fmtTime(ab.acs_last.ts) + '）：' + U.esc(ab.acs_last.reason) + '</div>';
		x += '<div id="wf-nb-' + id.replace('.', '') + '">' + wf_neighbors(id, ab) + '</div></div>';
		h += x;
	});
	h += '</div>';
	h += '<label class="tw-switch"><input type="checkbox" id="wf-acs"' + (NV.acs_daily == '1' ? ' checked' : '') + '><span class="tw-track"></span>每天 ' +
		'<select id="wf-acs-h" aria-label="几点" style="width:auto;min-height:32px">' + Array.apply(null, Array(24)).map(function (_, i) { return '<option value="' + i + '"' + (String(i) == String(NV.acs_hour || '4') ? ' selected' : '') + '>' + i + ' 点</option>'; }).join('') +
		'</select> 自动挑最空的频道</label><div class="tw-help" style="margin-top:-8px">只在频道设成「自动」时有效；换频道时 Wi-Fi 会中断约 10 秒，所以挑半夜。</div>';
	h += '<div class="tw-actions">' + U.button('应用频道设置', { primary: true, onclick: 'wf_channel_apply()' }) + '<span class="tw-cost">换频道的频段，设备会重新连接约 10 秒</span></div>';
	U.set('wf-channel', h);
}
function wf_neighbors(id, ab) {
	var U = TW, s = WF.scan[id];
	if (ab && ab.neighbors) return wf_nb_chart(id, ab.neighbors.by_channel, ab.neighbors.strongest, ab.channel, '邻近 AP（每 30 秒更新）');
	if (s && s.loading) return U.stateBox('loading', '扫描中，约 5 秒…');
	if (s && s.broken) return U.stateBox('unavailable', '扫描结果的格式读不懂（驱动回报的格式跟预期不同），请重新扫描一次');
	if (s && s.list) {
		var by = {};
		s.list.forEach(function (a) { by[a.ch] = (by[a.ch] || 0) + 1; });
		var strongest = s.list.slice().sort(function (a, b) { return b.sig - a.sig; }).slice(0, 3).map(function (a) { return { ssid: a.ssid, channel: a.ch, signal_pct: a.sig }; });
		return wf_nb_chart(id, by, strongest, id == '5' ? NV.wl_channel : NV.rt_channel, '刚刚扫描的结果（' + s.list.length + ' 个 AP）');
	}
	return '<div class="tw-actions">' + U.button('扫描附近的 Wi-Fi', { small: true, icon: 'search', onclick: "wf_scan('" + id + "')" }) + '<span class="tw-cost">约 5 秒，扫描时这个频段可能短暂变慢</span></div>';
}
function wf_nb_chart(id, by, strongest, cur, title) {
	var U = TW, chs = id == '5' ? [36, 40, 44, 48, 149, 153, 157, 161, 165] : [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13];
	Object.keys(by || {}).forEach(function (c) { c = parseInt(c, 10); if (chs.indexOf(c) < 0) chs.push(c); });
	chs.sort(function (a, b) { return a - b; });
	var max = 1;
	chs.forEach(function (c) { max = Math.max(max, by[c] || 0); });
	var bars = chs.map(function (c) {
		var n = by[c] || 0, isCur = String(c) == String(cur);
		var hgt = Math.max(3, n / max * 80);
		return '<div style="display:flex;flex-direction:column;align-items:center;justify-content:flex-end;gap:2px;min-width:0"><span class="tw-num" style="font-size:11px;color:var(--muted)">' + n + '</span>' +
			'<div style="width:100%;height:' + hgt + 'px;border-radius:3px 3px 0 0;background:' + (isCur ? 'var(--accent)' : 'var(--line-strong)') + '"></div>' +
			'<span class="tw-num" style="font-size:11px;' + (isCur ? 'color:var(--accent);font-weight:600' : 'color:var(--muted)') + '">' + c + '</span></div>';
	}).join('');
	var desc = chs.map(function (c) { return '频道 ' + c + ' 有 ' + (by[c] || 0) + ' 个'; }).join('，');
	var h = '<div class="tw-small tw-muted">' + U.esc(title) + '；蓝色是目前频道</div><div role="img" aria-label="' + U.esc(desc) + '" style="display:grid;grid-template-columns:repeat(' + chs.length + ',minmax(0,1fr));gap:4px;align-items:end;height:112px">' + bars + '</div>';
	if (strongest && strongest.length) h += '<div class="tw-small tw-muted">最强的邻居：' + strongest.map(function (a) {
		return U.esc(a.ssid || '（隐藏）') + '（频道 ' + a.channel + (a.rssi_dbm != null ? '，' + a.rssi_dbm + ' dBm' : a.signal_pct != null ? '，信号 ' + a.signal_pct + ' %' : '') + '）';
	}).join('、') + '</div>';
	return h;
}
function wf_scan(id) {
	WF.scan[id] = { loading: true };
	TW.set('wf-nb-' + id.replace('.', ''), wf_neighbors(id));
	fetch(id == '5' ? '/wds_aplist.asp' : '/wds_aplist_2g.asp', { cache: 'no-store', credentials: 'same-origin' }).then(function (r) { return r.text(); }).then(function (t) {
		var list;
		try { list = (new Function(t + ';return typeof wds_aplist != "undefined" ? wds_aplist : [];'))(); }
		catch (e) { list = null; }
		/* 实机 D3：ralink.c 用固定字段宽度解析驱动的扫描表，格式不合时会输出坏掉的数据（字符串里有换行、字段错位） */
		var ok = list && list.every(function (a) { return /^\d{1,3}$/.test(String(a[2]).trim()) && /^[0-9A-F:]{17}$/i.test(String(a[1]).trim()); });
		if (!ok) { WF.scan[id] = { broken: true }; return; }
		WF.scan[id] = { list: list.map(function (a) {
			var s = a[0]; try { s = decodeURIComponent(a[0]); } catch (e) {}
			return { ssid: s, ch: parseInt(a[2], 10), sig: parseInt(a[3], 10) };
		}).filter(function (a) { return a.ch > 0; }) };
	}, function () { WF.scan[id] = null; TW.toast('扫描失败', 'bad'); }).then(function () {
		TW.set('wf-nb-' + id.replace('.', ''), wf_neighbors(id));
	});
}
function wf_channel_apply() {
	var U = TW, f = {}, sid = '', imp = [];
	var c2 = U.$('wf-ch-24').value, c5 = U.$('wf-ch-5') ? U.$('wf-ch-5').value : null;
	var acs = U.$('wf-acs').checked ? '1' : '0', hr = U.$('wf-acs-h').value;
	if (c2 != NV.rt_channel || acs != NV.acs_daily || hr != NV.acs_hour) { sid += 'WLANConfig11b;'; f.rt_channel = c2; f.tw_acs_daily = acs; f.tw_acs_hour = hr; }
	if (c2 != NV.rt_channel) imp.push('2.4 GHz 换到' + (c2 == '0' ? '自动选频' : '频道 ' + c2) + '，2.4 GHz 设备会重新连接约 10 秒');
	if (c5 != null && c5 != NV.wl_channel) { sid += 'WLANConfig11a;'; f.wl_channel = c5; f.tw_acs_daily = acs; f.tw_acs_hour = hr; imp.push('5 GHz 换到' + (c5 == '0' ? '自动选频' : '频道 ' + c5) + '，5 GHz 设备会重新连接约 10 秒'); }
	if (acs != NV.acs_daily || hr != NV.acs_hour) imp.push(acs == '1' ? '每天 ' + hr + ' 点自动重选频道' : '关闭每日自动选频');
	if (!sid) { U.toast('没有变更'); return; }
	U.apply({ sid: sid, fields: f, title: '应用频道设置？', impacts: imp });
}

/* ---------- 多台 AP 与漫游 ---------- */
function wf_ft_apply(el) {
	var on = el.checked, f = { rt_HT_80211R: on ? '1' : '0' }, sid = 'WLANConfig11b;';
	if (wf_has5()) { f.wl_HT_80211R = on ? '1' : '0'; sid += 'WLANConfig11a;'; }
	TW.apply({ sid: sid, fields: f, title: on ? '打开快速漫游（802.11r）？' : '关闭快速漫游（802.11r）？',
		impacts: ['Wi-Fi 重新启动约 10 秒，所有 Wi-Fi 设备会短暂断线'].concat(on ? ['旧设备连不上时，请改连 IoT 网络（Wi-Fi 页「IoT 网络」）'] : []) })
		.then(function (ok) { if (!ok) el.checked = !on; });
}
function wf_roam_mode(v) {
	if (v == (NV.roam_on || '0')) return;
	var f = { tw_roam_enable: v };
	TW.apply({ sid: wf_has5() ? 'WLANConfig11a;' : 'WLANConfig11b;', fields: f,
		title: { '0': '关闭漫游中控？', '1': '改成观察模式？', '2': '改成建议模式？' }[v],
		impacts: v == '2' ? ['不会重新启动 Wi-Fi；约 30 秒内生效', '支持 11k／11v 的手机会收到「换到比较好的 AP／频段」的建议，手机可以不理会', '建议与结果都记在「查看漫游纪录」'] :
			['不会重新启动 Wi-Fi；约 30 秒内生效'] });
}
function wf_roam_render(r) {
	var U = TW, h = '';
	if (r && r.available !== false && !r.warming_up && r.aps) {
		h += U.table({ cols: [{ key: 'ap', label: 'AP', cls: 'tw-cell-main' }, { key: 'ip', label: 'IP' }, { key: 'st', label: '状态' }, { key: 'n', label: '设备（2.4G／5G）' }],
			rows: r.aps.map(function (a) {
				return { ap: '<b>' + U.esc(a.name) + '</b>' + (a.self ? ' ' + U.chip('info', '这台') : '') + '<span class="tw-dev-sub">' + U.esc(a.model || '') + '</span>',
					ip: '<span class="tw-num">' + U.esc(a.ip) + '</span>', st: '<span class="tw-inline">' + (a.online ? U.chip('ok', '在线') : U.chip('bad', '脱机')) + (a.steer_capable ? U.chip('info', '11v') : '') + (a.ft ? U.chip('info', '11r') : '') + '</span>',
					n: a.clients_24 + ' / ' + a.clients_5 };
			}) });
		if (r.stats) {
			var st = r.stats;
			h += '<div class="tw-help">' + (r.mode == 'steer' ? '建议模式' : '观察模式') + '｜开机以来：问 ' + st.ask + ' 次、收到回报 ' + st.report + ' 次、建议 ' + st.suggest + ' 次、换过去 ' + st.moved +
				' 次（回 5G ' + st.back5 + ' 次）、不理会 ' + st.ignored + ' 次；这一小时 ' + st.hour + '／' + st.hour_max + ' 次' + (r.driver && r.driver.name ? '｜驱动 ' + U.esc(r.driver.name) : '') + '</div>';
		}
		if (r.clients && r.clients.length) {
			var cap = function (x) { return x > 0 ? '✓' : x == 0 ? '✗' : '?'; };
			var stx = { pending: U.chip('info', '等建议结果'), backoff: U.chip('warn', '退避中'), stopped: U.chip('unknown', '不再建议') };
			h += '<details><summary class="tw-small">连在这台的设备（' + r.clients.length + ' 台）</summary>' + U.table({ cols: [{ key: 'd', label: '设备', cls: 'tw-cell-main' }, { key: 'b', label: '频段' }, { key: 's', label: '信号' }, { key: 'kv', label: '11k／11v' }, { key: 'st', label: '状态' }],
				rows: r.clients.map(function (c) {
					return { d: U.esc(c.name), b: '<span class="tw-inline">' + (c.band == 5 ? '5G' : '2.4G') + (c.band == 2 && c.seen5 ? '<span class="tw-dev-sub">24 小时内连过 5G</span>' : '') + '</span>',
						s: '<span class="tw-inline"><span class="tw-num">' + c.rssi + ' dBm</span>' + (c.psm ? '<span class="tw-dev-sub">省电中</span>' : '') + '</span>',
						kv: cap(c.k) + '／' + cap(c.v), st: (stx[c.state] || '') + (c.suggested ? ' <span class="tw-dev-sub">建议 ' + c.suggested + ' 次、换过去 ' + c.moved + ' 次</span>' : '') };
				}) }) + '</details>';
		}
		(r.advice || []).forEach(function (a) { h += '<div class="tw-note tw-s-' + (a.level || 'warn') + '"><b>' + U.esc(a.title) + '</b><br>' + U.esc(a.detail) + '</div>'; });
		h += '<h3 class="tw-small tw-muted" style="margin-top:4px">最近的漫游</h3>' + U.timeline((r.events || []).map(function (e) {
			return { ts: e.ts, type: 'roam', level: e.type == 'sticky' ? 'warn' : 'ok', device: e.name,
				text: e.type == 'sticky' ? e.name + ' 停在比较远的 ' + e.to + '（' + e.rssi_to + ' dBm）' :
					e.type == 'band' ? e.name + ' 换频段 ' + e.from + ' → ' + e.to + '（' + e.rssi_from + ' → ' + e.rssi_to + ' dBm）' :
					e.name + ' 从 ' + e.from + ' 换到 ' + e.to + '（' + e.rssi_from + ' → ' + e.rssi_to + ' dBm）' };
		}), '最近没有漫游');
		h += '<div class="tw-actions"><button type="button" class="tw-btn tw-btn-sm" onclick="tw_roam_show(this)">查看完整纪录</button></div>' +
			'<pre id="tw_roam_out" style="display:none;white-space:pre-wrap;background:var(--surface-2);color:var(--text);border:0;border-radius:8px;padding:12px;font-size:12.5px"></pre>';
	} else {
		var why = r && r.warming_up ? '数据收集中（漫游中控刚启动）' : r && r.reason == 'disabled' ? '漫游中控已关闭' : '这台的固件还没有漫游数据';
		h += '<div class="tw-inline">' + U.dot(NV.roam_on == '2' ? 'ok' : NV.roam_on == '1' ? 'info' : 'off') + '<b>漫游中控：' +
			(NV.roam_on == '2' ? '建议模式（11k 问设备、11v 建议换，不踢人）' : NV.roam_on == '1' ? '观察模式（只记录，不引导）' : '关闭') + '</b></div>';
		h += '<div class="tw-partial">' + U.icon('info', 14) + '<span>' + why + '。现在可以先看文本纪录：</span></div>';
		h += '<div class="tw-actions"><button type="button" class="tw-btn tw-btn-sm" onclick="tw_roam_show(this)">查看漫游纪录</button></div>' +
			'<pre id="tw_roam_out" style="display:none;white-space:pre-wrap;background:var(--surface-2);color:var(--text);border:0;border-radius:8px;padding:12px;font-size:12.5px"></pre>';
	}
	var m = NV.roam_on == '2' ? '2' : NV.roam_on == '1' ? '1' : '0';
	h += '<hr class="tw-sep"><div class="tw-field"><span class="tw-field-label">引导设备换到比较好的 AP 或频段</span><div class="tw-seg" role="group" aria-label="漫游模式">' +
		['0', '1', '2'].map(function (v) {
			return '<button type="button" aria-pressed="' + (m == v) + '" onclick="wf_roam_mode(\'' + v + '\')">' + { '0': '关闭', '1': '观察', '2': '建议（11k＋11v）' }[v] + '</button>';
		}).join('') + '</div>' +
		'<div class="tw-help">「建议」会用 11k 请手机量附近的 AP，明显比较好时用 11v 建议它换过去（也包括暂时掉到 2.4G、回来后建议回 5G）。' +
		'<b>永远不踢人</b>：手机不理会就退避，不支持 11k／11v 的设备完全不碰；每台设备每天最多 6 次，每台 AP 每小时超过 12 次会自动退回观察。' +
		'2.4G 与 5G 要同名同密码才有效。IoT 网络不参与。弱信号门槛在 <a href="Advanced_Wireless_Content.asp">原始 5 GHz 设置页</a>。</div></div>';
	var ft = NV.rt_ft == '1' || (wf_has5() && NV.wl_ft == '1');
	h += '<div class="tw-field"><label class="tw-switch"><input type="checkbox" id="wf-ft"' + (ft ? ' checked' : '') + ' onchange="wf_ft_apply(this)"><span class="tw-track"></span>快速漫游（802.11r）</label>' +
		'<div class="tw-help">换 AP 或换频段时省掉重新验证，通话、视频比较不会卡一下。家里每台 padavan 同名同密码时自动在同一个漫游群组。' +
		'少数旧设备（智能家电、打印机、出单机）看到 802.11r 会连不上：请让它们改连 <b>IoT 网络</b>（不声明 802.11k/v/r）。切换会重新启动 Wi-Fi。</div></div>';
	U.set('wf-roam', h);
}
