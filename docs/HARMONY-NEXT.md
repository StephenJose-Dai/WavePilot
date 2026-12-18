# WavePilot 手机和平板安装指南

## 先判断文件能不能装

| 文件或入口 | 适用对象 | 怎样安装 |
| --- | --- | --- |
| 维护者提供的官方分发链接 | 获得分发资格的用户 | 在手机或平板上打开，按平台提示确认 |
| HarmonyOS NEXT、Phone-Pad、Unsigned、.hap | 原生鸿蒙开发者预览，手机和平板共用一份 | 维护者先登记设备并签名。未签名时点文件无法安装 |
| HarmonyOS-APKCompat | 仍支持 Android APK 的鸿蒙设备 | 选择 Phone 或 Pad 的 APK |
| iPhone / iPad Ad Hoc IPA | 描述文件中已登记的测试机 | 维护者通过 Apple Configurator、Xcode 或下方工具安装 |
| iPhone / iPad Unsigned IPA | 开发者 | 先签名。系统设置里的「信任」不会续期 |
| macOS DMG | Intel 和 Apple Silicon Mac | 优先使用已签名和公证的版本，打开后拖入「应用程序」 |

### 不公开上架时的选择

不使用商店时，原生鸿蒙手机、平板走设备调试，iPhone、iPad 可走 Ad Hoc。两种方式都需要管理设备与签名。设备登记和签名由维护者完成。不要把密钥库、密码、设备 UDID 或带设备名单的描述文件发送到聊天、公共仓库和公开 Release。

苹果免费个人团队的描述文件有效期为七天。Ad Hoc 需要 Apple Developer Program 和已登记的设备。请在证书或描述文件到期前更新并重新部署。企业内部信任适用于合资格组织的内部应用，仍有定期验证。macOS 可使用 Developer ID 签名和 Apple 公证后从网站分发。

如果可以接受平台审核、通过链接安装，可按资格申请华为非公开发布（需企业开发者账号）或 Apple Unlisted App。两者都要走对应平台的发布流程。审批通过后，把官方安装链接填入 docs/web/install-links.js 的 HarmonyNext、iPhone、iPad 项。三种语言的下载页会优先引导用户打开官方链接。留空时显示实际 Release 附件。切勿把调试 HAP 当成商店发布的 APP 包。

## 维护者一次配置

### 鸿蒙手机和平板

1. 使用官方 DevEco Studio 的 SDK、JDK 17 或更新版本和 Python 3.11+。将 DEVECO_SDK_HOME 指向包含 default 目录的 sdk 文件夹。Windows 启动器会尝试默认安装位置。
2. 应用标识是 tw.roc.wavepilot。若已占用，先在自己的华为账号下登记可用的标识，并同步修改 harmony/AppScope/app.json5 和 scripts/ci/harmony.py 中的 BUNDLE，重新构建。后续升级保持同一标识、签名密钥和递增的版本号。
3. 用维护者的华为账号登记调试手机和平板的 UDID。为这个应用生成包含两台设备的调试 Profile。将匹配的一个 ECDSA 密钥库 .p12、一个 .cer 和一个已签名 .p7b 存入仓库之外的专用目录。可将 WAVE_SIGN_DIR 指向该目录，WAVE_KEY_ALIAS 填为密钥别名。不要把密码写入脚本。
4. 在设备上开启开发者模式、USB 调试并授权维护者的电脑。每次只接一台设备。Windows 将 HAP 拖到源码根目录的 install-harmony.cmd 上。根据提示输入密码。程序先验证同目录内的 SHA-256 文件（如有），签名、验签再调用 hdc 安装。更换设备时重复这一步。已经签名的包请清空 WAVE_SIGN_DIR 后安装。

其他平台也可在源码根目录运行下列命令。将示例路径替换为实际文件。签名发生在本地，JDK 的参数临时文件随工具退出删除。可使用 DevEco Studio 的签名界面处理限制更严格的签名环境。

~~~bash
python3 scripts/ci/install_device.py /path/WavePilot-Unsigned.hap --sign /path/private-signing
~~~

只签名并生成供已登记设备使用的包及校验文件时追加 --sign-only。只安装已签名的包时省略 --sign 及其目录。验签通过不保证设备具有安装资格。系统会进一步核验 Profile、设备、有效期和系统策略。安装失败时工具不会自动卸载旧版本或清除数据。

### iPhone 和 iPad

