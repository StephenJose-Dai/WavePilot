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

- 控制台和位置页使用编译时选定的地图服务。未配置、初始化失败或超时都会显示提示，详见[地图配置与验证](MAP-LAYERS.md)。
- 支持拖动、滚轮缩放、触控平移、按钮缩放、双方标记和自动取景。当前地图服务不可用时保留本地位置标记和直线距离。
- 距离：使用 Haversine 大圆距离，明确标注“直线距离”，不是道路行驶里程。
- 坐标：距离按 WGS-84 坐标计算。在中国大陆地图上显示时转换为 GCJ-02。

## 行政区文字

系统定位获得的本机坐标交由当前地图服务解析行政区。接口缺少结果时，界面保留定位状态并说明当前地图服务查询结果。静态地图与地名查询独立处理。遇到 Key、安全校验、来源或配额问题时，请按提示检查后点击「重新加载」。对方的实时位置取自通联上报信息。用户明确选择 IP 估算时，沿用区域级地名，不推断精确位置。

## 当前交付边界

本次已实现交互地图、双点标记、直线距离、平移和缩放。当前地图服务地图需要设备联网。当前 Tauri Rust 工程尚未实现 Windows Geolocator、Android GNSS constellation callback、Apple Core Location / CLGeocoder 原生适配，也未接入真实协议远端 GPS 解码。
