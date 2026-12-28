/* Mihomo 控制台。控制密钥由固件模板在本机注入；节点和规则只在本机浏览器与 Mihomo 内核之间传输。 */
var MH = {
	secret: '<% nvram_get_x("", "mihomo_secret"); %>',
	api: 'http://' + location.hostname + ':9091',
	groups: [],
	mode: 'rule',
	timer: null,
	rateHist: [],
	lastConn: null,
	auto: false,
	autoInterval: 300,
	autoRegion: 'all'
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

/* 订阅下载必须由路由器后端完成：订阅站通常不允许浏览器跨域读取。 */
function mh_router(query, form) {
	var opt = { method: form ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', headers: { 'X-TW-Request': '1' } };
	if (form) {
		opt.headers['Content-Type'] = 'application/x-www-form-urlencoded';
		opt.body = Object.keys(form).map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(form[k]); }).join('&');
	}
	var target = new URL('/tw_mihomo_api.cgi?' + query, location.href);
	target.username = ''; target.password = ''; /* 浏览器记住 Basic 认证即可，不把凭据留在请求 URL 中 */
	return fetch(target.href, opt).then(function (r) {
		return r.text().then(function (text) {
			var data;
			try { data = JSON.parse(text); } catch (e) { throw new Error('当前固件未提供订阅管理后端，请刷入新版固件后再试'); }
			if (!r.ok || !data.ok) throw new Error(data.msg || data.err || ('HTTP ' + r.status));
			return data;
		});
	});
}

function mh_time(s) {
	if (!s) return '';
	var d = new Date(s);
	return isNaN(d.getTime()) ? s : d.toLocaleString('zh-CN', { hour12: false });
}

function mh_bytes(n) {
	if (n == null) return '--';
	var u = ['B', 'KB', 'MB', 'GB', 'TB'], i = 0;
	while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
	return n.toFixed(i ? 1 : 0) + ' ' + u[i];
}

function mh_mode_name(m) { return { rule: '国内不走代理', global: '全局代理', direct: '直接连接' }[m] || m || '--'; }

