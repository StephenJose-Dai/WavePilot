# 高德地图配置

在 [Actions Secrets](https://github.com/StephenJose-Dai/WavePilot/settings/secrets/actions) 将高德 **Web 服务** 类型的 Key 填入 `AMAP_KEY`，确保已开通静态地图 API 和逆地理编码 API。只用这一项即可，`AMAP_SECURITY_CODE` 留空，无须设置 `AMAP_WEB_SERVICE_KEY`。重新运行打包工作流后生效。

## Web 服务模式

客户端直接请求高德的[静态地图](https://lbs.amap.com/api/webservice/guide/api/staticmaps)和[逆地理编码](https://lbs.amap.com/api/webservice/guide/api/georegeo/)接口。底图请求携带地图中心和缩放级别，系统定位的地名查询携带本机坐标。接口独立工作，地址查询失败不会清空底图。移动或缩放停止后重新取图，连续操作会合并请求。高德不可用时保留本地标记和直线距离。

本地编译可复制 ui/map-config.example.js 为 ui/map-config.local.js，填写 amapKey，保持 amapSecurityCode 为空。不要提交本地配置。安装包中的凭据仍可被提取，请设置专用配额。

## 核对结果

构建日志中确认出现 AMap Web Service (AMAP_KEY)。授权后打开电台控制台，检查本机标记、行政区和缩放。错误详情可在位置页和系统日志查看。地图或地名接口提示权限不足时，请核对对应服务是否已开通。

旧版已配套 JS API 安全密钥的安装配置继续使用 JS API。若单 Key 请求明确返回平台不匹配，客户端会尝试旧版 JS 路径。地图供应商始终为高德。
