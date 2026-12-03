# .dari 语言手册

本环境使用 `.dari`，工具为 dari_check({src_path})、dari_submit({src_path})、dari_renew_context({src_path})；用宿主文件工具读写工作区文件。分析顺序见 oks://help/workflow.md，行为约束见 oks://help/rules.md。

先用宿主文件工具保存分析稿，再将工作区内的相对或绝对路径传给工具，例如 `dari_check({ "src_path": "/path/of/source.dari" })`。

## 声明与类型

这是围绕数据获取、处理和展现的流水线定义语言：声明式、强类型、有边界。query_remote! 由外部模型证明领域查询，query! 由本地证明关系处理，遵循有类型约束的 SQL 语义；tree! 组织展现。! 标识特殊语法或语义边界，不表示立即执行。语言提供有限算子组合，不开放手写函数、循环、递归、任意代码或物理 source。

顶层按依赖顺序声明：`type T = Schema({...});` 定义类型；`data name = expr;` 绑定可缓存的数据节点；`report name = tree! { Report [...] };` 绑定报告；唯一交付根为 `answer tree! { Answer [...] };`，不写名称或等号。节点内 let 命名不可变的计划片段，不增加缓存或物化边界。

注释使用 `#` 到行尾，字符串内保持原值。绑定、对象键、列名和函数参数采用 ASCII snake_case；类型、枚举成员与扩展组件采用 PascalCase，HTML 元素保持原标签名。对象字段用 `:`，tree! 节点属性用 `=`；布尔与空值为 True/False/None。中文写在展示文案与标签中。

Dataset、成员、类型、enum 和 Relation 使用 dari_kg_info 发布的精确 .dari 符号；知识卡片中的 JSON 查询不是源码语法。

表结果为 Table(Schema({...}))，可选单行为 Option(Schema({...}))；表字段为逻辑标量或 Option(T)。业务 newtype 保留名义类型和计算约束，相同物理存储不代表可以混算。共享概念包括 Percent、Ratio、EpochMillis、DateTimeUtc、DateTimeTz 和 TimeZone。

`data x = do { let a = ...; a };` 表达局部纯计算：let 不可变、按依赖顺序声明、仅块内可见，末尾表达式决定返回类型。do 可以嵌套并引用数据节点，不能嵌入上下文获取、查询或展示结构；data 才是缓存边界。

## 查询计划与结果边界

query!/query_remote! 内 let 支持顺序 shadow：右侧使用旧绑定，后续使用新绑定，已保存的分支保留旧计划。后置 `.as!(name)` 绑定并返回当前计划，遵循相同规则；connect 后绑定新对端节点。

结果列通过实际 let 绑定访问，没有隐式 out。project 可从一个明确输入推导 Schema；引用多个输入时先 join 或 connect，再从关联计划投影。筛选、投影、聚合、排序按书写顺序组成计划。

```telora
data top = query! {
    let rows = from(samples);
    let rows = rows |> filter(rows.value > 50.0);
    let rows = rows |> project({name:rows.name,value:rows.value});
    rows |> order_by(desc(rows.value)) |> top(10)
};
```

每个顶层 `data x = query_remote! { ... };` 及实际执行的远端阶段，在 check 时必须证明结果至多 500 行，包括未使用的远端节点；不能先取无界远端结果，再依赖本地 take。远端适配器执行后返回有类型的行；直接展示使用缓存结果，本地 query! 消费时才按 Schema 导入独立 SQLite，同次提交不重复取数或导入。远端与本地不拼接 SQL。query! 可保留无界 SQL 计划供后续组合，物化到 JS 前必须证明至多 500 行；单个 Table 或图表输入必须证明至多 110 行，超界先聚合或按业务排序后 take，不自动截断，也不按整份报告累计。展现还须满足组件类型及空数据规则。聚合针对完整输入，不先截取样本。is_empty(table) 对已取得的有界结果检查缓存，对无界本地计划使用 EXISTS，不物化全表。take(n) 的 n 为静态整数 1..500，多行取前 N 必须 order_by；已知有界输入的后处理无需重复 take。无分组聚合至多一行，可直接 take_opt()，返回 Option(Schema)。可选行在展示树中解构，见下文。