function page_init() {
	var h = TW.pageHead({ title: 'Mihomo 透明代理', sub: '星渠 Padavan · 作者 Niku · Mihomo Meta 局域网透明代理控制台',
		actions: '<button type="button" class="tw-btn tw-btn-sm" onclick="mh_refresh(true)">刷新状态</button>' });
	h += '<section class="tw-card mh-guide-card"><div class="tw-card-head"><h2>透明代理怎么工作</h2></div><div class="tw-card-body">' +
		'<div class="mh-flow"><div><span class="mh-flow-ico">'+TW.icon('devices',18)+'</span><b>你的设备</b><small>小米 Wi‑Fi / LAN</small></div><i>→</i>' +
		'<div><span class="mh-flow-ico">'+TW.icon('router',18)+'</span><b>小米网关</b><small>自动接管</small></div><i>→</i>' +
		'<div class="on"><span class="mh-flow-ico">'+TW.icon('globe',18)+'</span><b>Mihomo</b><small>智能分流</small></div><i>→</i>' +
		'<div><span class="mh-flow-ico">'+TW.icon('link',18)+'</span><b>互联网</b><small>自动选路</small></div></div>' +
		'<div class="mh-tech"><div class="mh-tech-title">端口、内核与运行配置</div><dl class="tw-kv"><dt>透明代理端口</dt><dd>TCP 7892</dd><dt>DNS 监听</dt><dd>UDP/TCP 7874（Fake-IP）</dd><dt>控制接口</dt><dd>' + TW.esc(location.hostname) + ':9091</dd><dt>内核文件</dt><dd>/media/mtd_rwfs/mihomo</dd><dt>运行配置</dt><dd>/media/mtd_rwfs/mihomo-config.yaml</dd></dl></div></div></section>';
	h += '<section class="tw-card mh-status-card" id="mh-card"><div id="mh-status" class="tw-muted">正在连接 Mihomo 控制接口…</div></section>';
	h += '<section class="tw-card"><div class="tw-card-head"><h2>分流模式</h2></div><div class="tw-card-body">' +
		'<p class="tw-small tw-muted">推荐“国内不走代理”：中国大陆网站直连，境外网站自动走所选节点。</p>' +
		'<div class="tw-actions" id="mh-modes"><button type="button" class="tw-btn tw-btn-sm" id="mh-mode-cn" onclick="mh_mode(\'rule\')">国内不走代理</button>' +
		'<button type="button" class="tw-btn tw-btn-sm" id="mh-mode-rule" onclick="mh_mode(\'rule\')">按订阅规则分流</button>' +
		'<button type="button" class="tw-btn tw-btn-sm" id="mh-mode-global" onclick="mh_mode(\'global\')">全局代理</button>' +
		'<button type="button" class="tw-btn tw-btn-sm" id="mh-mode-direct" onclick="mh_mode(\'direct\')">直接连接</button>' +
		'<button type="button" class="tw-btn tw-btn-sm" onclick="mh_reload()">重载运行配置</button></div>' +
		'<div class="tw-small tw-muted" id="mh-action"></div>' +
		'<p class="tw-small tw-muted">当前连接数：<b id="mh-conn-count">--</b>　累计上传：<b id="mh-upload">--</b>　累计下载：<b id="mh-download">--</b></p>' +
		'<div class="mh-auto-box"><div class="mh-auto-head"><div><b>节点选择方式</b><small>推荐：自动选择最快可用 · 不限制地区 · 每 5 分钟。自动模式会排除超时节点；国内网站仍按规则直连。</small></div></div>' +
		'<div class="mh-auto-fields"><label>选择方式<select id="mh-auto-enabled"><option value="1">自动选择最快可用</option><option value="0">固定节点（手动）</option></select></label>' +
		'<label>节点地区<select id="mh-auto-region"><option value="all">不限制地区（推荐）</option><option value="hk">仅中国香港</option><option value="jp">仅日本</option><option value="sg">仅新加坡</option><option value="us">仅美国</option><option value="kr">仅韩国</option><option value="ca">仅加拿大</option><option value="uk">仅英国</option><option value="de">仅德国</option></select></label>' +
		'<label>检测间隔<select id="mh-auto-interval"><option value="60">每 1 分钟</option><option value="180">每 3 分钟</option><option value="300">每 5 分钟（推荐）</option><option value="600">每 10 分钟</option></select></label>' +
		'<button type="button" class="tw-btn tw-btn-primary tw-btn-sm" id="mh-auto-save" onclick="mh_auto_save()">应用</button></div>' +
		'<div class="tw-small tw-muted" id="mh-auto-state">正在读取设置…</div></div>' +
		'<div class="mh-mode-trends" id="mh-mode-trends"><span class="tw-chip info">采集中</span> 每 10 秒采样代理流量，采满 2 个点后显示趋势图。</div></div></section>' +
		'<section class="tw-card" id="mh-sub-card"><div class="tw-card-head"><h2>订阅管理</h2></div><div class="tw-card-body">' +
		'<p class="tw-small tw-muted">填写 Clash/Mihomo YAML 订阅地址。更新时由路由器下载并校验配置，成功后自动重启 Mihomo；下载或校验失败会保留旧配置。订阅地址只保存在这台路由器上，请勿把含令牌的地址分享给别人。</p>' +
		'<div class="tw-field"><label for="mh-sub-url">订阅地址</label><div class="tw-inline"><input type="password" id="mh-sub-url" maxlength="2048" autocomplete="off" spellcheck="false" placeholder="https://…" style="flex:1;min-width:0">' +
		'<button type="button" class="tw-btn tw-btn-sm" id="mh-sub-peek" onclick="mh_sub_peek()">显示</button></div></div>' +
		'<div class="tw-actions"><button type="button" class="tw-btn tw-btn-primary" id="mh-sub-save" onclick="mh_sub_update()">保存并立即更新</button></div>' +
		'<div class="tw-small" id="mh-sub-state">正在读取当前订阅信息…</div></div></section>' +
		'<section class="tw-card"><div class="tw-card-head"><h2>节点与策略组</h2></div><div class="tw-card-body"><p class="tw-small tw-muted">选择节点后点击“切换”立即生效，选择会保存在路由器中。延迟测试由当前路由器发起，结果受节点负载影响。</p><div id="mh-groups" class="tw-muted">正在读取节点组…</div></div></section>';
	TW.mount(h);
	mh_refresh(false);
	mh_sub_info();
}

