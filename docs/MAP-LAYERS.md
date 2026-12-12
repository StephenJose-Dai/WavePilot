# 地图图层与配置策略

版本 26.12.13.0003

「电台控制台」和「位置与地图」使用同一个地图组件。切换页面时组件移动到当前页面，保留图层、手动缩放和拖动后的视野。自动视野按两端位置和容器宽高计算。桌面端和移动端都需要网络连接加载底图。

## 图层

卫星地图已按需求彻底取消，当前没有卫星图层选项、瓦片地址或卫星影像回退链路。

- 标准地图：默认图层。中国区域优先使用构建时配置的高德标准地图；未配置或不可用时回退 Esri World Street Map / OpenStreetMap。
- 公共交通：可选图层，使用 MeMoMaps 公共交通样式瓦片。
- 卫星影像：已移除，不再请求 Esri World Imagery、NASA GIBS 或其他卫星影像服务。
- 路网开关：已移除。标准地图自身包含道路，卫星底图道路叠加不再适用。

## 选择高德 Web 端 Key

WavePilot 的桌面、手机和平板客户端均通过 WebView 直连高德 JS API 2.0，无需部署反向代理。在高德控制台核对服务平台为「Web 端（JS API）」。[官方说明](https://lbs.amap.com/api/javascript-api-v2/prerequisites)要求 2021 年 12 月 2 日之后创建的 Key 同时使用对应的安全密钥。

| 高德配置 | Actions Secret 名称 | 本地文件字段 |
|---|---|---|
| 原来可单独使用的 Web 端 Key | `AMAP_KEY` | `amapKey` |
| 需配套安全密钥的 Web 端 Key | `AMAP_KEY` 和 `AMAP_SECURITY_CODE` | `amapKey` 和 `amapSecurityCode` |
| 使用公开备用底图 | 两项都不设 | 两项留空 |

## GitHub Actions

在仓库 **Settings → Secrets and variables → Actions → Secrets → New repository secret** 中按上表分别添加对应项，再运行 **WavePilot Packages**。不要在工作流文件中粘贴真实值。详见 [GitHub 配置教程](WavePilot-GitHub-Setup.md)。

## 本地构建

从项目根目录执行 `node scripts/prepare-map-config.mjs`。脚本会根据空白示例创建 `ui/map-config.local.js`，并保留已存在的本地配置。只在本地文件中填写上表对应字段，保存后运行 `npm run build`。仅使用 Key 时将 `amapSecurityCode` 保持为空字符串。

## 如何验证

在中国区域启动安装版并授予定位权限。选择标准地图，等界面显示「高德标准地图已加载」并确认底图正常。控制台和位置页共用一个地图实例。脚本无法加载或地图初始化超时时自动切换到公开标准地图，并暂停自动重试一分钟。点击重新加载或恢复网络可提前重试。境外默认使用公开标准地图，公共交通图层单独运行。

`ui/map-config.local.js` 已由 Git 忽略，工作流的源码归档也会排除它。请勿手工将此文件上传到仓库。Actions Secrets 可以避免凭据值进入公开源码，但直连时安装包与请求中的凭据仍可被提取。请使用独立 Key，按高德控制台支持的选项限制来源和用量。更换 Secret 需要重新打包。

## 费用策略

- 不请求 Google Maps Platform。
- 不使用卫星影像服务。
- 地图供应商免费使用额度、授权范围和服务条款由供应商决定；软件不会自动切换到需要收费的地图产品。供应商条款变化时需重新评估。
