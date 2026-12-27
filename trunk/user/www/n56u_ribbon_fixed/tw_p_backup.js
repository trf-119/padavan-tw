/*
 * padavan-tw：断线自动处理（docs/WAN-BACKUP.md）：依序修网络线（重新连接、重开 ONU、重开路由器），背后一直监控网络线恢复了没、一直找手机热点
 * 放在「互联网」页的「网络线断了怎幺办」。判断与动作都在 rc 的 tw_wanbk.c。
 * 状态与名单从 /tw_api.asp?q=wanbk 读，修改用 POST /tw_bk_api.cgi；密码只写不读，页面拿不到已存的密码。
 */
var BK = { r: null, scan: null };
var BK_MAX = 8;

function bk_min(s) { return s < 60 ? '不到 1 分钟' : Math.floor(s / 60) + ' 分钟'; }
function bk_busy() { return BK.r && BK.r.on && /^(search|up|back|verify)$/.test(BK.r.state); }

function bk_load() { return TW.api('wanbk').then(function (r) { BK.r = r; bk_draw(); in_status(); }); }

/* 页面最上面的结论：备用动作中才盖过原本的「正在用网络在线网」 */
function bk_now() {
	var U = TW, r = BK.r, h;
	if (!bk_busy()) return '';
	if (r.state == 'up') h = U.conclusion({ state: 'warn', title: '网络线断了，正在用「' + r.cur + '」的网络', sub: '已经用了 ' + bk_min(r.used_s) + '。网络线恢复后' + (r.hold_min < 0 ? '由你决定什幺时候切回' : '会自动切回') });
	else if (r.state == 'verify') h = U.conclusion({ state: 'warn', title: '网络线好了，正在切回', sub: '通常半分钟内完成。不通的话会退回「' + r.cur + '」' });
	else if (r.state == 'back') h = U.conclusion({ state: 'ok', title: '网络线好了，目前仍用「' + r.cur + '」', sub: r.back_s < 0 ? '你设置成不自动切回，准备好再按「现在就切回」' : r.back_s > 0 ? '约 ' + Math.ceil(r.back_s / 60) + ' 分钟后切回，切换时网络会断一下' : '马上切回，切换时网络会断一下' });
	else if (!r.sw.phone) h = U.conclusion({ state: 'bad', title: '网络线断了，正在自动处理', sub: '没有开手机备用，要等网络线恢复' });
	else h = U.conclusion({ state: 'bad', title: '网络线断了，正在抢修，也在找手机热点', sub: '会一直找到接上或网络线恢复为止。现在打开手机热点也来得及，通常 1～2 分钟会接上' });
	return h + bk_steps(r);
}
var BK_STEP = { redial: '重新连接', port: '重开网络孔', onu: '重开 ONU', reboot: '重开路由器' };
/* 三件事同时进行：修一次做一件；监控、找手机一直不停 */
function bk_steps(r) {
	var U = TW, back = r.state == 'back' || r.state == 'verify', up = r.state == 'up' || back, s = [
		[back ? 'ok' : 'bad', '修网络线', back ? '修好了' : r.wire.why, back ? '' : '断线 ' + bk_min(r.wire.down_s),
			(r.wire.steps || []).map(function (x) { return U.chip({ fail: 'off', run: 'info', ok: 'ok' }[x[1]], BK_STEP[x[0]] + { fail: '：没用', run: '：进行中', ok: '：有效' }[x[1]]); }).join('')],
		[back ? 'ok' : 'run', '监控恢复', back ? '背景测试过，可以上网' : r.wire.probe, back || !r.wire.next_s ? '' : r.wire.next_s + ' 秒后再看', '']];
	if (r.sw.phone) s.push([up ? 'ok' : 'run', '找手机', up ? '接上「' + r.cur + '」，' + (r.band == 5 ? '5G' : '2.4G') + '，信号' + U.signal(r.rssi).label : '还没看到：' + r.list.map(function (a) { return a.ssid; }).join('、'), up ? '' : r.tries ? '找过 ' + r.tries + ' 次' : r.phone_min + ' 分钟后开始', '']);
	s.push([up ? 'ok' : 'wait', '连着的设备', up ? '可以上网' : '等网络线或手机，哪个先通就用哪个', '', '']);
	return '<ul class="tw-bk-steps">' + s.map(function (x) {
		return '<li class="tw-bk-' + x[0] + '"><span class="tw-bk-ico">' + U.icon({ ok: 'check', bad: 'x', run: 'search', wait: 'clock' }[x[0]], 16) + '</span><div><b>' + x[1] + '</b><span>' + U.esc(x[2]) + '</span>' + (x[4] ? '<p>' + x[4] + '</p>' : '') + '</div><small>' + U.esc(x[3]) + '</small></li>'; }).join('') + '</ul>' +
		(r.state == 'back' ? '<div class="tw-actions">' + U.button('现在就切回', { small: true, icon: 'link', onclick: "bk_do('wire')" }) + '</div>' : '');
}

