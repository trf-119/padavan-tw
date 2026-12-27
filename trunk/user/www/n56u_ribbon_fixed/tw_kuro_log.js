/*
 * padavan-tw：智能 DNS 的「日志」分页（移植自 LuCI log.js，GPL-3.0-or-later，跟到 3.6.11）：
 * 「出问题了」标记、查找纪录（筛选、一键拷贝给 AI）、运行纪录、带密钥的调试网址。
 * 域名、来源、规则、附注都是外来的文本：一律 esc，当纯文本显示
 */
(function (K) {
	'use strict';
	var U = TW, esc = U.esc;
	var QRESULT = { hit: '缓存', miss: '上游', blocked: '挡掉', stale: '过期数据' };
	var QTYPE = { 1: 'A', 2: 'NS', 5: 'CNAME', 6: 'SOA', 12: 'PTR', 15: 'MX', 16: 'TXT', 28: 'AAAA', 33: 'SRV', 64: 'SVCB', 65: 'HTTPS' };
	var RCODE = { 1: 'FORMERR', 2: 'SERVFAIL', 3: 'NXDOMAIN', 4: 'NOTIMP', 5: 'REFUSED' };
	var RESULTS = [['', '全部结果'], ['blocked', '挡掉'], ['fail', '失败'], ['swap', 'CDN 换过节点'], ['miss', '上游'], ['hit', '缓存'], ['stale', '过期数据']];
	var RANGES = [['5', '最近 5 分钟'], ['15', '15 分钟'], ['60', '60 分钟'], ['0', '全部']];
	var SHOW = 200, MOST = 5000;	/* 画面上显示几笔；拷贝、下载一次最多几笔 */
	var OLD = '读不到（智能 DNS 没有运行，或版本比 3.6.8 旧）';
	var marks = [], last = null, quick = '0', openMark = null, version = '';

	function val(id) { var e = U.$(id); return e ? String(e.value || '').trim() : ''; }
	function p2(n) { return (n < 10 ? '0' : '') + n; }
	function toInput(ms) { return K.time(ms, 'sec').replace(' ', 'T'); }
	function fromInput(v) { var t = v ? new Date(v).getTime() : NaN; return isNaN(t) ? '' : t; }
	function stamp() { var d = new Date(); return d.getFullYear() + p2(d.getMonth() + 1) + p2(d.getDate()) + '-' + p2(d.getHours()) + p2(d.getMinutes()); }
	function when(ms) { return K.time(ms, 'date') === K.time(Date.now(), 'date') ? K.time(ms, 'timesec') : K.time(ms, 'sec'); }
	function markOf(id) { return marks.filter(function (m) { return String(m.id) === String(id); })[0] || null; }
	function markName(m) { return K.time(m.at, 'sec') + (m.note ? '「' + m.note + '」' : ''); }

	/* 给 AI 的文本：格式用智能 DNS附的 ui-core.js（设置页、LuCI、调试页同一份），这里只准备条件 */
	function output(d, opt, download, name) {
		var c = window.KuroshioUiCore;
		if (!d) { U.toast(OLD, 'bad'); return; }
		if (!c || typeof c.qlogText !== 'function') { U.toast('智能 DNS 的版本太旧，没有这个功能（3.6.8 起）', 'bad'); return; }
		opt.version = version || '-';
		opt.now = Date.now();
		opt.tz = -new Date().getTimezoneOffset();
		var text = c.qlogText(d, opt);
		if (download) K.download(text, name + '-' + stamp() + '.txt'); else return K.copyText(text);
	}
	var MARK_TITLE = '智能 DNS 查找纪录：「出问题了」标记（给 AI 调试用）';

	/* ---------- 查找纪录 ---------- */
	function query(limit) {
		var id = val('kr-q-mark'), m = markOf(id), q = { limit: limit };
		var since = quick !== '' && quick !== '0' ? Date.now() - quick * 60000 : fromInput(val('kr-q-since')), until = fromInput(val('kr-q-until'));
		if (id) q.id = id;
		q.name = val('kr-q-name'); q.client = val('kr-q-client'); q.result = val('kr-q-result');
		q.since = since; q.until = until;
		return { path: id ? '/api/querylog/mark' : '/api/querylog', q: q, opt: {
			since: since || (m ? m.from : undefined), until: until || (m ? m.to : undefined), name: q.name, client: q.client, result: q.result,
			mark: m ? { at: m.at, note: m.note } : null, title: m ? MARK_TITLE : undefined } };
	}
	function stateHtml(d) {
		var n = K.fmtNum;
		if (!d.enabled) return K.badge('没有打开', 'off') + ' 「出问题了」标记也只收得到之后的纪录。';
		var t = d.permanent ? K.badge('一律保留 ' + (d.keepMinutes || '-') + ' 分钟', 'ok') : K.badge('暂时打开到 ' + K.time(d.until, 'time'), 'info');
		var more = [];
		if (d.oldest) more.push('可以回看到 ' + when(d.oldest));
		more.push('目前 ' + n(d.size || 0) + ' 笔，上限 ' + n(d.capacity || 0) + ' 笔');
		return t + ' ' + esc(more.join('，')) + (d.shrunk ? '<br>' + K.badge('内存不足', 'warn') + ' 暂时从 ' + n(d.configuredCapacity) + ' 笔缩小，有空间会自己恢复。' : '');
	}
	function row(e) {
		var ans = [].concat(e.answers || []), more = (e.answerCount || 0) - ans.length, t = ans.join('、');
		if (more > 0) t += ' +' + more;
		if (e.original) t += '（原 ' + e.original + '）';
		if (e.cname) t += (t ? '，' : '') + '经 CNAME';
		/* 3.6.9：CDN 换节点的依据（「CDN 换过，已验证」），文本由智能 DNS的 ui-core.js 提供；内核还没加载时先不写 */
		var c = window.KuroshioUiCore;
		if (e.cdnCheck && c && c.qlogCheck) t += '〔' + c.qlogCheck(e.cdnCheck) + '〕';
		var res = (QRESULT[e.result] || e.result || '') + (e.rcode ? '（' + (RCODE[e.rcode] || 'rcode ' + e.rcode) + '）' : '');
		return [when(e.count > 1 && e.last ? e.last : e.at), e.count > 1 ? '×' + K.fmtNum(e.count) : '1', esc(e.client || ''),
			'<span class="kr-break">' + esc(e.name || '') + '</span>', esc(QTYPE[e.type] || String(e.type)),
			e.result === 'blocked' ? K.badge(res, 'warn') : e.rcode ? K.badge(res, 'bad') : esc(res), esc(e.ms != null ? e.ms + ' ms' : '-'),
			'<span class="kr-break">' + esc(t || '-') + '</span>', '<span class="kr-break">' + esc(e.source || '') + '</span>'];
	}
	function loadQ() {
		var x = query(SHOW);
		return K.view(x.path, x.q).then(function (d) {
			var st = U.$('kr-q-state'), out = U.$('kr-qlog'), cnt = U.$('kr-q-count');
			if (!st || !out) return;
			last = d ? { d: d, opt: x.opt } : null;
			if (!d) { st.textContent = OLD; out.innerHTML = cnt.textContent = ''; return; }
			if (!x.q.id) {
				st.innerHTML = stateHtml(d);
				if (U.$('kr-q-temp')) U.$('kr-q-temp').hidden = !!d.permanent;
				if (U.$('kr-q-off')) U.$('kr-q-off').hidden = !!d.permanent || !d.enabled;
			}
			var n = (d.entries || []).length;
			cnt.textContent = n ? '显示最新 ' + K.fmtNum(n) + ' 笔' + (d.total > n ? '（符合的有 ' + K.fmtNum(d.total) + ' 笔）' : '') : '';
			out.innerHTML = K.table(['时间', '次数', '来源', '域名', '类型', '结果', '延迟', '答案', '答案来源'], (d.entries || []).map(row),
				d.enabled || x.q.id ? '没有符合的纪录' : '还没有纪录：先按「暂时打开 60 分钟」', [1, 6]);
		});
	}
	function grab(download) {
		var x = query(MOST);
		return K.view(x.path, x.q).then(function (d) { return output(d, x.opt, download, 'kuroshio-querylog'); });
	}
	function setRange(v) {
		quick = v;
		Array.prototype.forEach.call(document.querySelectorAll('#kr-q-range button'), function (b) { b.setAttribute('aria-pressed', String(b.getAttribute('data-arg') === v)); });
	}

	/* ---------- 「出问题了」标记 ---------- */
	function num(id, v, min, max, label, unit) {
		return '<label class="kr-inline-check">' + esc(label) + ' <input type="number" id="' + id + '" min="' + min + '" max="' + max + '" value="' + esc(v) + '" style="width:5.5em;margin:0"> ' + esc(unit) + '</label>';
	}
	function markCard(m) {
		var f = '', i = 'kr-m-' + m.id;
		if (m.active) f += ' ' + K.badge('收集中', 'info');
		if (m.cutByCap) f += ' ' + K.badge('笔数上限舍弃了两端', 'warn');
		if (m.cutByMemory) f += ' ' + K.badge('因内存不足缩短', 'warn');
		return '<div class="kr-peer" data-mark="' + esc(m.id) + '"><div class="tw-inline"><b class="kr-break">' + esc(markName(m)) + '</b>' + f + '</div>' +
			'<p class="tw-small tw-muted" style="margin:6px 0 10px">实际涵盖 ' + when(m.from) + '～' + when(m.to) + '，' + K.fmtNum(m.size) + ' 笔；' + K.time(m.expires) + ' 自动删除</p>' +
			'<div class="tw-actions">' + K.btn('拷贝（给 AI）', 'markCopy', { arg: m.id, primary: true }) + K.btn('看纪录', 'markView', { arg: m.id }) + K.btn('下载 .txt', 'markSave', { arg: m.id }) + K.btn('删除', 'markDel', { arg: m.id, danger: true }) + '</div>' +
			'<details style="margin-top:8px"' + (openMark === String(m.id) ? ' open' : '') + '><summary class="tw-small">改范围、保留时间或附注</summary><div class="tw-actions" style="margin-top:8px">' +
			num(i + '-before', m.before, 0, 120, '前', '分钟') + num(i + '-after', m.after, 0, 120, '后', '分钟') +
			num(i + '-keep', Math.max(1, Math.round((m.expires - m.at) / 3600000)), 1, 168, '保留', '小时') +
			'<input type="text" id="' + esc(i) + '-note" maxlength="100" value="' + esc(m.note || '') + '" aria-label="附注" placeholder="附注" style="margin:0;max-width:18em">' +
			K.btn('保存', 'markUpdate', { arg: m.id }) + '</div></details></div>';
	}
	function loadMarks() {
		return K.view('/api/querylog/marks').then(function (d) {
			var box = U.$('kr-marks'), sel = U.$('kr-q-mark');
			if (!box || !sel) return;
			var cur = sel.value;
			marks = (d && d.marks) || [];
			box.innerHTML = !d ? '<p class="tw-muted">' + OLD + '</p>' : marks.length ? marks.map(markCard).join('') :
				'<p class="tw-small tw-muted">目前没有标记（最多 ' + (d.max || 0) + ' 个，每个最多 ' + K.fmtNum(d.recordsMax || 0) + ' 笔）。</p>';
			sel.innerHTML = '<option value="">目前的纪录</option>' + marks.map(function (m) { return '<option value="' + esc(m.id) + '">标记：' + esc(markName(m)) + '</option>'; }).join('');
			sel.value = markOf(cur) ? cur : '';
			sel.parentNode.hidden = !marks.length;
		});
	}
	function markText(id, download) {
		var m = markOf(id);
		if (!m) return;
		return K.view('/api/querylog/mark', { id: m.id, limit: MOST }).then(function (d) {
			return output(d, { since: m.from, until: m.to, mark: { at: m.at, note: m.note }, title: MARK_TITLE }, download, 'kuroshio-mark');
		});
	}

	/* ---------- 带密钥的调试网址 ---------- */
	function keyNeeds() {
		var on = function (k) { return String(K.nvGet(k)) === '1'; }, a = ' <a href="#settings">到「基本设置」</a>';
		if (!K.nvGet('kuroshio_domain') || !on('kuroshio_doh')) return K.note('还不能用：要先填绑定域名，并打开 DoH。' + a, 'warn');
		if (!on('kuroshio_wan')) return K.note('还没打开「开放给外面使用」，网址只有在家里打得开。' + a, 'warn');
		return '';
	}
	function loadKeys() {
		return K.view('/api/debug/keys').then(function (d) {
			var box = U.$('kr-dkeys');
			if (!box) return;
			if (!d) { box.innerHTML = '<p class="tw-muted">' + OLD + '</p>'; return; }
			box.innerHTML = K.table(['名称', '权限', '创建', '到期', '上次使用', ''], (d.keys || []).map(function (k) {
				return [esc(k.name || '（没有名称）'), k.act ? '可以操作' : '唯读', K.time(k.created), k.expired ? K.badge('已过期', 'warn') : k.expires ? K.time(k.expires) : '无期限',
					k.lastUsed ? K.time(k.lastUsed, 'sec') + (k.lastIp ? '<br><span class="tw-small tw-muted">' + esc(k.lastIp) + '</span>' : '') : '还没用过',
					K.btn('作废', 'keyDel', { arg: k.id + '|' + (k.name || k.id), danger: true })];
			}), '还没有调试网址');
		});
	}
	/* 网址只会出现这一次：不能点旁边或按 Esc 就关掉 */
	function showKey(d) {
		var link = String(d.url || d.path || ''), qr = '';
		if (typeof d.qr === 'string' && d.qr.indexOf('<svg') >= 0) {
			try { qr = '<img class="kr-qr" alt="调试网址 QR 码" width="200" height="200" src="data:image/svg+xml;base64,' + btoa(unescape(encodeURIComponent(d.qr))) + '">'; } catch (e) { qr = ''; }
		}
		var r = U.dialog({ title: '调试网址（只会显示这一次）', sticky: true, cancel: false, ok: '我存好了',
			body: '<p>用手机扫 QR 码，或拷贝网址加入书签。关掉之后就看不到了。</p>' + (qr ? '<p style="text-align:center">' + qr + '</p>' : '') +
				'<p><input type="text" readonly class="kr-mono" id="kr-key-url" aria-label="调试网址" value="' + esc(link) + '" style="width:100%;box-sizing:border-box"></p>' +
				'<p><button type="button" class="tw-btn tw-btn-sm" id="kr-key-copy">拷贝网址</button></p>' +
				(d.url ? '' : K.note('找不到这台的域名，或 DoH 没开：打开之后，在前面接上「https://你的域名:DoH 对外的端口」才能用。', 'warn')) +
				K.note('网址等于钥匙，不要贴到公开的地方。不用了就作废。', 'warn') });
		var b = U.$('kr-key-copy'), i = U.$('kr-key-url');
		if (b) b.onclick = function () {
			K.tryCopy(link).then(function (ok) {
				if (!ok) { i.focus(); i.select(); }
				U.toast(ok ? '已拷贝网址' : '网址已经选取，请按 Ctrl+C（手机长按「拷贝」）', ok ? 'ok' : 'warn');
			});
		};
		return r;
	}

	function reload() { return Promise.all([loadMarks(), loadKeys()]).then(loadQ); }

	K.page('log', {
		needCore: true,
		render: function () {
			quick = '0'; openMark = null; last = null;
			var inp = function (id, ph, label, w) { return '<input type="search" id="' + id + '" placeholder="' + ph + '" aria-label="' + label + '" style="margin:0;max-width:' + w + '">'; };
			return K.card('出问题了？', '<p class="tw-lead">有 App 打不开、网页怪怪的，当下按一下。前后各 30 分钟的查找纪录会锁住 48 小时，之后再慢慢查，或拷贝给 AI 看。</p>' +
					'<div class="tw-actions"><input type="text" id="kr-mark-note" maxlength="100" placeholder="附一句话（例如：某 App 打不开）" aria-label="附一句话" style="margin:0;flex:1 1 16em;max-width:28em">' +
					K.btn('出问题了', 'markAdd', { primary: true, small: false }) + '</div><div id="kr-marks" style="margin-top:12px"></div>', { id: 'kuroshio-marks' }) +

				K.card('查找纪录', '<p class="tw-lead">每一笔查找的域名、来源、结果与答案。只放在内存，重启就没了。要一直记录，到「<a href="#settings">基本设置</a>」打开「查找纪录一律保留」。</p>' +
					'<p class="tw-small" id="kr-q-state" role="status">读取中…</p>' +
					'<div class="tw-actions"><span id="kr-q-temp">' + K.btn('暂时打开 60 分钟', 'qOn', { arg: '60' }) + '</span><span id="kr-q-off" hidden>' + K.btn('取消暂时打开', 'qOn', { arg: '0' }) + '</span></div>' +
					'<div class="tw-actions" style="margin-top:12px"><span hidden><select id="kr-q-mark" aria-label="看哪一份纪录" style="margin:0;width:auto;max-width:100%"></select></span>' +
					inp('kr-q-name', '域名（包含这段文本）', '筛选域名', '16em') +
					'<select id="kr-q-result" aria-label="筛选结果" style="margin:0;width:auto">' + RESULTS.map(function (r) { return '<option value="' + r[0] + '">' + r[1] + '</option>'; }).join('') + '</select>' +
					'<div class="tw-seg" id="kr-q-range" role="group" aria-label="时间范围">' + RANGES.map(function (r) { return '<button type="button" data-kact="qRange" data-arg="' + r[0] + '" aria-pressed="' + (r[0] === '0') + '">' + r[1] + '</button>'; }).join('') + '</div>' +
					K.btn('刷新', 'qLoad') + '</div>' +
					'<details style="margin-top:8px"><summary class="tw-small">更多条件（来源 IP、指定时间）</summary><div class="tw-actions" style="margin-top:8px">' + inp('kr-q-client', '来源 IP', '筛选来源 IP', '14em') +
					'<label class="kr-inline-check">从 <input type="datetime-local" step="1" id="kr-q-since" style="margin:0"></label><label class="kr-inline-check">到 <input type="datetime-local" step="1" id="kr-q-until" style="margin:0"></label></div></details>' +
					'<div class="tw-actions" style="margin-top:12px">' + K.btn('拷贝这个区间的全部（给 AI）', 'qCopyAll', { primary: true }) + K.btn('拷贝目前显示的', 'qCopy') + K.btn('下载 .txt', 'qSave') +
					'<span class="tw-small tw-muted" id="kr-q-count"></span></div><div id="kr-qlog" class="kr-qlog" style="margin-top:12px"></div>', { id: 'kuroshio-querylog' }) +

				K.card('运行纪录', '<div class="tw-toolbar"><label class="tw-switch"><input type="checkbox" id="kr-log-follow" checked><span class="tw-track"></span>自动卷到最新</label>' +
					'<span class="tw-small tw-muted">系统日志里智能 DNS 的部分，每 5 秒更新。</span></div>' + K.pre('读取中…', 'kr-log')) +

				K.card('在外面用手机查', '<p class="tw-lead">产生一个带密钥的网址，手机在外面打开就能看查找纪录、按「出问题了」、拷贝给 AI。最多 10 组。</p>' + keyNeeds() +
					'<div class="tw-actions"><input type="text" id="kr-k-name" maxlength="40" placeholder="名称（例如：我的手机）" aria-label="名称" style="margin:0;max-width:16em">' +
					'<select id="kr-k-exp" aria-label="期限" style="margin:0;width:auto">' + [['1', '1 天'], ['7', '7 天'], ['30', '30 天'], ['90', '90 天'], ['0', '无期限'], ['until', '到指定时间']].map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === '7' ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>' +
					'<input type="datetime-local" id="kr-k-until" aria-label="到期时间" style="margin:0" hidden>' +
					'<label class="kr-inline-check"><input type="checkbox" id="kr-k-act" style="margin:0"> 可以操作（清缓存、暂时放行域名）</label>' + K.btn('产生网址', 'keyAdd', { primary: true }) + '</div>' +
					'<div id="kr-dkeys" style="margin-top:12px"></div>', { id: 'kuroshio-dkeys' });
		},
		after: function () {
			var on = function (id, ev, fn) { var e = U.$(id); if (e) e.addEventListener(ev, fn); };
			var enter = function (fn) { return function (e) { if (e.key === 'Enter') { e.preventDefault(); fn(); } }; };
			['kr-q-mark', 'kr-q-name', 'kr-q-client', 'kr-q-result'].forEach(function (id) { on(id, 'change', loadQ); });
			['kr-q-name', 'kr-q-client'].forEach(function (id) { on(id, 'keydown', enter(loadQ)); });
			/* 自己指定时间：取消上面的「最近几分钟」 */
			['kr-q-since', 'kr-q-until'].forEach(function (id) { on(id, 'change', function () { setRange(''); loadQ(); }); });
			on('kr-mark-note', 'keydown', enter(function () { var b = document.querySelector('[data-kact="markAdd"]'); if (b) b.click(); }));
			on('kr-k-exp', 'change', function () { U.$('kr-k-until').hidden = val('kr-k-exp') !== 'until'; });
			K.api('about').then(function (a) { version = (a && a.version) || ''; });
			reload();
			K.every(function () {
				return K.api('log', null, null, false, '&n=300').then(function (r) {
					var el = U.$('kr-log');
					if (!el) return;
					el.textContent = r && r.ok !== false && (r.lines || []).length ? r.lines.join('\n') : (r && r.error) || '没有纪录（服务可能还没启动）';
					if (U.$('kr-log-follow') && U.$('kr-log-follow').checked) el.scrollTop = el.scrollHeight;
				});
			}, 5000);
		},
		hooks: { act: {
			qOn: function (m) { return K.action('/api/querylog/enable', { minutes: m }).then(function (r) { if (K.done(r, m === '0' ? '已取消暂时打开' : '查找纪录打开 ' + m + ' 分钟')) return loadQ(); }); },
			qLoad: loadQ,
			qRange: function (v) { setRange(v); U.$('kr-q-since').value = U.$('kr-q-until').value = ''; if (v !== '0') U.$('kr-q-mark').value = ''; return loadQ(); },
			qCopy: function () { return output(last && last.d, last ? last.opt : {}, false); },
			qCopyAll: function () { return grab(false); },
			qSave: function () { return grab(true); },
			markAdd: function () {
				return K.action('/api/querylog/mark/add', { note: val('kr-mark-note') }).then(function (r) {
					var x = K.done(r);
					if (!x) return;
					U.$('kr-mark-note').value = '';
					U.toast(x.warning || '已标记：锁住 ' + K.fmtNum(x.size || 0) + ' 笔，之后 ' + (x.after || 0) + ' 分钟的也会收进来', x.warning ? 'warn' : 'ok');
					return reload();
				});
			},
			markCopy: function (id) { return markText(id, false); },
			markSave: function (id) { return markText(id, true); },
			markView: function (id) {
				U.$('kr-q-mark').value = id;
				U.$('kr-q-since').value = U.$('kr-q-until').value = '';
				setRange('0');
				return loadQ().then(function () { var c = U.$('kuroshio-querylog'); if (c) c.scrollIntoView({ behavior: 'smooth', block: 'start' }); });
			},
			markUpdate: function (id) {
				var g = function (k) { return val('kr-m-' + id + '-' + k); }, bad = [['before', 0, 120], ['after', 0, 120], ['keep', 1, 168]].some(function (x) { return !/^\d+$/.test(g(x[0])) || +g(x[0]) < x[1] || +g(x[0]) > x[2]; });
				if (bad) { U.toast('前、后要 0～120 分钟，保留要 1～168 小时', 'warn'); return; }
				openMark = String(id);
				/* 附注清空也要送出去（K.action 会略过空白的参数） */
				return K.action('/api/querylog/mark/update', { id: id, before: g('before'), after: g('after'), keep: g('keep'), note: g('note') || ' ' }).then(function (r) { if (K.done(r, '已更新标记')) return reload(); });
			},
			markDel: function (id) {
				var m = markOf(id);
				return U.dialog({ title: '删除这个标记？', body: '<p>' + esc(m ? markName(m) : '') + '</p><p>锁住的纪录会一起清掉。</p>', ok: '删除', danger: true }).then(function (y) {
					if (y) return K.action('/api/querylog/mark/delete', { id: id }).then(function (r) { if (K.done(r, '已删除标记')) return reload(); });
				});
			},
			keyAdd: function () {
				var q = { name: val('kr-k-name'), act: U.$('kr-k-act').checked ? 1 : 0 }, e = val('kr-k-exp');
				if (e === 'until') {
					q.until = fromInput(val('kr-k-until'));
					if (!q.until || q.until <= Date.now()) { U.toast('到期时间要填未来的时间', 'warn'); return; }
				} else if (e !== '0') q.days = e;
				return K.action('/api/debug/keys/add', q).then(function (r) {
					var d = K.done(r);
					if (!d) return;
					U.$('kr-k-name').value = '';
					loadKeys();
					showKey(d);
				});
			},
			keyDel: function (arg) {
				var i = arg.indexOf('|'), id = arg.slice(0, i);
				return U.dialog({ title: '作废「' + arg.slice(i + 1) + '」？', body: '<p>用这组网址的设备会立刻打不开。</p>', ok: '作废', danger: true }).then(function (y) {
					if (y) return K.action('/api/debug/keys/revoke', { id: id }).then(function (r) { if (K.done(r, '已作废')) return loadKeys(); });
				});
			}
		} }
	});
})(KURO);
