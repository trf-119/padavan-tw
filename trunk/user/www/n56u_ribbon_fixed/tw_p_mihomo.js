/* Mihomo 状态页：由固件模板块注入本机控制密钥。 */
var MH = {
	secret: '<% nvram_get_x("", "mihomo_secret"); %>'
};

function page_init() {
	TW.mount(TW.pageHead({ title: 'Mihomo 透明代理', sub: 'Mihomo Meta · VLESS / AnyTLS · 规则分流' }) +
		'<div class="tw-page"><div class="tw-card" id="mh-card"><h3>运行状态</h3><div id="mh-status" class="tw-muted">正在检查…</div>' +
		'<dl class="tw-kv"><dt>控制接口</dt><dd>' + TW.esc(location.hostname) + ':9091</dd>' +
		'<dt>透明代理端口</dt><dd>TCP 7892 / TPROXY 7895</dd><dt>DNS 监听</dt><dd>127.0.0.1:7874</dd>' +
		'<dt>内核文档</dt><dd>/media/mtd_rwfs/mihomo</dd><dt>运行配置</dt><dd>/media/mtd_rwfs/mihomo-config.yaml</dd></dl>' +
		'<div class="tw-actions"><a class="btn" href="tw_system.asp">返回系统</a></div></div></div>');
	mh_refresh();
}

function mh_refresh() {
	var box = document.getElementById('mh-status');
	if (!box) return;
	if (!MH.secret) { box.textContent = '尚未生成 Mihomo 控制密钥'; return; }
	fetch('http://' + location.hostname + ':9091/version', { headers: { Authorization: 'Bearer ' + MH.secret }, cache: 'no-store' })
		.then(function (r) { if (!r.ok) throw new Error('HTTP ' + r.status); return r.json(); })
		.then(function (v) { box.innerHTML = '<span class="tw-chip ok">运行中</span> 内核版本 <b>' + TW.esc(v.version || '--') + '</b>'; })
		.catch(function () { box.innerHTML = '<span class="tw-chip muted">未运行或无法连接</span> 请确认已启动 Mihomo 服务并生成 mihomo_secret'; });
}
