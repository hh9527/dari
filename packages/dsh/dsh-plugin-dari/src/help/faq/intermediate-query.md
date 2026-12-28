# 中间查询也要限行吗？

只供后续 `query!` 组合的普通关系无需限行，也可以暂不投影。下面假设 `demo::EVENT` 有非空布尔字段 `active` 和可排序的唯一键 `id`。总数覆盖所有命中记录，清单按 ID 分页。

```dari
data active = query! {
    from(demo::EVENT as e) |> filter(e.active == True)
};
data total = query! { active |> count() };
data page = query! {
    from(active as b)
    |> project({id: b.id})
    |> order_by(asc($.id)) |> fit_to_view()
};
answer tree! { Answer [UseValue(ref = total), Table(data = page)] };
```

`e` 只在第一个查询内有效。未投影的单节点关系可用 `from(active as b)` 重新绑定，也可写 `active |> project({id: $.id})`。`active` 是关系名，不能用 `active.id` 读取当前行。

未投影的多节点关系可直接 `count()` 统计连接后的行数。需要读取成员时，先在上游用各节点别名投影，再用 `$.列名`。不能用 `as b` 把多个节点合成一个端点。

普通表读回宿主时须证明至多 100 行。直接展示明细须先 `project`，再按需要排序并用 `fit_to_view()` 分页。只有业务要求取前 N 行时才用 `top(N)`，放在公共查询中会同时缩小统计范围。

`connect` 和 `exists` 的参照输入保留普通关系计划。`fit_to_view()` 和 `pivot()` 放在单独的展示分支。详见 `ops::fit_to_view` 和 `syntax::query!`。

未被引用的顶层查询也会校验。交付前删除未使用的声明，保留的独立结果应有可证明的行数上界或使用视口分页。
