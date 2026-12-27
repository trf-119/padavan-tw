/*
 * padavan-tw：固件更新（取代原始的 Advanced_FirmwareUpgrade_Content.asp）
 * 选档后先在浏览器里读档头（机型、大小），拿错文件当场就说，不用等上传完；
 * 上传用 XHR 显示进度，之后看路由器的开机时间确认真的重开过，再比对版本
 */
var FW = { f: null, ok: false, busy: false, t0: 0, up0: 0 };

function page_init() {
	var U = TW;
	U.mount('<a class="tw-ap-back" href="tw_system.asp">' + U.icon('chevron', 16) + '系统</a>' + U.pageHead({ title: '固件更新', sub: U.esc(U.unent(NV.productid)) + ' · 目前是 ' + U.esc(U.unent(NV.firmver)) }) + '<div id="fw-body" class="tw-page"></div>');
	fw_pick();
	window.addEventListener('beforeunload', function (e) { if (FW.busy) { e.preventDefault(); e.returnValue = ''; } });
}

/* ---------- 选档 ---------- */
function fw_pick() {
	var U = TW, pid = U.unent(NV.productid), safe = typeof login_safe != 'function' || login_safe();
	if (!safe) { U.set('fw-body', U.card({ title: '这里不能更新固件', body: '<p>目前的连接方式不允许更新。请用连到这台的电脑，从局域网络打开后台再试。</p>' })); return; }
	U.set('fw-body',
		U.card({ title: '1. 选择固件档', body: '<label class="tw-drop" id="fw-drop" for="fw-file">' + U.icon('upload', 28) + '<b>选择文件，或把文件拖到这里</b><span class="tw-small tw-muted">文件名像 padavan-tw-' + U.esc(pid) + '-….trx</span><input type="file" id="fw-file" accept=".trx,.bin" onchange="fw_file(this.files[0])"></label>' +
			'<div id="fw-info" role="status"></div><details><summary class="tw-small">还没有文件？</summary><p class="tw-small">到「系统」页按「检查更新」，或直接到 <a href="https://github.com/candy999/padavan-tw/releases/latest" target="_blank" rel="noopener">GitHub 发布页</a>下载文件名有 <b>' + U.esc(pid) + '</b> 的 .trx。下载的是 .zip 要先解压缩。</p></details>' }) +
		U.card({ title: '2. 更新前', body: '<ul class="tw-ap-next"><li>设置会保留。保险起见先下载一份设置档</li><li>约 3～4 分钟不能上网，期间<b>不要关掉路由器的电源</b></li></ul><div class="tw-actions">' + U.button('下载设置档', { small: true, icon: 'download', href: 'Settings_' + pid + '.CFG' }) + '</div>' }) +
		'<div class="tw-actions tw-ap-foot">' + U.button('取消', { href: 'tw_system.asp' }) + U.button('开始更新', { primary: true, id: 'fw-go', disabled: true, onclick: 'fw_go()' }) + '</div>');
	var d = U.$('fw-drop');
	['dragenter', 'dragover'].forEach(function (e) { d.addEventListener(e, function (x) { x.preventDefault(); d.classList.add('on'); }); });
	['dragleave', 'drop'].forEach(function (e) { d.addEventListener(e, function (x) { x.preventDefault(); d.classList.remove('on'); }); });
	d.addEventListener('drop', function (x) { if (x.dataTransfer.files[0]) fw_file(x.dataTransfer.files[0]); });
	if (FW.f) fw_file(FW.f);
}
/* 档头：0-3 识别码、8-11 编译时间、12-15 内容大小、36 起 12 bytes 机型（httpd 的 check_header_image() 也看这几项） */
function fw_file(f) {
	if (!f) return;
	FW.f = f; FW.ok = false;
	var r = new FileReader();
	r.onerror = function () { fw_info({ e: '读不到这个文件，请重新选择' }); };
	r.onload = function () { fw_info(fw_check(new DataView(r.result), f.name, f.size)); };
	r.readAsArrayBuffer(f.slice(0, 64));
}
function fw_check(v, name, size) {
	var pid = TW.unent(NV.productid), p = '', i, c;
	if (size >= 4 && v.getUint32(0) == 0x504b0304) return { e: '这是 .zip 压缩档，请先解压缩，再选里面的 .trx' };
	if (size < 2097152 || v.byteLength < 64 || v.getUint32(0) != 0x27051956) return { e: '这不是固件档。请选扩展名是 .trx 的文件' };
	for (i = 36; i < 48 && (c = v.getUint8(i)); i++) p += String.fromCharCode(c);
	if (p != pid.slice(0, 12)) return { e: '这个文件是给 ' + (p || '其他机型') + ' 用的，这台是 ' + pid + '。刷错机型会开不了机，所以不能用' };
	if (v.getUint32(12) + 64 > size) return { e: '文件不完整，可能没下载完。请重新下载' };
	return { name: name, size: size, time: new Date(v.getUint32(8) * 1000) };
}
function fw_info(r) {
	var U = TW;
	FW.ok = !r.e;
	U.$('fw-go').disabled = !FW.ok;
	U.set('fw-info', r.e ? '<div class="tw-note tw-s-bad"><b>' + U.esc(FW.f.name) + '</b><br>' + U.esc(r.e) + '</div>' :
		'<div class="tw-note tw-s-ok"><b>' + U.esc(r.name) + '</b><br>机型正确 · ' + (r.size / 1048576).toFixed(1) + ' MB · ' + r.time.getFullYear() + '/' + (r.time.getMonth() + 1) + '/' + r.time.getDate() + ' 编译</div>');
}

