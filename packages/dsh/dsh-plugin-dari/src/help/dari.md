# DARI 技术总览

用宿主文件工具保存一份 `.dari` 分析稿，将工作区内的路径传给 `dari_check({src_path})` 和 `dari_submit({src_path})`。`dari_renew_context({src_path})` 刷新稿件的时间上下文。

## 声明与类型

`data name = expr;` 声明数据节点，`report name = tree! { Report [...] };` 声明报告，唯一交付根写 `answer tree! { Answer [...] };`。顶层 `data` 或纯 `do { let x = ...; x }` 可以准备时间边界和标量。行末注释用 `#`。对象字段用 `:`，展示组件属性用 `=`。`!` 表示专门语法，例如 `query_remote! { ... }`、`from_union!(Type, [Dataset, ...])`。

## 从输入到结果

- `from(T::SOURCE as x)` 读取全集，`from(T::子集名 as x)` 读取继承父集成员的子集。`from(T::ALL as x)` 或 `from_union!(T, T::ALL as x)` 按公共类型读取联合成员。专有条件可先在各分支写成行内管道，再用 `union_all!(T, [from(...) |> ..., from(...) |> ...])` 对齐。
- 先确定一行代表什么。`query_remote!` 内不再使用 `let`，统一采用流式管道写法：在 `from(... as x)`、`connect(... as y)`、`exists(... as z, ...)` 中通过 `as` 绑定图节点，用 `node->role` 沿模型导航引入对端（一对多会展开行）；`project` 之后的扁平列一律用 `$.列名` 访问，需跨多处复用的中间表提取为顶层 `data`。只判断是否匹配用 `filter(exists(x->role as y, ...))` 或 `filter(exists(right))`，保留原粒度。
- 模型声明实体身份。`group_by(node)` 按身份分组，`group_by({owner:node, kind:d.kind})` 可组合身份和维度。每组一行，`project` 输出键、身份决定的属性和 `count()`、`avg(列)` 等聚合值。明细投影保留完整身份键时可继续按身份匹配。
- `T::字段` 可查字段类型及允许运算。常量按声明的业务类型构造，枚举写 `Type::Variant`，枚举排序需要模型声明顺序。

`Option(T)` 表示可空值。远端查询筛选 `Option(Bool)` 与 `connect` 默认只保留明确成立/匹配的行（`deny_none` 口径）；涉及可空否定或可能未匹配的关联时会给出告警，可用 `deny_none(...)` 显式确认，或改用 `allow_none(...)` 保留未知/未匹配行。只供后续远端查询组合的普通表可保留全量。取回结果时检查行数上界，见 `syntax::query_remote!`。

## 完整分析稿

下例用演示模型统计最近七天各分类的事件数。`occurred_at` 为 `Instant`，直接构造滚动时间窗并通过 `in_range` 下推过滤。结果中的 `$.category` 形式既可以在 `query_remote!` 管道中直接指代当前游标节点或上一步投影列，也可以用于表格列、图表轴和 `map_opt(row, $.field)`。

```dari
data ctx = context! { now: Context::Now };
data window = rolling_range(ctx.now, days(7));
data events = query_remote! {
    from(demo::Event::SOURCE as e)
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
