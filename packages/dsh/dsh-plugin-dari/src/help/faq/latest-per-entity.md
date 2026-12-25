# 怎样取每个设备的最新采样？

只需要最新值时，先按主体分组，在 `project` 中使用 `ops::latest`。模型成员的 info 会列出支持该能力的观测列。

```dari
data current = query! {
    from(ic::SERVER_KPI as k)
    |> connect(deny_none(k->device) as d)
    |> group_by(d)
    |> project({id: d.id, name: d.name, power: latest(k.system_power)})
    |> filter(deny_none($.power > Watts(800)))
    |> order_by(asc($.id))
    |> fit_to_view()
};
```

上例先取最新采样，再比较阈值。最新一行为空时结果也为空。要找最新有效值，在分组前加入 `filter(is_some(k.system_power))`。同组多个 `latest` 共享选行；`avg` 仍统计全部合格采样。

需要完整采样行、对应时间或自定义并列次序时，使用 `top_per`。先投影设备身份、采样时间、并列次键和观测值，再在每个设备内按时间取首行。以下示例使用模型发布的完整非空设备身份 `device_id`，并假设 `slot_id` 可以确定同一设备、同一时刻的采样顺序。

```dari
data latest = query! {
    from(demo::SAMPLE as s)
    |> project({device: s.device_id, ts: s.ts, slot: s.slot_id, value: s.value})
    |> top_per({device: $.device}, desc($.ts), 1, asc($.slot))
    |> order_by(asc($.device))
    |> fit_to_view()
};
```

先排名再筛选观测值，得到最新采样中有观测值的设备。先用 `is_some` 筛选观测值再排名，得到每个设备的最新有效采样。示例末尾使用 `fit_to_view()` 将完整有序设备清单交给展示组件按视口适配展示并自动报告精确总数；后续需要继续关联或汇总时省略 `fit_to_view()`。见 `ops::top_per`、`ops::fit_to_view`、`ops::filter`。
