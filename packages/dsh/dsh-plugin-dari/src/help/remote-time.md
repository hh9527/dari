# 两期比较

用 `help::TIME` 计算两期的半开区间，按 `help::TIME_DIMENSION` 选取周期内的对齐键。

两期比较可绑定 `let populations = l |> pair(r) |> ...; let output = populations |> project({...});`，使用 `l |> pair(r)`，两端分别声明独立节点及 Relation，用 filter 划定各期输入，再以 `group_by({before:l,after:r})` 声明对齐身份。每端投影一个度量；`order_by(desc(growth_rate(output.after,output.before)))`、difference、ratio 在数据库内比较并排名，最后用 top 或 truncate。增长率分母非正或比率分母为零时不参与对应排名。多个指标的劣化比较可以分别排名。需要统一排名时，先确定各指标共用的比较口径。
