# 展示树与交付

树节点写 `Component(attr = value) [children]`。tree! 只组织文本、组件引用和条件；计算、映射和格式准备放在前序 `data`或 `do`。

固定文案直接写字符串，查询结果用 `UseValue` 引用，例如 `p ["最近 7 天共 ", UseValue(ref = total), " 条"]`。

UseValue(ref = a.b.c) 只接受直接标量引用，字面量、调用、算术和空值默认值处理提前放在 data 中。先用 data highest_value = map_opt(highest,$.value); 准备可选标量，再用 UseValue(ref = highest_value) 展示。记录字段可先在 `data` 或 `do` 中绑定。条件写 `if condition [...] else [...]`；可选行写 `if let Some(row) = highest [...] else [...]`，行存在不代表其中字段非空，可继续解构。各分支均检查类型，执行时只渲染选中分支。

图表及 Table 直接内联在 Answer 或 Report 中，例如 `BarChart(data = rows,spec = {...})`。spec 不含 kind，组件标签决定种类。完整组件和配置见 `help::FIGURES_COMPONENTS`。

报告写 `report report = tree! { Report(title = "标题") [...] };`，Answer 用 UseReport(ref = report) 交付链接。title 用于 document.title 和链接名，默认取报告绑定名；正文标题用 h1、h2、h3，图表标题用 spec.title。支持 section、h1、h2、h3、p、div、span、ul、ol、li、blockquote、pre、code、strong、em、a、br、hr、UseValue；报告归档源码和 context。

Answer 的图表为 SVG 附件与 Markdown 图片，Report 内嵌图表；Table 分别为 Markdown 表格和 HTML 表格。两处分别渲染、共享同次执行的数据。submit 回执提供本次实际展示的数据文档：图表为 CSV，表格为 Markdown，UseValue 按引用列出展示值；按 answer/reports 路径与图表编号定位。根据回执理解数据，无需读取 HTML 或 SVG 附件。Answer 和各 Report 按实际展示顺序分别编号“图 1、图 2”与“表 1、表 2”；未选中分支不占编号，title 无需手写编号。

数值默认最多两位小数并去尾零，Int 保留整数。Percent(12.0) 与 Ratio(0.12) 都显示为 12%，原值、排序和计算不变；无需手动乘以 100。UseValue 用 precision = 3 覆盖数值精度（静态整数 0..12）；图表与 Table 的类型展示、精度和数据形态见图表分册。
