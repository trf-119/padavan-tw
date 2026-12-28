/* padavan 诊断：哪里出问题？怎么办？（docs/HANDOFF-UI.md 5.5） */
var DG = { result: null, running: false, lat: null, target: 'all' };
var DG_COLORS = ['var(--accent)', 'var(--up)', 'var(--good)', 'var(--muted)'];

function page_init() {
	var U = TW;
	var h = U.pageHead({ title: '诊断', sub: '网络变慢、断线时，逐段找出问题在哪里',
		actions: U.button('开始检查', { primary: true, icon: 'search', id: 'dg-run', onclick: 'dg_run()' }) + U.button('拷贝诊断报告', { icon: 'copy', onclick: 'dg_copy()' }) + U.button('下载报告', { icon: 'download', onclick: 'dg_download()' }) });
	h += '<section class="tw-card" id="dg-result"><p class="tw-small tw-muted">按「开始检查」：依序检查 Wi-Fi → 路由器 → 运营商 → DNS → 网站，每一段都会说明结果与建议。</p></section>';
	h += U.card({ id: 'latency', title: '延迟与丢包（24 小时）', bodyId: 'dg-lat', body: U.stateBox('loading'), extra: '<span id="dg-lat-pick"></span>' });
	h += '<div class="tw-grid-2">' + U.card({ id: 'events', title: '事件时间轴', bodyId: 'dg-events', body: U.stateBox('loading') }) + U.card({ id: 'speedtest', title: '测速', bodyId: 'dg-speed', body: U.stateBox('loading') }) + '</div>';
	h += U.card({ id: 'tools', title: '更多工具', body: '<div class="tw-actions">' + U.button('系统记录', { small: true, href: 'Main_LogStatus_Content.asp' }) + U.button('连接状态表', { small: true, href: 'Main_CTStatus_Content.asp' }) +
		U.button('路由表', { small: true, href: 'Main_RouteStatus_Content.asp' }) + U.button('实时流量', { small: true, href: 'Main_TrafficMonitor_realtime.asp' }) + U.button('网络地图', { small: true, href: 'Main_NetMap.asp' }) + '</div>' });
	h += dg_ww_card();
	h += dg_loop_card();
	U.mount(h);
	dg_bpdu_load();
	if (TW.qs('run') == '1') dg_run();
	U.poll(function () { return Promise.all([U.api('latency').then(function (r) { DG.lat = r; dg_lat(); dg_ww_state(); }), U.api('events').then(dg_events)]); }, 30000);
	dg_speed_load();
}