## 远端领域查询

来源常量采用大写命名，例如 `ic::SERVER_DEVICE: Dataset(ic::ServerDevice)`。`from(ic::SERVER_DEVICE)` 选择服务器来源，`cast_as(ic::DeviceBase)` 选择公共类型，`project` 决定结果行的字段。

同一模型的多个远端分支可以各自筛选、投影，再在一个 `query_remote!` 中用 `a |> union_all(b)` 合并。分支使用同名、同序、业务类型一致的列，可以用固定标量区分来源。合并保留重复行，任一分支可空的列在结果中也可空。合并后按结果列统一排序，再用 `top(N)` 或 `take(N)` 限制返回行数。`take(N)` 的总数覆盖所有分支的完整结果。 如需按同一业务身份统计，可直接用 `merged |> count_distinct(merged.device_id)` 结束远端查询。它跨所有分支去重，忽略空值，并返回一行 `{count: Int}`。 合并后也可以先用 `group_by({key: merged.key})` 分组，再用 `project({key: grouped.key, n: count()})` 或 `sum(grouped.n)` 聚合。此时 `take(N)` 的总数按聚合后的分组计算。

IC 的跨设备域清单要求各分支先用模型发布的共同类型对齐。可在各设备源上筛选后直接使用 `cast_as(ic::DeviceBase)`。转换提供统一的 `device_id`、`name`、`ip` 和 `_kind` 列。按 IP 查找未知设备域的全部设备时，以各域台账为准。将已转换分支在同一个远端查询中 `union_all`。同 IP 的不同身份各保留一行。使用各域原生分类或其他详情时，按具体设备域查询。

```telora
data devices = query_remote! {
    let servers = from(ic::SERVER_DEVICE).as!(s)
        |> filter(s.ip_address == target_ip)
        |> cast_as(ic::DeviceBase);
    let storage = from(ic::STORAGE_DEVICE).as!(d)
        |> filter(d.storage_device__ipAddress == target_ip)
        |> cast_as(ic::DeviceBase);
    let merged = servers |> union_all(storage);
    merged |> order_by(asc(merged.name)) |> take(20)
};
```

覆盖整个 IC 设备范围时，还应加入 `ic::NETWORK_DEVICE`、`ic::FC_SWITCH`、`ic::PON_OLT`、`ic::PON_ONU` 和 `ic::COLLABORATION_DEVICE`。按身份统计时，合并后可直接用 `count_distinct(merged.device_id)`。

`ic::DeviceBase` 是转换目标的 Dataset 类型。查询结果的行 Schema 由 `project` 决定。转换提供的默认投影中， `_kind` 是非空的 `ic::DeviceKind` 封闭枚举。类型定义列出 Network、Server、Storage、Pon 和 Collaboration。FC 交换机归入 Storage。按 `_kind` 单键分组后直接投影分类与 `device_count()`，模型证明最多五行。结果只包含实际命中的分类。 转换后的绑定可用于显式投影，例如 `let base = rows |> cast_as(ic::DeviceBase); let selected = base |> project({name: base.name, kind: base._kind});`。此时结果行只有 `name` 和 `kind`，其中 `kind` 的类型仍是 `ic::DeviceKind`。

远端筛选可写 `filter(row.status in [ModelStatus::Fault, ModelStatus::Offline])`。候选列表不能为空，值必须与维度的业务类型相同，维度须支持等值筛选。可空维度沿用等值比较的空值规则，例如用 `unwrap_or!(row.status in [...], False)` 表达空值不匹配。


