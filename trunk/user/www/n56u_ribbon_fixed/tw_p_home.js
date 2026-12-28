/* padavan 总览：网络现在好不好？要注意什幺？（docs/HANDOFF-UI.md 5.5） */
var HM = { health: null, open: null, tick: 0, cpuHist: [], routerHist: [] };

function page_init() {
	var U = TW;
	var actions = U.button('一键诊断', { primary: true, icon: 'search', onclick: "location.href='tw_diag.asp?run=1'" }) +
		U.button('分享 Wi-Fi', { icon: 'qr', onclick: 'hm_share()' }) +
		U.button('重新连接', { icon: 'restart', onclick: 'TW.wanReconnect()', title: '重新连接互联网' });
	var h = U.pageHead({ title: '网络总览', sub: '<span id="hm-sub">' + U.esc(U.unent(NV.productid)) + '</span>', actions: actions });
	h += '<section class="tw-card" id="hm-health" aria-label="网络健康状态">' + U.stateBox('loading') + '</section>';
	h += '<div id="hm-notices"></div><div id="hm-ap" hidden></div>';
	var trendsCard = U.card({ id: 'hm-trends', title: '网络质量趋势（24 小时）', extra: '<a href="tw_diag.asp#latency">详细诊断</a>', bodyId: 'hm-trends-body', body: U.stateBox('loading') });
	/* 先回答“能不能上网、哪些设备在线、Wi-Fi 是否正常”，路由器底层指标放在后面。 */
	var internetCard = U.card({ id: 'hm-internet-card', title: '实时流量与 24 小时趋势', extra: '<a href="tw_internet.asp">连接设置</a>', bodyId: 'hm-wan', body: U.stateBox('loading') });
	var wifiCard = U.card({ title: 'Wi-Fi 状态', extra: '<a href="tw_wifi.asp">管理 Wi-Fi</a>', bodyId: 'hm-wifi', body: U.stateBox('loading') });
	var devicesCard = U.card({ title: '在线设备', extra: '<a href="tw_devices.asp">查看全部</a>', bodyId: 'hm-dev', body: U.stateBox('loading') });
	var routerCard = U.card({ id: 'hm-router-card', title: '路由器负载', extra: '<a href="tw_system.asp">系统信息</a>', bodyId: 'hm-router', body: U.stateBox('loading') });
	/* 一屏式仪表盘：压缩卡片高度并以三列瀑布流排列，趋势、流量、Wi‑Fi、设备、负载、DNS 同屏可见。 */
	/* 第一行路由器负载独立全宽，第二行两张趋势卡，第三行设备、Wi-Fi、DNS 常用卡。 */
	h += '<div class="hm-dashboard hm-router-row">' + routerCard + '</div>';
	h += '<div class="hm-dashboard hm-trends-row">' + trendsCard + internetCard + '</div>';
	h += '<div class="hm-dashboard hm-common-grid">' + devicesCard + wifiCard + '</div>';
	/* 外出连回家：只有开着 WireGuard 服务器时才显示 */
	if (hm_vpn_on()) h += U.card({ title: '外出连回家', extra: '<a href="tw_remote.asp#vpn">管理 VPN</a>', bodyId: 'hm-vpn', body: U.stateBox('loading') });
	U.mount(h);
	AP.draw = hm_ap;

	U.poll(function () {
		var slow = (HM.tick++ % 6) == 0;	/* 每 30 秒更新一次的区块 */
		var lat = slow ? U.api('latency').then(hm_latency) : Promise.resolve();
		var jobs = [U.api('health').then(hm_health), lat.then(function () { return U.api('wan'); }).then(hm_wan_now), U.api('router').then(hm_router),
			U.api('roam').then(function (r) { AP.r = r; if (!AP.drag) hm_ap(); })];
		if (slow) jobs.push(U.api('wifi').then(hm_wifi), U.api('devices').then(hm_devices), U.api('dns').then(hm_dns));
		if (slow && hm_vpn_on()) jobs.push(U.api('vpn').then(hm_vpn));
		return Promise.all(jobs);
	}, 5000);
}

/* ---------- AP 拓扑图：找到两台以上才显示 ---------- */
function hm_ap() {
	var U = TW, e = U.$('hm-ap'), n = ap_list().length;
	e.hidden = n < 2;
	if (n < 2) return;
	U.set('hm-ap', U.card({ title: '家里的 AP', extra: '<a href="tw_ap.asp">管理</a>', cls: 'tw-ap-mapcard', body: ap_map() + '<div id="ap-detail">' + ap_detail() + '</div>' }));
}