在 Apple Developer 中注册设备，创建与应用 Bundle ID 一致的 Ad Hoc 描述文件。将 Apple Distribution 证书和描述文件按 [构建配置](WavePilot-GitHub-Setup.md) 保存到私有构建环境。仅向已登记人员提供 IPA。公开 IPA 的描述文件可能暴露设备标识。

在 WavePilot Packages 选择 iPhone / iPad 和 Apple Ad Hoc，关闭公开发布。构建会核验应用签名、团队、设备列表、描述文件和签名证书，将较早的到期时间写入作业摘要。下载签名版，用 Mac 上的 Apple Configurator 添加到已登记设备。也可连接一台已登记的设备并解锁、信任这台 Mac，使用已安装 Xcode 15+ 的 Mac 运行下列命令。系统可能要求开发者模式。

~~~bash
python3 scripts/ci/install_device.py /path/WavePilot.ipa
~~~

macOS 使用原有 Developer ID 和公证设置。配置完整时新增公证票据与 Gatekeeper 检查。只提供临时签名时不宣称已经公证。

## 重新编译原生 HAP

本次预览构建使用命令行工具 5.0.5.200（镜像来源），SDK 标识为 HarmonyOS 5.0.1.106 Beta3。未使用任何个人证书。生产签名请使用从华为官方取得并校验的完整工具链重建。

在 GitHub 仓库的 Actions Variables 设置 HARMONY_CLI_URL 和 HARMONY_CLI_SHA256。前者是华为官方 DevEco Linux x64 command-line tools 的 HTTPS ZIP 下载地址，后者是对应文件的 64 位 SHA-256。使用包含 command-line-tools/sdk/default、API 13 的工具链。请从官方来源核实完整性。不要填入临时账户凭据或将签名材料放入 ZIP。

- 单独构建时运行 WavePilot HarmonyOS NEXT，下载 wp-harmony-next 产物。
- 随版本发布时，在 WavePilot Packages 勾选原生 HarmonyOS NEXT。为避免没有安装 SDK 的现有工作流失败，该选项默认关闭。开启后会校验 HAP，再把未签名的 .hap 和 .hap.sha256 分别附到 Release。客户端不会把开发预览包当成已签名自动更新。
- 本地编译请在 Linux x64 安装官方命令行工具，准备 Rust stable、Python 3.11+ 和 JDK。把工具的 bin 目录加入 PATH。示例命令如下。

~~~bash
export DEVECO_SDK_HOME=/opt/command-line-tools/sdk
export PATH=/opt/command-line-tools/bin:$PATH
rustup target add aarch64-unknown-linux-ohos
python3 scripts/ci/harmony.py build --version 26.12.18.2009
cargo test --locked --manifest-path harmony/radio/Cargo.toml
python3 tests/harmony.py
~~~

最后一项测试使用 Playwright 和 Chromium，读取打包后的 HTML、CSS 和 JS，并通过模拟的系统消息校验权限流程。它无法验证真机签名、扬声器、麦克风、定位精度或无线网络通联。

## 本版范围

原生 HarmonyOS Stage 工程声明 phone 和 tablet，支持 ARM64，最低 API 12，目标 API 13。通过 ArkWeb 加载随包附带的本地界面，ArkTS 管理权限、定位、音频采集、网络和加密关系型数据库，Rust 运行与桌面版共享的 UDP 通联、DMR 语音和录音代码。发射前不采音。录音文件位于应用私有目录下的 Recordings，音频文件本身未加密。

此预览版使用简洁定位图和系统地址解析，不含第三方地图密钥或在线卫星底图。仅包含内置声码器，不下载桌面声码器插件。与 APK 兼容版的应用数据独立。正式签名前建议以官方完整 SDK 从源码重建，并在登记的手机和平板上测试启动、权限拒绝、音频收发、后台停止、断线重连和录音回放。

## 平台说明

- [华为本地安装](https://developer.huawei.com/consumer/cn/doc/App/agc-help-local-installation-0000002825891543/) · [华为证书常见问题](https://developer.huawei.com/consumer/cn/doc/App/agc-help-cert-faq-0000002329508280/) · [华为非公开发布](https://developer.huawei.com/consumer/cn/doc/App/agc-help-non-public-release-0000002278016482/)
- [Apple 免费账号的限制](https://developer.apple.com/help/account/basics/about-your-developer-account/) · [登记设备分发](https://developer.apple.com/documentation/xcode/distributing-apps-to-your-development-devices) · [不公开列出的 App](https://developer.apple.com/support/unlisted-app-distribution/) · [企业信任](https://support.apple.com/118254) · [Developer ID](https://developer.apple.com/help/account/certificates/create-developer-id-certificates/)
