# 如何按整体或分区均值筛选各行？

先投影需要比较的数值，再在同一份结果上计算阈值。下面保留高于整体均值的行，空值不参与均值，比较为空的行被排除。

```dari
...
|> filter(deny_none($.value > avg($.value)))
|> order_by(desc($.value)) |> top(10)
```

`avg($.value, $.device_id)` 计算各设备自己的阈值。要保留全部并列最大行，可比较 `$.value == max($.value)`。数值类型须支持对应聚合。详见 `ops::filter` 和 `ops::avg`。

要同时展示每行的值和所属设备的均值，先把数值和设备键投影为列，再把双参 `avg` 作为独立字段。它保留明细行，按设备对非空值等权求平均。设备内全为空时均值为空。

```dari
...
|> project({device_id: $.device_id, value: $.value, device_avg: avg($.value, $.device_id)})
|> filter(deny_none($.value > $.device_avg))
```

只需每台设备一行时，用 `group_by({device_id: $.device_id})` 后接 `project({device_id: $.device_id, device_avg: avg($.value)})`。要比较所有行，请在筛选前计算均值。