/* ---------- 健康路径 ---------- */
var HM_SEG_ICON = { device: 'devices', wifi: 'wifi', router: 'router', isp: 'isp', internet: 'globe', dns: 'dns' };
/* 健康路径每一段「查看详情」带去的地方（状态正常、没有建议动作时也要有路可走） */
var HM_SEG_GO = { device: ['tw_devices.asp', '查看设备清单'], wifi: ['tw_wifi.asp#channel', '查看 Wi-Fi 频道与干扰'], router: ['#hm-router-card', '查看路由器负载'],
	isp: ['tw_internet.asp#isp', '查看连接方式'], internet: ['tw_diag.asp#latency', '查看延迟与丢包记录'], dns: ['tw_internet.asp#dns', '查看 DNS 设置'] };
function hm_health(r) {
	var U = TW, g = U.guard(r);
	if (g) { U.set('hm-health', g); return; }
	HM.health = r;
	var h = U.conclusion({ state: r.level, title: r.headline, sub: r.partial ? (r.has_latency ? '依设备、Wi-Fi、连接、延迟与 DNS 的数据判断；详细记录在「诊断」页' : '依路由器现有的数据判断（延迟数据还没有，详细记录在「诊断」页）') : '' });
	/* 一眼看懂：把最重要的四个结论做成可视化状态块，点一下进入对应详情。 */
	var segs = {}, glance = [['internet', '上网', 'tw_internet.asp'], ['wifi', 'Wi-Fi', 'tw_wifi.asp'], ['device', '在线设备', 'tw_devices.asp'], ['router', '路由器', 'tw_system.asp']];
	(r.segments || []).forEach(function (s) { segs[s.id] = s; });
	h += '<div class="hm-glance" aria-label="关键状态速览">' + glance.filter(function (g) { return segs[g[0]]; }).map(function (g) {
		var s = segs[g[0]], ico = { ok: 'check', warn: 'alert', bad: 'alert', unknown: 'info', off: 'info' }[s.state] || 'info';
		return '<a class="hm-glance-item tw-s-' + s.state + '" href="' + g[2] + '"><span class="hm-glance-icon">' + U.icon(ico, 18) + '</span><span class="hm-glance-text"><span class="hm-glance-label">' + g[1] + ' · ' + U.esc(U.STATE_LABEL[s.state] || s.state) + '</span><b>' + U.esc(s.label) + '</b><small>' + U.esc(s.summary) + '</small></span></a>';
	}).join('') + '</div>';
	h += '<details class="hm-path-more"><summary>查看逐段详情与建议</summary><ol class="tw-path" aria-label="从设备到互联网的每一段">';
	(r.segments || []).forEach(function (s) {
		h += '<li><button type="button" class="tw-path-btn" aria-expanded="' + (HM.open == s.id ? 'true' : 'false') + '" aria-controls="hm-detail" onclick="hm_toggle(\'' + s.id + '\')">' +
			'<span class="tw-path-top">' + U.icon(HM_SEG_ICON[s.id] || 'info', 16) + U.esc(s.label) + U.dot(s.state) + '</span>' +
			'<span class="tw-path-sum">' + U.esc(s.summary) + '</span></button></li>';
	});
	h += '</ol><div id="hm-detail" class="tw-path-detail" ' + (HM.open ? '' : 'hidden') + '>' + hm_detail() + '</div></details>';
	h += '<div class="hm-dns-inline" id="hm-dns-inline"><span class="tw-chip info">DNS</span><span class="tw-small tw-muted">正在读取 DNS 状态…</span></div>';
	U.set('hm-health', h);
	if (HM.dns) hm_dns(HM.dns);

	var n = r.notices || [];
	U.set('hm-notices', n.length ? '<div class="tw-notices" aria-label="值得注意">' + n.slice(0, 3).map(function (x) {
		return '<a class="tw-notice" href="' + U.esc(x.href || '#') + '">' + U.dot(x.level) +
			'<span class="tw-notice-text"><span class="tw-notice-title">' + U.esc(x.title) + '</span><span class="tw-notice-ev">' + U.esc(x.evidence || '') + '</span></span>' +
			'<span class="tw-notice-go">' + U.esc(x.action || '查看') + U.icon('chevron', 16) + '</span></a>';
	}).join('') + '</div>' : '');
}
function hm_detail() {
	var U = TW, r = HM.health;
	if (!r || !HM.open) return '';
	var s = (r.segments || []).filter(function (x) { return x.id == HM.open; })[0];
	if (!s) return '';
	var h = '<div class="tw-inline">' + U.chip(s.state) + '<b>' + U.esc(s.label) + '：' + U.esc(s.summary) + '</b></div>';
	if (s.evidence) h += '<div class="tw-small tw-muted">' + U.esc(s.evidence) + '</div>';
	var acts = s.actions || [], go = HM_SEG_GO[s.id];
	h += '<div class="tw-actions">' + acts.map(function (a) {
		if (a.href == '#reconnect') return U.button(a.label, { small: true, onclick: 'TW.wanReconnect()' }) + (a.cost ? '<span class="tw-cost">' + U.esc(a.cost) + '</span>' : '');
		return U.button(a.label, { small: true, href: a.href }) + (a.cost ? '<span class="tw-cost">' + U.esc(a.cost) + '</span>' : '');
	}).join('');
	if (go && !acts.some(function (a) { return a.href == go[0]; })) h += U.button(go[1], { small: true, href: go[0] });
	return h + '</div>';
}
function hm_toggle(id) {
	HM.open = (HM.open == id) ? null : id;
	var d = TW.$('hm-detail');
	if (d) { d.innerHTML = hm_detail(); d.hidden = !HM.open; }
	var btns = document.querySelectorAll('#hm-health .tw-path-btn');
	for (var i = 0; i < btns.length; i++) btns[i].setAttribute('aria-expanded', btns[i].getAttribute('onclick').indexOf("'" + HM.open + "'") > 0 ? 'true' : 'false');
}

