# 地图编译与验证

只修改仓库根目录的 `map-build.json`，提交后重新打包。这里不放密钥。客户端无法修改编译范围。

```json
{
  "provider": "both",
  "satellite": "both"
}
```

| 值 | provider 地图服务 | satellite 卫星影像 |
| --- | --- | --- |
| `amap` | 仅高德 | 仅高德有影像 |
| `tianditu` | 仅天地图 | 仅天地图有影像 |
| `both` | 两者可切换，启动时默认高德 | 所有已选地图均有影像 |
| `none` | 不可用 | 完全隐藏卫星按钮 |

两个开关取交集。比如 `provider` 选 `amap`、`satellite` 选 `tianditu` 时，只有高德标准地图。地图服务下拉框只在双地图构建显示。切换提供商会回到标准图。简洁定位图只显示相对位置，返回底图后可切换图层。

## 在 GitHub 配置密钥

打开 [Actions Secrets](https://github.com/StephenJose-Dai/WavePilot/settings/secrets/actions)，点 New repository secret。只填写所需的凭据。

| Secret | 用途 |
| --- | --- |
| `TIANDITU_KEY` | 天地图应用密钥。启用天地图时必填，需开通 WMTS |
| `TIANDITU_SERVICE_KEY` | 可选的地名查询及逆地理编码密钥。留空时沿用 `TIANDITU_KEY` |
| `AMAP_KEY` | 高德 Web 服务 Key，静态图、地理编码、逆地理编码。沿用原配置 |
| `AMAP_JS_KEY` | 选择高德卫星时填写高德 Web 端 JS API Key |
| `AMAP_SECURITY_CODE` | 对应 JS Key 的安全密钥。只使用高德 Web 服务时留空 |
| `AMAP_WEB_SERVICE_KEY` | 可选。原先把 JS Key 配在 AMAP_KEY 的用户可用这一项提供独立的 Web 服务 Key |

高德影像通过 [JS API 卫星和路网图层](https://lbs.amap.com/api/javascript-api-v2/guide/layers/official-layers) 加载。启用高德卫星时请同时配置 JS Key 和配套安全密钥，保留 Web 服务 Key 用于登记地查询。新旧凭据不要混填。选择天地图后不需要高德凭据。两家服务都不会在失败时跨供应商回退。地图供应商原有的标识和审图号应按要求保留。

## 天地图请求

进入 [天地图开发资源](https://lbs.tianditu.gov.cn/) 检查应用权限、应用类型、访问限制和配额。软件直接使用 HTTPS，不部署代理。

- 瓦片地址为 `https://t{0-7}.tianditu.gov.cn/{layer}_w/wmts`。标准底图与中文注记分别为 `vec` 和 `cva`，影像和中文注记为 `img` 和 `cia`。
- WMTS 参数包括 `SERVICE=WMTS`、`REQUEST=GetTile`、`VERSION=1.0.0`、`STYLE=default`、`TILEMATRIXSET=w`、`FORMAT=tiles`、`LAYER`、`TILEMATRIX`、`TILEROW`、`TILECOL` 和 `tk`。
- `https://api.tianditu.gov.cn/geocoder` 使用 `ds` 查询登记地址，使用 `postStr` 和 `type=geocode` 查询本机行政区。定位采用经纬度投影至 Web Mercator，不套用高德偏移。
- 图层能显示而行政区缺失时，单独检查地名服务权限。出现 403 时检查密钥、来源限制和服务授权。桌面与移动端优先使用原生客户端，WebView 重试成功后在当前视图复用该路径。

## 本地开发

在根目录建立已忽略的 `map-keys.local.json`，使用上表同名字段，如 `{"TIANDITU_KEY":"替换为自己的密钥"}`。执行 `node scripts/prepare-map-config.mjs` 后再编译。旧的 `ui/map-config.local.js` 是生成文件，每次构建都会被覆盖。密钥不进入下载页、手册或公开仓库，但被选中的客户端密钥可以从安装包或运行环境中提取。请限制配额并定期检查用量。

运行 `node --test tests/map-config.test.mjs` 校验密钥隔离。用安装包分别检查标准地图、卫星、中文注记、定位、对方登记地、拖动和缩放。切换后检查网络请求，单地图版应只访问选定的地图服务。双地图版切换前已发出的请求可能稍后完成，旧结果会被丢弃。

## 定位与加载故障

开启两种地图时，高德标准图优先使用独立的 Web 服务密钥，卫星影像使用 JS API 密钥。卫星初始化失败时，如已配独立的 Web 服务密钥，恢复高德标准图。天地图原生请求失败时可通过客户端 WebView 重试另一台天地图瓦片服务器，不会请求高德。图层错误请查看系统日志，vec 和 img 是底图，cva 和 cia 是注记。排查时不要发送带 tk 参数的完整网址。

勾选 IP 估算只表示允许备用定位。地图上的精度标签显示当前使用的来源。系统返回超过 500 米误差的结果或精确定位失败时，需要明确同意本次使用大致位置。IP 位置不参与测距或位置上报。系统重新提供可靠定位后，客户端会恢复使用系统定位。在「位置与地图」点击刷新可主动请求新坐标。


## 检查本次构建的地图

在 Actions 打开本次运行，查看 Summary 或 prepare 下的 Check live map layers。检查使用固定公开坐标，不读取设备定位。每个启用的图层独立检查，未选中的服务不参与。结果仅代表构建机的网络和授权环境。检查失败会显示警告，允许继续生成安装包。

- 配置了独立 AMAP_JS_KEY 时，AMAP_KEY 优先用于标准图。只有旧配置才需要 AMAP_WEB_SERVICE_KEY。标准图和地址查询分别判定，地址查询错误不会中断绘制。高德 Web 服务检查会解码图片，高德 JS 检查在隔离页面等待地图完成事件。
- 天地图先取中心瓦片，网络错误时换服务器，随后再尝试 WebView。标准图检查 vec、cva，卫星图检查 img、cia。仅注记失败会保留底图。卫星底图全部失败会恢复标准图，遇到限流会停止新请求。
- 日志仅输出图层名、HTTP 状态、固定错误类别或高德数字错误码。运行时请在系统日志核对设备侧结果。不要公开密钥或带参数的请求地址。

## 高德卫星图白屏排查

高德卫星图优先用 JS API 1.4.15 加载影像，完成后单独叠加路网。路网失败会保留影像。首次加载 5 秒未完成或绘图失败时，用同一密钥切换到另一版本（首次为 2.0），本次运行后续优先使用成功的版本。两条路径都失败才返回标准图。在双地图构建中，只有用户主动选择天地图时才切换供应商。

构建检查会对高德 JS 地图中心区域取样，避免空白画面只凭完成事件通过。请分别查看「高德 JS 卫星底图 1.4.15」和发生重试时的「高德 JS 备用卫星图 2.0」。卫星底图单独超时不能直接判定为密钥错误。构建机的检测结果不可代替终端网络和 WebView 的实际显示。

标记随坐标更新。以首次地址查询点为基准，75 米以内复用该次行政区结果，超出范围才重新查址。旧请求返回时先检查查询点，避免覆盖新的地址。网络异常时保留已有地址。未取得行政区时显示查询状态或坐标。

## 地名与底图排错

天地图图层和地名服务分别处理授权失败。收到 HTTP 401 或 403 后，若同一图层的备用加载方式也失败，客户端暂停该图层请求 5 分钟。地名接口拒绝访问不会停用底图。检查对应密钥和应用权限后可点「重新加载」。配额错误会暂停共用配额的图层。

中国大陆离线区县参考点来自 [GeoNames CN.zip](https://download.geonames.org/export/dump/CN.zip)，依照 [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) 选取并组合 ADM2、ADM3 名称与代表坐标。数据放在 `ui/admin-areas.js`。附近的参考点不代表精确行政边界。地图、测距和通联日志的实测坐标始终使用原始定位。
