# 如何按当地钟点、星期或月份跨周期对齐？

标量计算可调用 `time_bucket(t, BucketUnit::HourOfDay, zone)`，也可选 DayOfWeek 或 MonthOfYear。详情见知识卡 `ops::time_bucket`。

逐日比较同一钟点时同时保留日期和钟点。只按钟点分组会把各日同一钟点的采样合并，夏令时回拨的重复钟点也归入同一组。

```dari
data ctx = context! { tz: Context::ClientTz };
data rows = query! {
    from(demo::SAMPLE as a)
    |> group_by({
        day: time_bucket(a.ts, BucketUnit::Day, ctx.tz),
        hour: time_bucket(a.ts, BucketUnit::HourOfDay, ctx.tz)
    })
    |> project({day: $.day, hour: $.hour, value: avg(a.metric)})
    |> order_by(asc($.day), asc($.hour))
    |> fit_to_view()
};
```

同一时间列的周期位置可用有限值域证明组数。加上日期后还需约束日期范围。缺采的桶没有记录。
