# 怎样取完整小时、滚动窗口或当地自然日？

## 最近 24 个完整 UTC 小时

```dari
data ctx = context! { now: Context::Now };
data window = time_window(
    ctx.now,
    TimeZone("UTC"),
    {unit: TimeUnit::Hour, count: 24, mode: WindowMode::Complete}
);
```

对 `Instant` 采样字段直接用 `in_range(ts, window)` 做半开区间 `[window.start, window.end)` 筛选。按小时分组写 `time_bucket(ts, BucketUnit::Hour)`（或传入地区时区 `time_bucket(ts, BucketUnit::Day, ctx.tz)`）。

滚动 7×24 小时直接用 `rolling_range(ctx.now, days(7))`。若需逐个访问多个分段窗口（取每个窗口的 `.label`、`.start`、`.end`、`.range`），使用 `time_windows(ctx.now, zone, {unit, count, mode})`。

昨天按客户端当地日取值时，使用 `day_range(shift_date(date_of(ctx.now, ctx.tz), CalendarUnit::Day, -1), ctx.tz)`。

## 日历区间

在顶层 `data` 或纯 `do` 中准备 `TimeRange`，在 `query_remote!` 中用 `in_range` 过滤：

```dari
data ctx = context! { now: Context::Now, tz: Context::ClientTz };
data today_window = time_range(day_range(date_of(ctx.now, ctx.tz), ctx.tz).start, ctx.now);
```

这里的“今天截至查询时刻”取当地零点到 `ctx.now`。完整自然日的区间直接用 `day_range(today, ctx.tz)`。

跨日时按当地日历计算边界，夏令时可能使一天长于或短于 24 小时。构造日内墙钟时刻边界（如当地每日 06:30 至 14:30）使用 `at_time(day, "06:30", ctx.tz)` 和 `at_time(day, "14:30", ctx.tz)`，直接返回对应 `Instant`。见 `ops::time_window`、`ops::rolling_range`、`ops::day_range`、`ops::in_range`、`ops::at_time`。
