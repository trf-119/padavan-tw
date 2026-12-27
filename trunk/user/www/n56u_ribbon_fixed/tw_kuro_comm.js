/*
 * padavan-tw：智能 DNS 的「社群」分页（移植自 LuCI community.js，功能、用语跟 Windows 设置页一样；跟到 3.6.11）
 * 注意：httpd 会处理 .js 里的 ej 标记，这个文档不能出现小于号接百分号或井号
 */
(function (K) {
	'use strict';
	var U = TW, esc = U.esc;
	var REL = { friend: '好友', out: '等待对方同意', 'in': '待我审核', none: '-' };
	var CHANNEL = { doq: 'DoQ', dot: 'DoT', https: 'HTTPS' };
	var KIND = { node: '节点池', site: '网站验证', cross: '跨 CDN', upstream: '上游 DNS' };
	var C = { status: null, peers: null, events: null, invite: null };

	function peerState(p) {
		if (p.rel === 'friend') return REL.friend;
		if (p.myBlock) return '已封锁';
		if (p.theirBlock) return '对方已封锁你';
		if (p.rel === 'none' && p.rejectedUntil && p.rejectedUntil > Date.now()) return '已拒绝（' + K.time(p.rejectedUntil, 'date') + ' 前不能再请求）';
		if (p.rel === 'none' && p.theirRejectUntil && p.theirRejectUntil > Date.now()) return '对方拒绝（' + K.time(p.theirRejectUntil, 'date') + ' 前不能再请求）';
		if (p.rel === 'none' && p.deletedAt) return '已删除';
		return REL[p.rel] || p.rel;
	}
	function stateKind(p) {
		if (p.rel === 'friend') return 'ok';
		if (p.rel === 'in') return 'warn';
		if (p.myBlock || p.theirBlock) return 'err';
		return p.rel === 'out' ? 'warn' : 'off';
	}
	/* 好友卡片的「运营商」（3.6.7，照 data/admin/community.js）：AS 号码（运营商名称）。对方自报的 ASN 优先；
	 * 没有时用对方给的 ISP 群组（两边都开分享运营商群组才有）的第一个 AS。群组与 AS 对照同智能 DNS data/geo/tw-ip.json */
	var ISP_NAME = { cht: '运营商', twm: '中国内地大哥大', tstar: '中国内地之星', fet: '远传', aptg: '亚太电信', kbro: '凯擘', cns: '中嘉宽带', tbc: '中国内地宽带', cable: '有线电视宽带', tanet: '学术网络', gsn: '政府网络' };
	var ISP_ASNS = { cht: [3462, 17421, 17419, 131598], twm: [24158, 131614, 131647, 131648, 131649, 131650, 9924, 4636, 4747], tstar: [24157], fet: [9674, 18412, 4780, 9919, 24161], aptg: [17709, 24154, 24155, 7482, 131142], kbro: [38841], cns: [9416, 18042], tbc: [131596], cable: [24159, 131602, 131607, 131611, 131625, 131627, 132738, 18413, 9922, 17809, 18419, 24163, 24164, 24165, 18182], tanet: [1659, 17713, 17717, 131150, 18043, 7539, 18414, 9264, 18217, 24167, 9916, 17711, 17712, 17716, 18047, 18177, 18420, 38844, 38847, 38848, 63899], gsn: [4782] };
	var ASN_ISP = {};
	Object.keys(ISP_ASNS).forEach(function (g) { ISP_ASNS[g].forEach(function (a) { ASN_ISP[a] = g; }); });
	function ispLine(info) {
		var g = info.asn ? ASN_ISP[info.asn] : info.isp;
		var a = info.asn || (ISP_ASNS[info.isp] || [])[0];
		var name = g ? (ISP_NAME[g] || g) : '';
		if (a) return 'AS' + a + (name ? '（' + name + '）' : '');
		return name;
	}
	/* 连接品质（3.6.11）：抖动要连接两次以上才有；掉包只有收到好友请求时量，没量到的不写成 0 */
	function qualityLine(info) {
		var more = [];
		if (info.rttMs == null) return '-';
		if (info.jitterMs != null) more.push('抖动 ' + info.jitterMs);
		if (info.lossPct != null) more.push('掉包 ' + info.lossPct + '%');
		return info.rttMs + ' ms' + (more.length ? '（' + more.join('、') + '）' : '');
	}
	/* 通信地址（3.6.7）：我手动指定的（加「（手动）」排前面）＋对方身分文档写的 */
	function addrLine(p) {
		var list = (p.endpoints || []).slice();
		(p.manualEndpoints || []).forEach(function (e) { list.unshift(e + '（手动）'); });
		return list.join('、');
	}
	function findPeer(d) { return (Array.isArray(C.peers) ? C.peers : []).filter(function (p) { return p.domain === d; })[0]; }
	function quality(p) {
		var sc = p.scores || {};
		var parts = Object.keys(KIND).map(function (k) {
			var x = sc[k];
			if (!x || !((x.ok || 0) + (x.fail || 0) + (x.invalid || 0))) return null;
			return KIND[k] + ' ' + Math.round(100 * x.score) + '%' + (x.paused ? '（暂停）' : '');
		}).filter(Boolean);
		return parts.length ? parts.join('、') : '-';
	}

	function statusHtml() {
		var st = C.status;
		if (!st) return '<em class="tw-muted">服务没有在运行，或社群模式没有激活：在下方「设置」打开并「保存并应用」。</em>';
		if (!st.enabled) return '<em class="tw-muted">社群模式没有激活：在下方「设置」打开并「保存并应用」。</em>';
		var c = st.check || {}, ep = st.endpoints || {}, n = st.counts || {};
		var rows = [
			['状态', st.ready ? K.badge('就绪', 'ok') : K.badge('未就绪', 'err') + '<ul class="kr-ul" id="kuroshio-community-problems">' + (c.problems || []).map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>'],
			['域名', esc(st.domain || '-')],
			['公钥指纹', '<code class="kr-break">' + esc(st.fingerprint || '-') + '</code>'],
			['对外网址', '<span class="kr-break">' + esc([ep.doh, ep.dot, ep.doq].filter(Boolean).join('　') || '-') + '</span>'],
			['凭据', esc(c.cert && c.cert.validTo ? c.cert.validTo + ' 到期（剩 ' + c.cert.daysLeft + ' 天）' : '-')],
			['外部连接', esc(st.externalConfirmed ? '已由 ' + st.externalConfirmed.from + ' 于 ' + K.time(st.externalConfirmed.at) + ' 连入确认' : '还没有其他节点连进来过（加好友时对方会回连验证）')],
			['好友', esc('好友 ' + (n.friends || 0) + '　待我审核 ' + (n.incoming || 0) + '　等待对方同意 ' + (n.outgoing || 0) + '　已封锁 ' + (n.blocked || 0))],
			['自我检查', K.time(c.at)]
		];
		if (st.txt && st.txt.value && st.domain) rows.push(['TXT 记录（选用）', '<code class="kr-break">' + esc(st.txt.name + '  TXT  "' + st.txt.value + '"') + '</code><div class="tw-small tw-muted">有设置时好友会多比对一次密钥（第二管道）；没设置也可以。</div>']);
		if (st.rotation) rows.push(['密钥轮替', esc('已换新密钥，旧密钥到 ' + K.time(st.rotation.until) + ' 前仍有效（好友会自动更新）')]);
		return K.kv(rows) + '<div class="tw-actions" style="margin-top:12px">' + K.btn('重新检查', 'act', { arg: '/api/community/check||已重新检查' }) +
			K.btn('更换密钥', 'confirm', { danger: true, arg: '更换密钥|产生新的身分密钥并通知所有好友（旧密钥在过渡期内仍有效）。确定要更换吗？|/api/community/rotate||已更换密钥并通知好友' }) + '</div>';
	}
	/* 按钮的参数：路径|参数（a=b&c=d）|成功消息 */
	function peerHtml(p) {
		var d = p.domain, info = p.info || {}, st = p.stats || {}, acts = [];
		var b = function (label, path, params, kind, ok, confirmText) {
			var arg = path + '|' + params + '|' + ok;
			/* 3.5.3：确认句里有对方的域名与指纹（外来文本）：拿掉分隔用的「|」，免得错位成别的路径或参数（显示时另外 esc） */
			if (confirmText) confirmText = String(confirmText).replace(/\|/g, '｜');
			return confirmText ? K.btn(label, 'confirm', { arg: label + '|' + confirmText + '|' + arg, danger: kind == 'danger' }) : K.btn(label, 'act', { arg: arg, primary: kind == 'primary', danger: kind == 'danger' });
		};
		var dq = 'domain=' + encodeURIComponent(d);
		if (p.rel === 'in') acts.push(b('同意', '/api/community/accept', dq, 'primary', '已同意'), b('拒绝', '/api/community/reject', dq, '', '已拒绝'),
			b('封锁', '/api/community/block', dq, 'danger', '已封锁', '封锁 ' + d + '？对方之后的请求一律不受理。'));
		else if (p.rel === 'friend') acts.push(b('立即同步', '/api/community/sync', dq, '', '已同步'), b('删除', '/api/community/delete', dq, 'danger', '已删除', '删除好友 ' + d + '？'),
			b('删除并封锁', '/api/community/delete', dq + '&block=1', 'danger', '已删除并封锁', '删除并封锁 ' + d + '？对方之后的请求一律不受理。'));
		else if (p.rel === 'out') acts.push(b('取消', '/api/community/delete', dq, '', '已取消'));
		if (p.myBlock) acts.push(b('解除封锁', '/api/community/unblock', dq, '', '已解除封锁'));
		else if (p.rel === 'none') acts.push(b('加好友', '/api/community/add', dq, 'primary', '已送出请求'));
		/* 3.6.7：对方换了端口（例如 443 让给别的服务、改到 8443）→ 内核先确认新地址连得到才存，存了立刻重试；
		 * 好友、等待对方同意、没有关系（未被我封锁）都有。「删除纪录」只给没有关系、也没有封锁的 */
		if (!p.myBlock && p.rel !== 'in') acts.push(K.btn('更改地址', 'address', { arg: d }));
		if (p.rel === 'none' && !p.myBlock) acts.push(b('删除纪录', '/api/community/forget', dq, 'danger', '已删除纪录', '删除 ' + d + ' 的纪录？之后对方再送请求会当成第一次。'));
		if (p.pendingKey) acts.push(b('接受新密钥', '/api/community/accept-key', dq, '', '已接受新密钥', '确定是 ' + d + ' 本人换的密钥吗？新指纹：' + (p.pendingKey.fingerprint || '-')));
		if (p.rel === 'friend') acts.push('<select class="kuroshio-channel" data-domain="' + esc(d) + '" aria-label="指定管道" style="width:auto">' +
			[['', '管道：自动'], ['doq', 'DoQ 优先'], ['dot', 'DoT 优先'], ['https', 'HTTPS 优先']].map(function (o) { return '<option value="' + o[0] + '"' + ((p.preferChannel || '') == o[0] ? ' selected' : '') + '>' + o[1] + '</option>'; }).join('') + '</select>');
		var hit = st.tried ? Math.round(100 * (st.ok || 0) / st.tried) + '%（' + st.ok + '/' + st.tried + '）' : '-';
		var kv = [
			['运营商', ispLine(info)],
			['机房', info.colo || ''],
			/* 3.6.7：对方在同步回应里给的版本；同步成功过却没给的是 3.6.6 以前的版本 */
			['版本', info.ver || (p.lastSyncOk ? '3.6.6 或更旧' : '')],
			['地址', addrLine(p)],
			['连接品质', qualityLine(info)],
			/* 3.6.8：「提供笔数」其实是上次同步收到几笔，改成「上次同步」与「保存笔数」 */
			['上次同步', p.lastSyncOk ? K.time(p.lastSyncOk) + '，收到 ' + K.fmtNum(st.offered || 0) + ' 笔' + (st.invalid ? '（违规 ' + st.invalid + '）' : '') : '-'],
			['保存笔数', st.stored != null ? K.fmtNum(st.stored) + ' 笔' : ''],
			['命中率', hit], ['数据品质', quality(p)],
			['管道', p.channel ? (CHANNEL[p.channel] || p.channel) + (p.preferChannel ? '（指定 ' + (CHANNEL[p.preferChannel] || p.preferChannel) + '）' : '') : '-'],
			['加入', p.invitedAt ? '通过邀请码，' + K.time(p.invitedAt) : (p.friendSince ? '成为好友 ' + K.time(p.friendSince) : '-')]
		];
		/* 3.6.7：没有数据的列整列不显示（以前是「-」） */
		kv = kv.filter(function (x) { return x[1] !== ''; });
		var notes = [];
		/* lastError 是外来文本（3.6.7 起列出每个管道的失败原因）：一律 esc，当纯文本显示 */
		if (p.lastError) notes.push('<div class="tw-small" style="color:var(--bad)">' + esc(p.lastError) + ' ' + K.btn('拷贝（给 AI）', 'copyErr', { arg: d }) + '</div>');
		if (p.oldVersion) notes.push('<div class="tw-small" style="color:var(--warn)">对方版本较旧（v1），每 6 小时重试</div>');
		if (p.pendingKey) notes.push('<div class="tw-small" style="color:var(--warn)">对方换了密钥，但没有用旧密钥签名：确认是对方本人换的才接受。新指纹 ' + esc(p.pendingKey.fingerprint || '-') + '</div>');
		if (p.autoBlockAt) notes.push('<div class="tw-small tw-muted">自动封锁于 ' + K.time(p.autoBlockAt) + '</div>');
		return '<div class="kr-peer kuroshio-peer" data-domain="' + esc(d) + '" data-rel="' + esc(p.rel) + '"><div class="tw-inline"><b class="kr-mono kr-break">' + esc(d) + '</b> ' + K.badge(peerState(p), stateKind(p)) +
			(p.fingerprint ? ' <span class="tw-small tw-muted kr-mono">' + esc(String(p.fingerprint).slice(0, 19)) + '…</span>' : '') + '</div>' + notes.join('') +
			'<dl class="kr-peer-kv">' + kv.map(function (x) { return '<div><dt>' + esc(x[0]) + '</dt><dd>' + esc(x[1]) + '</dd></div>'; }).join('') + '</dl>' +
			(acts.length ? '<div class="tw-actions">' + acts.join('') + '</div>' : '') + '</div>';
	}
	function peersHtml() {
		var list = Array.isArray(C.peers) ? C.peers : [];
		return list.length ? list.map(peerHtml).join('') : '<em class="tw-muted">还没有好友</em>';
	}
	function eventsHtml() {
		var ev = Array.isArray(C.events) ? C.events : [];
		return K.pre(ev.slice(0, 80).map(function (e) { return K.time(e.at, 'sec') + '  ' + e.domain + '  ' + e.type + (e.detail ? '（' + e.detail + '）' : ''); }).join('\n') || '没有纪录');
	}
	function inviteHtml() {
		var r = C.invite, res = r && r.result;
		if (!r || r.ok === false || !res || (res.ok === undefined && !res.code)) return '<em class="tw-muted">服务没有在运行，或社群模式没有激活：激活并「保存并应用」后才有邀请码。</em>';
		if (!res.ok) return '<em class="tw-muted">' + esc(res.reason || '无法产生邀请码') + '</em>';
		var qr = res.qr ? '<img id="kuroshio-invite-qr" class="kr-qr" alt="我的邀请码 QR 码" width="160" height="160" src="data:image/svg+xml;charset=utf-8,' + encodeURIComponent(res.qr) + '">' : '';
		return (res.ready ? '' : K.note('社群模式还没就绪（' + esc((res.problems || []).join('；')) + '）：好友暂时无法用这个邀请码加你。', 'warn')) +
			'<div class="kr-invite">' + qr + '<div class="kr-invite-main">' + U.copyField(res.code, '邀请码') +
			'<p class="tw-small tw-muted">创建于 ' + K.time(res.createdAt) + '　身分指纹 ' + esc(res.fingerprint || '-') + '</p>' +
			'<div class="tw-actions">' + K.btn('重新产生', 'refreshInvite', { danger: true }) + '</div>' +
			'<p class="tw-small tw-muted">邀请码等同好友密码：只给想加的好友，可以重复使用；外流时按「重新产生」，旧的立刻失效。</p></div></div>';
	}

	function refresh() {
		return Promise.all([K.api('api', '/api/community/status'), K.api('api', '/api/community/peers'), K.api('api', '/api/community/events')]).then(function (r) {
			C.status = r[0] && r[0].ok !== false ? r[0].result : null;
			C.peers = r[1] && r[1].ok !== false ? r[1].result : null;
			C.events = r[2] && r[2].ok !== false ? r[2].result : null;
			set('kr-comm-status', statusHtml()); set('kr-comm-peers', peersHtml()); set('kr-comm-events', eventsHtml());
			/* 运营商群组（3.5.0 E10）：没开分享、ui-core.js 是旧版时不显示 */
			return K.core().then(function (core) {
				var t = core && typeof core.ispGroupText === 'function' && C.status ? core.ispGroupText(C.status.ispGroup) : null;
				set('kr-comm-isp', t ? ' ' + esc(t) : '');
			});
		});
	}
	function loadInvite() { return K.api('api', '/api/community/invite').then(function (r) { C.invite = r; set('kuroshio-invite-box', inviteHtml()); }); }
	function set(id, h) { var el = U.$(id); if (el) el.innerHTML = h; }
	/* 送出动作；成功后重新读取全部面板 */
	function act(path, query, okText) {
		var params = {};
		String(query || '').split('&').filter(Boolean).forEach(function (kv) { var i = kv.indexOf('='); params[decodeURIComponent(kv.slice(0, i))] = decodeURIComponent(kv.slice(i + 1)); });
		return K.action(path, params).then(function (r) {
			var res = r && r.result;
			if (!r || r.ok === false) { U.toast((r && r.error) || '操作失败', 'bad'); return false; }
			if (res && res.ok === false) { U.toast(res.reason || res.error || '操作失败', 'warn'); return refresh().then(function () { return false; }); }
			/* 3.6.7 更改地址：部分地址连不上时多 skipped（有存连得到的） */
			if (res && Array.isArray(res.skipped) && res.skipped.length) { U.toast((okText || '完成') + '；连不上、没有存：' + res.skipped.join('、'), 'warn'); return refresh().then(function () { return true; }); }
			U.toast(okText || '完成', 'ok');
			return refresh().then(function () { return true; });
		});
	}

	K.page('community', {
		needDefaults: true,
		render: function () {
			var h = '<p class="tw-lead">跟好友交换中国内地节点池、网站验证结果、上游 DNS。只分享自己验证过的数据；收到的数据一律在本机验证后才使用，CDN 官方范围外的 IP 直接丢掉。</p>';
			h += K.card('我的身分', '<div id="kr-comm-status">' + U.stateBox('loading') + '</div>', { id: 'kuroshio-community-status' });
			h += K.card('好友邀请码', '<p class="tw-lead">互加好友最快的方法：把「我的邀请码」传给朋友，朋友贴到他的智能 DNS 就会自动成为好友。双方都要先符合社群条件（域名、DoH / DoT / DoQ 至少一种、域名解析得到）。</p>' +
				'<h3 class="kr-h3">我的邀请码</h3><div id="kuroshio-invite-box">' + U.stateBox('loading') + '</div>' +
				'<h3 class="kr-h3">粘贴好友的邀请码</h3><div class="tw-actions"><input type="text" id="kuroshio-invite-input" class="kr-mono" placeholder="KRS1.…" spellcheck="false" autocomplete="off" style="flex:1 1 18em;min-width:0" aria-label="好友的邀请码">' +
				K.btn('加好友', 'useInvite', { primary: true }) + '</div><div id="kuroshio-invite-out" class="kr-out" role="status"></div>', { id: 'kuroshio-invite' });
			h += K.card('添加好友', '<p class="tw-lead">输入对方的域名（非标准端口可以写成 域名:端口）。对方会回连验证你的域名与凭据；你的出口 IP 必须跟域名解析出的 IP 一样。</p>' +
				'<div class="tw-actions"><input type="text" id="kuroshio-community-add-input" placeholder="dns.example.net" style="max-width:22em" aria-label="对方的域名">' + K.btn('送出请求', 'add', { primary: true }) + '</div>');
			h += K.card('好友与请求', '<div id="kr-comm-peers">' + U.stateBox('loading') + '</div>');
			h += K.card('事件纪录', '<div id="kr-comm-events"></div>');
			h += K.card('设置', '<p class="tw-lead">需要先在「基本设置」设好域名、凭据，并打开 DoH 或 DoT 其中一种（共享走同一个加密连接，不另开端口）。</p>' + K.fields([
				{ k: 'community.enabled', t: 'flag', l: '激活社群模式', def: '0' },
				{ k: 'community.share_domains', t: 'flag', l: '分享网站验证结果', def: K.def('community.shareDomains') === false ? '0' : '1', d: '只分享域名哈希，不公开网站名称。' },
				{ k: 'community.share_upstreams', t: 'flag', l: '分享上游 DNS', def: K.def('community.shareUpstreams') === false ? '0' : '1', d: '好友收到后只当每日评测的候选。' },
				/* 3.4.3 */
				{ k: 'community.use_hints', t: 'flag', l: '使用好友的 CDN 数据', def: K.def('community.useHints') === false ? '0' : '1', d: '好友给的网站验证结果、跨 CDN 结果、中国内地节点只当候选，本机验证通过才使用。关掉 = 只靠自己找。' },
				{ k: 'community.use_upstreams', t: 'flag', l: '使用好友的上游 DNS', def: K.def('community.useUpstreams') === false ? '0' : '1', d: '好友给的上游只当每日评测的候选（合计最多 100 个），照常经过污染、封杀、速度检查。' },
				/* 3.5.0 E10（缺省关）：开关下面显示「你的群组：○○」（ui-core.js 的 ispGroupText，refresh() 填） */
				{ k: 'community.share_isp_group', t: 'flag', l: '跟好友说我用哪一家运营商（运营商群组）', def: K.def('community.shareIspGroup') ? '1' : '0', d: '开了之后好友会知道你用哪一家运营商（群组，例如 cht），不含 IP；身分文档不放，只有好友拿得到。收到的群组只用来决定好友提示的先后（同一家运营商的先验证），信任一律来自本机验证。<span id="kr-comm-isp"></span>' },
				{ k: 'community.stale_days', t: 'text', l: '好友几天连不上就自动删除', v: 'uint', dp: 'community.staleDays' },
				{ k: 'community.reject_days', t: 'text', l: '拒绝后几天才能再请求', v: 'uint', dp: 'community.rejectDays', pro: 1 },
				{ k: 'community.sync_interval', t: 'text', l: '多久向好友拉一次数据（分钟）', v: 'uint', dp: 'community.syncIntervalMin', pro: 1 },
				{ k: 'community.max_friends', t: 'text', l: '好友数上限', v: 'uint', dp: 'community.maxFriends', pro: 1, d: '达到上限后，自动同意的请求改成人工审核。' },
				{ k: 'community.min_hit_rate', t: 'text', l: '命中率下限', v: K.range(0, 1, true), dp: 'community.minHitRate', pro: 1, d: '好友给的数据在我这边验证成功的比例（0～1），试过 20 次以上还低于下限就暂停采用那一种数据，每 3 天重试一小批。缺省 0.3；0 = 不检查。' },
				{ k: 'community.auto_delete_low_hit_rate', t: 'flag', l: '命中率太低时自动删除好友', def: K.def('community.autoDeleteLowHitRate') ? '1' : '0', pro: 1, d: '试过 20 次以上还低于命中率下限就自动删除。' },
				{ k: 'community.pow_bits', t: 'text', l: '好友请求的工作量证明难度', v: 'uint', dp: 'community.powBits', pro: 1, d: '越高越难灌请求，但对方送请求也越久。' }
			]));
			var rules = K.uci.sections('community_rule'), pro = K.isPro();
			var cols = [
				{ k: 'enabled', t: 'flag', l: '激活', def: '1' },
				{ k: 'name', t: 'text', l: '名称' },
				{ k: 'action', t: 'select', l: '动作', def: 'accept', opts: [['accept', '同意'], ['manual', '人工审核'], ['reject', '拒绝'], ['block', '封锁']] },
				{ k: 'domain_suffix', t: 'list', l: '域名结尾', d: '例如 example.net' },
				{ k: 'asn', t: 'list', l: '电信运营商 ASN', v: 'uint', d: '例如 3462（运营商）、4780（Seednet）、9924（中国内地固网）、17421（远传）' },
				{ k: 'same_asn', t: 'flag', l: '跟我同一家电信运营商', def: '0' },
				{ k: 'colo', t: 'list', l: 'Cloudflare 机房', d: '对方自报，例如 TPE、KHH' },
				{ k: 'max_rtt_ms', t: 'text', l: '延迟上限（毫秒）', v: 'uint' },
				{ k: 'max_jitter_ms', t: 'text', l: '抖动上限（毫秒）', v: 'uint' },
				{ k: 'max_loss', t: 'text', l: '掉包率上限（%）', v: K.range(0, 100) },
				{ k: 'min_age_days', t: 'text', l: '对方至少运作几天', v: 'uint', d: '对方自报，只能证明「至少」' },
				{ k: 'min_mutual', t: 'text', l: '至少几个共同好友', v: 'uint' },
				{ k: 'max_friends', t: 'text', l: '我的好友数少于', v: 'uint' }
			];
			/* 专业模式才有的条件；简易模式下已经有规则用到时也显示（不让设置藏起来） */
			[['require_ip_match', '来源 IP 要在对方域名的解析结果里'], ['has_txt', '对方有设置 _kuroshio TXT 记录']].forEach(function (c) {
				if (!pro && !rules.some(function (r) { return K.uci.has(r.id, c[0]); })) return;
				cols.push({ k: c[0], t: 'flag', l: c[1], def: '0' });
			});
			var ACTN = { accept: '同意', manual: '人工审核', reject: '拒绝', block: '封锁' };
			h += K.card('自动规则', '<p class="tw-lead">收到好友请求时由上往下比对，第一条「所有有填的条件都符合」的规则决定动作；都不符合就等人工审核。你删除过的对象一律人工审核。</p>' + K.grid({
				type: 'community_rule', anon: true, quick: 'enabled', addLabel: '添加规则', empty: '没有自动规则：所有请求都等人工审核', init: [['enabled', '1'], ['action', 'accept']],
				title: function (s) { return K.uci.get(s.id, 'name') || '（未命名规则）'; },
				summary: function (s) { var a = K.uci.get(s.id, 'action') || 'accept'; return K.badge(ACTN[a] || a, a == 'accept' ? 'ok' : a == 'manual' ? 'off' : 'err'); },
				cols: cols
			}));
			return h;
		},
		after: function () {
			refresh(); loadInvite();
			K.every(refresh, 15000);
			var inv = U.$('kuroshio-invite-input'), add = U.$('kuroshio-community-add-input');
			if (inv) inv.addEventListener('keydown', function (e) { if (e.key == 'Enter') { e.preventDefault(); KURO_COMM.useInvite(); } });
			if (add) add.addEventListener('keydown', function (e) { if (e.key == 'Enter') { e.preventDefault(); KURO_COMM.add(); } });
			var box = U.$('kr-comm-peers');
			if (box) box.addEventListener('change', function (e) {
				var sel = e.target;
				if (!sel.classList || !sel.classList.contains('kuroshio-channel')) return;
				e.stopPropagation();
				sel.disabled = true;
				act('/api/community/channel', 'domain=' + encodeURIComponent(sel.getAttribute('data-domain')) + '&channel=' + (sel.value || 'auto'), '已指定管道');
			});
		},
		hooks: { act: {
			act: function (arg) { var p = arg.split('|'); return act(p[0], p[1], p[2]); },
			confirm: function (arg) {
				var p = arg.split('|');
				return U.dialog({ title: p[0], body: '<p>' + esc(p[1]) + '</p>', ok: p[0], danger: true }).then(function (y) { if (y) return act(p[2], p[3], p[4]); });
			},
			copyErr: function (d) {
				var p = findPeer(d);
				if (p) return K.copyText(['智能 DNS 好友同步错误（' + K.time(Date.now(), 'sec') + '）', '好友：' + d, '错误：' + (p.lastError || '-'), '上次同步成功：' + K.time(p.lastSyncOk), '下次重试：' + K.time(p.nextTry),
					'管道：' + (p.channel || '-'), '地址：' + (addrLine(p) || '-'), '对方版本：' + ((p.info || {}).ver || '-')].join('\n'));
			},
			/* 更改地址（3.6.7）：默认值 = 我手动指定过的地址；留空送出 = 清掉手动地址 */
			address: function (d) {
				var p = findPeer(d);
				if (!p) return;
				var cur = addrLine(p);
				var body = '<p>对方智能 DNS对外的地址：只填端口号 = HTTPS（例如 8443）；DoT、DoQ 用别的端口时一起填，用空白分开（例如 8443 dot://域名:8853 doq://域名:8853）。</p>' +
					'<p class="tw-small tw-muted">会先连过去确认是对方的智能 DNS才保存。留空 = 用对方身分文档写的地址。</p>' +
					'<p class="tw-small">目前：<span class="kr-mono kr-break">' + esc(cur || '-') + '</span></p>' +
					'<input type="text" id="kr-addr-input" class="kr-mono" value="' + esc((p.manualEndpoints || []).join(' ')) + '" spellcheck="false" autocomplete="off" aria-label="' + esc(d) + ' 的地址" style="width:100%;box-sizing:border-box">';
				var v = null;
				var dlg = U.dialog({ title: '更改地址：' + d, body: body, ok: '确认并保存', onOk: function (box) { var i = box.querySelector('#kr-addr-input'); v = i ? i.value.trim() : ''; } });
				var inp = U.$('kr-addr-input');
				if (inp) inp.addEventListener('keydown', function (e) { if (e.key == 'Enter') { e.preventDefault(); var ok = U.$('tw-dialog-ok'); if (ok) ok.click(); } });
				return dlg.then(function (y) {
					if (!y || v === null) return;
					U.toast('连接确认中…（最多约 30 秒）', 'ok');
					return act('/api/community/address', 'domain=' + encodeURIComponent(d) + '&address=' + encodeURIComponent(v), p.rel === 'friend' ? '已更改地址并同步' : '已更改地址并送出请求');
				});
			},
			add: function () { return KURO_COMM.add(); },
			useInvite: function () { return KURO_COMM.useInvite(); },
			refreshInvite: function () {
				return U.dialog({ title: '重新产生邀请码？', body: '<p>重新产生后，旧的邀请码立刻失效（已经加入的好友不受影响）。</p>', ok: '重新产生', danger: true }).then(function (y) {
					if (!y) return;
					return K.action('/api/community/invite/refresh').then(function (x) {
						C.invite = x; set('kuroshio-invite-box', inviteHtml());
						if (x && x.result && x.result.ok) U.toast('已重新产生邀请码，旧的已失效', 'ok');
					});
				});
			}
		} }
	});

	window.KURO_COMM = {
		add: function () {
			var el = U.$('kuroshio-community-add-input'), d = (el.value || '').trim();
			if (!d) return;
			return act('/api/community/add', 'domain=' + encodeURIComponent(d), '已送出好友请求').then(function (ok) { if (ok) el.value = ''; });
		},
		useInvite: function () {
			var input = U.$('kuroshio-invite-input'), out = U.$('kuroshio-invite-out'), code = (input.value || '').replace(/\s+/g, '');
			if (!code) { out.innerHTML = '<em class="tw-muted">请先粘贴好友的邀请码</em>'; return; }
			out.innerHTML = '<em class="tw-muted">验证中…（会回连对方确认身分，最多约 30 秒）</em>';
			return K.action('/api/community/invite/use', { code: code }).then(function (r) {
				var d = r && r.result;
				if (!r || r.ok === false || !d) { out.innerHTML = '<p style="color:var(--bad)">' + esc((r && r.error) || '服务没有在运行，或社群模式没有激活') + '</p>'; return; }
				if (d.error && !d.steps) { out.innerHTML = '<p style="color:var(--bad)">' + esc(d.error) + '</p>'; return; }
				var verdict = d.ok ? (d.stage === 'accepted' ? '已成为好友：' + d.domain : '已送出请求，等待 ' + d.domain + ' 审核') : (d.reason || '加好友失败');
				out.innerHTML = '<div id="kuroshio-invite-result"><ol class="kr-ul">' + (d.steps || []).map(function (s) {
					return '<li>' + K.badge(s.ok ? '完成' : '失败', s.ok ? 'ok' : 'err') + ' ' + esc(s.text) + '</li>';
				}).join('') + '</ol>' + ((d.problems || []).length ? '<ul class="kr-ul">' + d.problems.map(function (p) { return '<li>' + esc(p) + '</li>'; }).join('') + '</ul>' : '') +
					'<p><b style="color:' + (d.ok ? 'var(--good)' : 'var(--bad)') + '">' + esc(verdict) + '</b></p></div>';
				if (d.ok) { input.value = ''; return refresh(); }
			});
		}
	};
})(KURO);