function mh_sub_info() {
	var st = TW.$('mh-sub-state');
	mh_router('op=info').then(function (r) {
		if (r.url) TW.$('mh-sub-url').value = r.url;
		MH.auto = !!r.auto; MH.autoInterval = r.auto_interval || 300; MH.autoRegion = r.auto_region || 'all';
		if (TW.$('mh-auto-enabled')) TW.$('mh-auto-enabled').value = MH.auto ? '1' : '0';
		if (TW.$('mh-auto-region')) TW.$('mh-auto-region').value = MH.autoRegion;
		if (TW.$('mh-auto-interval')) TW.$('mh-auto-interval').value = String(MH.autoInterval);
		if (TW.$('mh-auto-state')) TW.$('mh-auto-state').innerHTML = MH.auto ? '<span class="tw-chip ok">自动选择运行中</span> ' + TW.esc(mh_region_name(MH.autoRegion)) + ' · 每 ' + (MH.autoInterval / 60) + ' 分钟检查一次。' : '<span class="tw-chip muted">固定节点模式</span> 开启后自动排除超时节点并选择最低延迟。';
		if (r.url) st.innerHTML = '<span class="tw-chip ' + (r.updated ? 'ok' : 'info') + '">' + (r.updated ? '已配置' : '使用初始订阅') + '</span>' + (r.updated ? ' 上次更新：' + TW.esc(mh_time(r.updated)) : ' 保存并更新后会显示更新时间');
		else st.innerHTML = '<span class="tw-chip info">未配置</span> 请填写订阅地址，然后点击“保存并立即更新”';
	}).catch(function (e) { st.innerHTML = '<span class="tw-chip warn">订阅后端未就绪</span> ' + TW.esc(e.message); });
}

function mh_region_name(code) { return { all: '不限制地区', hk: '中国香港', jp: '日本', sg: '新加坡', us: '美国', kr: '韩国', ca: '加拿大', uk: '英国', de: '德国' }[code] || '不限制地区'; }

function mh_auto_save() {
	var en = TW.$('mh-auto-enabled'), iv = TW.$('mh-auto-interval'), rg = TW.$('mh-auto-region'), btn = TW.$('mh-auto-save'), st = TW.$('mh-auto-state');
	if (!en || !iv || !btn) return;
	btn.disabled = true; btn.textContent = '应用中…';
	st.innerHTML = '<span class="tw-chip info">正在应用</span> Mihomo 将安全重载配置…';
	mh_router('op=auto', { op: 'auto', enabled: en.value, interval: iv.value, region: rg ? rg.value : 'all' }).then(function (r) {
		MH.auto = en.value === '1'; MH.autoInterval = Number(iv.value); MH.autoRegion = rg ? rg.value : 'all';
		st.innerHTML = '<span class="tw-chip ok">已应用</span> ' + TW.esc(r.msg || '设置已保存');
		TW.set('mh-action', '<span class="tw-chip ok">已应用</span> ' + TW.esc(r.msg || ''));
		setTimeout(function () { mh_refresh(false); }, 7000);
	}).catch(function (e) {
		st.innerHTML = '<span class="tw-chip bad">设置失败</span> ' + TW.esc(e.message || '');
	}).then(function () { btn.disabled = false; btn.textContent = '应用'; });
}

function mh_sub_peek() {
	var i = TW.$('mh-sub-url'), b = TW.$('mh-sub-peek'); if (!i) return;
	i.type = i.type === 'password' ? 'text' : 'password';
	b.textContent = i.type === 'password' ? '显示' : '隐藏';
}

