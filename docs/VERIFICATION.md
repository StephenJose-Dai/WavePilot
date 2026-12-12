# 26.12.13.0003 验证记录

本版直接对客户端入口和两个 GitHub Pages 页面做回归测试。复现步骤见 [项目 README](../README.md#回归测试)。

| 范围 | 本地结果 |
|---|---|
| 启动与客户端 | 115 项通过。首次启动只提供检查权限和退出。旧缓存与旧标记不能跳过拒绝授权的状态。未登录时不自动生成通联记录。 |
| 网站 | 40 项通过。检查下载目标、版本接口异常、首次连接指南、手册搜索及手机与平板布局。 |
| 地图配置 | 4 项通过。检查单 Key、配套安全密钥、未配置、非法输入、保留本地文件及站点隔离。 |
| 发布逻辑 | 9 项通过。包含旧版文件残留时的归档排除测试。 |
| Rust | 5 项更新清单检查与 8 项协议测试通过。 |
| Windows | Windows x64 GNU 交叉编译成功。工作流通过 actionlint 检查。 |

客户端截图使用隔离测试环境中的示例台站、模拟系统接口和网络事件。测试没有连接真实电台、修改系统启动项、读取真实密钥或发布 GitHub Release。各平台仍需在实际系统上验证安装、登录和升级。

## 历史验证记录

以下内容用于追溯旧版结果，历史版中的独立网页、截图和相关脚本已在当前版本移除。

# 26.12.12.2355 验证记录

- 工作流通过 actionlint 检查。用随机测试值模拟桌面、Android、Android Pad、iPhone、iPad 构建配置。Windows x64 GNU 交叉编译通过，验证单 Key 测试配置已嵌入程序。由此也可以确认客户端凭据可提取。
- 4 项地图配置测试通过，覆盖旧版单 Key、配套安全密钥、空配置、配置异常、保留本地文件和网页演示隔离。临时仓库在包含测试凭据的情况下运行源码归档，检查 ZIP 内的所有文件均未包含测试值。
- 114 项应用界面检查和 40 项网站检查通过。浏览器拦截外部流量，模拟高德脚本与地图加载完成事件、脚本错误、初始化超时、重试和公共底图。另有 8 项打包、5 项更新清单和 8 项协议测试通过。
- 未使用真实高德 Key，未运行远程 GitHub Actions、真机安装或公网地图授权验证。实际授权、配额和 WebView 兼容性请按 [高德地图验证步骤](MAP-LAYERS.md) 检查。

# 26.12.12.2321 验证记录

- 工作流通过 actionlint 规则检查。Windows x64 GNU 交叉编译成功，未在 Windows 运行安装程序。
- 8 项打包测试、5 项更新清单测试、8 项协议测试均通过。使用临时 JKS 验证了免费签名助手能生成与复用密钥。没有写入远程仓库 Secrets。
- 应用界面 105 项检查通过。浏览器模拟移动系统只列出音频输入设备的情况，另测了 iPhone 和 iPad 的个人重签提示。网页的 40 项检查覆盖 17 个目标映射、4 个视口宽度、12 个手册章节、演示及发布页异常处理。
- 命令见 [项目 README](../README.md#编译)。浏览器测试使用模拟 Tauri 和 GitHub API。屏幕截图来自项目自带模拟界面，非移动设备实机照片。
- 本地验证不包含 GitHub 托管运行器、Apple 真机签名、系统安装、麦克风实测、实际公网通联、Pages 公开部署或生产更新。使用前应按平台做安装与升级验证。

以下为历史版本记录。

# 26.12.12.2254 验证记录

- Windows x64 GNU 交叉编译通过，包含更新模块的 Rust 测试编译通过。在临时仓库注入测试仓库名、版本和公钥后，Tauri CLI 也成功交叉编译了带版本号的 Windows x64 程序（--no-bundle）。
- 运行 `python tests/release_test.py` 的 6 项打包测试、`cargo test --locked --manifest-path tests/feed/Cargo.toml` 的 4 项更新清单测试和原有 8 项协议测试，均通过。
- Chromium 模拟系统接口和网络，`python tests/ui.py` 返回 95 项 PASS，包括关闭自动检查、暂缓、重新检查、升级前断连、签名失败、手机尺寸与外部下载。
- 工作流通过 actionlint 1.7.9。临时 Git 仓库使用测试附件和临时 Tauri 密钥演练签名，验证了 16 个更新目标。修改测试附件后验签拒绝通过，关闭 iPad 和不使用更新签名的路径也已独立验证。草稿发布过程使用模拟 GitHub 响应。
- 未在用户 GitHub 仓库运行工作流或发布版本，未完成 Windows NSIS、macOS DMG、Android APK、iPad IPA 的系统安装或真机升级测试。实机验证步骤见 [发布说明](WavePilot-GitHub-Setup.md)。

以下保留上一版的测试记录。

# 26.12.12.2231 验证记录

本次在 Linux 上构建 Windows x64 可执行文件。未连接公网节点，未操作用户的系统启动项。浏览器测试使用 Chromium，模拟系统权限、Tauri 命令及网络应答，六个预览尺寸共享同一台浏览器。以下结果不代表六种设备真机测试。

## 可复现命令

在工程根目录运行。界面测试需 Python Playwright 与 Chromium，可用 CHROMIUM 环境变量指定可执行文件。交叉编译需 Rust Windows GNU 目标与 MinGW-w64。

```sh
cargo test --locked --manifest-path tests/radio/Cargo.toml
python3 tests/ui.py
cd src-tauri
cargo check --locked --tests --target x86_64-pc-windows-gnu
cargo build --locked --release --features tauri/custom-protocol --bin wavepilot --target x86_64-pc-windows-gnu
```

## Rust 协议测试 · 8 项通过

```text
test tests::dmr_info_frame_number ... ok
test tests::no_short_or_data_packets ... ok
test tests::reject_invalid_account ... ok
test tests::split_headers ... ok
test tests::dmr_rejected_never_online ... ok
test tests::iax_registration ... ok
test tests::reflector_logins ... ok
test tests::dmr_link_flow ... ok
```

## 界面与模拟接口 · 84 个检查点通过

```text
PASS desktop preview starts unpinned
PASS desktop pin preview is labeled
PASS Escape cancels close on access gate
PASS screenshot fields
PASS maximize / restore
PASS hide keeps connection
PASS preview retains pin after minimize, maximize and tray
PASS late per-stream metadata does not overwrite a later call
PASS new speaker survives late identity, literal zero and text
PASS no stale values for missing IDs
PASS TX source and destination
PASS search old gateway and show latest segment
PASS individual RX/TX timeline
PASS CSV columns and content
PASS preview remembers pinned state
PASS preview unpins
PASS saved TGID, startup preference, history after reload
PASS automatic connection can be disabled
PASS exit closes session
PASS desktop-only pin on windows
PASS window controls only on desktop windows
PASS controls and readable IDs on windows
PASS centered transmit panel on windows
PASS interactive location map fits windows
PASS desktop-only pin on macos
PASS window controls only on desktop macos
PASS controls and readable IDs on macos
PASS centered transmit panel on macos
PASS interactive location map fits macos
PASS desktop-only pin on ipad-landscape
PASS window controls only on desktop ipad-landscape
PASS controls and readable IDs on ipad-landscape
PASS centered transmit panel on ipad-landscape
PASS interactive location map fits ipad-landscape
PASS desktop-only pin on ipad-portrait
PASS window controls only on desktop ipad-portrait
PASS controls and readable IDs on ipad-portrait
PASS centered transmit panel on ipad-portrait
PASS interactive location map fits ipad-portrait
PASS desktop-only pin on android-tablet
PASS window controls only on desktop android-tablet
PASS controls and readable IDs on android-tablet
PASS centered transmit panel on android-tablet
PASS interactive location map fits android-tablet
PASS desktop-only pin on android-phone
PASS window controls only on desktop android-phone
PASS controls and readable IDs on android-phone
PASS centered transmit panel on android-phone
PASS interactive location map fits android-phone
PASS restore desktop title after switching from phone
PASS IPv6 preferred in both controls and connection request by default
PASS IPv6 quick switch syncs secondary control
PASS two live positions, link and distance in location map
PASS console map keeps layer and zoom
PASS locate own station in same page
PASS fit both from location page
PASS no stale position when speaker changes
PASS manual IPv6 opt-out persists
PASS IPv6 audio switch syncs quick control
PASS desktop default and narrow title bar
PASS failed pin keeps previous setting
PASS unconfirmed pin is not saved
PASS pin from keyboard persists after confirmation
PASS restore pinned on startup without login
PASS reapply after restoring hidden window
PASS unpin native request and save
PASS unpin survives restart
PASS one login request before server ACK (login=True)
PASS native bridge handles ACK and RX
PASS frame wrap and stale frame keep a single segment
PASS last frame saved in history
PASS native tray and OS startup bridge
PASS credential vault request, no plaintext in settings
PASS quit flushes writes
PASS one login request before server ACK (login=False)
PASS native bridge handles ACK and RX
PASS frame wrap and stale frame keep a single segment
PASS last frame saved in history
PASS native tray and OS startup bridge
PASS credential vault request, no plaintext in settings
PASS quit flushes writes
PASS no start on incomplete credentials or disabled setting
PASS no start on incomplete credentials or disabled setting
PASS no uncaught errors
```

## 在线地图单独检查

在 Chromium 中打开单页演示，使用示例位置，分别打开「位置与地图」和「电台控制台」。两次均实际加载 15 / 15 张可见地图瓦片。该项通过测试环境的网络代理访问地图服务，未将任何测试代理写入程序。其他网络和地图服务的可用性可能不同。

## 待实机验证

- 在普通窗口和 WavePilot 之间切换焦点，验证图钉开、关对应的系统窗口层级。再检查最大化、最小化、从托盘恢复和退出后重新启动。系统的全屏独占模式与其他置顶窗口可能影响显示顺序。

- 在 Windows 上验证 WebView2 启动、真实授权与系统凭据保存。
- 用允许测试的实际节点验证登录、心跳、网关值和多人轮流讲话的记录。
- 隐藏到托盘，确认双击程序不弹出第二窗口，并从托盘恢复。
- 打开开机自启，注销后重新登录并确认只启动一次。在同一目录关闭自启后复测。
- macOS、Linux 及移动设备需分别验证系统集成与界面适配。
