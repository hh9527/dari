# 怎样先取榜单再查询明细？

先计算完整口径下的榜单，再在第二个远端查询中以榜单的设备身份筛选明细。以下示例假设两份数据集发布了共同的完整设备身份，榜单每设备一行。

```dari
data ranked = query! {
    from(demo::DEVICE as d)
    |> project({device: d.id, score: d.score})
    |> order_by(desc($.score))
    |> top(10, asc($.device))
};

data details = query! {
    from(demo::EVENT as e)
    |> project({device: e.device_id, event: e.id, ts: e.ts})
    |> filter(exists(ranked))
    |> order_by(desc($.ts), asc($.event))
    |> fit_to_view()
};
```

要保留全部并列第一，在榜单投影后用 `filter($.score == max($.score))` 替换排序和固定条数截取。分数可空时显式处理比较结果的空值。见 `faq::FILTER_BY_AGGREGATE`。

- 仅筛选明细用 `filter(exists(ranked))`。需要带出分数时，在明细 `project` 保留完整共同身份后，将筛选换为 `connect(deny_none(ranked) as r)`，再用 `project({event: $.event, score: r.score})` 选择所需列并相应调整排序。
- 按共同身份带出分数时，榜单要能证明每个匹配键至多一行。分组时额外加入名称、类别等描述列会改变分组粒度。先确认完整身份，描述列可由身份决定时直接投影。若确实需要多个维度，保留真实粒度，不能随意删掉键。
- 每段远端管道都放在 `query! { ... }` 内。只供后续查询消费的榜单无需截断，最终明细仍需自己的结果边界。见 `ops::fit_to_view`、`faq::INTERMEDIATE_QUERY`。