/* ---------- 互联网 ---------- */
var HM_LAT = null;
function hm_varies(values) { var v = (values || []).filter(function (x) { return x != null; }); return v.length > 1 && Math.max.apply(null, v) !== Math.min.apply(null, v); }
function hm_latency(r) { HM_LAT = r; hm_trends(r); if (HM.dns) hm_dns(HM.dns); }
/* 延迟、丢包以 24 小时趋势呈现；当前数值仅在图表摘要中辅助说明。 */
function hm_trends(r) {
	var U = TW, el = U.$('hm-trends-body'); if (!el) return;
	if (!r || r.available === false) { el.innerHTML = U.stateBox('unavailable', r && r.reason == 'disabled' ? '延迟监测已关闭，暂时没有趋势数据' : '这个固件没有网络质量监测'); return; }
	var colors = ['#2563EB', '#0D9488', '#D97706', '#7C3AED'];
	var rawRows = (r.targets || []).filter(function (t) { return t.host && t.series && t.series.values && t.series.values.some(function (x) { return x != null; }); });
	var rows = rawRows.filter(function (t) { return hm_varies(t.series.values); });
	var hasCurrent = (r.targets || []).some(function (t) { return t.host && t.current_ms != null; });
	if (!rawRows.length && !hasCurrent) { el.innerHTML = U.stateBox('warming', r.warming_up ? '正在采集延迟与丢包数据，路由器完成校时后开始绘制 24 小时趋势' : '趋势数据正在采集，稍后自动更新'); return; }
	var h = '';
	if (rows.length) h += U.chart({ series: rows.map(function (t, i) { return { values: t.series.values, color: colors[i % colors.length], label: t.label }; }), step: rows[0].series.step, start: rows[0].series.start,
		height: 84, min: 0, fmt: function (v) { return Math.round(v) + ' ms'; }, label: '24 小时延迟趋势' });
	else h += '<div class="hm-trend-note"><b>延迟保持平稳</b> · 当前没有变化趋势，出现波动后自动显示曲线。</div>';
	var loss = (r.targets || []).filter(function (t) { return t.host && t.loss && hm_varies(t.loss.values) && t.loss.values.some(function (x) { return x > 0; }); });
	if (loss.length) h += U.chart({ series: loss.map(function (t) { return { values: t.loss.values, color: '#E11D48', label: t.label + ' 丢包', area: true }; }), step: loss[0].loss.step, start: loss[0].loss.start,
			height: 64, min: 0, fmt: function (v) { return U.num(v, 1) + ' %'; }, label: '24 小时丢包趋势' });
	h += '<div class="hm-lat-grid">' + (r.targets || []).filter(function (t) { return t.host && t.current_ms != null; }).map(function (t) {
		return '<div class="hm-lat-item"><span>' + U.esc(t.label) + '</span><b>' + U.num(t.current_ms, 1) + '<small> ms</small></b></div>';
	}).join('') + '</div>';
	h += '<div class="hm-trend-note"><b>整体丢包 ' + U.num(r.loss_pct || 0, 1) + '%</b> · 趋势异常时查看详细诊断</div>';
	el.innerHTML = h;
}
function hm_wan_now(r) {
	var U = TW, g = U.guard(r);
	if (g) { U.set('hm-wan', g); return; }
	HM.wan = r;
	if (HM.dns) hm_dns(HM.dns);
	var down = U.fmtRate(r.rx_kbps), up = U.fmtRate(r.tx_kbps);
	var sqm = (typeof found_app_sqm == 'function' && found_app_sqm()) ? 'tw_sqm.asp#sq-status-card' : '';
	var h = '';
	if (!r.connected) {
		h += '<div class="tw-note tw-s-bad"><b>互联网没有连接。</b>' + U.esc(r.last_error || '') + ' <a href="tw_internet.asp">检查连接设置</a></div>';
	}
	var planRef = function (kbps, plan) {
		if (!plan || kbps == null) return '';
		var p = Math.round(kbps / plan * 100);
		return '方案的 ' + p + ' %（' + U.rateText(plan) + '）';
	};
	h += '<div class="tw-grid-metrics">';
	h += U.metric({ label: '实时下载', value: down.v, unit: down.u, state: 'down', href: sqm, ref: planRef(r.rx_kbps, r.plan_down_kbps) || (r.rx_kbps == null ? '计算中…' : '') });
	h += U.metric({ label: '实时上传', value: up.v, unit: up.u, state: 'up', href: sqm, ref: planRef(r.tx_kbps, r.plan_up_kbps) });
	var L = HM_LAT;
	if (L && L.available !== false && !L.warming_up && L.current_ms != null) {
		var st = L.current_ms > L.baseline_ms * 3 + 20 ? 'bad' : (L.current_ms > L.baseline_ms * 1.8 + 10 ? 'warn' : '');
		h += U.metric({ label: '当前延迟', value: U.num(L.current_ms), unit: 'ms', state: st, href: 'tw_diag.asp#latency', ref: '平常 ' + U.num(L.baseline_ms) + ' ms' + (L.loss_pct ? '、丢包 ' + L.loss_pct + ' %' : '') });
	} else {
		h += U.metric({ label: '当前延迟', value: '--', href: 'tw_diag.asp#latency', ref: L && L.warming_up ? '数据收集中' : L && L.available !== false ? '连不到检测目标' : (L && L.reason == 'disabled' ? '延迟监测已关闭' : '这个固件没有延迟监测') });
	}
	h += '</div>';
	/* 第一行右侧趋势卡：实时值在上，24 小时上下行趋势在下。 */
	if (r.series && r.series.down_kbps) {
		var s = r.series, mbps = function (a) { return a.map(function (x) { return x == null ? null : x / 1000; }); };
		var downV = mbps(s.down_kbps), upV = mbps(s.up_kbps || []);
		if (hm_varies(downV) || hm_varies(upV)) h += U.chart({ series: [{ values: downV, color: 'var(--down)', label: '下载', area: true }, { values: upV, color: 'var(--up)', label: '上传' }],
				step: s.step, start: s.start, height: 52, min: 0, guide: r.plan_down_kbps ? { value: r.plan_down_kbps / 1000, label: '方案 ' + U.rateText(r.plan_down_kbps) } : null,
				fmt: function (v) { return U.num(v, v < 10 ? 1 : 0) + ' Mbps'; }, label: '24 小时互联网流量趋势' });
		else h += '<div class="hm-trend-note"><b>流量平稳</b> · 当前没有变化趋势，有波动后自动显示曲线。</div>';
	} else h += '<div class="tw-small tw-muted">24 小时流量趋势采集中</div>';
	if (r.connected) {
		var conn = '';
		if (r.ip4) conn = (U.isPrivateIp(r.ip4) || U.isCgnatIp(r.ip4) ? '内网地址 ' : '公网 IP ') + r.ip4;
		h += '<div class="hm-trend-note"><b>连接正常</b>' + (conn ? ' · ' + U.esc(conn) : '') + '</div>';
	}
	U.set('hm-wan', h);
}