/* ---------- 断线自动重新连接（tw_wan_watch、tw_wan_watch_sec；rc 的 tw_stats.c，状态在 latency 的 wan_watch） ---------- */
var DG_WW_SECS = [30, 60, 120, 300];
function dg_ww_card() {
	var U = TW, on = NV.wan_watch != '0', sec = +NV.wan_watch_sec || 30;
	if (DG_WW_SECS.indexOf(sec) < 0) DG_WW_SECS.push(sec);
	var b = '<label class="tw-switch"><input type="checkbox" id="dg-ww"' + (on ? ' checked' : '') + '><span class="tw-track"></span>连不出去时自动重新连接（重新拨号）</label>' +
		'<div class="tw-field"><label for="dg-ww-sec">连不出去多久之后重新连接</label><select id="dg-ww-sec" style="width:auto">' +
		DG_WW_SECS.sort(function (a, b) { return a - b; }).map(function (s) { return '<option value="' + s + '"' + (s == sec ? ' selected' : '') + '>' + (s < 60 ? s + ' 秒' : s / 60 + ' 分钟') + '</option>'; }).join('') + '</select></div>' +
		'<p class="tw-small tw-muted">运营商机房维护时，可能拿着 IP 却连不出去，或拨号拿到不能上网的 IP，重新拨号通常就会好。路由器每 10 秒确认阿里 DNS（223.5.5.5）、腾讯 DNS（119.29.29.29）、百度 DNS（180.76.76.76）连不连得到，三个都连不上超过设置的时间，再用网站连接确认一次，确定真的断了才重新连接。重新连接后还是不通，会隔 2、5、10、30 分钟再试，不会一直拨号。没有拿到 IP 时至少等 90 秒，网线没接、固定 IP 不会动作。</p>' +
		'<div class="tw-actions">' + U.button('应用', { small: true, onclick: 'dg_ww_apply()' }) + '</div>' +
		'<div id="dg-ww-state" class="tw-small tw-muted" style="margin-top:12px">读取状态…</div>';
	return U.card({ id: 'wanwatch', title: '断线自动重新连接', body: b });
}
function dg_ww_state() {
	var U = TW, el = U.$('dg-ww-state'), w = DG.lat && DG.lat.wan_watch;
	if (!el) return;
	if (!w) { el.textContent = DG.lat && DG.lat.warming_up ? '数据收集中（开机后约 1 分钟）。' : DG.lat && DG.lat.reason == 'disabled' ? '延迟监测关闭时不会动作。' : '读不到状态。'; return; }
	var S = {
		off: ['off', NV.sw_mode == '3' ? 'AP 模式不需要' : NV.wan_proto == 'static' ? '固定 IP 不会动作' : '已关闭'],
		ok: ['ok', '连外正常'],
		bad: ['warn', '连不出去 ' + w.bad_for + ' 秒，超过 ' + (w.has_ip ? w.sec : Math.max(w.sec, 90)) + ' 秒会重新连接'],
		wait: ['warn', w.next_in ? '刚重新连接过，' + Math.ceil(w.next_in / 60) + ' 分钟内不会再重拨' : '等待中'],
		nolink: ['bad', 'WAN 网线没有连上，不会重新连接'],
		icmp: ['warn', 'ping 不通但网站连得上（可能只是 ping 被挡），不重新连接']
	}[w.state] || ['unknown', w.state];
	var h = '<div class="tw-inline">' + U.dot(S[0]) + '<b>' + U.esc(S[1]) + '</b></div>' +
		'<div style="margin-top:4px">开机以来自动重新连接 ' + (w.total || 0) + ' 次</div>';
	if (w.events && w.events.length) h += '<ul style="margin:6px 0 0;padding-left:18px">' + w.events.map(function (e) {
		return '<li>' + U.esc(U.fmtTime(e.ts, true)) + '：' + (e.has_ip ? '拿着 IP 但连不出去' : '没有拿到 IP') + ' ' + e.secs + ' 秒，重新连接</li>';
	}).join('') + '</ul>';
	el.className = 'tw-small'; el.innerHTML = h;
}
function dg_ww_apply() {
	var U = TW, on = U.$('dg-ww').checked ? '1' : '0', sec = U.$('dg-ww-sec').value;
	if (on == (NV.wan_watch == '0' ? '0' : '1') && sec == (NV.wan_watch_sec || '30')) { U.toast('没有变更'); return; }
	U.apply({ sid: 'General;', fields: { tw_wan_watch: on, tw_wan_watch_sec: sec }, title: '应用断线自动重新连接？',
		impacts: ['不会中断网络，10 秒内生效'] });
}

/* ---------- Wi-Fi 循环保护（tw_wifi_bpdu、tw_wifi_fast；rc 的 tw_wifibpdu.c） ----------
 * 只放开关；触发时的原因与当下状态由路由器写进系统记录（Wi-Fi BPDU）与 /etc/storage/tw-diag/，排错时再看 */
