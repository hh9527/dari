# 如何选择、联合和关联数据集？

先确定一行代表什么。用 `dari_kg_info` 查模型目录和候选符号，核对身份、公共字段、关系及能力覆盖。下例用 `demo` 代表模型命名空间，各段独立使用。

## 读一个数据集或子集，用 `from`

```dari
let all_a = from(demo::A::SOURCE);
let active = from(demo::A::ACTIVE);
```

`SOURCE` 读取全集。模型发布的 `Subset` 已包含行条件，继承父集的身份和成员。`Extension` 按完整身份一对一补充字段，可从所属节点直接读取。

## 多个来源采用同一口径，用 `from_union!`

```dari
let rows = from_union!(demo::Base, demo::Base::ALL);
```

`Base` 决定公共行类型，`ALL` 给出模型发布的候选范围。也可用 `[demo::A::SOURCE, demo::B::SOURCE]` 指定互斥成员。父集与其子集范围重叠。

需要按能力自动选择成员时，在公共类型上加 Trait。假设 `WithParts` 提供 `parts`，`WithSensors` 提供 `sensors`。

```dari
let rows = from_union!(demo::Base + demo::WithParts + ?demo::WithSensors,
                       [demo::A::SOURCE, demo::B::SOURCE]);
rows |> project({id: rows.id, parts: count(rows.parts), sensors: count(rows.sensors)})
```

显式列表与 `ALL` 使用相同规则。多个必选能力取交集，交集为空时检查失败。`?` 保留缺少该能力的成员，其计数为空。具备能力但没有子项时计数为零。

## 各来源先用专有字段筛选，再用 `union_all!`

```dari
let a = from(demo::A::SOURCE);
let b = from(demo::B::SOURCE);
let selected_a = a |> filter(a.active);
let selected_b = b |> filter(deny_none(b.enabled));
let rows = union_all!(demo::Base, [selected_a, selected_b]);
```

这里假设 `active` 为 `Bool`，`enabled` 为 `Option(Bool)`。各分支须能对齐到模型发布的公共行类型。`union_all!` 保留重复行，逐分支检查必选 Trait。

## 要给每行补上关联对象的字段，用 `connect`

```dari
let rows = from_union!(demo::Base, demo::Base::ALL);
let joined = rows |> connect(allow_none(demo::BELONGS_TO_SITE)).as!(site);
joined |> project({id: rows.id, site_name: site.name})
```

`connect` 把当前节点切换到关联的站点。`.as!(site)` 给这个节点取名，从这里起就能用 `site.name` 读取站点名称。即使继续关联到其他节点，也能沿用 `site` 引用这个站点。

`let joined = ...` 绑定整条关联计划，下一步用 `joined |> project(...)` 继续。投影时按字段所属节点取值，原对象的身份用 `rows.id`，站点名称用 `site.name`。更多示例见 `syntax::as!`。

- 联合后使用公共关系前，先核对各成员的关系覆盖。
- `allow_none` 保留未匹配行，对端字段可空。只取匹配行用 `deny_none`。方向和输入保证匹配时可直接写 `connect(demo::BELONGS_TO_SITE)`。
- 一对多关联会展开行，随后 `count()` 统计展开后的行数。只需判断有无匹配时用 `filter(exists(...))` 保持原粒度，见 `ops::exists`。
- 两侧已有投影结果时，核对完整身份和右侧唯一性，见 `faq::JOIN_AFTER_PROJECT`。