/* ---------- 路由器 ---------- */
function hm_router(r) {
	var U = TW, g = U.guard(r);
	if (g) { U.set('hm-router', g); return; }
	var cpuSt = r.cpu_pct > 90 ? 'bad' : (r.cpu_pct > 75 ? 'warn' : '');
	var newSample = false, now = Date.now() / 1000, last = HM.routerHist[HM.routerHist.length - 1];
	if (!last || now - last.t >= 4) {
		HM.routerHist.push({ t: now, cpu: r.cpu_pct == null ? null : Number(r.cpu_pct), mem: r.mem_used_pct == null ? null : Number(r.mem_used_pct), conn: r.conntrack_count == null ? null : Number(r.conntrack_count), upt: r.uptime_s == null ? null : Number(r.uptime_s) });
		newSample = true;
		while (HM.routerHist.length > 60 || (HM.routerHist.length && now - HM.routerHist[0].t > 300)) HM.routerHist.shift();
	}
	if (r.cpu_pct != null) {
		if (newSample) HM.cpuHist.push({ t: now, v: Number(r.cpu_pct) });
		while (HM.cpuHist.length > 60 || (HM.cpuHist.length && now - HM.cpuHist[0].t > 300)) HM.cpuHist.shift();
	}
	var cpuSeries = (r.cpu_series && r.cpu_series.values) ? r.cpu_series.values : HM.cpuHist.map(function (x) { return x.v; });
	var memSeries = HM.routerHist.map(function (x) { return x.mem; }).filter(function (x) { return x != null; });
	var connSeries = HM.routerHist.map(function (x) { return x.conn; }).filter(function (x) { return x != null; });
	var uptSeries = HM.routerHist.map(function (x) { return x.upt; }).filter(function (x) { return x != null; });
	var usefulTrend = function (a) { var v = a.filter(function (x) { return x != null; }); return v.length > 1 && Math.max.apply(null, v) !== Math.min.apply(null, v) ? a : null; };
	var cpuSpark = usefulTrend(cpuSeries), memSpark = usefulTrend(memSeries), connSpark = usefulTrend(connSeries), uptSpark = usefulTrend(uptSeries);
	var memSt = r.mem_used_pct > 90 ? 'bad' : (r.mem_used_pct > 80 ? 'warn' : '');
	var ct = r.conntrack_count, cm = r.conntrack_max, ctp = ct && cm ? Math.round(ct / cm * 100) : null;
	/* accel_conn＝[软件加速, 硬件加速] 的连接数，-1＝没开 */
	var ac = r.accel_conn || [-1, -1], acn = Math.max(ac[0], 0) + Math.max(ac[1], 0);
	var acs = ac[0] < 0 && ac[1] < 0 ? '' : '加速中 ' + U.num(acn) + ' 条';
	var h = '<div class="tw-grid-metrics">';
	h += U.metric({ label: cpuSpark ? 'CPU 使用率趋势' : 'CPU 使用率', value: r.cpu_pct == null ? '--' : r.cpu_pct, unit: r.cpu_pct == null ? '' : '%', state: cpuSt, ref: r.load ? '负载 ' + r.load.join(' / ') + (cpuSpark ? ' · 近 5 分钟' : (cpuSeries.length > 1 ? ' · 当前稳定' : ' · 采样中')) : '', spark: cpuSpark, sparkColor: 'var(--accent)' });
	h += U.metric({ label: memSpark ? '内存占用趋势' : '内存占用', value: r.mem_used_pct == null ? '--' : r.mem_used_pct, unit: '%', state: memSt, ref: r.mem_total_kb ? '共 ' + U.fmtBytes(r.mem_total_kb * 1024) + (memSpark ? ' · 近 5 分钟' : (memSeries.length > 1 ? ' · 当前稳定' : ' · 采样中')) : '', spark: memSpark, sparkColor: 'var(--good)' });
	h += U.metric({ label: connSpark ? '活跃连接趋势' : '活跃连接数', value: ct == null ? '--' : U.num(ct), state: ctp > 90 ? 'bad' : (ctp > 75 ? 'warn' : ''), ref: (cm ? '上限 ' + U.num(cm) + (ctp != null ? '（' + ctp + ' %）' : '') : '') + (acs ? (cm ? ' · ' : '') + acs : ''), spark: connSpark, sparkColor: 'var(--up)' });
	h += U.metric({ label: uptSpark ? '运行时间趋势' : '稳定运行', value: U.fmtUp(r.uptime_s), ref: uptSpark ? '近 5 分钟连续上升' : '持续稳定运行', spark: uptSpark, sparkColor: '#6366F1' });
	if (r.temp_c != null) h += U.metric({ label: '温度', value: U.num(r.temp_c), unit: '°C', state: r.temp_c > 85 ? 'bad' : (r.temp_c > 75 ? 'warn' : '') });
	h += '</div>';
	U.set('hm-router', h);
	var sub = TW.$('hm-sub');
	if (sub) sub.textContent = U.unent(NV.productid) + ' · 已运行 ' + U.fmtUp(r.uptime_s) + ' · 固件 ' + U.unent(NV.firmver);
}

