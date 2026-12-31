# 第三方组件与许可声明

本项目当前交付包含界面、Tauri 窗口管理、自主实现的协议控制与元数据解析。Windows 包的第三方声明见 ThirdParty 目录，Rust 依赖版本见源码中的 Cargo.lock。当前版本不包含第三方通信核心的受版权保护源代码，也未将第三方声码器二进制重新打包。

如未来引入任何第三方源代码、库、声码器、固件、地图数据、字体或其他素材，必须在发布前登记来源、版本、版权、许可证、再分发条件和所需声明。第三方许可证及服务条款优先适用于其覆盖的部分。

若未来引入 GPL-3.0 或其他具有强制性再分发条件的第三方代码，必须保留该代码适用的许可证及相应权利，不能对该等代码追加与原许可证冲突的非商业限制。若项目整体必须采用本项目自定义非商业许可，应采用独立实现，或先取得相关版权所有者明确的额外授权。

## 在线服务和目录数据

- 地图与本机坐标的行政区解析使用[高德地图 JS API 2.0](https://lbs.amap.com/api/javascript-api-v2/summary)。
- 天气来自 [Open-Meteo](https://open-meteo.com/)，依据 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 标注来源。应用对温度取整并翻译天气代码。
- 随附节点选自 2026 年 12 月 13 日读取的[公开目录](https://www.dudetronics.com/ar-dns/)，含 [Pi-Star](https://www.pistar.uk/) 和 [DVRef](https://dvref.com/aup/) 等来源的数据。仅保留名称、地址和端口。目录可能变化，收录不代表节点在线或提供访问授权。
- 公网出口地址通过 [ipify](https://www.ipify.org/) 查询，失败时尝试 [icanhazip](https://icanhazip.com/)。查询不附带呼号、账户凭据或位置坐标。

## 本机数据组件

加密存储使用 rusqlite、libsqlite3-sys 和 SQLCipher。Windows 和 Android 包使用随依赖构建的 OpenSSL，Apple 平台使用 CommonCrypto。密钥派生与保管还使用 ring、zeroize、keyring 和平台安全接口。详见[存储组件声明](ui/storage-licenses.txt)。

## DMR 语音

实验性语音使用 [blip25-vocoder 1.3.0](https://crates.io/crates/blip25-vocoder/1.3.0)，MIT，© 2026 Chance Lindsey。上游专利声明注明仅供研究和教育，编译、运行和分发可能涉及专利许可。请先评估适用的许可要求。完整许可、归属及专利声明见 [随包声明](ui/storage-licenses.txt)。

## AI 变声（仅 Windows x64 程序）

[src-tauri/voice](src-tauri/voice/README.md) 移植自 [VoxShift](https://github.com/Metrix187/voxshift)，采用 **GPL-3.0**，编译进 Windows x64 的频航主程序。这部分代码及模型按 GPL-3.0 使用、修改和再分发，不受本项目非商业许可的限制。其他平台的程序不含这部分代码。

随附模型与组件：Seed-VC（GPL-3.0）、Whisper-small 编码器（Apache-2.0，OpenAI）、BigVGAN v2（MIT，© NVIDIA）、Vocos mel 22kHz（Apache-2.0，BSC-LT）、CAMPPlus（Apache-2.0）、ONNX Runtime（MIT，© Microsoft）、DirectML（Microsoft 可再分发许可）。参考音色由 [Kokoro-82M-v1.1-zh](https://huggingface.co/hexgrad/Kokoro-82M-v1.1-zh)（Apache-2.0）合成，不含真人录音。完整清单见 [src-tauri/voice/README.md](src-tauri/voice/README.md)，许可证随包放在 `voice-ai/Licenses`。

## 登记地估算

[GeoNames](https://www.geonames.org/)（[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)）。从 [CN、cities15000、cities500、countryInfo 和 admin1CodesASCII](https://download.geonames.org/export/dump/) 中筛选行政区、乡镇、城市与地名别名，整理简繁写法，按地理网格编排并对补充参考点坐标取整至小数点后四位。代表点用于登记地标记与附近地名提示，不能证明实时位置或行政区边界。

国家和地区的本地名称部分来自通过 Babel 读取的 [Unicode CLDR](https://cldr.unicode.org/)，适用 [Unicode 许可](https://www.unicode.org/license.txt)。地名别名经过规范化、拼音转换与分组。