function dg_loop_card() {
	var U = TW, stp = NV.lan_stp != '0', bpdu = NV.wifi_bpdu != '0', fast = NV.wifi_fast != '0';
	var b = '<label class="tw-switch"><input type="checkbox" id="dg-bpdu"' + (bpdu ? ' checked' : '') + '><span class="tw-track"></span>挡掉 Wi-Fi 上的 STP 数据包（避免 Wi-Fi 被误判成循环而中断）</label>' +
		'<label class="tw-switch"><input type="checkbox" id="dg-fast"' + (fast ? ' checked' : '') + '><span class="tw-track"></span>急速连接（Wi-Fi 重新启动后立刻恢复，不等 8 秒）</label>' +
		'<p class="tw-small tw-muted">' + (stp ? '平常不用调整。某个 Wi-Fi 频段收到其他设备的 STP 数据包（家里可能有桥接器或中继器）时，那个频段会自动改回标准保护并记录在系统记录，重启后恢复。急速连接要在「挡掉 Wi-Fi 上的 STP 数据包」开着时才有作用。'
			: '目前 STP 是关闭的（局域网设置），这两个设置不会作用。') + '</p>' +
		'<div class="tw-actions">' + U.button('应用', { small: true, onclick: 'dg_loop_apply()' }) + '</div>' +
		'<div id="dg-bpdu-log" class="tw-small tw-muted" style="margin-top:12px">读取拦截记录…</div>';
	return U.card({ id: 'loop', title: 'Wi-Fi 循环保护', body: b });
}
/* 拦截记录：路由器上的 tw-bpdu-status（只读）——收到的 STP 数据包数、自己挡下的数量、改回标准 STP 的频段、最近 5 次触发的原因 */
function dg_bpdu_load() {
	var U = TW, el = U.$('dg-bpdu-log');
	if (!el) return;
	if (typeof login_safe == 'function' && !login_safe()) { el.textContent = '拦截记录只能在局域网络登录时查看。'; return; }
	var body = 'action_mode=+SystemCmd+&current_page=console_response.asp&next_page=console_response.asp&SystemCmd=tw-bpdu-status';
	fetch('/apply.cgi', { method: 'POST', credentials: 'same-origin', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: body })
		.then(function () { return fetch('/console_response.asp', { cache: 'no-store', credentials: 'same-origin' }); })
		.then(function (x) { return x.text(); })
		.then(function (t) {
			t = t.replace(/<[^>]*>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');
			var kv = {}, ev = [], inEv = false;
			t.split(/\r?\n/).forEach(function (l) {
				if (/^EVENTS\s*$/.test(l)) { inEv = true; return; }
				if (inEv) { if (l.trim()) ev.push(l); return; }
				var m = /^([A-Z]+)=(.*)$/.exec(l.trim()); if (m) kv[m[1]] = m[2].trim();
			});
			if (kv.IN == null) { el.textContent = '读不到拦截记录（固件太旧或路由器无响应）。'; return; }
			var inN = +kv.IN || 0, outN = +kv.OUT || 0, logN = +kv.LOGN || 0, hw = +kv.HWNAT || 0;
			var h = '<div class="tw-inline">' + U.dot(inN || logN ? 'warn' : 'ok') + '<b>' + (inN ? '开机后 Wi-Fi 收到 ' + Number(inN).toLocaleString() + ' 个 STP 数据包（已挡下）' : '开机后 Wi-Fi 没有收到任何 STP 数据包') + '</b></div>' +
				'<ul style="margin:6px 0 0;padding-left:18px">' +
				'<li>自己送往 Wi-Fi 的 STP 数据包挡下 ' + Number(outN).toLocaleString() + ' 个（正常，每 2 秒一个）</li>' +
				(kv.SLOW ? '<li>改回标准 STP 的频段：' + U.esc(kv.SLOW) + '（收过其他设备的 STP 数据包，重启后恢复）</li>' : '') +
				(hw ? '<li>硬件 NAT 保险挡下 ' + Number(hw).toLocaleString() + ' 次（应该是 0，非 0 请回报）</li>' : '') +
				'<li>记录过的触发：' + (logN ? logN + ' 次（存在路由器的 /etc/storage/tw-diag/）' : '没有') + '</li></ul>';
			if (ev.length) h += '<details style="margin-top:6px"><summary>最近几次触发的原因</summary><pre style="white-space:pre-wrap;background:var(--surface-2);color:var(--text);border:0;border-radius:8px;padding:10px;font-size:12px;max-height:240px;overflow:auto">' + U.esc(ev.join('\n')) + '</pre></details>';
			el.className = 'tw-small'; el.innerHTML = h;
		}, function () { el.textContent = '读不到拦截记录（登录逾时？请刷新）。'; });
}
function dg_loop_apply() {
	var U = TW, b = U.$('dg-bpdu').checked, f = U.$('dg-fast').checked;
	/* 开着且原本是 1（只挡收进来的，高端用）就保留 1；其他一律 2（收送都挡，出厂默认） */
	var vb = b ? (NV.wifi_bpdu == '1' ? '1' : '2') : '0', vf = f ? '1' : '0';
	if (vb == (NV.wifi_bpdu || '2') && vf == (NV.wifi_fast || '1')) { U.toast('没有变更'); return; }
	U.apply({ sid: 'LANHostConfig;', fields: { tw_wifi_bpdu: vb, tw_wifi_fast: vf }, title: '应用 Wi-Fi 循环保护？',
		impacts: ['局域网会重新启动，有线与 Wi-Fi 约中断 10～20 秒'] });
}

/* ---------- 一键检查 ---------- */
function dg_run() {
	var U = TW;
	if (DG.running) return;
	DG.running = true;
	var b = U.$('dg-run'); if (b) b.disabled = true;
	var t0 = Date.now();
	U.set('dg-result', U.stateBox('loading', '逐段检查中，约需 30～40 秒…'));
	U.api('diag').then(function (r) {
		DG.running = false; if (b) b.disabled = false;
		var g = U.guard(r);
		if (g) { U.set('dg-result', g); return; }
		r.duration_s = r.duration_s || Math.round((Date.now() - t0) / 1000);
		DG.result = r;
		dg_render(r);
	});
}
function dg_render(r) {
	var U = TW;
	var h = U.conclusion({ state: r.level, title: r.headline, sub: '刚刚检查完成' + (r._source == 'api' ? ' · 耗时 ' + r.duration_s + ' 秒' : '') + (r.partial ? ' · 依路由器现有的数据判断' + (r.has_latency ? '' : '；延迟与丢包数据还没有') + '，邻近干扰请到 Wi-Fi 页扫描' : '') });
	h += '<ol class="tw-timeline" aria-label="逐段检查结果">' + (r.segments || []).map(function (s, i) {
		var acts = (s.actions || []).map(function (a) {
			var btn = a.href == '#reconnect' ? U.button(a.label, { small: true, onclick: 'TW.wanReconnect()' }) : U.button(a.label, { small: true, href: a.href });
			return btn + (a.cost ? '<span class="tw-cost">代价：' + U.esc(a.cost) + '</span>' : '');
		}).join('');
		return '<li class="tw-s-' + s.state + '"><span class="tw-tl-ico tw-num" style="font-size:12px;font-weight:600">' + (i + 1) + '</span><div class="tw-tl-body" style="flex:1">' +
			'<div class="tw-inline">' + U.chip(s.state) + '<b>' + U.esc(s.label) + '</b><span>' + U.esc(s.summary) + '</span>' + (s.metric ? '<span class="tw-num tw-muted" style="margin-left:auto">' + U.esc(s.metric) + '</span>' : '') + '</div>' +
			(s.evidence ? '<div class="tw-tl-meta">' + U.esc(s.evidence) + '</div>' : '') + (acts ? '<div class="tw-actions" style="margin-top:8px">' + acts + '</div>' : '') + '</div></li>';
	}).join('') + '</ol>';
	U.set('dg-result', h);
}

/* ---------- 报告（自动隐藏密码与 Token） ---------- */
function dg_report() {
	var U = TW, r = DG.result;
	var lines = ['星渠 Padavan 诊断报告 · 作者 Niku', '产生时间：' + new Date().toLocaleString('zh-CN', { hour12: false }), '路由器：' + U.unent(NV.productid) + '，固件 ' + U.unent(NV.firmver) + '，运行模式 ' + (NV.sw_mode == '3' ? 'AP' : '路由器'), ''];
	if (r) {
		lines.push('结论：' + r.headline, '');
		(r.segments || []).forEach(function (s) { lines.push('[' + (U.STATE_LABEL[s.state] || s.state) + '] ' + s.label + '：' + s.summary + (s.evidence ? '（' + s.evidence + '）' : '') + (s.metric ? ' ' + s.metric : '')); });
	} else lines.push('（还没有运行一键检查）');
	var L = DG.lat;
	if (L && L.available !== false && L.targets) {
		lines.push('', '延迟：目前 ' + L.current_ms + ' ms，平常 ' + L.baseline_ms + ' ms，丢包 ' + L.loss_pct + ' %');
		L.targets.forEach(function (t) { lines.push('  ' + t.label + '（' + t.host + '）：' + t.current_ms + ' ms，平常 ' + t.baseline_ms + ' ms，丢包 ' + t.loss_pct + ' %'); });
	}
	if (DG.events && DG.events.length) {
		lines.push('', '最近事件：');
		DG.events.slice(0, 15).forEach(function (e) { lines.push('  ' + U.fmtTime(e.ts, true) + ' ' + e.text); });
	}
	lines.push('', '（这份报告不含密码、PPPoE 账号、Token 与设备 MAC 的完整内容）');
	return dg_redact(lines.join('\n'));
}
function dg_redact(t) {
	return t.replace(/(password|passwd|psk|token|secret|密码)\s*[:=：]\s*\S+/gi, '$1: ******')
		.replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '******@******')
		.replace(/\b([0-9A-F]{2}:){3}([0-9A-F]{2}:){2}([0-9A-F]{2})\b/gi, function (m) { return m.slice(0, 8) + ':··:··:' + m.slice(-2); });
}
function dg_copy() {
	var U = TW, t = dg_report();
	var id = 'dg-copy-src', el = U.$(id);
	if (!el) { el = document.createElement('code'); el.id = id; el.style.display = 'none'; document.body.appendChild(el); }
	el.textContent = t;
	var btn = document.createElement('button'); btn.innerHTML = '<span></span>';
	U.copy(id, btn);
	U.toast(DG.result ? '已拷贝诊断报告' : '已拷贝（建议先按「开始检查」）');
}
function dg_download() {
	var a = document.createElement('a');
	a.href = 'data:text/plain;charset=utf-8,' + encodeURIComponent(dg_report());
	a.download = 'xingqu-padavan-diag-' + new Date().toISOString().slice(0, 10) + '.txt';
	document.body.appendChild(a); a.click(); document.body.removeChild(a);
}

