# Changelog

## 尚未发布

- 空中别名可选「呼号 + 姓名」「呼号 + 备注 + 姓名」或完全自定义，实时预览对方看到的内容和占用字节。
- 新增更新代理，支持直连、跟随系统、HTTP、HTTPS、SOCKS5、SOCKS4a、SOCKS4，可设账号并测试连接。用于呼号库、服务器目录、声码器与插件备份、离线地名库和软件更新。默认直连，不再自动使用系统代理。
- 修复「接入设备」一直显示「正在查询」的问题。发言结束后数秒内给出结果，并区分连不上 BrandMeister 与对方没有数据。连接在通联间隙保持，减少漏查。
- 呼号库内置 RadioID 官网、jsDelivr 镜像、GitHub 镜像和 Pi-Star 四个来源，默认自动选择，连不上或速度过慢时自动更换，也可自定义地址。
- 数据库更新显示进度、速度、已读取条数和剩余时间，完成后显示总数及新增、修改、移除数量，更新中可取消。修复来源响应缓慢时长时间停在「正在更新」的问题。
- 新增变声，内置 14 种女声、9 种男声以及黑客蒙面、机器人效果，也可自定义。按讲话人的音高自动换算，可微调音高和音色，支持录音试听。无需安装模型或插件。只作用于本机麦克风的 DMR 发射，不改变呼号和 DMR ID。
- 修复收发声音失真。接收和麦克风增益改用整体限幅，不再压弯波形。采样率转换改用低通滤波，消除齿音折叠和金属感。DMR 丢包时由声码器补偿，不再出现断点。模拟手台热点同步修复。
- 登记资料的城市与省份矛盾时按城市识别位置，例如登记为「Kunming · Macao」的电台显示在昆明，并注明登记有误。找不到城镇的境外及港澳台登记显示到州省或国家地区级。
- 新增数字手台热点（Windows、macOS、Linux 桌面版）。已刷 OpenGD77 等固件的 DMR 手台用 USB 写频线接电脑即可作为热点，也支持 USB 接口的 MMDVM 热点板。语音保持 DMR 编码直接转发，对方能看到讲话手台自己的 ID、别名和 GPS。说明见 docs/HANDHELD-HOTSPOT.md。
- 数字手台热点可选择 DMR 上报的定位来源。默认手台有 GPS 时用手台的，没有时用系统定位补上。关闭位置共享后，手台自带的 GPS 也不会上报。
- 接 MMDVM 热点板时支持 C4FM（YSF、FCS）和 D-STAR（REF、XRF、DCS）手台，随所连节点自动切换模式。
- 新增模拟手台热点（Windows、macOS、Linux 桌面版）。手台用音频数据线接电脑，手台收到的声音发往当前 DMR 话组，网络来话由手台发射。PTT 支持串口 DTR、RTS 或手台声控，手台信号支持音量或 CTS、DSR、CD 检测。接线和设置见 docs/HANDHELD-HOTSPOT.md。
- 通联记录可单条导出。列表、详情和每段发言均有导出按钮，支持 CSV、XLS、XLSX。原导出按钮改名为「导出全部」。

- 修复偶尔收不到对方 GPS 和空中别名的问题。接收端现在使用 DMR 纠错信息，可修复误码，也能补回每组中丢失的一个数据包。WavePilot 发射时每轮发送两次位置。
- 本次尚未收到 GPS 时，显示一小时内的上次上报位置和时间。
- 连接 BrandMeister 时显示对方接入的中继或热点及其登记的硬件、固件。可在「账户与身份」关闭。
- DMR 发射时发送空中别名（Talker Alias），默认使用呼号和登记姓名，可自定义或关闭。本机发言在实际发出后显示别名和位置上报状态。
- 「服务器列表」增加数据库更新，可手动或按自定义间隔自动更新 DMR / P25 呼号库、NXDN 呼号库和九种协议的服务器目录。接收 DMR、P25、NXDN、YSF、FCS、M17、D-STAR 发言时优先用本机呼号库补充姓名和登记地。
- 修复电脑静止时定位时间戳超过 30 秒就停止上报位置的问题。未附带位置时显示原因，可选择共享大致位置。
- 对方讲话时立即显示通联记录中的已知资料。登记地无法识别或查询失败时，按中国大陆呼号归属显示省份。网络查询失败后数秒内重试。
- 首次查询失败或对方提前说完时，继续补查呼号和登记地。登记资料只有省份时在省会标出「仅省级」位置，不计算距离。
- 精度较低但与原位置一致的新定位会确认原坐标仍有效，按下发射时主动刷新过旧的定位。
- 修复 Windows 免安装版已授权录音却反复回到权限检查页的问题。WebView2 不能录音时改用 Windows 录音接口。

