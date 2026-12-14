# WavePilot 多人通联会话与发言明细

## 设计原则

一次连接 / 一个通话组会话记录为一条主记录（QSO Session）。同一会话内每次远端接收发言（RX talkspurt）和本机发射（TX talkspurt）分别记录为子明细（QSO Segment）。多人轮流讲话时，不再把整次连接错误地归到单一“对方呼号”。

- 主记录：协议、服务器、TG / Reflector / 目标、时隙 / CC / CAN、本机呼号与 DMR ID、开始 / 结束时间、会话总时长、参与台站数、发言段数、双方行政区 QTH、录音状态、结果。
- 参与台站：呼号、SrcID / DMR ID、登记 QTH、实时 QTH（行政区文本）、首次 / 最近发言时间、RX 发言次数、累计 RX 时长。
- 发言明细：顺序号、方向 TX / RX、发言呼号、SrcID、DestID、GWID、Info、DMR ID、开始 / 结束时间、持续时长、登记 / 实时 QTH、录音状态 / 文件引用。
- 本机和对方已知的经纬度、水平精度和位置来源写入系统及通联日志。登记地估算和 GPS 分开标注。导出的明文日志及 WAV 录音可能包含敏感信息。
- 未解析出呼号时仍记录 SrcID；若呼号稍后补到，会按 SrcID 回填本会话已有发言明细。
- 自动录音仍默认关闭。只有用户主动启用且原生录音核心实际提供文件时，记录才会关联录音文件。

## 持久化

通联记录与逐段发言均存放于 SQLCipher 加密的 `Data/logs.sqlite3`。`history` 表按种类和记录 ID 更新，按时间及会话 ID 建索引。清屏只改变当前视图。[迁移与清理说明](STORAGE.md)

| kind | 用途 |
|---|---|
| `qso` | 主通联会话 |
| `qso-segment` | TX / RX 单次发言明细 |
| `system` / `server` / `plugin` / `error` | 原有系统日志 |

所有类型沿用统一日志保留期限，最低两年。应用异常退出时，未结束会话和发言段标记为中断，不会被伪装成正常结束。

## 通信核心事件契约

UI 暴露 `window.WavePilotRadioEvents`，同时监听下列 Tauri 事件。通信核心必须在实际解码到有效语音活动时发出事件；仅有连接状态或 Last-Heard 列表不足以准确推断发言起止。TX 开始 / 结束也可由 UI PTT 按钮驱动；若核心自行发出 TX 事件，UI 会避免重复建立发言段。

### `wavepilot-rx-start`

```json
{
  "callsign": "BD7XYZ",
  "source_id": "4607001",
  "destination_id": "46001",
  "gateway_id": "123456702",
  "info": "Slot2 Group 33",
  "dmr_id": "4607001",
  "registered_qth": "广东省 · 深圳市",
  "live_qth": "广东省 · 深圳市",
  "latitude": 22.5431,
  "longitude": 114.0579,
  "stream_id": "stream-optional"
}
```

### `wavepilot-rx-end`

```json
{
  "source_id": "4607001",
  "stream_id": "stream-optional"
}
```

### `wavepilot-tx-start` / `wavepilot-tx-end`

用于原生通信核心确认实际 TX 状态。若 PTT UI 已经建立 TX 段，重复的 TX-start 事件不会创建第二条段。

### `wavepilot-station-metadata`

用于后续呼号、DMR ID、登记 QTH 或实时行政区资料到达时更新参与台站，并回填同一会话中可匹配的历史 RX 明细。

```json
{
  "source_id": "4607001",
  "callsign": "BD7XYZ",
  "dmr_id": "4607001",
  "registered_qth": "广东省 · 深圳市",
  "live_qth": "广东省 · 深圳市"
}
```

也可以直接调用：

- `window.WavePilotRadioEvents.onRxStart(payload)`
- `window.WavePilotRadioEvents.onRxEnd(payload)`
- `window.WavePilotRadioEvents.onStationMetadata(payload)`
- `window.WavePilotRadioEvents.onTxStart(payload)`
- `window.WavePilotRadioEvents.onTxEnd()`

字段允许使用 snake_case 或 camelCase。若协议没有发言结束事件，切换发言人或会话结束时会关闭当前明细，但精确发言时长仍依赖通信核心提供正确的 RX end-of-voice / talkspurt end 边界。

## 原生事件与发言边界

原生登录服务使用带连接标识的 `radio-link` 事件。收到 `online` 后创建会话，`rx` 开始发言，`frame` 更新正在接收的帧序号，`end` 完成本段。过期连接和不匹配的帧会被忽略。DMR 根据源、目标、网关、流 ID、时隙和通话类型区分发言。收到结束帧、切换来源或连续约 1.5 秒未收到有效发言帧时结束本段。异常掉线会关闭活动记录。超时仅是缺少结束帧时的估算。

应用层事件也支持截图中的字段拼写。以下输入会显示 BD4VZZ Jiajun，并保留四项值。

```json
{"callsign":"BD4VZZ","displayName":"Jiajun","SrcID":"4613253","DestID":"46001","GWID":"123456702","Info":"Slot2 Group 33"}
```

外部事件已携带 Info 时直接使用。原生 DMRD 将字节 4 的帧序号显示为两位十六进制，字节 5–7、8–10、11–14 分别解析为源、目标和网关，字节偏移从 0 开始。帧号变化不拆分发言，结束时保留最后的语音帧信息。字段缺失显示“—”。同一身份的呼号允许回填，DestID、GWID、Info 则按发言单独保存。

列表显示每个会话最近一次发言的字段。详情按时间展示每次接收或发射。原生版尚未发送语音，TX 时间轴目前由测试事件验证。更多协议的支持范围见 [启动说明](STARTUP.md)。