/* ---------- Wi-Fi ---------- */
function hm_wifi(r) {
	var U = TW, g = U.guard(r);
	if (g) { U.set('hm-wifi', g); return; }
	var h = '';
	if (r.bands) {
		h += U.table({ cols: [{ key: 'band', label: '频段', cls: 'tw-cell-main' }, { key: 'ch', label: '频道' }, { key: 'n', label: '设备' }, { key: 'busy', label: '忙碌程度' }],
			rows: r.bands.map(function (b) {
				var busy = b.busy_pct == null ? '<span class="tw-muted">--</span>' : U.chip(b.busy_pct > 70 ? 'bad' : (b.busy_pct > 50 ? 'warn' : 'ok'), b.busy_pct + ' %');
				return { band: '<b>' + (b.id == '5' ? '5 GHz' : '2.4 GHz') + '</b><span class="tw-dev-sub">' + U.esc(b.ssid) + '</span>',
					ch: b.enabled ? b.channel + (b.auto_channel ? '（自动）' : '') : '关闭', n: b.enabled ? b.clients : '--', busy: busy };
			}) });
		if (r.guest) h += '<div class="tw-small tw-muted">IoT 网络：' + (r.guest.enabled ? '打开（' + U.esc(r.guest.ssid) + '）' : '关闭') + '</div>';
	} else {
		var row = function (id, name) {
			var on = r.radio[id], ch = r.channel[id];
			return { band: '<b>' + name + '</b><span class="tw-dev-sub">' + U.esc(id == '5' ? NV.wl_ssid : NV.rt_ssid) + '</span>',
				ch: on ? (ch == '0' ? '自动' : ch) : '关闭', n: on && r.clients_band ? r.clients_band[id] + ' 台' : '--' };
		};
		/* 频道忙碌程度：闭源驱动拿不到，不做（ROADMAP D6）；改显示各频段设备数 */
		h += U.table({ cols: [{ key: 'band', label: '频段', cls: 'tw-cell-main' }, { key: 'ch', label: '频道' }].concat(r.clients_band ? [{ key: 'n', label: '设备' }] : []),
			rows: [row('2.4', '2.4 GHz'), row('5', '5 GHz')] });
		h += '<div class="tw-small tw-muted">Wi-Fi 设备共 ' + r.clients_total + ' 台；IoT 网络：' + (r.guest['2.4'] || r.guest['5'] ? '打开' : '关闭') + '</div>';
	}
	U.set('hm-wifi', h);
}