- Web 服务类型的 AMAP_KEY 同时加载高德底图并解析地名。权限查看改为独立菜单，移动端可从「更多」进入。
- 电台设备描述固定为 WavePilot，调整 DMR RPTC 上报字段并校验设备 URL。硬件型号仅作为本机资源信息显示。
- 补齐天气现象分级，移除二维码外链和对应的打开权限。

- Windows 发布者改为戴戴的Linux，默认安装目录名为 WavePilot。桌面托盘改为独立的状态卡片和胶囊操作区。
- 全平台在设备状态页查看权限，容量按可见本地卷汇总。账户页增加 RadioID 个人令牌图文说明，示例去除作者呼号。
- 更新 DMR 虚拟单工终端配置。通联界面优先显示实际位置，天气不再取登记地址，支持独立的高德 Web 服务逆地理编码密钥。

- DMR 以 WavePilot 软件终端上报配置，分别提示身份登记、密码校验及终端配置阶段的拒绝和超时。
- 高德地址查询等待插件加载，区分无结果、服务异常和授权错误。
- 关于软件 → 界面偏好增加字体大小设置，可调至 85%–150%，支持恢复默认和自动保存。

- 移除「关于软件」中的本机文件卡片及两个目录入口。
- 控制台和位置页统一直连高德，移除地图切换控件和第三方底图请求。

- 使用 SQLCipher 分库存放偏好、凭据与各类日志，升级时迁移旧版历史。
- 支持保存、替换和删除两个服务的独立 API 凭据。手动节点可单独删除。
- 记录通联及每段发言。系统日志增加按分类清屏与恢复显示。

## 26.12.13.0003

- 移除独立演示页、在线演示、模拟连接和权限跳过入口，打包时直接归档客户端及其构建文件。
- 保留 GitHub Pages 下载中心、在线使用手册和 README 截图。首次使用说明直接引导安装、授权和配置节点。
- 界面测试直接使用客户端入口，测试数据仅由自动化测试提供。

## 26.12.12.2355

- 所有原生打包任务通过独立步骤读取 `AMAP_KEY`，可选 `AMAP_SECURITY_CODE`。临时配置在打包后清理，源码和演示页面均排除凭据。
- 兼容高德原有单 Key 模式，支持配套安全密钥。脚本加载失败和地图初始化超时会回退公开底图，支持手动重试。
- 增加地图配置、演示隔离和模拟客户端回归测试，更新 README、在线手册和发布教程。

## 26.12.12.2321

- 加入 iPhone 真机构建与预览，分别校验 iPhone 和 iPad 的设备族与更新清单。默认导出供个人重签的 IPA，Ad Hoc 可选。
- 移动系统没有列出扬声器时由系统管理输出，不再把空列表视为启动故障。
- 增加 Android 免费长期签名助手、带截图及 Star History 的 README、Pages 下载中心、在线手册与浏览器演示。
- 为签名模式、系统与设备匹配、下载异常、移动端权限和手册跳转添加回归测试。

## 26.12.12.2254

- [多平台打包、发布和更新配置](docs/WavePilot-GitHub-Setup.md) 包含首次运行、长期签名、平台限制及升级测试步骤。
- GitHub Actions 支持手动指定版本、选择是否包含 iPad、填写更新说明和选择是否发布。构建 Windows 三种架构、macOS 通用版、Android 手机与平板各五个 APK 和可选的 iPad IPA。
- 核对平台、版本、签名和更新清单并验证草稿附件后公开发布。另附版本源码、更新清单和 SHA-256 校验文件。
- 「关于软件」增加主程序的自动和手动检查、提醒、暂缓和确认更新。已配置密钥的电脑端先验证签名和版本。

