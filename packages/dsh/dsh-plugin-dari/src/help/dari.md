# DARI 技术总览

用宿主文件工具保存一份 `.dari` 分析稿，将工作区内的路径传给 `dari_check({src_path})` 和 `dari_submit({src_path})`。`dari_renew_context({src_path})` 刷新稿件的时间上下文。

## 声明与类型

`data name = expr;` 声明数据节点，`report name = tree! { Report [...] };` 声明报告，唯一交付根写 `answer tree! { Answer [...] };`。顶层 `data` 或纯 `do { let x = ...; x }` 可以准备时间边界和标量。行末注释用 `#`。对象字段用 `:`，展示组件属性用 `=`。`!` 表示专门语法，例如 `query! { ... }`、`from_union!(Type, [Dataset, ...])`。

## 选择、联合与关联数据集

写查询前先确定一行代表什么。`query!` 用 `|>` 串接查询步骤，内部不使用 `let`。

在 `filter(...)` 和 `exists(...)` 的条件中，用 `&&` 表示且、`||` 表示或、`!` 表示取反。`or` 和 `unwrap_or` 用于 `Option(T)` 兜底。

```dari
|> filter(((e.enabled == True) |> unwrap_or(False)) && (e.name == "A" || e.name == "B"))
```

- **读单个数据集或子集（`from`）**：`from(demo::A as a)` 读取全集，`from(demo::A_ACTIVE as a)` 读取模型发布的子集（已含行条件并继承父集身份与成员）。`Extension` 按完整身份一对一补充字段，可直接从所属节点读取。
- **同口径联合多来源（`from` / `from_union!`）**：`from(demo::ALL_BASES as rows)` 按公共行类型读取模型发布的全部联合成员，也可用 `from_union!(demo::Base, [demo::A, demo::B] as rows)` 指定互斥成员（父集与其子集范围重叠）。需要按能力筛选成员时，在公共类型上叠加 Trait：
  ```dari
  from_union!(demo::Base + demo::WithParts + ?demo::WithSensors,
              [demo::A, demo::B] as rows)
  |> project({id: rows.id, parts: count(rows.parts), sensors: count(rows.sensors)})
  ```
  多个必选 Trait 取交集（为空时检查失败）；`?` 保留缺少该能力的成员，其计数为空；具备能力但无子项时计数为零。
- **先按专有条件筛选再对齐（`union_all!`）**：各来源需使用专有字段或专有关系筛选时，在各分支写成行内管道再用 `union_all!` 对齐到公共行类型（保留重复行并逐分支检查必选 Trait）：
  ```dari
  union_all!(demo::Base, [
      from(demo::A as a) |> filter(a.active),
      from(demo::B as b) |> filter(deny_none(b.enabled)),
  ])
  |> project({id: $.id, name: $.name})
  ```
- **沿模型关系导航（`connect` 与 `exists`）**：用 `node->role` 沿模型关系引入对端并通过 `as` 命名节点，例如 `from(demo::ALL_BASES as rows) |> connect(allow_none(rows->site) as site) |> project({id: rows.id, site_name: site.name})`。同一管道内可随时从先前已绑定节点继续导航；联合后使用公共关系前先核对各成员的关系覆盖。一对多导航会展开行，随后 `count()` 统计展开后的行数；只判断是否存在匹配而不改变原粒度时用 `filter(exists(x->role as y, ...))` 或 `filter(exists(right))`。
- **身份分组与投影后关联**：模型声明实体身份。用已绑定的节点别名分组，例如 `from(demo::EVENT as e) |> group_by(e)`。组合身份和维度可写 `group_by({event: e, category: e.category})`。每组一行，`project` 输出键、身份决定的属性及聚合值。`project` 之后的扁平列一律用 `$.列名` 访问；需跨多处复用的中间表提取为顶层 `data`，明细投影保留完整身份键且右侧按该身份唯一时，可继续用 `connect(right)` / `exists(right)` 按身份匹配（详见 `faq::JOIN_AFTER_PROJECT`）。
- **字段能力、类型常量与可空语义**：`T::字段` 可查字段类型及允许运算。度量/单位与业务类型常量须按声明类型构造（如 `Percent(80)`），枚举须带命名空间前缀（如 `demo::Status::Active`），枚举排序需要模型声明顺序。`Option(T)` 表示可空值：远端筛选 `Option(Bool)` 与 `connect` 默认只保留明确成立/匹配的行（`deny_none`）；涉及可空否定或可能未匹配的关联时会给出告警，可用 `deny_none(...)` 显式确认或改用 `allow_none(...)` 保留未知/未匹配行。只供后续远端查询组合的中间表可保留全量，独立执行或展示的查询须落入有限视界（如 `count()`、有限分组、`top(N)`、`fit_to_view()`、`pivot`），见 `syntax::query!`。

## 完整分析稿

| 查询结尾 | 结果类型 | 展示写法 |
| --- | --- | --- |
| `count()` 或 `count_distinct(...)` | `Int` | `Kpi(label = "数量") [UseValue(ref = total)]` |
| `group_by({}) |> project({n: count()})` | `Table(Schema)` | `Table(data = rows)` |
| `into_one()` | 单行 `Schema` | `UseValue(ref = row.n)` |
| `fit_to_view()` | `Viewport(Schema)` | `Table(data = page)` 或兼容的图表。需要复用时，从添加视口前的中间表开始另一个查询 |

下例用演示模型统计最近七天各分类的事件数。`occurred_at` 为 `Instant`，直接构造滚动时间窗并通过 `in_range` 下推过滤。结果中的 `$.category` 形式既可以在 `query!` 管道中直接指代当前游标节点或上一步投影列，也可以用于表格列、图表轴和 `map_opt(row, $.field)`。

```dari
data ctx = context! { now: Context::Now };
data window = rolling_range(ctx.now, days(7));
data events = query! {
    from(demo::EVENT as e)
    |> filter(in_range(e.occurred_at, window))
    |> group_by({category: e.category})
    |> project({category: e.category, n: count()})
    |> order_by(desc($.n))
    |> top(5)
};
answer tree! {
    Answer [
        h1 ["事件数量最多的分类"],
        Table(data = events, spec = {
            columns: [$.category, $.n],
            labels: {category: "分类", n: "事件数"}
        })
    ]
};
```

`tree!` 负责组织展示。正文引用已求得的标量用 `UseValue(ref = name)`，引用报告用 `UseReport(ref = name)`。检查失败时按 `dari_check` 返回的位置和原因修稿。
