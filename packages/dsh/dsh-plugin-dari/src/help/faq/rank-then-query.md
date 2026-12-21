# 怎样先取榜单再查询明细？

先计算完整口径下的榜单，再在第二个远端查询中以榜单的设备身份筛选明细。以下示例假设两份数据集发布了共同的完整设备身份，榜单每设备一行。

```dari
data ranked = query! {
    from(demo::Device::SOURCE as d)
    |> project({device: d.id, score: d.score})
    |> order_by(desc($.score))
    |> top(10, asc($.device))
};

data details = query! {
    from(demo::Event::SOURCE as e)
    |> project({device: e.device_id, event: e.id, ts: e.ts})
    |> filter(exists(ranked))
    |> order_by(desc($.ts), asc($.event))
    |> fit_to_view()
};
```

`exists(ranked)` 保留匹配榜单身份的事件，并保持事件粒度。需要带出榜单分数时，可改用 `connect(deny_none(ranked))`，此时模型须能证明榜单匹配键唯一。榜单限行只限定设备数量，明细查询仍需自己的结果边界（如示例中的 `fit_to_view()`，由组件按视口适配并报告精确总数）。见 `ops::top`、`ops::fit_to_view`、`ops::filter`、`faq::INTERMEDIATE_QUERY`。
