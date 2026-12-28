/* 插件中心：列出当前固件实际集成的功能模块，提供统一入口与状态。 */
var PL = { items: [] };

function pl_has(fn) {
	try { return typeof window[fn] === 'function' && !!window[fn](); } catch (e) { return false; }
}

function page_init() {
	var U = TW;
	var catalog = [
		{ id: 'mihomo', name: 'Mihomo', icon: 'globe', cat: '代理与分流', desc: '透明代理、规则分流、订阅更新和节点切换。', page: 'tw_mihomo.asp', ok: !!PL_SECRET },
		{ id: 'sqm', name: '流量管理（SQM）', icon: 'gauge', cat: '网络优化', desc: '智能队列与拥塞控制，降低游戏、通话在满载时的延迟。', page: 'tw_sqm.asp', ok: pl_has('found_app_sqm') },
		{ id: 'kuroshio', name: '智能 DNS', icon: 'dns', cat: '网络安全', desc: '本地 DNS 缓存、恶意域名拦截、运营商线路优化。', page: 'tw_kuroshio.asp', ok: pl_has('found_app_kuroshio') },
		{ id: 'adguard', name: 'AdGuard Home', icon: 'remote', cat: '网络安全', desc: '全网广告与跟踪域名过滤，带独立管理面板。', page: 'Advanced_adguardhome.asp', ok: pl_has('found_app_adguardhome') },
		{ id: 'adbyby', name: '广告过滤大师', icon: 'remote', cat: '网络安全', desc: '过滤视频广告、弹窗和恶意网站规则。', page: 'Advanced_adbyby.asp', ok: pl_has('found_app_adbyby') },
		{ id: 'ss', name: 'Shadowsocks', icon: 'globe', cat: '代理与分流', desc: '固件原有的 Shadowsocks 客户端；Mihomo 为当前的透明代理入口。', page: 'Shadowsocks.asp', ok: pl_has('found_app_shadowsocks') },
		{ id: 'wg', name: 'WireGuard', icon: 'remote', cat: '远程接入', desc: '轻量 VPN，外出时可安全访问家里局域网。', page: 'tw_remote.asp', ok: pl_has('found_app_wireguard') },
		{ id: 'zt', name: 'ZeroTier', icon: 'link', cat: '远程接入', desc: '把路由器加入虚拟局域网，实现远程组网。', page: 'Advanced_zerotier.asp', ok: pl_has('found_app_zerotier') },
		{ id: 'ddnsto', name: 'DDNSTO', icon: 'link', cat: '远程接入', desc: '内网穿透，远程访问路由器或家庭服务。', page: 'Advanced_ddnsto.asp', ok: pl_has('found_app_ddnsto') },
		{ id: 'frp', name: 'FRP 内网穿透', icon: 'link', cat: '远程接入', desc: '把内网服务映射到具有公网 IP 的服务器。', page: 'Advanced_frp.asp', ok: pl_has('found_app_frp') },
		{ id: 'aliddns', name: '阿里云 DDNS', icon: 'cloud', cat: '域名服务', desc: '公网 IP 变化时自动更新阿里云域名解析。', page: 'Advanced_aliddns.asp', ok: pl_has('found_app_aliddns') }
	];
	PL.items = catalog;
	var yes = catalog.filter(function (x) { return x.ok; }), no = catalog.filter(function (x) { return !x.ok; });
	var h = U.pageHead({ title: '插件中心', sub: '星渠 Padavan · 作者 Niku · 当前固件已集成 ' + yes.length + ' 个功能模块', actions: U.button('刷新状态', { icon: 'restart', onclick: 'pl_refresh_mihomo()' }) });
	h += '<div class="tw-note tw-s-info"><b>说明：</b>这里管理的是已经编译进本固件的插件，不下载未知二进制文件。未集成的模块需要更换带对应组件的固件；CR660x 内存有限，建议只启用实际使用的功能。</div>';
	h += '<div class="tw-grid-metrics">' + U.metric({ label: '已集成', value: yes.length, unit: '个', state: 'ok' }) + U.metric({ label: '可管理入口', value: yes.length, unit: '个' }) + U.metric({ label: '未集成', value: no.length, unit: '个' }) + '</div>';
	h += pl_section('已集成，可直接使用', yes, true);
	if (no.length) h += pl_section('当前固件未包含', no, false);
	U.mount(h);
	pl_refresh_mihomo();
}

function pl_section(title, list, installed) {
	var U = TW, rows = list.map(function (x) {
		var status = installed ? '<span class="tw-chip ok">已集成</span>' : '<span class="tw-chip muted">未集成</span>';
		if (x.id === 'mihomo') status = installed ? '<span id="pl-mihomo-state"><span class="tw-chip info">检查中</span></span>' : status;
		return {
			name: '<div class="tw-dev"><span class="tw-dev-ico">' + U.icon(x.icon, 18) + '</span><span class="tw-dev-text"><b>' + U.esc(x.name) + '</b><span class="tw-dev-sub">' + U.esc(x.desc) + '</span></span></div>',
			cat: U.esc(x.cat), status: status,
			action: installed ? U.button('打开设置', { small: true, href: x.page }) : '<span class="tw-small tw-muted">需要包含该组件的固件</span>'
		};
	});
	return U.card({ title: title, body: U.table({ cols: [{ key: 'name', label: '插件', cls: 'tw-cell-main' }, { key: 'cat', label: '分类' }, { key: 'status', label: '状态' }, { key: 'action', label: '操作', cls: 'tw-right' }], rows: rows, empty: '没有模块' }) });
}

function pl_refresh_mihomo() {
	var el = TW.$('pl-mihomo-state'); if (!el) return;
	if (!PL_SECRET) { el.innerHTML = '<span class="tw-chip muted">未配置</span>'; return; }
	fetch('http://' + location.hostname + ':9091/version', { headers: { Authorization: 'Bearer ' + PL_SECRET }, cache: 'no-store' })
		.then(function (r) { if (!r.ok) throw new Error(); return r.json(); })
		.then(function (v) { var e = TW.$('pl-mihomo-state'); if (e) e.innerHTML = '<span class="tw-chip ok">运行中</span> <span class="tw-small tw-muted">' + TW.esc(v.version || '') + '</span>'; })
		.catch(function () { var e = TW.$('pl-mihomo-state'); if (e) e.innerHTML = '<span class="tw-chip bad">未运行</span>'; });
}
