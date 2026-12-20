# 局部变量与子查询复用

`query_remote!` 内部只接受单条流式管道，不使用 `let`。若需要在本地纯计算表达式中绑定中间变量，使用 `do { let x = ...; ... }`；若需要在多个查询或同一查询的多处复用远端中间结果，在顶层声明 `data sub = query_remote! { ... };`，下游 `query_remote!` 中直接写 `sub |> ...`、`from(sub as s)` 或在 `connect` / `exists` 中引用 `sub`（只被下游远端查询消费时会自动内联，不受 500 行限制）。

```dari
data recent = query_remote! {
    from(demo::Event::SOURCE as e)
    |> filter(e.occurred_at >= start_at)
    |> project({id: e.id, occurred_at: e.occurred_at})
};
```

管道中的节点命名见 `syntax::as`。
