# 中间查询也要限行吗？

普通远端表只供后续远端查询组合时，保留全量。若同时要展示清单，单独对展示分支限行。下面的统计覆盖全部命中记录。

`connect(right)` 和 `exists(...)` 的参照查询必须保留为普通关系计划。若要展示同一查询的结果，在单独的分支使用 `fit_to_view()` 或 `pivot()`。

```dari
data hits = query! {
    from(demo::EVENT as e)
    |> filter(e.active == True)
    |> project({id: e.id})
};
data total = query! {
    hits |> count()
};
data page = query! {
    hits |> order_by(asc($.id)) |> fit_to_view()
};
```

把 `top(100)` 放在 `hits` 内会让统计只覆盖入选行。`fit_to_view()` 的精确总数随展示组件绑定，详见 `ops::fit_to_view` 与 `syntax::query!`。