query_remote! 投影维度和度量时，模型对完整输入按所投影维度聚合。take 限制的是聚合后的输出行数，不截断参与聚合的原始数据。只有逐对象指标才使用 group_by_identity(a)。

有序结果用 `top(N)` 回答排名问题，返回完整的入榜结果。清单需要同时说明完整规模时，使用末尾的 `take(N)`，总数按同一口径在截取前计算。远端模型须证明能提供精确总数。表格自动显示总数和实际展示条数。正文需要引用计数时可用 `page.total_count` 或 `page.fetched_count`，两者均为 `Int`。空结果的两个计数均为 0。逐行投影和重排保留清单总数。


```telora
data rows = query_remote! {
    let a = from(demo::Items);
    let output = project({category:a.category,total:a.count});
    output |> order_by(asc(output.category)) |> top(10)
};

answer tree! { Answer [h1 ["分类构成"],PieChart(data = rows,spec = {x:$.category,value:$.total,title:"分类构成"})]};
```

远端 project 接受已发布成员及模型支持的分桶、时间转换、not_none。展示标签使用图表或表格的 `spec.value_labels`。参与计算的 lookup、case_when 和派生列可放在后续 query!；影响分组口径的计算须在聚合前完成，例如远端分桶或分别筛选完整时间窗口。

`group_by_identity` 的输入计划放在 `|>` 左侧，参数是该计划中由 from/connect 绑定的身份节点；身份依据模型发布的绑定，名称字段不代替身份。分组结果必须继续用于投影：

```telora
data ranked = query_remote! {
    let rows = from(demo::Items).as!(a);
    let filtered = rows |> filter(a.category == demo::Category::A);
    let grouped = filtered |> group_by_identity(a);
    let output = grouped |> project({label:a.name,value:a.metric});
    output |> order_by(desc(output.value)) |> top(5)
};
```

group_by_identity 也可只投影身份及其决定的属性，不必添加聚合指标；不同身份即使展示名称相同也分别保留。记录级字段仍须由模型证明，不能任取一条记录。

示例中的 demo:: 符号仅说明语法，实际使用模型发布的精确符号。let 绑定不可变：从 filtered 分组得到 grouped 后，从 grouped 继续；不单独调用 group_by_identity(a)，也不从旧计划重新投影。

query_remote! 通过 from 引入模型源，用 `from(公开Dataset符号).as!(a) |> connect(公开Relation符号).as!(b)` 遍历关联。as! 绑定当前节点并保留整个计划，connect 从当前节点推导对端 Dataset，连续连接从最新节点继续。Relation 决定连接方向、基数和可选关联；可选关联保留根行，并使对端维度可空，即使其字段声明本身非空。自关联使用 `connect(Relation, from_node, to_node)`：先分别 `let parent = from(Dataset); let child = from(Dataset);`，端点顺序对应 Relation 发布的 from/to，管道输入可以是任一端。先用 dari_kg_info 读取涉及 Dataset 的 Relation 符号及端点。维度筛选作用于聚合前原始行，独立的度量 filter 作用于聚合后；支持多个度量 filter。维度比较采用 `成员 比较符 参数`，可连续 filter 或嵌套 && / ||；文本筛选使用 contains/not_contains/starts_with/ends_with(成员,String参数)，不区分 ASCII 大小写。参数用声明的逻辑类型，例如 EpochMillis(...)、模型 newtype 或 Type::Variant。模型检查字段是否允许对应算子。排序可引用未投影成员；聚合后只能按已有分组键、已按身份分组的节点维度或聚合度量排序，模型拒绝会改变分组口径的隐藏排序。

关联只用于筛选时，用 `exists(Relation, from_node, to_node, peer_predicate)`。 跨设备域查询可先沿租户关系用 `exists` 按租户全名筛选，再 `cast_as(ic::DeviceBase)` 并在远端合并。若需要关联字段，可先用模型证明保留根设备粒度的 `connect`，再转换。端点按已发布关系的 from/to 顺序传入，谓词使用对端维度。可以从根节点或已通过 `connect` 引入的节点筛选，结果保留当前计划的行粒度。对端有多条匹配时，根节点的每行仍只计一次。遇到联接可能放大度量的诊断时，可以用此写法先筛选再聚合。

