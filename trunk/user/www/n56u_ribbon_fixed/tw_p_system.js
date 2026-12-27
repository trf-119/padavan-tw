/* padavan-tw 系统：路由器本身（docs/HANDOFF-UI.md 5.5） */
var SY = { repo: 'candy999/padavan-tw' };
var SY_DAYS = ['日', '一', '二', '三', '四', '五', '六'];

function page_init() {
	var U = TW;
	var h = U.pageHead({ title: '系统', sub: U.esc(U.unent(NV.productid)) + ' · 固件 ' + U.esc(U.unent(NV.firmver)),
		actions: U.button('重开机', { icon: 'restart', onclick: 'TW.rebootRouter()' }) + U.button('注销', { icon: 'power', onclick: 'logout()' }) });
	h += '<div class="tw-grid-2">' + sy_fw_card() + sy_backup_card() + '</div>';
	h += sy_cpu_card();
	h += '<div class="tw-grid-2">' + sy_pwd_card() + sy_reboot_card() + '</div>';
	h += '<div class="tw-grid-2">' + sy_time_card() + sy_misc_card() + '</div>';
	if (NV.zram !== '') h += sy_mem_card();	// 4.4 版没有
	U.mount(h);
	sy_fw_show(null);
	sy_oc_init();
	U.api('router').then(function (r) {
		var e = U.$('sy-uptime');
		if (e && r && r.uptime_s != null) e.textContent = U.fmtUp(r.uptime_s);
	});
}

/* ---------- 固件更新 ---------- */
function sy_fw_card() {
	var U = TW;
	return U.card({ id: 'firmware', title: '固件更新', body: '<dl class="tw-kv"><dt>目前版本</dt><dd>' + U.esc(U.unent(NV.firmver)) + '</dd><dt>已运作</dt><dd id="sy-uptime">--</dd></dl>' +
		'<div id="sy-fw"></div><div class="tw-actions">' + U.button('检查更新', { icon: 'search', id: 'sy-fw-btn', onclick: 'sy_fw_check()' }) +
		U.button('选择文件更新', { icon: 'upload', href: 'tw_firmware.asp' }) + '</div>' +
		'<div class="tw-small tw-muted">「检查更新」由这个浏览器向 GitHub 查找，路由器本身不需要连外。更新前请先备份设置。</div>' });
}
function sy_fw_show(r) {
	var U = TW, h = '';
	if (!r) h = '';
	else if (r.loading) h = U.stateBox('loading', '正在向 GitHub 查找…');
	else if (r.error) h = U.stateBox('error', '无法连到 GitHub（' + r.error + '）。这台电脑要能上网才查得到。');
	else if (r.none) h = U.stateBox('empty', '还没有发布正式版本。测试版可以在 GitHub Actions 下载。') + '<div class="tw-actions">' + U.button('打开 GitHub', { small: true, href: 'https://github.com/' + SY.repo + '/actions' }) + '</div>';
	else {
		// 版本字符串是「内核版本-编号_提交」，没有发布日期：用发布文件名里的提交编号（-<7 码>.trx）判断是不是同一版
		var cur = U.unent(NV.firmver), tag = r.tag_name || '', m = /_([0-9a-f]{7})$/.exec(cur), sha = m && m[1];
		var same = !!tag && (cur.indexOf(tag.replace(/^v/, '')) >= 0 || !!sha && (r.assets || []).some(function (a) { return String(a.name || '').indexOf('-' + sha + '.trx') >= 0; }));
		// 测试版（GitHub Actions 编的）比最新正式版还新时不叫人「更新」回旧版（12/16 CR6608 刷 cc83912 后显示「有新版本」）
		if (!same && (r.ahead == 'ahead' || r.ahead == 'identical')) {
			U.set('sy-fw', U.conclusion({ state: 'ok', title: r.ahead == 'identical' ? '已经是最新版本' : '目前是测试版，比最新正式版还新',
				sub: U.esc('最新正式版：' + tag + (r.published_at ? ' · ' + r.published_at.slice(0, 10) : '')) }));
			return;
		}
		h = U.conclusion({ state: same ? 'ok' : 'warn', title: same ? '已经是最新版本' : '有新版本：' + tag, sub: U.esc((r.name || '') + (r.published_at ? ' · ' + r.published_at.slice(0, 10) : '')) });
		if (!same && r.body) h += '<details><summary class="tw-small">更新说明</summary><pre style="white-space:pre-wrap;background:var(--surface-2);color:var(--text);border:0;border-radius:8px;padding:12px;font-size:12.5px;max-height:240px;overflow:auto">' + U.esc(r.body) + '</pre></details>';
		if (!same) h += '<div class="tw-actions">' + U.button('下载新版本', { small: true, href: r.html_url }) + U.button('先备份设置', { small: true, href: 'Settings_' + U.unent(NV.productid) + '.CFG' }) + '</div>';
	}
	U.set('sy-fw', h);
}
function sy_fw_check() {
	var b = TW.$('sy-fw-btn'); b.disabled = true;
	sy_fw_show({ loading: true });
	TW.latestRelease(SY.repo).then(function (r) {
		// 目前的提交跟最新正式版比（GitHub compare：ahead／identical／behind／diverged）；查不到就照旧只比文件名
		var m = /_([0-9a-f]{7})$/.exec(TW.unent(NV.firmver)), tag = r && r.tag_name;
		if (!m || !tag) return r;
		return fetch('https://api.github.com/repos/' + SY.repo + '/compare/' + encodeURIComponent(tag) + '...' + m[1], { cache: 'no-store', credentials: 'omit' })
			.then(function (x) { return x.ok ? x.json() : null; }).then(function (c) { if (c && c.status) r.ahead = c.status; return r; }, function () { return r; });
	}).then(function (r) { b.disabled = false; sy_fw_show(r); }, function (e) { b.disabled = false; sy_fw_show({ error: e.message || '连接失败' }); });
}

