# `tree!` 与交付

树节点写 `Component(attr = value) [children]`。无属性时直接接方括号，例如 `ul [li ["第一项"], li ["第二项"]]`，有序列表用 `ol`。`tree!` 组织文本、组件引用和条件。计算、映射和格式准备放在前序 `data` 或 `do`。

固定文案直接写字符串，查询结果用 `UseValue` 引用，例如 `p ["最近 7 天共 ", UseValue(ref = total), " 条"]`。

`UseValue` 接受标量和 `Option(标量)` 的直接引用。空值显示“无数据”。`into_one()` 保证恰好一行，行内的 `sum` 等字段仍可为空。可直接写 `UseValue(ref = row.total)`。`deny_none` 会删掉空值所在行，可能使 `into_one()` 失去恰好一行的保证。若业务要求空值显示为零，在 `data` 中用 `unwrap_or` 提供同类型默认值。

字面量、调用和算术提前放在 `data` 中。先用 data highest_value = map_opt(highest,$.value); 准备可选标量，再用 UseValue(ref = highest_value) 展示。记录字段可先在 `data` 或 `do` 中绑定。条件写 `if condition [...] else [...]`；可选行写 `if let Some(row) = highest [...] else [...]`，行存在不代表其中字段非空，可继续解构。各分支均检查类型，执行时只渲染选中分支。

图表和 Table 可直接内联在 Answer 或 Report 中，如 `BarChart(data = rows, spec = {...})`。组件配置见 `syntax::spec`。

报告写 `report report = tree! { Report(title = "标题") [...] };`，Answer 用 UseReport(ref = report) 交付链接。title 用于 document.title 和链接名，默认取报告绑定名；可选 `page = "scroll" | "portrait" | "landscape"`（默认 `"scroll"` 不分页；纵向/横向分页模式下顶层 `hr` 换页，每页首个 heading 自动作页标题，打印自动选 A4 方向）。正文标题用 h1、h2、h3，图表标题用 spec.title。支持 section、h1、h2、h3、p、div、span、ul、ol、li、blockquote、pre、code、strong、em、a、br、hr、UseValue、Grid、Kpi、Note；报告归档源码和 context。

排版组件：`Grid(cols = 2) [...]`（静态整数 2–4，默认 2，窄屏自动折单列，打印保留分栏）、`Kpi(label = "指标名", note = "可选口径") [UseValue(ref = total)]`、`Note(title = "可选标题") [...]`。报告首屏可先放 `Grid` 摘要指标与主图，分域短图可用 `Grid(cols = 2)` 并排，统计口径与范围说明用 `Note` 收纳为次要说明块或置于文末。

Answer 用 SVG 附件与 Markdown 图片展示图表，用 Markdown 展示 Table。Report 内嵌图表并将 Table 渲染为 HTML 表格。两处共享同次执行的数据。SVG 内嵌最终图表输入的 CSV 和 `spec`。

`dari_submit` 回执提供实际展示的图表 CSV、Markdown 表格和按引用列出的 UseValue 展示值。按 `answer` 或 `reports` 路径和编号定位。Answer 和各 Report 按展示顺序分别编号“图 1、图 2”和“表 1、表 2”，只计选中分支的组件。普通表格的原始 Int 和 Float 列按展示行统计非空、零值和非零个数、极值及合计。带换算或值标签的列跳过统计。

UseValue 的数值精度和时间格式见 `syntax::formats`。
