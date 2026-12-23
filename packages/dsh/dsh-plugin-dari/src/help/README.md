# 手册维护

Guide 由 `workflow.md`、`dari.md`、参考目录和 `rules.md` 组成。图表分册 `figures.md` 同时用于 `help::FIGURES` 和技能正文，以表格列出每个组件的点读 ID、定位和输入约束。语法、算子与 FAQ 目录从注册表生成。

Reference 按 `syntax::`、`ops::`、`figures::` 提供单点用法。每条独立说明签名、输入、结果、关键约束和最小用法。算子按 `help-entries.ts` 中的分组注册，组件见 `figure-entries.ts`。

FAQ 放在 `faq/`，用中文问题作标题，在 `help-files.ts` 注册 `faq::` 名称。先回答问题，再给组合示例和成立条件，具体契约引用参考条目。

每个 Markdown 条目最多 100 行，首行一级标题，内部章节从二级开始。`dari_kg_info` 将条目标题渲染为二级，内部标题顺延一级。