/* ---------- 备份与还原 ---------- */
function sy_backup_card() {
	var U = TW;
	return U.card({ id: 'backup', title: '备份与还原', body: '<p class="tw-small">设置档包含 Wi-Fi 密码、PPPoE 账号密码等，请妥善保存。</p><div class="tw-actions">' +
		U.button('下载设置档', { primary: true, icon: 'download', href: 'Settings_' + U.unent(NV.productid) + '.CFG' }) + U.button('从设置档还原', { icon: 'upload', href: 'Advanced_SettingBackup_Content.asp' }) + '</div>' +
		'<div class="tw-small tw-muted">恢复原厂设置也在 <a href="Advanced_SettingBackup_Content.asp">备份与还原页</a>：会清除所有设置，Wi-Fi 与管理密码都会变回缺省。</div>' });
}

/* ---------- 管理密码 ---------- */
function sy_pwd_card() {
	var U = TW;
	var b = '<div class="tw-small">登录账号：<b>' + U.esc(U.unent(NV.http_user)) + '</b></div>' +
		'<div class="tw-field"><label for="sy-p1">新的管理密码</label><div class="tw-pwd"><input type="password" id="sy-p1" maxlength="64" autocomplete="new-password"></div></div>' +
		'<div class="tw-field"><label for="sy-p2">再输入一次</label><div class="tw-pwd"><input type="password" id="sy-p2" maxlength="64" autocomplete="new-password"></div>' +
		'<div class="tw-help">至少 8 个字符。这是登录这个后台与 SSH 的密码，不是 Wi-Fi 密码。</div></div><div id="sy-p-err" class="tw-small" style="color:var(--bad)"></div>' +
		'<div class="tw-actions">' + U.button('变更密码', { onclick: 'sy_pwd_apply()' }) + U.button('远程管理、SSH 等访问设置', { small: true, ghost: true, href: 'Advanced_Services_Content.asp' }) + '</div>';
	return U.card({ id: 'admin-pw', title: '管理密码', body: b });
}
function sy_pwd_apply() {
	var U = TW, a = U.$('sy-p1').value, b = U.$('sy-p2').value, err = U.$('sy-p-err');
	err.textContent = '';
	if (a.length < 8) { err.textContent = '至少 8 个字符'; return; }
	if (a != b) { err.textContent = '两次输入的密码不一样'; return; }
	if (/[^\x21-\x7e]/.test(a)) { err.textContent = '只能用英文本母、数字与符号（不能有空白或中文）'; return; }
	U.apply({ sid: 'General;', fields: { http_passwd: a }, title: '变更管理密码？', danger: true, ok: '变更密码',
		impacts: ['套用后要用新密码重新登录这个后台', 'SSH 登录密码也会一起改', '忘记密码只能按路由器的 Reset 键恢复原厂设置'],
		confirmText: '我已经记下新密码' });
}

