# TGID 实时活动统计

## 指标定义
- **近 5 分钟活跃台站**：在当前 TGID 上，最近 5 分钟内至少出现过一次 Last-Heard 记录的不同呼号数量，按呼号去重。
- **当前正在通联**：Last-Heard 数据源明确标记为 `In Progress` / `Active` / `Ongoing` 的当前通联数量；若记录提供呼号则按呼号去重。
- **最近听到**：最近一条匹配 TGID 的呼号与时间。
- 以上指标不是网络账户的“在线人数”。DMR TG 本身通常不维护可直接查询的实时在线用户名单。

## 原生事件接入
前端监听 Tauri 事件 `wavepilot-lastheard`。负载示例：

```json
{
  "source": "BrandMeister Last-Heard",
  "records": [
    {
      "destinationId": 91,
      "callsign": "W6XYZ",
      "timestamp": "2026-12-12T05:00:00Z",
      "state": "In Progress"
    },
    {
      "destinationId": 91,
      "callsign": "JA1ABC",
      "timestamp": "2026-12-12T04:58:00Z",
      "state": "Ended"
    }
  ]
}
```

前端按当前 TGID 过滤、按近 5 分钟时间窗去重。真实统计必须由通信核心或所连接网络的受支持 Last-Heard 接口提供。不同 DMR 网络（BrandMeister、TGIF、DMR+、自建网络）数据接口不相同；未提供数据时界面显示“等待网络数据”，不显示估算值。

## 当前交付状态
本版本包含 TGID 活动 UI、去重聚合逻辑和原生事件接口契约。原生通信核心尚未接入实际 BrandMeister / TGIF / DMR+ Last-Heard 数据源，因此不能作为真实在线人数使用。
