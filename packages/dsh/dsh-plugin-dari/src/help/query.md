# 查询与有限视界

`data rows = query! { from(DATASET as a) |> ... };` 由单条流式管道组成。图节点通过 `from(... as x)`、`connect(x->role as y)`、`exists(x->role as y, ...)` 绑定；`project` 之后一律用 `$.列名`；可复用的中间查询提取为顶层 `data`。与行无关的外部表达式按类型作为查询参数传入。只用于后续远端组合的中间表可保留全量，见 `faq::INTERMEDIATE_QUERY`。

按输入行的字段值筛选时，直接写 `filter(starts_with(a.name, "test"))` 或 `filter(in_subnet(a.ip_address_ipv4, "10.137.0.0/16"))`。若名称已投影为 `name`，写 `filter(starts_with($.name, "test"))`。误写 `filter(exists(a.name, starts_with($, "test")))` 会在裸 `$` 处报错。使用 `exists(left.field, right.field)` 匹配另一关系的列值，或用 `exists(a->role as peer, peer.field == ...)` 沿关系筛选对端。

独立执行或面向展示的远端查询只需落入**有限视界**，无需手算取回行数。以下算子自然构成有限视界：

- **汇总与标量**：`count()`、`count_distinct(...)`、`group_by({})`、`into_one()`、`into_opt()`（均无需限行）。
- **有限分类分组**：按有限枚举或周期位置 `group_by({ ... })`；筛选与去重不扩大视界，一对多展开后需重新收口。
- **业务排名**：`order_by(...) |> top(N)`（`N <= 100`），或分区排名 `ops::top_per` / `ops::wide_per`。
- **视口滑窗**：长清单、明细或有序图表直接用 `order_by(...) |> fit_to_view()`，由组件自动适配并报精确总数（`Table` 默认前 10 条，`top(N)` 尊重 `N`；动态 `LineChart` 初始不缩放、锚定右端最新 100 点滑窗，顶部滑块支持平移与滚轮缩放到 80 桶概览；静态 `Report` `LineChart` 按布局降采样，无法降采样时锚定右端 100 点滑窗；柱图默认展示前 20 条并附全量分布缩略条），见 `ops::fit_to_view`。
- **多序列透视**：`pivot` 声明 `index`、`columns` 和 `values`。静态展示最多 100 个索引值，表格最多 14 个序列加索引，折线图最多 10 条线。业务指定前 N 条用 `max_columns` 配合 `rank_columns`。折线图行轴开窗用 `fit_to_view()`，列轴溢出时的选线依据写在 `fit_to_view({columns: [...]})` 中，见 `ops::pivot`

显式标注结果类型的查询、`pivot`、`fit_to_view()`、`into_one()`、`into_opt()`、`|> count()` 和 `|> count_distinct(...)` 产生独立结果。所有静态组件统一上限为 **100 行 / 10 根线**；超出单视图可读范围时，改用 `fit_to_view()`、调整粒度或如实说明，不要静默截短业务口径。