function bk_card() {
	return TW.card({ id: 'backup', title: '网络线断了怎幺办', bodyId: 'bk-body', body: '' });
}
function bk_sel(id, v, l, js) {
	return '<select id="' + id + '"' + (js ? ' onchange="' + js + '"' : '') + '>' + l.map(function (o) { return '<option value="' + o[0] + '"' + (v == o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>';
}
/* 一个可以单独开关的步骤 */
function bk_sec(k, title, when, desc, more) {
	var r = BK.r;
	return '<li><div class="tw-bk-h"><label class="tw-switch"><input type="checkbox"' + (r.sw[k] ? ' checked' : '') + ' onchange="bk_sw(\'' + k + '\',this.checked)"><span class="tw-track"></span>' + title + '</label><small>' + when + '</small></div><p>' + desc + '</p>' + (r.sw[k] && more ? more : '') + '</li>';
}
function bk_phones(r) {
	var U = TW, n = r.list.length, h;
	h = '<ul class="tw-bk-list">' + r.list.map(function (a, i) {
		var cur = (r.state == 'up' || r.state == 'back') && r.cur == a.ssid;
		return '<li' + (cur ? ' class="on"' : '') + '><span class="tw-bk-phone">' + U.icon('phone', 20) + '</span><div class="tw-bk-n"><b>' + U.esc(a.ssid) + '</b>' + (cur ? U.chip('info', '使用中') : r.testing == i + 1 ? U.chip('info', '试连中') : /^(join|noinet|subnet)$/.test(a.test) ? U.chip('bad', '不能用') : '') +
			'<span>' + (r.testing == i + 1 ? '约 1 分钟，先别关热点' : a.test == 'join' ? '找得到但接不上，密码不对或信号太弱' : a.test == 'noinet' ? '接得上，但手机没有网络' : a.test == 'subnet' ? '手机的网段跟这台路由器一样，请换一支或改局域网 IP' : a.test == 'none' ? '刚才没找到，确认热点有打开、名称一样' : a.test == 'ok' ? '试连成功过' + (a.last_ts ? ' · 上次备用 ' + U.fmtTime(a.last_ts, true) : '') : '还没试连过，建议先试一次') + '</span></div>' +
			'<div class="tw-bk-act">' + (i && !bk_busy() ? '<button type="button" class="tw-btn tw-btn-sm tw-btn-ghost" onclick="bk_up(' + i + ')" title="往前移，先找这一支">优先</button>' : '') +
			(bk_busy() ? '' : U.button('试连', { small: true, disabled: !!r.testing, onclick: 'bk_test(' + i + ')' })) + U.button('修改', { small: true, onclick: 'bk_edit(' + i + ')' }) + '</div></li>'; }).join('') + '</ul>' +
		'<div class="tw-actions">' + U.button('添加手机热点', { icon: 'plus', small: true, disabled: n >= BK_MAX, onclick: 'bk_edit(-1)' }) + (n > 1 ? '<span class="tw-small tw-muted">同时找到好几支时，先用排在前面的</span>' : '') + '</div>' +
		'<div class="tw-field"><label for="bk-hold">网络线恢复后</label>' + bk_sel('bk-hold', r.hold_min, [[0, '立刻切回（建议）'], [5, '手机至少用满 5 分钟再切回'], [-1, '不自动切回，我自己按']], "BK.r.hold_min=+this.value;bk_do('hold',{min:this.value})") + '<div class="tw-help">切回前会先在背景测试，连续两次都能上网才切，约 10 秒。切回后不通会退回手机</div></div>' +
		'<div class="tw-note tw-s-info"><b>断线时你只要做一件事：打开手机热点。</b><br>iPhone 要先打开「最大化兼容性」，并停在个人热点的画面等它接上。在门外能不能接上，先站在那里按「试连」确认。</div>';
	return h;
}
var BK_PLUG = { shelly: 'Shelly', tasmota: 'Tasmota', ha: 'Home Assistant' };
function bk_plug(r) {
	var U = TW, o = r.onu;
	return '<ul class="tw-bk-list"><li><span class="tw-bk-phone">' + U.icon('power', 20) + '</span><div class="tw-bk-n"><b>' + (BK_PLUG[o.kind] || '') + '</b><span>' + U.esc(o.host) + ' · ' + (o.test == 'run' ? '测试中，正在关掉插座' : o.test == 'nolink' ? '插座有动作，但网络孔的信号没有断，请确认 ONU 真的接在这颗' : '测试成功过') + (o.last_ts ? ' · 上次重开 ' + U.fmtTime(o.last_ts, true) : '') + '</span></div><div class="tw-bk-act">' +
		(bk_busy() ? '' : U.button('测试', { small: true, onclick: 'bk_onutest()' })) + U.button('修改', { small: true, onclick: 'bk_onu()' }) + '</div></li></ul>';
}
function bk_draw() {
	var U = TW, r = BK.r, h, o;
	if (!U.$('bk-body')) return;
	if ((h = U.guard(r, { unavailable: '这版固件还没有断线自动处理' }))) return U.set('bk-body', h);
	o = r.onu;
	h = '<label class="tw-switch"><input type="checkbox" id="bk-on"' + (r.on ? ' checked' : '') + ' onchange="bk_toggle(this.checked)"><span class="tw-track"></span>断线自动处理</label>' +
		'<p class="tw-lead">确认断线后，路由器依序修网络线，背后同时监控恢复了没、也找手机，哪个先通就用哪个。平常有网络时不动作，也不搜索 Wi-Fi。</p>';
	if (r.on && r.na) h += '<div class="tw-note tw-s-info">现在不是用网络在线网，所以先不动作。换回网络线后会自动开始。</div>';
	if (r.on && r.sw.phone && ul_alloff()) h += ul_offbox('断线时接不上手机热点');
	if (r.on) h += '<h4 class="tw-bk-t">修网络线<small>一次做一件，没好才换下一个</small></h4><ul class="tw-bk-sec">' +
		bk_sec('wire', '重新连接', '马上', '先挂断重拨，1 分钟没好再把网络孔关掉重开。') +
		bk_sec('onu', '重开 ONU', o.after + ' 分钟后', o.ok ? '用智能插座关 ' + o.off + ' 秒再打开，最多等 ' + o.wait + ' 分钟开机。一次断线最多 ' + o.max + ' 次。' : '要有 Shelly、Tasmota 插座或 Home Assistant，让 ONU 接在上面。打开后先设置。', o.ok || o.test == 'run' ? bk_plug(r) : '') +
		(!o.ok && o.host && (o.test == 'run' || o.test == 'fail') ? '<li><div class="tw-note ' + (o.test == 'run' ? 'tw-s-info">正在测试插座，约 20 秒' : 'tw-s-bad">上次测试失败：控制不到插座。' + U.button('重新设置', { small: true, onclick: 'bk_onu()' })) + '</div></li>' : '') +
		bk_sec('reboot', '重开路由器', '最后才用', '一次断线只做 1 次。店里 Wi-Fi 会断 1～2 分钟，已接上手机就不做。') +
		'</ul><h4 class="tw-bk-t">背后一直做<small>不管修到哪一步都不停</small></h4><ul class="tw-bk-sec">' +
		'<li><div class="tw-bk-h"><b>监控网络线恢复了没</b><small>每 30 秒</small></div><p>PPPoE、自动取得 IP 都在背景测，不影响手机的网络。一恢复就停止后面的修复。</p></li>' +
		bk_sec('phone', '改用手机热点', r.phone_min ? r.phone_min + ' 分钟后' : '马上', r.list.length ? '约每 40 秒找一次，直到接上或网络线恢复。' : '先登记一支手机，断线时打开热点就会接上。', r.list.length ? bk_phones(r) : '') + '</ul>';
	U.set('bk-body', h);
}
function bk_sw(k, on) {
	var r = BK.r;
	if (on && k == 'phone' && !r.list.length) { bk_draw(); return bk_edit(-1); }
	if (k == 'onu' && r.onu.test == 'run') return bk_draw();
	if (on && k == 'onu' && !r.onu.ok) { bk_draw(); return bk_onu(); }
	r.sw[k] = on; bk_draw(); bk_do('sw', { k: k, on: on ? 1 : 0 });
}

/* ---------- ONU 的插座 ---------- */
var BK_HA = 'reboot_onu:\n  sequence:\n    - service: switch.turn_off\n      target:\n        entity_id: switch.你的插座\n    - delay: "00:00:30"\n    - service: switch.turn_on\n      target:\n        entity_id: switch.你的插座';
function bk_onu() {
	var U = TW, o = BK.r.onu;
	U.dialog({ title: '重开 ONU 的插座', ok: '保存并测试', body:
		'<div class="tw-field"><label for="bk-kind">用什幺控制</label>' + bk_sel('bk-kind', o.kind || 'shelly', [['shelly', 'Shelly 插座'], ['tasmota', 'Tasmota 插座'], ['ha', 'Home Assistant（涂鸦、Matter 也走这里）']], 'bk_kind()') + '</div><div id="bk-kf"></div>' +
		'<div class="tw-field"><label for="bk-after">断线多久后重开</label>' + bk_sel('bk-after', o.after, [[3, '3 分钟'], [5, '5 分钟（建议）'], [10, '10 分钟'], [30, '30 分钟']]) + '</div>' +
		'<div class="tw-field"><label for="bk-max">一次断线最多重开几次</label>' + bk_sel('bk-max', o.max, [[1, '1 次'], [2, '2 次'], [3, '3 次（建议）']]) + '</div>' +
		'<div class="tw-note tw-s-warn"><b>只有 ONU 接这颗插座。</b>路由器和 Home Assistant 主机不能接，不然会把自己关掉。</div><div id="bk-err" role="alert"></div>',
		onOk: function () { return bk_onusave(); } });
	bk_kind();
}
function bk_kind() {
	var U = TW, o = BK.r.onu, k = U.$('bk-kind').value, ha = k == 'ha', same = k == o.kind;
	U.set('bk-kf', '<div class="tw-field"><label for="bk-host">' + (ha ? 'Home Assistant 网址' : '插座 IP') + '</label><input type="text" id="bk-host" maxlength="63" value="' + U.esc(same ? o.host : '') + '" placeholder="' + (ha ? '例如：http://192.168.2.60:8123' : '例如：192.168.2.50') + '"><div class="tw-help">先到「设备」把它设成固定 IP</div></div>' +
		(ha ? '<div class="tw-field"><label for="bk-script">脚本名称</label><input type="text" id="bk-script" maxlength="63" value="' + U.esc(o.script || 'script.reboot_onu') + '"><details class="tw-help"><summary>没有脚本？贴这段到 scripts.yaml</summary><pre class="tw-bk-pre">' + U.esc(BK_HA) + '</pre></details></div>' : '') +
		'<div class="tw-field"><label for="bk-key">' + (ha ? '长期访问权杖' : '插座密码（没有就留空白）') + '</label><div class="tw-pwd"><input type="password" id="bk-key" maxlength="255" autocomplete="new-password"' + (same && o.key ? ' placeholder="不改就留空白"' : '') + '><button type="button" class="tw-btn tw-btn-sm" onclick="TW.reveal(\'bk-key\',this)">显示</button></div></div>');
}
function bk_onusave() {
	var U = TW, o = BK.r.onu, k = U.$('bk-kind').value, h = U.$('bk-host').value.replace(/^\s+|\s+$/g, ''), key = U.$('bk-key').value, sc = U.$('bk-script') ? U.$('bk-script').value : '', e = '';
	if (k == 'ha' ? !/^https?:\/\/[\w.-]+(:\d+)?\/?$/.test(h) : !/^\d{1,3}(\.\d{1,3}){3}$/.test(h)) e = k == 'ha' ? '网址要像 http://192.168.2.60:8123' : '请输入插座的 IP';
	else if (k == 'ha' && !/^script\.[a-z0-9_]+$/.test(sc)) e = '脚本名称要像 script.reboot_onu';
	else if (k == 'ha' && !key && !(k == o.kind && o.key)) e = '请粘贴访问权杖';
	U.set('bk-err', e ? '<div class="tw-note tw-s-bad">' + e + '</div>' : '');
	if (e) return false;
	bk_do('onu', { kind: k, host: h, key: key, script: sc, after: U.$('bk-after').value, max: U.$('bk-max').value }).then(function (ok) { if (ok) setTimeout(bk_onutest, 300); });
}
function bk_onutest() {
	TW.dialog({ title: '现在重开 ONU 测试？', body: '<p>会真的关掉 ONU 30 秒再打开，确认插座控制得到。测试成功才会打开这个步骤。</p>', impacts: ['网络会断几分钟，等 ONU 开机完成', 'ONU 上接的电话、电视盒也会一起断'], ok: '开始测试', onOk: function () { bk_do('onutest'); } });
}

/* ---------- 名单 ---------- */
function bk_do(act, o) {
	o = o || {}; o.act = act;
	var b = Object.keys(o).map(function (k) { return k + '=' + encodeURIComponent(o[k]); }).join('&');
	return fetch('/tw_bk_api.cgi', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-TW-Request': '1' }, body: b })
		.then(function (x) { return x.json(); }).catch(function () { return null; })
		.then(function (r) { var ok = !!(r && r.ok); if (!ok) TW.toast((r && r.msg) || '没有存成功，请再试一次', 'bad'); return bk_load().then(function () { return ok; }); });
}
function bk_toggle(on) { BK.r.on = on; bk_draw(); bk_do(on ? 'on' : 'off'); }
function bk_up(i) { var l = BK.r.list; l.splice(i - 1, 0, l.splice(i, 1)[0]); bk_draw(); bk_do('up', { i: i }); }
function bk_test(i) {
	var a = BK.r.list[i];
	TW.dialog({ title: '试连「' + a.ssid + '」？', body: '<p>先打开这支手机的热点。确认名称、密码和手机的网络，不会动到现在的网络线。</p>', impacts: ['2.4G Wi-Fi 会断一下，约 40 秒内自动恢复', '用掉手机一点点流量'], ok: '开始试连', onOk: function () { bk_do('test', { i: i }); } });
}
function bk_edit(i) {
	var U = TW, a = i < 0 ? { ssid: '' } : BK.r.list[i];
	BK.scan = null;
	U.dialog({ title: i < 0 ? '添加手机热点' : '修改「' + a.ssid + '」', ok: i < 0 ? '加入' : '保存',
		body: '<div class="tw-field"><label for="bk-ssid">热点名称（大小写、空格要一样）</label><input type="text" id="bk-ssid" maxlength="32" value="' + U.esc(a.ssid) + '" placeholder="例如：小明的 iPhone">' +
			'<div id="bk-near"><button type="button" class="tw-btn tw-btn-sm" onclick="bk_near()">' + U.icon('search', 16) + '<span>手机就在旁边，帮我找</span></button></div></div>' +
			'<div class="tw-field"><label for="bk-psk">热点密码</label><div class="tw-pwd"><input type="password" id="bk-psk" maxlength="63" autocomplete="new-password"' + (i < 0 ? '' : ' placeholder="不改就留空白"') + '><button type="button" class="tw-btn tw-btn-sm" onclick="TW.reveal(\'bk-psk\',this)">显示</button></div>' +
			'<div class="tw-help">在手机的「个人热点」或「行动热点」设置里看得到</div></div>' +
			(i < 0 ? '' : '<div>' + U.button('删除这支手机', { small: true, ghost: true, icon: 'x', onclick: 'bk_del(' + i + ')' }) + '</div>') + '<div id="bk-err" role="alert"></div>',
		onOk: function () { return bk_save(i); } });
}
function bk_near() {
	var U = TW;
	if (ul_alloff()) return U.set('bk-near', '<div class="tw-help">这台的 Wi-Fi 是关的，没办法搜索，请直接输入名称。</div>');
	U.set('bk-near', U.stateBox('loading', '搜索附近的 Wi-Fi，约 10 秒'));
	Promise.all([U.api('apscan', { b: 2 }), U.api('apscan', { b: 5 })]).then(function (rs) {
		var seen = {}, l = [];
		rs.forEach(function (r) { ((r && r.list) || []).forEach(function (a) { if (a.ssid && !a.bad && !seen[a.ssid]) { seen[a.ssid] = 1; l.push(a); } }); });
		l.sort(function (a, b) { return b.rssi - a.rssi; });
		BK.scan = l.slice(0, 6);
		U.set('bk-near', BK.scan.length ? '<div class="tw-bk-near">' + BK.scan.map(function (a, i) { return '<button type="button" class="tw-btn tw-btn-sm" onclick="TW.$(\'bk-ssid\').value=BK.scan[' + i + '].ssid;TW.$(\'bk-psk\').focus()">' + U.esc(a.ssid) + '</button>'; }).join('') + '</div>' : U.stateBox('error', '没找到，确认热点有打开'));
	});
}
function bk_save(i) {
	var U = TW, s = U.$('bk-ssid').value, p = U.$('bk-psk').value, e = '';
	if (!s) e = '请输入热点名称';
	else if (ul_bytes(s) > 32) e = '热点名称太长';
	else if (BK.r.list.some(function (a, k) { return k != i && a.ssid == s; })) e = '这个名称已经登记过了';
	else if (i < 0 && !p) e = '请输入热点密码';
	else if (p && (p.length < 8 || p.length > 63)) e = '密码要 8 到 63 个字';
	else if (/[^\x20-\x7e]/.test(p)) e = '密码只能用英文本母、数字与一般符号';
	U.set('bk-err', e ? '<div class="tw-note tw-s-bad">' + e + '</div>' : '');
	if (e) return false;
	bk_do(i < 0 ? 'add' : 'edit', { i: i, ssid: s, psk: p });
}
function bk_del(i) { TW.closeDialog(false); bk_do('del', { i: i }); }
