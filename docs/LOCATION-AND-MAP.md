# 定位与地图实现说明

## Windows

正式 Windows 适配层优先使用 `Windows.Devices.Geolocation.Geolocator` / Windows Location Service：

1. 每次启动时调用 `Geolocator.RequestAccessAsync()` 检查系统位置访问状态。
2. 请求高精度位置，目标精度为 30 米。原生定位最多等候 12 秒，首个结果较粗时在剩余时间内继续收集最多 7 秒。前台每 10 秒检查一次，上一轮未结束时跳过本轮。窗口重新获得焦点时也会复核。
3. 读取水平精度、时间戳和系统报告的来源。丢弃超过 30 秒的旧坐标。已授权却只收到过期坐标时先重试，再持续等候新数据。实际拒绝或撤销授权会回到权限检查页。
4. `PositionSource` 为 `Satellite` 时标记卫星定位；为 `WiFi` / `Cellular` 时标记系统辅助定位；为 `IPAddress` 时只显示区域级估算。
5. 系统定位服务会按可用性、成本、准确度和可靠性选择来源并切换；应用不应把 IP 区域估算标为精准 GPS。

Windows Location Service 可综合 GNSS、Wi-Fi、蜂窝网络、IP 地址及用户设置的默认位置。它是系统定位服务，不是“通过 Microsoft 官网查找电脑”的单一固定网页服务。Windows 会通过本机可用传感器和 Microsoft 托管的位置相关服务进行融合估算。

## 远程桌面

「本机」指运行 WavePilot 的电脑。Windows 的位置授权、取样方式和远程位置替代分别核对。每个原生样本先检查 [IsRemoteSource](https://learn.microsoft.com/uwp/api/windows.devices.geolocation.geocoordinate.isremotesource)，再比较时间和精度。检测到转送的样本时，原生层不把坐标传给界面。远程会话无法核验来源时也不接受。收到主机的合格结果后自动恢复。等待期间仍可显示其他台站。

如果 Windows 持续转送控制端的位置，可在控制端的 .rdp 文件将 [redirectlocation](https://learn.microsoft.com/azure/virtual-desktop/rdp-properties#redirectlocation) 设为 redirectlocation:i:0，保存后断开并重新连接。也可以在运行 WavePilot 的电脑上进入「设置 → 隐私和安全性 → 位置」，只关闭「允许位置替代」。保留定位服务和桌面应用的位置访问权限。WavePilot 不修改 Windows 全局设置。

Windows IP 表示系统按 IP 地址估算区域。即使关闭转送，主机没有更好的定位信号时仍可能只返回区域估算。需要精确位置时请检查主机上的 Wi-Fi 或 GNSS，并在「位置与地图」刷新。

## 北斗优先策略

- 目标是设备支持时优先使用含北斗的 GNSS 定位能力，同时允许 GPS、Galileo、GLONASS 等其他星座参与融合，避免强制北斗单星座造成失锁。
- Android `GnssStatus` 可报告 BeiDou/GPS/Galileo/GLONASS 等星座，并通过 `usedInFix()` 识别卫星是否参与最近一次定位解算；这属于观测能力，不等于应用可以强制芯片优先某个星座。
- Windows `PositionSource.Satellite` 只标识卫星来源；Windows 的公开定位接口并不保证暴露所用星座的完整列表。
- Apple Core Location 采用系统融合定位，公开接口不保证提供星座选择或北斗优先控制。
- 若将来接入可配置的 USB/Bluetooth GNSS 接收器，可在设备驱动或厂商协议支持时配置星座优先级。

## 地图

- 控制台和位置页使用编译时选定的地图服务。未配置、初始化失败或超时都会显示提示，详见[地图配置与验证](MAP-LAYERS.md)。
- 支持拖动、滚轮缩放、触控平移、按钮缩放、多台站标记和自动取景。当前地图服务不可用时保留本地位置标记和直线距离。
- 距离：使用 Haversine 大圆距离，明确标注“直线距离”，不是道路行驶里程。
- 坐标：距离按 WGS-84 坐标计算。在中国大陆高德底图上显示时转换为 GCJ-02，天地图使用未经此转换的坐标。

## 行政区文字

系统定位获得的本机坐标交由当前地图服务解析行政区。接口缺少结果时，界面保留定位状态并说明当前地图服务查询结果。静态地图与地名查询独立处理。遇到 Key、安全校验、来源或配额问题时，请按提示检查后点击「重新加载」。对方的实时位置取自通联上报信息。用户明确选择 IP 估算时，沿用区域级地名，不推断精确位置。

对方没有提供坐标时，完整显示 RadioID 给出的城市、所属地区和国家。用「登记地」区分登记资料与 GPS。查到城市代表点只用于地图标记，不能将地名替换成该点的名称。离线索引包含 [GeoNames](https://www.geonames.org/) 的部分城市代表点。无法唯一确定城市时保留地名，不把整个多省分区当作一个位置。坐标上报优先于登记地，迟到的结果只更新对应电台。登记地不会写成 GPS 位置。

## 发射时共享坐标

每次启动默认启用 DMR 位置共享。可在发射按钮旁或「位置与地图」关闭，两处开关联动。只有当前有效、精度在 500 米以内且不超过 30 秒的系统位置才能随发射发送。IP 结果、登记地、被重定向或来源未确认的远程坐标不参与发送。网络和其他台站可能记录发出的坐标。

## 当前交付边界

Windows 客户端使用原生 Geolocator 的来源标记，不使用缺少该标记的 WebView 定位结果。超过 500 米误差或 Windows 标记为 IP 来源的位置需要本次明确确认，不能用于精确测距或位置上报。Windows 拒绝定位后会停止本次请求。系统给出的精度取决于实际设备及可用定位来源。