```dari
data matched = query_remote! {
    let item = from(demo::Item);
    let group = from(demo::Group);
    item |> exists(demo::relations::item_of_group, item, group, group.name == "A")
         |> project({total: item.item_count})
};
```


```telora
data rows = query_remote! {
    let linked = from(demo::Items).as!(a)
        |> connect(demo::relations::item_of_group).as!(b);
    let output = linked |> project({item:a.name,group:b.name});
    output |> order_by(asc(output.item)) |> top(10)
};
```

query_remote! 的行级 filter 可用 is_some(a.optional_dimension) / is_none(a.optional_dimension) 筛选非 NULL / NULL，并可通过 && / || 与其他维度条件组合。使用模型发布的可空、可筛选维度成员；空字符串仍属于非 NULL，不等同于无数据。可空性包括字段声明和可选 Relation 引入的缺失；is_some/is_none 仅筛行，不自动改变输出字段类型，需要非空列时投影使用 not_none。这些条件在数据库内执行。可空标量参数可以保留身份下钻，例如 `filter((a.item_id == selected_id).unwrap_or!(False))`：Some(id) 精确匹配，None 配 False 返回空集，配 True 接受未知条件；None 不会取消筛选。参数保留业务类型及内部 codec。聚合度量阈值仍要求非空参数。

已从关联目标节点取得类型化身份时，直接投影并复用该身份作为后续筛选参数，无需另查源节点的引用字段。例如 `data selected_id = map_opt(top, $.item_id);`，随后在已关联的 item 节点上使用 `filter((item.id == selected_id).unwrap_or!(False))`。源引用与目标身份由 Relation 连接，不自动获得相同的分组权限；可选关联未匹配时，多个不同源引用可能对应同一个空目标。分类、身份和记录粒度依据模型契约区分。

远端查询中的参数表达式若不引用模型节点，会在本地计算并携带类型传入模型，例如 `a.ts >= to_datetime_utc(days[0].start.epoch_millis)`。引用模型列的时间转换由模型检查与执行。

两期比较可绑定 `let populations = l |> pair(r) |> ...; let output = populations |> project({...});`，使用 `l |> pair(r)`，两端分别声明独立节点及 Relation，再分别 `group_by_identity` 声明对齐身份，filter 划定各期完整输入。每端投影一个度量；`order_by(desc(growth_rate(output.after,output.before)))`、difference、ratio 在数据库内比较并排名，最后 take。增长率分母非正或比率分母为零时不参与对应排名。多个指标的劣化比较可以分别查询各指标，然后统一投影同一 Schema，通过 union_all 合并，再排序取前 N；不能把不同量纲的绝对差直接排名。

远端查询可以在投影后用 `count_distinct(output.member)` 对完整结果中的非空成员去重计数。它是末尾算子，返回一行 `{count: Int}`，没有匹配时返回 0。例如按端口身份分组、用最新温度度量筛选后，投影宿主设备身份，再写 `output |> count_distinct(output.device_id)`。

## 本地关系处理

可组合 filter、group_by、project、order_by、take、take_opt、distinct()。投影前的筛选针对源数据；投影后的筛选针对已聚合或已映射的结果，编译器保留这个顺序。新投影结果用新的 let 名称绑定。紧随投影的排序也可引用该阶段未输出的源字段。group_by 后必须 project 消费分组，分组投影使用 count/sum/avg/min/max。

局部计划绑定不可变：`let g = r |> group_by({category: r.category});` 后，从 `g |> project({category: g.category, n: count()})` 消费分组结果。全表计数直接使用 `r |> project({n: count()})`。

