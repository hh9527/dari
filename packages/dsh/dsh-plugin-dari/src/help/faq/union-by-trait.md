# 如何按 Trait 自动选择联合成员？

从模型目录选定联合范围，点读其符号和 Trait，确认各能力对应的集合成员及覆盖范围。假设 `Base` 发布 `WithParts` 和 `WithSensors`，分别提供 `parts` 和 `sensors`。

```dari
let rows = from_union!(Base + WithParts + ?WithSensors, Base::ALL);
let counts = rows |> project({
    id: rows.id,
    parts: count(rows.parts),
    sensors: count(rows.sensors)
});
```

- `+ WithParts` 自动选取实现该能力的数据集。多个必选能力取交集。没有符合条件的成员时检查失败。
- `+ ?WithSensors` 保留缺少该能力的成员，其计数为空。具备能力但没有子项时计数为零。
- 限定候选范围可写 `from_union!(Base + WithParts + ?WithSensors, [A::SOURCE, B::SOURCE])`。筛选规则相同。
- 已独立筛选的结果用 `union_all!(Base + WithParts + ?WithSensors, [a, b])`。每个分支都须实现必选能力。

按模型替换类型、集合成员和身份列。要保留所有主体时，把只在部分成员上发布的能力都标为可选。