## 26.12.12.2231

- 「位置与地图」和「电台控制台」均可使用实时地图。切换页面保留图层、缩放和手动移动后的位置。进入定位页可直接显示双方或定位到本机，收到新台站的发言后清除不匹配的旧位置。
- 发射控制区的标题、状态、圆形按钮文字与操作说明共用一条竖直中心线。
- IPv6 优先默认开启，快速设置与音频设置同步。已有的选择继续生效。
- 置顶、最小化、最大化与关闭只在桌面端显示。手机和平板移除整条桌面窗口栏。

## 26.12.12.2211

- 电脑端标题栏在最小化按钮左侧新增图钉。点击置顶，图钉变为高亮直立状态，再次点击可取消。默认关闭。
- 系统确认后记住选择。程序重新启动或从托盘恢复时会恢复置顶。设置失败时提示原因。
- 手机和平板隐藏图钉。独立 HTML 演示只预览外观与交互，不改变浏览器的系统窗口层级。

## 26.12.12.2201

- 实时面板、通联列表、逐段详情和 CSV 显示 SrcID、DestID、GWID 与 Info。DMR 帧号在同一发言内实时更新。
- 桌面窗口使用自绘标题栏、最小化、最大化和关闭按钮。手机和平板使用同一套界面，操作范围限于应用内部。
- PC 关闭确认支持退出或隐藏到托盘。新增托盘恢复、后台退出和桌面单实例处理。
- 快速设置新增开机自启和启动自动连接，分别管理。恢复节点选择、协议、TGID，按身份和节点调用桌面凭据库。
- 原生端通过 UDP 执行节点登录和心跳，等待服务器应答。新增本地协议和界面回归测试。

## 26.12.12.1626
- 修复音频设置页 AGC、噪声抑制、回声消除开关的圆形滑块越过胶囊轨道：选中状态改为固定 left 定位且不叠加 transform，圆形滑块完全留在胶囊轨道内。
- 地图设置界面不再显示本地配置文件路径、Key / API 凭据提示或敏感配置入口；地图凭据仅由开发者在编译前写入本地构建配置。
- 彻底移除卫星地图：当前只保留普通二维标准地图与公共交通图层；不再请求卫星影像服务。
- 地图服务失败提示改为通用信息，不向界面或系统日志输出密钥、接口凭据或原始服务错误内容。

## 26.12.12.1521
- 将双方实时地图移入电台控制台，与通联面板并列展示；位置与地图页面保留定位和服务配置。
- 调整桌面宽屏为通联 / 地图双栏布局；平板和手机自动纵向堆叠，避免 PTT、地图工具栏溢出。
- 免费模式不再自动调用 Google Maps Platform，不创建付费地图会话；境内优先使用用户提供的高德 JS API 2.0，境外使用 Esri World Imagery / OpenStreetMap，NASA GIBS 仅低分辨率兜底。
- 服务器页面红框标题统一改为“服务器列表”“服务器列表来源配置”“服务器列表来源”；官方 / 自定义列表下拉选项保持原样，并补齐繁体中文 / 英文翻译。
- 天气来源文案不再提及 Google Maps；地图瓦片失败时使用中性底色与明确错误状态，不用装饰性道路图案冒充真实底图。
- 标准地图改为 Esri World Street Map 优先、OSM 回退；移除 `no-referrer` 设置以符合 OSM 瓦片 Referer 要求，并修复加载失败时浏览器破图图标残留。


## 26.12.12.1503

- Added exact-match RadioID.net registered identity lookup by callsign or DMR ID.
- Added optional BrandMeister account lookup, registered device QTH listing, and read-only hotspot profile retrieval using a dedicated API key.
- Made registered callsign, DMR ID, MYCALL and registered QTH source-filled rather than free-form profile fields.
- Separated registered QTH from live GPS QTH so live reverse-geocoding no longer overwrites the registration record.
- Kept RadioID / BrandMeister tokens memory-only; no token persistence or credential logging.
- Added explicit preview-only synthetic identity data and upstream data-use documentation.
# 更新记录

