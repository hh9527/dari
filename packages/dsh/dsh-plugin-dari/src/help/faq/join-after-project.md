# 投影后如何关联或查找同一归属的其他记录？

派生行能否沿 `$->role` 继续导航，由当前行保留的完整非空身份或实体引用证据决定。经过筛选、改名、投影和保留身份/引用的分组后，仍按同一套优先级判定（自身完整主键优先于主体键与引用键；可空键须先用 `deny_none` 排除；同级存在多个候选时须先投影所需端点）。连接后的对端也支持继续链式导航 `peer->role`。下面假设 `dev->site` 从设备指向唯一站点。

```dari
devices
|> project({device_id: devices.id})
|> connect(deny_none($->site) as site)
|> project({id: $.device_id, site_id: site.id})
```

如果两边是保留同一身份的远端结果（声明在顶层 `data`），可用 `connect(deny_none(right) as r)` 取右列。右键须唯一。只筛选匹配行时用 `filter(exists(right))`。详见 `ops::connect` 和 `ops::exists`。

联合集合和成员表的身份类型名可能不同。模型已声明身份映射时，保留联合集合的身份列，例如投影为 `ids.key`，在成员表中用 `filter(exists(m.id, ids.key))` 筛选。用 `dari_check` 验证映射。底层都是 String 不能证明身份相同，避免转成字符串比较。

## 如何筛选和参照对象归属相同的记录？

参照对象也会命中自己的属性。若要求排除自身，按完整身份排除参照集合，避免误删同名对象。属性缺失或仅有兜底分类时，先确认能否据此判定相同。

两侧投影指向同一实体的引用。参照侧只保留所需的匹配键，重名对象可对应多个归属，重复键也只判一次存在性。

```dari
data targets = query! {
    from(...)
    |> ...
    |> project({key: deny_none($.owner_id)})
};
data rows = query! {
    from(demo::CANDIDATE as c)
    |> project({owner: deny_none(c.owner_id), name: c.name})
    |> filter(exists(targets))
    |> order_by(asc($.name)) |> top(100)
};
```
