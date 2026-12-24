# 如何按实体分组并显示名称？

对输入中的实体节点分组，投影完整身份及其决定的名称。同名不同身份各占一行。

```dari
...
|> group_by(owner)
|> project({id: owner.id, name: owner.name, n: count()})
|> order_by(desc($.n)) |> top(10)
```

示例中 `owner` 已由 `events` 引入，且模型发布了单列身份 `id`。复合身份须逐列投影。若输入保留未匹配的实体，按业务口径将键写为 `allow_none(owner)` 或 `deny_none(owner)`。详见 `ops::group_by`。

若业务粒度由多个标量维度共同决定，可将它们分别写为分组键，再在 `project` 中读取对应列：

```dari
...
|> group_by({id: owner.id, name: owner.name})
|> project({id: $.id, name: $.name, n: count()})
```

`group_by({owner: owner})` 按实体身份分组。身份能确定名称时，直接用 `owner.name` 投影。关联节点的属性通过 `group_by` 前引入的节点绑定访问，例如先用 `connect` 引入设备，然后投影 `device.name`。分组后的 `$.键名` 引用单个键列，`$.owner.name` 这类成员链在这里不可用。
