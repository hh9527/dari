# 远端计算能力

来源常量采用大写命名，例如 `ic::SERVER_DEVICE: Dataset(ic::ServerDevice)`。`from(ic::SERVER_DEVICE)` 选择服务器来源，`cast_as(ic::DeviceBase)` 选择公共类型，`project` 决定结果行的字段。

同一模型的多个远端分支可以各自筛选、投影，再在一个 `query_remote!` 中用 `a |> union_all(b)` 合并。分支使用同名、同序、业务类型一致的列，可以用固定标量区分来源。合并保留重复行，任一分支可空的列在结果中也可空。合并后按结果列统一排序，再用 `top(N)` 或 `truncate(N)` 限制返回行数。`truncate(N)` 的总数覆盖所有分支的完整结果。 如需按同一业务身份统计，可直接用 `merged |> count_distinct(merged.device_id)` 结束远端查询。它跨所有分支去重，忽略空值，并返回一行 `{count: Int}`。 合并后也可以先用 `group_by({key: merged.key})` 分组，再用 `project({key: grouped.key, n: count()})` 或 `sum(grouped.n)` 聚合。此时 `truncate(N)` 的总数按聚合后的分组计算。

在同一个 `query_remote!` 中，已投影的分组结果也可以接 `group_by` 和 `project`，再排序限行。例如先投影每台设备的自然日和日均值，再按设备分组，用 `avg(grouped.daily_rate)` 对日均值取等权平均，最后 `order_by(...)` 接 `top(5)`。若要统计有效日数，在第一次分组前筛掉空采样。

两支已将同一指标的逐条采样投影为 `cpu` 时，可以在合并后用空键分组，对全部非空采样等权求均值。聚合投影返回一行，直接结束远端查询。

```dari
let merged = net |> union_all(pon);
merged |> group_by({}) |> project({avg_cpu: avg(merged.cpu), n: count()})
```

`n` 是合并后的总行数，均值为 `None` 表示没有有效采样。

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
    merged |> order_by(asc(merged.name)) |> truncate(20)
};
```

覆盖整个 IC 设备范围时，还应加入 `ic::NETWORK_DEVICE`、`ic::FC_SWITCH`、`ic::PON_OLT`、`ic::PON_ONU` 和 `ic::COLLABORATION_DEVICE`。按身份统计时，合并后可直接用 `count_distinct(merged.device_id)`。

跨域统计当前离线设备总数时，各分支先按源数据集发布的 `DeviceStatus::Offline` 筛选，再 `cast_as(ic::DeviceBase)`。在同一个 `query_remote!` 中合并分支，末尾写 `merged |> group_by({}) |> project({total: device_count()})`。空分组键表示全局聚合，输出固定一行。

`ic::DeviceBase` 是转换目标的 Dataset 类型。查询结果的行 Schema 由 `project` 决定。转换提供的默认投影中， `_kind` 是非空的 `ic::DeviceKind` 封闭枚举。类型定义列出 Network、Server、Storage、Pon 和 Collaboration。FC 交换机归入 Storage。按 `_kind` 单键分组后直接投影分类与 `device_count()`，模型证明最多五行。结果只包含实际命中的分类。 转换后的绑定可用于显式投影，例如 `let base = rows |> cast_as(ic::DeviceBase); let selected = base |> project({name: base.name, kind: base._kind});`。此时结果行只有 `name` 和 `kind`，其中 `kind` 的类型仍是 `ic::DeviceKind`。

远端筛选可写 `filter(row.status in [ModelStatus::Fault, ModelStatus::Offline])`。候选列表不能为空，值必须与维度的业务类型相同，维度须支持等值筛选。可空维度沿用等值比较的空值规则，例如用 `unwrap_or!(row.status in [...], False)` 表达空值不匹配。


query_remote! 投影维度和度量时，模型对完整输入按所投影维度聚合。take 限制的是聚合后的输出行数，不截断参与聚合的原始数据。只有逐对象指标才使用 group_by_identity(a)。

有序结果用 `top(N)` 回答排名问题，返回完整的入榜结果。清单需要同时说明完整规模时，使用末尾的 `truncate(N)`，总数按同一口径在截取前计算。远端模型须证明能提供精确总数。表格自动显示总数和实际展示条数。正文需要引用计数时可用 `page.total_count` 或 `page.fetched_count`，两者均为 `Int`。空结果的两个计数均为 0。逐行投影和重排保留清单总数。


```telora
data rows = query_remote! {
    let a = from(demo::Items);
    let output = project({category:a.category,total:a.count});
    output |> order_by(asc(output.category)) |> top(10)
};

