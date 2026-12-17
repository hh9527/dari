# 投影后如何继续关联？

投影保留模型发布的完整非空端点身份，改名仍可沿来源解析关系。下面假设 `DEVICE_SITE` 从设备指向唯一站点。

```dari
let rows = devices |> project({device_id: devices.id});
let linked = rows |> connect(deny_none(demo::DEVICE_SITE)).as!(site);
linked |> project({id: linked.device_id, site: site.name})
```

如果两边是保留同一身份的远端结果，可用 `connect(deny_none(right))` 取右列。右键须唯一。只筛选匹配行时用 `filter(exists(right))`。详见 `ops::connect` 和 `ops::exists`。
