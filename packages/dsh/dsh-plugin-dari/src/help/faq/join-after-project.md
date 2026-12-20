# 投影后如何关联或查找同一归属的其他记录？

投影保留模型发布的完整非空端点身份，改名仍可沿 `$->role` 解析关系。下面假设 `dev->site` 从设备指向唯一站点。

```dari
devices
|> project({device_id: devices.id})
|> connect(deny_none($->site) as site)
|> project({id: $.device_id, site: site.name})
```

如果两边是保留同一身份的远端结果（声明在顶层 `data`），可用 `connect(deny_none(right) as r)` 取右列。右键须唯一。只筛选匹配行时用 `filter(exists(right))`。详见 `ops::connect` 和 `ops::exists`。

## 如何筛选和参照对象归属相同的记录？

两侧投影指向同一实体的引用。参照侧只保留所需的匹配键，重名对象可对应多个归属，重复键也只判一次存在性。

```dari
data targets = query_remote! {
    from(...)
    |> ...
    |> project({key: deny_none($.owner_id)})
};
data rows = query_remote! {
    from(demo::Candidate::SOURCE as c)
    |> project({owner: deny_none(c.owner_id), name: c.name})
    |> filter(exists(targets))
    |> order_by(asc($.name)) |> top(100)
};
```