/* ---------- 设备 ---------- */
var HM_TYPE_ICON = { phone: 'phone', computer: 'computer', tv: 'tv', game: 'game', iot: 'iot', nas: 'nas', camera: 'camera', router: 'router', other: 'other' };
function hm_devices(r) {
	var U = TW, g = U.guard(r);
	if (g) { U.set('hm-dev', g); return; }
	var on = (r.devices || []).filter(function (d) { return d.online; });
	var rank = function (d) { var s = U.signal(d.signal_dbm).state; return (s == 'bad' ? 0 : s == 'warn' ? 1 : 2) * 10 + (d.disconnects_today ? 0 : 1); };
	on.sort(function (a, b) { return rank(a) - rank(b); });
	var wifi = on.filter(function (d) { return d.conn == 'wifi' || d.conn == 'guest'; }).length;
	var h = '<div class="tw-grid-metrics">' +
		U.metric({ label: '在线', value: on.length, unit: '台', href: 'tw_devices.asp' }) +
		U.metric({ label: 'Wi-Fi', value: wifi, unit: '台', href: 'tw_devices.asp?filter=wifi' }) +
		U.metric({ label: r.partial ? '有线/暂离' : '有线', value: on.length - wifi, unit: '台', href: 'tw_devices.asp?filter=wired' }) + '</div>';
	h += '<div class="hm-dev-list">' + on.slice(0, 3).map(hm_dev_row).join('') + '</div>';
	U.set('hm-dev', h);
}
function hm_dev_row(d) {
	var U = TW, sg = U.signal(d.signal_dbm), sub = [];
	if (d.conn == 'wired') sub.push('有线');
	else if (d.conn == 'wired_guess') sub.push('有线或刚离开 Wi-Fi');
	else if (d.conn == 'guest') sub.push('IoT Wi-Fi');
	else sub.push(d.band ? d.band + ' GHz' : 'Wi-Fi');
	if (d.signal_dbm != null) sub.push(d.signal_dbm + ' dBm');
	if (d.ip) sub.push(d.ip);
	var st = d.conn == 'wired' ? U.chip('ok', '有线') : (d.signal_dbm != null ? U.chip(sg.state, '信号' + sg.label) : '');
	return '<a class="tw-notice" style="background:none;padding:8px 0;border-top:1px solid var(--line);border-radius:0" href="tw_devices.asp?mac=' + encodeURIComponent(d.mac) + '">' +
		'<span class="tw-dev-ico">' + U.brandIcon(d.brand, HM_TYPE_ICON[d.type] || 'other') + '</span>' +
		'<span class="tw-notice-text"><span class="tw-notice-title">' + U.esc(d.name || d.hostname || U.maskMac(d.mac)) + '</span><span class="tw-notice-ev tw-num">' + U.esc(sub.join(' · ')) + '</span></span>' + st + '</a>';
}

