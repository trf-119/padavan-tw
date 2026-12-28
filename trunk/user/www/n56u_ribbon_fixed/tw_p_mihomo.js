/* Mihomo 控制台。控制密钥由固件模板在本机注入；节点和规则只在本机浏览器与 Mihomo 内核之间传输。 */
var MH = {
	secret: '<% nvram_get_x("", "mihomo_secret"); %>',
	api: 'http://' + location.hostname + ':9091',
	groups: [],
	mode: 'rule',
	timer: null
};

function mh_request(method, path, body) {
	var opt = { method: method, cache: 'no-store', headers: {} };
	if (MH.secret) opt.headers.Authorization = 'Bearer ' + MH.secret;
	if (body !== undefined) { opt.headers['Content-Type'] = 'application/json'; opt.body = JSON.stringify(body); }
	return fetch(MH.api + path, opt).then(function (r) {
		if (r.status === 204) return null;
		if (!r.ok) return r.text().then(function (t) { throw new Error('HTTP ' + r.status + (t ? '：' + t.slice(0, 120) : '')); });
		return r.json();
	});
}

function mh_bytes(n) {
	if (n == null) return '--';
	var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
	while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
	return n.toFixed(i ? 1 : 0) + ' ' + u[i];
}

function mh_mode_name(m) { return { rule: '规则分流', global: '全局代理', direct: '直接连接' }[m] || m || '--'; }

function page_init() {
	var h = TW.pageHead({ title: 'Mihomo 透明代理', sub: 'Mihomo Meta · 局域网透明代理控制台',
		actions: '<button type="button" class="tw-btn tw-btn-sm" onclick="mh_refresh(true)">刷新状态</button>' });
	h += '<div class="tw-grid-2"><section class="tw-card" id="mh-card"><div class="tw-card-head"><h2>运行状态</h2></div><div class="tw-card-body">' +
		'<div id="mh-status" class="tw-muted">正在连接 Mihomo 控制接口…</div><dl class="tw-kv">' +
		'<dt>代理模式</dt><dd id="mh-mode-now">--</dd><dt>透明代理</dt><dd>TCP 7892（局域网网关流量）</dd>' +
		'<dt>DNS</dt><dd>UDP/TCP 7874（Fake-IP 分流）</dd><dt>控制接口</dt><dd>' + TW.esc(location.hostname) + ':9091</dd>' +
		'<dt>内核文件</dt><dd>/media/mtd_rwfs/mihomo</dd><dt>运行配置</dt><dd>/media/mtd_rwfs/mihomo-config.yaml</dd></dl></div></section>' +
		'<section class="tw-card"><div class="tw-card-head"><h2>模式与配置</h2></div><div class="tw-card-body">' +
		'<p class="tw-small tw-muted">规则模式按订阅规则分流：境内直连、境外走所选节点。全局模式会把所有被接管的流量交给代理；直接连接会绕过代理服务器。</p>' +
		'<div class="tw-actions" id="mh-modes"><button type="button" class="tw-btn tw-btn-sm" id="mh-mode-rule" onclick="mh_mode(\'rule\')">规则分流</button>' +
		'<button type="button" class="tw-btn tw-btn-sm" id="mh-mode-global" onclick="mh_mode(\'global\')">全局代理</button>' +
		'<button type="button" class="tw-btn tw-btn-sm" id="mh-mode-direct" onclick="mh_mode(\'direct\')">直接连接</button>' +
		'<button type="button" class="tw-btn tw-btn-sm" onclick="mh_reload()">重载运行配置</button></div>' +
		'<div class="tw-small tw-muted" id="mh-action"></div>' +
		'<p class="tw-small tw-muted">当前连接数：<b id="mh-conn-count">--</b>　累计上传：<b id="mh-upload">--</b>　累计下载：<b id="mh-download">--</b></p></div></section></div>' +
		'<section class="tw-card"><div class="tw-card-head"><h2>节点与策略组</h2></div><div class="tw-card-body"><p class="tw-small tw-muted">选择节点后点击“切换”立即生效，选择会保存在路由器中。延迟测试由当前路由器发起，结果受节点负载影响。</p><div id="mh-groups" class="tw-muted">正在读取节点组…</div></div></section>';
	TW.mount(h);
	mh_refresh(false);
}

function mh_refresh(manual) {
	var box = document.getElementById('mh-status');
	if (manual && box) box.textContent = '正在刷新…';
	if (!MH.secret) { if (box) box.textContent = '尚未生成 Mihomo 控制密钥，请检查设备配置。'; return; }
	Promise.all([mh_request('GET', '/version'), mh_request('GET', '/configs'), mh_request('GET', '/proxies'), mh_request('GET', '/connections')]).then(function (all) {
		var v = all[0] || {}, cfg = all[1] || {}, p = (all[2] || {}).proxies || {}, c = all[3] || {};
		MH.mode = cfg.mode || 'rule';
		if (box) box.innerHTML = '<span class="tw-chip ok">运行中</span> 内核版本 <b>' + TW.esc(v.version || '--') + '</b>';
		TW.set('mh-mode-now', TW.esc(mh_mode_name(MH.mode)));
		['rule', 'global', 'direct'].forEach(function (m) {
			var b = TW.$('mh-mode-' + m); if (!b) return;
			if (m === MH.mode) b.classList.add('tw-btn-primary'); else b.classList.remove('tw-btn-primary');
		});
		mh_render_groups(p);
		mh_render_connections(c);
		if (!MH.timer) MH.timer = setInterval(mh_poll_connections, 5000);
	}).catch(function (e) {
		if (box) box.innerHTML = '<span class="tw-chip bad">未运行或无法连接</span><div class="tw-small" style="margin-top:8px">' + TW.esc(e.message || '连接失败') + '。请确认 Mihomo 已启动，并在“系统”页重启路由器后再试。</div>';
		var g = TW.$('mh-groups'); if (g) g.textContent = '控制接口暂无响应。';
	});
}

