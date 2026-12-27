/*
 * padavan-tw：AP 拓朴图（docs/MULTI-AP.md）。总览与「多台 AP」共用；页面要提供 AP.draw（重画）
 */
var AP = { r: null, w: null, scan: null, sel: null, draw: null, v: null, drag: 0 };

/* 刚按移除的：tw-roamd 几秒后才更新，这段时间先不显示 */
function ap_list() { return ((AP.r && AP.r.aps) || []).filter(function (a) { return a.online || !AP.gone || !(Date.now() - AP.gone[a.id] < 15000); }); }
function ap_self() { return ap_list().filter(function (a) { return a.self; })[0]; }
function ap_main() { return ap_list().filter(function (a) { return a.role == 'router'; })[0]; }
function ap_by(id) { return ap_list().filter(function (a) { return a.id == id; })[0]; }

/* 漫游时 Wi-Fi 名称都一样、机器名称也可能重复：重复时加上 MAC 后六码才分得出来 */
function ap_mac(a) { return /^([0-9A-F]{2}:){5}/i.test(a.id || '') ? a.id.slice(-8) : ''; }
function ap_name(a) {
	if (!a) return '';
	var same = ap_list().filter(function (b) { return b.name == a.name; }).length > 1;
	return a.name + (same && ap_mac(a) ? ' · ' + ap_mac(a) : '');
}
/* Wi-Fi 接到哪一台：对得到就用名字，对不到（别的固件）用 BSSID */
function ap_up(a) { return ap_name(ap_by(a.parent)) || (a.up_bssid ? '主路由器（' + a.up_bssid.slice(-8) + '）' : '主路由器'); }

/* ---------- 状态判断 ---------- */
function ap_issue(a) {
	if (!a.online) return { s: 'bad', t: '脱机', d: '超过 20 秒没有回报。检查电源与网络线；如果已经拆走，可以把它从图上移除。' };
	if (a.failover != null) return { s: 'warn', t: '改用备援', d: '网络线断了，' + TW.fmtDur(a.failover) + '前自动改用 Wi-Fi 接到「' + ap_up(a) + '」。线接好约 30 秒后会自动换回来。' };
	if (a.loop) return { s: 'warn', t: '已挡下循环', d: '网络线和 Wi-Fi 接到同一个网络，已自动禁用 Wi-Fi 那条。' };
	if (a.uplink == 'wifi' && !a.up_band) return { s: 'bad', t: '还没接上', d: 'Wi-Fi 还没接上主路由器，正在自动搜索。一直接不上时，检查密码或移近一点。' };
	if (a.uplink == 'wifi' && a.up_rssi < -70) return { s: 'warn', t: '接回信号弱', d: '接回的信号只有 ' + a.up_rssi + ' dBm。往上一台移近一点，或改用网络线。' };
	if (a.same_ssid === false) return { s: 'warn', t: '名称不同', d: 'Wi-Fi 名称跟主路由器不同，手机不会自动换到这台。' };
	return null;
}
/*
 * ---------- 拓朴图：像地图一样可以拖曳、缩放 ----------
 * 世界座标用 px（一台占 COL 宽），整张图用 transform 移动与缩放；AP.v＝目前的位置与倍率，每 5 秒重画时沿用。
 * 台数多、又都直接接主路由器时排成交错的两排，图不会变成一长条。
 */
