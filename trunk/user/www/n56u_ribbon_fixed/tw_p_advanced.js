/* padavan 高级设置：保留所有原始 Padavan 页面（docs/HANDOFF-UI.md 5.4） */
var AD_HINT = {
	1: '常用的名称、密码、频道已经在新的「Wi-Fi」页', 2: '常用的名称、密码、频道已经在新的「Wi-Fi」页', 3: '固定 IP 也可以在「设备」页设置',
	4: '连接方式、MTU 也可以在「互联网」页设置', 5: '暂停设备上网也可以在「设备」页操作', 7: '固件、备份、密码也可以在「系统」页设置'
};
/* 高频入口优先排在第一行：无线、外网、局域网、系统管理。 */
var AD_COMMON = ['无线2.4GHz', '无线5GHz', '外网WAN', '内网LAN', '系统管理'];
var AD_ORDER = AD_COMMON.concat(['防火墙', 'DNS服务', '穿透服务', 'QOS流控', '参数设置', '网络信息', '系统日志', '状态与工具']);
function ad_key(s) { return String(s || '').replace(/\s+/g, ''); }

function page_init() {
	var U = TW;
	/* 用上游的菜单逻辑整理清单（依固件功能、AP 模式删掉不适用的页面），侧栏也会列出原始菜单 */
	if (typeof show_menu == 'function') show_menu(0, 0, 0);
	var sm = TW.$('subMenu'); if (sm) sm.innerHTML = '';	/* 这页本身就是完整清单，侧栏不再重复 */
	var groups = [];
	for (var i = 1; i < menuL2_title.length; i++) {
		if (!menuL2_title[i]) continue;
		var links = [], tt = tabtitle[i - 1], tl = tablink[i - 1];
		if (tt && tl) for (var k = 1; k < tt.length; k++) if (tt[k] && tl[k]) links.push([tt[k], tl[k]]);
		if (!links.length && menuL2_link[i]) links.push([menuL2_title[i], menuL2_link[i]]);
		groups.push({ title: menuL2_title[i], hint: AD_HINT[i] || '', links: links });
	}
	var other = [['网络地图（原本的首页）', 'Main_NetMap.asp']];
	for (var j = 2; j < menuL1_title.length; j++) if (menuL1_title[j] && menuL1_link[j]) other.push([menuL1_title[j], menuL1_link[j]]);
	other.push(['流量：最近 24 小时', 'Main_TrafficMonitor_last24.asp'], ['流量：每日统计', 'Main_TrafficMonitor_daily.asp']);
	groups.unshift({ title: '状态与工具', hint: '', links: other });
	groups.sort(function (a, b) {
		var ia = AD_ORDER.indexOf(ad_key(a.title)), ib = AD_ORDER.indexOf(ad_key(b.title));
		if (ia < 0) ia = 999; if (ib < 0) ib = 999;
		return ia - ib;
	});

	var h = U.pageHead({ title: '高级设置', sub: '原始 Padavan 的完整设置页，给熟悉路由器的人使用。大部分日常设置在左边的新菜单就能完成。' });
	h += '<div class="tw-toolbar"><input type="search" class="tw-search" placeholder="搜索设置页" aria-label="搜索设置页" oninput="ad_filter(this.value)"><span class="tw-small tw-muted" id="ad-count"></span></div>';
	h += '<div class="tw-adv" id="ad-groups">' + groups.map(function (g) {
		var common = AD_COMMON.indexOf(ad_key(g.title)) >= 0;
		return '<section class="tw-card' + (common ? ' tw-adv-common' : '') + '" aria-label="' + U.esc(g.title) + '"><div class="tw-card-head"><h2>' + U.esc(g.title) + '</h2>' + (common ? '<span class="tw-adv-priority">常用</span>' : '') + '</div>' +
			(g.hint ? '<p class="tw-lead">' + U.esc(g.hint) + '</p>' : '') + '<ul class="tw-adv-links">' + g.links.map(function (l) {
				return '<li><a href="' + U.esc(l[1]) + '"><span>' + U.esc(l[0]) + '</span><small>' + U.esc(l[1].replace(/\.asp.*$/, '').replace(/_Content$/, '')) + '</small></a></li>';
			}).join('') + '</ul></section>';
	}).join('') + '</div>';
	U.mount(h);
	ad_filter('');
}
function ad_filter(q) {
	q = String(q || '').toLowerCase();
	var cards = document.querySelectorAll('#ad-groups .tw-card'), n = 0;
	for (var i = 0; i < cards.length; i++) {
		var lis = cards[i].querySelectorAll('li'), any = false, gt = cards[i].querySelector('h2').textContent.toLowerCase();
		for (var k = 0; k < lis.length; k++) {
			var hit = !q || gt.indexOf(q) >= 0 || lis[k].textContent.toLowerCase().indexOf(q) >= 0;
			lis[k].hidden = !hit;
			if (hit) { any = true; n++; }
		}
		cards[i].hidden = !any;
	}
	var c = TW.$('ad-count'); if (c) c.textContent = n + ' 个页面';
}
