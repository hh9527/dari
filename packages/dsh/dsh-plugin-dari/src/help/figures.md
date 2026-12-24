# 图表清单

| 组件（可点读 ID） | 定位 | 输入与约束 |
| --- | --- | --- |
| `figures::LineChart` | 展示按横轴排列的趋势 | 单线映射 `x`、`value`；有界长表用 `series` 区分序列，每个 `(x, series)` 唯一；宽表多指标共轴时单位一致 |
| `figures::AreaChart` | 展示填充面积趋势或堆叠构成 | 有界长表的 `(x, series)` 唯一；堆叠时指标须允许求和 |
| `figures::BarChart` | 按类别比较一个指标 | 每行一个柱条，映射 `category`、`value` |
| `figures::GroupedBarChart` | 并列比较同一指标的多个组 | 长表映射 `category`、`series`、`value`，每个类别与组的组合唯一 |
| `figures::MultiBarChart` | 并列比较多个独立指标 | 宽表用 `metrics` 选取数值列，共轴指标显式声明相同单位 |
| `figures::StackedBarChart` | 展示各组对总量的贡献或构成比 | 长表每个类别与组的组合唯一，指标须允许求和 |
| `figures::PieChart` | 展示各类别的份额 | 每行一个扇区；需要每类一个扇区时，先按类别汇总 |
| `figures::ScatterChart` | 展示两个数值的关系 | `x`、`value` 都是数值，可用数值字段 `size` 表示点大小 |
| `figures::Histogram` | 查看观测值的频数分布 | 输入原始数值观测；显式指定 `bins` 时取 1 到 200 |
| `figures::BoxPlot` | 按类别比较分布 | `x` 选类别，`value` 选原始数值观测 |
| `figures::Heatmap` | 比较两个维度交叉处的数值 | 每个 `(x, series)` 坐标唯一，`value` 决定颜色 |
| `figures::RadarChart` | 比较多个对象的指标轮廓 | 至少三个不同指标，每个指标与对象的组合唯一 |
| `figures::Sankey` | 展示从起点流向终点的关系 | 每行一条边，权重可选，平行边分别保留 |
| `figures::NetworkGraph` | 展示节点与连边 | 边表给出起点与终点，节点表提供 `id` 和 `depth`，节点 ID 唯一 |
| `figures::Gauge` | 展示单项指标的刻度值 | `x` 选名称，`value` 的展示范围为 0 到 100 |
| `figures::Table` | 展示明细或静态透视结果 | 普通长表可用 `fit_to_view()` 按行浏览；静态透视表最多 100 个索引行、14 个序列加一列索引 |

多序列趋势需要滑窗时，从每个横轴值与序列键唯一的长表出发，用 `pivot(...) |> fit_to_view()` 供 `LineChart` 按横轴取窗。长表 `series: $.字段` 的写法限于有界输入；`LineChart` 和 `AreaChart` 均会拒绝这种映射搭配 `fit_to_view()`。

同一结果还要展示明细时，从透视前的长表另接 `order_by(...) |> fit_to_view()` 供 `Table` 按行取窗。折线图用 `fit_to_view({columns: [...]})` 指定超过 10 条线时的选线依据。两轴均可完整展示时，同一绑定也可交给 `Table`。组合示例见 `faq::MULTI_SERIES`。
