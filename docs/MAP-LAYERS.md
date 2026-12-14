# 地图编译与验证

只修改仓库根目录的 `map-build.json`，提交后重新打包。这里不放密钥。客户端无法修改编译范围。

```json
{
  "provider": "tianditu",
  "satellite": "tianditu"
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
| `TIANDITU_KEY` | 天地图应用密钥。启用天地图时必填，需可用 WMTS 和地名服务 |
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
- 图层能显示而行政区缺失时，单独检查地名服务权限。出现 403 时检查密钥、来源限制和服务授权。桌面与移动端请求由原生客户端发出。

## 本地开发

在根目录建立已忽略的 `map-keys.local.json`，使用上表同名字段，如 `{"TIANDITU_KEY":"替换为自己的密钥"}`。执行 `node scripts/prepare-map-config.mjs` 后再编译。旧的 `ui/map-config.local.js` 是生成文件，每次构建都会被覆盖。密钥不进入下载页、手册或公开仓库，但被选中的客户端密钥可以从安装包或运行环境中提取。请限制配额并定期检查用量。

运行 `node --test tests/map-config.test.mjs` 校验密钥隔离。用安装包分别检查标准地图、卫星、中文注记、定位、对方登记地、拖动和缩放。切换后检查网络请求，单地图版应只访问选定的地图服务。双地图版切换前已发出的请求可能稍后完成，旧结果会被丢弃。
