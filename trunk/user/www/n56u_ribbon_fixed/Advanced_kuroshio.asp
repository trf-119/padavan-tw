<!DOCTYPE html>
<html>
<head>
<title><#Web_Title#> - 智能 DNS</title>
<meta http-equiv="Content-Type" content="text/html; charset=utf-8">
<meta http-equiv="Pragma" content="no-cache">
<meta http-equiv="Expires" content="-1">

<link rel="shortcut icon" href="images/favicon.ico">
<link rel="icon" href="images/favicon.png">
<link rel="stylesheet" type="text/css" href="/bootstrap/css/bootstrap.min.css">
<link rel="stylesheet" type="text/css" href="/bootstrap/css/main.css">
<link rel="stylesheet" type="text/css" href="/bootstrap/css/engage.itoggle.css">

<script type="text/javascript" src="/jquery.js"></script>
<script type="text/javascript" src="/bootstrap/js/bootstrap.min.js"></script>
<script type="text/javascript" src="/bootstrap/js/engage.itoggle.min.js"></script>
<script type="text/javascript" src="/state.js"></script>
<script type="text/javascript" src="/general.js"></script>
<script type="text/javascript" src="/itoggle.js"></script>
<script type="text/javascript" src="/client_function.js"></script>
<script type="text/javascript" src="/popup.js"></script>
<script type="text/javascript" src="/help.js"></script>
<script type="text/javascript" src="/help_b.js"></script>
<script>
var $j = jQuery.noConflict();
$j(document).ready(function() {
	init_itoggle('kuroshio_enable', change_enable);
	init_itoggle('kuroshio_ddns');
	init_itoggle('kuroshio_dot');
	init_itoggle('kuroshio_doq');
	init_itoggle('kuroshio_doh', change_doh);
	init_itoggle('kuroshio_wan', change_doh);
});
</script>
<script>
<% login_state_hook(); %>
<% kuroshio_status(); %>

var cf_token_set = ('<% nvram_match_x("", "kuroshio_cf_token", "", "0"); %>' != '0');
/* 智能 DNS 3.6.0 起的 DNS 运营商：这一页只能填 Cloudflare 的 Token，其他运营商（DuckDNS、Dynu、deSEC）在新设置页选 */
var dns_provider = '<% nvram_get_x("", "kuroshio_dns_provider"); %>' || 'cloudflare';
var acme_provider = '<% nvram_get_x("", "kuroshio_acme_provider"); %>' || dns_provider;
var PROV_NAME = { cloudflare: 'Cloudflare', duckdns: 'DuckDNS', dynu: 'Dynu', desec: 'deSEC' };

function initial(){
	show_banner(2);
	show_menu(5,16);
	show_footer();
	show_status();
	change_enable();
	change_doh();
	if (cf_token_set)
		document.form.kuroshio_cf_token.placeholder = "已设置（留空表示不变）";
	$("kuro_provider").innerHTML = (PROV_NAME[dns_provider] || "（不认识）") + (acme_provider != dns_provider ? "（凭据用 " + (PROV_NAME[acme_provider] || "（不认识）") + "）" : "");
	if (dns_provider != "cloudflare" && acme_provider != "cloudflare")
		$("row_cf_token").style.display = "none";
	tw_kuroshio_cmd("kuroshio.sh status", "kuro_info", true);
}

function show_status(){
	var st = (typeof kuroshio_status == "function") ? kuroshio_status() : 0;
	var t, c;
	if (st == 2) { t = "接管 DNS 中"; c = "label-success"; }
	else if (st == 1) { t = "运行中，暂时使用运营商 DNS（保护机制）"; c = "label-warning"; }
	else { t = "没有运行"; c = "label"; }
	$("kuro_state").innerHTML = '<span class="label ' + c + '">' + t + '</span>';
}

function change_enable(){
	showhide_div("kuro_settings", document.form.kuroshio_enable[0].checked);
}