/* ---------- 延迟与丢包 ---------- */
function dg_lat_pick(id) { DG.target = id; dg_lat(); }
function dg_lat() {
	var U = TW, r = DG.lat, g = U.guard(r, { unavailable: r && r.reason == 'disabled' ? '延迟监测已关闭（打开后路由器每 10 秒检测一次运营商网关、阿里 DNS、腾讯 DNS、百度 DNS）' : '这个固件没有延迟监测' });
	if (g) { U.set('dg-lat', g); return; }
	var ts = r.targets || [];
	U.set('dg-lat-pick', '<div class="tw-seg" role="group" aria-label="目标"><button type="button" aria-pressed="' + (DG.target == 'all') + '" onclick="dg_lat_pick(\'all\')">全部</button>' +
		ts.map(function (t) { return '<button type="button" aria-pressed="' + (DG.target == t.id) + '" onclick="dg_lat_pick(\'' + t.id + '\')">' + U.esc(t.label) + '</button>'; }).join('') + '</div>');
	var show = DG.target == 'all' ? ts : ts.filter(function (t) { return t.id == DG.target; });
	if (!show.length) { U.set('dg-lat', U.stateBox('empty')); return; }
	var h = '<div class="tw-grid-metrics">' + show.map(function (t) {
		var st = t.loss_pct > 2 || t.current_ms > t.baseline_ms * 3 + 20 ? 'bad' : (t.current_ms > t.baseline_ms * 1.8 + 10 ? 'warn' : '');
		return U.metric({ label: t.label + (t.host ? '（' + t.host + '）' : ''), value: t.host ? U.num(t.current_ms, 1) : '--', unit: t.host ? 'ms' : '', state: st,
			ref: t.host ? '平常 ' + U.num(t.baseline_ms, 1) + ' ms · 丢包 ' + U.num(t.loss_pct, 1) + ' %' : '找不到网关（互联网还没连接？）' });
	}).join('') + '</div>';
	/* 路由器时钟对时之前没有 24 小时图（series 是 null） */
	var withS = show.filter(function (t) { return t.series && t.series.values; });
	if (withS.length) {
		h += U.chart({ series: withS.map(function (t) { return { values: t.series.values, color: DG_COLORS[ts.indexOf(t) % 4], label: t.label }; }), step: withS[0].series.step, start: withS[0].series.start,
			height: 180, fmt: function (v) { return Math.round(v) + ' ms'; }, label: '24 小时延迟' });
	} else {
		h += U.stateBox('warming', '路由器时钟对时后才开始记录 24 小时延迟');
	}
	var loss = (withS[0] || {}).loss;
	if (loss && loss.values && loss.values.some(function (x) { return x; })) {
		h += '<div class="tw-small tw-muted">丢包（' + U.esc(withS[0].label) + '）</div>' + U.chart({ series: [{ values: loss.values, color: 'var(--bad)', label: '丢包 %', area: true }], step: loss.step, start: loss.start, height: 70, min: 0, fmt: function (v) { return Math.round(v) + ' %'; }, label: '丢包率' });
	}
	h += '<div class="tw-small tw-muted">怎么看：只有运营商网关正常、后面都变慢 → 问题在运营商往外的路；运营商网关就变慢 → 运营商那段，或家里有人在大量上传／下载（Wi-Fi 满载时延迟本来就会变高）。</div>';
	U.set('dg-lat', h);
}

