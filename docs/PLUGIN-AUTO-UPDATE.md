# 声码器多源下载与更新策略

## 默认策略
- 默认首选：`http://pizzanbeer.net/droidstar/plugins/`
- Pizzanbeer 不可用、目录没有当前平台文件、请求超时或下载失败时，按备用顺序切换：
  1. GW8SZL / DudeStar
  2. DVBR
  3. VA2DG
  4. Somfueal
  5. KE0ZVD（仅已确认的 Android ARM / ARM64 文件）
- 用户手动选择任何非默认来源后，只使用该来源，不自动切换其他镜像。
- 用户填写自定义来源后，只使用自定义地址，不自动切换其他镜像。
- 只有保持默认 Pizzanbeer 选项时，才启用 GW8SZL → DVBR → VA2DG → Somfueal → KE0ZVD 的自动故障切换。
- 用户自定义来源可以填写目录 URL 或完整插件文件 URL。自定义来源优先，但不可绕过文件校验。

## 已查到的源和依据
- Pizzanbeer：公开应用发布说明明确给出 `http://pizzanbeer.net/droidstar/plugins/`；上游声码器插件项目 README 也给出 `http://pizzanbeer.net/plugins/`。
- GW8SZL：社区资料给出 `http://dudestar.gw8szl.co.uk/Droidstar/` 与 `Vocoder Plugins/` 目录。
- DVBR：`https://cloud.dvbr.net/droidstar/vocoders/` 可见平台插件目录，包含 Android、iOS、Darwin x86_64、Linux ARM/x86、Windows x86/x64；目录页面列出文件修改时间 2025-06-16。
- VA2DG：社区资料列为备用源，路径 `https://va2dg.ca/dl/droidstar/`，需要运行时验证文件列表。
- Somfueal：`http://somfueal.es/DroidStar/` 页面列出多平台文件，并说明文件来自 pizzanbeer.net。
- KE0ZVD：`https://ke0zvd.com/droidStar/vocoder_plugin.android.arm` 与 `...android.arm64` 两个 Android 直链已被社区资料列出；它不是全平台镜像。
- KAPIHAN：资源页列出 2021 年旧文件清单并指向 Pizzanbeer；作为参考索引，不作为独立自动镜像。

## 文件命名和 ABI
沿用上游声码器插件的文件命名习惯，例如：
- `vocoder_plugin.android.arm`
- `vocoder_plugin.android.arm64`
- `vocoder_plugin.darwin.x86_64`
- `vocoder_plugin.ios.arm64`
- `vocoder_plugin.linux.arm` / `.arm64` / `.i386` / `.x86_64`
- `vocoder_plugin.winnt.i386` / `.x86_64`

不能因为设备 CPU 是 ARM64，就擅自把 Linux ARM64 插件用于 Android ARM64；平台 ABI 不同。当前已查到的历史文件清单并不覆盖 Windows ARM64、macOS ARM64、Android x86/x64 等全部目标。没有明确匹配的文件时必须报告“不支持/未找到兼容构建”，不能拿相近架构文件冒充兼容。

## 安全要求
Pizzanbeer 与 GW8SZL 的公开目录使用 HTTP。HTTP 下载原生可执行插件存在中间人篡改风险。正式版本不得下载完成后直接加载：
1. 下载到临时目录。
2. 计算 SHA-256。
3. 与受信任的签名清单比对；清单由项目维护者通过独立私钥签名，应用内固定公钥。
4. 如镜像提供相同版本文件，至少进行跨镜像哈希交叉验证；但交叉验证不能替代数字签名。
5. 验证平台、CPU 架构、插件 ABI、文件大小和许可证。
6. 验证全部通过后原子安装；失败回滚到上一个可用版本。
7. 每次启动都检查版本与哈希；文件未变化且校验通过时不重复下载。
8. 失败时保留旧版并记录来源、URL、状态码、哈希、时间和错误。

**重要：** 目前找到的是社区公开下载地址，不代表这些站点的运营者对 WavePilot 提供授权或安全保证。插件的来源和许可证必须在正式分发前逐一核验。