## 26.12.11.2333

- 多平台定位策略明确：Windows 使用系统 Location Service，尽可能融合 GNSS、Wi-Fi、蜂窝与 IP 定位源；无 GPS 的桌面设备可在用户同意后使用第三方 IP 区域估算。macOS / iOS 使用 Core Location；Android 使用系统定位服务并要求精准定位授权。
- 定位持续监听；退出时清空本机定位会话数据，不写入本地日志和配置。
- GPS 隐私说明明确：开发者不运营用于接收本机 GPS 的服务器；启用协议实时位置上报或打开第三方地图时，会按用户选择将数据发送给相应接收方。
- 启动权限检查清单增加独立的录音/文件写入能力状态；区分系统权限与能力检测，拒绝必要能力时通过模态窗口提示。
- 通联记录展示本机与对方呼号、协议/频率、服务器/TG、本机 QTH、对方 QTH、时长，并可查看完整详情。
- 移动端底部导航改为悬浮胶囊导航；各尺寸横向溢出测试通过，普通页面隐藏滚动条，系统日志保留滚动。
- 关于页保留作者资料、图标入口和二维码，不显示 URL 文本；版权统一置于页面底部，年份自动更新。
- 地图说明更新：GPS 获取不需要地图 Key；Google Maps URL 无需 Key 且无 API 调用费用；Google Maps Embed API 免费但需 Key 与启用结算账户；高德 JS API 需要 Key/安全密钥并遵守免费配额及商用许可。
- 用户界面版本号：YY.MM.DD.HHmm。


## 26.12.12.0118
- 新增跨平台设备 RAM / 存储容量信息区域（预览数据明确标记）。
- 地图新增标准、卫星、公共交通模式与道路覆盖开关。
- 插件管理改为每次启动触发自动更新检查流程，保留手动检查和修复。
- 新增 GitHub 插件 manifest、安全校验与回滚设计文档。
- 将项目自有原创部分的许可改为自定义非商业源码共享许可草案；第三方许可独立处理。

### 声码器多源更新补充
- 默认声码器来源改为 Pizzanbeer。
- 增加 GW8SZL、DVBR、VA2DG、Somfueal、KE0ZVD 备用源。
- KAPIHAN 仅作为资源索引，不加入自动二进制回退链。
- 用户可以手动选择镜像或指定自定义目录/文件地址。
- 明确区分平台 ABI，不对没有构建文件的架构做错误回退。
- 对 HTTP 插件下载增加签名清单和哈希验证要求。


## 26.12.12.0118（声码器镜像调整）
- 默认声码器来源调整为 Pizzanbeer。
- 增加 GW8SZL、DVBR、VA2DG、Somfueal、KE0ZVD 备用来源。
- KAPIHAN 标记为资源索引，不参与自动二进制回退。
- 用户可选择镜像或填写自定义目录 / 文件 URL。

## 26.12.12.0124（定位权限页与插件源规则修正）
- 移除启动权限页的「相关规定提示」「定位有什么作用？」两个卡片。
- 移除权限检查页底部状态提示；权限失败改为独立弹窗，显示未授权原因并倒计时退出。
- Pizzanbeer 保持默认首选；只有默认选中 Pizzanbeer 时才按顺序尝试备用源。
- 用户手动指定镜像或自定义地址时，仅使用指定来源，不自动切换。


## 26.12.12.0127（权限检查页修正）
- 删除「相关规定提示」和「定位有什么作用」两块完整卡片。
- 删除权限检查页底部状态说明；缺少必要权限时只通过独立弹窗显示具体原因、重新授权提示和退出倒计时。
- 将顶部准星图标更换为设备与权限核验组合图标。
- 默认 Pizzanbeer 失败后才逐个尝试备用镜像；用户手动指定镜像或自定义地址后，只使用指定来源。

## 26.12.12.0128（最终权限页与插件来源修正）
- Pizzanbeer 默认首选；仅默认模式触发备用源自动回退。
- 用户手动选择其他来源或自定义 URL 后，只请求指定来源。
- 移除启动页规定说明、定位作用说明和底部权限状态文字。
- 权限缺失改为独立弹窗，显示缺失项并倒计时退出。


