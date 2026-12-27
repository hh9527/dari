# 查询节点绑定 `as`

`query!` 内在 `from`、`from_union!`、`union_all!`、`connect` 和 `exists` 中用 `as <名称>` 直接命名图节点；`project` 之后统一使用 `$.列名`。

`filter_in!(Dataset as x, predicate)` 和 `filter_in!(Trait as x, predicate)` 的局部别名 `x` 仅在本次谓词内有效。后续步骤继续使用联合来源的别名。

```dari
from(demo::PORT as p)
|> filter(p.up == True)
|> connect(deny_none(p->device) as dev)
|> filter(exists(dev->alarms as al, al.severity == demo::Severity::Critical))
|> group_by({id: dev.id})
|> project({id: dev.id, ports: count()})
|> order_by(desc($.ports))
|> top(10)
```

`exists(dev->alarms as al, ...)` 中绑定的 `al` 作用域仅限于其谓词表达式，兄弟 `||` / `&&` 分支可复用相同别名；谓词内也可继续写嵌套 `exists(al->..., ...)`。