/* ---------- 定时重开机 ---------- */
function sy_reboot_card() {
	var U = TW, s = NV.rb || '11111110400', on = NV.rb_on == '1';
	var hh = s.substr(7, 2) || '04', mm = s.substr(9, 2) || '00';
	var b = '<label class="tw-switch"><input type="checkbox" id="sy-rb"' + (on ? ' checked' : '') + '><span class="tw-track"></span>定时重新开机</label>' +
		'<div class="tw-field"><span class="tw-field-label">哪几天</span><div class="tw-inline">' + SY_DAYS.map(function (d, i) {
			return '<label class="tw-small" style="display:inline-flex;gap:4px;align-items:center;min-height:36px"><input type="checkbox" id="sy-rb-d' + i + '"' + (s.charAt(i) == '1' ? ' checked' : '') + '>周' + d + '</label>';
		}).join('') + '</div></div>' +
		'<div class="tw-field"><label for="sy-rb-t">时间</label><input type="time" id="sy-rb-t" value="' + hh + ':' + mm + '" style="width:140px"></div>' +
		'<div class="tw-help">长时间运作偶尔会变慢的话可以开。重开机约 1～2 分钟不能上网，建议挑半夜。</div>' +
		'<div class="tw-actions">' + U.button('套用', { onclick: 'sy_reboot_apply()' }) + '</div>';
	return U.card({ id: 'reboot-sched', title: '定时重开机', body: b });
}
function sy_reboot_apply() {
	var U = TW, on = U.$('sy-rb').checked, days = '', t = (U.$('sy-rb-t').value || '04:00').split(':');
	for (var i = 0; i < 7; i++) days += U.$('sy-rb-d' + i).checked ? '1' : '0';
	if (on && days == '0000000') { U.toast('请至少选一天', 'bad'); return; }
	var v = days + ('0' + t[0]).slice(-2) + ('0' + t[1]).slice(-2);
	U.apply({ sid: 'General;', fields: { reboot_schedule_enable: on ? '1' : '0', reboot_schedule: v }, title: '套用定时重开机？',
		impacts: [on ? '每周' + SY_DAYS.filter(function (d, i) { return days.charAt(i) == '1'; }).join('、') + ' ' + t.join(':') + ' 自动重开机，约 1～2 分钟不能上网' : '关闭定时重开机', '套用时不会重开机'] });
}

/* ---------- 时间 ---------- */
function sy_time_card() {
	var U = TW, now = typeof uptimeStr == 'string' ? uptimeStr.split('(')[0] : '';
	return U.card({ id: 'time', title: '时间', body: '<dl class="tw-kv"><dt>路由器时间</dt><dd>' + U.esc(now) + '</dd><dt>时区</dt><dd>' + U.esc(NV.tz == 'CCT-8' ? '台北（UTC+8）' : NV.tz) + '</dd>' +
		'<dt>自动对时</dt><dd>' + U.esc([NV.ntp0, NV.ntp1].filter(Boolean).join('、') || '--') + '</dd></dl>' +
		'<div class="tw-small tw-muted">时间会自动和国家时间与频率标准实验室（time.stdtime.gov.tw）同步。</div>' +
		'<div class="tw-actions">' + U.button('时区与对时设置', { small: true, ghost: true, href: 'Advanced_System_Content.asp' }) + '</div>' });
}

/* ---------- 灯号、语言、电源 ---------- */
function sy_misc_card() {
	var U = TW;
	var b = '<label class="tw-switch"><input type="checkbox" id="sy-led"' + (NV.led != '0' ? ' checked' : '') + ' onchange="sy_led(this)"><span class="tw-track"></span>路由器灯号</label>' +
		'<div class="tw-help" style="margin-top:-8px">放在卧室嫌亮可以关掉；不影响网络。</div>' +
		'<div class="tw-field"><label for="select_lang">语言（原始设置页）</label><div class="tw-inline"><select id="select_lang" style="width:auto">' + LANG_OPTS + '</select>' +
		'<input type="hidden" id="preferred_lang" value="' + U.esc(NV.lang) + '">' + U.button('切换', { small: true, onclick: 'submit_language()' }) + '</div>' +
		'<div class="tw-help">新接口目前只有繁体中文；切换语言会影响「高端设置」里的原始页面。</div></div>' +
		'<hr class="tw-sep"><div class="tw-actions">' + U.button('重开机', { icon: 'restart', onclick: 'TW.rebootRouter()' }) + U.button('关机', { icon: 'power', onclick: 'shutdown()' }) + U.button('注销', { onclick: 'logout()' }) + '</div>';
	return U.card({ id: 'led', title: '灯号、语言与电源', body: b });
}
function sy_led(el) {
	var v = el.checked ? '1' : '0';
	TW.apply({ sid: 'General;', fields: { front_led_all: v }, title: v == '1' ? '打开灯号？' : '关闭灯号？', impacts: ['只影响路由器前面的灯，网络不会中断'] })
		.then(function (y) { if (!y) el.checked = !el.checked; });
}