## 26.12.12.1045（原生设备资源读取）
- 新增 Tauri 原生命令 `get_device_resources`：读取系统名称/版本、CPU 架构、物理 RAM 总量与可用量、应用所在主要卷的总量/已用/可用空间。
- 增加 Windows BIOS Registry、macOS/iOS sysctl、Linux DMI/device-tree、Android getprop 型号识别。
- 将 `NetworkInfo` JSON 序列化字段改为 camelCase，与前端属性名一致。
- 明确设备信息仅本机读取，不上传；受沙盒限制的整机存储容量显示为系统未开放。
- 尚待各平台原生编译与实体设备验证。

- 新增第三方通信核心 GPLv3 许可边界说明，避免把 GPLv3 代码与项目非商业限制混用。


## 26.12.12.1058（安全演示入口）
- 多平台预览新增醒目的「进入演示模式」入口，可跳过浏览器系统权限检查，直接查看完整界面。
- 演示模式使用明确标注的模拟位置、呼号、网络和通联数据；不申请定位/麦克风权限，不启动真实无线电收发，不录音。
- 主界面增加演示模式常驻提示和退出入口。
- 演示模式下再次刷新定位不会触发系统权限请求。
- 演示入口仅在独立 Demo 构建中显示；正式 Tauri 应用仍执行原有权限检查，不提供权限绕过。

- 修复预览启动时浏览器已拒绝定位/麦克风权限导致权限错误弹窗遮挡演示入口的问题；Demo 启动时不再查询真实权限状态。
- 增加演示入口和进入演示后的常驻状态条截图。


## 26.12.12.1144（地图、日志保留与通联操作台优化）
- 修复 Tauri 内容安全策略未放行 ArcGIS World Imagery，导致卫星地图图层空白的问题；加入真实瓦片加载状态和 NASA GIBS 备用影像。
- 卫星瓦片失败不再静默隐藏；界面显示加载状态、失败原因及实际影像来源署名。
- 关于页第三方许可说明改为通用描述，不再在该段落点名具体上游项目。
- 通联、系统运行、服务器连接、插件下载、错误与警告五类历史统一执行最低 2 年保留策略，可追加天、小时、分钟和秒。
- 历史记录使用本机 IndexedDB 持久保存；移除会绕过最低保留期限的“清空当前日志”入口。
- 通联操作台重新布局：对方呼号、双方语音声纹和按住发射按钮集中在同一操作卡片内；本机信息与链路状态改为紧凑辅助区。
- 发射保护默认从 5 分钟调整为 15 分钟，范围扩展为 30 秒至 60 分钟，并在到期前提醒。

- 移动端将 Slot / CC / TGID 等协议参数收进可展开的“高级参数”，主行保留协议、服务器和连接按钮；PTT 纵向跨越远端信息与声纹区域，按住发射时两者同时可见。
- 移动端发射保护控件改为短标签，避免窄列文字逐字换行；提示消息改为单条显示，避免多个 Toast 叠盖 PTT 和呼号。
- 操作日志时间统一记录完整日期与时间，便于两年及更长历史检索。


## 26.12.12.1205（仪表盘分区整理）
- 主电台页只保留连接控制、远端呼号、实时声纹、PTT 和快速开关；本机身份/链路状态独立到「设备状态」菜单，双方位置摘要归入「位置与地图」。
- 实时通联卡显示本机呼号，远端呼号、TX/RX 声纹与按住发射控制保持在同一视野；移动端 PTT 跨越呼号与声纹两行。


## 0.5.7（版权页脚居中修复）
- 修复主界面底部版权文字在桌面端未居中的问题。
- 统一桌面端、平板和手机端页脚布局：版权文字水平居中、垂直居中，并保持单行显示。
- 保留版权年份自动更新逻辑（2026 年显示 ©2026，之后显示 ©2026-YYYY）。


