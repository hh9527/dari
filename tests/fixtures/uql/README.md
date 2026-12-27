# UQL 方言对照夹具

`tests/uql-integration.ts` 用同一 IC 模型分别以 SQLite 与 UQL 方言执行这些稿件，UQL 结果由 `tests/uql-reference-executor.ts` 在 SQLite 内产出。

- `d*.dari`：两种方言的 dataDocument 必须一致，覆盖筛选、`from_union!`、UTC 日／月桶、pair、Latest、身份分组与分类分组
- `r*.dari`：UQL 的 fail-closed 词汇，在检查期按设计拒绝，拒绝原因见测试内的期望表

稿件使用 IC 模型当前发布的成员；模型或数据变更后需同步更新
