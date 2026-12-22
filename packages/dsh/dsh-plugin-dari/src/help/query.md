# 查询与取回上界

`data rows = query! { from(DATASET as a) |> ... };` 由单条流式管道组成。图节点通过 `from(... as x)`、`connect(x->role as y)`、`exists(x->role as y, ...)` 绑定；`project` 之后一律用 `$.列名`；可复用的中间查询提取为顶层 `data`。与行无关的外部表达式按类型作为查询参数传入。只用于后续远端组合的普通表可保留全量，见 `faq::INTERMEDIATE_QUERY`。

独立执行的远端结果须在检查期证明有界（至多 400 行）。包括直接展示、取下标、读取计数、传给 `is_empty(table)` 等值运算的表，以及没有消费者的独立查询。同一张表既用于关联又要展示时，可单独给展示分支排序和限行。显式标注结果类型的查询、`pivot`、`fit_to_view()`、`into_one()`、`into_opt()`、`|> count()` 和 `|> count_distinct(...)` 产生独立结果。

## 怎么推导

- 筛选和去重不会增加行数。存在性筛选保留左侧上界，一对多展开后须重新证明。
- `group_by({})` 恒为 1 行（后接 HAVING `filter` 或 `deny_none(avg)` 等可落为 `0..=1`）；可用 `|> into_one()` 解包为 `Schema`，单值计数直接用 `|> count()` / `|> count_distinct(...)` 得 `Int`。按有限枚举或周期位置分组可用键的值域证明组数。可空键保留空组时须计入缺失值。
- 面向展示的有序清单或图表滑窗直接用 `order_by(...) |> fit_to_view()`，组件按视口自动适配（`Table` 在 `Answer` 中前 10 条、在 `Report` 中前 20 条，图表前 100 条，自动报精确总数），见 `ops::fit_to_view`。
- 分区取前 N 名用 `ops::top_per` 或 `ops::wide_per`；分区数可能超出单次展示预算时，可在末尾接 `order_by(...) |> fit_to_view()`。
- `pivot` 分别限制行键和列键数量，见 `ops::pivot`。

- 每个普通 `Table` 和 `LineChart` 最多 400 行，透视 `Table` 和其他图表最多 110 行；`pivot` 统一最多 10 条序列（`max_columns <= 10`）、最多 400 个索引点（`max_rows <= 400`）。超出时应换用合适的呈现或粒度，不要静默截短业务口径。