function change_doh(){
	var doh = document.form.kuroshio_doh[0].checked, wan = document.form.kuroshio_wan[0].checked;
	showhide_div("row_doh_port", doh);
	showhide_div("row_doh_wan_port", doh && wan);
}

function validForm(){
	var d = document.form.kuroshio_domain.value.replace(/^\s+|\s+$/g, "");
	document.form.kuroshio_domain.value = d;
	if (d != "" && !/^[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?(\.[A-Za-z0-9]([A-Za-z0-9-]*[A-Za-z0-9])?)+$/.test(d)) {
		alert("域名格式不正确，例如 dns.example.net");
		document.form.kuroshio_domain.focus();
		return false;
	}
	var enc = document.form.kuroshio_dot[0].checked || document.form.kuroshio_doq[0].checked || document.form.kuroshio_doh[0].checked;
	if (enc && d == "") {
		alert("加密 DNS（DoT／DoQ／DoH）需要域名与凭据，请先填域名。");
		document.form.kuroshio_domain.focus();
		return false;
	}
	if (document.form.kuroshio_ddns[0].checked && (d == "" || (dns_provider == "cloudflare" && !cf_token_set && document.form.kuroshio_cf_token.value == ""))) {
		alert(dns_provider == "cloudflare" ? "DDNS 需要域名与 Cloudflare API Token。" : "DDNS 需要域名。");
		return false;
	}
	if (!validate_range(document.form.kuroshio_doh_port, 1, 65535) || !validate_range(document.form.kuroshio_doh_wan_port, 1, 65535))
		return false;
	return true;
}

function applyRule(){
	if (!validForm())
		return;
	/* Token 留空＝不变：不送出这个字段 */
	if (document.form.kuroshio_cf_token.value == "")
		document.form.kuroshio_cf_token.disabled = true;
	showLoading();
	document.form.action_mode.value = " Restart ";
	document.form.current_page.value = "/Advanced_kuroshio.asp";
	document.form.next_page.value = "";
	document.form.submit();
}

/* 在路由器上运行指令并显示结果（后台原有的指令机制，只限局域网登录） */
function tw_kuroshio_cmd(cmd, out_id, quiet, done){
	var o = document.getElementById(out_id);
	if (typeof login_safe == "function" && !login_safe()) {
		if (!quiet) alert("只能在局域网登录时使用。");
		return;
	}
	if (!quiet) { o.style.display = ""; o.textContent = "运行中…"; }
	$j.post('/apply.cgi', {
		'action_mode': ' SystemCmd ',
		'current_page': 'console_response.asp',
		'next_page': 'console_response.asp',
		'SystemCmd': cmd
	}, function () {
		$j.ajax({ url: '/console_response.asp', cache: false, timeout: 30000,
			success: function (data) {
				var t = String(data).replace(/^\s+|\s+$/g, "");
				o.style.display = t ? "" : "none";
				o.textContent = t;
				if (out_id == "kuro_info")
					showhide_div("row_rwfs", t.indexOf("RWFS 里有其他数据") >= 0);
				if (done) done(t);
			},
			error: function () { if (!quiet) o.textContent = "读取失败"; }
		});
	});
}

var acme_timer = null;
function acme_issue(force){
	var pn = PROV_NAME[acme_provider] || acme_provider;
	if (!confirm("用 " + pn + " DNS 验证向 Let's Encrypt 申请凭据，约 1～3 分钟。\n请先保存域名与 " + pn + " 的 token。开始？"))
		return;
	tw_kuroshio_cmd("kuroshio.sh acme-bg" + (force ? " force" : ""), "kuro_acme", false, function () {
		clearInterval(acme_timer);
		acme_timer = setInterval(function () {
			tw_kuroshio_cmd("kuroshio.sh acme-log", "kuro_acme", true, function (t) {
				if (t.indexOf("== 结束") >= 0) {
					clearInterval(acme_timer);
					tw_kuroshio_cmd("kuroshio.sh status", "kuro_info", true);
				}
			});
		}, 4000);
	});
}

function rwfs_enable(){
	if (!confirm("RWFS 分割区里有其他数据（可能是原厂固件备用）。\n这会清空它、格式化成 UBIFS 给智能 DNS 放学习数据，原本的数据无法复原。\n完成后要重启。确定？"))
		return;
	tw_kuroshio_cmd("rwfs2ubi.sh", "kuro_rwfs_out", false);
}

function done_validating(action){
	refreshpage();
}
</script>
</head>

<body onload="initial();" onunLoad="return unload_body();">

<div class="wrapper">
	<div class="container-fluid" style="padding-right: 0px">
		<div class="row-fluid">
			<div class="span3"><center><div id="logo"></div></center></div>
			<div class="span9" >
				<div id="TopBanner"></div>
			</div>
		</div>
	</div>

	<div id="Loading" class="popup_bg"></div>

	<iframe name="hidden_frame" id="hidden_frame" src="" width="0" height="0" frameborder="0"></iframe>

	<form method="post" name="form" id="ruleForm" action="/start_apply.htm" target="hidden_frame">

	<input type="hidden" name="current_page" value="Advanced_kuroshio.asp">
	<input type="hidden" name="next_page" value="">
	<input type="hidden" name="next_host" value="">
	<input type="hidden" name="sid_list" value="KuroshioConf;">
	<input type="hidden" name="group_id" value="">
	<input type="hidden" name="action_mode" value="">
	<input type="hidden" name="action_script" value="">


	<div class="container-fluid">
		<div class="row-fluid">
			<div class="span3">
				<!--Sidebar content-->
				<!--=====Beginning of Main Menu=====-->
				<div class="well sidebar-nav side_nav" style="padding: 0px;">
					<ul id="mainMenu" class="clearfix"></ul>
					<ul class="clearfix">
						<li>
							<div id="subMenu" class="accordion"></div>
						</li>
					</ul>
				</div>
			</div>

			<div class="span9">
				<!--Body content-->
				<div class="row-fluid">
					<div class="span12">
						<div class="box well grad_colour_dark_blue">
							<h2 class="box_head round_top"><#menu5_29#> - 智能 DNS</h2>
							<div class="round_bottom">
								<div class="row-fluid">
									<div id="tabMenu" class="submenuBlock"></div>
									<div class="alert alert-info" style="margin: 10px;">
										<b>智能 DNS</b>：找出真正在中国内地的 CDN 节点、每天挑最快且没有污染的上游、过滤广告与诈骗网站，并提供加密 DNS（DoT／DoH／DoQ）与 DDNS、凭据。<br>
										打开后由路由器的 DNS 转给智能 DNS；智能 DNS 没有回应时会自动暂时改用运营商 DNS，不会断网。
										<a href="https://github.com/candy999/kuroshio-dns" target="_blank">项目网站</a>（GPL-3.0）
									</div>
									<table width="100%" align="center" cellpadding="4" cellspacing="0" class="table">
										<tr>
											<th width="40%" style="border-top: 0 none;">激活智能 DNS</th>
											<td style="border-top: 0 none;">
												<div class="main_itoggle">
													<div id="kuroshio_enable_on_of">
														<input type="checkbox" id="kuroshio_enable_fake" <% nvram_match_x("", "kuroshio_enable", "1", "value=1 checked"); %><% nvram_match_x("", "kuroshio_enable", "0", "value=0"); %> />
													</div>
												</div>
												<div style="position: absolute; margin-left: -10000px;">
													<input type="radio" value="1" name="kuroshio_enable" id="kuroshio_enable_1" class="input" <% nvram_match_x("", "kuroshio_enable", "1", "checked"); %> /><#checkbox_Yes#>
													<input type="radio" value="0" name="kuroshio_enable" id="kuroshio_enable_0" class="input" <% nvram_match_x("", "kuroshio_enable", "0", "checked"); %> /><#checkbox_No#>
												</div>
												<div id="kuro_state" style="margin-top:6px;"></div>
											</td>
										</tr>
									</table>
									<div id="kuro_settings">
									<table width="100%" align="center" cellpadding="4" cellspacing="0" class="table">
										<tr>
											<th colspan="2" style="background-color: #E3E3E3;">域名、DDNS 与凭据（选用）</th>
										</tr>
										<tr>
											<th width="40%">域名</th>
											<td>
												<input type="text" maxlength="253" class="input" name="kuroshio_domain" value="<% nvram_get_x("", "kuroshio_domain"); %>" placeholder="例如 dns.example.net" style="width: 260px;" />
												<div class="tw-hint">自己的域名（交给 Cloudflare 代管），或免费的 DuckDNS、Dynu、deSEC 名称。DDNS、凭据、加密 DNS、WireGuard 的连接地址都会用它。只在家里用过滤功能的话可以不填。</div>
											</td>
										</tr>
										<tr>
											<th>DNS 运营商</th>
											<td>
												<span id="kuro_provider"></span>
												<div class="tw-hint">DDNS 与申请凭据都通过这家运营商改 DNS 记录。要换成 DuckDNS、Dynu、deSEC，或填它们的 token，请到<a href="tw_kuroshio.asp#settings">智能 DNS 设置页</a>的「域名与凭据」。</div>
											</td>
										</tr>
										<tr id="row_cf_token">
											<th>Cloudflare API Token</th>
											<td>
												<input type="password" maxlength="128" class="input" name="kuroshio_cf_token" value="" autocomplete="new-password" style="width: 260px;" />
												<div class="tw-hint">权限：Zone → DNS → Edit、Zone → Zone → Read。DDNS 与申请凭据共用。</div>
											</td>
										</tr>
										<tr>
											<th width="40%">DDNS（公网 IP 变了自动更新域名）</th>
											<td>
												<div class="main_itoggle">
													<div id="kuroshio_ddns_on_of">
														<input type="checkbox" id="kuroshio_ddns_fake" <% nvram_match_x("", "kuroshio_ddns", "1", "value=1 checked"); %><% nvram_match_x("", "kuroshio_ddns", "0", "value=0"); %> />
													</div>
												</div>
												<div style="position: absolute; margin-left: -10000px;">
													<input type="radio" value="1" name="kuroshio_ddns" id="kuroshio_ddns_1" class="input" <% nvram_match_x("", "kuroshio_ddns", "1", "checked"); %> /><#checkbox_Yes#>
													<input type="radio" value="0" name="kuroshio_ddns" id="kuroshio_ddns_0" class="input" <% nvram_match_x("", "kuroshio_ddns", "0", "checked"); %> /><#checkbox_No#>
												</div>
											</td>
										</tr>
										<tr>
											<th>凭据通知信箱（选填）</th>
											<td><input type="text" maxlength="128" class="input" name="kuroshio_acme_email" value="<% nvram_get_x("", "kuroshio_acme_email"); %>" style="width: 260px;" /></td>
										</tr>
										<tr>
											<th>凭据</th>
											<td>
												<input class="btn" type="button" value="申请／更新凭据" onclick="acme_issue(false);" />
												<div class="tw-hint">Let's Encrypt，用上面的 DNS 运营商验证，不用开 80 端口；之后每天自动检查，剩下的天数少于效期的 1/3 就续期。同一份凭据也会给路由器后台的 HTTPS 用。</div>
												<pre id="kuro_acme" style="display:none;margin-top:6px;white-space:pre-wrap;max-height:300px;overflow:auto;"></pre>
											</td>
										</tr>
									</table>
									<table width="100%" align="center" cellpadding="4" cellspacing="0" class="table">
										<tr>
											<th colspan="2" style="background-color: #E3E3E3;">加密 DNS（要有域名与凭据）</th>
										</tr>
										<tr>
											<th width="40%">DoT（853 端口；Android「私人 DNS」用这个）</th>
											<td>
												<div class="main_itoggle">
													<div id="kuroshio_dot_on_of">
														<input type="checkbox" id="kuroshio_dot_fake" <% nvram_match_x("", "kuroshio_dot", "1", "value=1 checked"); %><% nvram_match_x("", "kuroshio_dot", "0", "value=0"); %> />
													</div>
												</div>
												<div style="position: absolute; margin-left: -10000px;">
													<input type="radio" value="1" name="kuroshio_dot" id="kuroshio_dot_1" class="input" <% nvram_match_x("", "kuroshio_dot", "1", "checked"); %> /><#checkbox_Yes#>
													<input type="radio" value="0" name="kuroshio_dot" id="kuroshio_dot_0" class="input" <% nvram_match_x("", "kuroshio_dot", "0", "checked"); %> /><#checkbox_No#>
												</div>
											</td>
										</tr>
										<tr>
											<th width="40%">DoQ（853 端口 UDP）</th>
											<td>
												<div class="main_itoggle">
													<div id="kuroshio_doq_on_of">
														<input type="checkbox" id="kuroshio_doq_fake" <% nvram_match_x("", "kuroshio_doq", "1", "value=1 checked"); %><% nvram_match_x("", "kuroshio_doq", "0", "value=0"); %> />
													</div>
												</div>
												<div style="position: absolute; margin-left: -10000px;">
													<input type="radio" value="1" name="kuroshio_doq" id="kuroshio_doq_1" class="input" <% nvram_match_x("", "kuroshio_doq", "1", "checked"); %> /><#checkbox_Yes#>
													<input type="radio" value="0" name="kuroshio_doq" id="kuroshio_doq_0" class="input" <% nvram_match_x("", "kuroshio_doq", "0", "checked"); %> /><#checkbox_No#>
												</div>
											</td>
										</tr>
										<tr>
											<th width="40%">DoH／DoH3（浏览器、iPhone 描述档）</th>
											<td>
												<div class="main_itoggle">
													<div id="kuroshio_doh_on_of">
														<input type="checkbox" id="kuroshio_doh_fake" <% nvram_match_x("", "kuroshio_doh", "1", "value=1 checked"); %><% nvram_match_x("", "kuroshio_doh", "0", "value=0"); %> />
													</div>
												</div>
												<div style="position: absolute; margin-left: -10000px;">
													<input type="radio" value="1" name="kuroshio_doh" id="kuroshio_doh_1" class="input" <% nvram_match_x("", "kuroshio_doh", "1", "checked"); %> /><#checkbox_Yes#>
													<input type="radio" value="0" name="kuroshio_doh" id="kuroshio_doh_0" class="input" <% nvram_match_x("", "kuroshio_doh", "0", "checked"); %> /><#checkbox_No#>
												</div>
											</td>
										</tr>
										<tr id="row_doh_port">
											<th>DoH 在路由器上的端口</th>
											<td><input type="text" maxlength="5" size="6" class="input" name="kuroshio_doh_port" value="<% nvram_get_x("", "kuroshio_doh_port"); %>" onkeypress="return is_number(this,event);" /></td>
										</tr>
										<tr>
											<th width="40%">开放给外面使用（只让中国大陆 IP 连接）</th>
											<td>
												<div class="main_itoggle">
													<div id="kuroshio_wan_on_of">
														<input type="checkbox" id="kuroshio_wan_fake" <% nvram_match_x("", "kuroshio_wan", "1", "value=1 checked"); %><% nvram_match_x("", "kuroshio_wan", "0", "value=0"); %> />
													</div>
												</div>
												<div style="position: absolute; margin-left: -10000px;">
													<input type="radio" value="1" name="kuroshio_wan" id="kuroshio_wan_1" class="input" <% nvram_match_x("", "kuroshio_wan", "1", "checked"); %> /><#checkbox_Yes#>
													<input type="radio" value="0" name="kuroshio_wan" id="kuroshio_wan_0" class="input" <% nvram_match_x("", "kuroshio_wan", "0", "checked"); %> /><#checkbox_No#>
												</div>
												<div class="tw-hint">手机在外面也能用家里的加密 DNS，家人朋友也能用。来源 IP 是不是中国内地由智能 DNS 判断；路由器自动开放对应的端口。</div>
											</td>
										</tr>
										<tr id="row_doh_wan_port">
											<th>DoH 对外的端口</th>
											<td>
												<input type="text" maxlength="5" size="6" class="input" name="kuroshio_doh_wan_port" value="<% nvram_get_x("", "kuroshio_doh_wan_port"); %>" onkeypress="return is_number(this,event);" />
												<div class="tw-hint">外面连这个端口会转到路由器上的 DoH 端口。缺省 443（网址就不用写端口号）。</div>
											</td>
										</tr>
										<tr>
											<th>外面连接的来源</th>
											<td>
												<select name="kuroshio_access" class="input">
													<option value="taiwan" <% nvram_match_x("", "kuroshio_access", "taiwan", "selected"); %>>只有中国大陆 IP (*)</option>
													<option value="open" <% nvram_match_x("", "kuroshio_access", "open", "selected"); %>>全部开放</option>
												</select>
											</td>
										</tr>
									</table>
									<table width="100%" align="center" cellpadding="4" cellspacing="0" class="table">
										<tr>
											<th colspan="2" style="background-color: #E3E3E3;">状态与高端</th>
										</tr>
										<tr>
											<th width="40%">目前状态</th>
											<td>
												<input class="btn" type="button" value="刷新" onclick="tw_kuroshio_cmd('kuroshio.sh status', 'kuro_info', false);" />
												<pre id="kuro_info" style="display:none;margin-top:6px;white-space:pre-wrap;"></pre>
											</td>
										</tr>
										<tr id="row_rwfs" style="display:none;">
											<th>学习数据存放</th>
											<td>
												<input class="btn btn-warning" type="button" value="清除 RWFS 并激活" onclick="rwfs_enable();" />
												<div class="tw-hint">RWFS 里有其他数据，为了安全没有自动清除，学习数据暂时放内存、每天备份一次。确定不需要那些数据（例如原厂固件备用）就可以清除，之后跟其他机器一样直接存在 Flash。</div>
												<pre id="kuro_rwfs_out" style="display:none;margin-top:6px;white-space:pre-wrap;"></pre>
											</td>
										</tr>
										<tr>
											<th>记录等级</th>
											<td>
												<select name="kuroshio_log" class="input">
													<option value="warn" <% nvram_match_x("", "kuroshio_log", "warn", "selected"); %>>只记警告与错误 (*)</option>
													<option value="info" <% nvram_match_x("", "kuroshio_log", "info", "selected"); %>>一般</option>
													<option value="debug" <% nvram_match_x("", "kuroshio_log", "debug", "selected"); %>>调试（很多）</option>
												</select>
											</td>
										</tr>
										<tr>
											<td colspan="2">
												<b>高级设置</b>（OpenWrt 版同一套 UCI 格式：过滤清单、上游、CDN、社群等）
												<div class="tw-hint">域名、Token、DDNS、DoT／DoQ／DoH、对外开放、来源限制以上方表单为准，在这里改不会生效。清空后保存会恢复默认值。</div>
												<textarea rows="16" wrap="off" spellcheck="false" maxlength="65536" class="span12" name="kuroshio.kuroshio.uci" style="font-family:'Courier New'; font-size:12px; margin-top:6px;"><% nvram_dump("kuroshio.kuroshio.uci",""); %></textarea>
											</td>
										</tr>
										<tr>
											<td colspan="2" style="border-top: 0 none;">
												<br />
												<center><input class="btn btn-primary" style="width: 219px" type="button" value="<#CTL_apply#>" onclick="applyRule()" /></center>
											</td>
										</tr>
									</table>
									</div>

										
								</div>
							</div>
						</div>
					</div>
				</div>
			</div>
		</div>
	</div>

	</form>

	<div id="footer"></div>
</div>
</body>
</html>

