# 如何选择、联合和关联数据集？

先确定一行代表什么。用 `dari_kg_info` 查模型目录和候选符号，核对身份、公共字段、关系及能力覆盖。下例用 `demo` 代表模型命名空间，各段独立使用。

## 读一个数据集或子集，用 `from`

```dari
from(demo::A as all_a)
from(demo::A_ACTIVE as active)
```

`SOURCE` 读取全集。模型发布的 `Subset` 已包含行条件，继承父集的身份和成员。`Extension` 按完整身份一对一补充字段，可从所属节点直接读取。

## 多个来源采用同一口径，用 `from_union!` / `from`

```dari
from(demo::ALL_BASES as rows)
```

`Base` 决定公共行类型，`ALL` 给出模型发布的候选范围。也可用 `from_union!(demo::Base, [demo::A, demo::B] as rows)` 指定互斥成员。父集与其子集范围重叠。

需要按能力自动选择成员时，在公共类型上加 Trait。假设 `WithParts` 提供 `parts`，`WithSensors` 提供 `sensors`。

```dari
from_union!(demo::Base + demo::WithParts + ?demo::WithSensors,
            [demo::A, demo::B] as rows)
|> project({id: rows.id, parts: count(rows.parts), sensors: count(rows.sensors)})
```

显式列表与 `ALL` 使用相同规则。多个必选能力取交集，交集为空时检查失败。`?` 保留缺少该能力的成员，其计数为空。具备能力但没有子项时计数为零。

## 只在部分成员内筛选，用 `from_union!` 接 `filter_in!`

```dari
from_union!(demo::Base, demo::ALL_BASES as rows)
|> filter_in!(demo::A as a, a.active)
|> filter_in!(demo::WithParts as p, exists(p->parts))
|> project({id: rows.id})
```

在投影、排名前调用。目标须命中当前联合范围内的成员。假设 A 的 `active` 为 Bool。第一步只在 A 内保留活跃行。第二步只对实现 `WithParts` 的成员要求存在部件。域外保留，重叠范围须同时满足两个条件。`a` 和 `p` 仅在各自的谓词内有效，之后仍用 `rows`。若要排除所有未实现能力的成员，才把 `+ demo::WithParts` 加到公共类型上。公共条件用 `filter`。

## 仅合并独立关系时用 `union_all!`

例如两个分支已分别排名，使用 `union_all!(demo::Base, [left, right])` 对齐到公共行类型。合并保留重复行，逐分支检查必选 Trait。

## 要给每行补上关联对象的字段，用 `connect`

```dari
from(demo::ALL_BASES as rows)
|> connect(allow_none(rows->site) as site)
|> project({id: rows.id, site_id: site.id})
```

`connect` 沿关系导航 `rows->site` 切换到关联的站点，并通过 `as site` 命名对端节点，从这里起就能用 `site.id` 读取站点身份。要取名称，先从对端数据集卡片核对名称字段。同一管道内可随时从先前任意节点继续导航（例如 `rows->alarms as al`）。投影时按字段所属节点取值，`project` 之后一律用 `$.列名`。更多示例见 `syntax::as`。

- 联合后使用公共关系前，先核对各成员的关系覆盖。
- `allow_none` 保留未匹配行，对端字段可空。只取匹配行用 `deny_none`。方向和输入保证匹配时可直接写 `connect(demo::relations::BELONGS_TO_SITE)`。
- 一对多关联会展开行，随后 `count()` 统计展开后的行数。只需判断有无匹配时用 `filter(exists(...))` 保持原粒度，见 `ops::exists`。
- 两侧已有投影结果时，核对完整身份和右侧唯一性，见 `faq::JOIN_AFTER_PROJECT`。
