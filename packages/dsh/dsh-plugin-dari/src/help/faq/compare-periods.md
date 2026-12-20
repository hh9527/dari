# 如何比较同一实体的两期数据？

分别声明两个源节点，组合后按两期条件筛选，再用身份对齐。下面假设每个节点的身份都是要比较的实体，且两期界限和 `ts` 同类型。

```dari
from(demo::Sample::SOURCE as before)
|> pair(from(demo::Sample::SOURCE as after))
|> filter(before.ts >= start && before.ts < mid)
|> filter(after.ts >= mid && after.ts < end)
|> group_by({before: before, after: after})
|> project({old: avg(before.value), new: avg(after.value)})
|> order_by(desc(difference($.new, $.old)))
|> top(10)
```

变化值也可用比率或增长率排名。比率的分母为零、增长率的分母非正时结果为空。详见 `ops::pair`、`ops::ratio` 和 `ops::growth_rate`。