/* ---------- 事件、测速 ---------- */
function dg_events(r) {
	var U = TW, g = U.guard(r, { unavailable: '路由器没有另外整理事件记录（断线自动重新连接的记录在下面的卡片），其他事件请看系统记录' });
	if (g) { U.set('dg-events', g + '<div class="tw-actions">' + U.button('系统记录', { small: true, href: 'Main_LogStatus_Content.asp' }) + '</div>'); return; }
	DG.events = r.events || [];
	U.set('dg-events', U.timeline(DG.events.slice(0, 20), '最近 7 天没有断线重连、漫游或换频段') + '<div class="tw-small tw-muted">只列断线自动重新连接与 Wi-Fi 漫游；其他事件请看' + ' <a href="Main_LogStatus_Content.asp">系统记录</a></div>');
}
function dg_speed(r) {
	var U = TW;
	if (!r || r.available === false) {
		U.set('dg-speed', U.stateBox('unavailable', r && r.msg || '路由器测速后端未就绪，请刷入新版固件') +
			'<p class="tw-small">也可以用电脑或手机连接路由器，在 <b>Speedtest.net</b> 或运营商测速网站测试。</p>');
		return;
	}
	var h = '';
	if (r.running) h += U.stateBox('loading', '测速中，约 20 秒…');
	else if (r.last) {
		h += '<div class="tw-grid-metrics">' + U.metric({ label: '下载', value: U.fmtRate(r.last.down_kbps).v, unit: U.fmtRate(r.last.down_kbps).u, state: 'down', ref: r.plan_down_kbps ? '方案的 ' + Math.round(r.last.down_kbps / r.plan_down_kbps * 100) + ' %' : '' }) +
			U.metric({ label: '上传', value: U.fmtRate(r.last.up_kbps).v, unit: U.fmtRate(r.last.up_kbps).u, state: 'up' }) +
			U.metric({ label: '延迟', value: r.last.latency_ms, unit: 'ms' }) + '</div><div class="tw-small tw-muted">' + U.fmtTime(r.last.ts, true) + ' · ' + U.esc(r.last.server || '') + '</div>';
	} else h += U.stateBox('empty', '还没有测过');
	h += '<div class="tw-actions">' + U.button('路由器开始测速', { onclick: 'dg_speed_run()', disabled: !!r.running }) + '<span class="tw-cost">约 15～20 秒，期间网络会被占满</span></div>';
	h += '<p class="tw-small tw-muted">由路由器本机直接测试，结果会受 MIPS CPU 解密性能影响；手机或电脑测速可能更高，适合比较升级前后的相对变化。</p>';
	U.set('dg-speed', h);
}
function dg_speed_req(post) {
	var target = new URL('/tw_mihomo_api.cgi?op=' + (post ? 'run' : 'status'), location.href);
	target.username = ''; target.password = '';
	var opt = { method: post ? 'POST' : 'GET', credentials: 'same-origin', cache: 'no-store', headers: { 'X-TW-Request': '1' } };
	if (post) { opt.headers['Content-Type'] = 'application/x-www-form-urlencoded'; opt.body = 'op=run'; }
	return fetch(target.href, opt).then(function (r) { return r.text().then(function (t) { var j; try { j = JSON.parse(t); } catch (e) { throw new Error('测速后端返回异常'); } if (!r.ok || !j.ok) throw new Error(j.msg || j.err || '测速失败'); return j; }); });
}
function dg_speed_load() { dg_speed_req(false).then(dg_speed, function (e) { dg_speed({ available: false, msg: e.message }); }); }
function dg_speed_run() {
	TW.dialog({ title: '路由器开始测速？', ok: '开始', impacts: ['约 15～20 秒，期间网络带宽会被占满', '家人正在视频或玩游戏时会卡', '测速由路由器 CPU 执行，结果用于相对比较'] }).then(function (y) {
		if (!y) return;
		TW.set('dg-speed', TW.stateBox('loading', '路由器正在测速：下载 → 上传 → 计算延迟，请稍候…'));
		dg_speed_req(true).then(function (r) { dg_speed(r); TW.toast('路由器测速完成', 'ok'); }, function (e) {
			TW.set('dg-speed', TW.stateBox('error', e.message || '测速失败') + '<div class="tw-actions">' + TW.button('重试', { onclick: 'dg_speed_run()' }) + '</div>');
		});
	});
}
