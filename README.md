<p align="center"><img src="docs/branding/xingqu-lockup-dark.png" width="760" alt="星渠 Padavan · XingQu Padavan"></p>

<h1 align="center">星渠 Padavan</h1>

<p align="center"><b>更懂中文家庭的现代 Padavan</b><br>作者：<b>Niku</b></p>

星渠 Padavan 是基于 [candy999/padavan-tw](https://github.com/candy999/padavan-tw) 5.10 分支继续开发的大陆简体中文定制固件。它保留 Padavan 轻量、稳定的内核与硬件能力，并重新整理了中文后台、术语、视觉和常用网络工具。

## 特色

- **完整大陆简体中文**：菜单、旧版设置页、诊断、插件中心、系统日志和错误提示统一使用简体中文与大陆网络术语。
- **现代响应式界面**：支持亮色与暗色主题、手机底部导航、圆角卡片、清晰状态标签和 24 小时趋势图。
- **直观网络总览**：先显示“上网是否正常、Wi‑Fi、在线设备、路由器”四个结论，再展示延迟、丢包、实时流量和 CPU 趋势。
- **在线设备型号识别**：优先显示设备上报的型号或名称；随机 MAC 且未上报型号时明确标注，不编造硬件型号。
- **插件中心**：集中展示固件实际集成的 Mihomo、流量管理、智能 DNS、WireGuard、ZeroTier、FRP、Shadowsocks 等模块及设置入口。
- **Mihomo 控制台**：运行状态、规则/全局/直连切换、节点选择、延迟测试、订阅地址修改、在线更新、配置校验失败回滚。
- **大陆网络诊断**：延迟和自动重拨检测使用阿里 DNS 223.5.5.5、腾讯 DNS 119.29.29.29、百度 DNS 180.76.76.76。
- **资源占用控制**：Mihomo 仅记录错误日志、1 MB 自动轮换，后台标签页暂停轮询，移动端关闭高开销模糊效果。

## 下载与刷机

当前定制版在 **小米 CR660x（CR6606 / CR6608 / CR6609，Linux 5.10，K510，oc1000）** 上实机编译、刷入与重启验证。

发布文件位于 [Releases](https://github.com/trf-119/padavan-tw/releases/latest)，文件名为：

    padavan-CR660x-K510-oc1000-<日期>-<提交>.trx

刷机前请先校验 SHA256SUMS-CR660x-K510-oc1000.txt，并保留原厂完整分区备份。升级约需 1～2 分钟，期间不要断电；重启后 Wi‑Fi 可能短暂断开，重新连接即可。

## Mihomo 运行说明

固件中的 Mihomo 页面、订阅更新后端和启动安全检查属于固件代码。Mihomo 官方内核、GeoSite、GeoIP 数据库、你的私人运行配置与订阅地址属于设备本地运行数据，**不包含在公开源码或通用固件镜像中**。当前作者设备上它们保存在独立 RWFS 分区，升级固件后保留；其他设备需要自行安装对应架构的内核与配置后再启用。

请勿公开分享订阅地址、节点信息、Mihomo 控制密钥或私人配置文件。

## 品牌

品牌名称：**星渠 Padavan / XingQu Padavan**  
作者：**Niku**  
标识：星渠蓝超椭圆与纯白四芒星，文件位于 [docs/branding](docs/branding/README.md)。

## 开源与致谢

本项目遵循上游开源许可，并保留 Padavan、hanwckf、MeIsReallyBa、tsl0922、TurBoTse、candy999 等项目的版权与致谢。详见仓库许可证与各组件说明。
