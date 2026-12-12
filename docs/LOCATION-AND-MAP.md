# 定位与地图实现说明

## Windows

正式 Windows 适配层优先使用 `Windows.Devices.Geolocation.Geolocator` / Windows Location Service：

1. 每次启动时调用 `Geolocator.RequestAccessAsync()` 检查系统位置访问状态。
2. 申请高精度位置，并通过 `PositionChanged` 持续接收更新。
3. 读取 `Geocoordinate.Accuracy`、`Timestamp`、`PositionSource`，并在有数据时读取 `SatelliteData` 的 DOP。
4. `PositionSource` 为 `Satellite` 时标记卫星定位；为 `WiFi` / `Cellular` 时标记系统辅助定位；为 `IPAddress` 时只显示区域级估算。
5. 系统定位服务会按可用性、成本、准确度和可靠性选择来源并切换；应用不应把 IP 区域估算标为精准 GPS。

Windows Location Service 可综合 GNSS、Wi-Fi、蜂窝网络、IP 地址及用户设置的默认位置。它是系统定位服务，不是“通过 Microsoft 官网查找电脑”的单一固定网页服务。Windows 会通过本机可用传感器和 Microsoft 托管的位置相关服务进行融合估算。

## 北斗优先策略

- 目标是设备支持时优先使用含北斗的 GNSS 定位能力，同时允许 GPS、Galileo、GLONASS 等其他星座参与融合，避免强制北斗单星座造成失锁。
- Android `GnssStatus` 可报告 BeiDou/GPS/Galileo/GLONASS 等星座，并通过 `usedInFix()` 识别卫星是否参与最近一次定位解算；这属于观测能力，不等于应用可以强制芯片优先某个星座。
- Windows `PositionSource.Satellite` 只标识卫星来源；Windows 的公开定位接口并不保证暴露所用星座的完整列表。
- Apple Core Location 采用系统融合定位，公开接口不保证提供星座选择或北斗优先控制。
- 若将来接入可配置的 USB/Bluetooth GNSS 接收器，可在设备驱动或厂商协议支持时配置星座优先级。

## 地图

- 当前仅提供普通二维标准地图与公共交通图层；卫星影像及卫星道路叠加已完全移除，不会请求卫星影像服务。
- 中国区域可使用编译时预置的高德标准地图；未配置或服务不可用时回退公开标准地图。境外使用 Esri World Street Map，并回退 OpenStreetMap。公共交通图层使用 MeMoMaps / OpenStreetMap 数据。
- OSM 数据开放，但公共标准瓦片服务器资源有限、无 SLA，必须遵守 tile usage policy；正式高流量版本应使用有授权的瓦片供应商或自建服务。
- 地图控件：自实现 Web Mercator tile viewer，支持拖动、滚轮缩放、触控平移、按钮缩放、标准 / 公共交通图层切换、显示双方标记和自动框选。
- 距离：使用 Haversine 大圆距离，明确标注“直线距离”，不是道路行驶里程。
- 坐标：地图引擎使用 WGS-84；如果接入高德标准地图，按高德坐标体系对显示坐标做 GCJ-02 转换，不能直接把 WGS-84 数值当作高德坐标。

## 行政区文字

地图标记使用精确坐标；界面标签只显示省/州、市、县级行政区，不显示经纬度。行政区必须来自协议提供的 QTH 或可信的反向地理编码结果。目前使用在线反向地理编码，原生反向地理编码适配尚未完成。若无法解析，应显示“行政区待解析”，不得用 IP 定位推断到县级。

## 当前交付边界

本次已实现交互地图、双点标记、直线距离、平移/缩放和图层切换。地图瓦片需要设备联网。当前 Tauri Rust 工程尚未实现 Windows Geolocator、Android GNSS constellation callback、Apple Core Location / CLGeocoder 原生适配，也未接入真实协议远端 GPS 解码。
