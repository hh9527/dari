# 查询与有限视界

`data rows = query! { from(DATASET as a) |> ... };` 由单条流式管道组成。图节点通过 `from(... as x)`、`connect(x->role as y)`、`exists(x->role as y, ...)` 绑定；`project` 之后一律用 `$.列名`；可复用的中间查询提取为顶层 `data`。与行无关的外部表达式按类型作为查询参数传入。只用于后续远端组合的中间表可保留全量，见 `faq::INTERMEDIATE_QUERY`。

独立执行或面向展示的远端查询只需落入**有限视界**，无需手算取回行数。以下算子自然构成有限视界：

- **汇总与标量**：`count()`、`count_distinct(...)`、`group_by({})`、`into_one()`、`into_opt()`（均无需限行）。
- **有限分类分组**：按有限枚举或周期位置 `group_by({ ... })`；筛选与去重不扩大视界，一对多展开后需重新收口。
- **业务排名**：`order_by(...) |> top(N)`（`N <= 100`），或分区排名 `ops::top_per` / `ops::wide_per`。
- **视口滑窗**：长清单、明细或有序图表直接用 `order_by(...) |> fit_to_view()`，由组件自动适配并报精确总数（`Table` 在 `Answer` 中前 10 条、`Report` 中前 20 条；时序图超 100 点自动 80 桶概览并支持缩略轴滑窗/缩放钻取明细，柱图默认展示前 20 条并附全量分布缩略条），见 `ops::fit_to_view`。
- **多序列透视**：`pivot` 按两轴独立声明表达范围（**线数 `max_columns <= 10`，点数 `max_rows <= 400`**，透视 `Table` 至多 110 行），**不需要计算 `线数 × 点数`**；多线时序超过 400 点或需滑窗缩放时，省略 `max_rows` 并在末尾接 `|> fit_to_view()`（用于 `LineChart`），见 `ops::pivot`。

显式标注结果类型的查询、`pivot`、`fit_to_view()`、`into_one()`、`into_opt()`、`|> count()` 和 `|> count_distinct(...)` 产生独立结果。仅当多维组合超出单视图可读范围（普通 `Table` 与 `LineChart` 至多 400 行，透视 `Table` 与其他图表至多 110 行）时，才需改用 `fit_to_view()`、调整粒度或如实说明，不要静默截短业务口径。