function mh_sub_update() {
	var input = TW.$('mh-sub-url'), st = TW.$('mh-sub-state'), btn = TW.$('mh-sub-save');
	var url = input.value.trim();
	if (!/^https:\/\//i.test(url)) { st.innerHTML = '<span class="tw-chip bad">地址无效</span> 订阅地址必须以 https:// 开头'; input.focus(); return; }
	btn.disabled = true; btn.textContent = '正在下载并校验…';
	st.innerHTML = '<span class="tw-chip info">更新中</span> 路由器正在下载订阅，校验配置并重载 Mihomo，通常需要 10～30 秒…';
	mh_router('op=update', { op: 'update', url: url }).then(function (r) {
		input.value = url;
		st.innerHTML = '<span class="tw-chip ok">更新成功</span> ' + TW.esc(r.msg || '订阅已更新') + '。更新时间：' + TW.esc(mh_time(r.updated));
		setTimeout(function () { mh_refresh(false); }, 7000);
	}).catch(function (e) {
		st.innerHTML = '<span class="tw-chip bad">更新失败</span> ' + TW.esc(e.message || '未知错误') + '。路由器仍在使用旧配置。';
	}).then(function () { btn.disabled = false; btn.textContent = '保存并立即更新'; });
}

function mh_refresh(manual) {
	var box = document.getElementById('mh-status');
	if (manual && box) box.textContent = '正在刷新…';
	if (!MH.secret) { if (box) box.textContent = '尚未生成 Mihomo 控制密钥，请检查设备配置。'; return; }
	Promise.all([mh_request('GET', '/version'), mh_request('GET', '/configs'), mh_request('GET', '/proxies'), mh_request('GET', '/connections')]).then(function (all) {
		var v = all[0] || {}, cfg = all[1] || {}, p = (all[2] || {}).proxies || {}, c = all[3] || {};
		MH.mode = cfg.mode || 'rule';
		var selName = '', node = '';
		for (var gn in p) if (Object.prototype.hasOwnProperty.call(p, gn) && p[gn] && p[gn].all && gn !== 'GLOBAL' && /手动|选择/.test(gn)) { selName = gn; node = p[gn].now || ''; break; }
		var nodeInfo = p[node] || {};
		if (box) box.innerHTML =
			'<div class="mh-hero ok"><span class="mh-hero-ico">' + TW.icon('check', 24) + '</span><div class="mh-hero-text"><b>透明代理运行正常</b></div><span class="tw-chip ok" id="mh-mode-now">' + TW.esc(mh_mode_name(MH.mode)) + '</span></div>' +
			'<div class="mh-facts"><div><small>当前出口节点</small><b title="' + TW.esc(node) + '">' + TW.esc(node || '未选择') + '</b><span>' + TW.esc(nodeInfo.type || '代理节点') + '</span></div>' +
			'<div><small>工作模式</small><b>' + TW.esc(mh_mode_name(MH.mode)) + '</b><span>规则分流时境内直连、境外代理</span></div>' +
			'<div><small>DNS 保护</small><b>Fake‑IP 已启用</b><span>局域网 DNS 自动进入 Mihomo</span></div></div>';
		TW.set('mh-mode-now', TW.esc(mh_mode_name(MH.mode)));
		['rule', 'global', 'direct'].forEach(function (m) {
			var b = TW.$('mh-mode-' + m); if (!b) return;
			if (m === MH.mode && !(m === 'rule' && TW.$('mh-mode-cn'))) b.classList.add('tw-btn-primary'); else b.classList.remove('tw-btn-primary');
		});
		var cnBtn = TW.$('mh-mode-cn'); if (cnBtn) { if (MH.mode === 'rule') cnBtn.classList.add('tw-btn-primary'); else cnBtn.classList.remove('tw-btn-primary'); }
		mh_render_groups(p);
		mh_render_connections(c);
		/* 连接列表可能很大；10 秒刷新一次足够显示流量，也减少小内存路由器的序列化开销。 */
		if (!MH.timer) MH.timer = setInterval(mh_poll_connections, 10000);
	}).catch(function (e) {
		if (box) box.innerHTML = '<div class="mh-hero bad"><span class="mh-hero-ico">' + TW.icon('alert', 24) + '</span><div class="mh-hero-text"><b>透明代理未运行</b><span>' + TW.esc(e.message || '连接失败') + '。请确认 Mihomo 已启动，或重启路由器后再试。</span></div><span class="tw-chip bad">异常</span></div>';
		var g = TW.$('mh-groups'); if (g) g.textContent = '控制接口暂无响应。';
	});
}

function mh_render_connections(c) {
	var list = c.connections || [];
	TW.set('mh-conn-count', String(list.length));
	TW.set('mh-upload', mh_bytes(c.uploadTotal || 0));
	TW.set('mh-download', mh_bytes(c.downloadTotal || 0));
	var now = Date.now() / 1000, up = c.uploadTotal || 0, down = c.downloadTotal || 0, last = MH.lastConn;
	if (!last || now - last.t >= 8) {
		var dt = last ? Math.max(1, now - last.t) : 0;
		var upRate = last ? Math.max(0, up - last.up) * 8 / 1000 / dt : 0;
		var downRate = last ? Math.max(0, down - last.down) * 8 / 1000 / dt : 0;
		MH.rateHist.push({ t: now, count: list.length, up: upRate, down: downRate });
		while (MH.rateHist.length > 60) MH.rateHist.shift();
		MH.lastConn = { t: now, up: up, down: down };
	}
	mh_render_mode_trend();
}

function mh_render_mode_trend() {
	var el = TW.$('mh-mode-trends'), hist = MH.rateHist;
	if (!el) return;
	if (hist.length < 2) { el.innerHTML = '<span class="tw-chip info">采集中</span> 每 10 秒采样代理流量，约 10 秒后显示趋势图。'; return; }
	var hasTraffic = hist.some(function (x) { return x.down > 0 || x.up > 0; });
	var counts = hist.map(function (x) { return x.count; });
	if (!hasTraffic) {
		el.innerHTML = '<span class="tw-chip muted">当前空闲</span> 代理暂无实时流量，有流量后自动显示趋势。' + (Math.max.apply(null, counts) !== Math.min.apply(null, counts) ? '<div class="tw-small tw-muted">活跃连接趋势：' + hist.slice(-12).map(function (x) { return x.count; }).join(' → ') + '</div>' : '');
		return;
	}
	var step = Math.max(1, Math.round((hist[hist.length - 1].t - hist[0].t) / (hist.length - 1)));
	var h = TW.chart({ series: [
		{ values: hist.map(function (x) { return x.down; }), color: 'var(--down)', label: '下载', area: true },
		{ values: hist.map(function (x) { return x.up; }), color: 'var(--up)', label: '上传' }
	], step: step, start: hist[0].t, height: 54, min: 0, fmt: function (v) { var r = TW.fmtRate(v); return r.v + ' ' + r.u; }, label: '代理实时流量趋势' });
	if (Math.max.apply(null, counts) !== Math.min.apply(null, counts)) h += '<div class="tw-small tw-muted">活跃连接趋势：' + hist.slice(-12).map(function (x) { return x.count; }).join(' → ') + '</div>';
	el.innerHTML = h;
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
	MH.proxyMap = p;
	var h = '';
	names.forEach(function (name, i) {
		var g = p[name], opts = '';
		(g.all || []).forEach(function (n) {
			var label = n + (p[n] && p[n].type ? '　[' + p[n].type + ']' : '');
			opts += '<option value="' + TW.esc(n) + '" data-label="' + TW.esc(label) + '"' + (n === g.now ? ' selected' : '') + '>' + TW.esc(label) + '</option>';
		});
		var open = i === 0 ? ' open' : '';
		var row = '<div style="display:grid;grid-template-columns:minmax(0,1fr) auto;gap:8px;align-items:center;margin:10px 0"><select id="mh-sel-' + i + '" style="width:100%;min-width:0">' + opts + '</select>' +
			'<div style="white-space:nowrap"><button type="button" class="tw-btn tw-btn-sm" onclick="mh_switch(' + i + ')">切换</button> ' +
			'<button type="button" class="tw-btn tw-btn-sm" onclick="mh_delay(' + i + ')">测延迟</button> ' +
			'<button type="button" class="tw-btn tw-btn-sm" id="mh-delay-all-' + i + '" onclick="mh_delay_all(' + i + ',false)">全部测延迟</button> ' +
			'<button type="button" class="tw-btn tw-btn-sm tw-btn-primary" id="mh-auto-' + i + '" onclick="mh_delay_all(' + i + ',true)">自动选最快</button></div></div>' +
			'<div class="tw-small tw-muted">当前：<b>' + TW.esc(g.now || '--') + '</b>　延迟：<span id="mh-lat-' + i + '">--</span>　<span id="mh-delay-all-status-' + i + '"></span></div>';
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

/* 全部测延迟：小并发分批执行，避免同时向路由器发上百个请求；结果直接写回对应选项。 */
function mh_delay_all(i, auto) {
	var btn = TW.$('mh-delay-all-' + i), out = TW.$('mh-delay-all-status-' + i), sel = TW.$('mh-sel-' + i);
	var autoBtn = TW.$('mh-auto-' + i), bestNode = '', bestDelay = 1e12;
	var group = MH.groups[i], g = MH.proxyMap && MH.proxyMap[group];
	if (!btn || !out || !sel || !g || !g.all || !g.all.length || btn.disabled || (auto && autoBtn && autoBtn.disabled)) return;
	var queue = g.all.slice(), total = queue.length, done = 0, ok = 0, active = 0, limit = 5;
	btn.disabled = true; if (autoBtn) autoBtn.disabled = true; btn.textContent = '测试中…';
	function setOption(name, suffix) {
		for (var k = 0; k < sel.options.length; k++) if (sel.options[k].value === name) {
			var base = sel.options[k].getAttribute('data-label') || name;
			sel.options[k].textContent = base + ' · ' + suffix;
			break;
		}
	}
	function progress() { out.textContent = '已完成 ' + done + ' / ' + total + '，可用 ' + ok + ' 个'; }
	function finish() {
		btn.disabled = false; btn.textContent = '重新测全部'; if (autoBtn) autoBtn.disabled = false;
		if (auto && bestNode) {
			out.innerHTML = '<span class="tw-chip info">正在自动切换</span> 最快可用节点延迟 ' + bestDelay + ' ms';
			mh_request('PUT', '/proxies/' + encodeURIComponent(group), { name: bestNode }).then(function () {
				out.innerHTML = '<span class="tw-chip ok">已自动选择最快</span> ' + TW.esc(bestNode) + ' · ' + bestDelay + ' ms';
				if (TW.toast) TW.toast('已切换到最快可用节点', 'ok');
				setTimeout(function () { mh_refresh(false); }, 700);
			}).catch(function (e) { out.innerHTML = '<span class="tw-chip bad">切换失败</span> ' + TW.esc(e.message || ''); });
		} else {
			out.innerHTML = '<span class="tw-chip ok">完成</span> 可用 ' + ok + ' / ' + total + ' 个节点';
			if (TW.toast) TW.toast(auto ? '没有可自动切换的可用节点' : '全部节点测试完成：可用 ' + ok + ' 个', ok ? 'ok' : 'warn');
		}
	}
	function launch() {
		while (active < limit && queue.length) {
			(function (name) {
				active++; setOption(name, '测试中…'); progress();
				mh_request('GET', '/proxies/' + encodeURIComponent(name) + '/delay?timeout=4500&url=' + encodeURIComponent('https://www.gstatic.com/generate_204')).then(function (r) {
					if (r && r.delay) { ok++; setOption(name, r.delay + ' ms'); if (r.delay < bestDelay) { bestDelay = r.delay; bestNode = name; } } else setOption(name, '不可用');
				}).catch(function () { setOption(name, '超时/不可用'); }).then(function () {
					active--; done++; progress();
					if (done >= total) finish(); else launch();
				});
			})(queue.shift());
		}
	}
	progress(); launch();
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