function ap_tree() {
	var l = ap_list().slice(), root = ap_main();
	if (!root) { root = { id: '_gw', name: '主路由器', ip: AP.r.gateway || '', role: 'router', online: true, foreign: true }; l.unshift(root); }
	var kids = function (id) { return l.filter(function (a) { return a !== root && (a.parent || root.id) == id; }); };
	var leaf = 0, out = [], seen = {};
	(function put(a, d) {
		seen[a.id] = 1;
		var k = kids(a.id).filter(function (x) { return !seen[x.id]; }), n = { a: a, d: d, k: [] };
		k.forEach(function (x) { n.k.push(put(x, d + 1)); });
		n.x = n.k.length ? (n.k[0].x + n.k[n.k.length - 1].x) / 2 : leaf++ + 0.5;
		out.push(n);
		return n;
	})(root, 0);
	return { n: out, w: Math.max(1, leaf), d: Math.max.apply(null, out.map(function (n) { return n.d; })) };
}
function ap_map() {
	var U = TW, t = ap_tree(), COL = 164, ROW = 196, TOP = 104, PAD = 20, h = '', p = '', f = '';
	var zig = t.d == 1 && t.w > 5, pitch = zig ? 84 : COL, W = Math.max(1, t.w) * pitch + PAD * 2 + (zig ? COL - pitch : 0), i = 0;
	t.n.forEach(function (n) {
		n.px = PAD + n.x * pitch + (zig ? (COL - pitch) / 2 : 0);
		n.py = TOP + n.d * ROW + (zig && n.d && i++ % 2 ? 176 : 0);
	});
	var H = Math.max.apply(null, t.n.map(function (n) { return n.py; })) + 112;
	t.n.forEach(function (n) {
		var a = n.a, is = a.role == 'router' ? null : ap_issue(a), st = is ? is.s : 'ok', cnt = (a.clients_24 || 0) + (a.clients_5 || 0);
		n.k.forEach(function (c) {
			var b = c.a, bi = ap_issue(b), cls = (b.uplink == 'wifi' ? 'air ' : 'cable ') + (bi ? bi.s : 'ok') + (b.online ? '' : ' off');
			/* 从名称下面出发、从图标上面进入，不会压到字 */
			var y1 = n.py + (n.d ? 88 : 92) + (ap_name(a) == a.name ? 0 : 16), y2 = c.py - 34, m = (y1 + Math.min(y2, y1 + 96)) / 2;
			var d = 'M' + n.px + ' ' + y1 + 'C' + n.px + ' ' + (m + 14) + ' ' + c.px + ' ' + (m - 14) + ' ' + c.px + ' ' + Math.min(y2, y1 + 96) + 'V' + y2;
			p += '<path class="' + cls + '" d="' + d + '"/>';
			if (b.online) f += '<path class="flow ' + (bi ? bi.s : 'ok') + '" d="' + d + '"/>';
			h += '<span class="tw-ap-via tw-v-' + (bi ? bi.s : 'none') + '" style="left:' + c.px + 'px;top:' + (c.py - 52) + 'px">' + (b.online ? b.uplink == 'wifi' ? U.icon('wifi', 14) + '<span class="tw-num">' + (b.up_rssi ? b.up_rssi + ' dBm' : 'Wi-Fi') + '</span>' : U.icon('link', 14) + '网络线' : '脱机') + '</span>';
		});
		h += '<button type="button" class="tw-ap-dot' + (n.d ? '' : ' root') + (a.self ? ' self' : '') + ' tw-s-' + st + (a.online ? '' : ' off') + '" style="left:' + n.px + 'px;top:' + n.py + 'px" aria-pressed="' + (AP.sel == a.id) + '" onclick="ap_sel(\'' + U.esc(a.id) + '\')">' +
			'<span class="tw-ap-ring">' + U.icon('router', n.d ? 28 : 34) + (a.foreign || !a.online ? '' : '<span class="tw-ap-cnt tw-num" title="连着的设备">' + cnt + '</span>') + '</span>' +
			'<span class="tw-ap-name">' + U.esc(a.name) + '</span>' + (ap_name(a) == a.name ? '' : '<span class="tw-ap-tag tw-num">' + ap_mac(a) + '</span>') +
			'<span class="tw-ap-tag">' + (n.d ? (is ? is.t : '正常') : a.foreign ? '不是 padavan-tw' : '主路由器') + (a.self ? ' · 这台' : '') + '</span></button>';
	});
	var r = t.n[t.n.length - 1], off = AP.r.internet === false;
	p = '<path class="cable ' + (off ? 'bad off' : 'ok') + '" d="M' + r.px + ' 44V' + (r.py - 40) + '"/>' + p;
	if (!off) f = '<path class="flow ok" d="M' + r.px + ' 44V' + (r.py - 40) + '"/>' + f;
	h += '<span class="tw-ap-net0' + (off ? ' off' : '') + '" style="left:' + r.px + 'px">' + U.icon('globe', 18) + (off ? '互联网断线' : '互联网') + '</span>';
	AP.dim = { w: W, h: H, x: r.px };
	setTimeout(ap_mount, 0);
	return '<div class="tw-ap-stage" id="ap-stage" role="group" aria-label="AP 拓朴图，可以拖曳和缩放"' + (AP.sh ? ' style="height:' + AP.sh + 'px"' : '') + '><div class="tw-ap-world" id="ap-world" style="width:' + W + 'px;height:' + H + 'px;' + ap_css() + '">' +
		'<svg width="' + W + '" height="' + H + '" aria-hidden="true"><defs><linearGradient id="ap-lg" gradientUnits="userSpaceOnUse" x1="0" y1="0" x2="' + W + '" y2="' + H + '"><stop offset="0" class="s1"/><stop offset="1" class="s2"/></linearGradient></defs>' + p + f + '</svg>' + h + '</div>' +
		'<div class="tw-ap-zoom"><button type="button" onclick="ap_zoom(1.3)" aria-label="放大">' + '+' + '</button><button type="button" onclick="ap_zoom(1/1.3)" aria-label="缩小">−</button><button type="button" class="all" onclick="ap_home()">全部</button></div>' +
		'<span class="tw-ap-hint">' + (window.matchMedia('(pointer: coarse)').matches ? '拖曳移动 · 双指缩放' : '拖曳移动 · 点一下后用滚轮缩放') + '</span></div>' +
		'<div class="tw-ap-legend"><span><i class="cable"></i>网络线</span><span><i class="air"></i>Wi-Fi</span><span><b class="tw-ap-cnt">3</b>连着的设备</span></div>';
}
function ap_css() { var v = AP.v; return v ? 'transform:translate(' + v.x.toFixed(1) + 'px,' + v.y.toFixed(1) + 'px) scale(' + v.k.toFixed(3) + ')' : 'visibility:hidden'; }
function ap_put() {
	var w = TW.$('ap-world'), s = TW.$('ap-stage'), v = AP.v, d = AP.dim;
	if (!w || !v) return;
	/* 不让整张图被拖出画面：至少留 80px */
	v.x = Math.max(80 - d.w * v.k, Math.min(s.clientWidth - 80, v.x));
	v.y = Math.max(80 - d.h * v.k, Math.min(s.clientHeight - 80, v.y));
	w.style.cssText = 'width:' + d.w + 'px;height:' + d.h + 'px;' + ap_css();
	/* 看得到全部时，手机上下滑照样卷页面；放大后才整个交给地图 */
	s.classList.toggle('free', v.k > AP.fit + 0.01 || AP.fit < AP.min + 0.001);
}
var AP_BAR = 52;	/* 底部留给加减钮，不挡到 AP */
function ap_mount() {
	var s = TW.$('ap-stage'), d = AP.dim, w = s && s.clientWidth, k;
	if (!w) return;
	k = Math.min(1, (w - 16) / d.w);
	AP.sh = Math.round(Math.max(300, Math.min(window.innerWidth < 768 ? 500 : 600, d.h * Math.max(k, 0.6) + AP_BAR)));
	s.style.height = AP.sh + 'px';
	AP.fit = Math.min(k, (AP.sh - AP_BAR) / d.h);
	AP.min = Math.min(0.55, AP.fit);
	var key = d.w + 'x' + d.h + '@' + w;
	if (AP.key != key) { AP.key = key; AP.v = null; }
	if (!AP.v) {	/* 第一次：放得下就看全部；太多台时先用看得清楚的大小，从主路由器看起 */
		k = Math.max(0.6, AP.fit);
		AP.v = AP.fit >= 0.6 ? { k: k, x: (w - d.w * k) / 2, y: (AP.sh - AP_BAR - d.h * k) / 2 } : { k: k, x: w / 2 - d.x * k, y: Math.max(0, (AP.sh - AP_BAR - d.h * k) / 2) };
	}
	ap_put();
	ap_events(s);
}
function ap_home() { var w = TW.$('ap-stage').clientWidth, d = AP.dim, k = AP.fit; AP.v = { k: k, x: (w - d.w * k) / 2, y: (AP.sh - AP_BAR - d.h * k) / 2 }; ap_put(); }
function ap_zoom(f, cx, cy) {
	var s = TW.$('ap-stage'), v = AP.v, k = Math.max(AP.min, Math.min(2, v.k * f));
	if (cx == null) { cx = s.clientWidth / 2; cy = s.clientHeight / 2; }
	v.x = cx - (cx - v.x) * k / v.k; v.y = cy - (cy - v.y) * k / v.k; v.k = k;
	ap_put();
}
function ap_events(s) {
	if (s._on) return;
	s._on = 1;
	var pt = {}, moved = 0, active = false, at = function (e) { var r = s.getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; };
	s.addEventListener('pointerdown', function (e) {
		if (e.target.closest('.tw-ap-zoom') || (e.pointerType == 'mouse' && e.button)) return;
		pt[e.pointerId] = at(e); moved = 0; active = true; AP.drag = Object.keys(pt).length;
	});
	s.addEventListener('pointermove', function (e) {
		var o = pt[e.pointerId], n, id, q, d0, d1;
		if (!o) return;
		n = at(e); id = Object.keys(pt).filter(function (i) { return i != e.pointerId; })[0];
		if (id == null) {
			if (!moved && Math.abs(n.x - o.x) + Math.abs(n.y - o.y) < 6) return;
			if (!moved) { try { s.setPointerCapture(e.pointerId); } catch (x) {} s.classList.add('drag'); }
			AP.v.x += n.x - o.x; AP.v.y += n.y - o.y;
			ap_put();
		} else {
			q = pt[id]; d0 = Math.hypot(o.x - q.x, o.y - q.y); d1 = Math.hypot(n.x - q.x, n.y - q.y);
			if (d0 > 10) ap_zoom(d1 / d0, (n.x + q.x) / 2, (n.y + q.y) / 2);
		}
		moved = 1; pt[e.pointerId] = n;
	});
	['pointerup', 'pointercancel'].forEach(function (t) {
		s.addEventListener(t, function (e) { delete pt[e.pointerId]; AP.drag = Object.keys(pt).length; s.classList.remove('drag'); });
	});
	/* 没按着就离开（手指、鼠标在外面放开）：不要一直当成拖曳中 */
	s.addEventListener('pointerleave', function (e) { if (!s.hasPointerCapture(e.pointerId)) { delete pt[e.pointerId]; AP.drag = Object.keys(pt).length; active = false; } });
	s.addEventListener('click', function (e) { if (moved) { e.stopPropagation(); e.preventDefault(); moved = 0; } }, true);
	/* 滚轮：点过地图（或按着 Ctrl）才缩放，不然卷页面卷到一半会卡在地图上 */
	s.addEventListener('wheel', function (e) {
		if (!active && !e.ctrlKey) return;
		e.preventDefault();
		var p = at(e); ap_zoom(Math.exp(-e.deltaY * 0.0015), p.x, p.y);
	}, { passive: false });
	/* 键盘用 Tab 选到画面外的那台：移进来 */
	s.addEventListener('focusin', function (e) {
		var b = e.target.closest('.tw-ap-dot'), r, q;
		s.scrollLeft = s.scrollTop = 0;
		if (!b || !b.matches(':focus-visible')) return;
		r = b.getBoundingClientRect(); q = s.getBoundingClientRect();
		if (r.left < q.left || r.right > q.right || r.top < q.top || r.bottom > q.bottom) { AP.v.x += (q.left + q.right - r.left - r.right) / 2; AP.v.y += (q.top + q.bottom - r.top - r.bottom) / 2; ap_put(); }
	});
}
window.addEventListener('resize', function () { if (TW.$('ap-stage')) ap_mount(); });
function ap_sel(id) {
	AP.sel = AP.sel == id ? null : id;
	AP.draw();
	var d = TW.$('ap-detail');
	if (AP.sel && d && d.getBoundingClientRect().bottom > window.innerHeight - 70) d.scrollIntoView({ block: 'end', behavior: 'smooth' });
}
/* 移除脱机的 AP：其他台也会一起忘掉；那台之后再接上来会自动出现 */
function ap_forget() {
	var a = ap_by(AP.sel);
	if (!a) return;
	TW.dialog({ title: '从图上移除「' + ap_name(a) + '」？', body: '<p>只是不再显示，不会改到那台的设置。之后再接上来会自动出现。</p>', ok: '移除' }).then(function (y) {
		if (!y) return;
		TW.api('apforget', { id: a.id }).then(function (r) {
			if (!r || !r.ok) { TW.toast('移除失败，请再试一次', 'bad'); return; }
			AP.r.aps = ap_list().filter(function (b) { return b.id != a.id; });
			AP.gone = AP.gone || {}; AP.gone[a.id] = Date.now();
			AP.sel = null; AP.draw();
		});
	});
}
function ap_detail() {
	var U = TW, a = AP.sel && ap_by(AP.sel);
	if (AP.sel == '_gw') return '<div class="tw-ap-panel"><h3>主路由器</h3><p class="tw-muted">' + U.esc(AP.r.gateway || '') + ' 不是 padavan-tw，看不到它的细节。AP 之间照样会互相交换信息。</p></div>';
	if (!a) return '';
	var is = a.role == 'router' ? null : ap_issue(a), kv = [];
	if (a.role != 'router') kv.push(['接回方式', a.uplink == 'wifi' && !a.up_band ? 'Wi-Fi，还没接上' : a.uplink == 'wifi' ? 'Wi-Fi ' + a.up_band + 'G → ' + U.esc(ap_up(a)) + '，信号' + U.signal(a.up_rssi).label + '（' + a.up_rssi + ' dBm）' : '网络线']);
	if (a.backup) kv.push(['Wi-Fi 备援', a.backup.on ? (a.failover != null ? '使用中' : '待命' + (a.backup.ready === false ? '（还没连上）' : a.up_bssid || a.backup.to ? '，会接到 ' + U.esc(ap_name(ap_by(a.backup.to)) || ap_up(a)) : '')) : '关闭']);
	kv.push(['Wi-Fi 频道', '2.4G：' + a.ch24 + '、5G：' + a.ch5], ['MAC', '<span class="tw-num">' + U.esc(a.id) + '</span>'], ['IP', '<span class="tw-num">' + U.esc(a.ip) + '</span>'], ['机型／固件', U.esc(a.model) + (a.fw ? ' · ' + U.esc(a.fw) : '')]);
	var devs = a.devs || [];
	return '<div class="tw-ap-panel"><div class="tw-ap-panel-h"><h3>' + U.esc(a.name) + '</h3>' + (is ? U.chip(is.s, is.t) : U.chip('ok', '正常')) +
		(a.self ? '' : '<span class="tw-ap-open">' + (a.online ? U.button('进入这台的后台', { primary: true, href: 'http://' + a.ip + '/' }) : U.button('从图上移除', { onclick: 'ap_forget()' })) + '</span>') + '</div>' +
		(is ? '<div class="tw-note tw-s-' + is.s + '">' + U.esc(is.d) + '</div>' : '') +
		'<div class="tw-ap-cols"><dl class="tw-kv">' + kv.map(function (k) { return '<dt>' + k[0] + '</dt><dd>' + k[1] + '</dd>'; }).join('') + '</dl>' +
		'<div><div class="tw-small tw-muted">连着的设备（' + devs.length + '）</div>' + (devs.length ? '<ul class="tw-ap-devs">' + devs.map(function (d) { var s = U.signal(d.rssi); return '<li><span>' + U.esc(d.name) + '</span><span class="tw-muted">' + (d.band == 5 ? '5G' : '2.4G') + '</span><span class="tw-v-' + s.state + '">' + s.label + '</span></li>'; }).join('') + '</ul>' : '<p class="tw-muted">没有设备</p>') + '</div></div>' + (window.as_actions ? as_actions(a) : '') + '</div>';
}

