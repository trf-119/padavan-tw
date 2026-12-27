/*
 * padavan-tw：智能 DNS 子页组（docs/HANDOFF-UI.md 第 13 节）
 * 移植自智能 DNS 的 LuCI 接口（openwrt/luci-app-kuroshio，GPL-3.0-or-later）：3.2.0 起移植，跟到 3.6.7
 * 3.5.3（安全修正）：智能 DNS API 回来的外来文本（好友、上游、网络上的版本文本、错误原因…）放进 innerHTML 前一律 esc()
 *
 * 这支是共用框架：
 * - KURO.api()：/kuroshio_api.cgi（13.3）
 * - KURO.uci：UCI 文本档的读写（保留不认得的区段、选项与注解；没改过的行原样输出）
 * - KURO.fields() / grid()：依字段描述画出表单，改动先存在内存，按「保存并应用」才一次送出
 * - 分页：#status、#dashboard…（各页的进程在 tw_kuro_*.js，用到才加载）
 * 注意：httpd 会处理 .js 里的 ej 标记，这个文档不能出现小于号接百分号或井号
 */
window.TW_HASH_ROUTE = true;	/* 这组页面用网址的 # 切换分页，TW.goHash 不要当成区块来卷动 */
var KURO = (function () {
	'use strict';
	var U = TW, esc = U.esc;

	/* ---------- 管理 API（/kuroshio_api.cgi） ---------- */
	/* q 是要转给管理 API 的查找字符串：每个值先编码、用 & 串起来，整串再编码一次（13.3） */
	/* 同时最多送 2 个（路由器每个请求都要启动一次进程），其余排队（同 LuCI common.js） */
	var inflight = 0, waiting = [];
	function pump() {
		while (inflight < 2 && waiting.length) {
			var job = waiting.shift();
			inflight++;
			job.fn().then(function (v) { inflight--; pump(); return v; }, function (e) { inflight--; pump(); throw e; }).then(job.res, job.rej);
		}
	}
	function limited(fn) { return new Promise(function (res, rej) { waiting.push({ fn: fn, res: res, rej: rej }); pump(); }); }
	function api(op, path, params, post, extra) {
		return limited(function () { return api1(op, path, params, post, extra); });
	}
	function api1(op, path, params, post, extra) {
		var inner = Object.keys(params || {}).filter(function (k) { return params[k] != null && params[k] !== ''; }).map(function (k) {
			/* ! ' ( ) * 也要编码：encodeURIComponent 不编这几个，httpd 与 kuroshio.sh 会挡下来（「出问题了」的附注会用到） */
			return encodeURIComponent(k) + '=' + encodeURIComponent(params[k]).replace(/[!'()*]/g, function (c) { return '%' + c.charCodeAt(0).toString(16).toUpperCase(); });
		}).join('&');
		var body = 'op=' + op + (path ? '&path=' + encodeURIComponent(path) : '') + (inner ? '&q=' + encodeURIComponent(inner) : '') + (extra || '');
		/* X-TW-Request：httpd 只收带这个标头的请求（别的网站加不了自定义标头，挡跨站请求） */
		var req = post ? fetch('/kuroshio_api.cgi', { method: 'POST', credentials: 'same-origin', cache: 'no-store',
			headers: { 'Content-Type': 'application/x-www-form-urlencoded', 'X-TW-Request': '1' }, body: body })
			: fetch('/kuroshio_api.cgi?' + body, { credentials: 'same-origin', cache: 'no-store', headers: { 'X-TW-Request': '1' } });
		return req.then(function (r) { return r.text(); }).then(function (t) {
			if (!t) return { ok: false, error: '这个固件没有智能 DNS 管理接口（请更新固件）' };
			try { return JSON.parse(t); } catch (e) { return { ok: false, error: '回应格式错误' }; }
		}, function (e) { return { ok: false, error: '连不到路由器：' + (e && e.message || e) }; });
	}
	/* 查看类：成功回内容，失败（服务没运行、不允许）回 null */
	function view(path, params) {
		return api('api', path, params).then(function (r) { return (r && r.ok !== false && r.result != null && typeof r.result === 'object') ? r.result : null; });
	}
	/* 动作类（POST，不自动重试：可能已经送到） */
	function action(path, params) { return api('action', path, params, true); }
	/*
	 * 更新过滤清单
	 * - 智能 DNS 3.3.0 起（管理 API 版本 2）：背景运行，立刻回 runId；结果在 /api/status 的 filter.update，
	 *   state 是 idle 而且 runId 大于等于拿到的那一个，就是这一次（或之后的一次）结束了（docs/integration.md）
	 * - 3.2.x 以前：等到下载完才回，D3 实测约 68 秒，超过后端转接的 60 秒上限，会回「没有回应」但其实有在更新
	 */
	var listsRun = null;
	function updateLists() {
		if (listsRun) { U.toast('过滤清单还在更新中，完成后会通知', 'warn'); return listsRun; }
		U.toast('开始更新过滤清单…', 'ok');
		listsRun = action('/api/filter/update').then(function (r) {
			var x = r && r.ok !== false ? r.result : null;
			if (x && x.runId != null) return waitLists(x.runId, Date.now());
			if (r && r.ok === false && /没有回应/.test(r.error || '')) { U.toast('已送出更新：清单下载比较久，约 1～2 分钟后到「状态」看过滤规则数', 'warn'); return; }
			done(r, '已重新下载过滤清单');
		}).then(function () { listsRun = null; }, function (e) { listsRun = null; throw e; });
		return listsRun;
	}
	function waitLists(runId, t0) {
		return new Promise(function (res) {
			var tick = function () {
				view('/api/status').then(function (s) {
					var u = s && s.filter && s.filter.update;
					if (u && u.state === 'idle' && u.runId != null && u.runId >= runId) {
						if (u.error) U.toast('更新过滤清单失败：' + u.error, 'bad');
						else U.toast(u.changed === false ? '过滤清单都是最新的，没有变动' : '已重新下载过滤清单', 'ok');
						return res();
					}
					/* 等太久就不再追（服务可能重新启动过，runId 从头算） */
					if (Date.now() - t0 > 6 * 60 * 1000) { U.toast('过滤清单更新还没有结果，稍后到「状态」看过滤规则数', 'warn'); return res(); }
					setTimeout(tick, 3000);
				});
			};
			setTimeout(tick, 2000);
		});
	}
	/* 动作的结果：失败时跳通知并回 null */
	function done(r, okText) {
		if (!r || r.ok === false) { U.toast((r && r.error) || '操作失败', 'bad'); return null; }
		var x = r.result;
		if (x && x.ok === false) { U.toast(x.error || x.reason || '操作失败', 'warn'); return null; }
		if (okText) U.toast(okText, 'ok');
		return x == null ? {} : x;
	}

	var defaults = null, defaultsP = null;
	function loadDefaults() {
		if (!defaultsP) defaultsP = api('defaults').then(function (d) { defaults = (d && d.ok !== false) ? d : {}; return defaults; });
		return defaultsP;
	}
	function def(path) {
		return String(path || '').split('.').reduce(function (a, k) { return a == null ? undefined : a[k]; }, defaults || {});
	}

	/* ---------- UCI 文本档 ---------- */
	/* 一行拆成字：跟 sh 一样，'…' 原样、"…" 可以用反斜线，相邻的引号字符级联在一起（'it'\''s'） */
	function words(line) {
		var out = [], i = 0, n = line.length, w, any, c;
		while (i < n) {
			while (i < n && /\s/.test(line[i])) i++;
			if (i >= n || line[i] == '#') break;
			w = ''; any = false;
			while (i < n && !/\s/.test(line[i])) {
				c = line[i]; any = true;
				if (c == "'") { var j = line.indexOf("'", i + 1); if (j < 0) j = n; w += line.slice(i + 1, j); i = j + 1; }
				else if (c == '"') { i++; while (i < n && line[i] != '"') { if (line[i] == '\\' && i + 1 < n) i++; w += line[i]; i++; } i++; }
				else if (c == '\\' && i + 1 < n) { w += line[i + 1]; i += 2; }
				else { w += c; i++; }
			}
			if (any) out.push(w);
		}
		return out;
	}
	function q(v) { return "'" + String(v).replace(/'/g, "'\\''") + "'"; }
	/* 新选项放在区段最后一个选项后面（不要放到区段之间的空行后面） */
	function tail(s) { var i = s.items.length; while (i > 0 && s.items[i - 1].t == 'c' && !s.items[i - 1].raw.trim()) i--; return i; }

	var uci = {
		orig: '', head: [], secs: [], seq: 0,
		load: function (text) {
			this.orig = text = String(text || '').replace(/\r\n/g, '\n');
			this.head = []; this.secs = []; this.seq = 0;
			var cur = null, lines = text.split('\n'), self = this;
			if (lines.length && lines[lines.length - 1] === '') lines.pop();
			lines.forEach(function (raw) {
				var w = words(raw);
				if (!w.length) { (cur ? cur.items : self.head).push({ t: 'c', raw: raw }); return; }
				if (w[0] == 'config') {
					cur = { type: w[1] || '', name: w[2] || '', raw: raw, items: [] };
					cur.id = cur.name || ('_a' + (++self.seq));
					self.secs.push(cur);
					return;
				}
				if (!cur) { self.head.push({ t: 'c', raw: raw }); return; }
				if ((w[0] == 'option' || w[0] == 'list') && w[1]) cur.items.push({ t: w[0] == 'list' ? 'l' : 'o', k: w[1], v: w.length > 2 ? w[2] : '', raw: raw });
				else cur.items.push({ t: 'c', raw: raw });
			});
		},
		text: function () {
			var out = this.head.map(function (x) { return x.raw; });
			this.secs.forEach(function (s) {
				out.push(s.raw != null ? s.raw : 'config ' + s.type + (s.name ? ' ' + q(s.name) : ''));
				s.items.forEach(function (x) {
					out.push(x.raw != null ? x.raw : '\t' + (x.t == 'l' ? 'list ' : 'option ') + x.k + ' ' + q(x.v));
				});
			});
			return out.join('\n') + '\n';
		},
		dirty: function () { return this.text() !== (this.orig ? this.orig.replace(/\n*$/, '\n') : '\n'); },
		sec: function (id) { for (var i = 0; i < this.secs.length; i++) if (this.secs[i].id == id) return this.secs[i]; return null; },
		sections: function (type) { return this.secs.filter(function (s) { return s.type == type; }); },
		/* 有没有这个选项（option 或 list） */
		has: function (id, k) { var s = this.sec(id); return !!s && s.items.some(function (x) { return x.k == k && x.t != 'c'; }); },
		get: function (id, k) {
			var s = this.sec(id), v;
			if (!s) return undefined;
			s.items.forEach(function (x) { if (x.k == k && x.t == 'o') v = x.v; });
			if (v === undefined) { var l = this.list(id, k); if (l.length) v = l[0]; }
			return v;
		},
		list: function (id, k) {
			var s = this.sec(id);
			if (!s) return [];
			return s.items.filter(function (x) { return x.k == k && x.t != 'c'; }).map(function (x) { return x.v; });
		},
		/* 具名区段不存在时创建（类型：main 是 kuroshio，其他跟名称相同，同 kuroshio.sh 的 uci_set） */
		ensure: function (id, type) {
			var s = this.sec(id);
			if (s) return s;
			s = { type: type || (id == 'main' ? 'kuroshio' : id), name: id, id: id, items: [] };
			this.secs.push(s);
			return s;
		},
		set: function (id, k, v) {
			var s = this.ensure(id), done = false;
			s.items = s.items.filter(function (x) {
				if (x.k != k || x.t == 'c') return true;
				if (!done && x.t == 'o') { done = true; if (x.v !== String(v)) { x.v = String(v); x.raw = null; } return true; }
				return false;
			});
			if (!done) s.items.splice(tail(s), 0, { t: 'o', k: k, v: String(v) });
		},
		setList: function (id, k, arr) {
			var s = this.ensure(id), at = -1, same = this.list(id, k);
			if (same.length == arr.length && same.every(function (v, i) { return v === arr[i]; }) && !s.items.some(function (x) { return x.k == k && x.t == 'o'; })) return;
			s.items = s.items.filter(function (x, i) { if (x.k == k && x.t != 'c') { if (at < 0) at = i; return false; } return true; });
			if (at < 0) at = tail(s);
			var add = arr.map(function (v) { return { t: 'l', k: k, v: String(v) }; });
			s.items.splice.apply(s.items, [Math.min(at, s.items.length), 0].concat(add));
		},
		unset: function (id, k) {
			var s = this.sec(id);
			if (s) s.items = s.items.filter(function (x) { return x.k != k || x.t == 'c'; });
		},
		/* 添加匿名区段：放在同类型最后一个后面 */
		add: function (type) {
			var s = { type: type, name: '', id: '_a' + (++this.seq), items: [] }, last = -1;
			this.secs.forEach(function (x, i) { if (x.type == type) last = i; });
			if (last < 0) this.secs.push(s); else this.secs.splice(last + 1, 0, s);
			return s;
		},
		remove: function (id) { this.secs = this.secs.filter(function (s) { return s.id != id; }); },
		/* 在同类型的区段之间上下移 */
		move: function (id, dir) {
			var s = this.sec(id);
			if (!s) return;
			var same = this.sections(s.type), i = same.indexOf(s), j = i + dir;
			if (j < 0 || j >= same.length) return;
			var a = this.secs.indexOf(s), b = this.secs.indexOf(same[j]);
			this.secs[a] = same[j]; this.secs[b] = s;
		},
		/* 依新的顺序重排同类型的区段（占用原本的位置） */
		reorder: function (type, ids) {
			var self = this, slots = [], order = ids.map(function (id) { return self.sec(id); }).filter(Boolean);
			this.secs.forEach(function (s, i) { if (s.type == type) slots.push(i); });
			var rest = this.sections(type).filter(function (s) { return order.indexOf(s) < 0; });
			order = order.concat(rest);
			var keep = this.secs.filter(function (s) { return s.type != type; }), out = [], k = 0, o = 0;
			for (var i = 0; i < this.secs.length; i++) out.push(slots.indexOf(i) >= 0 ? order[o++] : keep[k++]);
			while (o < order.length) out.push(order[o++]);
			this.secs = out;
		}
	};

	/* ---------- nvram（13.4：这些设置用 nvram，改 UCI 档没用） ---------- */
	var nv = { orig: {}, cur: {} };
	function nvGet(k) { return nv.cur.hasOwnProperty(k) ? nv.cur[k] : nv.orig[k]; }
	/* Token 类不送到浏览器（nv.orig 没有这一项）：清空输入框等于没改，不能变成字符串 "undefined" */
	function nvSet(k, v) { v = v == null ? '' : String(v); if (v === String(nv.orig[k] == null ? '' : nv.orig[k])) delete nv.cur[k]; else nv.cur[k] = v; }
	function nvDirty() { return Object.keys(nv.cur); }

	/* ---------- 模式（简易／专业，记在浏览器，不改路由器） ---------- */
	function isPro() { try { return localStorage.getItem('kuroshio-ui-mode') == 'pro'; } catch (e) { return false; } }
	function setPro(on) { try { localStorage.setItem('kuroshio-ui-mode', on ? 'pro' : 'simple'); } catch (e) {} render(); }

	/* ---------- 字段 ---------- */
	/*
	 * 字段描述：{ k: 'doh.port' 或 'nv:kuroshio_doh', t: 'flag|text|pass|select|radio|list|multi|area|html',
	 *   l: 标题, d: 说明, ph: 提示, dp: 默认值路径（op=defaults）, def: 没设置时的值, v: 检查（见 CHECK）,
	 *   opts: [[值, 文本]…], pro: 专业模式才显示, dep: { 'sec.opt': 值或[值…] } 或函数（回 true 才显示）, html: 函数（t=html） }
	 */
	var FIELDS = {}, fseq = 0;
	var CHECK = {
		port: function (v) { return /^\d+$/.test(v) && +v >= 1 && +v <= 65535 || '请输入 1～65535 的端口号'; },
		uint: function (v) { return /^\d+$/.test(v) || '请输入 0 或正整数'; },
		ufloat: function (v) { return /^\d+(\.\d+)?$/.test(v) || '请输入数字（例如 0.3）'; },
		hostname: function (v) { return /^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)*\.?$/.test(v) || '请输入域名名称，例如 dns.example.com'; },
		domain: function (v) { return (/^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$/i.test(v) && !/\.\d+$/.test(v)) || '请输入完整的域名名称，例如 dns.example.com'; },
		email: function (v) { return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v) || '信箱格式不正确'; },
		url: function (v) { return /^https?:\/\/\S+$/.test(v) || '请输入 http:// 或 https:// 开头的网址'; },
		hhmm: function (v) { return /^([01]\d|2[0-3]):[0-5]\d$/.test(v) || '格式：HH:MM'; },
		path: function (v) { return /^\/\S*$/.test(v) || '请输入完整路径（/ 开头，不能有空白）'; },
		ip: function (v) { return isIp4(v) || isIp6(v) || '「' + v + '」不是 IP 地址'; },
		ip4: function (v) { return isIp4(v) || '「' + v + '」不是 IPv4 地址'; },
		cidr: function (v) { return checkCidr(v); },
		cidr4: function (v) { var m = /^([^/]+)(?:\/(\d{1,2}))?$/.exec(v); return (m && isIp4(m[1]) && (m[2] == null || +m[2] <= 32)) || '格式：IPv4 网段，例如 203.0.113.0/24'; },
		iface: function (v) { return /^[A-Za-z0-9_.@:-]{1,32}$/.test(v) || '接口名称只能有英数字与 . _ - @ :'; }
	};
	function range(a, b, float) {
		return function (v) { var n = float ? parseFloat(v) : parseInt(v, 10); return (/^-?\d+(\.\d+)?$/.test(v) && (float || /^-?\d+$/.test(v)) && n >= a && n <= b) || '请输入 ' + a + '～' + b + ' 之间的数字'; };
	}
	function isIp4(s) { return /^\d+\.\d+\.\d+\.\d+$/.test(s) && s.split('.').every(function (x) { return +x <= 255 && (x.length == 1 || x[0] != '0'); }); }
	/* 跟后端解析一致（移植自 LuCI access.js） */
	function isIp6(s) {
		if (!/^[0-9a-fA-F:.]+$/.test(s) || s.indexOf(':') < 0) return false;
		var dbl = s.split('::');
		if (dbl.length > 2) return false;
		var parts = function (p) { return p === '' ? [] : p.split(':'); };
		var all = parts(dbl[0]).concat(dbl.length == 2 ? parts(dbl[1]) : []), n = 0;
		for (var i = 0; i < all.length; i++) {
			if (all[i].indexOf('.') >= 0) { if (i != all.length - 1 || !isIp4(all[i])) return false; n += 2; }
			else if (/^[0-9a-fA-F]{1,4}$/.test(all[i])) n++;
			else return false;
		}
		return dbl.length == 2 ? n <= 7 : n == 8;
	}
	function checkCidr(v) {
		var m = /^([^/\s]+)(?:\/(\d{1,3}))?$/.exec(v || '');
		if (!m) return '格式是 IP 或 IP/前缀长度，例如 203.0.113.7、198.51.100.0/24、2001:db8::/32';
		var v4 = /^\d+\.\d+\.\d+\.\d+$/.test(m[1]);
		if (!(v4 ? isIp4(m[1]) : isIp6(m[1]))) return '「' + m[1] + '」不是 IP 地址（不含端口号与中括号）';
		if (m[2] != null && +m[2] > (v4 ? 32 : 128)) return v4 ? 'IPv4 的前缀长度是 0～32' : 'IPv6 的前缀长度是 0～128';
		return true;
	}

	function keyOf(f) { return f.k; }
	function rawValue(f) {
		var k = f.k;
		if (k.indexOf('nv:') === 0) return nvGet(k.slice(3));
		var p = k.split('.'), id = p[0], o = p[1];
		if (f.t == 'list' || f.t == 'multi') return uci.has(id, o) ? uci.list(id, o) : undefined;
		return uci.get(id, o);
	}
	/* 目前的值（没设置时用 def） */
	function value(f) {
		var v = rawValue(f);
		if (v === undefined || v === null) v = f.def;
		return v;
	}
	function valueOfKey(k) { return FIELDS[k] ? value(FIELDS[k]) : (k.indexOf('nv:') === 0 ? nvGet(k.slice(3)) : uci.get(k.split('.')[0], k.split('.')[1])); }
	function write(f, v) {
		var k = f.k;
		if (k.indexOf('nv:') === 0) { nvSet(k.slice(3), v); return; }
		var p = k.split('.'), id = p[0], o = p[1];
		if (f.t == 'list' || f.t == 'multi') {
			if (!v.length) uci.unset(id, o);
			else uci.setList(id, o, v);
			return;
		}
		if (f.t == 'flag') { uci.set(id, o, v); return; }
		if (v === '' && f.rmempty !== false) uci.unset(id, o); else uci.set(id, o, v);
	}
	function placeholder(f) {
		if (f.ph != null) return f.ph;
		/* 3.5.1 起有些默认值是 "auto"（resolver.cacheMax、site.minClients、system.maxDohInflight 等）：留空＝自动 */
		if (f.dp) { var d = def(f.dp); if (d === 'auto') return '自动'; if (d != null && typeof d != 'object') return String(d); }
		return '';
	}
	function depOk(f) {
		if (!f.dep) return true;
		if (typeof f.dep == 'function') return !!f.dep();
		return Object.keys(f.dep).every(function (k) {
			var want = [].concat(f.dep[k]), v = valueOfKey(k);
			return want.indexOf(v == null ? '' : String(v)) >= 0;
		});
	}
	function check(f, v) {
		var fn = typeof f.v == 'function' ? f.v : CHECK[f.v];
		if (!fn) return true;
		if (f.t == 'list') {
			for (var i = 0; i < v.length; i++) { var r = fn(v[i]); if (r !== true) return r; }
			return true;
		}
		return v === '' ? true : fn(v);
	}

	function fieldId(f) { return 'kf-' + f.id; }
	function field(f) {
		if (f.pro && !isPro()) return '';
		f.id = f.id || ++fseq;
		FIELDS[f.k] = f;
		var id = fieldId(f), v = value(f), h = '', ctl;
		var hidden = depOk(f) ? '' : ' hidden';
		var desc = f.d ? '<div class="tw-help">' + f.d + '</div>' : '';
		var attrs = ' id="' + id + '" data-kf="' + esc(f.k) + '"';
		switch (f.t) {
		case 'flag':
			var on = String(v) == '1';
			return '<div class="tw-field kr-field" data-kfrow="' + esc(f.k) + '"' + hidden + '><label class="tw-switch"><input type="checkbox"' + attrs + (on ? ' checked' : '') + '><span class="tw-track"></span>' + esc(f.l) + '</label>' + desc + '<div class="kr-err" id="' + id + '-err"></div></div>';
		case 'select':
			ctl = '<select' + attrs + '>' + f.opts.map(function (o) { return '<option value="' + esc(o[0]) + '"' + (String(v == null ? '' : v) == o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>';
			break;
		case 'radio':
			ctl = '<div class="kr-radios" role="radiogroup"' + attrs + '>' + f.opts.map(function (o, i) {
				return '<label class="kr-radio"><input type="radio" name="' + id + '" value="' + esc(o[0]) + '"' + (String(v) == o[0] ? ' checked' : '') + '><span><b>' + esc(o[1]) + '</b>' + (o[2] ? '<small>' + esc(o[2]) + '</small>' : '') + '</span></label>';
			}).join('') + '</div>';
			break;
		case 'multi':
			var arr = v == null ? [] : [].concat(v);
			ctl = '<div class="kr-checks"' + attrs + '>' + f.opts.map(function (o) {
				return '<label class="kr-check"><input type="checkbox" value="' + esc(o[0]) + '"' + (arr.indexOf(o[0]) >= 0 ? ' checked' : '') + '><span>' + esc(o[1]) + '</span></label>';
			}).join('') + '</div>';
			break;
		case 'list':
			ctl = '<textarea rows="' + Math.max(3, Math.min(10, (v || []).length + 1)) + '" spellcheck="false" placeholder="' + esc(placeholder(f)) + '"' + attrs + '>' + esc((v || []).join('\n')) + '</textarea>';
			desc = '<div class="tw-help">一行一个。' + (f.d || '') + '</div>';
			break;
		case 'area':
			ctl = '<textarea rows="' + (f.rows || 8) + '" spellcheck="false" wrap="off" class="kr-mono"' + (f.ro ? ' readonly' : '') + attrs + '>' + esc(v || '') + '</textarea>';
			break;
		case 'html':
			return '<div class="tw-field kr-field kr-wide" data-kfrow="' + esc(f.k) + '"' + hidden + '>' + (f.l ? '<span class="tw-field-label">' + esc(f.l) + '</span>' : '') + '<div id="' + id + '">' + f.html() + '</div>' + desc + '</div>';
		default:
			ctl = '<input type="' + (f.t == 'pass' ? 'password' : 'text') + '" autocomplete="' + (f.t == 'pass' ? 'new-password' : 'off') + '" spellcheck="false" value="' + esc(f.t == 'pass' ? '' : (v == null ? '' : v)) + '" placeholder="' + esc(placeholder(f)) + '"' + attrs + '>';
		}
		return '<div class="tw-field kr-field' + (f.t == 'list' || f.t == 'area' || f.t == 'radio' || f.t == 'multi' ? ' kr-wide' : '') + '" data-kfrow="' + esc(f.k) + '"' + hidden + '><label class="tw-field-label" for="' + id + '">' + esc(f.l) + '</label>' + ctl + desc + '<div class="kr-err" id="' + id + '-err"></div></div>';
	}
	function fields(list) { return '<div class="tw-fields kr-fields">' + list.map(field).join('') + '</div>'; }

	/* 从画面读值 */
	function readField(f) {
		var el = U.$(fieldId(f));
		if (!el) return null;
		switch (f.t) {
		case 'flag': return el.checked ? '1' : '0';
		case 'radio': var r = el.querySelector('input:checked'); return r ? r.value : '';
		case 'multi': return [].slice.call(el.querySelectorAll('input:checked')).map(function (c) { return c.value; });
		case 'list': return el.value.split('\n').map(function (s) { return s.trim(); }).filter(Boolean);
		default: return el.value.trim();
		}
	}
	var errors = {};
	function onInput(ev) {
		var t = ev.target, row = t.closest && t.closest('[data-kf]');
		var key = (t.getAttribute && t.getAttribute('data-kf')) || (row && row.getAttribute('data-kf'));
		var f = key && FIELDS[key];
		if (!f || f.ro || f.t == 'html') return;
		var v = readField(f);
		if (f.t == 'pass' && v === '') { if (f.k.indexOf('nv:') === 0) nvSet(f.k.slice(3), nv.orig[f.k.slice(3)]); refresh(); return; }
		var ok = check(f, v), err = U.$(fieldId(f) + '-err');
		if (ok !== true) { errors[f.k] = ok; if (err) err.textContent = ok; refresh(); return; }
		delete errors[f.k];
		if (err) err.textContent = '';
		if (f.onset) f.onset(v); else write(f, v);
		refresh();
	}
	/* 依赖关系、保存列 */
	function refresh() {
		Object.keys(FIELDS).forEach(function (k) {
			var f = FIELDS[k], row = document.querySelector('[data-kfrow="' + cssEsc(k) + '"]');
			if (row) row.hidden = !depOk(f);
		});
		var n = changes(), bar = U.$('kr-savebar');
		if (!bar) return;
		bar.hidden = !n;
		var e = Object.keys(errors).length;
		U.$('kr-save-text').textContent = e ? '有 ' + e + ' 个字段格式不正确，请先修正' : '有 ' + n + ' 处设置还没应用';
		U.$('kr-save-btn').disabled = !!e;
		if (pageHooks.onchange) pageHooks.onchange();
	}
	function cssEsc(s) { return String(s).replace(/["\\]/g, '\\$&'); }
	function changes() {
		var n = nvDirty().length + fileDirty().length;
		if (uci.dirty()) {
			/* 多出来与少掉的行（不看顺序），取较多的一边当作改了几处 */
			var cnt = {}, add = 0, del = 0;
			uci.orig.replace(/\n*$/, '\n').split('\n').forEach(function (l) { cnt[l] = (cnt[l] || 0) + 1; });
			uci.text().split('\n').forEach(function (l) { if (cnt[l]) cnt[l]--; else add++; });
			Object.keys(cnt).forEach(function (k) { del += cnt[k]; });
			n += Math.max(1, add, del);
		}
		return n;
	}

	/*
	 * 智能 DNS 的文本档：自定义规则 custom-rules.txt、评测名单 benchmark/*.txt
	 * （/etc/storage/kuroshio/ 底下；httpd 的 kuroshio.<文档名> 字段，存盘不用重新启动：自定义规则 3 秒内生效、评测名单下次评测时读）
	 */
	var files = { orig: {}, cur: {} };
	function fileNorm(v) { return String(v == null ? '' : v).replace(/\r\n/g, '\n'); }
	function fileLoad(map) {
		files.orig = {}; files.cur = {};
		Object.keys(map || {}).forEach(function (k) { files.orig[k] = map[k] == null ? null : fileNorm(map[k]); });
	}
	function fileGet(n) { return files.cur.hasOwnProperty(n) ? files.cur[n] : files.orig[n]; }
	function fileSet(n, v) {
		v = fileNorm(v);
		if (v === fileNorm(files.orig[n])) delete files.cur[n]; else files.cur[n] = v;
		refresh();
	}
	function fileDirty() { return Object.keys(files.cur); }
	/* 重新读一次文档内容（智能 DNS自己改了文档之后，例如恢复缺省自定义规则）：重抓这一页，取出 xmp 里的原文 */
	function fileReload(drop) {
		return fetch(location.pathname, { credentials: 'same-origin', cache: 'no-store' }).then(function (r) { return r.text(); }).then(function (t) {
			var d = new DOMParser().parseFromString(t, 'text/html'), map = {};
			Object.keys(files.orig).forEach(function (k) { map[k] = files.orig[k]; });
			var get = function (id) { var el = d.getElementById(id); return el ? el.textContent.replace(/^\n/, '') : null; };
			map['custom-rules.txt'] = get('kuro-rules');
			['iplist.txt', 'dohlist.txt', 'dotlist.txt', 'doqlist.txt', 'web.txt', 'blacklist.txt'].forEach(function (f, i) { map['benchmark/' + f] = get('kuro-b' + (i + 1)); });
			var keep = drop ? {} : files.cur;
			fileLoad(map);
			Object.keys(keep).forEach(function (k) { if (keep[k] !== files.orig[k]) files.cur[k] = keep[k]; });
		});
	}
	/* 文档用的文本框：data-kfile 是文档名，内容跟着 fileGet（换分页回来还在） */
	function fileArea(name, o) {
		o = o || {};
		var v = fileGet(name);
		/* textarea 开头的换行会被 HTML 吃掉，前面多放一个 */
		return '<textarea class="kr-mono' + (o.cls ? ' ' + o.cls : '') + '" rows="' + (o.rows || 8) + '" wrap="off" spellcheck="false" data-kfile="' + esc(name) + '"' +
			(o.label ? ' aria-label="' + esc(o.label) + '"' : '') + (o.ph ? ' placeholder="' + esc(o.ph) + '"' : '') + '>\n' + esc(v == null ? '' : v) + '</textarea>';
	}

	/* 设置档还没创建（智能 DNS 第一次启动时才会从默认值拷贝）：这时不能写 UCI，否则会盖掉缺省的过滤清单等 */
	function noUci() { return !/^config\s/m.test(uci.orig); }

	/* ---------- 保存并应用 ---------- */
	/*
	 * 表单送出时的大小：httpd 一次只收 64 KB（post_buf），超过的部分会被直接截掉、照样存进 Flash。
	 * 送出时换行是 CRLF、中文一个字网址编码后 9 bytes，所以要算整份编码后的长度，不能只看文档大小
	 */
	var FORM_MAX = 64000;
	function formBytes(fields) {
		var all = { current_page: location.pathname.replace(/^\//, ''), next_page: '', sid_list: 'KuroshioConf;', group_id: '', action_mode: ' Apply ', action_script: '' };
		Object.keys(fields).forEach(function (k) { all[k] = String(fields[k] == null ? '' : fields[k]).replace(/\r?\n/g, '\r\n'); });
		return new URLSearchParams(all).toString().length;
	}
	function save() {
		var fields = {}, impacts = [];
		if (Object.keys(errors).length) { U.toast('有字段格式不正确', 'bad'); return; }
		/* 分页自己的检查（例如 DuckDNS 只能用 duckdns.org 底下的名称）：回程文本就挡下来 */
		var why = pageHooks.beforeSave && pageHooks.beforeSave();
		if (why) { U.toast(why, 'bad'); return; }
		if (uci.dirty() && !noUci()) fields['kuroshio.kuroshio.uci'] = uci.text();
		nvDirty().forEach(function (k) { fields[k] = nv.cur[k]; });
		var restart = Object.keys(fields).length > 0;
		fileDirty().forEach(function (n) {
			var t = files.cur[n];
			if (t && !/\n$/.test(t)) t += '\n';
			fields['kuroshio.' + n] = t;
		});
		var size = formBytes(fields);
		if (size > FORM_MAX) {
			U.toast('这次要存的内容送出时约 ' + Math.ceil(size / 1024) + ' KB，超过路由器一次能收的 62 KB。' +
				(fileDirty().length + (uci.dirty() ? 1 : 0) > 1 ? '请分几次存（一次改一个档），或' : '请') + '删掉一些内容', 'bad');
			return;
		}
		/* 开关本身改了：下面另外有一行说明（启动或停止），不是重新加载 */
		if (restart && !nv.cur.hasOwnProperty('kuroshio_enable')) impacts.push(nv.cur.hasOwnProperty('kuroshio_log')
			? '智能 DNS 重新启动（约 5～10 秒，日志等级要重新启动才会生效），这段期间由运营商 DNS 暂代、没有过滤'
			: '智能 DNS 重新加载设置（不改用运营商 DNS；换上新设置时约有几秒查不到。新设置有错时继续用原本的设置，原因显示在状态页）');
		if (files.cur.hasOwnProperty('custom-rules.txt')) impacts.push('自定义规则 3 秒内生效（不用重新启动）');
		if (fileDirty().some(function (n) { return n.indexOf('benchmark/') === 0; })) impacts.push('评测名单在下次每日评测时使用');
		impacts.push('设置存在路由器上，存盘后立即写进 Flash，断电也不会遗失');
		if (['kuroshio_enable', 'kuroshio_dot', 'kuroshio_doq', 'kuroshio_doh', 'kuroshio_doh_port', 'kuroshio_doh_wan_port', 'kuroshio_wan', 'kuroshio_takeover'].some(function (k) { return nv.cur.hasOwnProperty(k); }))
			impacts.push('防火墙重新加载（开放外网的端口号跟着更新），连接会断一下');
		if (nv.cur.hasOwnProperty('kuroshio_takeover')) impacts.push(nv.cur.kuroshio_takeover == 'hijack' ? '积极劫持：局域网送往任何 DNS 的 53 端口都转回路由器；DHCP／RA 改发路由器（设备重新连接或续约后生效）' : '取消积极劫持：53 端口不再转回路由器，DHCP 照 DHCP 页的设置');
		if (nv.cur.hasOwnProperty('kuroshio_enable')) impacts.push(nv.cur.kuroshio_enable == '1' ? '局域网的 DNS 改由智能 DNS 回答' : '改回运营商的 DNS（没有过滤与 CDN 加速）');
		if (!Object.keys(fields).length) return;
		try { sessionStorage.setItem('kuro-tab', cur); } catch (e) {}
		U.apply({ sid: 'KuroshioConf;', fields: fields, title: '保存并应用智能 DNS 设置？', ok: '保存并应用', impacts: impacts });
	}
	function revert() {
		uci.load(uci.orig);
		nv.cur = {};
		files.cur = {};
		errors = {};
		render();
	}

	/* ---------- 共用组件 ---------- */
	function card(title, body, o) {
		o = o || {};
		return U.card({ title: title, lead: o.lead, body: body, id: o.id, extra: o.extra, cls: 'kr-card' + (o.cls ? ' ' + o.cls : '') });
	}
	function badge(text, kind) {
		var map = { ok: 'ok', warn: 'warn', err: 'bad', bad: 'bad', off: '', info: 'info' };
		return '<span class="tw-chip' + (map[kind] ? ' tw-s-' + map[kind] : '') + '">' + esc(text) + '</span>';
	}
	/* 表格：cells 是已经跳脱好的 HTML；num = 数字栏 */
	function table(head, rows, empty, num) {
		num = num || [];
		if (!rows.length) return '<p class="tw-muted kr-empty">' + esc(empty || '没有数据') + '</p>';
		return '<div class="tw-table-wrap"><table class="tw-table kr-table"><thead><tr>' + head.map(function (h, i) {
			return '<th' + (num.indexOf(i) >= 0 ? ' class="tw-right"' : '') + ' scope="col">' + esc(h) + '</th>';
		}).join('') + '</tr></thead><tbody>' + rows.map(function (r) {
			return '<tr>' + r.map(function (c, i) { return '<td' + (num.indexOf(i) >= 0 ? ' class="tw-right tw-num"' : '') + ' data-label="' + esc(head[i] || '') + '">' + (c == null ? '-' : c) + '</td>'; }).join('') + '</tr>';
		}).join('') + '</tbody></table></div>';
	}
	function kv(rows) {
		return '<dl class="tw-kv">' + rows.filter(Boolean).map(function (r) { return '<dt>' + esc(r[0]) + '</dt><dd>' + (r[1] == null ? '-' : r[1]) + '</dd>'; }).join('') + '</dl>';
	}
	function tiles(list) {
		return '<div class="kr-tiles">' + list.filter(Boolean).map(function (t) {
			return '<div class="kr-tile"><div class="kr-tile-l">' + esc(t[0]) + '</div><div class="kr-tile-v tw-num">' + esc(t[1] == null ? '-' : t[1]) + '</div>' + (t[2] ? '<div class="kr-tile-s">' + esc(t[2]) + '</div>' : '') + '</div>';
		}).join('') + '</div>';
	}
	function pre(text, id) { return '<pre class="kr-pre"' + (id ? ' id="' + id + '"' : '') + '>' + esc(text) + '</pre>'; }
	function note(html, kind) { return '<div class="tw-note' + (kind ? ' tw-s-' + kind : '') + '">' + html + '</div>'; }
	function fmtNum(n) { return n == null || isNaN(n) ? '-' : Number(n).toLocaleString('zh-TW'); }
	/* 百分比：3.5.1 起用 ui-core.js 的 pct（不是全部最多 99.9%、不是 0 最少 <0.1%，跟 LuCI 一样）；ui-core.js 还没加载或是旧版时照旧四舍五入 */
	function pct(a, b) {
		if (!b) return '-';
		var c = window.KuroshioUiCore;
		return c && typeof c.pct === 'function' ? c.pct(a / b, 1) : (100 * a / b).toFixed(1) + '%';
	}
	function p2(n) { return (n < 10 ? '0' : '') + n; }
	/* 日期时间：2026-11-12 10:22（跟智能 DNS 的 fmtTime 同一份规则） */
	function time(t, mode) {
		if (t == null || t === '' || t === 0) return '-';
		var d = new Date(typeof t === 'number' || /^\d+$/.test(t) ? Number(t) : t);
		/* 3.5.3：看不懂的时间原样显示，但很多地方直接把结果接进 HTML，先拿掉会被当成标签的字符（文本显示也不受影响） */
		if (isNaN(d)) return String(t).replace(/[<>&"']/g, '');
		var date = d.getFullYear() + '-' + p2(d.getMonth() + 1) + '-' + p2(d.getDate());
		var hm = p2(d.getHours()) + ':' + p2(d.getMinutes()), sec = ':' + p2(d.getSeconds());
		return mode === 'date' ? date : mode === 'time' ? hm : mode === 'timesec' ? hm + sec : date + ' ' + hm + (mode === 'sec' ? sec : '');
	}
	function bytes(b) { if (b == null) return '-'; if (b < 1024) return b + ' B'; if (b < 1048576) return (b / 1024).toFixed(0) + ' KB'; return (b / 1048576).toFixed(1) + ' MB'; }
	/* 按钮：data-kact 对应 pageHooks.act 里的函数 */
	function btn(label, act, o) {
		o = o || {};
		return '<button type="button" class="tw-btn' + (o.primary ? ' tw-btn-primary' : '') + (o.danger ? ' tw-btn-danger' : '') + (o.small !== false ? ' tw-btn-sm' : '') + '" data-kact="' + esc(act) + '"' +
			(o.arg != null ? ' data-arg="' + esc(o.arg) + '"' : '') + (o.id ? ' id="' + esc(o.id) + '"' : '') + (o.disabled ? ' disabled' : '') + '>' + esc(label) + '</button>';
	}
	function onClick(ev) {
		var b = ev.target.closest && ev.target.closest('[data-kact]');
		if (!b || b.disabled) return;
		var fn = (pageHooks.act || {})[b.getAttribute('data-kact')] || ACT[b.getAttribute('data-kact')];
		if (!fn) return;
		ev.preventDefault();
		var r = fn(b.getAttribute('data-arg'), b);
		if (r && r.then) { b.disabled = true; r.then(function () { b.disabled = false; }, function () { b.disabled = false; }); }
	}
	var ACT = {
		save: save,
		revert: function () { return U.dialog({ title: '放弃还没应用的变更？', ok: '放弃变更', danger: true }).then(function (y) { if (y) revert(); }); },
		mode: function (a) { setPro(a == 'pro'); }
	};

	/* ---------- 区段清单（订阅清单、自动规则、各家 CDN、调度工作） ---------- */
	/*
	 * o.type：区段类型；o.anon：匿名（可以添加、删除、排序）；o.cols：字段描述（k 只写选项名称）
	 * o.title(sec)：每列的标题；o.summary(sec)：标题旁的说明（HTML）；o.quick：列上直接可以切换的开关选项名称
	 */
	var GRIDS = {};
	function grid(o) {
		GRIDS[o.type] = o;
		var secs = uci.sections(o.type);
		var h = '<div class="kr-grid" id="kg-' + o.type + '">';
		if (!secs.length) h += '<p class="tw-muted kr-empty">' + esc(o.empty || '没有项目') + '</p>';
		secs.forEach(function (s, i) {
			var cols = o.cols.map(function (c) { var f = {}; for (var x in c) f[x] = c[x]; f.k = s.id + '.' + c.k; f.id = 'g' + o.type + '-' + s.id + '-' + c.k; return f; });
			var quick = o.quick ? cols.filter(function (c) { return c.k == s.id + '.' + o.quick; })[0] : null;
			var open = o.openId == s.id;
			h += '<details class="kr-row" data-sec="' + esc(s.id) + '"' + (open ? ' open' : '') + '><summary>';
			if (quick) { quick.id = quick.id + '-q'; FIELDS[quick.k] = quick; h += '<label class="tw-switch kr-quick" title="' + esc(quick.l) + '"><input type="checkbox" id="' + fieldId(quick) + '" data-kf="' + esc(quick.k) + '"' + (String(value(quick)) == '1' ? ' checked' : '') + ' aria-label="' + esc(quick.l) + '"><span class="tw-track"></span></label>'; }
			h += '<span class="kr-row-title">' + esc(o.title(s) || '（未命名）') + '</span>' + (o.summary ? '<span class="kr-row-sum">' + o.summary(s) + '</span>' : '') + '<span class="kr-row-chev" aria-hidden="true">' + U.icon('chevron', 16) + '</span></summary>';
			h += '<div class="kr-row-body">' + fields(cols.filter(function (c) { return !quick || c.k != quick.k; }));
			if (o.anon) h += '<div class="tw-actions kr-row-actions">' + (i > 0 ? btn('上移', 'gmove', { arg: o.type + '|' + s.id + '|-1' }) : '') + (i < secs.length - 1 ? btn('下移', 'gmove', { arg: o.type + '|' + s.id + '|1' }) : '') + btn('删除', 'gdel', { arg: o.type + '|' + s.id, danger: true }) + '</div>';
			h += '</div></details>';
		});
		h += '</div>';
		if (o.anon) h += '<div class="tw-actions kr-grid-actions">' + btn(o.addLabel || '添加', 'gadd', { arg: o.type }) + (o.extraActions || '') + '</div>';
		return h;
	}
	function redrawGrid(type) {
		var o = GRIDS[type], el = U.$('kg-' + type);
		if (!o || !el) return;
		var wrap = document.createElement('div');
		wrap.innerHTML = grid(o);
		var acts = el.nextElementSibling && el.nextElementSibling.classList.contains('kr-grid-actions') ? el.nextElementSibling : null;
		el.parentNode.replaceChild(wrap.firstChild, el);
		if (acts && wrap.firstChild) acts.parentNode.replaceChild(wrap.firstChild, acts);
		refresh();
	}
	ACT.gadd = function (type) {
		var o = GRIDS[type], s = uci.add(type);
		(o.init || []).forEach(function (kvp) { uci.set(s.id, kvp[0], kvp[1]); });
		o.openId = s.id;
		redrawGrid(type);
	};
	ACT.gdel = function (arg) {
		var p = arg.split('|'), o = GRIDS[p[0]], s = uci.sec(p[1]);
		return U.dialog({ title: '删除「' + (o.title(s) || '未命名') + '」？', body: '<p>按「保存并应用」后才会真的删除。</p>', ok: '删除', danger: true }).then(function (y) {
			if (!y) return;
			uci.remove(p[1]);
			redrawGrid(p[0]);
		});
	};
	ACT.gmove = function (arg) {
		var p = arg.split('|');
		uci.move(p[1], +p[2]);
		GRIDS[p[0]].openId = p[1];
		redrawGrid(p[0]);
	};

	/* ---------- 分页 ---------- */
	var TABS = [
		['status', '状态', 'tw_kuro.js'], ['dashboard', '仪表板', 'tw_kuro.js'], ['settings', '基本设置', 'tw_kuro_conf.js'],
		['access', '连接来源', 'tw_kuro_conf.js'], ['filter', '广告过滤', 'tw_kuro_conf.js'], ['cdn', 'CDN 中国内地节点', 'tw_kuro_conf.js'],
		['community', '社群', 'tw_kuro_comm.js'], ['advanced', '高端', 'tw_kuro_conf.js'], ['log', '日志', 'tw_kuro_log.js']
	];
	var PAGES = {}, cur = 'status', pageHooks = {}, loaded = {}, timers = [];
	function page(id, o) { PAGES[id] = o; }
	function loadScript(src) {
		if (loaded[src]) return loaded[src];
		return (loaded[src] = new Promise(function (res, rej) {
			var s = document.createElement('script');
			s.src = '/' + src;
			s.onload = res;
			s.onerror = function () { delete loaded[src]; rej(new Error('读不到 ' + src)); };
			document.head.appendChild(s);
		}));
	}
	/*
	 * 智能 DNS 3.3.0 起的共用纯函数（KuroshioUiCore：恢复缺省清单的比对等，LuCI 与 Windows 设置页用同一份）
	 * 固件的 /usr/share/kuroshio/shared，www 用链接 kuroshio-shared 指过去；3.2.x 没有这个档，回 null 让各页用自己的一份
	 */
	var coreP = null;
	function core() {
		if (window.KuroshioUiCore) return Promise.resolve(window.KuroshioUiCore);
		if (coreP) return coreP;
		return (coreP = new Promise(function (res) {
			var s = document.createElement('script');
			s.src = '/kuroshio-shared/ui-core.js?v=__TW_ASSET_VER__';
			s.onload = function () { res(window.KuroshioUiCore || null); };
			s.onerror = function () { res(null); };
			document.head.appendChild(s);
		}));
	}
	/*
	 * 拷贝长文本（3.6.8，照 LuCI ui.js 的 copyText）：后台是 http，浏览器不给剪贴板权限，依序试
	 * Clipboard API（https 才有）→ execCommand → 跳出已经全选的文本框让人手动拷贝
	 */
	function tryCopy(text) {
		var legacy = function () {
			var t = document.createElement('textarea'), ok = false;
			t.value = text; t.setAttribute('readonly', ''); t.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0';
			document.body.appendChild(t); t.select();
			try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
			document.body.removeChild(t);
			return ok;
		};
		if (navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text).then(function () { return true; }, legacy);
		return Promise.resolve(legacy());
	}
	function copyText(text) {
		return tryCopy(text).then(function (ok) {
			if (ok) { U.toast('已拷贝（' + fmtNum(text.length) + ' 字）', 'ok'); return true; }
			U.dialog({ title: '手动拷贝', cancel: false, ok: '关闭', body: '<p>这个浏览器不让网页直接拷贝。文本已经全选，请按 Ctrl+C（手机长按「拷贝」）。</p><textarea readonly id="kr-copy-text" class="kr-mono" rows="12" aria-label="要拷贝的文本"></textarea>' });
			var t = U.$('kr-copy-text');
			t.value = text;
			setTimeout(function () { t.focus(); t.select(); }, 60);	/* 晚于 U.dialog 自己的 focus */
			return false;
		});
	}
	function download(text, name) {
		var a = document.createElement('a');
		a.href = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
		a.download = name;
		document.body.appendChild(a); a.click();
		setTimeout(function () { URL.revokeObjectURL(a.href); document.body.removeChild(a); }, 1000);
	}
	function every(fn, ms) { var p = U.poll(fn, ms); timers.push(p); return p; }
	function stopTimers() { timers.forEach(function (p) { p.stop(); }); timers = []; }

	function tabsHtml() {
		return '<nav class="kr-tabs" aria-label="智能 DNS 分页"><ul>' + TABS.map(function (t) {
			return '<li><a href="#' + t[0] + '"' + (t[0] == cur ? ' aria-current="page" class="active"' : '') + '>' + esc(t[1]) + '</a></li>';
		}).join('') + '</ul></nav>';
	}
	function headHtml() {
		var st = statusLine;
		var pro = isPro();
		var seg = '<div class="tw-seg kr-mode" role="group" aria-label="接口模式"><button type="button" data-kact="mode" data-arg="simple" aria-pressed="' + !pro + '">简易</button><button type="button" data-kact="mode" data-arg="pro" aria-pressed="' + pro + '">专业</button></div>';
		return U.pageHead({ crumbs: [{ label: '互联网', href: 'tw_internet.asp' }, { label: '智能 DNS' }], title: '智能 DNS', chip: st ? U.chip(st[1] == 'unknown' ? 'unknown' : st[1], st[0]) : '',
			sub: '中国内地 CDN 节点、每天挑最快且没有污染的上游、过滤广告与诈骗网站、加密 DNS。', actions: seg });
	}
	var statusLine = null;

	function render() {
		var p = PAGES[cur];
		stopTimers();
		FIELDS = {}; GRIDS = {}; pageHooks = {}; errors = {};
		var h = headHtml() + tabsHtml() + (noUci() && cur != 'status' && cur != 'log' && cur != 'dashboard' ? U.stateBox('unavailable', '智能 DNS 的设置档还没创建（第一次激活时会从默认值创建）：先在「基本设置」激活并应用，之后才能修改这页的高级设置。') : '') + '<div id="kr-body" class="kr-body">' + U.stateBox('loading') + '</div>' +
			'<div class="kr-savebar" id="kr-savebar" hidden><span id="kr-save-text"></span><span class="kr-savebar-btns">' + btn('放弃', 'revert', { small: false }) + ' ' +
			'<button type="button" class="tw-btn tw-btn-primary" id="kr-save-btn" data-kact="save">保存并应用</button></span></div>' + footerHtml();
		U.mount(h);
		if (!p) {
			var t = TABS.filter(function (x) { return x[0] == cur; })[0];
			loadScript(t[2]).then(function () { if (PAGES[cur]) render(); else U.set('kr-body', U.stateBox('error', '这个分页还没有内容')); },
				function (e) { U.set('kr-body', U.stateBox('error', e.message)); });
			return;
		}
		/* needCore：先等 ui-core.js（智能 DNS附的共用文本，例如 DNS 运营商的说明）；读不到照样画，各页自己退回简短的文本 */
		var need = Promise.all([p.needDefaults ? loadDefaults() : null, p.needCore ? core() : null]);
		need.then(function () {
			pageHooks = p.hooks || {};
			try {
				var out = p.render();
				if (typeof out == 'string') U.set('kr-body', out);
				if (p.after) p.after();
			} catch (e) {
				U.set('kr-body', U.stateBox('error', '页面发生错误：' + e.message));
				if (window.console) console.error(e);
			}
			refresh();
			loadAbout();
		});
	}
	function go() {
		var id = (location.hash || '').replace(/^#/, '');
		if (!TABS.some(function (t) { return t[0] == id; })) id = 'status';
		cur = id;
		render();
		/* 目前的分页卷进可见范围（只左右卷，不动整页） */
		var a = document.querySelector('.kr-tabs a.active'), nav = document.querySelector('.kr-tabs');
		if (a && nav) nav.scrollLeft = Math.max(0, a.offsetLeft - (nav.clientWidth - a.offsetWidth) / 2);
	}

	/* ---------- 页脚：版本、授权、原代码 ---------- */
	var about = null;
	function footerHtml() {
		return '<footer class="kr-footer" id="kr-footer"><span id="kr-about-line">智能 DNS 内核 读取中…</span>' +
			'<details class="kr-about"><summary>关于</summary><div id="kr-about-body"></div></details></footer>';
	}
	function loadAbout() {
		var p = about ? Promise.resolve(about) : api('about').then(function (a) { about = (a && a.ok !== false && a.version) ? a : { _none: true }; return about; });
		p.then(function (a) {
			var line = U.$('kr-about-line'), body = U.$('kr-about-body');
			if (!line) return;
			var src = /^https?:\/\//.test(a.source || '') ? a.source : 'https://github.com/candy999/kuroshio-dns';
			var lic = /^https?:\/\//.test(a.licenseUrl || '') ? a.licenseUrl : 'https://www.gnu.org/licenses/gpl-3.0.html';
			line.innerHTML = '智能 DNS 内核 ' + esc(a._none ? '未回应' : 'v' + a.version) + ' · <a href="' + esc(lic) + '" target="_blank" rel="noopener noreferrer">' + esc(a.license || 'GPL-3.0-or-later') + '</a> · <a href="' + esc(src) + '" target="_blank" rel="noopener noreferrer">原代码</a>';
			var FEAT = { doh: 'DoH', doh3: 'DoH3', dot: 'DoT', doq: 'DoQ', cdn: 'CDN 中国内地节点', community: '好友社群', filter: '过滤', acme: '自动凭据' };
			var qr = '';
			if (typeof a.qrSource == 'string' && a.qrSource.indexOf('svg') > 0) {
				try { qr = '<img class="kr-qr" alt="原代码网址 QR 码" width="140" height="140" src="data:image/svg+xml;base64,' + btoa(a.qrSource) + '">'; } catch (e) { qr = ''; }
			}
			body.innerHTML = '<div class="kr-about-grid"><div>' + kv([
				['内核', esc((a.name || '智能 DNS') + ' ' + (a._none ? '未回应' : 'v' + a.version))],
				['编程语言 / 平台', esc([a.language, a.target].filter(Boolean).join(' · '))],
				a.features ? ['编入的功能', esc([].concat(a.features).map(function (f) { return FEAT[f] || f; }).join(' · '))] : null,
				['后台接口', 'padavan-tw（移植自 luci-app-kuroshio，跟到 3.6.11）'],
				['授权', '<a href="' + esc(lic) + '" target="_blank" rel="noopener noreferrer">' + esc(a.license || 'GPL-3.0-or-later') + '</a>'],
				['原代码', '<a href="' + esc(src) + '" target="_blank" rel="noopener noreferrer">' + esc(src) + '</a>']
			]) + '<p class="tw-small tw-muted">智能 DNS 是开放原代码软件，采用 GPL-3.0-or-later 授权：可以自由使用、修改与分享；如果把修改过的版本散布给别人，必须用同样的授权一并提供原代码。</p></div>' + qr + '</div>';
		});
	}

	/* ---------- 启动 ---------- */
	function start(o) {
		nv.orig = o.nv || {};
		uci.load(o.uci || '');
		var F = window.KURO_FILES || {}, fm = {};
		if (F.rules !== undefined) fm['custom-rules.txt'] = F.rules;
		Object.keys(F.bench || {}).forEach(function (k) { fm['benchmark/' + k] = F.bench[k]; });
		fileLoad(fm);
		try { var t = sessionStorage.getItem('kuro-tab'); if (t && !location.hash) location.replace('#' + t); sessionStorage.removeItem('kuro-tab'); } catch (e) {}
		var root = U.$('tw-page');
		root.addEventListener('change', onInput);
		root.addEventListener('input', function (ev) {
			var fn = ev.target.getAttribute && ev.target.getAttribute('data-kfile');
			if (fn) { fileSet(fn, ev.target.value); return; }
			if (ev.target.tagName == 'TEXTAREA' || ev.target.type == 'text') onInput(ev);
		});
		root.addEventListener('click', onClick);
		window.addEventListener('hashchange', go);
		window.addEventListener('beforeunload', function (e) { if (changes()) { e.preventDefault(); e.returnValue = ''; } });
		/* 标题旁的状态 */
		api('status').then(function (s) {
			if (!s || s.ok === false) statusLine = ['读不到状态', 'unknown'];
			else if (!s.enabled) statusLine = ['已禁用', 'off'];
			else if (!s.running) statusLine = ['没有运行', 'bad'];
			else if (s.use == 'fallback') statusLine = ['暂时改用运营商 DNS', 'warn'];
			else statusLine = ['运作中', 'ok'];
			var h = document.querySelector('.tw-head h1');
			if (h) h.innerHTML = '智能 DNS ' + U.chip(statusLine[1], statusLine[0]);
		});
		go();
	}

	return {
		api: api, view: view, action: action, done: done, updateLists: updateLists, loadDefaults: loadDefaults, def: def,
		uci: uci, nvGet: nvGet, nvSet: nvSet, isPro: isPro, field: field, fields: fields, grid: grid, redrawGrid: redrawGrid,
		refresh: refresh, value: value, valueOfKey: valueOfKey, write: write, range: range, CHECK: CHECK, isIp4: isIp4, isIp6: isIp6, checkCidr: checkCidr,
		card: card, badge: badge, table: table, kv: kv, tiles: tiles, pre: pre, note: note, btn: btn, fmtNum: fmtNum, pct: pct, time: time, bytes: bytes, core: core, fileArea: fileArea, fileReload: fileReload, fileGet: fileGet,
		ACT: ACT, copyText: copyText, tryCopy: tryCopy, download: download,
		page: page, every: every, start: start, render: render, current: function () { return cur; }, changes: changes, FIELDS: function () { return FIELDS; }
	};
})();

/* =====================================================================
 * 状态（移植自 LuCI status.js）
 * ===================================================================== */
var KR_MORE = false, KR_MORE_CH = false, KR_MORE_POP = false, KR_MORE_HEALTH = false, FINDS_TEXT = '';	/* 状态页「更多细节」的开合（每次刷新会重画） */
(function (K) {
	var U = TW, esc = U.esc;
	/*
	 * 智能 DNS 3.5.0 起的共用显示函数（ui-core.js：发现、数据新鲜度、线路、CDN 验证节流与数据、上游的地区与 SERVFAIL、评测范围、对照组），
	 * 跟 LuCI 的 status.js 用同一份。ui-core.js 还没加载、或固件附的是旧版（没有这个函数）时回 null，那一块就不显示
	 */
	function C(fn) { var c = window.KuroshioUiCore; return c && typeof c[fn] === 'function' ? c : null; }
	function s(x) { return esc(x == null ? '' : String(x)); }
	/* 时间长度（小时，可以是小数）→ 10 分钟 / 24 小时 / 1.5 小时（「最久未存」的上限：内存或磁盘上是 10 分钟，3.5.0） */
	function fmtHours(h) {
		if (h == null) return '-';
		var sec = Math.round(h * 3600);
		if (sec < 3600) return Math.max(1, Math.round(sec / 60)) + ' 分钟';
		var x = sec / 3600;
		return (x % 1 === 0 ? String(x) : x.toFixed(1)) + ' 小时';
	}
	K.ACT.copyFinds = function () { return K.copyText(FINDS_TEXT); };
	/* 每日评测的对照组与评测范围（3.5.0）：读 /api/benchmark，只在评测时间变了才重读（状态每 10 秒更新，评测一天一次） */
	var bench = { at: null, ctl: null, scope: null };
	function benchLine(api) {
		var at = api && api.autoUpstreams ? api.autoUpstreams.generatedAt || '' : '';
		if (bench.at === at || !C('controlSummary')) return Promise.resolve();
		/* K.view 回的是拆好的 result（读不到是 null） */
		return K.view('/api/benchmark').then(function (r) {
			var c = window.KuroshioUiCore;
			bench = { at: at, ctl: r ? c.controlSummary(r.protected) : null, scope: r && C('benchScope') ? c.benchScope(r) : null };
		}, function () { bench.at = at; });
	}
	var JOBS = { 'dns-benchmark': 'DNS 评测', 'cdn-ranges': 'CDN IP 范围', 'cdn-scan': 'CDN 网段分类', 'cdn-pool': '中国内地节点池', 'tw-ip': '中国大陆 IP 清单' };
	var MODE = { jffs2: 'Flash（Kuroshio 分割区）', rwfs: 'Flash（RWFS）', ram: '内存（每天备份到 /etc/storage）' };
	function mb(kb) { return kb != null ? K.fmtNum(Math.round(kb / 1024)) : '-'; }
	function age(s) { if (s == null) return '-'; if (s <= 0) return '全部已存'; if (s < 3600) return Math.max(1, Math.round(s / 60)) + ' 分钟'; return (s / 3600).toFixed(1) + ' 小时'; }
	function uptime(s) { if (s == null) return '-'; var d = Math.floor(s / 86400), h = Math.floor(s % 86400 / 3600), m = Math.floor(s % 3600 / 60); return (d ? d + ' 天 ' : '') + h + ' 小时 ' + m + ' 分'; }
	function memSizes(z) {
		if (!z) return '';
		var out = [];
		if (z.cacheEntries != null) out.push('缓存 ' + K.fmtNum(z.cacheEntries) + ' / ' + K.fmtNum(z.cacheMax) + ' 笔');
		if (z.cdnInRam != null) out.push('CDN ' + K.fmtNum(z.cdnInRam) + ' 笔' + (z.cdnOnDiskOnly ? '（另 ' + K.fmtNum(z.cdnOnDiskOnly) + ' 笔在 Flash）' : ''));
		if (z.filterListRules != null) out.push('清单 ' + K.fmtNum(z.filterListRules) + ' 条');
		if (z.otherBytes) out.push('其他 ' + K.bytes(z.otherBytes));	/* 3.4.1 */
		return out.join(' · ');
	}

	function body(st, api) {
		var h = '';
		/* 结论 */
		var c;
		if (!st || st.ok === false) c = { state: 'unknown', title: '读不到智能 DNS 的状态', sub: esc((st && st.error) || '') };
		else if (!st.enabled) c = { state: 'off', title: '智能 DNS 已禁用，使用运营商的 DNS', sub: '到「基本设置」打开。' };
		else if (!st.running) c = { state: 'bad', title: '智能 DNS 没有运行', sub: '局域网暂时使用运营商的 DNS，原因请看「日志」。' };
		else if (st.use == 'fallback') c = { state: 'warn', title: '智能 DNS 没有回应，暂时改用运营商的 DNS', sub: '这段期间没有过滤与 CDN 加速；恢复回答后会自动切回。' };
		else if (api && api.reload && api.reload.usingPrevious) c = { state: 'warn', title: '新设置无法应用，智能 DNS 继续用原本的设置', sub: esc(api.reload.error || '') + '（改好设置再存一次就会换上）' };
		else c = { state: (api && api.warnings && api.warnings.length) ? 'warn' : 'ok', title: (api && api.warnings && api.warnings.length) ? '智能 DNS 运作中，但有需要注意的事' : '智能 DNS 运作中',
			sub: '局域网的 DNS 查找由智能 DNS 回答' + (api && api.stats ? '，这一轮已运行 ' + uptime(api.stats.uptimeSec) : '') + '。' };
		h += U.conclusion(c);
		/* 3.3.2：清单下载失败、访问控制数据读不到、时间没对时、重新加载失败等都在 warnings */
		if (api && api.warnings && api.warnings.length) h += K.note('<b>需要注意：</b><br>' + api.warnings.map(esc).join('<br>'), 'warn');
		if (st && st.area_note) h += K.note('<b>学习数据区：</b>' + esc(st.area_note) + (/RWFS/.test(st.area_note) ? ' <a href="Advanced_kuroshio.asp">到旧版页面处理</a>' : ''), 'warn');
		/* 版面：原本的「服务」卡片只有三行，收成结论下面的一行小字 */
		if (st && st.ok !== false) h += '<p class="tw-small tw-muted kr-svc">' + esc(st.version || '-') + ' · 作为 dnsmasq 的上游（DHCP 与局域网主机名称照常由 dnsmasq 处理） · 学习数据存在' + esc(MODE[st.mode] || st.mode || '-') + '</p>';
		if (!api) return h + (st && st.running ? U.stateBox('error', '读不到智能 DNS 的管理 API') : '');

		var d = (api.stats && api.stats.today) || {}, q = d.query || 0, cdn = (api.cdn && api.cdn.stats) || {}, ra = 0, rn = 0;
		Object.keys(d.route || {}).forEach(function (k) { ra += d.route[k].acc || 0; rn += d.route[k].n || 0; });
		h += K.card('今天', K.tiles([
			['查找', K.fmtNum(q), '缓存命中 ' + K.pct(d.hit || 0, q)],
			['拦截', K.fmtNum(d.blocked), '广告 ' + K.fmtNum(d.blockedAds) + ' · 遥测 ' + K.fmtNum(d.blockedTelemetry) + ' · 恶意 ' + K.fmtNum(d.blockedMalware)],
			['拉回中国内地', K.fmtNum(ra), 'CDN 连接的 ' + K.pct(ra, rn)],
			['CDN 置换', K.fmtNum(cdn.rewrites), 'ECS ' + K.fmtNum(cdn.ecsRewrites) + ' · 跨 CDN ' + K.fmtNum(cdn.crossRewrites)],
			['缓存笔数', K.fmtNum(api.cacheEntries), 'CDN 域名库 ' + K.fmtNum(api.cdn && api.cdn.domains)],
			['过滤规则', K.fmtNum(api.filter && (api.filter.lists + api.filter.custom)), '自定义 ' + K.fmtNum(api.filter && api.filter.custom) +
				(api.filter && api.filter.update && api.filter.update.state === 'running' ? ' · 清单更新中…' : '')],
			/* 级联中：3.4.2 chainBypass（上游智能 DNS挡掉、这台自己解析）、3.4.3 chainRetry（上游解析不到、这台自己再问一次） */
			api.chain && api.chain.state === 'chained' ? ['级联时自己解析', K.fmtNum((d.chainBypass || 0) + (d.chainRetry || 0)), '上游挡掉的 ' + K.fmtNum(d.chainBypass || 0) + ' · 上游解析不到的 ' + K.fmtNum(d.chainRetry || 0)] : null
		]));

		/* 发现与数据新鲜度（3.5.0 E1、E2，ui-core.js 的 findingsView、freshnessView）：旧版内核没有这两个字段时不显示；跟上面的「需要注意」（warnings）分开 */
		if (C('findingsView') && Array.isArray(api.findings)) {
			var finds = window.KuroshioUiCore.findingsView(api.findings);
			h += K.card('发现', finds.length ? finds.map(function (f) {
				return '<p class="kr-find"' + (f.dim ? ' style="opacity:.55"' : '') + '>' + K.badge(f.sev === 'warn' ? '注意' : '信息', f.sev === 'warn' ? 'warn' : 'off') + ' ' + s(f.text) +
					' <span class="tw-small tw-muted">' + s(f.meta) + '</span></p>';
			}).join('') + '<div class="tw-actions" style="margin-top:8px">' + K.btn('拷贝发现（给 AI）', 'copyFinds') + '</div>' : '<p class="tw-muted">目前没有观察到特别的现象</p>', { id: 'kuroshio-findings' });
			FINDS_TEXT = ['智能 DNS 状态的「发现」（版本 ' + (api.version || '-') + '，' + K.time(Date.now(), 'sec') + '）'].concat(finds.map(function (f) {
				return '- ' + (f.sev === 'warn' ? '[注意] ' : '') + f.text + '（' + f.meta + '）';
			})).join('\n');
		}
		if (C('freshnessView') && Array.isArray(api.freshness)) {
			var fresh = window.KuroshioUiCore.freshnessView(api.freshness);
			if (fresh.length) h += K.card('数据新鲜度', K.table(['项目', '上次成功', '状态', '下次'], fresh.map(function (r) {
				return [s(r.label + (r.note ? '（' + r.note + '）' : '')), s(r.last), K.badge(r.state, r.kind), s(r.next)];
			})), { id: 'kuroshio-freshness' });
		}

		var sys = api.system || {}, per = sys.persist || {}, lat = d.latency || {}, ls = api.listeners || {}, mem = sys.memory || {};
		var ms = function (x) { return x && x.p50 != null ? x.p50 + ' / ' + (x.p95 != null ? x.p95 : '>1000') + ' ms' : '-'; };
		var protos = ['doh', 'doh3', 'dot', 'doq'].filter(function (k) { return ls[k]; }).map(function (k) { return { doh: 'DoH', doh3: 'DoH3', dot: 'DoT', doq: 'DoQ' }[k] + ':' + ls[k]; });
		var sp = per.space || {};
		/* 版面：砖块只放一眼要看的数字，说明缩短；其他细节收进「更多细节」（刷新时记住开合） */
		var memState = mem.enabled ? (mem.stateLabel || mem.state || '') + (mem.pressure && mem.pressure !== 'normal' ? '（当下' + ({ low: '偏低', critical: '严重不足' }[mem.pressure] || mem.pressure) + '）' : '') : '';
		h += K.card('性能', K.tiles([
			['系统可用内存', mem.availKB != null ? mb(mem.availKB) + ' MB' : (sys.memAvailableMB != null ? sys.memAvailableMB + ' MB' : '-'), memState],
			/* system.rssKB 读不到时退回 memory.rssKB（3.5.0 F6） */
			['智能 DNS 内存', (sys.rssKB || mem.rssKB) ? ((sys.rssKB || mem.rssKB) / 1024).toFixed(1) + ' MB' : '-', mem.jobs && mem.jobs.running ? '运行中：' + (JOBS[mem.jobs.running] || mem.jobs.running) : ''],
			['缓存命中率', d.hitRate != null ? d.hitRate + '%' : '-', '预取 ' + K.fmtNum(d.prefetch)],
			['回应时间 p50 / p95', ms(lat.hit), '问上游 ' + ms(lat.miss)],
			/* 3.6.7：写出中（persist.busy）显示「写入中…」 */
			['Flash 写入（今天）', per.busy ? '写入中…' : per.bytesToday != null ? (per.bytesToday / 1024).toFixed(0) + ' KB' : '-', per.estimatedDailyBytes != null ? '预估每天 ' + (per.estimatedDailyBytes / 1024).toFixed(0) + ' KB' : ''],
			sp.reserveBytes != null ? ['保存空间可用', sp.freeBytes != null ? K.fmtNum(Math.round(sp.freeBytes / 1024)) + ' KB' : '-', sp.keepingOptional === false ? '空间吃紧：只留内核数据' : '保留 ' + K.fmtNum(Math.round(sp.reserveBytes / 1024)) + ' KB'] : null
		]) + '<details class="kr-more"' + (KR_MORE ? ' open' : '') + ' ontoggle="KR_MORE=this.open"><summary>更多细节</summary>' + K.kv([
			['硬件', esc((sys.memTotalMB ? sys.memTotalMB + ' MB · ' : '') + (sys.cores || '?') + ' 核 · ' + (sys.arch || ''))],
			['系统内存', esc('保留 ' + mb(mem.reserveKB) + ' MB（' + (mem.reserveAuto ? '自动' : '设置') + '）' + (mem.headroomKB != null ? ' · 保留以上 ' + mb(mem.headroomKB) + ' MB' : '') +
				(mem.growth === false ? ' · 不再长大' : '') + (mem.psi ? ' · PSI ' + mem.psi.someAvg10 + '%' : '') +
				(mem.holdUntil && mem.holdUntil > Date.now() ? ' · 已先让出内存（到 ' + K.time(mem.holdUntil, 'time') + ' 前不长大）' : ''))],
			['智能 DNS 内存的组成', esc(memSizes(mem.sizes) || '-') + (mem.jobs && mem.jobs.running && mem.jobs.rawBytes ? esc(' · 背景工作原始答案约 ' + (mem.jobs.rawBytes / 1048576).toFixed(1) + ' MB' + (mem.jobs.openConnections ? '、' + K.fmtNum(mem.jobs.openConnections) + ' 条连接' : '')) : '')],
			['缓存', esc('预取 ' + K.fmtNum(d.prefetch) + ' · 断线回旧数据 ' + K.fmtNum(d.stale))],
			['保存学习数据', esc((per.storage || '') + ' · 间隔 ' + (per.effectiveIntervalMin != null ? per.effectiveIntervalMin : (per.intervalMin || '-')) + ' 分 · 最久未存 ' + age(per.oldestUnsavedSec) +
				(per.maxAgeHours != null ? '（上限 ' + fmtHours(per.maxAgeHours) + '）' : '') + (per.forcedByAge ? ' · 到期强制写入 ' + K.fmtNum(per.forcedByAge) + ' 次' : '') + (per.lowSpace ? ' · 保存空间不足（只写内核数据）' : ''))],
			sp.reserveBytes != null ? ['保存空间', esc('保留 ' + K.fmtNum(Math.round(sp.reserveBytes / 1024)) + ' KB（' + (sp.reserveAuto ? '自动' : '设置') + '）' + (sp.optionalBytes ? ' · 可重建的数据 ' + K.fmtNum(Math.round(sp.optionalBytes / 1024)) + ' KB' : ''))] : null,
			/* 3.6.7：工作线程晚 1 秒以上回应的次数与最长（system.workerLag；lastAt 是 Unix 秒）；旧版内核没有时不显示 */
			sys.workerLag ? ['工作线程延迟', esc(sys.workerLag.stalls ? K.fmtNum(sys.workerLag.stalls) + ' 次 · 最长 ' + (sys.workerLag.maxMs / 1000).toFixed(1) + ' 秒' +
				(sys.workerLag.lastMs != null ? ' · 最近一次 ' + (sys.workerLag.lastMs / 1000).toFixed(1) + ' 秒' + (sys.workerLag.lastAt ? '（' + K.time(sys.workerLag.lastAt * 1000) + '）' : '') : '') : '没有发生过（晚 1 秒以上才算）')] : null,
			['加密协定', esc(protos.length ? protos.join(' · ') + (ls.ddr ? ' · DDR' : '') : '未打开')],
			['过滤', esc(api.filter && api.filter.memoryBytes != null ? '内存 ' + (api.filter.memoryBytes / 1048576).toFixed(1) + ' MB' + (api.filter.domains != null ? ' · ' + K.fmtNum(api.filter.domains) + ' 个域名' : '') : '-')]
		]) + '</details>');

		var shed = mem.shed || [], fl = api.filter || {}, sim = mem.simulated;
		if (shed.length || fl.notice || mem.floor || sim || mem.futile) h += K.card('内存控制',
			/* 测试开关（3.5.0，system.testHooks）：仿真内存不足中 */
			(sim ? K.note('测试模式：仿真系统可用内存只剩 ' + s(sim.availMB) + ' MB（还有 ' + Math.ceil((sim.remainingSec || 0) / 60) + ' 分钟，到期自动恢复）。不是测试的话请把设置的 system.testHooks 关掉。', 'warn') : '') +
			/* 退让于事无补（3.5.0）：缺口是其他进程造成，智能 DNS全部让出也补不了 */
			(mem.futile ? K.note('系统可用内存不足是其他进程造成，智能 DNS让出也补不了：只停止长大、照样写出快照，不缩缓存、不禁用过滤清单。', 'warn') : '') +
			(mem.protectedSuspended ? K.note('内存严重不足：连保护清单（恶意 / 反诈骗）都暂停了，只剩自定义规则；DNS 照常转送。内存回来后自动恢复。', 'bad')
				: (mem.floor ? K.note('内存不足：只转送 DNS（暂停 CDN 调整、缓存最小）。内存回来后自动恢复。', 'bad') : '')) +
			(fl.notice ? K.note(esc(fl.notice), 'warn') : '') +
			'<p>目前：' + esc(mem.stateLabel || mem.state || '-') + '（系统可用 ' + mb(mem.availKB) + ' MB / 保留 ' + mb(mem.reserveKB) + ' MB）' + (mem.waiting ? ' · ' + esc(mem.waiting) : '') + '</p>' +
			K.table(['已发布', '内容', '约', '时间'], shed.map(function (x) { return [esc(x.label), esc(x.detail || ''), (x.freedBytes / 1024).toFixed(0) + ' KB', K.time(x.at)]; }), '', [2]), { id: 'kuroshio-memory' });

		var ac = api.access;
		if (ac) h += K.card('连接来源',
			(ac.failOpen ? K.note('中国大陆 IP 数据读不到，现在不挡任何来源（封锁名单照样有效）' + (ac.warning ? '：' + esc(ac.warning) : ''), 'bad') : (ac.warning ? K.note(esc(ac.warning), 'warn') : '')) +
			'<p><b>' + esc({ taiwan: '只开放中国内地', custom: '自定义 ISP', open: '全开放' }[ac.mode] || ac.mode || '-') + '</b> · 已拒绝 ' + K.fmtNum(ac.denied && ac.denied.total) + ' 次（启动后）' +
			(ac.generatedAt ? ' · 中国大陆 IP 数据 ' + esc(ac.generatedAt) : '') + ' · <a href="#access">设置</a></p>', { id: 'kuroshio-access' });

		var detail = [].concat(api.listenersDetail || []);
		if (detail.length) h += K.card('加密监听', listenerTable(detail), { id: 'kuroshio-listeners' });

		/* 这条线到得了哪些中国内地机房（3.5.0 E3～E7，ui-core.js 的 reachView）：一句话＋折叠的机房表；CDN 关、旧版内核时不显示 */
		var rv = C('reachView') && api.cdn ? window.KuroshioUiCore.reachView(api.cdn) : null;
		if (rv) {
			var hl = rv.health || { rows: [] };
			h += K.card('线路', rv.lines.map(function (l) { return '<p>' + s(l) + '</p>'; }).join('') +
				[rv.note, rv.unconfirmed, rv.audit].filter(function (x) { return !!x; }).map(function (l) { return '<p class="tw-small tw-muted">' + s(l) + '</p>'; }).join('') +
				(rv.fuse ? K.note(s(rv.fuse), 'warn') : '') +
				(rv.pops.length ? '<details class="kr-more"' + (KR_MORE_POP ? ' open' : '') + ' ontoggle="KR_MORE_POP=this.open"><summary>机房明细</summary>' +
					K.table(['家族', '机房', '节点', '网段', 'CDN', '延迟'], rv.pops.map(function (p) {
						return [s(p.family), s(p.pop + (p.city ? ' ' + p.city : '')), s(p.nodes), s(p.prefixes), s(p.providers), s(p.ms)];
					}), '', [2, 3, 5]) + '</details>' : '') +
				(hl.text || (hl.rows || []).length ? '<details class="kr-more"' + (KR_MORE_HEALTH ? ' open' : '') + ' ontoggle="KR_MORE_HEALTH=this.open"><summary>机房健康</summary>' +
					(hl.text ? '<p class="tw-small tw-muted">' + s(hl.text) + '</p>' : '') +
					((hl.rows || []).length ? K.table(['CDN', '家族', '机房', '节点', '坏的', '失败率', '延迟', ''], hl.rows.map(function (x) {
						return [s(x.provider), s(x.family), s(x.pop), s(x.nodes), s(x.bad), s(x.failRate), s(x.ms), s(x.held)];
					}), '', [3, 4, 5, 6]) : '') + '</details>' : ''), { id: 'kuroshio-reach' });
		}
		/* CDN 验证节流与域名数据的磁盘用量（3.5.0 F12、F8，ui-core.js 的 paceView、cdnStoreText）：旧版内核没有这些字段时不显示 */
		var pv = C('paceView') && api.cdn ? window.KuroshioUiCore.paceView(api.cdn.pace) : null;
		var store = C('cdnStoreText') && api.cdn ? window.KuroshioUiCore.cdnStoreText(api.cdn) : null;
		/* 积极中国内地节点（3.5.2）：开着时一句话＋各家 IPv4 中国内地节点塞不塞；旧版内核没有 cdn.twFirst 时不显示 */
		var tw1 = api.cdn && api.cdn.twFirst, tw1h = '';
		if (tw1) {
			var cs = api.cdn.stats || {}, busy = (tw1.providers || []).filter(function (x) { return x.busy; });
			tw1h = tw1.enabled === false ? '<p class="tw-small tw-muted">积极中国内地节点：关闭（IPv6 照上游回答，跟 3.5.1 一样）</p>' :
				'<p>积极中国内地节点：IPv6 换不到中国内地时先不回、让设备走 IPv4 的中国内地节点，启动后 ' + K.fmtNum(cs.aaaaSuppressed || 0) + ' 次' +
				(cs.aaaaKeptBusy ? '；IPv4 很塞或还没量过、照常回 IPv6 ' + K.fmtNum(cs.aaaaKeptBusy) + ' 次' : '') + '</p>' +
				(tw1.slowerFuse ? K.note('「比原本慢」的保险丝跳了：所有 CDN 都照常回 IPv6，直到恢复。', 'warn') : '') +
				(busy.length ? '<p class="tw-small tw-muted">IPv4 中国内地节点很塞、照常回 IPv6：' + busy.map(function (x) {
					return esc(x.provider) + (x.text ? '（' + esc(x.text) + '）' : '');
				}).join('、') + '</p>' : '');
		}
		if (pv || store || tw1h) h += K.card('CDN 验证与数据', (pv ? (pv.warn ? K.note(s(pv.text), 'warn') : '<p>' + s(pv.text) + '</p>') : '') +
			tw1h + (store ? '<p class="tw-small tw-muted">' + s(store) + '</p>' : ''), { id: 'kuroshio-cdn-info' });

		/* 3.4.0 级联：前面有另一台智能 DNS（例如主路由器）时自动级联，共用它的评测结果与 CDN 节点 */
		var ch = api.chain;
		if (ch && (ch.state !== 'none' || (ch.serving && (ch.serving.downstreams || []).length))) h += chainCard(ch);
		else chainPending = null;
		/* 3.5.3：公开页的详细页（照 LuCI status.js 放在级联后面、上游前面） */
		if (api.site && api.site.detailPath) h += siteCard(api.site);
		/* 上游（照 LuCI status.js）：角色后面括号放选上的原因与地区（3.5.0：国别是 IP 的注册地，「邻近（注册地 GB）」）；
		 * 最后一栏：从未成功先不用、暂停中、路径不通、经由拦截者，以及 SERVFAIL 与来不及回答（3.5.0 F4，成功率照旧用成功 ÷（成功＋失败）） */
		var au = api.autoUpstreams, region = C('regionLabel'), extra = C('upstreamExtra');
		h += K.card('上游', '<p class="tw-small tw-muted">' + (au && au.source === 'default-list' ? '自动上游来自缺省名单（还没评测，' + K.fmtNum(au.count || 0) + ' 台）：第一次评测完成后换成评测结果'
				: au ? (au.source === 'chain' ? '自动上游来自上游智能 DNS ' + esc(K.time(au.generatedAt)) + ' 的评测（级联的共用结果）' : '自动上游来自 ' + esc(K.time(au.generatedAt)) + ' 的评测') + '（最快 = 速度最好；覆盖 = 补足 CDN 节点涵盖）'
				: '还没有每日评测结果，暂时使用固定上游与备用。') + '</p>' +
			K.table(['上游', '角色', '成功', '失败', '平均延迟', ''], (api.upstreams || []).map(function (u) {
				var role = { pinned: '固定', auto: '自动', fallback: '备用', chain: '级联（上游智能 DNS）' }[u.role] || u.role;
				var why = [u.reason, region ? region.regionLabel(u) : u.region].filter(function (x) { return !!x; }).join(' · ');
				var note = [];
				if (u.benched) note.push(K.badge('从未成功，先不用', 'warn'));
				else if (u.paused) note.push(K.badge('暂停中', 'warn'));
				if (u.pathBlocked) note.push(K.badge('路径不通，先不用', 'warn'));
				if (u.via === 'interceptor') note.push(s('经由拦截者'));
				var more = extra ? extra.upstreamExtra(u) : '';
				if (more) note.push('<span class="tw-small tw-muted">' + s(more) + '</span>');
				return ['<span class="kr-break">' + esc(u.id) + '</span>', s(role) + (why ? '<div class="tw-small tw-muted">' + s(why) + '</div>' : ''),
					K.fmtNum(u.ok), K.fmtNum(u.fail), u.avgMs != null ? esc(u.avgMs + ' ms') : '-', note.join(' ')];	/* 3.5.3：延迟也跳脱 */
			}), '没有上游', [2, 3, 4]) +
			(bench.scope ? '<p class="tw-small tw-muted" id="kuroshio-bench-scope">' + s(bench.scope) + '</p>' : '') +
			(bench.ctl ? '<p class="tw-small tw-muted" id="kuroshio-control">' + s(bench.ctl) + '（有过滤的大型 DNS，用来确认评测判得出过滤；永远不选）</p>' : ''), { id: 'kuroshio-upstreams' });

		var jobs = api.jobs || {};
		h += K.card('调度工作', K.table(['工作', '调度', '上次结束', '结果', ''], Object.keys(jobs.config || {}).map(function (n) {
			var c = jobs.config[n], s = (jobs.state || {})[n] || {}, run = jobs.running && jobs.running.name === n;
			return [esc(JOBS[n] || n),
				esc((c.monthDays ? '每月 ' + [].concat(c.monthDays).join(',') + ' 日' + (c.jitterDays ? '起（每台错开）' : '') + ' ' : '') + [].concat(c.at || []).join(', ') + (c.weekdays ? '（' + [].concat(c.weekdays).map(function (w) { return '周' + ('日一二三四五六'.charAt(+w) || w); }).join('、') + '）' : '') + (c.enabled === false ? ' 已禁用' : '')),
				run ? K.badge('运行中…', 'info') : K.time(s.lastEnd),
				/* 3.4.0 catchUpWaiting、3.4.2 catchUpProvided（级联中由上游提供的工作不补跑） */
				esc((jobs.detail && jobs.detail[n] && jobs.detail[n].text) || ((jobs.catchUpProvided || []).indexOf(n) >= 0 ? '由上游智能 DNS提供，暂不补跑' :
					(jobs.catchUpWaiting || []).indexOf(n) >= 0 ? '等补跑时段（' + (jobs.catchUpWindow || '-') + '）' : '') || (s.lastCode === 0 ? '成功' : (s.lastCode == null ? '-' : '失败（' + s.lastCode + '）'))),
				K.btn('立即运行', 'job', { arg: n, disabled: run })];
		}), '没有调度工作') + ((jobs.queue || []).length ? '<p class="tw-small tw-muted">排队中：' + esc(jobs.queue.map(function (x) { return (JOBS[x.name] || x.name) + (x.reason ? '（' + x.reason + '）' : ''); }).join('、')) + '</p>' : ''));

		var extra = [];
		if (api.ownIp) extra.push(['域名目前指向', esc((api.ownIp.ips || []).join(', ') + (api.ownIp.changedAt ? '（' + K.time(api.ownIp.changedAt) + ' 变更）' : ''))]);
		if (api.tls && api.tls.info) { var ti = api.tls.info; extra.push(['凭据', esc((ti.san || ti.subject || '') + ' · 到期 ' + ti.validTo + '（剩 ' + ti.daysLeft + ' 天）')]); }
		if (extra.length) h += K.card('其他', K.kv(extra));

		var errs = (api.errors && api.errors.recent) || [];
		if (errs.length) h += K.card('最近的错误（共 ' + api.errors.count + ' 次）', K.pre(errs.slice(0, 10).map(function (e) { return K.time(e.at, 'sec') + '  ' + e.msg; }).join('\n')));
		return h;
	}
	/* 级联卡片（比照智能 DNS LuCI ui-core.js 的 chainView，3.4.4）：句子照 API 的 text 整句显示，
	 * 这里只把状态做成标签、把其他字段整理成「标签：值」。原因代码放在句子后面的括号，给回报问题时用 */
	var CHAIN_CALM = { 'not-allowed': 1, 'upstream-too-old': 1, 'unsupported': 1, 'gone': 1 };
	var CHAIN_KIND = { upstreams: '上游评测结果', 'cdn-pools': 'CDN 节点池', 'cdn-v6': 'CDN IPv6 节点', 'cdn-ranges': 'CDN 官方范围', 'filter-copy': '过滤清单副本' };
	var CHAIN_ERR = {
		'no-room': '这台留不下副本', 'not-subscribed': '这台没有订阅这份清单', 'newer-format': '格式比这台新', 'hash-mismatch': '内容跟清单对不上',
		'too-large': '太大', 'memory': '内存不够，这次没有同步', 'no-share': '上游还没有共用结果', 'no-response': '上游没有回应', 'no-tcp': '上游不能用 TCP 传',
		'key-changed': '上游换了节点密钥', 'import-failed': '导入失败', 'own-newer': '这台自己的比较新（不算失败）'
	};
	function chainCard(c) {
		var rows = [], more = [], u = c.upstream, sv = c.serving || {}, ds = sv.downstreams || [], sh = c.shared, au = c.audit;
		var row = function (l, v) { if (v !== null && v !== undefined && v !== '') rows.push([l, v]); };
		/* 版面：常看的留在外面，其余收进「更多细节」 */
		var row2 = function (l, v) { if (v !== null && v !== undefined && v !== '') more.push([l, v]); };
		var errText = function (e) { return esc(CHAIN_ERR[e] ? CHAIN_ERR[e] + '（' + e + '）' : e); };
		var keyChanged = !!(u && u.keyChangedAt && Date.now() - u.keyChangedAt < 86400000);
		var b;
		if (c.enabled === false) b = ['已关闭', 'off'];
		else if (c.state === 'chained') b = c.backupActive ? ['级联中（暂时用自己的上游）', 'warn'] : ['级联中', 'ok'];
		else if (c.state === 'detected' || c.state === 'verifying') b = ['验证中', 'warn'];
		/* 3.5.3：上游智能 DNS的密钥换了、没设 chain_pin：先暂停级联（用自己的加密上游），等用户确认 */
		else if (c.state === 'released' && c.reason === 'key-unconfirmed') b = ['密钥换了，等你确认', 'warn'];
		else if (c.state === 'released') b = ['没有级联', CHAIN_CALM[c.reason] ? 'off' : 'warn'];
		else b = ['没有检测到', 'off'];
		/* 3.5.3：等待确认的新密钥 { fingerprint, previousFingerprint, at }（没有是 null） */
		var pk = c.pendingKey && c.pendingKey.fingerprint ? c.pendingKey : null;
		var warn = b[1] === 'warn' || keyChanged || !!pk || /重复/.test(c.text || '');
		if (u) {
			row('上游', u.address ? esc(u.address) + (u.via === 'intercept' ? '（经拦截）' : '') + (u.proto ? ' · ' + esc(String(u.proto).toUpperCase()) : '') + (u.version ? ' · 智能 DNS ' + esc(u.version) : '') : null);
			row2('上游指纹', u.fingerprint ? '<code>' + esc(u.fingerprint) + '</code>' : null);
			if (keyChanged) row('换过的旧指纹', '<code>' + esc(u.previousFingerprint || '?') + '</code>（' + K.time(u.keyChangedAt) + ' 换过）');
			if (c.state === 'chained') {
				row2('级联层数', esc((u.depth || 2) + ' 层（上限 4 层）') + (u.viaNat ? ' · 经 NAT' : ''));	/* 3.5.3：数字也跳脱 */
				row2('级联开始', u.since ? K.time(u.since) : null);
				row('上游最后确认（心跳）', u.lastOkAt ? K.time(u.lastOkAt, 'sec') : null);
			}
			if (u.failures) row('连续失败', esc(u.failures + ' 次'));	/* 3.5.3 */
			/* 3.4.4：锁定的指纹（chain_pin）不符时不会向上游登记 */
			var r = u.registered;
			if (r) row('向上游登记', r.ok ? '已登记 ' + K.fmtNum(r.names || 0) + ' 个主机名称，到期 ' + K.time(r.expiresAt) : '登记失败' + (r.error ? '：' + esc(r.error) : ''));
			/* 3.5.3：经拦截绑定、没设 chain_pin 时的提醒（建议锁定指纹或改成直连），整句照 API 显示 */
			if (u.hint) row('提醒', esc(u.hint));
		}
		/* 3.5.3：等待确认的新指纹（同 ui-core.js chainView 的「等待确认的新指纹」） */
		if (pk) {
			chainPending = { fp: String(pk.fingerprint), prev: pk.previousFingerprint ? String(pk.previousFingerprint) : '?' };
			row('等待确认的新指纹', '<code>' + esc(chainPending.fp) + '</code>（' + K.time(pk.at) + ' 出现；之前的 <code>' + esc(chainPending.prev) + '</code>）');
		} else chainPending = null;
		if (c.backupActive) row('目前的上游', '暂时用自己的加密上游');
		if (c.retryAt) row('下次重试', K.time(c.retryAt, 'sec'));
		if (sh) {
			row2('共用结果上次同步', sh.lastSyncAt ? K.time(sh.lastSyncAt) + (sh.error ? ' · ' + errText(sh.error) : '') : (sh.error ? errText(sh.error) : '还没同步'));
			var objs = (sh.objects || []).map(function (o) {
				return esc(CHAIN_KIND[o.kind] || o.kind) + ' ' + (o.error ? K.badge('没有导入', 'warn') + ' ' + errText(o.error) : (o.fresh ? K.badge('新鲜', 'ok') : K.badge('过期（照调度自己做）', 'off')));
			});
			if (objs.length) row2('共用的内容', objs.join('<br>'));
			if ((sh.skippedJobs || []).length) row2('这台跳过的工作', esc(sh.skippedJobs.map(function (j) { return JOBS[j] || j; }).join('、')) + '（由上游提供）');
		}
		/* 3.4.2：抽查上游给的 CDN 节点 */
		if (au && au.sampled) row2('抽查上游的答案', '抽查 ' + K.fmtNum(au.sampled) + ' 笔：正确 ' + K.fmtNum(au.valid) + ' · 无法验证 ' + K.fmtNum(au.unverified) +
			(au.siteInvalid ? ' · 网站本身异常 ' + K.fmtNum(au.siteInvalid) : '') + ' · 可疑 ' + K.fmtNum(au.suspicious) + (au.releases ? ' · 因此解除级联 ' + K.fmtNum(au.releases) + ' 次' : ''));
		var text = esc(c.text || '没有级联的数据') + (c.reason ? ' <span class="tw-small tw-muted">（' + esc(c.reason) + '）</span>' : '');
		return K.card('级联', '<p>' + K.badge(b[0], b[1]) + '</p>' + (warn ? K.note(text, 'warn') : '<p>' + text + '</p>') + (rows.length ? K.kv(rows) : '') +
			(more.length ? '<details class="kr-more"' + (KR_MORE_CH ? ' open' : '') + ' ontoggle="KR_MORE_CH=this.open"><summary>更多细节</summary>' + K.kv(more) + '</details>' : '') +
			(sv.text ? '<p class="tw-small tw-muted">' + esc(sv.text) + (ds.length ? '：' + ds.map(function (d) { return esc(d.address || d.ip || d.nodeId || ''); }).join('、') : '') + '</p>' : '') +
			/* 3.5.0：立刻重新检测上游智能 DNS（跟路径检查后的重新检测一样），不改任何设置。
			 * 3.5.3：上游智能 DNS的密钥换了时多一个「接受新的密钥」（级联唯一要按的按钮；指纹放在 data-arg，送出时要跟等待确认的相同） */
			'<div class="tw-actions" style="margin-top:8px">' + (chainPending ? K.btn('接受新的密钥', 'chainAccept', { primary: true, id: 'kuroshio-chain-accept', arg: chainPending.fp }) : '') +
			K.btn('重新检查上游智能 DNS', 'chainRecheck', { id: 'kuroshio-chain-recheck' }) + '</div>', { id: 'kuroshio-chain' });
	}
	var chainPending = null;
	/* 公开页的详细页（3.5.3）：公开页对外开放（公开页、DoH 都开、有域名）时，缺省的 /detail 换成自动产生的随机路径，
	 * 这里显示完整网址，可以「重新产生网址」（旧的立刻失效）。公开页关着（site 是 null）、旧版内核没有 site 时不显示 */
	function siteCard(site) {
		var url = site.detailUrl || (site.detailPath + '/');
		var line = esc((site.public ? '对外开放，' : '只在局域网，') + '详细页（不出现在首页的链接，只靠网址保护，请勿转传）：') + '<code class="kr-break">' + esc(url) + '</code>' +
			esc(site.detailRandom ? '（自动产生的随机路径）' : site.detailGuessable ? '（路径很容易猜到，建议改成不好猜的路径，或改回 /detail 让智能 DNS自动换成随机路径）' : '');
		return K.card('公开页的详细页', (site.detailGuessable ? K.note(line, 'warn') : '<p id="kuroshio-site-detail">' + line + '</p>') +
			(site.detailRandom ? '<div class="tw-actions">' + K.btn('重新产生网址', 'siteRegen', { id: 'kuroshio-site-regen' }) + '</div>' : ''), { id: 'kuroshio-site' });
	}
	function listenerTable(detail) {
		var P = { doh: 'DoH（TCP）', doh3: 'DoH3（UDP）', dot: 'DoT（TCP）', doq: 'DoQ（UDP）' };
		return K.table(['协定', '地址', '端口号', '状态'], [].concat(detail || []).map(function (x) {
			return [esc(P[x.proto] || x.proto), esc(x.bind), esc(x.port), x.ok ? K.badge(x.proto == 'doh' ? (x.tls ? '运行中（TLS）' : '运行中（纯 HTTP）') : '运行中', 'ok')
				: K.badge('绑定失败', 'err') + '<div class="tw-small" style="color:var(--bad)">' + esc(x.error || '原因不明（请看日志）') + '</div>'];
		}), '没有打开任何加密协定（DoH / DoT / DoQ）', [2]);
	}
	K.listenerTable = listenerTable;

	function actions() {
		var ddnsOn = K.nvGet('kuroshio_ddns') == '1';
		return K.card('操作', '<div class="tw-actions">' + K.btn('清除缓存', 'flushCache') + K.btn('更新过滤清单', 'updateLists') + K.btn('立即更新 DDNS', 'ddns', { disabled: !ddnsOn }) +
			(ddnsOn ? '' : '<span class="tw-cost">DDNS 没有打开（在「基本设置」设置）</span>') + '</div>' +
			'<div class="tw-actions" style="margin-top:12px">' + K.btn('立即保存学习数据', 'persist', { primary: true, id: 'kuroshio-persist-flush' }) +
			'<span class="tw-cost">更新固件或要断电前先按一下，学到的数据会马上写进保存空间</span></div><div id="kr-persist-out" class="tw-small" role="status"></div>');
	}
	function draw() {
		/* 3.5.0 起的区块用 ui-core.js 画：先等它加载（只载一次）；对照组摘要另外读 /api/benchmark（评测时间变了才重读） */
		return Promise.all([K.api('status'), K.view('/api/status', { lite: 1 }), K.core()]).then(function (r) {
			return benchLine(r[1]).then(function () {
				var el = U.$('kr-status');
				if (el) el.innerHTML = body(r[0], r[1]);
			});
		});
	}
	K.page('status', {
		render: function () { return '<div id="kr-status">' + U.stateBox('loading') + '</div>' + actions(); },
		after: function () { K.every(draw, 10000); },
		hooks: { act: {
			job: function (n) { return K.action('/api/jobs/run', { name: n }).then(function (r) { if (K.done(r, '已排入背景运行')) draw(); }); },
			flushCache: function () { return K.action('/api/cache/flush').then(function (r) { K.done(r, '缓存已清除'); }); },
			updateLists: function () { return K.updateLists(); },
			ddns: function () { return K.action('/api/ddns/update').then(function (r) { K.done(r, 'DDNS 已更新'); }); },
			chainRecheck: function () { return K.action('/api/chain/recheck').then(function (r) { if (K.done(r, '已重新检查上游智能 DNS，几秒后就看得到结果')) setTimeout(draw, 3000); }); },
			/* 3.5.3：接受上游智能 DNS换过的密钥（POST /api/chain/accept-key?fp=…；指纹要跟等待确认的相同，不同时智能 DNS回 400） */
			chainAccept: function (fp) {
				var prev = chainPending && chainPending.fp === fp ? chainPending.prev : '?';
				return U.dialog({ title: '接受上游智能 DNS的新密钥？', ok: '接受新的密钥',
					body: '<p>确定上游智能 DNS的新密钥是你自己换的（重装、换机器）吗？</p><p>新指纹：<code class="kr-break">' + esc(fp) + '</code><br>之前的指纹：<code class="kr-break">' + esc(prev) + '</code></p>' +
						'<p class="tw-small tw-muted">不确定的话请先不要接受（这段时间用自己的加密上游，什幺都不会坏），或在「高端」填「只级联这个指纹的上游」（chain_pin）。</p>' }).then(function (y) {
					if (!y) return;
					return K.action('/api/chain/accept-key', { fp: fp }).then(function (r) { if (K.done(r, '已接受新的密钥，重新级联中；几秒后就看得到结果')) setTimeout(draw, 3000); });
				});
			},
			/* 3.5.3：重新产生详细页的随机路径（旧网址立刻失效，智能 DNS重新加载设置后生效） */
			siteRegen: function () {
				return U.dialog({ title: '重新产生详细页的网址？', ok: '重新产生', danger: true, body: '<p>重新产生后，旧的详细页网址立刻失效（智能 DNS 会重新加载设置，几秒）。</p>' }).then(function (y) {
					if (!y) return;
					return K.action('/api/site/regenerate-detail').then(function (r) { if (K.done(r, '已重新产生，几秒后就看得到新的网址')) setTimeout(draw, 4000); });
				});
			},
			/* 3.2.0：立即保存学习数据（POST /api/persist/flush），显示时间、写了几份、多大 */
			persist: function () {
				return K.action('/api/persist/flush').then(function (r) {
					var x = K.done(r);
					if (!x) return;
					var at = K.time(x.at, 'sec');
					var t = x.files ? '已保存学习数据（' + at + '）：写了 ' + x.files + ' 份快照，共 ' + K.bytes(x.bytes) : '已保存学习数据（' + at + '）：没有新的变动，不需要写入';
					U.toast(t, 'ok');
					U.set('kr-persist-out', esc(t) + (x.dir ? '<br>位置：<code>' + esc(x.dir) + '</code>' : ''));
				});
			}
		} }
	});

	/* =====================================================================
	 * 仪表板：跟 LuCI 共用智能 DNS 的 dashboard.js（固件的 /usr/share/kuroshio/dashboard，www 用链接指过去）
	 * ===================================================================== */
	var dashP = null;
	function loadDash() {
		if (window.KuroshioDashboard) return Promise.resolve(true);
		if (dashP) return dashP;
		var css = document.createElement('link');
		css.rel = 'stylesheet'; css.href = '/kuroshio/dashboard.css?v=__TW_ASSET_VER__';
		document.head.appendChild(css);
		return (dashP = new Promise(function (res) {
			var s = document.createElement('script');
			s.src = '/kuroshio/dashboard.js?v=__TW_ASSET_VER__';
			s.onload = function () { res(!!window.KuroshioDashboard); };
			s.onerror = function () { dashP = null; res(false); };
			document.head.appendChild(s);
		}));
	}
	/* 仪表板的颜色跟着后台的主题（浅色／深色） */
	function theme(root) {
		var cs = getComputedStyle(document.documentElement), v = function (n) { return cs.getPropertyValue(n).trim(); };
		var map = { '--text': v('--text'), '--text-2': v('--text'), '--text-3': v('--muted'), '--bg': v('--bg'), '--glass': v('--surface'), '--glass-2': v('--surface-2'),
			'--glass-edge': v('--line'), '--line': v('--line'), '--chip': v('--surface-2'), '--track': v('--surface-2'), '--accent': v('--accent'), '--btn': v('--accent'),
			'--ok': v('--good'), '--warn': v('--warn'), '--bad': v('--bad'), '--shadow': 'none', '--kd-radius': '12px' };
		Object.keys(map).forEach(function (k) { if (map[k]) root.style.setProperty(k, map[k]); });
		root.setAttribute('data-kd-host', matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light');
	}
	var mounted = null;
	K.page('dashboard', {
		render: function () {
			return '<p class="tw-lead">查找量、加速成效、上游、CDN 中国内地节点与域名数据库、过滤规则、调度工作。数据直接从路由器上的智能 DNS 读取（完整数据，不受公开页的人数门槛限制），不需要开任何端口。</p><div id="kr-dash" class="kd-theme kr-dash">' + U.stateBox('loading') + '</div>';
		},
		after: function () {
			loadDash().then(function (ok) {
				var root = U.$('kr-dash');
				if (!root) return;
				if (!ok) { root.innerHTML = U.stateBox('unavailable', '读不到仪表板进程（/kuroshio/dashboard.js），这个固件可能没有附带，请更新固件'); return; }
				root.innerHTML = '';
				theme(root);
				var KD = window.KuroshioDashboard;
				var call = function (path, params) {
					return K.api('api', path, params).then(function (r) {
						if (!r || r.ok === false) throw new Error((r && r.error) || '服务没有回应（可能尚未启动）');
						return r.result;
					});
				};
				if (mounted && mounted.destroy) try { mounted.destroy(); } catch (e) {}
				mounted = KD.mount(root, { adapter: KD.callAdapter(call), sections: KD.ADMIN_SECTIONS, idPrefix: 'kd-', rich: true, toolbar: true,
					domainsMode: 'server', showErrors: true, refreshMs: 15000 });
			});
		}
	});
	window.addEventListener('hashchange', function () {
		/* 离开仪表板就停止自动更新 */
		if (location.hash != '#dashboard' && mounted) { try { if (mounted.destroy) mounted.destroy(); else if (mounted.stop) mounted.stop(); } catch (e) {} mounted = null; }
	});
})(KURO);