answer tree! { Answer [h1 ["分类构成"],PieChart(data = rows,spec = {x:$.category,value:$.total,title:"分类构成"})]};
```

远端 project 接受已发布成员及模型支持的分桶、时间转换、not_none。展示标签使用图表或表格的 `spec.value_labels`。参与计算的 lookup、case_when 和派生列可放在后续 query_local!；影响分组口径的计算须在聚合前完成，例如远端分桶或分别筛选完整时间窗口。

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


直接关系的 `exists(Relation, from_node, to_node, peer_predicate, 2)` 要求对端至少有两条满足谓词的记录。第五个参数为正整数字面量，日期和状态等条件写在对端谓词中。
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

远端明细和分组投影都可以接 `top_per`。例如取每台设备的最新有效采样时，先筛选有效采样，再投影设备标识、时间、并列时使用的排序键和观测值。接着用 `out |> top_per({device: out.device_id}, desc(out.ts), asc(out.slot_id), 1) |> order_by(desc(out.temperature), asc(out.device_id)) |> top(50)`。分区排名作用于全部满足条件的采样，末尾的 `top(50)` 限定返回的设备数。

远端 `truncate_per` 使用与 `top_per` 相同的参数。每行带有该组的 `partition_total_count` 和 `partition_fetched_count`。分区键须有有限类型域，末尾的全局排序和限行须覆盖各组返回行数的上界。

按每个实体的当地日均值选出最差一天时，先 `group_by_identity(entity)`，在 `project` 中使用 `calendar_bucket(sample.ts, CalendarUnit::Day, ctx.tz)` 和模型发布的均值度量。给投影结果命名，`top_per` 的分区键和排序键都引用该投影的别名，最后按日均值对各实体全局排序取前 N。

关联依赖完整范围时，先在远端按目标身份收窄范围，再查该身份的采样极值。若用最新采样判阈值，应先选每个实体的最新行，再筛阈值，最后限行。提前截断关联输入会漏匹配，左连接补出的空值也可能只是该行没有取回。

query_remote! 的行级 filter 可用 is_some(a.optional_dimension) / is_none(a.optional_dimension) 筛选非 NULL / NULL，并可通过 && / || 与其他维度条件组合。使用模型发布的可空、可筛选维度成员；空字符串仍属于非 NULL，不等同于无数据。可空性包括字段声明和可选 Relation 引入的缺失；is_some/is_none 仅筛行，不自动改变输出字段类型，需要非空列时投影使用 not_none。这些条件在数据库内执行。可空标量参数可以保留身份下钻，例如 `filter((a.item_id == selected_id).unwrap_or!(False))`：Some(id) 精确匹配，None 配 False 返回空集，配 True 接受未知条件；None 不会取消筛选。参数保留业务类型及内部 codec。聚合度量阈值仍要求非空参数。

已从关联目标节点取得类型化身份时，直接投影并复用该身份作为后续筛选参数，无需另查源节点的引用字段。例如 `data selected_id = map_opt(top, $.item_id);`，随后在已关联的 item 节点上使用 `filter((item.id == selected_id).unwrap_or!(False))`。源引用与目标身份由 Relation 连接，不自动获得相同的分组权限；可选关联未匹配时，多个不同源引用可能对应同一个空目标。分类、身份和记录粒度依据模型契约区分。

远端查询中的参数表达式若不引用模型节点，会在本地计算并携带类型传入模型，例如 `a.ts >= to_datetime_utc(days[0].start.epoch_millis)`。引用模型列的时间转换由模型检查与执行。

两期比较可绑定 `let populations = l |> pair(r) |> ...; let output = populations |> project({...});`，使用 `l |> pair(r)`，两端分别声明独立节点及 Relation，再分别 `group_by_identity` 声明对齐身份，filter 划定各期完整输入。每端投影一个度量；`order_by(desc(growth_rate(output.after,output.before)))`、difference、ratio 在数据库内比较并排名，最后 take。增长率分母非正或比率分母为零时不参与对应排名。多个指标的劣化比较可以分别查询各指标，然后统一投影同一 Schema，通过 union_all 合并，再排序取前 N；不能把不同量纲的绝对差直接排名。

远端查询可以在投影后用 `count_distinct(output.member)` 对完整结果中的非空成员去重计数。它是末尾算子，返回一行 `{count: Int}`，没有匹配时返回 0。例如按端口身份分组、用最新温度度量筛选后，投影宿主设备身份，再写 `output |> count_distinct(output.device_id)`。

远端投影前，字段引用属于具体 from/connect 节点，group_by_identity 不合并节点成员；投影后，通过结果绑定引用新的列。project 改变行 Schema，distinct 保留该 Schema；写 `let output = rows |> project({...}) |> distinct(); output |> order_by(asc(output.field))`，不要继续用投影前名称引用新列。

统计任一端命中的物理链路时，在 A、Z 两个分支分别沿端点设备关联到设备所属租户。设备版本和租户条件都在各自分支应用。两个分支投影同一个链路 ID，合并后用 `count_distinct` 计数。查询告警设备所属站点时，先确认告警数据覆盖已清除记录，再核对告警到设备、设备到站点的关系。按告警发生时间筛选，按站点 ID 去重。

## 数据库分桶

`utc_bucket(value, CalendarUnit::Day)` 支持 DateTimeUtc → DateTimeUtc，Option 输入保留 Option。单位为静态 CalendarUnit::Year/Quarter/Month/Week/Day，周固定从周一 UTC 00:00 开始，不接收时区、字符串单位或隐式 EpochMillis。

query_local! 中先投影桶字段，再对该字段 group_by 并 project 聚合值。query_remote! 中直接在 project 同时声明分桶维度和模型度量，模型按桶分组，并沿用该度量已发布的聚合规则：

```telora
data rows = query_remote! {
    let a = from(demo::Samples);
    let grouped = a |> project({day: utc_bucket(a.ts, CalendarUnit::Day), value: a.metric});
    grouped |> order_by(asc(grouped.day)) |> top(100)
};
```

EpochMillis 先显式 to_datetime_utc，再 utc_bucket；远端转换源须为直接 EpochMillis/DateTimeUtc 维度，也可单独投影转换结果。数据库按桶聚合，保留来源可空性，不补空桶、不增加指标聚合权限。

`calendar_bucket(value, CalendarUnit::Day, zone)` 在 query_local!/query_remote! 中按地区日历分桶，value 为 DateTimeUtc，zone 为非空 TimeZone，结果为 DateTimeUtc，保留输入时间的可空性。支持 Year/Quarter/Month/Week/Day，周从周一开始。EpochMillis 来源显式使用 to_datetime_utc 转换。

```telora
data ctx = context! { tz: Context::ClientTz };
data daily = query_remote! {
    let a = from(demo::Samples);
    let grouped = a |> project({day: calendar_bucket(a.ts, CalendarUnit::Day, ctx.tz), value: a.metric});
    grouped |> order_by(asc(grouped.day)) |> top(100)
};
```

固定地区用 `TimeZone` 显式指定，例如 `data zone = TimeZone("America/New_York");`。示例使用 `America/New_York` 演示语法；实际地区应来自用户要求或上下文，不能从示例推定。远端 zone 须为非空 TimeZone 参数，普通 String 成员不是地区身份。模型决定日历语义，适配 PostgreSQL/SQLite；分桶键用于分组，筛选边界用 DateRange/at_zone。无效地区报错，无默认时区回退；DateTimeLocal 和固定时长分桶尚未提供。

### 按整体均值筛选投影结果

在同一个远端查询里，先投影每个设备的窗口均值为 `rows.cpu`，再写 `rows |> filter(rows.cpu > avg(rows.cpu)) |> order_by(desc(rows.cpu), asc(rows.id)) |> top(100)`。阈值使用同一份投影结果，空值不参与均值计算，阈值为空时没有匹配行。需要总数时可用 `truncate(n)`。

统计 IC 设备厂商时，可分别投影网络、服务器、存储、FC 交换机、PON 设备的厂商字段为同名列，`union_all` 后用 `count_distinct(merged.vendor)` 返回全局去重基数。

需要厂商名称清单时，在各分支先按统一口径筛选有效厂商，再在合并结果上按厂商分组。

```dari
let grouped = merged |> group_by({vendor: merged.vendor});
let names = grouped |> project({vendor: grouped.vendor});
names |> order_by(asc(names.vendor)) |> truncate(100)
```

结果的 `total_count` 是截断前的去重厂商数。

远端投影后的相对筛选可用 `rows |> filter(rows.value > avg(rows.value, rows.device_id))`。第二个参数是分区键，比较后仍保留原行。先投影到业务比较所需的粒度，再计算分区均值。

按主体身份统计关联子项时，在 `connect` 后、`project` 前调用 `include_empty()`。从要保留的主体开始查询，按该主体 `group_by_identity`，投影模型发布的关联子项计数度量。模型验证计数粒度，保留无子项的主体并返回 0。
