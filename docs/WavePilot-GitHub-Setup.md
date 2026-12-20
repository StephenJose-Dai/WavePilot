# WavePilot 多平台打包、发布与客户端更新

适用于源代码包 26.12.13.0003 及基于它发布的版本。推荐使用一个专门的 GitHub 公共仓库，所有平台使用相同的版本号。客户端无需保存 GitHub 令牌。

## 上传源码和启用网站

本项目对应 [StephenJose-Dai/WavePilot](https://github.com/StephenJose-Dai/WavePilot)。请先确认该仓库已创建、可公开访问，并且你有写入权限。把下载的项目 ZIP 解压到新目录，将含 `package.json` 的目录作为仓库根目录。如果从空仓库起步，可在该目录执行以下命令。

```bash
git init -b main
git add .
git status --short
git commit -m "Add WavePilot clients, packaging and documentation"
git remote add origin https://github.com/StephenJose-Dai/WavePilot.git
git push -u origin main
```

如果远端已有文件，请先克隆仓库，把解压后的项目内容复制进去，保留远端已有的 Git 历史和其他文件，查看改动再提交。不要强制覆盖远端。检查 `git status` 中包含 `.github/workflows/wavepilot.yml`、`docs/.nojekyll`、`docs/web` 及 `docs/index.html`、`docs/manual.html`，排除本地凭据和构建目录。只上传 ZIP 不会触发工作流。

如果之前已上传旧版本，请在这次提交中一并删除旧的独立演示 HTML、站点演示页、演示生成脚本和旧截图目录。覆盖同名文件不会自动删除旧页面。确认 `docs` 下仅有下载中心和使用手册两个 HTML 页面。

在仓库 **Settings → Pages → Build and deployment** 中，将 Source 设为 **Deploy from a branch**，选择默认分支（通常为 `main`）和 **/docs**，保存。等 GitHub 的 Pages 构建完成后，用未登录窗口检查以下页面。

- [下载中心](https://stephenjose-dai.github.io/WavePilot/) 会自动读取公开仓库的最新正式版。
- [在线操作手册](https://stephenjose-dai.github.io/WavePilot/manual.html) 支持章节检索和直接打开指定章节。

若 GitHub 为你的个人站点配置了自定义域名，请以 Settings → Pages 中显示的网址为准，并同步更新 README。下载页仅请求 GitHub 的公开 Release API，按文件名和上传状态匹配设备，不保存令牌。未发布、没有匹配文件或者遭遇限流时仍可打开 Releases 页面。以后每次正式发布，无需修改页面。

## 一、第一次运行

1. 解压源码包。将 `WavePilot` 目录**里面的文件**提交到仓库默认分支。仓库根目录应直接看到 `package.json`、`package-lock.json`、`src-tauri`、`ui`、`scripts`、`tests` 和 `.github/workflows/wavepilot.yml`。保留点号开头的目录。工作流会调用项目内脚本，单独上传 YML 或 ZIP 都不能运行。
2. 打开 **Settings → Actions → General**，允许使用 GitHub 官方 Actions。仓库或组织需要允许最后的发布任务使用 `contents: write` 创建标签和 Release。工作流用 GitHub 自带的 `GITHUB_TOKEN`，无须创建个人令牌。只在自己审核过的分支运行含密钥的任务。
3. 打开 **Actions → WavePilot Packages → Run workflow**。首次可以留空版本号，取消勾选发布，保留 iPhone 和 iPad 选项，关闭 Apple Ad Hoc，先检查各项编译结果。任务成功后在本次运行页面的 **Artifacts** 下下载。测试不会创建标签或公开 Release。
4. 第一次正式发布前，按下文配置 Android 长期签名。如果需要在电脑端直接安装更新，建议从第一次发布起就配置 Tauri 更新密钥。无需预先购买 Apple 证书。默认 IPA 由安装者个人重签，仅选择 Ad Hoc 分发时需要证书和登记设备。
5. 再次运行，填入高于所有旧版本的新版本号，填写更新说明，勾选发布。选中的平台全部成功后，工作流自动在所选提交上创建草稿，上传附件，核对名称、数量和大小，再公开并设置为 **Latest**。任一必要构建失败，发布任务都不会执行。

| 运行参数 | 默认 | 用途 |
|---|---|---|
| `version` | 留空 | 仅构建时自动使用北京时间。正式发布必须填写，例如 `26.12.13.0900` 或 `1.2.3` |
| `publish` | 关闭 | 开启后自动创建 GitHub Release。关闭时只生成 Actions 构件 |
| `iphone` | 开启 | iOS 手机，专用 ARM64 IPA |
| `ipad` | 开启 | iPadOS 平板，专用 ARM64 IPA |
| `apple_ad_hoc` | 关闭 | 关闭时 IPA 名称带 Unsigned，需个人重签。开启时必须预先配置 Apple 证书与描述文件 |
| `notes` | 留空 | 发布说明，会显示在客户端确认框，最多使用前 1600 个字符 |

如果看不到 **Run workflow**，先确认工作流已放在默认分支的正确目录，仓库启用了 Actions，操作账号有写入权限。

### 地图服务和卫星影像

编辑根目录 `map-build.json`。`provider` 支持 `tianditu`、`amap`、`both`，`satellite` 还支持 `none`。当前配置启用高德和天地图，两者均支持卫星影像。双地图版默认高德。

在 [Actions Secrets](https://github.com/StephenJose-Dai/WavePilot/settings/secrets/actions) 添加 `TIANDITU_KEY`。地名接口可单独配置 `TIANDITU_SERVICE_KEY`。如需高德标准图可沿用 `AMAP_KEY`，高德卫星另配 `AMAP_JS_KEY` 和 `AMAP_SECURITY_CODE`。详见[地图配置与验证](MAP-LAYERS.md)。启用的密钥会进入安装包，请设置用量限制。

安装包需向所选地图服务发送客户端凭据，使用者仍有可能从包内资源、调试环境或网络请求中获取这些值。请按高德平台支持的范围设置配额、来源限制与用量提醒，注意自定义 WebView 来源与普通网页域名可能不同。若凭据已暴露，请及时在供应商控制台轮换或停用，并更新 Secrets 后重新发版。

## 二、安装包与系统范围

| 安装目标 | 构建文件 | 说明 |
|---|---|---|
| Windows 10 | x86、x64、ARM64 三个 NSIS EXE | 32 位系统选 x86，应用使用 WebView2 |
| Windows 11 | x64 或 ARM64 EXE | 根据处理器选择原生架构 |
| macOS | Universal DMG | 同时包括 Intel x64 和 Apple Silicon ARM64，构建时用 lipo 检查 |
| Android 手机 | Android 系列 5 个 APK | Android 7.0 起，包名 `club.daishenghui.wavepilot` |
| Android 平板 | AndroidPad 系列 5 个 APK | Android 7.0 起，包名 `club.daishenghui.wavepilotpad`，应用名 WavePilot Pad |
| iPhone | ARM64 IPA | iOS 15 起，默认需个人重签 |
| iPad | ARM64 IPA | iPadOS 15 起，默认需个人重签 |

Android 每组含 `armeabi-v7a`（ARM 32 位）、`arm64-v8a`（ARM 64 位）、`x86`、`x86_64`、`universal`。不确定架构就选同系列通用版。两组共用响应式界面，包名和数据目录独立。每个包会核对实际原生库架构、应用 ID、版本号、最低 SDK 和 APK 签名。最低 SDK 只代表安装门槛，实际使用还取决于 WebView、音频和定位能力。

原生 HAP 默认参与构建，输出手机和平板通用的待签名开发预览包。请先查看[鸿蒙和 Apple 安装指南](HARMONY-NEXT.md)。

全选生成 36 个包，包括 3 个 EXE、3 个免安装 ZIP、1 个 DMG、10 个 Android APK、2 个鸿蒙兼容 APK、1 个原生鸿蒙开发预览 HAP、2 个 IPA 和 14 个 Linux 包（4 DEB、4 RPM、4 AppImage、2 玲珑 UAB）。每包附同名 .sha256，保留 SHA256SUMS.txt、latest.json 和签名更新所需的 .sig、macOS .app.tar.gz。源码使用 GitHub 自动生成的 Source code (zip)。

Windows 7 不在当前稳定 Rust 标准 Windows MSVC 目标支持范围内，本工作流采用 Windows 10 起的目标。Windows 11 要求 64 位处理器。这里没有配置 Windows Authenticode 代码签名，系统可能显示未知发布者。Tauri 更新验签与操作系统对应用发布者身份的认证分别配置。

## 三、配置 Android 签名

进入 **Settings → Secrets and variables → Actions**。下文 Secret 填在 **Secrets → New repository secret**，Variable 填在 **Variables → New repository variable**。不要把私钥文件和密码提交到仓库，也不要把密码写进工作流、发布说明或仓库变量。

**推荐的免费方式**　使用 JDK 21 和 Python 3.12，在项目目录执行 `python scripts/setup-android.py`。按提示输入两遍强密码，脚本在用户主目录下的 `.wavepilot` 生成本地长期签名。按提示将 Base64 文本内容、别名及两项密码分别粘贴到下表对应的 Secrets。请先备份 JKS 和密码，删除用于复制的临时 Base64 文本。手机与平板共用该签名。

如果已安装 GitHub CLI 并登录目标仓库的管理员账号，可改用 `python scripts/setup-android.py --upload --repo StephenJose-Dai/WavePilot`。此模式会核对目标仓库、检查是否已存在签名并要求输入完整仓库名，确认后才写入 Secrets。若使用旧 JKS，可加 `--store` 指定仓库外的绝对路径、`--alias` 指定别名。

只选一种生成方式即可。已有正式签名时继续用原密钥。首次创建可在已安装 JDK 的 Windows PowerShell 中执行以下命令。按提示填写密码，把文件放在仓库以外，离线保存备份。

```powershell
$keyStore = Join-Path $HOME 'wavepilot-release.jks'
keytool -genkeypair -keystore $keyStore -storetype JKS -alias wavepilot -keyalg RSA -keysize 3072 -validity 10000
[Convert]::ToBase64String([IO.File]::ReadAllBytes($keyStore)) | Set-Clipboard
```

| Secret 名称 | 填写内容 |
|---|---|
| `ANDROID_KEYSTORE_BASE64` | 上一步复制到剪贴板的整段 Base64，直接粘贴 |
| `ANDROID_KEY_ALIAS` | 使用示例命令时填 `wavepilot` |
| `ANDROID_STORE_PASSWORD` | 密钥库密码 |
| `ANDROID_KEY_PASSWORD` | 别名对应的私钥密码。若设置为与密钥库相同，两项填相同密码 |

两个 Android 系列使用同一份长期签名。测试运行未配置密钥时会使用临时密钥。不同运行的临时签名无法可靠地覆盖安装。验证升级前请先使用长期签名构建初始版。卸载临时测试包会清除该包的本地数据，操作前先导出需要保留的记录。

## 四、让电脑端在确认后下载、验签并安装

在项目根目录运行一次以下 PowerShell 命令。需要 Node.js 和 npm。请为私钥设置密码，保存两份密钥文件和密码，避免后续更换公钥导致已安装客户端无法验证新版。

```powershell
npm ci --ignore-scripts
$updaterKey = Join-Path $HOME 'wavepilot-updater.key'
npm run tauri -- signer generate -w $updaterKey
(Get-Content -Raw "$updaterKey.pub").Trim() | Set-Clipboard
```

把剪贴板的公钥保存到变量后，再复制私钥并保存到 Secret。

```powershell
(Get-Content -Raw $updaterKey).Trim() | Set-Clipboard
```

| 类型 | 名称 | 内容 |
|---|---|---|
| Variable | `TAURI_UPDATER_PUBLIC_KEY` | `.key.pub` 的完整文本 |
| Secret | `TAURI_SIGNING_PRIVATE_KEY` | `.key` 完整文本，保持 CLI 生成的格式，无需再次 Base64 |
| Secret | `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | 生成私钥时设置的密码 |

发布时公私钥必须成对配置。工作流在签名里写入对应的版本号，并在发布前用公钥验证真实附件。签名错误、版本不匹配、错误架构或漏包都将阻止发布。已配置验签的桌面客户端遇到缺失或无效的签名会停止安装。

工作流将每个安装包的字节数和 SHA-256 写入 latest.json 的 artifacts 字段。应用按平台、架构和安装包类型选择文件，在应用内下载并校验。旧清单缺少哈希时，客户端读取同一版本的 SHA256SUMS.txt。下载并校验成功后，客户端会自动打开可交互的安装程序或系统关联程序。macOS 新清单使用另行签名的 DMG，同时保留旧版应用归档。

全部留空时，Windows 安装版打开安装向导，Mac 打开 DMG。同一发布源提供的 SHA-256 用于检查文件完整性，建议发布前配置独立的桌面更新签名。之后启用签名，需要先手动安装一次内置正确公钥的版本。Tauri 私钥仅用于主程序更新，不用于 APK、Apple 或 Windows 代码签名。

## 五、Apple 签名

### iPhone / iPad · 默认个人重签

无 App Store 发布计划时，保留 `iphone` 和 `ipad` 为开启状态，关闭 `apple_ad_hoc`。工作流在两个干净的 macOS 任务中分别设置 iPhone 和 iPad 设备族，调用 `ios build --no-sign`，核对可执行文件、系统权限、设备族、应用 ID 与版本，生成以下附件。默认不会把设备登记信息嵌入下载包。

- `WavePilot-iPhone-arm64-Unsigned-版本号.ipa`
- `WavePilot-iPad-arm64-Unsigned-版本号.ipa`

两份文件均需个人重签才能在真机上使用。用 Mac + Xcode 时可使用 Apple 个人团队及唯一的应用标识，自动签名后直接运行。已有 IPA 的用户也可以选择兼容的侧载签名工具。免费个人账户的描述文件通常在 7 天后过期，需刷新或重新签名。见 [安装手册](manual.html#apple) 和 [Apple 说明](https://developer.apple.com/support/compare-memberships/)。

### 可选的 Apple Ad Hoc 分发

没有 Apple 发布证书时跳过本节。默认 Bundle ID 为 `club.daishenghui.wavepilot`。在 Apple Developer 中注册相同的 App ID 和测试 iPhone 与 iPad 的 UDID，创建 Apple Distribution 证书，在钥匙串中导出含私钥的 `.p12`。为这些设备及证书生成 Ad Hoc 描述文件。若用自己的 Bundle ID，请在首次发版前同步修改 `src-tauri/tauri.conf.json` 的 `identifier` 和 Apple 开发者后台的 App ID，并检查 Android 手机包名。

| 类型 | 名称 | 内容 |
|---|---|---|
| Variable | `APPLE_DEVELOPMENT_TEAM` | Apple Team ID |
| Secret | `IOS_CERTIFICATE` | 含私钥的 Apple Distribution P12 文件的 Base64 |
| Secret | `IOS_CERTIFICATE_PASSWORD` | 导出 P12 时设置的密码 |
| Secret | `IOS_MOBILE_PROVISION` | Ad Hoc 描述文件的 Base64 |

在 Mac 上可分别执行以下命令并分次粘贴到 GitHub。

```bash
base64 -i distribution.p12 | tr -d '\n' | pbcopy
base64 -i WavePilot.mobileprovision | tr -d '\n' | pbcopy
```

选择 Ad Hoc 时，维护者可用 Apple Configurator 安装到登记的 iPhone 和 iPad。客户端确认更新后打开对应发布页。该流程不上传到 App Store 或 TestFlight。

**公开分发前请检查隐私。** Ad Hoc 描述文件含登记设备的标识。不要在公开仓库上传含私人 UDID 的签名构件。公开分发时推荐保留默认的个人重签模式。

### macOS

默认使用临时本机签名，未经过 Apple 公证，Gatekeeper 可能阻止打开。正式面向用户分发建议使用 Developer ID Application 证书和 Apple 公证。公证时使用与团队匹配的 Apple 账号。

| 类型 | 名称 | 内容 |
|---|---|---|
| Variable | `APPLE_SIGNING_IDENTITY` | 完整证书名称，例如 `Developer ID Application: 姓名 (TEAMID)` |
| Variable | `APPLE_DEVELOPMENT_TEAM` | 所属团队 ID |
| Secret | `APPLE_CERTIFICATE` | Developer ID Application 的 P12 文件 Base64 |
| Secret | `APPLE_CERTIFICATE_PASSWORD` | 导出密码 |
| Secret | `APPLE_ID` | Apple 账号邮箱 |
| Secret | `APPLE_PASSWORD` | Apple 应用专用密码 |

## 六、GitHub 更新源和版本规则

工作流从 `GITHUB_REPOSITORY` 获取实际的 `所有者/仓库名`，写进程序。无须手填 URL、申请个人访问令牌或搭建更新服务器。仓库要允许客户端在未登录状态下读取 Release。若仓库改名或迁移，建议先通过原更新源发布过渡版并验证链接。

```text
https://github.com/OWNER/REPO/releases/latest/download/latest.json
https://api.github.com/repos/OWNER/REPO/releases/latest
```

客户端优先读取第一条地址的清单。获取失败时再查询第二条地址。只接受版本、平台、架构、文件名相符且有校验信息的安装包。启用了桌面验签的版本在回退时还会按发行标签获取签名清单，缺少有效签名会停止更新。草稿和预发布版不参与自动检查。

- 版本推荐沿用 `YY.MM.DD.HHmm`。例如界面显示 `26.12.13.0900`，标签为 `v26.12.13.0900`，Tauri、Cargo、npm 和更新清单内部使用 `26.1213.900`。两种表示按数值顺序比较。也可以从第一版起统一使用 `1.2.3` 这类三段数字版本。
- 三段式的主版本允许 0–99，次版本 0–1999，修订号 0–9999，不允许全零、额外前导零和预发布后缀。可输入可选的 `v` 前缀。Android 的 `versionCode` 由主版本 × 20000000 + 次版本 × 10000 + 修订号计算。
- **正式发布后不要切换到更小的编号体系。** 已经发布 `26.12.13.0900` 后再填 `1.0.0` 会被视为降级。已存在的标签、版本倒退和同版本重复发布均会被拦截。草稿若因上传中断而保留，先检查附件和标签，再决定如何处理。工作流不会覆盖它。
- 安装一次本工作流生成的版本后，进入 **关于软件 → 软件更新** 查看绑定仓库。自动检查默认开启，启动约 3 秒后检查，运行期间每 6 小时检查，恢复联网时重查。应用隐藏时延迟到返回前台。失败后约 15 分钟重试。关闭自动检查后仍可点击 **检查更新**。语音插件更新开关单独生效。
- 选择 **稍后再说** 后，本次运行不会重复自动提示同一版本。手动检查仍可再次查看。点击 **下载更新** 后，客户端显示进度、速度和已下载量、总大小。选择 **后台下载** 可以继续通联。取消后重试会重新开始下载。
- 校验通过后再选择安装方式。仅保存安装包会保留当前通联。Windows 安装版可以覆盖当前版本或打开安装向导。覆盖安装会先保存记录并断开连接。Android 由用户确认是否允许此来源并启动系统安装程序。未签名的 HAP、IPA 只能保存，安装前需完成签名。

## 七、发布后实际验证

1. 使用同一组长期密钥发布 `26.12.13.0900`，安装对应平台的程序并检查「关于软件」里的仓库和版本。用于验证的旧版也要包含应用内下载功能。
2. 发布 `26.12.13.0910`，填入一段容易识别的更新说明。用未登录 GitHub 的浏览器打开上面的清单地址，确认 `displayVersion`、`repository`、`downloads`、`artifacts` 正确。启用了签名时还应有 `platforms` 下的 URL 和签名。
3. 在旧版点击 **检查更新**。先选 **稍后再说**，再手动检查，确认同一版本可以再次弹出。点击 **下载更新**，确认包名、大小和设备对应。下载时检查通联能否继续。先验证「仅保存安装包」，再重新检查并选择安装，更新后再检查应显示已是最新。
4. 测试自动提醒时保持旧版并重新启动，或让其在前台运行到检查间隔。客户端通过轮询检查，关闭应用期间不会接收推送。
5. 只构建没有发布时，不会改变用户的更新源。若 Actions 显示成功但无更新，依次核对 `publish`、Latest 标记、公开访问、当前版本和对应平台附件。不要手动重命名清单中的安装包，也不要把私有仓库的长期令牌打包进客户端。

## 参考资料

- [GitHub 手动运行工作流](https://docs.github.com/en/actions/how-tos/manage-workflow-runs/manually-run-a-workflow)
- [GitHub Releases 接口](https://docs.github.com/en/rest/releases/releases#get-the-latest-release)
- [Rust 目标平台支持范围](https://doc.rust-lang.org/rustc/platform-support.html)
- [Tauri 更新签名与安装](https://v2.tauri.app/plugin/updater/)
- [Tauri Android 签名](https://v2.tauri.app/distribute/sign/android/)
- [Apple Ad Hoc 描述文件](https://developer.apple.com/help/account/provisioning-profiles/create-an-ad-hoc-provisioning-profile/)
- [Tauri macOS 分发签名](https://v2.tauri.app/distribute/sign/macos/)


## 其他参考

- [GitHub Pages 发布目录](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site)
- [Android 应用签名与更新](https://developer.android.com/studio/publish/app-signing)
- [Android 开发者验证要求](https://developer.android.com/developer-verification)
- [Apple macOS 应用安全提示](https://support.apple.com/zh-cn/102445)

## 每次发布单独填写说明

在 Run workflow 填写 release_body。示例为「## 本次更新\n- 改进系统托盘\n- 新增 Windows 免安装版」。客户端摘要填写 notes。若正文较长，可提交与版本对应的 Markdown 文件，如 docs/releases/26.12.13.2000.md，运行时留空 release_body。正文与文件都未提供时会采用 notes，再留空则由 GitHub 自动生成。

勾选 linux 会同时构建四种架构，如果任何一个失败则不会发布。建议先仅构建验证。Actions 运行详情中的 Artifact 由 GitHub 打包，与 Release 原始安装附件分开。

### Linux 安装包选项

勾选 linux 后，appimage 和 linglong 两项分别控制附加格式。取消 linux 会跳过全部 Linux 包。每个分发文件与同名 .sha256 直接上传。下次更新优先下载当前使用的格式和架构。

| 格式 | 适用系统 | 架构 |
|---|---|---|
| DEB | Debian、Ubuntu、麒麟桌面版、统信 UOS 桌面版、Deepin | x86、x64、ARMv7、ARM64 |
| RPM | CentOS、Fedora、openEuler、麒麟服务器版，需图形桌面 | 同上 |
| AppImage | 有兼容系统库的 Linux 桌面，免安装 | 同上 |
| 玲珑 UAB | 已配置玲珑环境的 Deepin 等系统 | x64、ARM64 |

AppImage 在 DEB 载荷外添加官方 Type 2 运行时和 SquashFS，校验运行时摘要、ELF 架构和解包结果。图形库与密钥环依赖见[手册](manual.html#linux)。

玲珑任务获取同架构的 DEB 并校验，通过 scripts/ci/linglong.yaml.in 生成项目。使用官方文档列出的 1.13.8 构建镜像，依赖 org.deepin.base/25.2.2 的 binary 和 develop 模块。后者提供 apt，构建时由 buildext 安装 WebKitGTK 4.1、JavaScriptCoreGTK 4.1 和 libsoup 3 等依赖。缺少模块或运行时检查失败均不可导出。镜像以特权模式在独立的 GitHub 托管临时节点运行，只挂载打包目录，不传入发布凭据。不要在存放私密数据的共享主机上运行此任务。若软件仓库或构建工具不可用，可取消 linglong 后重新运行。

### 更新清单与下载线路

使用完整工作流发布后，最后一步会在同一公共仓库创建或快进更新独立分支 `wavepilot-updates`。分支中只放本次发布的 `latest.json`，不包含源码或密钥。该步骤复用发布作业的 contents 写权限。若分支保护导致这一步失败，已发布的 Release 仍然有效，需检查该步骤日志并恢复分支写权限。仅构建不会改动分支。

上传此版后先安装一次新客户端，旧客户端沿用原有更新逻辑。再发布更高版本，核对下列地址的 displayVersion 和 artifacts 内的 SHA-256。CDN 缓存刷新需要时间。

- https://github.com/StephenJose-Dai/WavePilot/releases/latest/download/latest.json
- https://raw.githubusercontent.com/StephenJose-Dai/WavePilot/wavepilot-updates/latest.json
- https://cdn.jsdelivr.net/gh/StephenJose-Dai/WavePilot@wavepilot-updates/latest.json

公开安装包可通过 gh-proxy.com 和 ghfast.top 下载。公共加速服务可看到请求 IP、平台和版本，应用不会把账号、密码、地图密钥或通联内容发给它们。下载地址由客户端按仓库、版本和机型匹配。校验摘要来自发布清单或 GitHub，启用桌面签名时还会核验签名。切换线路会从头下载，可能增加流量。加速服务的可用性与速度取决于网络。

锁屏验收请用两台设备。接收端连接后锁屏，在第 1、10、30 分钟让另一台发话，核对接收声音、节点心跳和麦克风指示。解锁后确认没有重复播放，再断开连接，确认接收通知消失。还要在移动网络、Wi-Fi 切换及厂商节电策略下分别检查。
