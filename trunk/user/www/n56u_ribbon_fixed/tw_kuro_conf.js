/*
 * padavan-tw：智能 DNS 的设置类分页（基本设置、连接来源、广告过滤、CDN 中国内地节点、高端）
 * 字段名称、合法值、默认值照智能 DNS 的 LuCI（settings.js、access.js、filter.js、cdn.js、advanced.js；3.2.0 起移植，跟到 3.6.7）
 * Padavan 不同的地方（docs/HANDOFF-UI.md 13.2、13.4）：
 * - 域名、DNS 运营商与各家的 Token、DDNS、DoT/DoQ/DoH、开放外网、来源模式、日志等级用 nvram（KuroshioConf），不是 UCI
 * - DNS 接管方式、DNS 端口、管理 API 端口、数据目录、凭据来源、IP 来源由 kuroshio.sh 决定，不显示
 * 注意：httpd 会处理 .js 里的 ej 标记，这个文档不能出现小于号接百分号或井号
 */
(function (K) {
	'use strict';
	var U = TW, esc = U.esc, FILES = window.KURO_FILES || {};
	var TF = [['0', '关闭'], ['1', '打开']];

	/* 后台原有的指令机制（只限局域网登录），用来看凭据申请的进度（跟旧的智能 DNS 页一样） */
	function panel(id, html) { var el = U.$(id); if (el) el.innerHTML = html; }

	/* =====================================================================
	 * 基本设置（settings.js）
	 * ===================================================================== */
	var S = { paths: null, ddns: null, status: null, dnr: null };

	/*
	 * DNS 运营商（智能 DNS 3.6.0 起：Cloudflare、DuckDNS、deSEC；3.6.1 加 Dynu；PORTING.md 的 Padavan 一节）。
	 * 运营商名称、注册步骤、能力不足的说明、名称检查都用 ui-core.js 的 dnsProvider／dnsNameHints（LuCI、Windows 设置页同一份）；
	 * ui-core.js 读不到（服务没装好）时只退回下面的名称。nvram：kuroshio_dns_provider（DDNS，空白 = cloudflare）、
	 * kuroshio_acme_provider（凭据，空白 = 跟 DDNS 同一家），token 每家分开存（换运营商不会盖掉另一家的）
	 */
	var PROV_NAMES = { cloudflare: ['Cloudflare', 'Cloudflare（自己的域名）'], duckdns: ['DuckDNS', 'DuckDNS（免费 <名称>.duckdns.org）'],
		dynu: ['Dynu', 'Dynu（免费 <名称>.freeddns.org 等）'], desec: ['deSEC', 'deSEC（免费 <名称>.dedyn.io）'] };
	var PROV_IDS = ['cloudflare', 'duckdns', 'dynu', 'desec'];
	var TOKEN_NV = { cloudflare: 'kuroshio_cf_token', duckdns: 'kuroshio_duckdns_token', dynu: 'kuroshio_dynu_secret', desec: 'kuroshio_desec_token' };
	function core(fn) { var c = window.KuroshioUiCore; return c && typeof c[fn] === 'function' ? c : null; }
	function provInfo(id) { var c = core('dnsProvider'); return c ? c.dnsProvider(id) : null; }
	function provOpts() {
		var c = core('dnsProviders');
		return c ? c.dnsProviders().map(function (p) { return [p.id, p.option]; }) : PROV_IDS.map(function (id) { return [id, PROV_NAMES[id][1]]; });
	}
	function provLabel(id) { var i = provInfo(id); return i ? i.label : (PROV_NAMES[id] ? PROV_NAMES[id][0] : id); }
	function ddnsProv() { return K.nvGet('kuroshio_dns_provider') || 'cloudflare'; }
	function acmeProv() { return K.nvGet('kuroshio_acme_provider') || ddnsProv(); }
	function usesProv(id) { return ddnsProv() == id || acmeProv() == id; }
	/* 这家的 token（Dynu 另外要 Client ID）有没有填：这次输入的，或之前已经存的（KURO_SET） */
	function tokenOk(id) {
		var set = window.KURO_SET || {}, k = TOKEN_NV[id];
		if (!k) return false;
		return !!(K.nvGet(k) || set[id] == '1') && (id != 'dynu' || !!K.nvGet('kuroshio_dynu_id'));
	}
	function tokenNames(id) { return id == 'dynu' ? 'Dynu Client ID 与 Secret' : (provInfo(id) || {}).tokenLabel || provLabel(id) + ' Token'; }
	function setPh(id) { return (window.KURO_SET || {})[id] == '1' ? '已设置（留空表示不变）' : ''; }
	/* token 只会是可见的 ASCII（粘贴时多带空白、换行很常见） */
	function tokenCheck(v) { return /^[\x21-\x7e]+$/.test(v) || '只能有英文、数字与符号（不能有空白或中文），请确认是不是多贴了空白'; }
	/* DDNS 要更新的名称（空白 = 绑定域名）与凭据的域名，给 dnsNameHints 检查 */
	function ddnsNames() {
		var r = [].concat(K.valueOfKey('ddns.record') || []).filter(Boolean);
		return r.length ? r : [K.nvGet('kuroshio_domain')].filter(Boolean);
	}
	function nameHints() {
		var c = core('dnsNameHints'), out = [], dom = K.nvGet('kuroshio_domain');
		if (!c) return out;
		if (K.nvGet('kuroshio_ddns') == '1') out = out.concat(c.dnsNameHints(ddnsProv(), ddnsNames(), 'ddns'));
		if (dom && (acmeProv() != ddnsProv() || K.nvGet('kuroshio_ddns') != '1')) out = out.concat(c.dnsNameHints(acmeProv(), [dom], 'acme'));
		else if (dom) out = out.concat(c.dnsNameHints(acmeProv(), [dom], 'acme').filter(function (h) { return h.block; }));
		var seen = {};
		return out.filter(function (h) { return seen[h.text] ? false : (seen[h.text] = true); });
	}
	/* 选了的运营商怎幺申请、要注意什幺（ui-core.js 的文本一律当纯文本） */
	function provPanel() {
		var id = ddnsProv(), i = provInfo(id), h = '';
		if (!i) return '<em class="tw-muted">读不到运营商的说明（智能 DNS 的数据档还没加载）。</em>';
		if (!i.known) return K.note(esc(i.notes.join(' ')), 'bad');
		if (i.steps.length) h += '<ol class="tw-small" style="margin:0 0 6px 1.4em;padding:0">' + i.steps.map(function (t) { return '<li>' + esc(t) + '</li>'; }).join('') + '</ol>';
		if (i.site && /^https:\/\//.test(i.site)) h += '<p class="tw-small">网站：<a href="' + esc(i.site) + '" target="_blank" rel="noopener noreferrer">' + esc(i.siteText || i.site) + '</a></p>';
		if (id == 'desec' && core('desecPausedNote')) h += K.note(esc(window.KuroshioUiCore.desecPausedNote()), 'warn');
		i.notes.forEach(function (t) { h += '<p class="tw-small">' + esc(t) + '</p>'; });
		if (i.limits.length) h += '<p class="tw-small tw-muted">这家没有的功能：' + i.limits.map(function (l) { return esc(l.text); }).join('；') + '</p>';
		if (acmeProv() != id) h += '<p class="tw-small tw-muted">凭据另外用 ' + esc(provLabel(acmeProv())) + ' 验证（「凭据验证用的运营商」）。</p>';
		return h;
	}
	/* 路由器内置的 DDNS 也开着：同一个名称两边同时更新会互相盖掉，对运营商也是重复写入 */
	function fwDdnsPanel() {
		var fw = window.KURO_FW_DDNS || {};
		if (K.nvGet('kuroshio_ddns') != '1' || fw.on != '1') return '';
		var mine = ddnsNames().map(function (n) { return String(n).toLowerCase(); });
		var hosts = [].concat(fw.hosts || []).map(function (h) { return U.unent ? U.unent(h) : h; }).filter(Boolean);
		var same = hosts.filter(function (h) { return mine.indexOf(String(h).toLowerCase()) >= 0; });
		return K.note(same.length
			? '路由器内置的 DDNS 也在更新 ' + esc(same.join('、')) + '：同一个名称两边同时更新会互相盖掉。请到 <a href="Advanced_DDNS_Content.asp">DDNS</a> 页关掉，或这里改回「固定域名」。'
			: '路由器内置的 DDNS 也开着（' + esc(hosts.join('、') || '没有名称') + '）。跟智能 DNS更新不同的名称没有关系；同一个名称请只留一边（<a href="Advanced_DDNS_Content.asp">DDNS</a> 页）。', same.length ? 'bad' : 'warn');
	}

	function certPanel() {
		var t = S.paths && S.paths.tls, dom = K.nvGet('kuroshio_domain') || '', info = t && t.info, rows = [], state;
		rows.push(['来源', '自动申请（Let’s Encrypt＋' + esc(provLabel(acmeProv())) + ' DNS 验证；剩下的天数少于效期的 1/3 就自动续期，90 天的凭据剩 30 天）']);
		if (t) { rows.push(['凭据档', '<code class="kr-break">' + esc(t.cert || '-') + '</code>']); rows.push(['私钥档', '<code class="kr-break">' + esc(t.key || '-') + '</code>']); }
		if (!S.paths) state = K.badge('服务没有运行，读不到', 'off');
		else if (t && !t.exists) state = K.badge('还没有申请到凭据', 'err');
		else if (!info) state = K.badge('还没有凭据', 'err');
		else if (info.daysLeft < 0) state = K.badge('已经过期', 'err');
		else if (info.daysLeft < 14) state = K.badge('快到期（剩 ' + info.daysLeft + ' 天）', 'warn');
		else state = K.badge('有效（剩 ' + info.daysLeft + ' 天）', 'ok');
		rows.push(['状态', state]);
		if (info) {
			rows.push(['涵盖的名称', esc(info.san || '（没有 SAN）')]);
			rows.push(['到期', esc(info.validTo || '-')]);
			if (dom) rows.push(['绑定域名', covers(info, dom) ? K.badge('有涵盖 ' + dom, 'ok') : K.badge('没有涵盖 ' + dom + '（客户端会出现凭据错误）', 'err')]);
		}
		return K.kv(rows) + '<div class="tw-actions" style="margin-top:12px">' + K.btn('申请／更新凭据', 'acme', { primary: true }) + K.btn('强制重新申请', 'acme', { arg: 'force' }) + '</div>' +
			'<div class="tw-help">请先「保存并应用」域名、DNS 运营商与它的 token。申请约需 1～3 分钟（DuckDNS、Dynu、deSEC 要多等验证记录生效约 1 分钟）；同一份凭据也会给路由器后台的 HTTPS 用。</div>' + K.pre('', 'kr-acme-log').replace('class="kr-pre"', 'class="kr-pre" hidden');
	}
	function covers(info, domain) {
		var d = String(domain || '').replace(/\.$/, '').toLowerCase();
		return String((info && info.san) || '').split(', ').some(function (n) {
			if (n.slice(0, 4) !== 'DNS:') return false;
			n = n.slice(4).toLowerCase();
			if (n === d) return true;
			var i = d.indexOf('.');
			return n.slice(0, 2) === '*.' && i > 0 && d.slice(i + 1) === n.slice(2);
		});
	}
	var DDNS_ACTION = { created: '已添加', updated: '已更新', unchanged: '没有变', deleted: '已移除', kept: '暂时保留', skip: '略过', error: '失败' };
	function ddnsPanel() {
		var st = S.ddns;
		if (!st) return '<em class="tw-muted">服务没有运行，无法读取。</em>';
		if (st.enabled === false) return '<em class="tw-muted">DDNS 没有激活（固定域名）：不会更新 DNS 记录。</em>';
		var bad = function (x) { return K.badge(DDNS_ACTION[x.action] || '失败', x.action === 'skip' ? 'warn' : 'err') + '<div class="tw-small" style="color:var(--bad)">' + esc(x.error || '') + '</div>'; };
		/* 3.6.0：运营商、因为运营商能力不足而略过的功能、运营商限制请求频率（ui-core.js 的 ddnsView；文本当纯文本） */
		var c = core('ddnsView'), v = c ? c.ddnsView(st) : null, extra = '';
		if (v && v.provider) extra += '<p class="tw-small">DNS 运营商：<b>' + esc(v.provider) + '</b>' + (st.provider && st.provider != ddnsProv() ? '（还没应用新的运营商）' : '') + '</p>';
		if (v && v.throttled) extra += K.note(esc(v.throttled), 'warn');
		if (v) v.skipped.forEach(function (x) { extra += '<p class="tw-small tw-muted">略过' + esc(x.label) + '：' + esc(x.note) + '</p>'; });
		return (st.error ? K.note('上次更新有错误：' + esc(st.error), 'warn') : '') + extra + '<p class="tw-small">上次检查：' + K.time(st.lastRun) + '</p>' +
			K.table(['出口（网卡）', '类型', '检测到的 IP', '状态'], [].concat(st.sources || []).map(function (x) {
				return [esc(x.interface || '自动（缺省路由）'), 'IPv' + esc(x.family), esc(x.ip || '-'), x.ok ? K.badge('正常', 'ok') : bad(x)];
			}), '还没有检测结果') +
			K.table(['名称', '类型', '内容', '结果'], [].concat(st.records || []).map(function (x) {
				return [esc(x.name), esc(x.type), esc(x.content || x.ip || '-'), x.ok ? K.badge(DDNS_ACTION[x.action] || x.action || '-', x.action === 'kept' ? 'warn' : 'ok') : bad(x)];
			}), '还没有更新过');
	}
	function dnrPanel() {
		if (K.valueOfKey('main.dnr') === '0') return '<em class="tw-muted">已关闭：不发布。</em>';
		var d = S.dnr;
		if (!d || d.error && d.ok === false && !d.reason) return '<em class="tw-muted">读不到 DNR 的判断结果' + (d && d.error ? '：' + esc(d.error) : '') + '</em>';
		if (d.ok) {
			var P = { h2: 'DoH', h3: 'DoH3', dot: 'DoT', doq: 'DoQ' };
			return K.badge('发布中（DHCPv4 选项 162）', 'ok') + '<p class="tw-small">域名（ADN）：' + esc(d.adn || '-') + '</p>' +
				K.table(['优先级', '协定', '端口号', '地址', '路径'], [].concat(d.protocols || []).map(function (x) {
					return [esc(x.priority), esc([].concat(x.alpn || []).map(function (a) { return P[a] || a; }).join(' + ')), esc(x.port), esc([].concat(x.addrs || []).join('、') || '-'), esc(x.dohpath || '-')];
				}), '没有协定');
		}
		return K.badge('目前没有发布', 'off') + ' <span id="kuroshio-dnr-reason">' + esc(d.reason || '原因不明') + '</span>';
	}
	function pathsPanel() {
		var p = S.paths;
		if (!p) return '<em class="tw-muted">服务没有运行，无法读取。激活并应用后再回来看。</em>';
		var t = p.tls || {}, code = function (x) { return x ? '<code class="kr-break">' + esc(x) + '</code>' : '<em class="tw-muted">（没有）</em>'; };
		return K.table(['项目', '位置', '用途'], [
			['设置档', code('/etc/storage/kuroshio/kuroshio.uci'), '用户设置（这些页面修改的就是它）；启动时拷贝到 ' + esc(p.configFile || '/tmp/kuroshio') + ' 再加上 nvram 的值'],
			['设置文档夹', code(p.configDir), '凭据、自定义规则、评测名单'],
			['凭据档', code(t.cert), 'acme.sh 申请的凭据（含中继凭据，PEM），续期时会更新'],
			['私钥档', code(t.key), '凭据的私钥（PEM）' + (t.key ? ' ' + K.badge('含密钥，请勿外流', 'warn') : '')],
			['学习数据', code(p.stateDir), '评测结果、节点池、CDN 域名库、统计'],
			['运行期暂存', code(p.runtimeDir), '放在内存，重启就清掉'],
			['进程附带的数据', code(p.shareDir), '内置名单，更新固件时更新'],
			['自定义规则', code(p.customRules), '自己加的过滤规则'],
			['评测报表', code(p.benchmarkDir), '每日 DNS 评测的报表'],
			['社群密钥', code(p.communityKeyDir), '好友社群的身分密钥 ' + K.badge('含密钥', 'warn')]
		]);
	}
	/* 积极劫持（rc 的 firewall_ex.c、services_ex.c、tw_nat66.c）：已应用时显示实际的导向地址 */
	function hijackPanel() {
		var n = window.KURO_NET || {}, applied = (window.KURO_NV || {}).kuroshio_takeover == 'hijack' && (window.KURO_NV || {}).kuroshio_enable == '1';
		var rows = [['IPv4', '53 端口 → ' + esc(n.lan_ip || '局域网 IP') + '（DHCP 只发这个地址）']];
		if (!n.ip6) rows.push(['IPv6', '<span class="tw-muted">路由器的 IPv6 没有开，不处理</span>']);
		else rows.push(['IPv6', '53 端口 → ' + (n.ula ? esc(n.ula) : (applied ? '<span class="tw-muted">ULA 创建中（约 10 秒）</span>' : 'ULA（应用后创建）')) + '（RA／DHCPv6 只发这个地址）']);
		var h = K.kv(rows);
		if (!applied) h += '<p class="tw-small tw-muted">还没应用。</p>';
		if (n.dhcp_dns) h += K.note('DHCP 页有自定义 DNS（' + esc(n.dhcp_dns) + '）：积极劫持期间不发，改发路由器。', 'warn');
		return h;
	}
	function encWarn() {
		var enc = ['kuroshio_dot', 'kuroshio_doq', 'kuroshio_doh'].some(function (k) { return K.nvGet(k) == '1'; }), dom = K.nvGet('kuroshio_domain');
		var ddns = K.nvGet('kuroshio_ddns') == '1';
		var w = [];
		if (enc && !dom) w.push('加密 DNS（DoT／DoQ／DoH）需要域名与凭据，请先填域名。');
		if (ddns && !dom && !ddnsNames().length) w.push('DDNS 需要域名（或在下面的「要更新的记录」填名称）。');
		if (ddns && !tokenOk(ddnsProv())) w.push('DDNS 需要 ' + tokenNames(ddnsProv()) + '。');
		if (dom && acmeProv() != ddnsProv() && !tokenOk(acmeProv())) w.push('申请凭据需要 ' + tokenNames(acmeProv()) + '。');
		var hints = nameHints(), bad = hints.filter(function (h) { return h.block; }), soft = hints.filter(function (h) { return !h.block; });
		return (bad.length ? K.note(esc(bad.map(function (h) { return h.text; }).join('；')), 'bad') : '') +
			(w.length || soft.length ? K.note(esc(w.concat(soft.map(function (h) { return h.text; })).join(' ')), 'warn') : '');
	}

	K.page('settings', {
		needDefaults: true,
		needCore: true,
		render: function () {
			var h = '';
			h += K.card('服务', K.fields([
				{ k: 'nv:kuroshio_enable', t: 'flag', l: '激活智能 DNS', def: '0', d: '打开后由路由器的 DNS（dnsmasq）转给智能 DNS；智能 DNS 没有回应时会自动暂时改用运营商 DNS，不会断网。' },
				{ k: 'main.ddr', t: 'flag', l: '自动发现（DDR）', def: '0', d: '局域网设备（Windows 11、iPhone、Mac）会自动改用 DoH / DoT / DoQ 加密连接，不用手动设置。需要设置域名并打开至少一种加密协定。' },
				{ k: 'main.dnr', t: 'flag', l: '用 DHCP 通知加密 DNS（DNR）', def: '1', d: 'RFC 9463：在 DHCP 里告诉局域网设备这台路由器有加密 DNS，设备不用先查找就能改用加密连接。要有绑定域名、涵盖域名的有效凭据才会发布；条件不符就不发。' },
				{ k: '_dnr', t: 'html', l: 'DNR 目前状态', html: function () { return '<div id="kr-dnr">' + dnrPanel() + '</div>'; } },
				{ k: 'nv:kuroshio_takeover', t: 'select', l: 'DNS 接管方式', def: '', opts: [['', 'dnsmasq 上游（建议）'], ['hijack', '积极劫持（IPv4＋IPv6）']],
					d: 'dnsmasq 上游：设备照 DHCP 拿到的路由器问 DNS，自己设置别的 DNS（例如 8.8.8.8）的设备不经过智能 DNS。<br>积极劫持：局域网设备送往<b>任何</b> DNS 的 53 端口查找都转回路由器（IPv4 → 局域网 IP，IPv6 → 路由器的 ULA 地址 fd…::1，没有就自动创建），DHCP 与 IPv6 RA 也只发路由器当 DNS（DHCP 页自定义的 DNS 这时不发）。改回 dnsmasq 上游后，ULA 地址留到重启（设备记住的 IPv6 DNS 照样查得到）。DoH／DoT 这类加密 DNS 挡不到。智能 DNS没有回应时照样暂时改用运营商 DNS，不会断网。' },
				{ k: '_hijack', t: 'html', l: '积极劫持目前状态', dep: { 'nv:kuroshio_takeover': 'hijack' }, html: function () { return '<div id="kr-hijack">' + hijackPanel() + '</div>'; } },
				{ k: 'nv:kuroshio_log', t: 'select', l: '日志等级', def: 'warn', opts: [['warn', '只记警告与错误（建议）'], ['info', '一般'], ['debug', '调试（很多）']] },
				/* 3.5.0 起查找纪录只在内存（不写系统日志、不进备份），在「日志」页看 */
				{ k: 'main.query_log', t: 'flag', l: '查找纪录一律保留', def: '0', d: '一直记录每一笔查找，出问题时可以回头查。只放在内存（不写进 Flash、不进备份），重启就没了；内存不足时会自动缩短。没打开时，可以在「日志」页暂时打开（最长 60 分钟）。' },
				{ k: 'main.query_log_minutes', t: 'text', l: '查找纪录保留几分钟', v: K.range(1, 1440), ph: '120', dep: { 'main.query_log': '1' }, d: '1～1440 分钟。实际能看多久还要看查找量与内存，「日志」页会显示可以回看到几点。' },
				{ k: 'main.allow_from', t: 'list', l: '允许查找的来源', v: 'cidr', ph: '192.168.0.0/16', pro: 1, d: '局域网 DNS 只回答这些网段（空白用缺省的私有网段）。' }
			]) + '<p class="tw-small tw-muted">两种接管方式都由 dnsmasq 照常处理 DHCP 与局域网主机名称，再转给智能 DNS；端口号与数据目录由固件决定。</p>');

			h += K.card('内存与保存', '<p class="tw-lead">内存有空就多用（缓存、CDN 数据库、过滤清单），系统可用内存低于保留量就依序让出来，DNS 转送永远不停；同时连接数依 CPU 内核数自动决定。</p>' + (K.isPro() ? K.fields([
				{ k: 'system.persist_max_age_hours', t: 'text', l: '最久未存（小时）', v: K.range(1, 24), ph: '24', d: '学到的数据至少每隔这幺久一定存一次（最多 24 小时）。越小，断电时遗失越少，但 Flash 写入越多。' },
				{ k: 'system.storage_reserve_mb', t: 'text', l: '保存保留空间（MB）', v: 'uint', ph: '0', d: 'Flash 至少留这幺多给系统。空间在保留量以上时，可重建的数据大方留着；低于保留量就依序删日志 → 清单副本 → 可重建的数据，内核数据绝不自动删除。0 = 自动（max(1 MB, 10%)）。' },
				{ k: 'system.storage_reserve_percent', t: 'text', l: '保存保留空间（%）', v: K.range(0, 90), ph: '0', d: '文档系统大小的百分比（最多 90）；跟 MB 都填取大的。' },
				{ k: 'system.memory_governor', t: 'flag', l: '内存控制', def: '1', d: '系统可用内存低于保留量时依序让出：诊断缓冲 → DNS 缓存 → CDN 冷数据移到 Flash → 优先级最低的过滤清单 → 只转送 → 最后才暂停保护清单。宽裕后依相反顺序恢复。' },
				{ k: 'system.memory_reserve_mb', t: 'text', l: '内存保留量（MB）', v: 'uint', ph: '0', dep: { 'system.memory_governor': '1' }, d: '0 = 自动：max(16 MB, 物理内存 5%, min_free_kbytes × 3)。' },
				{ k: 'system.memory_reserve_percent', t: 'text', l: '内存保留量（%）', v: K.range(0, 90), ph: '0', dep: { 'system.memory_governor': '1' }, d: '物理内存的百分比；跟 MB 都填取大的。' },
				{ k: 'system.oom_score_adj', t: 'text', l: 'OOM 分数调整', v: K.range(-1000, 1000), ph: '-500', d: '内存用完时内核挑谁停掉：负数 = 不优先挑本进程（DNS 停了等于断网）。-1000 = 完全豁免（不建议）。' }
			]) : '<p class="tw-small tw-muted">调整方式：自动（依系统可用内存与 CPU 内核数）。切换到「专业」可以调整保留量。</p>'));

			h += K.card('域名与凭据', '<p class="tw-lead">DoH / DoT / DoQ、DDNS、社群共用同一个域名：可以用自己的域名（交给 Cloudflare 代管），或免费的 DuckDNS、Dynu、deSEC 名称。只在家里用过滤功能的话可以不填。</p>' + K.fields([
				{ k: 'nv:kuroshio_domain', t: 'text', l: '绑定域名', v: 'domain', ph: 'dns.example.com', d: '固定域名或 DDNS 名称（例如 <名称>.duckdns.org）。WireGuard 的连接地址也会用它。' },
				{ k: 'nv:kuroshio_dns_provider', t: 'select', l: 'DNS 运营商', def: 'cloudflare', opts: provOpts(), d: 'DDNS 与申请凭据都通过这家运营商改域名的 DNS 记录。每家的 token 分开存，换运营商不会清掉另一家的。' },
				{ k: '_prov', t: 'html', l: '怎幺申请', html: function () { return '<div id="kr-provinfo">' + provPanel() + '</div>'; } },
				{ k: 'nv:kuroshio_cf_token', t: 'pass', l: 'Cloudflare API Token', ph: setPh('cloudflare'), v: tokenCheck, dep: function () { return usesProv('cloudflare'); }, d: '到 Cloudflare 后台「我的设置档 → API 权杖」创建，权限：区域 → DNS → 编辑、区域 → 区域 → 读取。DDNS 与申请凭据共用。' },
				{ k: 'nv:kuroshio_duckdns_token', t: 'pass', l: 'DuckDNS Token', ph: setPh('duckdns'), v: tokenCheck, dep: function () { return usesProv('duckdns'); }, d: 'duckdns.org 登录后，页面上方的 token。' },
				{ k: 'nv:kuroshio_dynu_id', t: 'text', l: 'Dynu Client ID', v: tokenCheck, dep: function () { return usesProv('dynu'); }, d: 'Dynu 控制台「API Credentials」的 OAuth2 Client ID（不是密码，会照常显示）。' },
				{ k: 'nv:kuroshio_dynu_secret', t: 'pass', l: 'Dynu Secret', ph: setPh('dynu'), v: tokenCheck, dep: function () { return usesProv('dynu'); }, d: '同一页的 OAuth2 Secret。' },
				{ k: 'nv:kuroshio_desec_token', t: 'pass', l: 'deSEC Token', ph: setPh('desec'), v: tokenCheck, dep: function () { return usesProv('desec'); }, d: 'desec.io 登录后在「Token Management」创建。' },
				{ k: 'nv:kuroshio_acme_provider', t: 'select', l: '凭据验证用的运营商', def: '', pro: 1, opts: [['', '跟 DDNS 同一家']].concat(provOpts()), d: '通常不用改。例如 DDNS 用 DuckDNS、凭据要涵盖 Cloudflare 上的另一个域名时才分开选。' },
				{ k: 'nv:kuroshio_acme_email', t: 'text', l: '凭据通知信箱（选填）', v: 'email', d: '凭据到期通知用，可留空。' },
				{ k: '_cert', t: 'html', l: '目前凭据', html: function () { return '<div id="kr-cert">' + certPanel() + '</div>'; } }
			]) + '<div id="kr-encwarn">' + encWarn() + '</div>');

			h += K.card('加密 DNS', '<p class="tw-lead">要有域名与凭据。Android「私人 DNS」用 DoT；浏览器、iPhone 描述档用 DoH；AdGuard 系列 App 支持 DoQ。内存 200 MB 以下的路由器不会开 QUIC（DoQ、DoH3）。</p>' + K.fields([
				{ k: 'nv:kuroshio_dot', t: 'flag', l: 'DoT（853 端口）', def: '0' },
				{ k: 'nv:kuroshio_doq', t: 'flag', l: 'DoQ（853 端口 UDP）', def: '0' },
				{ k: 'nv:kuroshio_doh', t: 'flag', l: 'DoH／DoH3', def: '0', d: '网址是 https://域名/dns-query。DoH3（HTTP/3）跟着 DoH 一起开。' },
				{ k: 'nv:kuroshio_doh_port', t: 'text', l: 'DoH 在路由器上的端口', v: 'port', ph: '8443', dep: { 'nv:kuroshio_doh': '1' }, d: '后台通常已经占用 443，所以缺省听 8443，再由防火墙把外网的端口转过来。' },
				{ k: 'nv:kuroshio_wan', t: 'flag', l: '开放给外面使用', def: '0', d: '手机在外面也能用家里的加密 DNS。谁可以连进来看「连接来源」分页（缺省只开放中国大陆 IP）；路由器自动开放对应的端口。' },
				{ k: 'nv:kuroshio_doh_wan_port', t: 'text', l: 'DoH 对外的端口', v: 'port', ph: '443', dep: { 'nv:kuroshio_doh': '1', 'nv:kuroshio_wan': '1' }, d: '外面连这个端口会转到路由器上的 DoH 端口。缺省 443（网址就不用写端口号）。好友也用这个端口连你（DoT、DoQ 另外设），改了会自动通知好友。' },
				/* 3.6.8：上面还有一台路由器（调制解调器）转端口、外面的数字不同时才要填；只影响告诉别人的端口，不改防火墙 */
				{ k: 'dot.wan_port', t: 'text', l: '对外的 DoT 端口', v: 'port', ph: '853', pro: 1, dep: { 'nv:kuroshio_dot': '1', 'nv:kuroshio_wan': '1' }, d: '上面还有一台路由器转端口，而且外面的端口不是 853 时才填外面的。好友的连接地址与公开页会用它。Android「私人 DNS」只能连 853。' },
				{ k: 'doq.wan_port', t: 'text', l: '对外的 DoQ 端口（UDP）', v: 'port', ph: '853', pro: 1, dep: { 'nv:kuroshio_doq': '1', 'nv:kuroshio_wan': '1' }, d: '同上，好友的连接地址会用它。' },
				{ k: 'doh.trust_proxy', t: 'flag', l: 'DoH：信任 X-Forwarded-For', def: '0', pro: 1, d: '只有前面还有反向代理时才打开，否则客户端可以伪造来源 IP。' },
				{ k: 'doh.tls', t: 'select', l: 'DoH 自己做 TLS', def: 'auto', pro: 1, opts: [['auto', '自动（有凭据就用 TLS）'], ['1', '打开（一律 TLS）'], ['0', '关闭（纯 HTTP，TLS 交给前面的反向代理）']] },
				{ k: 'doh.host', t: 'text', l: 'DoH 监听地址', v: 'ip', ph: '0.0.0.0', pro: 1, d: '下面的「多个监听地址」有填时不使用这一栏。' },
				{ k: 'doh.binds', t: 'list', l: 'DoH 多个监听地址', v: 'ip', ph: '0.0.0.0', pro: 1, d: '有填就取代「监听地址」。IPv4 与 IPv6 可以同时写（0.0.0.0 与 ::）。其中一个绑定失败只记警告，其他照常。' },
				{ k: 'doh.http3_binds', t: 'list', l: 'DoH3 的监听地址', v: 'ip', pro: 1, d: '空白 = 跟 DoH 同样的地址。' },
				{ k: 'dot.binds', t: 'list', l: 'DoT 多个监听地址', v: 'ip', pro: 1, d: '空白 = 0.0.0.0（所有 IPv4 地址）。' },
				{ k: 'doq.binds', t: 'list', l: 'DoQ 多个监听地址', v: 'ip', pro: 1, d: '空白 = 0.0.0.0（所有 IPv4 地址）。' },
				{ k: '_listeners', t: 'html', l: '目前的监听状态', html: function () { return '<div id="kr-listeners">' + (S.status ? K.listenerTable(S.status.listenersDetail) : '<em class="tw-muted">服务没有运行，无法读取。</em>') + '</div>'; }, d: '实际绑定的地址（已应用的设置）；绑定失败会列出原因。' }
			]));

			h += K.card('DDNS（域名的 IP 由谁更新）', '<p class="tw-lead">固定域名：IP 不会变，或已经由其他服务在更新。自动更新：公网 IP 变了就更新 DNS 运营商（上面「域名与凭据」选的那一家）的记录；IP 来源由固件依 WAN 自动决定（WAN 拿到公网 IP 就直接读网卡，否则上网查）。</p>' + K.fields([
				{ k: 'nv:kuroshio_ddns', t: 'select', l: '更新方式', def: '0', opts: [['0', '固定域名，不需要更新'], ['1', '由智能 DNS 自动更新（DDNS）']] },
				{ k: '_fwddns', t: 'html', l: '', dep: function () { return !!fwDdnsPanel(); }, html: function () { return '<div id="kr-fwddns">' + fwDdnsPanel() + '</div>'; } },
				{ k: 'ddns.record', t: 'list', l: '要更新的记录', v: 'hostname', dep: { 'nv:kuroshio_ddns': '1' }, d: '完整域名名称，例如 home.example.com。空白 = 用绑定域名。记录不存在会自动创建。' },
				{ k: 'ddns.ipv4', t: 'flag', l: '发布 IPv4（A）', def: '1', dep: { 'nv:kuroshio_ddns': '1' } },
				{ k: 'ddns.ipv6', t: 'flag', l: '发布 IPv6（AAAA）', def: '0', dep: { 'nv:kuroshio_ddns': '1' }, d: '缺省关闭。打开后，路由器有公网 IPv6 就发布 AAAA；IPv6 消失约 15 分钟后会自动删除智能 DNS发布过的 AAAA，设备不会连到失效的地址。路由器的 IPv6 防火墙会跟 IPv4 一样放行 WireGuard 与对外的加密 DNS。有些线路会挡外面连进来的 IPv6，打开后请用手机移动网络连连看。' },
				{ k: 'ddns.interval', t: 'text', l: '检查间隔（分钟）', v: K.range(1, 1440), ph: '5', dep: { 'nv:kuroshio_ddns': '1' } },
				{ k: 'ddns.proxied', t: 'flag', l: '经过 Cloudflare 代理（橘色云朵）', def: '0', pro: 1, dep: function () { return K.nvGet('kuroshio_ddns') == '1' && ddnsProv() == 'cloudflare'; }, d: 'DoT 不能经过代理，给 DoH / DoT 用的记录请保持关闭。' },
				{ k: 'ddns.ttl', t: 'text', l: 'TTL（秒）', v: 'uint', ph: '1', pro: 1, dep: function () { return K.nvGet('kuroshio_ddns') == '1' && ddnsProv() != 'duckdns'; }, d: '1 = 自动（deSEC 用域名的最小 TTL，Dynu 用域名上原本的 TTL）。DuckDNS 不能设置。' },
				{ k: 'ddns.zone', t: 'text', l: 'Zone', v: 'hostname', pro: 1, dep: function () { return K.nvGet('kuroshio_ddns') == '1' && ddnsProv() == 'cloudflare'; }, d: '空白 = 从记录名称自动判断' },
				{ k: 'ddns.force_hours', t: 'text', l: '强制确认间隔（小时）', v: 'uint', ph: '24', pro: 1, dep: { 'nv:kuroshio_ddns': '1' }, d: 'IP 没变时多久重新向 DNS 运营商确认一次记录。' },
				{ k: 'ddns.url4', t: 'text', l: 'IPv4 查找网址', v: 'url', ph: 'https://1.1.1.1/cdn-cgi/trace', pro: 1, dep: { 'nv:kuroshio_ddns': '1' } },
				{ k: 'ddns.url6', t: 'text', l: 'IPv6 查找网址', v: 'url', ph: 'https://[2606:4700:4700::1111]/cdn-cgi/trace', pro: 1, dep: { 'nv:kuroshio_ddns': '1' } },
				{ k: '_ddns', t: 'html', l: '目前发布的结果', html: function () { return '<div id="kr-ddns">' + ddnsPanel() + '</div>'; } }
			]) + '<div class="tw-actions">' + K.btn('立即更新', 'ddnsNow', { disabled: K.nvGet('kuroshio_ddns') != '1' }) + '<span class="tw-cost">DDNS 打开、应用后，服务运行中才能使用</span></div>');

			if (K.isPro()) h += K.card('公开网页', '<p class="tw-lead">Windows 版的官网与统计页。路由器上建议关闭，改用这里的仪表板；关闭不影响 DoH。</p>' + K.fields([
				{ k: 'site.enabled', t: 'flag', l: '激活', def: '0' },
				/* 3.5.1：缺省 auto（对外开放时 2，其他 1） */
				{ k: 'site.min_clients', t: 'text', l: '排行最少人数', v: K.range(1, 1e9), dp: 'site.minClients', ph: '自动', dep: { 'site.enabled': '1' }, d: '公开页的网站排行只列出至少这幺多位不同用户造访过的网站。留空 = 自动：对外开放（公开页、DoH 都开着、有设置域名）时 2，其他 1。后台的仪表板不受限制。' }
			]));

			h += K.card('存放位置', '<p class="tw-lead">各种文档实际放在哪里（已应用的设置）。这里只显示路径，不会显示密钥内容。</p><div id="kr-paths">' + U.stateBox('loading') + '</div>', { id: 'kuroshio-paths' });
			return h;
		},
		after: function () {
			Promise.all([K.view('/api/paths'), K.view('/api/ddns'), K.view('/api/status', { lite: 1 }), K.api('dnr')]).then(function (r) {
				S.paths = r[0]; S.ddns = r[1]; S.status = r[2]; S.dnr = r[3];
				panel('kr-cert', certPanel()); panel('kr-ddns', ddnsPanel()); panel('kr-dnr', dnrPanel()); panel('kr-paths', pathsPanel());
				panel('kr-listeners', S.status ? K.listenerTable(S.status.listenersDetail) : '<em class="tw-muted">服务没有运行，无法读取。</em>');
			});
		},
		hooks: {
			onchange: function () {
				panel('kr-encwarn', encWarn()); panel('kr-dnr', dnrPanel()); panel('kr-fwddns', fwDdnsPanel());
				/* 运营商换了才重画说明（每打一个字都重画会让链接闪烁） */
				var pk = ddnsProv() + '|' + acmeProv(), box = U.$('kr-provinfo');
				if (box && box.getAttribute('data-p') != pk) { box.innerHTML = provPanel(); box.setAttribute('data-p', pk); }
			},
			/* DuckDNS 只能用 duckdns.org 底下的名称、同一张凭据不能同时申请名称与通配符（ui-core.js 的 dnsNameHints，block = 一定做不到） */
			beforeSave: function () {
				var bad = nameHints().filter(function (h) { return h.block; });
				return bad.length ? bad[0].text : '';
			},
			act: {
				ddnsNow: function () {
					return K.action('/api/ddns/update').then(function (r) {
						var st = K.done(r);
						if (!st) return;
						S.ddns = st.sources || st.records ? st : S.ddns;
						U.toast(st.error || 'DDNS 已更新', st.error ? 'warn' : 'ok');
						panel('kr-ddns', ddnsPanel());
					});
				},
				acme: function (force) {
					if (K.changes()) { U.toast('请先「保存并应用」，再申请凭据', 'warn'); return; }
					return U.dialog({ title: '申请凭据？', body: '<p>用 ' + esc(provLabel(acmeProv())) + ' DNS 验证向 Let’s Encrypt 申请 ' + esc(K.nvGet('kuroshio_domain') || '（还没填域名）') + ' 的凭据，约 1～3 分钟。</p>', ok: '开始申请' }).then(function (y) {
						if (!y) return;
						var out = U.$('kr-acme-log');
						out.hidden = false; out.textContent = '启动中…';
						return K.api('acme', null, null, true, force ? '&q=force' : '').then(function (r) {
							if (!r || r.ok === false) { out.textContent = (r && r.error) || '无法启动'; return; }
							/* op=acme-log：{ok, running, log}（kuroshio.sh acme-log-json；只给局域网／VPN 登录的人） */
							var n = 0, tick = function () {
								K.api('acme-log').then(function (r) {
									if (!r || r.ok === false) { out.textContent = (r && r.error) || '读不到进度'; return; }
									var t = r.log || '';
									out.textContent = t || '（还没有输出）';
									if (r.running || (!t && n < 3)) { n++; setTimeout(tick, 4000); }
									else K.view('/api/paths').then(function (p) { S.paths = p || S.paths; var c = U.$('kr-cert'); if (c) { var keep = out.textContent; c.innerHTML = certPanel(); var o2 = U.$('kr-acme-log'); o2.hidden = false; o2.textContent = keep; } });
								});
							};
							setTimeout(tick, 2500);
						});
					});
				}
			}
		}
	});

	/* =====================================================================
	 * 连接来源（access.js）
	 * ===================================================================== */
	var KIND = { dot: 'DoT', doh: 'DoH', doq: 'DoQ', doh3: 'DoH3', site: '公开页', community: '社群共享', plain: '局域网 DNS（53 端口）' };
	var APPLY_DEFAULT = ['dot', 'doh', 'doq', 'doh3', 'site'];
	var MODE = { taiwan: '只开放中国内地', custom: '自定义 ISP', open: '全开放' };
	var A = { acc: null };
	function wan(n) { return n >= 10000 ? K.fmtNum(Math.floor(n / 10000)) + ' 万' : K.fmtNum(n); }

	/*
	 * 勾选清单（UCI 的 list）：all＝「全选」的值（'*'）；dflt＝没写时的缺省。
	 * 一项都不勾时写 list xxx ''（有这个选项、内容是空的＝一项都不要；直接删掉会变回缺省）
	 */
	function checkList(o) {
		var sec = o.k.split('.')[0], opt = o.k.split('.')[1];
		var has = K.uci.has(sec, opt), cur = has ? K.uci.list(sec, opt).filter(function (x) { return x !== ''; }) : (o.dflt || []).slice();
		var star = o.all != null && cur.indexOf(o.all) >= 0, h = '<div class="kr-checklist" data-cl="' + esc(o.k) + '">';
		if (o.all != null) h += '<label class="kr-check kr-check-all"><input type="checkbox" data-all="1" value="' + esc(o.all) + '"' + (star ? ' checked' : '') + '><span><b>' + esc(o.allLabel) + '</b><small>' + esc(o.allDesc || '') + '</small></span></label>';
		o.items.forEach(function (it) { h += '<label class="kr-check"><input type="checkbox" value="' + esc(it.id) + '"' + (star || cur.indexOf(it.id) >= 0 ? ' checked' : '') + '><span>' + it.body + '</span></label>'; });
		cur.forEach(function (v) {
			if (v === o.all || o.items.some(function (it) { return it.id === v; })) return;
			h += '<label class="kr-check"><input type="checkbox" value="' + esc(v) + '" checked><span><b>' + esc(v) + '</b> ' + K.badge(o.missingText || '不认得', 'warn') + '</span></label>';
		});
		return h + '<div class="tw-note tw-s-warn kr-cl-none"' + (cur.length ? ' hidden' : '') + '>' + esc(o.noneText || '一项都没有勾') + '</div></div>';
	}
	var CL = {};
	function bindCheckLists() {
		[].forEach.call(document.querySelectorAll('[data-cl]'), function (box) {
			box.addEventListener('change', function (ev) {
				var o = CL[box.getAttribute('data-cl')], all = box.querySelector('input[data-all]'), t = ev.target;
				ev.stopPropagation();
				var items = [].slice.call(box.querySelectorAll('input[type=checkbox]:not([data-all])'));
				if (t === all && all.checked) items.forEach(function (c) { c.checked = true; });
				else if (t !== all && all) all.checked = false;
				var v = all && all.checked ? [o.all] : items.filter(function (c) { return c.checked; }).map(function (c) { return c.value; });
				box.querySelector('.kr-cl-none').hidden = v.length > 0;
				var sec = o.k.split('.')[0], opt = o.k.split('.')[1], dflt = o.dflt || [];
				var same = function (a, b) { return a.length === b.length && a.every(function (x, i) { return x === b[i]; }); };
				if (same(v, dflt)) K.uci.unset(sec, opt); else K.uci.setList(sec, opt, v.length ? v : ['']);
				K.refresh();
			});
		});
	}
	function accessStatus() {
		var acc = A.acc, pro = K.isPro();
		if (!acc) return '<em class="tw-muted">服务没有运行，无法读取。</em>';
		var groups = acc.groups || [], dn = acc.denied || {}, by = dn.byListener || {}, on = groups.filter(function (g) { return g.enabled; });
		var rows = [
			['开放对象', esc((MODE[acc.mode] || acc.mode || '-') + (acc.mode === 'custom' && groups.length ? '（开放 ' + on.length + ' / ' + groups.length + ' 组）' : ''))],
			['应用在', esc([].concat(acc.applyTo || []).map(function (k) { return KIND[k] || k; }).join('、') || '（没有，不限制）')],
			['中国大陆 IP 数据', acc.generatedAt ? esc(acc.generatedAt + ' 的数据（' + (acc.dataOrigin || '公版') + '）') + ' ' + (acc.autoUpdate || acc.localUpdate ? K.badge('每月在本机更新', 'ok') : K.badge('跟着固件更新', 'off')) + (acc.update && acc.update.text ? ' ' + esc(acc.update.text) : '') : K.badge('读不到', 'err')],
			['已拒绝', esc(K.fmtNum(dn.total) + ' 次' + (dn.total ? '（' + Object.keys(by).filter(function (k) { return by[k]; }).map(function (k) { return (KIND[k] || k) + ' ' + K.fmtNum(by[k]); }).join('、') + '）' : ''))],
			pro ? ['内存', esc(((acc.memoryBytes || 0) / 1024).toFixed(1) + ' KB（' + K.fmtNum(acc.ranges) + ' 个区间）')] : null
		];
		var top = [].concat(acc.topDenied || []).slice(0, 20);
		return (acc.failOpen ? K.note('中国大陆 IP 数据读不到，现在不挡任何来源（封锁名单照样有效）' + (acc.warning ? '：' + esc(acc.warning) : ''), 'bad') : (acc.warning ? K.note(esc(acc.warning), 'warn') : '')) +
			K.kv(rows) + '<h3 class="kr-h3">被拒绝最多的网段</h3>' +
			K.table(['网段', '次数', ''], top.map(function (t) {
				return [esc(t.net), K.fmtNum(t.count), K.btn('加入封锁', 'addNet', { arg: 'deny|' + t.net, danger: true }) + ' ' + K.btn('加入允许', 'addNet', { arg: 'allow|' + t.net })];
			}), '还没有拒绝过任何连接', [1]) + (top.length ? '<p class="tw-small tw-muted">IPv4 以 /24、IPv6 以 /48 为单位统计。</p>' : '');
	}
	K.page('access', {
		needDefaults: true,
		render: function () {
			var acc = A.acc, groups = (acc && acc.groups) || [], pro = K.isPro();
			CL = {};
			var gopt = { k: 'access.groups', all: '*', dflt: ['*'], allLabel: '全选（含日后添加的 ISP）', allDesc: '中国大陆 IP 数据更新后新加入的运营商也自动开放。',
				noneText: '一组都没有勾：只剩局域网、好友与允许名单可以连进来。', missingText: groups.length ? '数据里没有这一组，不会生效' : '已勾选（读不到 ISP 清单）',
				items: groups.map(function (g) {
					var sz = g.size || {}, b = '<b>' + esc(g.name || g.id) + '</b> ' + (sz.v4 ? K.badge(wan(sz.v4) + ' 个地址', 'off') : K.badge('目前没有网段', 'warn'));
					if (pro) {
						var asns = [].concat(g.asns || []), inNote = g.note && asns.every(function (n) { return g.note.indexOf(String(n)) >= 0; });
						if (g.note) b += '<small>' + esc(g.note) + '</small>';
						b += '<small class="kr-mono">' + esc(g.id + (asns.length && !inNote ? ' · ' + asns.map(function (n) { return 'AS' + n; }).join('、') : '') + ' · ' + K.fmtNum((g.cidrs || {}).v4) + ' 个 IPv4 网段、' + K.fmtNum((g.cidrs || {}).v6) + ' 个 IPv6 网段') + '</small>';
					}
					return { id: g.id, body: b };
				}) };
			CL[gopt.k] = gopt;
			var aopt = { k: 'access.apply_to', dflt: APPLY_DEFAULT, noneText: '一项都没有勾：不限制任何服务。', items: ['dot', 'doh', 'doq', 'doh3', 'site', 'community', 'plain'].map(function (k) { return { id: k, body: esc(KIND[k]) }; }) };
			CL[aopt.k] = aopt;
			var h = '<p class="tw-lead">谁可以连进 DoH / DoT / DoQ / DoH3 与公开页。智能 DNS 是为中国内地网络调校的 DNS，在国外使用没有好处，所以缺省只让中国内地的 IP 连进来，顺便挡掉国外的扫描与滥用。只影响从外面连进来的连接，不影响路由器与局域网。</p>';
			h += K.card('目前状态', '<p class="tw-small tw-muted">已应用的设置。拒绝的次数从服务启动后开始算。</p><div id="kr-acc-status">' + (acc ? accessStatus() : U.stateBox('loading')) + '</div>', { id: 'kuroshio-access-status' });
			h += K.card('开放对象', '<p class="tw-lead">局域网与私有地址、路由器自己、社群好友目前的 IP 一律允许，不用加进名单。人在国外、手机漫游、用国外的 VPN 出口时连不进来：把那个 IP 加进下面的允许名单，或改成全开放。</p>' + K.fields([
				{ k: 'nv:kuroshio_access', t: 'radio', l: '谁可以连进来', def: 'taiwan', opts: [['taiwan', '只开放中国内地（建议）', '中国内地各家 ISP 与其他登记在中国内地的网段都能连，国外的来源连不进来。'], ['custom', '自定义 ISP', '只开放下面勾选的运营商，例如只给运营商与学术网络。'], ['open', '全开放', '任何来源都能连（封锁名单照样有效）。']] },
				{ k: '_groups', t: 'html', l: '开放的 ISP', dep: { 'nv:kuroshio_access': 'custom' }, html: function () { return checkList(gopt); },
					d: '全部勾选 = 整个中国内地。运营商合并后网段会慢慢移到并购方，两组都保留；大小是 0 表示已经全部移过去。' + (groups.length ? '' : ' 服务没有运行或读不到中国大陆 IP 数据，无法列出 ISP。') }
			]));
			h += K.card('自定义名单', '<p class="tw-lead">一行一个 IP 或网段（CIDR），IPv4 与 IPv6 都可以，例如 203.0.113.7、198.51.100.0/24、2001:db8::/32。</p>' + K.fields([
				{ k: 'access.allow', t: 'list', l: '允许名单', v: 'cidr', ph: '203.0.113.0/24', d: '不管上面选哪一种都放行，例如人在国外的家人、公司的固定 IP、国外的监测服务。' },
				{ k: 'access.deny', t: 'list', l: '封锁名单', v: 'cidr', ph: '198.51.100.7', d: '优先于一切（本机除外）：局域网、好友、允许名单、全开放都挡不住它。' }
			]));
			h += K.card('测试 IP', '<p class="tw-lead">输入一个 IP，看它能不能连进来、是哪一条规则决定的（依已应用的设置，还没应用的变更不算）。</p>' +
				'<div class="tw-actions"><input type="text" id="kuroshio-access-ip" placeholder="168.95.1.1" style="max-width:18em" aria-label="要测试的 IP">' + K.btn('测试', 'testIp', { primary: true, id: 'kuroshio-access-test' }) + '</div><div id="kuroshio-access-result" class="kr-out" role="status"></div>');
			h += K.card('中国大陆 IP 数据', K.fields([
				{ k: 'access.local_update', t: 'flag', l: '每月在本机重新产生中国大陆 IP 数据', def: '1', d: '调度工作「中国大陆 IP 清单」：每月一次（每台路由器错开时间），慢慢向 RIR 与 RIPEstat 的公开数据查找，在路由器上算出新的清单；不连本项目的任何服务器。失败就继续用目前的清单；内容有变才写入 Flash（约每月一次）。不开的话跟着固件更新。' },
				{ k: 'access.data_file', t: 'text', l: '指定数据档', v: 'path', pro: 1, d: '空白 = 固件附带的 /usr/share/kuroshio/geo/tw-ip.json。' },
				{ k: '_apply_to', t: 'html', l: '应用在哪些服务', pro: 1, html: function () { return checkList(aopt); }, d: '社群共享缺省不应用（好友的 IP 本来就一律允许）；局域网 DNS（53 端口）有「允许查找的来源」另外把关。全部取消 = 不限制任何服务。' },
				{ k: 'access.log', t: 'flag', l: '拒绝时写进日志', def: '1', pro: 1, d: '每分钟最多一行，含这一分钟被拒绝的次数。' }
			]));
			return h;
		},
		after: function () {
			bindCheckLists();
			var ip = U.$('kuroshio-access-ip');
			if (ip) ip.addEventListener('keydown', function (e) { if (e.key == 'Enter') { e.preventDefault(); U.$('kuroshio-access-test').click(); } });
			if (!A.loaded) K.view('/api/access').then(function (x) { A.acc = x; A.loaded = true; if (K.current() == 'access' && !K.changes()) K.render(); else panel('kr-acc-status', accessStatus()); });
		},
		hooks: { act: {
			addNet: function (arg) {
				var p = arg.split('|'), opt = p[0], net = p[1], cur = K.uci.list('access', opt);
				if (cur.indexOf(net) < 0) { cur.push(net); K.uci.setList('access', opt, cur); }
				var el = document.querySelector('[data-kf="access.' + opt + '"]');
				if (el) el.value = cur.join('\n');
				K.refresh();
				U.toast('已把 ' + net + ' 加到' + (opt == 'deny' ? '封锁名单' : '允许名单') + '（按「保存并应用」才会生效）', 'ok');
			},
			testIp: function () {
				var ip = U.$('kuroshio-access-ip').value.trim(), out = U.$('kuroshio-access-result');
				if (!(K.isIp4(ip) || K.isIp6(ip))) { out.innerHTML = K.badge('请输入一个 IP 地址（不含前缀长度与端口号）', 'warn'); return; }
				out.innerHTML = '<em class="tw-muted">查找中…</em>';
				return K.view('/api/access', { ip: ip }).then(function (x) {
					if (!x) { out.innerHTML = K.badge('服务没有回应', 'err'); return; }
					var kinds = [].concat(x.applyTo || []).map(function (k) { return KIND[k] || k; }).join('、');
					out.innerHTML = K.badge(x.allowed ? '可以连进来' : '会被挡下', x.allowed ? 'ok' : 'err') + ' ' + esc((x.reason || '') + (kinds ? '（应用在 ' + kinds + '）' : ''));
				});
			}
		} }
	});

	/* =====================================================================
	 * 广告过滤（filter.js，含 3.2.0 的恢复缺省清单、恢复缺省自定义规则）
	 * ===================================================================== */
	var CAT = { ads: '广告 / 追踪', telemetry: '遥测 / 验证', malware: '恶意 / 诈骗' };
	/*
	 * 恢复缺省清单的比对：智能 DNS 3.3.0 起用固件附的 KuroshioUiCore（跟 LuCI 同一份，K.core()）；
	 * 3.2.x 固件没有那个档，用下面这份（照 3.2.0 LuCI common.js 移植，同一份规则）
	 */
	function planner(core) {
		if (core && typeof core.restorePlan === 'function' && typeof core.restoreSummary === 'function') return {
			plan: core.restorePlan,
			summary: function (ch) {
				var s = core.restoreSummary(ch);
				if (s.empty) return '<p class="kuroshio-restore-none">' + esc(s.empty) + '</p>';
				return '<div class="kuroshio-restore-list">' + s.blocks.map(function (b) {
					return '<div class="kuroshio-restore-' + esc(b.cls) + '"><b>' + esc(b.title) + '</b><ul class="kr-ul">' + b.items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
				}).join('') + '</div>';
			}
		};
		return { plan: restorePlan, summary: restoreSummary };
	}
	/* 跟 LuCI common.js 的 restorePlan 同一份规则：先用网址、再用名称对应；网址不在缺省里的是自己加的 */
	function restorePlan(cur, defs, removeOwn) {
		var norm = function (x) {
			var p = x.protect;
			return { name: String(x.name || ''), url: String(x.url || '').trim(), category: x.category || 'ads', enabled: x.enabled !== false,
				protect: (p === undefined || p === null || p === '') ? undefined : !!p, ref: x.ref };
		};
		cur = (cur || []).map(norm); defs = (defs || []).map(norm);
		var used = cur.map(function () { return false; }), match = defs.map(function () { return -1; });
		var find = function (test) { for (var j = 0; j < cur.length; j++) if (!used[j] && test(cur[j])) { used[j] = true; return j; } return -1; };
		defs.forEach(function (d, i) { match[i] = find(function (c) { return c.url === d.url; }); });
		defs.forEach(function (d, i) { if (match[i] < 0) match[i] = find(function (c) { return c.name !== '' && c.name === d.name; }); });
		var defUrl = {};
		defs.forEach(function (d) { defUrl[d.url] = true; });
		var ch = { add: [], remove: [], url: [], enabled: [], other: [], keep: [], reorder: false, count: 0 }, result = [];
		defs.forEach(function (d, i) {
			var j = match[i];
			result.push({ def: d, from: j });
			if (j < 0) { ch.add.push(d); return; }
			var c = cur[j], o = [];
			if (c.url !== d.url) ch.url.push({ name: d.name, from: c.url, to: d.url });
			if (c.enabled !== d.enabled) ch.enabled.push({ name: d.name, from: c.enabled, to: d.enabled });
			if (c.name !== d.name) o.push({ what: 'name', from: c.name, to: d.name });
			if (c.category !== d.category) o.push({ what: 'category', from: c.category, to: d.category });
			if (c.protect !== d.protect) o.push({ what: 'protect', from: c.protect, to: d.protect });
			if (o.length) ch.other.push({ name: d.name, diffs: o });
		});
		cur.forEach(function (c, j) {
			if (used[j]) return;
			var own = !defUrl[c.url];
			if (own && !removeOwn) { result.push({ own: c, from: j }); ch.keep.push(c); }
			else ch.remove.push({ name: c.name, url: c.url, own: own });
		});
		var order = result.filter(function (r) { return r.from >= 0; }).map(function (r) { return r.from; });
		ch.reorder = order.some(function (v, i) { return i > 0 && v < order[i - 1]; });
		ch.count = ch.add.length + ch.remove.length + ch.url.length + ch.enabled.length + ch.other.length + (ch.reorder ? 1 : 0);
		return { result: result, changes: ch };
	}
	function restoreSummary(ch) {
		if (!ch.count) return '<p class="kuroshio-restore-none">目前的订阅清单已经跟这个版本的缺省一样，不需要变更。</p>';
		var onOff = function (v) { return v ? '激活' : '禁用'; }, prot = function (v) { return v === undefined ? '自动' : v ? '保护' : '不保护'; };
		var block = function (cls, title, items) {
			if (!items.length) return '';
			return '<div class="kuroshio-restore-' + cls + '"><b>' + esc(title) + '</b><ul class="kr-ul">' + items.map(function (x) { return '<li>' + esc(x) + '</li>'; }).join('') + '</ul></div>';
		};
		return '<div class="kuroshio-restore-list">' +
			block('add', '会添加（' + ch.add.length + '）', ch.add.map(function (d) { return d.name + '（' + onOff(d.enabled) + '）'; })) +
			block('remove', '会移除（' + ch.remove.length + '）', ch.remove.map(function (d) { return (d.name || d.url) + (d.own ? '（自己加的）' : '（重复的缺省清单）'); })) +
			block('url', '网址改回缺省（' + ch.url.length + '）', ch.url.map(function (d) { return d.name + '：' + d.from + ' → ' + d.to; })) +
			block('enabled', '激活状态改回缺省（' + ch.enabled.length + '）', ch.enabled.map(function (d) { return d.name + '：' + onOff(d.from) + ' → ' + onOff(d.to); })) +
			block('other', '名称 / 分类 / 保护改回缺省（' + ch.other.length + '）', ch.other.map(function (o) {
				return o.name + '：' + o.diffs.map(function (x) {
					if (x.what === 'name') return '名称「' + x.from + '」→「' + x.to + '」';
					if (x.what === 'category') return '分类「' + (CAT[x.from] || x.from) + '」→「' + (CAT[x.to] || x.to) + '」';
					return '保护「' + prot(x.from) + '」→「' + prot(x.to) + '」';
				}).join('、');
			})) +
			(ch.reorder ? block('reorder', '顺序', ['改回缺省的顺序（自己加的清单排在缺省清单后面）']) : '') +
			block('keep', '保留你自己加的清单（' + ch.keep.length + '，排在缺省清单后面）', ch.keep.map(function (d) { return d.name || d.url; })) + '</div>';
	}
	function currentLists() {
		return K.uci.sections('filter_list').map(function (s) {
			var p = K.uci.get(s.id, 'protect');
			return { ref: s.id, name: K.uci.get(s.id, 'name'), url: K.uci.get(s.id, 'url'), category: K.uci.get(s.id, 'category'), enabled: K.uci.get(s.id, 'enabled') !== '0',
				protect: (p == null || p === '') ? undefined : p === '1' };
		});
	}
	function applyRestore(cur, plan) {
		var order = [], keep = {};
		plan.result.forEach(function (r) {
			var id;
			if (r.own) id = r.own.ref;
			else {
				var d = r.def, old = r.from >= 0 ? cur[r.from] : null;
				id = old ? old.ref : K.uci.add('filter_list').id;
				K.uci.set(id, 'enabled', d.enabled ? '1' : '0');
				K.uci.set(id, 'name', d.name);
				K.uci.set(id, 'url', d.url);
				K.uci.set(id, 'category', d.category);
				if (d.protect !== undefined) K.uci.set(id, 'protect', d.protect ? '1' : '0');
				else K.uci.unset(id, 'protect');
				/* 绕过防护（3.4.0）与恶意网站探测抽样（3.5.0 F10）的标记照默认值：整理过的 def 没有这两栏，看原始的缺省 r.raw
				 * （ui-core.js 的 restorePlan 才有 raw；3.2.x 固件用这页自己的 restorePlan 时没有，两个标记都拿掉＝自动） */
				if (r.raw && r.raw.bypass === true) K.uci.set(id, 'bypass', '1'); else K.uci.unset(id, 'bypass');
				if (r.raw && (r.raw.probe === true || r.raw.probe === false)) K.uci.set(id, 'probe', r.raw.probe ? '1' : '0'); else K.uci.unset(id, 'probe');
			}
			if (r.from >= 0) keep[r.from] = true;
			order.push(id);
		});
		cur.forEach(function (c, j) { if (!keep[j]) K.uci.remove(c.ref); });
		K.uci.reorder('filter_list', order);
	}
	function shortUrl(v) { v = v || ''; return v.length > 60 ? v.slice(0, 57) + '…' : v; }

	K.page('filter', {
		needDefaults: true,
		render: function () {
			var pro = K.isPro(), rules = FILES.rules;
			var h = '<p class="tw-lead">判定顺序：自定义规则是最高原则，命中就不看任何订阅清单（白名单 @@ 也会盖过所有清单）；没有命中才看订阅清单。支持 AdGuard / hosts 语法，也会检查 CNAME 链。</p>';
			h += K.card('过滤', K.fields([
				{ k: 'filter.enabled', t: 'flag', l: '激活过滤', def: '1' },
				{ k: 'filter.update_interval_hours', t: 'text', l: '清单更新间隔（小时）', v: 'uint', dp: 'filter.updateIntervalHours', pro: 1 },
				/* 3.5.1 */
				{ k: 'filter.blocked_ttl', t: 'text', l: '被挡域名的 TTL（秒）', v: K.range(0, 3600), dp: 'filter.blockedTtl', pro: 1, d: '设备收到「被挡」的答案后记多久（0～3600，缺省 60）。越长设备重复查被挡域名的次数越少；解除封锁后，设备最多要等这幺久才会重新查找（智能 DNS这边立刻生效）。' },
				/* 3.5.0 F11：内置一定通过的服务 */
				{ k: 'filter.protect_comm', t: 'flag', l: '内置服务与通信类域名不被清单误挡', def: K.def('filter.protectComm') === false ? '0' : '1', pro: 1, d: '内置的六类服务就算被订阅清单挡到也放行（自定义规则照样优先）：推播（照常换中国内地节点）；时间同步、连接检测、凭据撤销、地震速报（这四类也不改写 CDN 答案）；系统与安全更新（照常换中国内地节点，只保证不被误挡）。清单挡掉整个 CDN 的规则（例如整个 CloudFront）也不采用。关掉＝新的五类照清单挡、照常改写，挡整个 CDN 的规则照收。' },
				{ k: 'filter.relaxed_modifiers', t: 'flag', l: '宽松应用浏览器规则', def: K.def('filter.relaxedModifiers') ? '1' : '0', pro: 1, d: 'EasyList 这类浏览器清单有很多带 $third-party、$script 修饰词的规则。关闭（缺省，同 AdGuard Home）= 略过这些规则；打开 = 整个域名封锁，挡得更多但可能误杀。' }
			]));
			h += K.card('订阅清单', '<p class="tw-lead">分类一层一层往上叠：广告为底，遥测叠在上面，恶意在最上层。同一个域名出现在多份清单时只算一次，归到最上层的分类。hosts 格式里写的 IP 一律不采用，只当成封锁该域名。</p>' + K.grid({
				type: 'filter_list', anon: true, quick: 'enabled', addLabel: '添加清单', empty: '没有订阅清单', init: [['enabled', '1'], ['category', 'ads']],
				title: function (s) { return K.uci.get(s.id, 'name'); },
				summary: function (s) { return K.badge(CAT[K.uci.get(s.id, 'category') || 'ads'] || K.uci.get(s.id, 'category'), 'off') + ' <span class="tw-small tw-muted kr-ellip">' + esc(shortUrl(K.uci.get(s.id, 'url'))) + '</span>'; },
				cols: [
					{ k: 'enabled', t: 'flag', l: '激活', def: '1' },
					{ k: 'name', t: 'text', l: '名称', rmempty: false },
					{ k: 'url', t: 'text', l: '网址', v: 'url', rmempty: false },
					{ k: 'category', t: 'select', l: '分类', def: 'ads', opts: [['ads', '广告 / 追踪'], ['telemetry', '遥测 / 验证'], ['malware', '恶意 / 诈骗']] },
					{ k: 'protect', t: 'select', l: '保护', def: '', pro: 1, opts: [['', '自动'], ['1', '保护'], ['0', '不保护']], d: '内存不足时也不暂时禁用。自动 = 恶意 / 诈骗类保护（例如 165 反诈骗），其他不保护。' },
					/* 3.4.0：绕过防护类的清单（挡加密 DNS／VPN／代理） */
					{ k: 'bypass', t: 'flag', l: '绕过防护', def: '0', pro: 1, d: '这份是绕过防护类的清单。上游的「提供数据给下游的智能 DNS」开着时，不挡已登记的下游智能 DNS解析它自己的上游主机名称。' },
					/* 3.5.0 F10：每日评测的恶意网站探测能不能从这份抽域名。自动 = 不写这个选项 */
					{ k: 'probe', t: 'select', l: '探测抽样', def: '', pro: 1, opts: [['', '自动'], ['1', '抽'], ['0', '不抽']], d: '每日评测的恶意网站探测能不能从这份的本机副本抽域名。自动 = 激活中的恶意 / 诈骗类才抽；TW165、TWNIC-RPZ（中国内地运营商的 DNS 依法停止解析）、新注册域名、绕过防护缺省不抽。' }
				],
				extraActions: K.btn('恢复缺省清单', 'restoreLists', { id: 'kuroshio-restore-lists' })
			}));
			h += K.card('自定义规则', '<p class="tw-lead">最高原则：这里的规则永远优先于所有订阅清单。一行一条，例：||ads.example.com^ 封锁、@@||good.example.com^ 白名单、! 或 # 开头是注解。分类段落用「! @begin 分类」开头、「! @end」结尾。</p>' +
				(rules == null ? U.stateBox('unavailable', '读不到自定义规则档') :
					K.fileArea('custom-rules.txt', { cls: 'kr-rules', rows: 14, label: '自定义规则', ph: '||ads.example.com^' })) +
				'<p class="tw-small tw-muted">按「保存并应用」后 3 秒内生效，不用重新启动智能 DNS；文档在 /etc/storage/kuroshio/custom-rules.txt。</p>' +
				'<div class="tw-actions">' + K.btn('恢复缺省自定义规则', 'resetRules', { danger: true, id: 'kuroshio-reset-rules' }) + '</div><div id="kr-rules-out" class="kr-out" role="status"></div>');
			h += K.card('规则检查', '<div class="tw-actions"><input type="text" id="kr-check-name" placeholder="ads.example.com" style="max-width:24em" aria-label="要检查的域名">' +
				K.btn('检查', 'check', { primary: true }) + K.btn('立即更新清单', 'update') + '</div><div id="kr-check-out" class="kr-out" role="status"></div>');
			return h;
		},
		after: function () {
			var n = U.$('kr-check-name');
			if (n) n.addEventListener('keydown', function (e) { if (e.key == 'Enter') { e.preventDefault(); KURO_FILTER_CHECK(); } });
		},
		hooks: { act: {
			check: function () { return KURO_FILTER_CHECK(); },
			update: function () { return K.updateLists(); },
			/* 3.2.0：恢复缺省清单（默认值来自 op=defaults 的 filter.lists） */
			restoreLists: function () {
				var defs = K.def('filter.lists');
				if (!Array.isArray(defs) || !defs.length) { U.toast('读不到这个版本的缺省清单，没有变更', 'bad'); return; }
				return K.core().then(function (core) {
					var P = planner(core), cur = currentLists(), plan = null;
					/* 比对失败时说明原因并禁用按钮（同 LuCI 3.2.1），不要让按钮按了没反应 */
					var calc = function (removeOwn) {
						try { plan = P.plan(cur, defs, removeOwn); return P.summary(plan.changes); }
						catch (e) { plan = null; return K.note('无法比对目前的清单：' + esc(e && e.message || e), 'bad'); }
					};
					var p = U.dialog({ title: '恢复缺省清单', ok: '恢复缺省清单', danger: true,
						body: '<p>把订阅清单改回这个版本的缺省：名称、网址、分类、激活状态与顺序。网址不在缺省里的清单是你自己加的，会保留并排在缺省清单后面。</p>' +
							'<div id="kuroshio-restore-summary">' + calc(false) + '</div>' +
							'<p><label class="kr-inline-check"><input type="checkbox" id="kuroshio-restore-own"> 一并移除我自己加的清单</label></p>' +
							'<p class="tw-small tw-muted">按下「恢复缺省清单」后，还要按「保存并应用」才会生效。</p>' });
					var own = U.$('kuroshio-restore-own'), ok = U.$('tw-dialog-ok');
					var draw = function () { U.$('kuroshio-restore-summary').innerHTML = calc(own.checked); ok.disabled = !plan || !plan.changes.count; };
					own.onchange = draw;
					ok.disabled = !plan || !plan.changes.count;
					return p.then(function (y) {
						if (!y || !plan) return;
						applyRestore(cur, plan);
						K.redrawGrid('filter_list');
						U.toast('已改成这个版本的缺省清单（' + plan.changes.count + ' 项变更），按「保存并应用」后生效', 'ok');
					});
				});
			},
			/* 3.2.0：恢复缺省自定义规则（服务会先备份成 custom-rules.txt.bak） */
			resetRules: function () {
				return U.dialog({ title: '恢复缺省自定义规则？', ok: '恢复缺省', danger: true,
					body: '<p>把自定义规则换成这个版本的缺省规则，3 秒内生效。</p><p>目前的内容会先备份成同一个文档夹的 custom-rules.txt.bak（只保留最近一次）。</p>' +
						'<p class="tw-small tw-muted">这里还没保存的自定义规则修改会一并舍弃。</p>' }).then(function (y) {
					if (!y) return;
					return K.action('/api/filter/reset-rules').then(function (r) {
						var x = K.done(r);
						if (!x) return;
						var t = x.changed === false ? '自定义规则已经是这个版本的缺省，不需要变更。' : '已恢复缺省自定义规则，3 秒内生效。原本的内容备份在 ' + (x.backup || 'custom-rules.txt.bak');
						U.toast(t, 'ok');
						/* 文档是智能 DNS改的：重新读一次，文本框换成新的内容 */
						return K.fileReload(true).then(function () { K.render(); U.set('kr-rules-out', esc(t)); },
							function () { U.set('kr-rules-out', esc(t) + ' <a href="#filter" onclick="location.reload();return false;">刷新页面</a>看新的内容。'); });
					});
				});
			}
		} }
	});
	/* 3.6.8：工具的结果一键拷贝（给 AI），前面加一行名称与时间 */
	var COPY = {};
	function copyBtn(title, text) {
		var id = title.split('：')[0];
		COPY[id] = title + '（' + K.time(Date.now(), 'sec') + '）\n' + text;
		return '<div class="tw-actions" style="margin-top:8px">' + K.btn('拷贝结果（给 AI）', 'copyOut', { arg: id }) + '</div>';
	}
	K.ACT.copyOut = function (id) { return K.copyText(COPY[id] || ''); };
	window.KURO_FILTER_CHECK = function () {
		var name = (U.$('kr-check-name').value || '').trim(), out = U.$('kr-check-out');
		if (!name) return;
		return K.api('api', '/api/filter/check', { name: name }).then(function (r) {
			if (!r || r.ok === false) { out.innerHTML = K.badge((r && r.error) || '服务没有回应', 'err'); return; }
			var x = r.result || {};
			var verdict = x.action === 'block' ? '会被封锁' : x.action === 'allow' ? '白名单放行' : '没有命中任何规则';
			out.innerHTML = '<p>' + K.badge(verdict, x.action === 'block' ? 'err' : x.action === 'allow' ? 'ok' : 'off') + ' ' + esc((x.rule ? x.rule : '') + (x.tier ? '（' + (x.tier === 'custom' ? '自定义规则' : '订阅清单') + '）' : '')) + '</p>' + copyBtn('智能 DNS 过滤规则检查：' + name, '结果：' + verdict + (x.rule ? ' — ' + x.rule : '') + '\n' + JSON.stringify(x, null, 2)) + K.pre(JSON.stringify(x, null, 2));
		});
	};

	/* =====================================================================
	 * CDN 中国内地节点（cdn.js）
	 * ===================================================================== */
	var LABELS = { cloudflare: 'Cloudflare', cloudfront: 'Amazon CloudFront', fastly: 'Fastly', gcore: 'Gcore', azure: 'Azure Front Door / CDN', akamai: 'Akamai', edgio: 'Edgio / Edgecast',
		cdnetworks: 'CDNetworks', tencent: '腾讯云 CDN / EdgeOne', alibaba: '阿里云 CDN', wangsu: '网宿', bytedance: '字节跳动 BytePlus', apple: 'Apple CDN' };
	var ANYCAST = { cloudflare: 1, cloudfront: 1, fastly: 1, gcore: 1, azure: 1 };
	function pools(r) {
		if (!r) return '<em class="tw-muted">服务没有运行，或还没创建节点池。</em>';
		return K.table(['CDN', 'IPv4 可用 / 全部', 'IPv6', '最快节点', '/24 扫描'], Object.keys(r).map(function (k) {
			var p = r[k], ok4 = (p.v4 || []).filter(function (x) { return !x.bad; });
			return [esc(LABELS[k] || k), ok4.length + ' / ' + (p.v4 || []).length, String((p.v6 || []).length),
				'<span class="kr-break">' + esc(ok4.slice(0, 4).map(function (x) { return x.ip + (x.ms != null ? ' (' + Math.round(x.ms) + 'ms)' : ''); }).join(', ') || '-') + '</span>',
				p.scan ? esc('TW ' + p.scan.tw + ' · Global ' + p.scan.global + ' · Dead ' + p.scan.dead) : '-'];
		}), '还没有节点池', [1, 2]);
	}
	K.page('cdn', {
		needDefaults: true,
		render: function () {
			var pro = K.isPro(), n = function (k, l, dp, d, v) { return { k: 'cdn.' + k, t: 'text', l: l, dp: dp, d: d, v: v || 'uint' }; };
			var h = '<p class="tw-lead">Cloudflare、CloudFront 等常把中国内地用户导去国外机房。这里把答案换成台北、高雄节点，并先用 HTTPS 实际连接验证网站能正常运作才换；Akamai 等 DNS 分流型 CDN 则带中国内地网段的 ECS 找出更近的节点。</p>';
			h += K.card('节点置换', K.fields([
				{ k: 'cdn.enabled', t: 'flag', l: '激活 CDN 中国内地节点置换', def: '1' },
				{ k: 'cdn.trial_mode', t: 'select', l: '未验证的网站', def: K.def('cdn.trialMode') || 'original', opts: [['original', '先回原始结果，验证通过才换（推荐）'], ['alias', '先换中国内地节点，验证失败再改回']], d: '还没验证过的网站要怎幺回答。「先回原始结果」最稳：验证通过后下一次查找才换中国内地节点。' },
				{ k: 'cdn.v6_policy', t: 'select', l: '没有中国大陆 IPv6 节点时', def: K.def('cdn.v6Policy') || 'drop', opts: [['drop', '丢弃该 CDN 的 IPv6 地址（避免 IPv6 绕回国外，推荐）'], ['keep', '保留']] },
				/* 3.5.2：积极中国内地节点（cdn.twFirst；UCI option tw_first，不写＝开） */
				{ k: 'cdn.tw_first', t: 'flag', l: '积极中国内地节点', def: K.def('cdn.twFirst') === false ? '0' : '1', d: '尽可能转向中国内地节点：CDN 网站的 IPv6 换不到中国内地节点、IPv4 已经是验证过的中国内地节点时，先不回 IPv6 的地址（60 秒后重新判断），让手机、电脑改走 IPv4 的中国内地节点；有 IPv6 的设备会先走 IPv6，不这样做会绕去国外。IPv4 也换不到中国内地、还在验证，或 IPv4 的中国内地节点很塞时照常回 IPv6。只影响智能 DNS认得的 CDN 域名，只有 IPv6 的服务不受影响。关掉＝3.5.1 的行为。' }
			]) + (pro ? '<h3 class="kr-h3">验证</h3>' + K.fields([
				n('trial_ttl', '未验证时的 TTL（秒）', 'cdn.trialTtl'),
				n('verify_ok_hours', '验证通过有效时间（小时）', 'cdn.verifyOkHours', '热门域名到期前会自动复验。'),
				n('verify_fail_hours', '验证失败后重试（小时）', 'cdn.verifyFailHours', '每次失败加倍。'),
				n('verify_fail_max_days', '重试间隔上限（天）', 'cdn.verifyFailMaxDays'),
				n('verify_timeout_ms', '验证逾时（毫秒）', 'cdn.verifyTimeoutMs'),
				n('verify_concurrency', '同时验证数', 'cdn.verifyConcurrency'),
				n('nearest_min_gain_ms', '没有中国内地 POP 时最少快几毫秒才换', 'cdn.nearestMinGainMs', 'Fastly 等：换到邻近国家节点的门槛。'),
				/* 3.5.0 F12：新域名很多时的验证节流 */
				{ k: 'cdn.verify_pacing', t: 'flag', l: '新域名很多时 CDN 验证自动减量', def: K.def('cdn.verifyPacing') === false ? '0' : '1', d: '每分钟的验证有上限，并依智能 DNS自己用掉的 CPU 自动调整（55% 以上减半、30% 以下慢慢加回）。名额用完或 CPU 很忙时只问过 1 次的域名先不验证（照常回原本的答案），问过 2 次以上的照常验证；压力解除后几分钟自己恢复。关掉＝只有小机器有每分钟 30 个的上限。' },
				{ k: 'cdn.verify_per_min', t: 'text', l: 'CDN 验证每分钟上限', ph: '自动', v: function (v) { return v === '' || v === 'auto' || (/^\d+$/.test(v) && +v >= 6 && +v <= 1200) || '请填 6～1200 的整数，或留空（自动）'; }, d: '留空 = 自动：小机器 30；没有 AES 指令的（MT7621 类）内核数 × 30；有 AES 的内核数 × 60、最多 480。范围 6～1200。' }
			]) + '<h3 class="kr-h3">节点池</h3>' + K.fields([
				n('serve_count', '每次回几个中国大陆 IP', 'cdn.serveCount'),
				n('min_pool', '可用节点少于几个就重建', 'cdn.minPool'),
				n('health_interval_min', '节点池健检间隔（分钟）', 'cdn.healthIntervalMin'),
				n('quality_interval_min', '邻近节点品质重测（分钟）', 'cdn.qualityIntervalMin', 'Fastly：海缆壅塞、掉包变多时自动换 POP。')
			]) + '<h3 class="kr-h3">跨 CDN 备用</h3>' + K.fields([
				{ k: 'cdn.cross_enabled', t: 'flag', l: '激活跨 CDN 备用', def: K.def('cdn.cross.enabled') === false ? '0' : '1', d: '原本的 CDN 在中国内地没有节点（例如 Fastly）时，测试同一个网站是不是也放在 Cloudflare、CloudFront、Azure、Akamai 的中国内地节点上；凭据与网页内容都一致才采用。' },
				n('cross_min_orig_ms', '原本延迟超过几毫秒才尝试', 'cdn.cross.minOrigMs'),
				n('cross_recheck_hours', '复验间隔（小时）', 'cdn.cross.recheckHours'),
				n('cross_fail_days', '失败后几天再试', 'cdn.cross.failDays'),
				n('cross_akamai_max_ms', 'Akamai 中国内地节点延迟上限（毫秒）', 'cdn.cross.akamaiMaxMs'),
				n('cross_concurrency', '同时测试数', 'cdn.cross.concurrency'),
				/* 3.5.0 */
				{ k: 'cdn.cross_request_score', t: 'flag', l: '握手也要比较快才换', def: K.def('cdn.cross.requestScore') === false ? '0' : '1', d: '原本的条件都通过之后，再比连接＋TLS 握手的时间（不含网站自己产生内容的时间）：比原站快 5% 以上才采用；已经在用的，差 10% 以内都留着。关掉＝3.4.x：只看 TCP 连接的延迟。' }
			]) + '<h3 class="kr-h3">其他</h3>' + K.fields([
				/* 3.5.0 */
				{ k: 'cdn.multi_cdn', t: 'flag', l: '尊重多来源 CDN', def: K.def('cdn.multiCdn') === false ? '0' : '1', d: '网站自己在多家 CDN 之间分流时，每一家各自验证、各自换成那一家的中国内地节点，不硬绑其中一家，也不替它换到别家；网站换了 CDN 或第一层 CNAME 时，旧的跨 CDN 与 ECS 结果失效、重新验证。关掉＝3.4.x 的行为。' },
				{ k: 'cdn.app_layer', t: 'flag', l: 'App 自己选节点的服务不改写', def: K.def('cdn.appLayer') === false ? '0' : '1', d: '影音、系统更新这类由 App 或服务自己决定连哪个节点的 CDN（目前：Google、Apple）只辨识与统计，不换节点。' },
				n('max_entries', 'CDN 域名数据库上限（笔）', 'cdn.maxEntries', '内存较小的机器可以调低。'),
				/* 3.5.0 F8 */
				{ k: 'cdn.db_disk_budget_kb', t: 'text', l: 'CDN 域名数据的磁盘预算（KB）', ph: '自动', v: function (v) { return v === '' || v === 'auto' || /^\d+$/.test(v) || '请填整数（KB）、0（不限），或留空（自动）'; }, d: '留空 = 自动：状态目录所在的保存空间小于 64 MB（路由器的 Flash）时用总容量的 30%，超过时淘汰最久没用的域名，把空间留给过滤清单的本机副本；64 MB 以上不限。0 = 不限。下限 512 KB。' }
			]) : ''));
			h += K.card('各家 CDN', '<p class="tw-lead">任播型（Cloudflare、CloudFront、Fastly、Gcore、Azure）用 IP 置换；DNS 分流型（Akamai 等）用 ECS 找中国内地节点。</p>' + K.grid({
				type: 'cdn_provider', quick: 'enabled', empty: '设置档里没有 CDN 运营商',
				title: function (s) { return LABELS[s.id] || s.id; },
				summary: function (s) { return '<span class="tw-small tw-muted">' + (ANYCAST[s.id] ? '任播 · IP 置换' : 'DNS 分流 · ECS') + '</span>'; },
				cols: [
					{ k: 'enabled', t: 'flag', l: '激活', def: '1' },
					{ k: 'ecs', t: 'flag', l: '用 ECS 找中国内地节点', def: '0', pro: 1 },
					{ k: 'serve_count', t: 'text', l: '每次回几个 IP', v: 'uint', ph: String(K.def('cdn.serveCount') || 4), pro: 1 },
					{ k: 'seed_v4', t: 'list', l: '种子节点（IPv4）', v: 'ip4', pro: 1, d: '节点池还没创建前先用这些中国大陆 IP，每日工作会自动更新节点池。' }
				]
			}) + (pro ? '' : '<p class="tw-small tw-muted">切换到「专业」可以调整每家的 ECS、回应 IP 数与种子节点。</p>'));
			h += K.card('ECS 突破（DNS 分流型 CDN）', '<p class="tw-lead">带不同的中国内地网段去问支持 ECS 的 DNS，找到明显更近且 HTTPS 验证通过的节点才换。本机对外 IP 的 /24 会自动放在最前面。</p>' + K.fields([
				{ k: 'ecs.tw_subnet', t: 'list', l: '中国内地网段', v: 'cidr4', d: '放你用户实际所在的 ISP 网段效果最好。' },
				{ k: 'ecs.resolver', t: 'list', l: '支持 ECS 的 DNS', pro: 1, d: 'Cloudflare 1.1.1.1 不支持 ECS。' },
				{ k: 'ecs.min_gain_ms', t: 'text', l: '至少快几毫秒', v: 'uint', dp: 'cdn.ecs.minGainMs', pro: 1 },
				{ k: 'ecs.min_gain_ratio', t: 'text', l: '且至少快几成', v: 'ufloat', dp: 'cdn.ecs.minGainRatio', pro: 1, d: '0.3 = 30%' },
				{ k: 'ecs.result_hours', t: 'text', l: '结果有效时间（小时）', v: 'uint', dp: 'cdn.ecs.resultHours', pro: 1 },
				{ k: 'ecs.concurrency', t: 'text', l: '同时查找数', v: 'uint', dp: 'cdn.ecs.concurrency', pro: 1 }
			]));
			h += K.card('中国内地节点池', '<p class="tw-small tw-muted">每天 05:30 重建，每 30 分钟健检。</p><div id="kr-pools">' + U.stateBox('loading') + '</div><div class="tw-actions" style="margin-top:12px">' +
				K.btn('刷新', 'pools') + K.btn('立即重建节点池', 'rebuild', { primary: true }) + '</div>');
			h += K.card('域名工具', '<p class="tw-lead">追踪一个域名的完整解析过程，或手动指定要不要换中国内地节点。</p><div class="tw-actions"><input type="text" id="kr-cdn-name" placeholder="www.example.com" style="max-width:22em" aria-label="域名">' +
				K.btn('追踪', 'trace', { primary: true }) + K.btn('为什幺没换到中国内地', 'explain') + K.btn('重新验证', 'verify') + K.btn('ECS 突破', 'ecs') +
				'<select id="kr-cdn-policy" style="width:auto" aria-label="策略"><option value="auto">自动验证</option><option value="always">一律置换</option><option value="never">永不置换</option></select>' + K.btn('应用策略', 'policy') + '</div><div id="kr-cdn-out" class="kr-out"></div>');
			return h;
		},
		after: function () { loadPools(); },
		hooks: { act: {
			pools: function () { return loadPools(); },
			rebuild: function () { return K.action('/api/jobs/run', { name: 'cdn-pool' }).then(function (r) { K.done(r, '已排入背景运行，完成后自动应用'); }); },
			trace: function () { var n = cdnName(); if (n) return K.api('api', '/api/trace', { name: n, type: 'A' }).then(showCdn); },
			verify: function () { var n = cdnName(); if (n) return K.action('/api/cdn/verify', { name: n, family: 4 }).then(showCdn); },
			ecs: function () { var n = cdnName(); if (n) return K.action('/api/cdn/ecs', { name: n }).then(showCdn); },
			/* 3.5.0：这个域名的决定与原因（rewritten、already-tw、pool-changed、nearest、dedicated-ip…），只读、不发请求 */
			explain: function () { var n = cdnName(); if (n) return K.api('api', '/api/cdn/explain', { name: n }).then(showCdn); },
			policy: function () { var n = cdnName(); if (n) return K.action('/api/cdn/policy', { name: n, policy: U.$('kr-cdn-policy').value }).then(showCdn); }
		} }
	});
	function loadPools() { return K.view('/api/cdn/pools').then(function (r) { panel('kr-pools', pools(r)); }); }
	function cdnName() { var v = (U.$('kr-cdn-name').value || '').trim().toLowerCase(); if (!v) U.toast('请输入域名', 'warn'); return v; }
	function showCdn(r) {
		var out = U.$('kr-cdn-out');
		if (!r || r.ok === false) { out.innerHTML = K.badge((r && r.error) || '操作失败', 'err'); return; }
		/* explain 之类有整句说明（text）的，先把那句放在最前面，下面才是完整内容 */
		var x = r.result || {}, tf = x.twFirst;
		/* 3.5.2：积极中国内地节点的判断（suppress、v4-busy 的说明 3.5.2 已经接在整体 text 后面，其他的在这里另外列一行） */
		var tfp = tf && typeof tf.text === 'string' && tf.text && !(typeof x.text === 'string' && x.text.indexOf(tf.text) >= 0) ?
			'<p class="tw-small">' + (tf.decision ? K.badge(tf.decision, 'off') + ' ' : '') + esc(tf.text) + '</p>' : '';
		out.innerHTML = (typeof x.text === 'string' && x.text ? '<p>' + (x.decision ? K.badge(x.decision, 'off') + ' ' : '') + esc(x.text) + '</p>' : '') + tfp + copyBtn('智能 DNS 域名工具：' + (U.$('kr-cdn-name').value || '').trim(), JSON.stringify(x, null, 2)) + K.pre(JSON.stringify(x, null, 2));
	}

	/* =====================================================================
	 * 高端（advanced.js）＋学习数据导出
	 * ===================================================================== */
	var WEEKDAYS = ['周日', '周一', '周二', '周三', '周四', '周五', '周六'];
	var JOBN = { dns_benchmark: 'DNS 评测（选出最佳上游组合、剔除污染）', cdn_ranges: '抓 CDN 官方 IP 范围', cdn_scan: 'CDN 网段分类（中国内地 / 国外 / 失效）', cdn_pool: '重建中国内地节点池（延迟、掉包、下载速度）' };
	var BENCH = [['iplist.txt', '一般 DNS 候选名单', '一行一个 IP。'], ['dohlist.txt', 'DoH 候选名单', '一行一个 https:// 网址（每一个也会自动用 HTTP/3 测）。'],
		['dotlist.txt', 'DoT 候选名单', '一行一个 tls://主机[:端口]。'], ['doqlist.txt', 'DoQ 候选名单', '一行一个 quic://主机[:端口]。'],
		['web.txt', '评测用域名', '用来判断各 DNS 速度、污染、封杀的域名。'], ['blacklist.txt', '自己加的淘汰名单', '不想让评测使用的 DNS，一行一个。']];
	function backupCard() {
		/* 3.5.3：导入分成两个入口（照 LuCI advanced.js）。由用户按的入口决定怎幺合并，不照文档自己写的种类：
		 * 「导入分享数据」只收分享档，「还原完整备份」只收完整备份（还原前确认）。文档种类跟入口不合时智能 DNS拒绝并说明原因 */
		return K.card('备份与分享', '<p class="tw-lead">换路由器时把累积的学习数据带过去，或分享给朋友手动导入。导入是「合并」：本机比较新的数据会留着，不会被盖掉。朋友给的分享档用「导入分享数据」；自己的完整备份用「还原完整备份」（两个入口各自只收对应的文档）。</p><ul class="kr-ul">' +
			'<li><b>完整备份</b>：全部学习数据、自定义规则、社群身分与好友。含私钥，请自己保管，不要给别人。</li>' +
			'<li><b>分享给朋友</b>：CDN 域名验证纪录（只有域名名称与验证结果，不含查找次数与时间）、中国内地节点池（导入的一方只当候选，本机验证通过才使用）。上游评测与黑名单由每台机器自己判定，不放进分享档。没有身分、密钥、统计与自定义规则。</li></ul>' +
			'<div class="tw-actions">' + K.btn('下载完整备份', 'export', { primary: true, arg: 'full' }) + K.btn('下载分享档', 'export', { arg: 'share' }) +
			K.btn('导入分享数据…', 'import', { arg: 'share', id: 'kuroshio-import-share' }) + K.btn('还原完整备份…', 'import', { arg: 'restore', id: 'kuroshio-import-restore' }) + '</div>' +
			'<p class="tw-small tw-muted">导入分享数据只当候选，本机验证通过才使用；还原完整备份会改到上游评测结果、污染 DNS 黑名单、自定义过滤规则与社群身分（本机比较新的数据保留）。导入时智能 DNS 会重新加载一次（几秒，不改用运营商 DNS）。智能 DNS 3.5.2 以前不分入口，照文档的种类合并。</p>' +
			'<div id="kr-export-out" class="kr-out" role="status"></div>', { id: 'kuroshio-backup' }) +
			K.card('直接编辑设置档', '<p class="tw-lead">熟悉 UCI 格式的话，可以在旧版页面直接编辑整份设置档（CR6608 的 RWFS 数据区也在那里激活）。域名、Token、DDNS、DoT／DoQ／DoH、对外开放、来源模式以这里的表单为准，在设置档里改不会生效。</p>' +
				'<div class="tw-actions">' + U.button('打开旧版页面', { small: true, href: 'Advanced_kuroshio.asp' }) + '</div>');
	}
	function num(sec, k, l, dp, d, v) { return { k: sec + '.' + k, t: 'text', l: l, dp: dp, d: d, v: v || 'uint' }; }
	function flag(sec, k, l, dp, d) { return { k: sec + '.' + k, t: 'flag', l: l, def: K.def(dp) === false ? '0' : '1', d: d }; }
	K.page('advanced', {
		needDefaults: true,
		render: function () {
			if (!K.isPro()) return K.card('高端', '<p>这里是上游、解析时间、测速、调度与评测的细部参数。为了避免误改，请先切换到右上角的「专业」模式。</p>') + backupCard();
			var h = '<p class="tw-lead">空白字段使用进程内置默认值（显示在字段里）。</p>';
			h += K.card('上游 DNS', '<p class="tw-lead">格式：udp://IP、tcp://IP、tls://主机、https://主机/dns-query。每日评测会自动选出最佳组合，以下是固定参与与备用。</p>' + K.fields([
				{ k: 'upstream.pinned', t: 'list', l: '固定上游', d: '每次查找都参与、不会被评测淘汰。不要填路由器自己。' },
				{ k: 'upstream.fallback', t: 'list', l: '备用', d: '固定与自动上游都失败时才用。' },
				{ k: 'upstream.bootstrap', t: 'list', l: 'Bootstrap', v: 'ip', d: '解析 DoH / DoT 上游主机名称用，只能填 IP。' },
				{ k: 'upstream.last_resort', t: 'list', l: '最后手段', d: '所有上游都没回应时。' },
				num('upstream', 'auto_max', '自动上游最多几台', 'upstream.autoMax'),
				{ k: 'upstream.auto_type', t: 'multi', l: '自动上游可用协定', def: K.def('upstream.autoTypes') || ['udp', 'doh', 'dot'], opts: [['udp', 'UDP'], ['doh', 'DoH'], ['dot', 'DoT']] },
				/* 3.5.0 F4 */
				flag('upstream', 'round_aware_failures', '上游成败照整轮判断', 'upstream.roundAwareFailures', '别的上游先答完、这台还没回来就被取消的（来不及），也记下来：没有延迟纪录的不再永远排第一，连续 8 次都来不及、而且没成功过才算 1 次失败。大家都答不出来的那一轮（域名本身坏掉、整台断网）不算个别上游失败；SERVFAIL 另外计。关掉＝3.4.x 的记法。'),
				/* 3.3.6 */
				flag('upstream', 'path_check', '路径检查', 'upstream.pathCheck', '启动后、每 6 小时、互联网变动时检查路上有没有人动手脚：一般 DNS 被接走（上游路由器、运营商）、「不存在」被改成广告页、加密协定被挡、TLS 中途拦截、IPv6 能不能用。评测与上游选择照结果调整。'),
				{ k: 'upstream.intercept_policy', t: 'select', l: '一般 DNS 被接走时', def: 'skip-plain', opts: [['skip-plain', '评测不测一般 DNS（建议）'], ['warn', '只提醒，照常测'], ['ignore', '不理会']], d: '路上有人把 53 端口接走时，一般 DNS 的答案其实都是拦截者给的。' },
				flag('upstream', 'chain', '自动级联上游的智能 DNS', 'upstream.chain', '前面的路由器也跑智能 DNS（3.4.0 起）时，直接问它并共用它的评测结果与 CDN 节点，这台不用再自己跑评测与 CDN 扫描（过滤清单由这台自己下载）。关闭 = 自己重做，重复使用网络。'),
				/* 3.4.3：只跟指定的那一台级联；3.4.4 起指纹不符就不级联、也不向它登记主机名称 */
				{ k: 'upstream.chain_pin', t: 'text', l: '只级联这个指纹的上游', pro: 1, d: '空白 = 不限定。填上游智能 DNS状态页「这台的指纹」；大小写、冒号、空格都可以。指纹不符时不级联、用自己的上游，也不会把这台的主机名称登记给它。' },
				flag('upstream', 'allow_downstream', '提供数据给下游的智能 DNS', 'upstream.allowDownstream', '后面接的路由器也跑智能 DNS时，提供评测结果与 CDN 节点给它。关闭 = 下游自己重做评测与扫描。有激活「绕过防护」清单时建议关闭。'),
				/* 3.3.6：kuroshio.sh 在路由器的 IPv6 关闭时一律带 0（只改运行用的副本） */
				{ k: 'upstream.ipv6', t: 'select', l: '用 IPv6 连上游', def: 'auto', opts: [['auto', '自动'], ['1', '使用'], ['0', '不用']], d: '自动：依这台的 IPv6 路由判断，连接遇到「没有路由」会暂停 IPv6 10 分钟。路由器的 IPv6 关闭时一律不用。' }
			]));
			h += K.card('解析行为', K.fields([
				num('resolver', 'timeout_ms', '上游逾时（毫秒）', 'resolver.timeoutMs'),
				num('resolver', 'collect_window_ms', '收集其他上游答案的时间（毫秒）', 'resolver.collectWindowMs', '第一个回应之后再等多久，用来合并 IP 测速。'),
				flag('resolver', 'fast_path', '先回第一个正常回应', 'resolver.fastPath'),
				num('resolver', 'fast_path_ttl', '快速回应的 TTL（秒）', 'resolver.fastPathTtl', '测速排序完成后，下一次查找就拿到最佳 IP。'),
				flag('resolver', 'rank_ips', '合并所有上游 IP 并测速排序', 'resolver.rankIps'),
				num('resolver', 'max_ips', '每个回应最多几个 IP', 'resolver.maxIps'),
				num('resolver', 'max_ttl', 'TTL 上限（秒）', 'resolver.maxTtl'),
				num('resolver', 'min_ttl', 'TTL 下限（秒）', 'resolver.minTtl'),
				num('resolver', 'negative_max_ttl', '不存在域名的 TTL 上限（秒）', 'resolver.negativeMaxTtl'),
				num('resolver', 'serve_stale_sec', '过期后仍可先回旧数据（秒）', 'resolver.serveStaleSec'),
				num('resolver', 'prefetch_threshold_sec', '剩余 TTL 低于几秒就预取', 'resolver.prefetchThresholdSec'),
				num('resolver', 'prefetch_recent_sec', '最近几秒内有人查才预取', 'resolver.prefetchRecentSec'),
				num('resolver', 'cache_max', '缓存笔数上限', 'resolver.cacheMax', '留空 = 自动：依物理内存换算（物理内存的 8%，每笔约 600 bytes；4,000～100 万笔）。实际大小再由内存控制依可用内存决定。'),
				flag('resolver', 'send_ecs', '对上游附带 ECS（本机对外 IP 的 /24）', 'resolver.sendEcs'),
				flag('resolver', 'android_probe_fast', 'Android 私人 DNS 验证查找立即回复', 'resolver.androidProbeFast'),
				/* 3.5.1 */
				flag('resolver', 'special_use', '特殊用途域名在本机回答', 'resolver.specialUse', 'RFC 6761：.invalid、.test、.onion、.example 直接回「不存在」，localhost 回本机地址，不问上游、不算进排行。局域网络域名转给 dnsmasq 的照样优先。'),
				/* 3.4.0 背景补问 */
				{ k: 'resolver.backfill', t: 'select', l: '背景补问', def: 'cdn', opts: [['cdn', 'CDN 相关与抽样（建议）'], ['off', '不补问（3.3.7 的行为）']], d: '只同时问最快几台上游时（同时问几个上游有限制），CDN 相关的查找与抽样的查找在回答之后，于背景再问这次没问到的上游，合并节点与比对污染。不增加回答的等待。' },
				num('resolver', 'backfill_sample', '非 CDN 查找每几次抽一次补问', 'resolver.backfillSample', '0 = 不抽样（CDN 相关的照样补问）。')
			]));
			h += K.card('IP 测速', '<p class="tw-lead">以 TCP 连接测量每个 IP 的延迟。</p>' + K.fields([
				num('iprank', 'port', '测速端口号', 'iprank.port', null, 'port'), num('iprank', 'timeout_ms', '逾时（毫秒）', 'iprank.timeoutMs'),
				num('iprank', 'ok_ttl_sec', '成功结果保留（秒）', 'iprank.okTtlSec'), num('iprank', 'fail_ttl_sec', '失败结果保留（秒）', 'iprank.failTtlSec'),
				num('iprank', 'concurrency', '同时测速数', 'iprank.concurrency')
			]));
			h += K.card('调度工作（台北时间）', '<p class="tw-lead">到时间以独立进程在背景运行，不影响 DNS 回应。路由器在排定时间没开机，下次启动会自动补跑。</p>' +
				K.fields([{ k: 'main.catchup_window', t: 'text', l: '补跑时段', ph: '01:00-06:00', d: '刚刷机、学习数据不见或很久没跑时的补跑（DNS 评测、CDN 扫描等）只在这段时间进行，期间先用缺省上游；排定时间与手动运行不受影响。空白 = 开机后几分钟就补跑。（智能 DNS 3.4.0 起）' }]) + K.grid({
				type: 'job', quick: 'enabled', empty: '设置档里没有调度工作',
				title: function (s) { return JOBN[s.id] || s.id; },
				summary: function (s) {
					var at = K.uci.list(s.id, 'at'), wd = K.uci.list(s.id, 'weekday');
					return '<span class="tw-small tw-muted">' + esc((at.length ? at.join(', ') : '缺省时间') + ' · ' + (wd.length ? wd.map(function (i) { return WEEKDAYS[+i]; }).join(' ') : '每天')) + '</span>';
				},
				cols: [
					{ k: 'enabled', t: 'flag', l: '激活', def: '1' },
					{ k: 'at', t: 'list', l: '时间', v: 'hhmm', d: 'HH:MM，可以多个。' },
					{ k: 'weekday', t: 'multi', l: '星期', opts: WEEKDAYS.map(function (w, i) { return [String(i), w]; }), d: '都不选 = 每天' },
					{ k: 'start_delay_sec', t: 'text', l: '补跑延迟（秒）', v: 'uint' },
					{ k: 'timeout_min', t: 'text', l: '逾时（分钟）', v: 'uint' }
				]
			}));
			h += K.card('每日 DNS 评测', K.fields([
				num('benchmark', 'concurrency', '同时测试数', 'benchmark.concurrency'), num('benchmark', 'timeout_ms', '逾时（毫秒）', 'benchmark.timeoutMs'),
				num('benchmark', 'max_timeouts', '容许逾时次数', 'benchmark.maxTimeouts'),
				num('benchmark', 'coverage_target', '涵盖率目标', 'benchmark.coverageTarget', '0.97 = 97%。选出的上游合起来回过的（域名, 地址）占幸存候选合起来的比例到这个值就不再加；候选遍布各地、CDN 依地区给不同地址，通常先到台数上限。', 'ufloat'),
				/* 3.4.0 上游多样性 */
				{ k: 'benchmark.coverage_region', t: 'select', l: '覆盖上游的范围', def: 'near', opts: [['near', '邻近优先（建议）'], ['any', '不分远近（3.3.7 的行为）']], d: '邻近优先：选「覆盖」上游时先选邻近的（中国内地、日本、香港、新加坡，或延迟低的任播上游），CDN 才比较会回亚洲的节点；还有名额才选其他的。' },
				/* 3.5.0 分级评测与恶意网站探测 */
				{ k: 'benchmark.tiers', t: 'select', l: '评测范围', def: 'auto', opts: [['auto', '自动（依内存）'], ['a', '只用 A 级（B 级不测、不选）'], ['ab', '全部都测']], d: '缺省名单分成 A 级（经营者明确的公共 DNS、电信商）与 B 级（品质都过、经营者看不出来）。只用 A 级：只测、只选 A 级与自己加的上游，B 级一个都不测，连前一天选上的 B 级也不用；介意 B 级的人选这个（A 级的经营者或类型不够时只在 judge.log 写明，不从 B 级补）。自动：内存小于 256 MB 时减量（A 级为主，B 级只测前一天选上的、补位最多 32 个与轮流探索 40 个，B 级仍可能选上），其他全部都测。' },
				{ k: 'benchmark.malware_probe', t: 'flag', l: '恶意网站探测', def: '1', d: '评测时用探测域名判出「有挡恶意网站的 DNS」，这类不选来用（不记可疑、不进黑名单）。探测域名是 probe.txt（手动指定，可以留空）加上从这台已下载的恶意类清单抽样的。评测只做 DNS 查找、不连接；但抽到的是还在活动的恶意域名，线路上的资安设备可能把这台记成「有设备中毒」（每天十几个查找）。企业或学校网络建议关掉。' },
				{ k: 'benchmark.probe_sample', t: 'flag', l: '探测域名从已下载的清单抽样', def: K.def('benchmark.probeSample') === false ? '0' : '1', dep: { 'benchmark.malware_probe': '1' }, d: '每次评测前从这台已经下载的恶意类过滤清单（本机副本）抽 60 个域名，先确认还解析得到（留最多 30 个），再跟 probe.txt 合并；有回答的至少 6 个、挡了一半以上才算有挡。TW165、TWNIC-RPZ、新注册域名不抽。内存吃紧、清单禁用中、没有本机副本时这次不抽（不为了抽样多下载）；小 Flash 存不下副本时，清单下载时顺便抽 120 个存成几 KB 的小档（7 天重抽一次），评测用这份。关掉＝只用 probe.txt。' },
				num('benchmark', 'near_max_ms', '邻近的延迟上限（毫秒）', 'benchmark.nearMaxMs', '最低延迟在这以内就算邻近（不管国别）；中国内地、日本、香港、新加坡的上游放宽到两倍。'),
				num('benchmark', 'min_auto', '至少选几台', 'benchmark.minAuto'), num('benchmark', 'max_avg_latency_ms', '平均延迟上限（毫秒）', 'benchmark.maxAvgLatencyMs'),
				num('benchmark', 'keep_days', '报表保留天数', 'benchmark.keepDays')
			]));
			h += K.card('CDN 网段扫描', K.fields([num('scan', 'samples_per_subnet', '每个 /24 抽样几个 IP', 'scan.samplesPerSubnet'), num('scan', 'concurrency', '同时连接数', 'scan.concurrency'),
				/* 3.5.0 */
				num('scan', 'max_per_sec', '每秒最多新连接', 'scan.maxPerSec', '每秒最多开始几个探测；缺省依 CPU 内核数（每内核 50，50～200），小内存减量时再减半。避免一秒上千条新连接塞满连接追踪表。'),
				num('scan', 'timeout_ms', '逾时（毫秒）', 'scan.timeoutMs')]));
			h += K.card('节点池创建', K.fields([num('pool', 'candidates_per_provider', '每家 CDN 候选 IP 数', 'pool.candidatesPerProvider'), num('pool', 'pool_size', '节点池大小', 'pool.poolSize'),
				num('pool', 'speed_top', '取前几名测下载速度', 'pool.speedTop'), num('pool', 'speed_seconds', '每次下载测速秒数', 'pool.speedSeconds'),
				/* 3.5.0 */
				flag('pool', 'relative_speed', '测速用相对评分', 'pool.relativeSpeed', '节点慢不慢跟同一家其他节点比（低于中位数的一半才算慢），「几乎一样」的范围依实际传输时间决定，速度分不出来的节点由延迟决定名次。关掉＝3.4.x：低于 1 MB/s 算慢、5% 以内才算一样、直接比速度。')]));
			h += K.card('评测名单', '<p class="tw-lead">只放自己要加的；固件附带的缺省名单会自动一起测，更新固件时更新。</p>' +
				'<p class="tw-small tw-muted">存盘后不用重新启动，下次每日评测时使用；文档在 /etc/storage/kuroshio/benchmark/。</p>' +
				BENCH.map(function (f) {
					return '<div class="tw-field kr-wide"><span class="tw-field-label">' + esc(f[1]) + ' <small class="tw-muted">' + esc(f[0]) + '</small></span>' +
						K.fileArea('benchmark/' + f[0], { rows: 5, label: f[1], ph: '（没有自己加的）' }) + '<div class="tw-help">' + esc(f[2]) + '</div></div>';
				}).join('') + '<p class="tw-small tw-muted">评测自动淘汰的 DNS（每一笔都实际验证过）记在学习数据的 blacklist.txt，可以在「仪表板」的上游区块查看。</p>');
			return h + backupCard();
		},
		hooks: { act: {
			/* op=backup-export（POST）→ 下载 /kuroshio_backup.kuroshio（下载后路由器端删除） */
			export: function (kind) {
				var out = U.$('kr-export-out');
				out.textContent = '导出中…';
				return K.api('backup-export', null, null, true, kind == 'share' ? '&q=share' : '').then(function (r) {
					if (!r || !r.ok) { out.textContent = ''; U.toast('导出失败：' + ((r && r.error) || ''), 'bad'); return; }
					var name = 'kuroshio-' + kind + '-' + K.time(Date.now(), 'date').replace(/-/g, '') + '.kuroshio';
					var a = document.createElement('a');
					a.href = '/kuroshio_backup.kuroshio'; a.download = name; a.style.display = 'none';
					document.body.appendChild(a); a.click();
					setTimeout(function () { a.remove(); }, 2000);
					out.textContent = '已下载 ' + name + '（' + Math.ceil((r.size || 0) / 1024) + ' KB）' + (kind == 'full' ? '。含私钥，请自己保管。' : '');
				});
			},
			/*
			 * 导入：上传到 /kuroshio_import.cgi（httpd 检查开头是 zstd、最大 16 MB）→ kuroshio.sh 交给智能 DNS的
			 * /api/backup/import → 智能 DNS重新加载时合并，结果在 /api/backup/last-import（importedAt 跟送出前不同就是这次）
			 */
			'import': function (mode) {
				/* 3.5.3：mode 是用户按的入口（share／restore）。还原完整备份先确认，再上传到 /kuroshio_import.cgi-restore
				 * （httpd 依网址带 mode=restore 给智能 DNS；POST 的网址查找字符串 httpd 不解析，所以放在路径），其他一律是 share */
				mode = mode === 'restore' ? 'restore' : 'share';
				if (mode === 'restore') return U.dialog({ title: '还原完整备份', ok: '选择文档并还原', danger: true,
					body: '<p>完整还原会改到上游评测结果、污染 DNS 黑名单、自定义过滤规则与社群身分（本机比较新的数据保留）。</p><p>只还原你自己导出的完整备份；别人给的文档请用「导入分享数据」。</p>' }).then(function (y) { if (y) pick(); });
				pick();
				function pick() {
					var out = U.$('kr-export-out'), inp = document.createElement('input');
					inp.type = 'file'; inp.accept = '.kuroshio'; inp.style.display = 'none';
					document.body.appendChild(inp);
					inp.addEventListener('change', function () {
						var f = inp.files && inp.files[0];
						inp.remove();
						if (!f) return;
						if (f.size > 16 * 1048576) { U.toast('文档太大（超过 16 MB）', 'bad'); return; }
						var prev = null, fd = new FormData();
						fd.append('file', f, f.name);
						out.textContent = '上传中…（' + Math.ceil(f.size / 1024) + ' KB）';
						/* 先记下上一次导入的时间（路由器与电脑的时钟可能不同，不拿电脑的时间比） */
						K.view('/api/backup/last-import').then(function (li) { prev = (li && li.importedAt) || 0; })
							.then(function () { return fetch(mode === 'restore' ? '/kuroshio_import.cgi-restore' : '/kuroshio_import.cgi', { method: 'POST', credentials: 'same-origin', cache: 'no-store', headers: { 'X-TW-Request': '1' }, body: fd }); })
							.then(function (r) { return r.text(); })
							.then(function (t) { try { return JSON.parse(t); } catch (e) { return { ok: false, error: '回应格式错误' }; } },
								function (e) { return { ok: false, error: '连不到路由器：' + (e && e.message || e) }; })
							.then(function (r) {
								var res = r && r.ok && r.result;
								if (!res || res.ok === false) { out.textContent = ''; U.toast('导入失败：' + ((r && r.error) || (res && res.error) || ''), 'bad'); return; }
								var label = (res.preview && res.preview.kindLabel) || '备份';
								/* 3.5.3：完整还原会改到哪几类（preview.restore.text，纯文本） */
								var rs = res.preview && res.preview.restore && typeof res.preview.restore.text === 'string' ? res.preview.restore.text : '';
								out.textContent = '已收到' + label + '，智能 DNS 重新加载后合并…' + (rs ? '（' + rs + '）' : '');
								var tries = 0;
								(function wait() {
									K.view('/api/backup/last-import').then(function (li) {
										if (li && li.importedAt && li.importedAt !== prev) {
											var items = (li.items || []).map(function (i) {
												var n = [['added', '添加'], ['updated', '更新'], ['kept', '保留本机'], ['skipped', '略过']]
													.filter(function (k) { return i[k[0]]; }).map(function (k) { return k[1] + ' ' + K.fmtNum(i[k[0]]); });
												return (i.label || i.file) + (i.error ? '：失败（' + i.error + '）' : (n.length ? '：' + n.join('、') : ''));
											});
											out.textContent = (li.ok === false ? '导入有部分失败：' : '导入完成：') + (items.join('；') || label);
											U.toast(li.ok === false ? '导入有部分失败，详细在下方' : '导入完成', li.ok === false ? 'bad' : 'ok');
											return;
										}
										if (++tries > 30) { out.textContent = '已送出，但 60 秒内没看到合并结果，请稍后看「日志」'; return; }
										setTimeout(wait, 2000);
									});
								})();
							});
					});
					inp.click();
				}
			}
		} }
	});
})(KURO);
