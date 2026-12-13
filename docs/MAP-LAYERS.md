# 高德地图配置

电台控制台和位置页共用高德 JS API 2.0 地图。国内外均直接加载高德，覆盖范围取决于高德返回的数据。拖动、触控缩放、双方标记、直线距离和「显示双方」在两页都可用。切换页面保留当前视野。

本机系统定位获得的坐标通过高德的行政区解析接口查询地名。没有返回结果时，界面保留定位状态并说明高德查询结果。插件延迟、超时或服务异常会自动重试一次。遇到 Key、安全校验、来源或配额问题时，请按提示检查后点击「重新加载」。对方的登记资料和通联时上报的位置分别展示。

## 选择高德 Web 端 Key

WavePilot 的桌面、手机和平板客户端均通过 WebView 直连高德 JS API 2.0，无需部署反向代理。在高德控制台核对服务平台为「Web 端（JS API）」。[官方说明](https://lbs.amap.com/api/javascript-api-v2/prerequisites)要求 2021 年 12 月 2 日之后创建的 Key 同时使用对应的安全密钥。

| 高德配置 | Actions Secret 名称 | 本地文件字段 |
|---|---|---|
| 原来可单独使用的 Web 端 Key | `AMAP_KEY` | `amapKey` |
| 需配套安全密钥的 Web 端 Key | `AMAP_KEY` 和 `AMAP_SECURITY_CODE` | `amapKey` 和 `amapSecurityCode` |
| 可选的高德 Web 服务 Key | `AMAP_WEB_SERVICE_KEY` | `amapServiceKey` |
| 只构建客户端，标准地图会提示缺少 Key | 两项都不设 | 两项留空 |

## GitHub Actions

在仓库 **Settings → Secrets and variables → Actions → Secrets → New repository secret** 中按上表分别添加对应项，再运行 **WavePilot Packages**。不要在工作流文件中粘贴真实值。详见 [GitHub 配置教程](WavePilot-GitHub-Setup.md)。

## 本地构建

从项目根目录执行 `node scripts/prepare-map-config.mjs`。脚本会根据空白示例创建 `ui/map-config.local.js`，并保留已存在的本地配置。只在本地文件中填写上表对应字段，保存后运行 `npm run build`。仅使用 Key 时将 `amapSecurityCode` 保持为空字符串。

## 如何验证

启动安装版并授予定位权限。打开电台控制台或「位置与地图」，等界面显示「高德地图已加载」并确认底图正常。控制台和位置页共用一个地图实例。高德脚本在独立页面内加载。若 12 秒内未完成底图初始化，地图会显示错误提示。检查网络、Key 类型、配套安全密钥和域名限制后点击「重新加载」。恢复网络也会触发重试。失败时仅显示已知的位置标记与距离，不会切换到其他地图服务。

`ui/map-config.local.js` 已由 Git 忽略，工作流的源码归档也会排除它。请勿手工将此文件上传到仓库。Actions Secrets 可以避免凭据值进入公开源码，但直连时安装包与请求中的凭据仍可被提取。请使用独立 Key，按高德控制台支持的选项限制来源和用量。更换 Secret 需要重新打包。

高德服务的授权范围、额度和费用以所用账号的实际配置为准。

## 高德地址解析

底图正常但地名解析报错时，先核对 JS API Key 对应的安全密钥和来源限制。可另行申请高德 **Web 服务** 类型的 Key，写入 Actions Secret `AMAP_WEB_SERVICE_KEY`，再重新打包。与 `AMAP_KEY` 使用不同的值。本机系统定位的 JS 逆地理编码遇到授权、插件或网络错误时，客户端可直连高德 [Web 服务逆地理编码](https://lbs.amap.com/api/webservice/guide/api/georegeo/) 查询省市区。不会发送登记地址，也不会用登记地替代实时坐标。客户端密钥可被提取，请单独设置配额。