顶层 data 是数据节点；进入本地计划先 from(data)。联接、集合运算统一以管道传入左输入，参数引用已有右关系绑定，不用对象键声明别名。按身份求两组前十的交集可写：

```telora
data overlap = query! {
    let a = from(left_rows);
    let b = from(right_rows);
    let kept = a |> semi_join(b, a.item_id == b.item_id);
    let output = kept |> project({item_id:a.item_id, name:a.name});
    output |> order_by(asc(output.name))
};
```

semi_join/anti_join 用 EXISTS/NOT EXISTS 保留或排除左侧行，右侧重复不放大结果；上例继承 left_rows 的十行上界，无需重复 take。join/left_join 写为 a |> join(b, a.id == b.id)，可继续串接；最终 project 命名输出字段。union/union_all/intersect/except 写为 a |> intersect(b) 等，要求一致的字段名、业务类型及可空性。top_per({group:r.group},desc(r.value),n) 在各组内按指定顺序取前 N。

本地、远端均支持一次调用中的多键排序：`output |> order_by(desc(output.rank), asc(output.name)) |> top(10)`，按参数顺序决定优先级，不需要拼接复合数字键。显示值相同不证明底层值完全相同；确定性破除并列可追加稳定身份键。

远端投影前，字段引用属于具体 from/connect 节点，group_by_identity 不合并节点成员；投影后，通过结果绑定引用新的列。project 改变行 Schema，distinct 保留该 Schema；写 `let output = rows |> project({...}) |> distinct(); output |> order_by(asc(output.field))`，不要继续用投影前名称引用新列。

有限算术、lookup、unwrap_or!、round(value,precision)、concat、case_when、is_some/is_none、difference/ratio/growth_rate 放在前序 data 或 query! 中。整数余数用 `%`，除零或余数除零返回空值。map_opt(optional_row,$.field) 投影可选行字段。in_subnet/not_in_subnet(address,"192.168.1.0/24") 在 query! 中筛选已投影 IPv4 字段，非规范地址为空，子网必须规范且主机位为零。query_remote! 也可对声明了 InSubnet 或 NotInSubnet 的 IPv4 维度使用对应函数，CIDR 使用字符串字面量。有限补充数据用 `table([{name:"目标",value:1}])`；空表必须声明 Table(Schema(...))。

远端按封闭枚举分类统计，并按数量降序展示完整分组。枚举能证明结果符合展示上界时，可省略 `take`。需要取前 N 且数量可能并列时，追加模型发布的稳定排序键。饼图直接使用查询结果。分类标签在图表的 `spec.value_labels` 中映射。

```dari
data class_rows = query_remote! {
    let a = from(demo::Items);
    let output = project({cls:a.category,total:a.count});
    output |> order_by(desc(output.total))
};

data class_labels = [
    {value: demo::Category::A, label: "甲类"},
    {value: demo::Category::B, label: "乙类"}
];

answer tree! {
    Answer [
        PieChart(data = class_rows, spec = {
            x: $.cls,
            value: $.total,
            value_labels: {cls: $.cls.lookup!(class_labels).unwrap_or!("未标注分类")}
        })
    ]
};
```

同一配置也适用于表格单元格、分类轴和系列图例，原值保留其身份与排序。键使用输入字段的业务类型并保持唯一，展示标签为静态文本。未命中时可用 `unwrap_or!` 给出文本兜底，也可沿用原值的显示。

映射结果参与本地计算时，使用 `value.lookup!(labels)`。它返回 `Option(T)`，其中 `T` 是映射表的统一值类型。映射表须为非空静态数组，输入为空或未命中时返回 `None`。

case_when(condition, then_value, else_value) 接受三个参数，条件为 Bool，两支类型兼容；多条件嵌套在 else_value 中。

