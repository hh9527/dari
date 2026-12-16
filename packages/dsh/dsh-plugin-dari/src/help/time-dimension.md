# 时间维度

`time_bucket(t, BucketUnit::Day, zone)` 依据指定地区的日历计算键，省略 zone 时用 UTC。zone 为非空 TimeZone 参数，如 `ctx.tz`。`utc_bucket(t, unit)` 和 `calendar_bucket(t, unit, zone)` 分别对应这两种写法。

`t` 接受 Instant，即 EpochMillis、DateTimeUtc 或 DateTimeTz。DateTime 缺少时区。可空输入保留可空性，分组时用 `deny_none` 排除空键或 `allow_none` 保留空组。

## 时间轴

`BucketUnit` 的 Year、Quarter、Month、Week、Day、Hour 返回桶起点 DateTimeUtc，周一为一周起点。Raw 保留原始时刻。筛选窗口见 `help::TIME`。分桶只生成键，`group_by` 决定粒度，缺采的桶没有记录。

## 周期位置

下列键返回 Int，适合跨周期对齐。

| BucketUnit | 取值 |
| --- | --- |
| HourOfDay | 当地钟点 0 到 23 |
| DayOfWeek | 周一 1 到周日 7 |
| MonthOfYear | 一月 1 到十二月 12 |

逐日比较同一钟点时同时保留日期和钟点。只按钟点分组会把各日同一钟点的采样合并，夏令时回拨的重复钟点也归入同一组。

```dari
data ctx = context! { tz: Context::ClientTz };
data rows = query_remote! {
    let a = from(demo::Sample::SOURCE);
    let g = a |> group_by({
        day: time_bucket(a.ts, BucketUnit::Day, ctx.tz),
        hour: time_bucket(a.ts, BucketUnit::HourOfDay, ctx.tz)
    });
    let hourly = g |> project({day:g.day, hour:g.hour, value:avg(a.metric)});
    hourly |> order_by(asc(hourly.day), asc(hourly.hour)) |> top(100)
};
```

## 固定窗口

`fixed_bucket(t, start, 3600000, 24)` 从 start 起每小时一桶，返回可空的桶起点。起点为非空瞬时值参数，宽度（毫秒）和桶数为正整数字面量。每桶左闭右开。空时间和窗口外的行得到空键。`deny_none` 后至多 24 个不同桶，`allow_none` 时还可能有一组空键。