## 26.12.12.1312（通联控制与地图故障处理）
- 移除软件侧 TX 发射时限，PTT 改为点击开始、再次点击结束；断开连接或按 Escape 时仍会停止发射。
- DMR 高级参数补入 SWTX / SWRX / AGC 控件，并提供用途说明；控件状态可保存，实际 DSP / 音频路由需原生通信核心接入。
- 实时通联布局加宽呼号卡、声纹和发射控制；手机端调整为呼号全宽显示，声纹与大型点击式 PTT 并排。
- 日志期限低于两年时弹出明确的相关规定提示，并阻止应用设置。
- 增加 TGID 活动卡片、近五分钟活跃呼号去重统计及原生 Last-Heard 事件接入契约；Demo 数字明确标注为演示数据。
- 卫星影像瓦片按 Esri 主域名、Esri 备用域名、NASA GIBS 兜底顺序逐块重试，并增加瓦片加载诊断和手动重载。

## 26.12.12.1440（位置资料、地图服务与界面修复）
- 电台 QTH 默认从当前系统定位自动获取，并反向解析到省 / 州、市、县级行政区；界面不展示经纬度，仅在地图内部使用精确坐标。保留本次会话内的手动修正入口；GPS 坐标与自动 QTH 不写入普通配置，退出时清除。
- 电台资料页同步展示本机设备型号、操作系统及版本、CPU 架构、RAM 总量 / 可用量和应用所在主卷存储容量；数据来自现有 Tauri 原生设备资源接口，浏览器 Demo 明确标记为演示 / 系统未开放。
- 修复音频处理与自动录音开关的轨道样式，补齐胶囊轨道、滑块位置和窄屏边界。
- 地图底图按本机坐标自动选择：中国区域接入高德 JS API 2.0 官方卫星 / 路网图层；境外区域接入 Google Maps Platform Map Tiles API 卫星 / 标准瓦片；保留 Esri / NASA 公共影像备用链。
- 新增高德 JS API Key / 安全密钥和 Google Maps Platform API Key 的运行期配置入口；密钥不写入源码、日志或普通本地配置。Google Map Tiles API 需要启用 API 与结算账户，具体免费额度以 Google 当期价格页为准。
- 修复独立 Demo 中中文许可证相对路径失效；许可证正文随 Demo 打包，并在应用内弹窗阅读。
- 服务器目录来源文案统一为「官方服务器列表 / 自定义服务器列表」，不再显示含混的「默认目录」。



## 26.12.12.1549
- 修复音频处理卡片开关选中态滑块双重偏移，开关圆点保持在胶囊轨道内部；统一限制开关宽度并防止卡片横向溢出。
- 移除卫星地图及卫星道路叠加层，只保留标准二维地图与公共交通图层。
- 移除地图设置界面的高德 Key / 安全密钥输入框和应用按钮；改为编译前本地配置 `ui/map-config.local.js`。
- 演示 HTML 固定使用空地图凭据，不将本地构建密钥带入演示文件。
- 清理 Tauri CSP 中的卫星影像、NASA GIBS 和 Google Maps 相关域名。

## 26.12.12.1740

- Reworked the daylight theme into a cohesive light visual system with cool off-white surfaces, soft teal accents, clearer card hierarchy, and matching controls, map, weather, logs, tables, and modal styles. Dark theme remains unchanged.
- Moved the two-station weather summary into the radio console side column beside the map, keeping the current speaker, participant roster, waveform, and PTT grouped in the live QSO card.
- Added session-level QSO records and per-talkspurt TX/RX records. Multiple remote stations are grouped under one session, while each speaker turn receives its own timestamped segment.
- Added participant identity merging and late metadata backfill by SrcID / DMR ID / callsign; unknown calls still retain their source identifier when available.
- Upgraded the local history database to schema v2 with a `sessionId` index and added `qso-segment` records to the existing minimum-two-year retention policy.
- Updated QSO detail view and CSV export to include participants and the ordered talkspurt timeline.
- Added the `WavePilotRadioEvents` bridge and Tauri event contract for RX/TX start/end and station metadata. Real protocol-core event emission remains a separate integration requirement.
- Added a preview-only multi-station talkspurt demonstration; it does not transmit radio audio or represent live network activity.