ratio(a,b) / growth_rate(a,b) 返回 Option(Ratio)；输入为空、ratio 分母为零或 growth_rate 基线非正时为空。结果经投影、round、avg/min/max 保留 Ratio；difference 保留兼容输入的名义类型，包括 Percent/Ratio。Ratio(value) 只接受非空 Float，可空输入须先按业务处理。

### 空值与非空投影

条件必须为 Bool。可空比较得到 Option(Bool) 时，按业务明确空值分支：空值表示不满足可用 unwrap_or!(原条件, False)，需要保留空值行则选择 True 或显式判断，不能机械补零或套默认值。空字符串仍是非 NULL。

非空投影写为 project({field:not_none(expr)})：expr 必须是 Option(T)，该列输出为 T；任一标记列为空则排除整行，其他列保持原类型。not_none 仅允许在投影字段最外层。query! 支持可推导表达式及聚合，query_remote! 支持自身可空或由可选 Relation 变为可空的直接成员；筛除在投影结果计算后、后续排序和 take 前执行，空字符串不会被排除。带内置 pair 排名的 query_remote! 请在后续 query! 中作非空投影。

## 时间上下文与计算

顶层 `data ctx = context! { now: Context::Now, tz: Context::ClientTz };` 选择同次执行的固定上下文快照，类型为 Schema({now:EpochMillis,tz:TimeZone})。字段名可自定，仅读声明项；ClientTz 缺失或无效即报错。

时间转换用 to_epoch_millis(t)、to_datetime_utc(t)、to_datetime_tz(t,ctx.tz)，地区参数为 TimeZone；DateTimeTz 保留偏移和 IANA 时区。EpochMillis 可加减整数毫秒偏移，两个 EpochMillis 相减得到 Int 时长。时间比较、排序按瞬时值进行，日历分桶用下文的 calendar_bucket，时间显示见图表分册的“时间展示”。

time_windows({epoch_millis:ctx.now,time_zone:ctx.tz},{unit:TimeUnit::Day,count:3,mode:WindowMode::Complete}) 返回从早到晚的窗口。unit 为 TimeUnit::Minute/Hour/Day/Week/Month/Quarter/Year，mode 为 WindowMode::Complete/Current/Rolling，均须检查期确定。每项含 label、zone、start/end；边界含 epoch_millis/date_time_utc/rfc3339。参数可写 windows[0].start.epoch_millis；窗口为 [start,end)。 Minute 和 Hour 使用固定经过时长。Complete 和 Current 从当前本地分钟或小时边界向前计算，Current 包含当前窗口。Rolling 以捕获的当前时刻为终点。分钟和小时标签带时区偏移，便于区分夏令时回拨时重复的本地时间。

### 日历区间

在顶层 data 或纯 do 中准备日历区间，向 query_remote!/query! 传递标量端点：

```telora
data ctx = context! { now: Context::Now, tz: Context::ClientTz };
data window = do {
    let today = date_of(ctx.now, ctx.tz);
    let dates = calendar_period(today, CalendarUnit::Week);
    at_zone(dates, ctx.tz)
};
```

LocalDate("2026-02-01") 表达日期，TimeZone("Asia/Shanghai") 表达固定时区。CalendarUnit 为 Year/Quarter/Month/Week/Day；Weekday 为 Monday 到 Sunday，默认 Monday；DateOverflow 为 Reject/Clamp，默认 Reject。使用 Type::Variant 枚举符号，不使用字符串单位。

calendar_floor/calendar_ceil/date_of/shift_date 返回 LocalDate；calendar_period/date_range/shift_dates 返回 DateRange；at_zone(DateRange,TimeZone) 与 time_range(instant,instant) 返回 TimeRange。calendar_floor/calendar_ceil/calendar_period 接收日期、单位及可选 Weekday；shift_date/shift_dates 接收日期或区间、单位、移动数量及可选 DateOverflow。date_of 接收瞬时值和 TimeZone；单参数 date_of(zoned) 要求 DateTimeTz，使用其自带地区。LocalDate 是无时刻的日期，不做时区转换。intersection/overlaps 接收同类区间；contains 接收区间和端点；is_empty 判断空区间。

