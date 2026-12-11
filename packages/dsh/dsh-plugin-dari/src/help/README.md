# 手册维护

`workflow.md`、`dari.md` 和 `rules.md` 构成 `dari-work` 的工作方法、技术总览和工作纪律。

分册 ID 与标题由 `help-files.ts` 注册。每册最多 100 行，文件首行用一级标题，章节从二级标题开始。`dari_kg_info` 将分册和模型条目统一渲染为二级标题。

`help-entries.ts` 定义总册中的算子和图表条目。总册展示清单，条目正文通过 `ops::<算子名>` 和 `figures::<组件名>` 点读。