/* ---------- 压缩内存（zram，5.10；rc 的 tw_zram.c） ---------- */
var SY_ZRAM = [['2', '自动（建议）：内存快满才开'], ['0', '关闭'], ['1', '一直开']];
function sy_mem_card() {
	var U = TW, on = NV.zram_st == '1';
	return U.card({ id: 'memory', title: '内存', body: '<div class="tw-field"><label for="sy-zram">压缩内存</label><div class="tw-inline"><select id="sy-zram" style="width:auto">' +
		SY_ZRAM.map(function (o) { return '<option value="' + o[0] + '"' + (NV.zram == o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
		U.button('套用', { small: true, onclick: 'sy_zram_apply()' }) + '</div>' +
		(NV.zram != '0' || on ? '<div class="tw-small">目前：<b>' + (on ? '开着' : '没开') + '</b>' + (NV.zram == '0' ? '（等空间足够把数据搬回来就会关）' : NV.zram == '2' && !on ? '（内存还够用）' : '') + '</div>' : '') +
		'<div class="tw-help">把很久没用到的数据压缩后留在内存里，腾出空间。压缩要多用一点 CPU，所以平常不开。<br>「自动」：可用内存低于 10% 才开；关之前会先算数据搬回来放不放得下，要能剩 20% 以上并维持 10 分钟才关，不会一直开开关关。</div></div>' });
}
function sy_zram_apply() {
	var v = TW.$('sy-zram').value;
	if (v == NV.zram) { TW.toast('设置没有改变'); return; }
	TW.apply({ sid: 'General;', fields: { tw_zram: v }, title: v == '2' ? '压缩内存改成自动？' : v == '1' ? '一直开着压缩内存？' : '关闭压缩内存？',
		impacts: ['网络不会中断', v == '2' ? '平常不会开，可用内存低于 10% 才自动打开' : v == '1' ? '马上打开；内存不够用时会多用一些 CPU' : '压缩的数据会搬回内存；放不下时会等到有空间才关'] });
}

/* ---------- CPU 频率（自动超频，docs/AUTO-OC.md） ---------- */
/*
 * 状态：/tw_api.asp?q=cpuoc（rc 的 tw-oc status-json）；开始／取消：POST /tw_oc_api.cgi op=start|cancel。
 * 校准时路由器会重开好几次：读不到状态时显示「重新开机中」，每 3 秒自动重试，回来后接着显示进度。
 * sy_oc_render(r) 只把数据变成 HTML，docs/mockup-cpu-freq.html 用假数据调用它
 */
var SY_OC = { r: null, fail: 0, failSince: 0, busy: false, poller: null };

function sy_cpu_card() {
	return TW.card({ id: 'cpu-freq', title: 'CPU 频率', body: '<div id="sy-oc">' + TW.stateBox('loading') + '</div>' });
}
function sy_oc_fetch() {
	return fetch('/tw_api.asp?q=cpuoc' + (TW.scenario ? '&scenario=' + encodeURIComponent(TW.scenario) : ''), { cache: 'no-store', credentials: 'same-origin', headers: { 'X-TW-Request': '1' } })
		.then(function (x) { if (!x.ok) throw new Error('HTTP ' + x.status); return x.json(); });
}
function sy_oc_post(op) {
	return fetch('/tw_oc_api.cgi', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
		headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-TW-Request': '1' }, body: 'op=' + op })
		.then(function (x) { return x.json(); });
}
function sy_oc_init() {
	SY_OC.poller = TW.poll(function () {
		return sy_oc_fetch().then(function (r) {
			SY_OC.r = r; SY_OC.fail = 0; SY_OC.failSince = 0;
			TW.set('sy-oc', sy_oc_render(r));
		}, function () {
			SY_OC.fail++;
			if (!SY_OC.failSince) SY_OC.failSince = Date.now();
			TW.set('sy-oc', sy_oc_render(SY_OC.r, { down: (Date.now() - SY_OC.failSince) / 1000 }));
		});
	}, 3000);
}

/* 频率与时间的小工具 */
function sy_oc_mhz(v) { return v ? v + ' MHz' : '--'; }
function sy_oc_date(ts) {
	if (!ts || ts < 1600000000) return '时间不明';
	var d = new Date(ts * 1000), p = function (n) { return (n < 10 ? '0' : '') + n; };
	return (d.getFullYear() != new Date().getFullYear() ? d.getFullYear() + '/' : '') + (d.getMonth() + 1) + '/' + d.getDate() + ' ' + p(d.getHours()) + ':' + p(d.getMinutes());
}
function sy_oc_dur(sec) {
	if (sec == null || isNaN(sec)) return '--';
	sec = Math.max(0, Math.round(sec));
	if (sec < 90) return '不到 2 分钟';
	return TW.fmtDur(Math.round(sec / 60) * 60);
}
/* 降频纪录「时间:从:到:原因」→ 句子 */
function sy_oc_downs(s) {
	var why = { calc: '背景检查发现计算错误', crash: '开机后 10 分钟内连续当机两次', power: '刚换频率不久又断电或当机' };
	return String(s || '').split(' ').filter(Boolean).map(function (e) {
		var a = e.split(':');
		return { ts: +a[0], text: sy_oc_date(+a[0]) + ' ' + (why[a[3]] || '侦测到不稳定') + '，自动从 ' + a[1] + ' 降到 ' + a[2] + ' MHz' };
	}).reverse();
}
/* 校准纪录「1020:ok,1040:calc,1040:c-ok」→ 小标签 */
function sy_oc_hist(s) {
	var name = { ok: '通过', calc: '算错', crash: '当机', hang: '当机（整台停住，拔电后才恢复）',
		'c-ok': '确认通过', 'c-calc': '确认时算错', 'c-crash': '确认时当机', 'c-hang': '确认时当机（整台停住，拔电后才恢复）' };
	var it = String(s || '').split(',').filter(Boolean);
	if (!it.length) return '';
	return '<ol class="tw-steps" aria-label="每一级的结果">' + it.map(function (e) {
		var a = e.split(':'), ok = /ok$/.test(a[1]);
		return '<li' + (ok ? '' : ' style="background:var(--warn-soft);color:var(--text)"') + '>' + TW.esc(a[0] + ' MHz ' + (name[a[1]] || a[1])) + '</li>';
	}).join('') + '</ol>';
}
/* 上一次校准没有正常完成时的说明：发生什么、现在安不安全、可以怎么做 */
function sy_oc_last_note(r) {
	var cur = sy_oc_mhz(r.applied || r.cpu), last = r.last || '';
	var m = {
		interrupted: ['warn', '上次的自动超频在中途被打断（可能是停电或拔了电源）。', '已经回到原本的 ' + cur + '，现在可以正常使用。想要的话可以挑没人用网络的时候再测一次。'],
		cancel: ['', '上次的自动超频已经取消。', '已经回到原本的 ' + cur + '，什么都不用做。'],
		moved: ['warn', '设置档是从别台路由器还原的，那台的超频结果不适用这台。', '已经改用 1000 MHz，可以正常使用；需要的话请重新测试。'],
		range: ['warn', '设置的频率不在这台能用的范围内。', '已经改用 1000 MHz，可以正常使用；需要的话请重新测试。'],
		tries: ['warn', '超频后的频率开机不稳定。', '已经改用 1000 MHz，可以正常使用；需要的话请重新测试。']
	}[last];
	if (!m && last.indexOf('error') === 0) m = ['warn', '上次的自动超频没有完成（' + (last.split(':')[1] == 'setup' ? '测试程序无法运行，可能是内存不够' : '原因：' + last.slice(6)) + '）。', '已经回到原本的 ' + cur + '，可以正常使用；可以稍后再试一次。'];
	if (!m) return '';
	return '<div class="tw-note' + (m[0] ? ' tw-s-' + m[0] : '') + '"><b>' + TW.esc(m[1]) + '</b>' + TW.esc(m[2]) + '</div>';
}

function sy_oc_render(r, net) {
	var U = TW, h = '';
	net = net || {};

	/* 读不到状态 */
	if (net.down != null) {
		var wasCal = r && (r.cal || (r.start && /check|stop|reboot/.test(r.start.stage)));
		if (!wasCal) return U.stateBox('error', '读不到 CPU 频率的状态，稍后会自动重试');
		if (net.down < 900)
			return U.conclusion({ state: 'unknown', title: '路由器正在重新开机（自动超频的一部分）',
				sub: '每测一级都会重开一次，约 1～2 分钟。这个页面会自己重新连接，不用关掉。已经等了 ' + U.esc(sy_oc_dur(net.down)) }) +
				'<div class="tw-bar" style="margin-top:12px" aria-hidden="true"><i style="width:' + Math.min(100, net.down / 1.2) + '%"></i></div>';
		return U.conclusion({ state: 'warn', title: '路由器已经 ' + sy_oc_dur(net.down) + ' 没有回应',
			sub: '可能是测试的频率太高，整台停住了。频率太高时连负责自动重开的看门狗也会跟着停，这时灯会全暗、机身摸起来是凉的，不会自己回来。' }) +
			'<div class="tw-note tw-s-warn" style="margin-top:12px"><b>怎么办：</b>拔掉电源 10 秒再插回去。路由器会先用安全的 1000 MHz 开机，记得刚刚在测哪一级，把那一级记成「当机」，' +
			'自动往下退两级做 1 小时确认，然后完成测试，不用再按一次「开始」。设置不会受影响。</div>';
	}
	if (!r) return U.stateBox('loading');
	if (!r.ok) return U.stateBox('unavailable', '这个固件没有提供 CPU 频率信息');

	/* 不能自动超频 */
	if (!r.enabled) {
		if (r.nopage)
			return U.conclusion({ state: 'warn', title: '这台暂时不能自动超频，固定使用 ' + sy_oc_mhz(r.cpu),
				sub: '换频率需要在重新开机时记住一小段数据，但这台的开机程序会把它清掉，所以没办法安全地换频率。目前运作正常，不用处理。' });
		return U.conclusion({ state: 'off', title: '目前使用 ' + sy_oc_mhz(r.cpu),
			sub: '这台路由器（或这个固件）不支持自动超频' + (r.reason ? '（' + U.esc(r.reason) + '）' : '') + '。' });
	}

	/* 校准中（校准模式开机） */
	if (r.cal && r.calp) return sy_oc_render_cal(r);

	/* 按了开始，还在检查、准备重开 */
	if (r.start && /check|stop|reboot/.test(r.start.stage) && r.uptime - r.start.t < 300) {
		var st = { check: '正在检查目前的频率（约 15 秒）', stop: '正在暂停黑潮 DNS、保存设置', reboot: '准备重新开机，进入校准模式' }[r.start.stage];
		return U.conclusion({ state: 'unknown', title: '自动超频准备中', sub: U.esc(st) }) +
			'<ol class="tw-steps" style="margin-top:12px">' + ['check', 'stop', 'reboot'].map(function (k, i) {
				return '<li' + (k == r.start.stage ? ' class="on"' : '') + '>' + ['检查目前频率', '暂停黑潮', '重新开机'][i] + '</li>';
			}).join('') + '</ol><div class="tw-actions">' + (r.start.stage != 'reboot' ? U.button('取消', { onclick: 'sy_oc_cancel()' }) : '') + '</div>';
	}

	/* 一般状态 */
	var done = r.state == 'done', cur = r.applied || r.cpu, stable = +r.stablemax || 0, err = +r.errmin || 0;
	if (!done)
		h += U.conclusion({ state: 'off', title: '目前使用 ' + sy_oc_mhz(cur) + '（还没测试）',
			sub: '按「开始自动超频」，路由器会自己找出这台能长期稳定运作的最高频率，之后一直用那个频率。' });
	else if (cur < stable)
		h += U.conclusion({ state: 'warn', title: '这台的稳定极限原本是 ' + stable + ' MHz，后来自动降到 ' + cur + ' MHz',
			sub: '背景检查发现不稳定时会自动往下降，不会自己往上调。想重新找出极限可以按「再次完整测试」。' });
	else
		h += U.conclusion({ state: 'ok', title: err ? '这台的稳定极限是 ' + stable + ' MHz，从 ' + err + ' MHz 开始出错，现在使用 ' + cur + ' MHz'
				: '这台测到 ' + stable + ' MHz 都没有出错，现在使用 ' + cur + ' MHz',
			sub: '每 10 分钟会在背景检查一次（只要几秒、不影响上网），发现算错会自动降一级。' });

	if (r.dn) h += '<div class="tw-note tw-s-warn" style="margin-top:12px"><b>刚刚自动降频：</b>背景检查在 ' + r.dn.from + ' MHz 发现计算错误，已经改用 ' + r.dn.to + ' MHz。确认新频率正常后会记录下来。</div>';
	if (r.start && r.start.stage == 'error' && r.uptime - r.start.t < 900) {
		var em = { precheck: '开始前检查目前的频率时发现计算错误，所以没有开始测试' + (cur > r.base ? '，并且已经自动降一级' : '') + '。',
			setup: '测试程序无法运行（可能是内存不够），没有开始。可以稍后再试。', busy: '背景检查正在进行，请过一分钟再按一次。',
			nopage: '这台暂时不能自动超频。', kernel: '内核不接受设置，没有开始。' }[r.start.msg] || '没有开始（' + U.esc(r.start.msg) + '）。';
		h += '<div class="tw-note tw-s-warn" style="margin-top:12px"><b>上次按的「开始」没有运行：</b>' + U.esc(em) + '目前频率不变，网络正常。</div>';
	} else if (r.start && r.start.stage == 'cancel' && r.uptime - r.start.t < 600)
		h += '<div class="tw-note" style="margin-top:12px">已经取消，什么都没有改。</div>';
	h += sy_oc_last_note(r) ? '<div style="margin-top:12px">' + sy_oc_last_note(r) + '</div>' : '';

	h += '<dl class="tw-kv" style="margin-top:16px"><dt>目前频率</dt><dd>' + sy_oc_mhz(r.cpu || cur) + '</dd>' +
		'<dt>晶振</dt><dd>' + r.xtal + ' MHz（每调一级 ' + r.step + ' MHz，最低 ' + r.base + ' MHz）</dd>' +
		'<dt>最高稳定频率</dt><dd>' + (stable ? stable + ' MHz' : '还没测试') + '</dd>' +
		'<dt>最低出错频率</dt><dd>' + (err ? err + ' MHz' : (done ? '没有找到' : '还没测试')) + '</dd>' +
		'<dt>上次测试</dt><dd>' + (r.date && +r.date ? U.esc(sy_oc_date(+r.date)) : '从未') + '</dd>' +
		(r.bg && r.bg.t ? '<dt>背景检查</dt><dd>' + U.esc(sy_oc_date(r.bg.t)) + ' · ' + (r.bg.result == 'pass' ? '正常' : '发现问题') + '</dd>' : '') + '</dl>';

	if (done && r.hist) h += '<details style="margin-top:12px"><summary class="tw-small">上次测试每一级的结果</summary><div style="margin-top:8px">' + sy_oc_hist(r.hist) + '</div></details>';

	var downs = sy_oc_downs(r.down);
	if (downs.length)
		h += '<h3 class="tw-small" style="margin:16px 0 6px;font-weight:600">自动降频纪录</h3><ul class="tw-small" style="margin:0;padding-left:18px">' +
			downs.map(function (d) { return '<li>' + U.esc(d.text) + '</li>'; }).join('') + '</ul>';

	h += '<div class="tw-actions" style="margin-top:16px">' + U.button(done ? '再次完整测试' : '开始自动超频', { primary: !done, icon: 'gauge', onclick: 'sy_oc_start()' }) + '</div>' +
		'<div class="tw-small tw-muted">整个测试约 2～4 小时，路由器会重开好几次、网络断断续续。频率只会在发现不稳定时自动往下降，不会自己往上调。</div>';
	return h;
}

/* 校准进行中的画面 */
function sy_oc_render_cal(r) {
	var U = TW, p = r.calp, t = r.test || {}, q = p.m == 'quick';
	var cur = +p.cur, pass = +p.pass, base = r.base, step = r.step;
	var warm = q ? 30 : p.warm, durUp = q ? 90 : p.dur_up, durCf = q ? 240 : p.dur_cf, boot = 90;
	var confirm = p.ph == 'confirm';
	var stepNo = String(p.log || '').split(',').filter(Boolean).length + 1;
	var el = (r.now && +p.t0) ? r.now - p.t0 : (+p.el || 0) + (r.uptime || 0);
	var total = t.total || (warm + (confirm ? durCf : durUp)), done = t.elapsed || 0;
	var left = Math.max(0, total - done) + 60 + (confirm ? 0 : durCf + warm + boot) + 2 * boot;
	var title = confirm ? '正在确认 ' + cur + ' MHz 能长时间稳定' : '正在测试 ' + cur + ' MHz';
	var sub = confirm ? '已经找到极限附近：' + (p.F ? p.F + ' MHz 出错，' : '') + '现在用 1 小时确认 ' + cur + ' MHz 没问题'
		: (pass > base ? '已通过 ' + pass + ' MHz，' : '从 ' + base + ' MHz 开始，') + '这是第 ' + stepNo + ' 级';
	var ph = { warmup: '热机中（让芯片热起来，最容易出问题的时候）', load: '压力测试与验算中', mixed: '压力测试与验算中（加上加密连接）', idle: '闲置一段时间再检查', toggle: '忙碌与闲置快速切换中', done: '这一级测完了，准备重新开机' }[t.phase] || '正在开机、准备测试';
	var pct = total ? Math.min(100, Math.round(done * 100 / total)) : 0;
	var h = U.conclusion({ state: 'unknown', title: title, sub: U.esc(sub) });
	h += '<div style="margin-top:14px"><div class="tw-small" style="display:flex;justify-content:space-between;gap:8px"><span>' + U.esc(ph) + '</span><span class="tw-num">' + pct + '%</span></div>' +
		'<div class="tw-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + pct + '" aria-label="这一级的进度"><i style="width:' + pct + '%"></i></div></div>';
	h += '<dl class="tw-kv" style="margin-top:16px"><dt>测试频率</dt><dd>' + cur + ' MHz' + (confirm ? '（确认阶段）' : '（第 ' + stepNo + ' 级）') + '</dd>' +
		'<dt>已经过</dt><dd>' + U.esc(sy_oc_dur(el)) + '</dd>' +
		'<dt>预估还要</dt><dd>' + (confirm ? '约 ' + U.esc(sy_oc_dur(left)) : '至少 ' + U.esc(sy_oc_dur(left)) + '（往上还能过几级不知道，每多一级约 ' + Math.round((boot + warm + durUp) / 60) + ' 分钟）') + '</dd>' +
		(p.F ? '<dt>开始出错</dt><dd>' + p.F + ' MHz（' + ({ crash: '当机', hang: '当机，整台停住、拔电后才恢复' }[p.Ft] || '计算错误') + '）</dd>' : '') + '</dl>';
	if (p.log) h += '<div style="margin-top:12px">' + sy_oc_hist(p.log) + '</div>';
	h += '<div class="tw-note" style="margin-top:12px"><b>测试期间：</b>网络会断断续续，黑潮 DNS 暂停（改用网络业者的 DNS），每测一级路由器会自己重开一次，这个页面会自动重新连接。请不要拔电源；中途停电的话，正在测的那一级会被当成当机，开机后自动往下退两级接着做完。</div>';
	h += '<div class="tw-actions">' + U.button('取消', { danger: true, onclick: 'sy_oc_cancel()' }) + '</div>' +
		'<div class="tw-small tw-muted">取消后会重开一次，回到测试前的频率。</div>';
	return h;
}

function sy_oc_start() {
	var U = TW, r = SY_OC.r || {};
	var again = r.state == 'done';
	U.dialog({ title: again ? '再次完整测试 CPU 频率？' : '开始自动超频？', ok: '开始', danger: true,
		body: '<p>路由器会从 ' + (r.base || 1000) + ' MHz 开始一级一级往上试，每一级都会重新开机、压力测试约 15 分钟，找到开始出错的频率后，再往下退一两级确认 1 小时。' +
			'最后用这台能长期稳定的最高频率。</p><p class="tw-small tw-muted">' + (again ? '目前的结果会在测完后被新的结果取代；中途取消会回到现在的 ' + (r.applied || r.cpu) + ' MHz。' : '中途取消会回到现在的频率。') +
			'中途停电的话，正在测的那一级会被当成当机，开机后自动往下退两级接着做完。' + '</p>',
		impacts: ['整个过程约 2～4 小时，路由器会重新开机好几次', '这段时间网络断断续续，视频、游戏、下载都会中断', '黑潮 DNS 暂停，测完会自动恢复', '请挑没有人用网络的时候（例如半夜），也不要拔电源'],
		confirmText: '现在没有人需要用网络' }).then(function (yes) {
		if (!yes) return;
		sy_oc_post('start').then(function (x) {
			if (x && x.ok) { U.toast('已开始：先检查目前的频率'); if (SY_OC.r) SY_OC.r.start = { stage: 'check', t: SY_OC.r.uptime }; TW.set('sy-oc', sy_oc_render(SY_OC.r)); return; }
			var em = { running: '测试已经在进行中', nopage: '这台暂时不能自动超频', disabled: '这台不支持自动超频', safe: '只能从区网或 VPN 登录后操作', origin: '请刷新页面后再试', post: '请刷新页面后再试' }[x && x.err];
			U.toast(em || '无法开始（' + ((x && x.err) || '未知原因') + '）', 'bad');
		}, function () { U.toast('连不到路由器，请稍后再试', 'bad'); });
	});
}
function sy_oc_cancel() {
	var U = TW;
	U.dialog({ title: '取消自动超频？', ok: '取消测试', cancel: '继续测试', danger: true,
		impacts: ['路由器会在这一级停下来，重新开机一次（约 1～2 分钟）', '回到测试前的频率，黑潮 DNS 会自动恢复', '这次测到的结果不会保留'] }).then(function (yes) {
		if (!yes) return;
		sy_oc_post('cancel').then(function (x) {
			U.toast(x && x.ok ? '已送出取消，路由器会在几秒内重开' : '现在没有在测试（可能正在重新开机，请稍后再按一次）', x && x.ok ? 'ok' : 'warn');
		}, function () { U.toast('连不到路由器（可能正在重新开机），请稍后再按一次', 'warn'); });
	});
}