区间端点为 `.start` / `.end`，DateRange 端点为 LocalDate，TimeRange 端点为 EpochMillis。统一使用半开区间，空区间有效，逆向区间报错；普通对象不能冒充区间。日期转瞬时值必须显式指定时区，月末收敛必须显式选择 Clamp。当前这些日历准备函数只在局部计算中使用，不在 SQL 行表达式中展开；地区日历分桶见下节；固定时长分桶、批量分割及 input! 尚未提供。

按地区日历计算日、周、月的起止端点，再分别传入查询；跨日区间不要用固定 86400000 毫秒推算，以保留夏令时等地区规则。

### 数据库分桶

`utc_bucket(value, CalendarUnit::Day)` 支持 DateTimeUtc → DateTimeUtc，Option 输入保留 Option。单位为静态 CalendarUnit::Year/Quarter/Month/Week/Day，周固定从周一 UTC 00:00 开始，不接收时区、字符串单位或隐式 EpochMillis。

query! 中先投影桶字段，再对该字段 group_by 并 project 聚合值。query_remote! 中直接在 project 同时声明分桶维度和模型度量，模型按桶分组，并沿用该度量已发布的聚合规则：

```telora
data rows = query_remote! {
    let a = from(demo::Samples);
    let grouped = a |> project({day: utc_bucket(a.ts, CalendarUnit::Day), value: a.metric});
    grouped |> order_by(asc(grouped.day)) |> top(100)
};
```

EpochMillis 先显式 to_datetime_utc，再 utc_bucket；远端转换源须为直接 EpochMillis/DateTimeUtc 维度，也可单独投影转换结果。数据库按桶聚合，保留来源可空性，不补空桶、不增加指标聚合权限。

`calendar_bucket(value, CalendarUnit::Day, zone)` 在 query!/query_remote! 中按地区日历分桶，value 为 DateTimeUtc，zone 为非空 TimeZone，结果为 DateTimeUtc，保留输入时间的可空性。支持 Year/Quarter/Month/Week/Day，周从周一开始。EpochMillis 来源显式使用 to_datetime_utc 转换。

```telora
data ctx = context! { tz: Context::ClientTz };
data daily = query_remote! {
    let a = from(demo::Samples);
    let grouped = a |> project({day: calendar_bucket(a.ts, CalendarUnit::Day, ctx.tz), value: a.metric});
    grouped |> order_by(asc(grouped.day)) |> top(100)
};
```

固定地区用 `TimeZone` 显式指定，例如 `data zone = TimeZone("America/New_York");`。示例使用 `America/New_York` 演示语法；实际地区应来自用户要求或上下文，不能从示例推定。远端 zone 须为非空 TimeZone 参数，普通 String 成员不是地区身份。模型决定日历语义，适配 PostgreSQL/SQLite；分桶键用于分组，筛选边界用 DateRange/at_zone。无效地区报错，无默认时区回退；DateTimeLocal 和固定时长分桶尚未提供。

## 展示树与交付

树节点写 `Component(attr = value) [children]`。tree! 只组织文本、组件引用和条件；计算、映射和格式准备放在前序 data/do/query!。字段访问器写 $.field，由组件 data 的行 Schema 校验，不使用匿名函数。

tree! 子节点可直接写字符串，例如 p ["统计窗口：", UseValue(ref = window_label)]。直接字符串包含数字时，check 给出 warning（不单独导致检查失败）：查询结果应通过 UseValue(...) 引用；确属固定文案时，用 Lit(value = "最近 3 天") 显式确认。Lit 只接受 value 属性中的静态字符串，不对其数字发出 warning。

