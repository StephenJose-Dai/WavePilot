<div align="center">
  <img src="docs/web/icon.png" width="86" height="86" alt="频航图标">
  <h1>频航 WavePilot</h1>
  <p><strong>面向数字业余无线电的跨平台客户端</strong></p>
  <p>连接节点，查看发言台站，按时间回看多人通联。</p>
  <p>
    <a href="https://stephenjose-dai.github.io/WavePilot/"><b>下载中心</b></a> ·
    <a href="https://stephenjose-dai.github.io/WavePilot/manual.html"><b>使用手册</b></a> ·
    <a href="https://github.com/StephenJose-Dai/WavePilot/releases">GitHub Releases</a> ·
    <a href="https://github.com/StephenJose-Dai/WavePilot/issues">反馈问题</a>
  </p>
  <p>
    <a href="https://github.com/StephenJose-Dai/WavePilot/actions/workflows/wavepilot.yml"><img alt="构建状态" src="https://github.com/StephenJose-Dai/WavePilot/actions/workflows/wavepilot.yml/badge.svg"></a>
    <a href="https://github.com/StephenJose-Dai/WavePilot/releases/latest"><img alt="正式版本" src="https://img.shields.io/github/v/release/StephenJose-Dai/WavePilot?label=Release&amp;color=087e73"></a>
    <a href="https://github.com/StephenJose-Dai/WavePilot/stargazers"><img alt="GitHub Stars" src="https://img.shields.io/github/stars/StephenJose-Dai/WavePilot?style=flat&amp;color=29857d"></a>
    <img alt="技术栈" src="https://img.shields.io/badge/Tauri_2-Rust-123752">
  </p>
</div>

![频航桌面控制台，可查看所选节点、通话组、当前发言者和双方位置](docs/web/console.png)

**源码版本 <!-- build -->26.12.13.0003<!-- /build --> · 测试阶段**　当前可测试 DMR 节点登录、心跳、来话帧解析及多人日志。DMR 已接入实验性语音收发和[当前节点活动统计](docs/TGID-ACTIVITY.md)，尚未完成实网验证。DMR 支持分段录音，其他协议的 PTT 和通联录音暂不可用。编译、使用和分发前请阅读 [声码器声明](NOTICE.md)。截图来自客户端界面，使用测试数据。

