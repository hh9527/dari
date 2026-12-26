# 图表与表格的 `spec`

组件参数用 `=`，记录字段用 `:`，例如 `Table(data = rows, spec = {title: "列表", columns: [$.name]})`。

配置字段统一采用 snake_case，组件、类型和枚举成员采用 PascalCase。

组件标签决定图表种类，`spec` 只声明映射和配置。常用字段有 `title`、`x_label`、`value_label`、`unit`、`style: {labels: True, colors: ["#..."], sort: "none"}` 和 `layout: {label_font: 12, title_font: 16, slant_ticks: False, tick_count: 8}`，具体字段由组件校验。

四种柱条图可设 `orientation` 为 `Orientation::Horizontal` 或 `Orientation::Vertical`，默认垂直。柱条图的行高由字体驱动。`value_min` 设置轴基线，标注仍使用原始数值。适用的图表支持 `second: {value: $.other, label: "...", unit: "...", kind: "line"}` 和 `marks: [{value: 80.0, label: "阈值"}]`。

类别标签逐项显示，长名称和图例按完整文本换行，渲染层按换行数预留空间。单序列图和宽表多序列保留输入行，允许标签重复。显式长表序列、Heatmap 和 RadarChart 要求坐标唯一。Sankey 和 NetworkGraph 逐行保留平行边，NetworkGraph 要求节点 id 唯一。Histogram 分桶、BoxPlot 计算分布统计，堆叠图按声明加总。

图表和 Table 接受空结果并显示“无数据”，Table 保留表头。`spec` 的结构和字段选择在检查期确定，所选字段须存在于输入行。Table 的 `columns: [$.label, $.n]` 决定列顺序，也接受 `["label", "n"]`。裸标识 `[label, n]` 表示静态绑定引用。`labels: {label: "类别", n: "数值"}` 覆盖表头。显示格式见 `syntax::formats`。输入为 `fit_to_view()` 结果时，组件按视口自动适配（`Table` 默认前 10 条，`top(N)` 尊重 `N`；动态 `LineChart` 初始不缩放、锚定右端最新 100 点滑窗，顶部滑块支持平移与滚轮缩放到 80 桶概览；静态 `Report` `LineChart` 按布局降采样到 80 桶，无法降采样时锚定右端 100 点滑窗；柱图展示 Top 20 并附全量分布缩略条），无需在 `spec` 中指定页大小或采样方式，并自动标注口径与精确总数。

## 类别与系列标签

枚举默认显示模型发布的名称。`spec.value_labels` 可覆盖表格单元格、分类轴、饼图扇区和系列图例的标签，如 `value_labels: {cls: $.cls.lookup!(class_labels) |> unwrap_or("其他")}` 或多列拼接 `value_labels: {id: $.id.lookup!(labels, ["device", "slot"])}`。标签列支持 `String` 或 `Option(String)`；直接引用当前组件自身 `data` 表时可配合 `fit_to_view()` 使用（例如 `value_labels: {port_id: $.port_id.lookup!(port_cmp, ["olt_name", "port_name"])}`）——若自身 `fit_to_view()` 表已包含展示名列，优先直接查自身表，不要另建 `top(100)` 外部标签表导致超出 100 项时回退显示原始 ID。引用外部表时须为有界 `Table`；查找键列为 `value` 或同名字段，与输入字段的业务类型一致，且同键对应的展示标签须一致。未命中时默认显示原值。分类和系列按原值对齐，同名标签可以同时显示。查找见 `ops::lookup!`。
