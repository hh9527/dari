# 中间查询也要限行吗？

普通远端表只供后续远端查询组合时，保留全量。若同时要展示清单，单独对展示分支限行。下面的统计覆盖全部命中记录。

```dari
data hits = query_remote! {
    from(demo::Event::SOURCE as e)
    |> filter(e.active == True)
    |> project({id: e.id})
};
data total = query_remote! {
    hits |> count()
};
data page = query_remote! {
    hits |> order_by(asc($.id)) |> truncate(100)
};
```

把 `top(100)` 放在 `hits` 内会让统计只覆盖入选行。`truncate` 的计数随展示页绑定。取回规则见 `syntax::query_remote!`。