function mh_render_connections(c) {
	var list = c.connections || [];
	TW.set('mh-conn-count', String(list.length));
	TW.set('mh-upload', mh_bytes(c.uploadTotal || 0));
	TW.set('mh-download', mh_bytes(c.downloadTotal || 0));
}

function mh_poll_connections() {
	if (!MH.secret || document.hidden) return;
	mh_request('GET', '/connections').then(mh_render_connections).catch(function () {});
}

function mh_render_groups(p) {
	var names = [];
	for (var key in p) if (Object.prototype.hasOwnProperty.call(p, key) && p[key] && p[key].all && key !== 'GLOBAL') names.push(key);
	names.sort(function (a, b) {
		if (/手动|选择/.test(a) && !/手动|选择/.test(b)) return -1;
		if (/手动|选择/.test(b) && !/手动|选择/.test(a)) return 1;
		return 0;
	});
	MH.groups = names;
	var h = '';
	names.forEach(function (name, i) {
		var g = p[name], opts = '';
		(g.all || []).forEach(function (n) {
			opts += '<option value="' + TW.esc(n) + '"' + (n === g.now ? ' selected' : '') + '>' + TW.esc(n) + (p[n] && p[n].type ? '　[' + TW.esc(p[n].type) + ']' : '') + '</option>';
		});
		var open = i === 0 ? ' open' : '';
		var row = '<div style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center;margin:10px 0"><select id="mh-sel-' + i + '" style="width:100%;min-width:0">' + opts + '</select>' +
			'<div style="white-space:nowrap"><button type="button" class="tw-btn tw-btn-sm" onclick="mh_switch(' + i + ')">切换</button> ' +
			'<button type="button" class="tw-btn tw-btn-sm" onclick="mh_delay(' + i + ')">测延迟</button></div></div>' +
			'<div class="tw-small tw-muted">当前：<b>' + TW.esc(g.now || '--') + '</b>　延迟：<span id="mh-lat-' + i + '">--</span></div>';
		if (i === 0) h += '<div style="margin-bottom:12px">' + row + '</div>';
		else h += '<details style="border-top:1px solid var(--line,#e5e7eb);padding:8px 0"' + open + '><summary style="cursor:pointer"><b>' + TW.esc(name) + '</b>　<span class="tw-small tw-muted">' + TW.esc(g.now || '') + '</span></summary>' + row + '</details>';
	});
	TW.set('mh-groups', h || '没有可选择的策略组。');
}

function mh_switch(i) {
	var group = MH.groups[i], sel = TW.$('mh-sel-' + i); if (!group || !sel) return;
	var node = sel.value;
	TW.set('mh-action', '正在切换到 ' + TW.esc(node) + '…');
	mh_request('PUT', '/proxies/' + encodeURIComponent(group), { name: node }).then(function () {
		TW.set('mh-action', '<span class="tw-chip ok">已切换</span> ' + TW.esc(group) + ' → ' + TW.esc(node));
		if (window.TW && TW.toast) TW.toast('节点已切换', 'ok');
		mh_refresh(false);
	}).catch(function (e) { TW.set('mh-action', '<span class="tw-chip bad">切换失败</span> ' + TW.esc(e.message || '')); });
}

function mh_delay(i) {
	var sel = TW.$('mh-sel-' + i), out = TW.$('mh-lat-' + i); if (!sel || !out) return;
	var node = sel.value;
	out.textContent = '测试中…';
	mh_request('GET', '/proxies/' + encodeURIComponent(node) + '/delay?timeout=7000&url=' + encodeURIComponent('https://www.gstatic.com/generate_204')).then(function (r) {
		out.innerHTML = '<span class="tw-chip ok">' + TW.esc((r && r.delay) || '--') + ' ms</span>';
	}).catch(function (e) {
		out.innerHTML = '<span class="tw-chip bad">不可用或超时</span>';
	});
}

function mh_mode(mode) {
	TW.set('mh-action', '正在切换代理模式…');
	mh_request('PATCH', '/configs', { mode: mode }).then(function () {
		TW.set('mh-action', '<span class="tw-chip ok">已应用</span> ' + TW.esc(mh_mode_name(mode)));
		mh_refresh(false);
	}).catch(function (e) { TW.set('mh-action', '<span class="tw-chip bad">切换失败</span> ' + TW.esc(e.message || '')); });
}

function mh_reload() {
	TW.set('mh-action', '正在重载配置…');
	mh_request('PUT', '/configs?force=true', { path: '/media/mtd_rwfs/mihomo-config.yaml' }).then(function () {
		TW.set('mh-action', '<span class="tw-chip ok">配置已重载</span>'); mh_refresh(false);
	}).catch(function (e) { TW.set('mh-action', '<span class="tw-chip bad">重载失败</span> ' + TW.esc(e.message || '')); });
}

window.addEventListener('pagehide', function () { if (MH.timer) clearInterval(MH.timer); MH.timer = null; });