/* ---------- DNS ---------- */
function hm_dns(r) {
	var U = TW, g = U.guard(r, { unavailable: '这个固件没有智能 DNS' });
	if (g) { U.set('hm-dns', g); return; }
	HM.dns = r;
	var targets = ((HM_LAT && HM_LAT.targets) || []).filter(function (t) { return t.id != 'gw' && t.current_ms != null; });
	var fastest = targets.length ? Math.min.apply(null, targets.map(function (t) { return t.current_ms; })) : null;
	var st, title, mode, servers, latLabel, latValue;
	if (!r.enabled) {
		st = fastest == null ? 'ok' : (fastest > 250 ? 'bad' : (fastest > 100 ? 'warn' : 'ok'));
		title = fastest != null && fastest > 250 ? 'DNS 响应偏慢' : 'DNS 正常';
		mode = '运营商自动分配';
		servers = (HM.wan && HM.wan.dns && HM.wan.dns.length ? HM.wan.dns.join('、') : '由上游光猫自动分配');
		latLabel = '公共 DNS 最快'; latValue = fastest;
	} else if (!r.running) {
		st = 'bad'; title = 'DNS 服务未运行'; mode = '智能 DNS'; servers = '服务未启动'; latLabel = '公共 DNS 最快'; latValue = fastest;
	} else {
		st = r.healthy ? 'ok' : 'warn'; title = r.healthy ? 'DNS 正常' : 'DNS 响应异常';
		mode = r.healthy ? '智能 DNS' : '临时备用：运营商 DNS';
		var ups = (r.upstreams || []).filter(function (u) { return u.ok && !u.paused; });
		servers = ups.length ? ups.slice(0, 2).map(function (u) { return u.name; }).join('、') + (ups.length > 2 ? ' 等 ' + ups.length + ' 个上游' : '') : (HM.wan && HM.wan.dns ? HM.wan.dns.join('、') : '自动选择上游');
		latLabel = '缓存响应'; latValue = r.p50_ms != null ? r.p50_ms : fastest;
	}
	var latHtml = latValue == null ? '--' : U.num(latValue, latValue < 10 ? 1 : 0) + '<small> ms</small>';
	var h = '<div class="hm-dns-layout"><div class="hm-dns-primary"><div class="tw-inline">' + U.dot(st) + '<b>' + title + '</b></div>' +
		'<div class="hm-dns-row"><span>当前方式</span><b>' + U.esc(mode) + '</b></div>' +
		'<div class="hm-dns-row"><span>服务器</span><b title="' + U.esc(servers) + '">' + U.esc(servers) + '</b></div></div>' +
		'<div class="hm-dns-side"><div class="hm-dns-latency"><small>' + latLabel + '</small><b>' + latHtml + '</b></div>' +
		'<div class="hm-dns-buttons"><button type="button" class="tw-btn tw-btn-sm" id="hm-dns-test" onclick="hm_dns_test()">测试</button>' +
		U.button('设置', { small: true, href: 'tw_internet.asp#dns' }) + '</div></div></div>';
	if (r.queries != null) {
		h += '<div class="tw-small tw-muted">今日查询 ' + U.num(r.queries) + ' 次 · 拦截广告与追踪 ' + U.num(r.blocked) + ' 次' + (r.cdn_rewrites ? ' · CDN 优化 ' + U.num(r.cdn_rewrites) + ' 次' : '') + '</div>';
	} else if (r.enabled) {
		h += '<div class="tw-partial">' + U.icon('info', 14) + '<span>' + (r.running ? '智能 DNS 的统计暂时读不到（可能正在重新启动）' : '智能 DNS 没有运行，没有统计') + '</span></div>';
	}
	U.set('hm-dns-inline', '<div class="hm-dns-embedded"><span class="hm-dns-inline-title">DNS</span>' + h + '</div>');
}
function hm_dns_test() {
	var b = TW.$('hm-dns-test'); if (!b || b.disabled) return;
	b.disabled = true; b.textContent = '测试中…';
	TW.api('latency').then(function (r) {
		HM_LAT = r; hm_latency(r); if (HM.dns) hm_dns(HM.dns);
		var ok = r && r.available !== false && r.targets && r.targets.some(function (t) { return t.id != 'gw' && t.current_ms != null; });
		TW.toast(ok ? 'DNS 检测完成' : 'DNS 检测失败，请查看诊断', ok ? 'ok' : 'bad');
	}, function () { TW.toast('DNS 检测失败，请稍后重试', 'bad'); });
}

