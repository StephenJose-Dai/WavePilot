# 原生设备资源读取

## 当前实现

Tauri 原生命令 `get_device_resources` 已接入：

- OS 名称与系统版本：通过 `sysinfo` 的系统信息接口读取。
- CPU 架构：通过 Rust target 架构读取并规范化显示（x86/x64/ARMv7 / ARM32 / ARM64/RISC-V）。
- 物理内存总量与当前可用内存：通过操作系统内存统计接口读取。
- 存储容量汇总系统可见的本地存储卷，显示总量、已用量与可用量，包含多块 SSD 和 HDD 的分区。
- 设备型号：
  - Windows：读取 `HKLM\\HARDWARE\\DESCRIPTION\\System\\BIOS` 的 SystemManufacturer / SystemProductName。
  - macOS：读取 `sysctl hw.model`。
  - iOS：读取 `sysctl hw.machine` 硬件型号标识（例如 iPhone 型号代码；并非营销名称）。
  - Linux：读取 device-tree / DMI 型号字段。
  - Android：读取 `getprop ro.product.manufacturer` 和 `ro.product.model`。

## 数据边界

- 这些数据只在本机查询并显示；此命令不发起网络请求，不写入日志，不上传设备信息。
- RAM 可用量是动态值，随系统负载变化。
- Windows 使用卷 GUID 识别重复挂载。Apple 平台尽量按 APFS 容器归并共享空间，其他 Unix 卷按设备号去重。未分配空间和未挂载分区不计入。
- Android / iOS 的沙盒可能只暴露应用可访问的卷或容器容量；若系统未开放整机容量，界面会显示系统未开放，不伪造数字。
- 某些 Linux 发行版、虚拟机或 OEM 固件不提供 DMI / device-tree 型号字段，型号将如实显示未开放。

## 前端调用

`ui/app.js` 已有 `loadDeviceResources()`，在 Tauri 宿主中调用 `get_device_resources`。本次将该命令加入原生 invoke handler，并把 `NetworkInfo` 序列化字段统一为 camelCase，匹配前端读取的 `localIpv4` / `serverIps` 字段。
