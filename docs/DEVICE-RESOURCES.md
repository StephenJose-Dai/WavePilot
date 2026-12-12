# 原生设备资源读取

## 当前实现

Tauri 原生命令 `get_device_resources` 已接入：

- OS 名称与系统版本：通过 `sysinfo` 的系统信息接口读取。
- CPU 架构：通过 Rust target 架构读取并规范化显示（x86/x64/ARMv7 / ARM32 / ARM64/RISC-V）。
- 物理内存总量与当前可用内存：通过操作系统内存统计接口读取。
- 存储容量：选择应用数据目录所在的最长匹配卷（不可用时才回退到可执行文件所在卷）；无法定位时回退到容量最大的可见卷，显示总量、已用量与可用量。
- 设备型号：
  - Windows：读取 `HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS` 的 SystemManufacturer / SystemProductName。
  - macOS：读取 `sysctl hw.model`。
  - iOS：读取 `sysctl hw.machine` 硬件型号标识（例如 iPhone 型号代码；并非营销名称）。
  - Linux：读取 device-tree / DMI 型号字段。
  - Android：读取 `getprop ro.product.manufacturer` 和 `ro.product.model`。

## 数据边界

- 这些数据只在本机查询并显示；此命令不发起网络请求，不写入日志，不上传设备信息。
- RAM 可用量是动态值，随系统负载变化。
- 存储容量代表应用所在主要卷，不把所有分区简单相加，避免重复统计挂载点。
- Android / iOS 的沙盒可能只暴露应用可访问的卷或容器容量；若系统未开放整机容量，界面会显示系统未开放，不伪造数字。
- 某些 Linux 发行版、虚拟机或 OEM 固件不提供 DMI / device-tree 型号字段，型号将如实显示未开放。

## 前端调用

`ui/app.js` 已有 `loadDeviceResources()`，在 Tauri 宿主中调用 `get_device_resources`。本次将该命令加入原生 invoke handler，并把 `NetworkInfo` 序列化字段统一为 camelCase，匹配前端读取的 `localIpv4` / `serverIps` 字段。

## 验证限制

本执行环境没有 Rust / Cargo 工具链，也没有 Windows、macOS、Android、iOS SDK。因此本次完成源码接入和静态审查，不能声称已完成原生跨平台编译或真机验证。发布前必须在对应平台 CI 和实体设备上构建验证。