/* ---------- 外出连回家（WireGuard 服务器） ---------- */
function hm_vpn_on() {
	return NV.wgs_on == '1' && !(typeof found_app_wireguard == 'function' && !found_app_wireguard());
}
function hm_vpn(r) {
	var U = TW;
	if (!r) { U.set('hm-vpn', U.stateBox('loading')); return; }
	if (r._error) { U.set('hm-vpn', U.stateBox('error')); return; }
	var h;
	if (r.available === false && r.reason == 'disabled') {
		/* 页面加载后才被关掉 */
		h = '<div class="tw-inline">' + U.dot('off') + '<b>VPN 服务器关闭</b></div>';
	} else if (r.available === false || !r.peers) {
		/* 固件还没有 vpn 数据接口：只知道有开 */
		h = '<div class="tw-inline">' + U.dot('ok') + '<b>VPN 服务器打开中</b></div>' +
			'<div class="tw-partial">' + U.icon('info', 14) + '<span>读不到谁正在连接（VPN 状态数据暂时无响应）</span></div>';
	} else if (r.running === false) {
		h = '<div class="tw-inline">' + U.dot('bad') + '<b>VPN 服务器没有在运行</b></div>' +
			'<div class="tw-small">设置是打开的，但启动失败。<a href="tw_remote.asp#vpn">查看</a></div>';
	} else {
		var now = Date.now() / 1000;
		var on = r.peers.filter(function (p) { return p.last_handshake_ts && now - p.last_handshake_ts < 180; });
		h = '<div class="tw-inline">' + U.dot(on.length ? 'ok' : 'off') + '<b>' + (on.length ? on.length + ' 台设备连接中' : '目前没有设备连接') + '</b>' +
			'<span class="tw-small tw-muted">共 ' + r.peers.length + ' 台</span></div>';
		if (on.length) h += '<div class="tw-small">' + on.slice(0, 3).map(function (p) { return U.esc(p.name); }).join('、') + (on.length > 3 ? ' 等' : '') + '</div>';
		else if (!r.peers.length) h += '<div class="tw-small tw-muted">还没有设备。<a href="tw_remote.asp#vpn">添加手机或笔记本</a></div>';
		else {
			var last = r.peers.reduce(function (a, p) { return p.last_handshake_ts > (a ? a.last_handshake_ts : 0) ? p : a; }, null);
			h += '<div class="tw-small tw-muted">' + (last ? '最近一次：' + U.esc(last.name) + '（' + U.esc(U.fmtAgo(last.last_handshake_ts)) + '）' : '还没有设备连接过') + '</div>';
		}
	}
	U.set('hm-vpn', h);
}

/* ---------- 分享 Wi-Fi ---------- */
function hm_share() {
	var U = TW, ssid = NV.rt_ssid, psk = NV.rt_psk, auth = NV.rt_auth;
	if (NV.rt_radio != '1' && NV.wl_radio == '1') { ssid = NV.wl_ssid; psk = NV.wl_psk; auth = NV.wl_auth; }
	var body = '<div class="tw-share">' + U.qrSvg(U.wifiQrText(ssid, psk, auth)) +
		'<div class="tw-share-info"><div class="tw-small tw-muted">用手机相机扫描 QR 码就能连接</div>' +
		U.copyField(ssid, '名称') + (psk && auth != 'open' ? U.copyField(psk, '密码', true) : '<div class="tw-small">这个网络没有密码</div>') +
		'<a class="tw-small" href="tw_wifi.asp#guest">旧设备连不上？开 IoT 网络</a></div></div>';
	U.dialog({ title: '分享 Wi-Fi', body: body, ok: '完成', cancel: false });
}