[快速入门](#快速入门) · [平台与安装](#平台与安装) · [功能与界面](#功能与界面) · [编译](#编译) · [自动发布与更新](#自动发布与更新) · [Star 趋势](#star-趋势)

## 快速入门

1. 到 [下载中心](https://stephenjose-dai.github.io/WavePilot/#downloads) 选择设备和架构，或从 [GitHub Releases](https://github.com/StephenJose-Dai/WavePilot/releases/latest) 下载安装包。首次发布前可以使用 [GitHub Actions 自行编译](#编译)。
2. 安装并启动客户端，允许系统定位。首次发射时可授权麦克风，监听不采音。按 [首次连接说明](https://stephenjose-dai.github.io/WavePilot/manual.html#connect) 配置呼号、数字 ID、通话组及节点凭据。
3. 在「电台控制台」连接选定节点，收到来话后查看发言台站。打开「通联记录」，点击会话查看每段发言，可全部展开或全部收起，按网关 ID 搜索或导出 CSV。

## 平台与安装

点击平台名称进入对应的下载页。也可直接打开 [最新正式版](https://github.com/StephenJose-Dai/WavePilot/releases/latest) 或 [历史版本](https://github.com/StephenJose-Dai/WavePilot/releases)。尚无正式版时可以自行编译。

| 平台 | 构建目标 | 安装方式 |
|---|---|---|
| [Windows](https://stephenjose-dai.github.io/WavePilot/?device=Windows#downloads) | Windows 10 x86、x64、ARM64，Windows 11 x64、ARM64 | 运行对应的 NSIS EXE，需要 WebView2。当前不支持 Windows 7 |
| [Windows 免安装](https://stephenjose-dai.github.io/WavePilot/?device=Portable#downloads) | x86、x64、ARM64 | 完整解压后运行 wavepilot.exe，仍需 WebView2 |
| [Linux](https://stephenjose-dai.github.io/WavePilot/?device=Linux#downloads) | x86、x64、ARMv7、ARM64 | DEB、RPM、AppImage，含树莓派对应架构。玲珑 UAB 限 x64 和 ARM64，见[系统依赖](docs/manual.html#linux) |
| [原生鸿蒙 NEXT](https://stephenjose-dai.github.io/WavePilot/?device=HarmonyNext#downloads) | 手机和平板 ARM64 · API 12+ | 独立 HAP，需签名和设备登记。详见[原生安装指南](docs/HARMONY-NEXT.md) |
| [鸿蒙兼容设备](https://stephenjose-dai.github.io/WavePilot/?device=HarmonyOS#downloads) | 仅支持 APK 的设备 | HarmonyOS-APKCompat-Phone / Pad，与相应 Android 通用包相同，不含原生 HAP |
| [macOS](https://stephenjose-dai.github.io/WavePilot/?device=macOS#downloads) | Intel 与 Apple Silicon | 打开 Universal DMG，拖入「应用程序」。默认本地签名，未公证 |
| [iPhone](https://stephenjose-dai.github.io/WavePilot/?device=iPhone#downloads) | iOS 15+，ARM64 | iPhone 专用 IPA，默认需个人重签 |
| [iPad](https://stephenjose-dai.github.io/WavePilot/?device=iPad#downloads) | iPadOS 15+，ARM64 | iPad 专用 IPA，默认需个人重签 |
| [Android 手机](https://stephenjose-dai.github.io/WavePilot/?device=Android#downloads) | Android 7.0+ | Android 系列已签名 APK |
| [Android 平板](https://stephenjose-dai.github.io/WavePilot/?device=AndroidPad#downloads) | Android 7.0+ | AndroidPad 系列已签名 APK，独立应用数据 |

**Android 怎么选？** 每个系列都有 `armeabi-v7a`、`arm64-v8a`、`x86`、`x86_64` 和 `universal`。不确定时选同一系列的通用版。手机包名为 `club.daishenghui.wavepilot`，平板包名为 `club.daishenghui.wavepilotpad`。能否安装还受设备策略、开发者验证与 WebView 支持影响。

**iPhone 和 iPad 怎么安装？** 默认编译无需提供 Apple 开发者证书。名称带 `Unsigned` 的 IPA 必须在安装前用自己的账户签名，不能直接在 Safari 打开安装。可使用 Mac 上的 Xcode 个人团队，或按 [个人签名安装指南](https://stephenjose-dai.github.io/WavePilot/manual.html#apple) 操作。免费个人团队的描述文件通常 7 天到期。可选的 Ad Hoc 构建只适用于登记设备。

**下载后请先校验。** 从同一 Release 取得 `SHA256SUMS.txt`，将同名文件摘要与本地结果对照。Windows 可使用 `Get-FileHash 文件名 -Algorithm SHA256`，macOS 可使用 `shasum -a 256 文件名`。若系统提示恶意软件或校验不符，请停止安装。

## 功能与界面

### 实时发言与多人通联

| 字段 | 含义 |
|---|---|
| Callsign | 当前发言台站呼号，可在获得源 ID 后补全 |
| SrcID | 本段发言的源 ID |
| DestID | 本段目标 ID，可能是通话组或个人 |
| GWID | 节点报告的网关 ID |
| Info | DMR 时隙、组呼或私呼及十六进制帧序号。组号看 DestID |

控制台显示当前发言者。一次连接内的发言按时间分段，主记录概括会话，详情保留每个台站的发言次数、时长和各段 ID。协议没有提供的字段会留空或显示破折号。

| 实时面板 · 深色 | 会话详情 · 浅色 |
|---|---|
| [![实时台站字段](docs/web/live.png)](docs/web/live.png) | [![参与台站与发言明细](docs/web/segments.png)](docs/web/segments.png) |

### 手机与平板

移动端使用触控布局，隐藏桌面标题栏。iPhone 和 iPad 使用独立的设备目标。点击下图可以查看原始尺寸。

<table><tr><th width="25%">iPhone · 竖屏</th><th>iPad · 横屏</th></tr>
<tr><td><a href="docs/web/iphone.png"><img src="docs/web/iphone.png" alt="iPhone 浅色控制台"></a></td><td><a href="docs/web/ipad.png"><img src="docs/web/ipad.png" alt="iPad 横屏操作台"></a></td></tr></table>

### 节点、地图与桌面操作

- **服务器与身份**　首次安装可浏览 9 种协议的 334 个内置节点。联网可同步目录，也可手动添加节点。IAX 需填写运营方提供的地址。DMR 登录后能否收到目标通话组的数据，取决于服务器路由和订阅情况。
- **地图与位置**　控制台和位置页共用所选地图。加载失败时可点「重新加载」，不会改用其他地图服务。实时坐标与登记地址分开展示。缺少对方 GPS 时完整显示登记地，能确定所属地区时显示对应标记。**每次启动默认在 DMR 发射时共享有效的本机坐标**，可在「位置与地图」关闭。其他台站和节点可能保存坐标。系统与通联日志会记录获得的坐标。
- **窗口与启动**　桌面自绘窗口支持置顶、最小化、最大化。点击 X 选「是」退出，选「否」隐藏到可用的托盘。开机自启与启动时自动连接分别设置，IPv6 优先默认开启。
- **账户与隐私**　在「账户与身份」保存 API 凭据，可选记住对应节点密码。配置与通联日志分别加密存放。公网出口 IP 查询使用 ipify，失败时尝试 icanhazip。呼号、位置、地图及天气查询也可能请求第三方服务。请勿在 Issue 中公开密码、精确位置或令牌。

| 协议 | 当前原生实现范围 |
|---|---|
| DMR | 登录、心跳、DMRD 帧元数据和发言分段 |
| M17、YSF、P25、NXDN、REF、XRF、DCS | 部分控制或接收格式，覆盖程度因协议而异 |
| FCS、IAX2 | 分别为连接与注册测试 |

更多说明见 [启动与操作](docs/STARTUP.md)、[通联日志](docs/QSO-SESSION-LOGGING.md)、[位置与地图](docs/LOCATION-AND-MAP.md) 和 [验证范围](docs/VERIFICATION.md)。

## 编译

### 推荐方式 · GitHub Actions

打开 [WavePilot Packages](https://github.com/StephenJose-Dai/WavePilot/actions/workflows/wavepilot.yml)，点击 **Run workflow**。在自己的仓库使用时，请先完整上传源码，确保 `.github/workflows/wavepilot.yml` 在默认分支。

| 参数 | 用途 |
|---|---|
| `version` | 例如 `26.12.13.0900`，仅构建可留空，正式发布必填 |
| `publish` | 默认关闭。启用后全部选定平台构建和校验通过才发布 |
| `iphone`、`ipad` | 默认都开启。可单独选择设备 |
| `apple_ad_hoc` | 默认关闭。仅在有证书、描述文件且确认设备隐私时打开 |
| `notes` | 客户端更新提示 |
| linux | 默认开启，生成四种架构的 DEB 和 RPM |
| appimage | Linux 附加免安装版，默认开启 |
| linglong | Linux 附加玲珑 UAB，仅 x64 和 ARM64，默认开启 |
| release_body | 本次 Release 的 Markdown 正文，换行可输入 \n。留空时优先读 docs/releases/版本号.md，再用 notes，最后由 GitHub 自动生成 |

本地构建 Linux 请使用独立源码副本，准备 Docker 和 Node.js。执行以下命令，替换所需版本号及架构（x86、x64、armv7、arm64）。

```bash
export WP_VERSION=26.12.13.2000 GITHUB_REPOSITORY=StephenJose-Dai/WavePilot
python3 scripts/ci/release.py configure desktop
docker run --rm -v "$PWD:/src" -w /src -e WP_VERSION debian:bookworm bash scripts/ci/linux.sh arm64
# 可选，需要安装 squashfs-tools 和 desktop-file-utils
python3 scripts/ci/linux_extra.py appimage arm64
python3 scripts/ci/release.py hashes
```

首次试编译不必配置密钥。下载本次运行底部的 **Artifacts**，解压后按平台安装或重签。正式发布前要先生成并保存 Android 长期签名。参见 [发布配置和常见错误](docs/WavePilot-GitHub-Setup.md)。

### 地图服务和卫星影像

编辑根目录 `map-build.json`。`provider` 支持 `tianditu`、`amap`、`both`，`satellite` 还支持 `none`。当前配置启用高德和天地图，两者均支持卫星影像。双地图版默认高德。

在 [Actions Secrets](https://github.com/StephenJose-Dai/WavePilot/settings/secrets/actions) 添加 `TIANDITU_KEY`。如需高德标准图可沿用 `AMAP_KEY`，高德卫星另配 `AMAP_JS_KEY` 和 `AMAP_SECURITY_CODE`。详见[地图配置与验证](docs/MAP-LAYERS.md)。启用的密钥会进入安装包，请设置用量限制。

### 本地环境

准备 Git、Node.js 24、Python 3.12、Rust stable 与 [Tauri 平台依赖](https://v2.tauri.app/start/prerequisites/)。以下命令使用项目根目录，部分系统需把 `python` 改为 `python3`。

```bash
git clone https://github.com/StephenJose-Dai/WavePilot.git
cd WavePilot
npm ci --ignore-scripts
npm run dev
```

本地查看下载页和使用手册时，运行以下命令，然后访问 [本地下载页](http://localhost:8080/)。

```bash
python -m http.server 8080 --bind 127.0.0.1 --directory docs
```

### Windows

安装 Visual Studio C++ 桌面开发工具、Windows SDK、WebView2 和 Strawberry Perl。SQLCipher 随应用编译，Windows 和 Android 构建使用随依赖编译的 OpenSSL，Apple 平台使用 CommonCrypto。ARM64 还需要对应的 MSVC ARM64 工具。按需执行其中一条构建命令。

```powershell
rustup target add i686-pc-windows-msvc x86_64-pc-windows-msvc aarch64-pc-windows-msvc
node scripts/prepare-map-config.mjs
npm run tauri -- icon WaveTrail-App-Icon.png
npm run tauri -- build --target x86_64-pc-windows-msvc --bundles nsis
npm run tauri -- build --target i686-pc-windows-msvc --bundles nsis
npm run tauri -- build --target aarch64-pc-windows-msvc --bundles nsis
```

输出位置为 `src-tauri/target/<目标>/release/bundle/nsis/`。

Windows 安装包使用 Visual Studio 中对应架构的 Visual C++ 运行库。请在 Visual Studio Installer 中保留最新的 **C++ v14 Redistributable** 组件。Tauri 根据 [Windows 打包配置](src-tauri/tauri.windows.conf.json) 将 DLL 部署到主程序旁，WebView2 沿用系统运行时。GitHub Actions 自动用 7-Zip 检查每个安装包内主程序和运行库的架构，并核对帮助及许可文件。更新本地运行库时请使用最新工具链重新打包。

#### Windows 数据存放位置

按 Win + R 输入 `%LOCALAPPDATA%\roc.tw.wavepilot`。打开 `Data` 子目录可见两个加密的 SQLite 文件。详见 [Windows 数据说明](docs/Windows-Data.txt)，安装后也可打开 `Help\WavePilot.txt`。

### 加密存储与旧版升级

| 数据文件 | 内容 |
| --- | --- |
| `Data/config.sqlite3` | 账户资料、偏好、节点、目录缓存、日志保留策略、已记住的密码和 API 凭据 |
| `Data/logs.sqlite3` | 通联会话、逐段发言、系统运行、服务器连接、插件下载、错误与警告 |

- 每个客户端首次运行时使用系统安全存储保护密钥材料，两个库使用不同密钥。Windows 使用凭据管理器，macOS、iPhone 和 iPad 使用钥匙串，Android 手机和平板使用 Android Keystore。无需配置数据库用的 GitHub Secret。开机启动项由操作系统管理。
- 同一安装身份覆盖升级时自动迁移旧版配置和历史。首次使用旧的已记住节点密码时按节点迁入。旧版只保留在内存中的 API 凭据需重新填写一次。详见 [存储与升级说明](docs/STORAGE.md)。
- 在「系统日志」点击「清屏」只隐藏当前分类已有的记录。新日志继续显示。点「恢复显示」或重新启动可恢复视图，导出仍含被隐藏的记录。日志保留策略独立执行。
- **卸载、换机或重置系统前请先导出所需的通联和日志。** 导出件为明文。仅有数据库文件无法在另一设备上恢复数据，丢失系统密钥也无法解密。

### macOS

在 Mac 上安装 Xcode 命令行工具。以下示例生成双架构 DMG，并使用本地签名。

```bash
rustup target add x86_64-apple-darwin aarch64-apple-darwin
node scripts/prepare-map-config.mjs
npm run tauri -- icon WaveTrail-App-Icon.png
APPLE_SIGNING_IDENTITY="-" npm run tauri -- build --target universal-apple-darwin --bundles app,dmg
```

输出位置为 `src-tauri/target/universal-apple-darwin/release/bundle/dmg/`。

### Android 手机与平板

以下使用 Linux 或 macOS 的 Bash。准备 JDK 21、Android SDK 平台包 `platforms;android-37.0` 和 `platforms;android-36`、Build Tools 37.0.0 和 36.0.0、NDK 28.2.13676358，正确设置 `ANDROID_HOME`。脚本会写入版本、包名和生成工程，建议每个目标用独立的干净源码副本。先运行 `npm ci --ignore-scripts`。

```bash
export GITHUB_REPOSITORY=StephenJose-Dai/WavePilot
export WP_VERSION=26.12.13.0900
export FLAVOR=android
export PUBLISH=false
export NDK_HOME="$ANDROID_HOME/ndk/28.2.13676358"
export ANDROID_NDK_HOME="$NDK_HOME"
export ANDROID_NDK_ROOT="$NDK_HOME"
export PATH="$NDK_HOME/toolchains/llvm/prebuilt/linux-x86_64/bin:$PATH"
rustup target add aarch64-linux-android armv7-linux-androideabi i686-linux-android x86_64-linux-android
python3 scripts/ci/release.py configure "$FLAVOR"
npm run tauri -- android init --ci --skip-targets-install
npm run tauri -- icon WaveTrail-App-Icon.png
python3 scripts/ci/mobile.py android-init
npm run tauri -- android build --ci --apk --split-per-abi
npm run tauri -- android build --ci --apk
python3 scripts/ci/mobile.py android-sign "$FLAVOR"
```

构建平板版时将 `FLAVOR` 改为 `androidpad`，在另一份干净副本重跑。输出在 `out/`。没有长期密钥的本地测试运行会临时自签，不适合后续覆盖更新。

### iPhone 与 iPad

需在 Mac 安装完整 Xcode、iOS SDK、XcodeGen 和 CocoaPods。使用新源码副本并运行 `npm ci --ignore-scripts`。默认不提供发布证书。

```bash
export GITHUB_REPOSITORY=StephenJose-Dai/WavePilot
export WP_VERSION=26.12.13.0900
export DEVICE=iphone
export IOS_SIGNED=false
rustup target add aarch64-apple-ios
python3 scripts/ci/release.py configure "$DEVICE"
npm run tauri -- ios init --ci
npm run tauri -- icon WaveTrail-App-Icon.png
python3 scripts/ci/mobile.py apple-init "$DEVICE"
npm run tauri -- ios build --ci --target aarch64 --no-sign
python3 scripts/ci/mobile.py apple-collect "$DEVICE"
```

构建 iPad 时将 `DEVICE` 改为 `ipad`。待重签的 IPA 位于 `out/`。若使用个人团队部署，初始化后打开 `src-tauri/gen/apple/` 下的 Xcode 工程或工作区，配置自己的唯一 Bundle ID 和自动签名，再选择真机运行。

### 回归测试

```bash
node --test tests/map-config.test.mjs
python tests/release_test.py
cargo test --locked --manifest-path tests/feed/Cargo.toml
cargo test --locked --manifest-path tests/radio/Cargo.toml
python -m pip install playwright
python -m playwright install chromium
python tests/ui.py
python tests/site.py
```

## 自动发布与更新

正式发布前运行 `python scripts/setup-android.py` 生成免费的自签名密钥。把四项密钥配置到 GitHub Actions Secrets，并离线备份 JKS 与密码。完整操作见 [配置教程](docs/WavePilot-GitHub-Setup.md)。

原生 HAP 默认参与构建，输出手机和平板通用的待签名开发预览包。请先查看[鸿蒙和 Apple 安装指南](docs/HARMONY-NEXT.md)。

全选生成 36 个包，包括 3 个 EXE、3 个免安装 ZIP、1 个 DMG、10 个 Android APK、2 个鸿蒙兼容 APK、1 个原生鸿蒙开发预览 HAP、2 个 IPA 和 14 个 Linux 包（4 DEB、4 RPM、4 AppImage、2 玲珑 UAB）。每包附同名 .sha256，保留 SHA256SUMS.txt、latest.json 和签名更新所需的 .sig、macOS .app.tar.gz。源码使用 GitHub 自动生成的 Source code (zip)。
- 客户端在「关于软件 → 软件更新」检查正式版，启动后检查并在运行期间每 6 小时重查。自动检查可关闭，也可手动触发。确认更新后才会下载或打开对应页面。
- 开启桌面更新签名后，程序在安装前验证版本与签名。未配置时，用户通过系统下载安装。Android 使用同一签名升级，iPhone 与 iPad 仍需按签名渠道处理。
- 下载中心和手册使用 GitHub Pages。首次在 **Settings → Pages → Deploy from a branch** 选择默认分支和 `/docs` 目录。下载页从 GitHub 的 Latest Release 读取实际附件，不需要维护下载 URL。

## Star 趋势

<a href="https://www.star-history.com/?repos=StephenJose-Dai%2FWavePilot&amp;type=date">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="https://api.star-history.com/chart?repos=StephenJose-Dai%2FWavePilot&amp;type=date&amp;legend=top-left&amp;theme=dark">
    <source media="(prefers-color-scheme: light)" srcset="https://api.star-history.com/chart?repos=StephenJose-Dai%2FWavePilot&amp;type=date&amp;legend=top-left">
    <img alt="WavePilot GitHub Star 数量随日期变化的折线图" width="100%" src="https://api.star-history.com/chart?repos=StephenJose-Dai%2FWavePilot&amp;type=date&amp;legend=top-left">
  </picture>
</a>

图表由 Star History 加载公开仓库数据。若图片暂时无法显示，可查看 [Star 记录](https://github.com/StephenJose-Dai/WavePilot/stargazers)。

## 许可与贡献

原创部分采用 [频航 WavePilot 非商业源码共享许可协议（草案）](LICENSE.zh-CN.md)。第三方组件遵循各自许可，详见 [NOTICE](NOTICE.md)。提交问题时请附版本、系统、架构、复现步骤及脱敏日志。

© 2026 戴戴的Linux
