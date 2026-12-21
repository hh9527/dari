# 怎样取每个设备的最新采样？

先投影设备身份、采样时间、并列次键和观测值，再在每个设备内按时间取首行。以下示例使用模型发布的完整非空设备身份 `device_id`，并假设 `slot_id` 可以确定同一设备、同一时刻的采样顺序。

```dari
data latest = query! {
    from(demo::Sample::SOURCE as s)
    |> project({device: s.device_id, ts: s.ts, slot: s.slot_id, value: s.value})
    |> top_per({device: $.device}, desc($.ts), 1, asc($.slot))
    |> order_by(asc($.device))
    |> fit_to_view()
};
```

先排名再筛选观测值，得到最新采样中有观测值的设备。先用 `is_some` 筛选观测值再排名，得到每个设备的最新有效采样。示例末尾使用 `fit_to_view()` 将完整有序设备清单交给展示组件按视口适配展示并自动报告精确总数；后续需要继续关联或汇总时省略 `fit_to_view()`。见 `ops::top_per`、`ops::fit_to_view`、`ops::filter`。