UseValue(ref = a.b.c) 只接受直接标量引用，字面量、调用、算术和空值默认值处理提前放在 data 中。先用 data highest_value = map_opt(highest,$.value); 准备可选标量，再用 UseValue(ref = highest_value) 展示。记录字段可先在 data/do 中绑定。条件写 `if condition [...] else [...]`；可选行写 `if let Some(row) = highest [...] else [...]`，行存在不代表其中字段非空，可继续解构。各分支均检查类型，执行时只渲染选中分支。

图表及 Table 直接内联在 Answer/Report 中，例如 `BarChart(data = rows,spec = {...})`。spec 不含 kind，组件标签决定种类。完整组件和配置见 oks://help/dari-figures.md。

Table 的列配置写 spec = {columns:[$.label,$.n]}，也接受字符串列名列表 ["label","n"]；裸标识 [label,n] 表示静态绑定引用。spec 的结构、字段选择和格式枚举在检查期确定；formats 中 time_zone 可引用已准备的非空 TimeZone，如 ctx.tz。字段必须存在于 data 的行 Schema。

报告写 `report report = tree! { Report(title = "标题") [...] };`，Answer 用 UseReport(ref = report) 交付链接。title 用于 document.title 和链接名，默认取报告绑定名；正文标题用 h1/h2/h3，图表标题用 spec.title。支持 section、h1/h2/h3、p、div/span、ul/ol/li、blockquote、pre/code、strong/em、a、br/hr、Lit、UseValue；报告归档源码和 context。

Answer 的图表为 SVG 附件与 Markdown 图片，Report 内嵌图表；Table 分别为 Markdown/HTML 表格。两处分别渲染、共享同次执行的数据。submit 回执提供本次实际展示的数据文档：图表为 CSV，表格为 Markdown，UseValue 按引用列出展示值；按 answer/reports 路径与图表编号定位。根据回执理解数据，无需读取 HTML/SVG 附件。Answer 和各 Report 按实际展示顺序分别编号“图 1、图 2”与“表 1、表 2”；未选中分支不占编号，title 无需手写编号。

数值默认最多两位小数并去尾零，Int 保留整数。Percent(12.0) 与 Ratio(0.12) 都显示为 12%，原值、排序和计算不变；无需手动乘以 100。UseValue 用 precision = 3 覆盖数值精度（静态整数 0..12）；图表与 Table 的类型展示、精度和数据形态见图表分册。

## 诊断

dari_check 失败时返回 CheckFailed 文本，列出行列位置、相关声明与可确定的修复建议。尽量一次收集独立错误和已发现的告警，分别列出，每类最多展示 20 条并提示剩余数量；告警不单独导致检查失败。类型及计划错误会说明期望与实际、错误原因和适用的修复方式。语法恢复以可靠的括号或声明边界为限；上游声明失败时，依赖它的内容等待修复后再检查。检查失败的稿件不会执行或发布结果。

同一稿件和契约下，check 通过而 submit 失败，默认按实现缺陷处理。SubmitFailed 应定位负责节点并说明原因。执行后才能确定的情形包括实际输入或上下文值不满足要求、查询为空而组件要求有数据、稿件或契约在两次调用间变化，以及数据库或交付服务故障。算子缺失、SQL lowering 错误或模型结果违背已证明的契约，应修复实现。保持业务条件和类型约束。

`$.x.y` 按输入行类型逐级选择记录字段；`$.x?.y` 在 x 为 None 时整个选择器返回 None，否则继续取字段。`?` 要求 Option，返回类型为 Option(最终字段类型)，不叠加 Option。普通 `.` 不隐式穿透 Option。`$` 只在组件字段配置或 map_opt 的行上下文中使用。UseValue(ref = prepared.value) 使用具名数据引用。

比较模型数值 newtype 时，用该类型构造阈值，例如 `temperature > ic::DegreesCelsius(20.0)`。本地集合运算要求同名列具有一致的基础业务类型。`union`、`union_all` 保留任一输入的可空性，`intersect` 仅在所有输入都可空时保留可空性，`except` 沿用左侧可空性。
