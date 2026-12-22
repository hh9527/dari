# RFC 0005 · UQL 远端执行接口

状态：实施中

## 目标

让 DARI 可以选择 UQL 方言：模型按 UQL 渲染 SQL，DARI 按纯位置 `?` 绑定参数，并通过导出的执行接口交给集成方实现执行。本仓库不提供 OneQuery 引擎的具体实现。

## 背景

`openModel` 与 `createIntegration` 只接受 `Sqlite` 与 `Postgres`，方言由是否配置 PostgreSQL 连接串推导；模型侧的 UQL 渲染器未接入类型化协议，`dari_submit` 无法表达 UQL。模型侧的接入由 lab-ontology 的 RFC 0011 完成。

## 设计

- `resolveDialect({dialect, postgres})` 是方言的唯一解析点：缺省沿用连接推导，显式声明必须与连接一致；`ModelDialect` 的拼写与模型枚举一致
- `UqlExecutor` 是导出的执行契约：异步 `read(page, count?)` 返回 `Promise<{rows, total?}>`（兼容同步返回，宿主统一 `await`），`close()` 释放资源。形状对齐异步 `openPostgres` / `openSqlite` 的返回值，远端 HTTP/RPC 等待期间不占用执行线程。`loadUqlExecutor(path, options)` 按模块路径加载 `openUqlExecutor` 并复核模块契约
- `createIntegration` 接受 `dialect` 与 `uql`；UQL 下 `execute` 把已绑定的分页与计数查询交给执行器，缺执行器时在打开模型前拒绝。远端 `pivot` 由模型在 UQL 下于检查期拒绝，集成层对残留的 pivot 计划同样拒绝
- `bind()` 在 UQL 模式下把渲染器的裸 `?` 按文本顺序对应到出现序展开的 `bindings`，并与协议下发的 `:__dari_<index>` 记号一并绑定为位置参数；`?` 数与绑定数不一致时拒绝
- 插件配置 `dari.dialect` 与 `dari.uqlExecutor` 沿 worker 与 service 两条路径传递；UQL 与 PostgreSQL 远端不要求工作区 `dataFile`

## 改动清单

| 文件 | 改动 |
| --- | --- |
| packages/dari-model/src/dialect.ts | `ModelDialect`、`resolveDialect` |
| packages/dari-model/src/uql-executor.ts | `UqlExecutor` 契约与 `loadUqlExecutor` |
| packages/dari-model/src/telora-model.ts | 方言类型与 UQL 模式的位置绑定 |
| packages/dari-model/src/dari-integration.ts | `dialect` 与 `uql` 选项，UQL 执行分支 |
| packages/dari-model/src/dari-tools.ts、plugin-worker.ts、config.ts | 配置入口与 worker 传参 |
| packages/dsh/dsh-plugin-dari/src/index.ts | service 与 worker 入口加载执行器 |
| tests/uql-dialect-test.ts | 方言解析与执行器模块契约 |
| tests/uql-integration.ts、tests/uql-reference-executor.ts、tests/fixtures/uql | IC 模型上 UQL 与 SQLite 方言对照 |
| docs/INTEGRATION.md | 配置、契约与验证说明 |

## 验收

- `npm run typecheck`、`npm test` 通过，插件包 `tsc --noEmit` 通过
- `node tests/uql-integration.ts <ic.wasm> <ic.sqlite>`：夹具中 9 篇两种方言一致，5 篇按期望表在检查期拒绝
- 以构建后的插件制品起 model worker 与 execution worker：proofs 的方言为 UQL，执行经 `dari.uqlExecutor` 模块完成且结果与 SQLite 方言一致，缺少模块时明确拒绝

## 不在范围

- OneQuery 引擎实现与联调
- UQL 方言下的远端 pivot
- CLI 与 LSP 的 `--dialect` 选项