/* ---------- 更新 ---------- */
function fw_go() {
	if (!FW.ok) return;
	TW.dialog({ title: '开始更新固件？', body: '<p class="tw-ap-wrap">' + TW.esc(FW.f.name) + '</p>', ok: '开始更新',
		impacts: ['所有人约 3～4 分钟不能上网', '更新完会自动重新开机，设置保留', '中途不要关电源，也不要关掉这一页'] }).then(function (y) { if (y) fw_send(); });
}
var FW_STEPS = ['上传到路由器', '检查并写入', '重新开机', '完成'];
function fw_prog(step, pct, txt) {
	var U = TW;
	U.set('fw-body', U.card({ title: step > 2 ? '更新完成' : '更新中，请不要关电源', body: '<ol class="tw-fw-steps">' + FW_STEPS.map(function (s, i) {
		return '<li class="' + (i < step || step > 2 ? 'done' : i == step ? 'now' : '') + '"' + (i == step ? ' aria-current="step"' : '') + '><span>' + (i < step || step > 2 ? U.icon('check', 14) : i + 1) + '</span>' + s + '</li>'; }).join('') + '</ol>' +
		(step > 2 ? '' : '<div class="tw-fw-bar" role="progressbar" aria-valuemin="0" aria-valuemax="100" aria-valuenow="' + Math.round(pct) + '"><i style="width:' + pct + '%"></i></div>') + '<div>' + txt + '</div>' }));
}
function fw_fail(t) {
	FW.busy = false;
	TW.set('fw-body', TW.card({ title: '没有更新', body: '<div class="tw-note tw-s-bad">' + t + '</div><p>路由器还是原本的固件，可以正常使用。</p><div class="tw-actions">' + TW.button('重新选择文件', { primary: true, onclick: 'fw_pick()' }) + '</div>' }));
}
function fw_get(u, ms) {
	var c = new AbortController(), t = setTimeout(function () { c.abort(); }, ms);
	return fetch(u, { cache: 'no-store', credentials: 'same-origin', signal: c.signal }).then(function (r) { if (!r.ok) throw 0; return r.text(); }).then(function (x) { clearTimeout(t); return x; }, function (e) { clearTimeout(t); throw e; });
}
function fw_send() {
	var d = new FormData(), x = new XMLHttpRequest();
	d.append('current_page', 'tw_firmware.asp'); d.append('next_page', ''); d.append('action_mode', '');
	d.append('file', FW.f);
	FW.busy = true;
	if (typeof disableCheckChangedStatus == 'function') disableCheckChangedStatus();	/* 背景轮询会跟上传抢连接 */
	fw_prog(0, 0, '上传中…');
	x.upload.onprogress = function (e) { if (e.lengthComputable) fw_prog(0, e.loaded / e.total * 100, e.loaded < e.total ? '已上传 ' + Math.round(e.loaded / e.total * 100) + '%' : '上传完成，正在检查文件…'); };
	x.onload = function () {
		if (x.status == 200 && x.responseText.indexOf('showUpgradeBar') >= 0) fw_wait();
		else fw_fail('路由器检查文件没有通过。文件可能损坏，或内存不够放。重新下载文件；还是一样的话，先重开机再更新一次。');
	};
	x.onerror = function () { fw_fail('上传中断。请确认这台电脑还连着路由器，再试一次。'); };
	x.open('POST', '/upgrade.cgi');
	x.send(d);
}
function fw_wait() {
	var t0 = Date.now(), T = typeof board_flash_time == 'function' ? board_flash_time() : 200, down = false, done = false;
	(function tick() {
		if (done) return;
		var s = (Date.now() - t0) / 1000;
		if (s > T + 240) {
			done = true; FW.busy = false;
			TW.set('fw-body', TW.card({ title: '还没等到路由器回来', body: '<p>先确认这台电脑或手机有连上路由器的 Wi-Fi，再<a href="/">重新打开后台</a>。</p><p>等 5 分钟还是连不上，把路由器的电源拔掉 10 秒再插上。</p>' }));
			return;
		}
		fw_prog(down ? 2 : 1, Math.min(97, s / T * 100), (down ? '重新开机中…' : '正在写入，这时候断电会开不了机…') + '大约还要 ' + (T - s > 60 ? Math.ceil((T - s) / 60) + ' 分钟' : T - s > 5 ? Math.ceil((T - s) / 10) * 10 + ' 秒' : '一下子'));
		setTimeout(tick, 1000);
	})();
	/* 开机时间比「开始写入到现在」短，才是真的重开过 */
	(function poll() {
		if (done) return;
		var again = function () { setTimeout(poll, 3000); };
		fw_get('/tw_api.asp?q=router', 5000).then(function (t) {
			var up = JSON.parse(t).uptime_s;
			if (up == null || up > (Date.now() - t0) / 1000) return again();
			return fw_get('/tw_firmware.asp', 8000).then(function (h) {
				var m = /firmver: "([^"]*)"/.exec(h), v = m ? TW.unent(m[1]) : '', old = TW.unent(NV.firmver);
				if (!v) return again();
				done = true; FW.busy = false;
				fw_prog(3, 100, TW.conclusion({ state: 'ok', title: v == old ? '已重新写入同一个版本' : '已更新到 ' + v, sub: v == old ? TW.esc(v) : '原本是 ' + TW.esc(old) }) + '<div class="tw-actions">' + TW.button('回首页', { primary: true, href: '/' }) + '</div>');
			});
		}).catch(function () { if ((Date.now() - t0) > 20000) down = true; again(); });
	})();
}
