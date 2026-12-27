# RFC 0006 · 将 Dari 编译为纯同步 JavaScript 与物化声明

本地草案，2026-12-27。实验分支 `experiment/dari-js`。讨论范围包括 Ontology、Dari 和伞仓的组合构建。下文的制品结构与函数名供验证设计使用，尚未固化为接口。

实现进展见 [RFC 0006 实施状态与实验 ABI](plans/0006-abi.md)。下文示例表达设计目标。当前源码摘要位于交付制品外层，分页状态由 Host 单独传递，具体字段以实施文档为准。

## 设计决议

Dari 编译器对整份源码做静态检查，按 UI 消费需求生成内存制品。清单声明依赖、交互参数、允许的请求及结果契约。生成的 JS 函数只做纯同步计算。Host 持有组件实例状态，负责调度和所有外部副作用。执行端可以在编译器关闭后继续翻页和缩放。

## 从 D1-025 看编译边界

求接入终端最多的设备最近一天的 CPU 峰值及发生时间。考生已取得至多一行的采样结果，希望同时读取数值和时间。把问题缩小后只需要下面这段程序。

```dari
data rows = query! {
    from(ic::DEVICE_CPU_SAMPLES as s)
    |> project({v: s.ts})
    |> order_by(desc($.v))
    |> top(1)
};
data row = rows |> into_opt();
answer tree! { Answer [] };
```

在伞仓 `6601f53` 上，SQLite 和 UQL 都报 `Missing compiled type DateTimeUtc (DateTimeUtc)`。去掉 `into_opt()` 或换成 `s.cpu_usage` 均通过。失败发生在 Dari 的 `packages/dari-model/src/frontend.ts`。加载查询列时桥接层使用逻辑类型和存储类型，构造可选记录时却按逻辑名称查表。相同的列经过容器变换后，Host 需要再次确定其含义。

本提案要求编译器在生成代码前闭合语义。`into_opt()` 消费行数上界并改变容器形态，字段的值表示、可空性、度量和时间语义随之传递。Host 只执行已经确定的转换。即使没有组件消费 `row`，完整编译仍要检查这个声明。运行时不得执行无消费者的查询。

## 两次编译

```text
构建期    Dari 文法与前端 + Ontology + model_ic
                           ↓ Telora
                      dari_ic.wasm

使用期    .dari → CST → 绑定与证明 → 消费需求与计划 → JS + manifest
                              └──────────────────→ 诊断和编辑信息

运行期    Host JS + 已验证制品 + 输入快照 → 执行查询、渲染、推送
```

现有 CST 链路继续使用。Dari 仓 `grammar/src/syntax.telora` 定义词法、文法、错误恢复与节点名，`grammar/src/lib.telora` 调用 Telora 标准库的 `emit_telora_bindings`。伞仓 `just build-composition` 在隔离构建目录生成 `dari/src/syntax.telora`，包含解析表和强类型 CST 访问器。`telora/src/binding.telora`、`query_ast.telora`、`tree.telora` 消费这些访问器。生成文件不进源码库。

| 部分 | 负责的工作 |
| --- | --- |
| Dari 编译器 | 绑定声明和局部作用域，分析依赖，检查组件消费方式，生成交互参数声明和纯函数 |
| Ontology | 在 `query!` 内绑定名称与作用域，推导关系特征，证明需求是否合法，发射方言计划与参数、结果契约 |
| 领域模型 | 发布数据集、关系、类型、编码和能力，参与编译期证明 |
| Host JS | 校验制品和外部输入，调度、执行 SQL、管理实例状态、渲染与推送 |
| 客户端 | 展示组件并提交该实例允许的交互参数变化 |

首轮在 Dari 的 Telora 源码中实现受限 JS 生成器，直接消费已绑定、已证明的中间表示。允许常量、静态槽位和字段访问、记录、数组、条件及白名单内的纯函数调用。无循环、动态属性查找、动态代码生成、异步操作或直接 I/O。Dari 的领域类型无需再编码成 Telora HIR 做第二次类型检查。构建沿用已有的 `telora_host.wasm` 与 `dari_ic.wasm` 组合，首轮不引入通用 JS 编译后端。

## 从声明到物化

编译器维护三种不同的关系。

1. **定义依赖**。名称绑定确定每个引用指向的声明。查询外部依赖采用 Ontology 已解析的引用。局部同名变量、关系别名和记录字段不能成为错误的跨声明依赖。
2. **物化依赖**。从 `answer` 的消费者向上请求所需的值、列、顺序、行数或可视范围。编译器将可组合的关系折叠进下游计划，发布实际执行节点、直接依赖和条件。一个 `data` 声明可以对应零个、一个或多个执行节点。
3. **组件实例**。Host 根据本次激活的 `TreeNodes` 创建组件实例。同一组件定义的不同实例独立持有分页或缩放状态。

正向传递的单位是已绑定的值或表达式及其特征。关系算子仅消费上游发布的证据，沿用[算子契约](../../lab-ontology/ontology/src/operator_contract.telora)和[关系摘要](../../lab-ontology/ontology/src/plan_summary.telora)。反向按消费需求选择[计划](../../lab-ontology/ontology/src/rel_plan.telora)。不得通过回看上游语法、分析 SQL 文本或重新证明历史步骤恢复已丢失的证据。

例如 `samples` 同时供峰值、表格和折线图消费。峰值需要全窗口的极值及对应行，表格需要当前页和总数，折线图需要给定范围的明细或概览。三者可以共用时间参数。表格翻页不改变峰值的输入，图表缩放也不裁剪峰值的业务窗口。只有显式声明业务筛选依赖，交互才会改变其他计算。

若上游关系仍可组合，直接发射所需计划。若下游需要先取得一个值再绑定下一条 SQL，编译器在两者之间建立物化依赖。只有生产者已证明满足消费契约才能生成请求。例如 `into_opt()` 要求至多一行，`into_one()` 要求恰好一行，概览需要对应的度量能力。UI 不能凭分页参数把无界关系当作完整小表。

## 内存制品与生命周期

`dari_ic.wasm` 是按领域构建并发布的编译器。一次成功的 `.dari` 编译返回一个临时的 `CompiledArtifact` 值。核心协议不规定文件名、目录、持久化或 JSON 编解码。下列 JSON 和 JS 仅用于分别展示内存中的清单和源码。

| 字段 | 内容 | 生命周期 |
| --- | --- | --- |
| `manifest` | 版本、源摘要、契约标识、方言、节点、计划、参数与结果布局、组件状态声明 | 实例化前可独立校验，执行时只读 |
| `executable` | 受限 JS 源码，求值得到函数表 | 可跨 Worker 传递，实例化后可释放源码 |
| `debug` | 可选的源码位置、静态类型与调试映射 | 移除后仍可执行并按节点定位错误 |

编译失败只返回诊断和可用的编辑信息，禁止发布部分可执行程序。编译器、执行器位于不同 Worker 时传递可结构化克隆的数据和源码，函数对象留在实例化它的执行环境。进程内可直接传值，全程无需临时文件。

1. `dari_check` 完成绑定、类型检查、证明和制品校验，可缓存成功制品。此时不执行 SQL、不渲染、不推送。
2. `dari_submit` 校验源码摘要、编译器版本、模型契约与实现标识、方言、Host 与上下文契约及影响生成的选项。全部匹配时可复用制品，未命中时重新编译。禁止把检查成功当成执行授权。
3. Host 在执行环境中实例化一次，得到只读清单与函数表。每次交付另建上下文、业务输入、权限范围、组件状态和结果缓存。共享函数不得捕获上次交付的值。
4. 交互只更新实例参数并重新求值。交付结束时取消或忽略未完成的请求，释放实例及结果。无引用的模块和编译缓存按容量与生命周期淘汰。

## 清单与纯函数如何配合

示例从同一时间窗取得峰值和表格页。峰值计划已证明至多返回一行，假定 `ts` 允许为空。`if let Some(r) = peak` 的真分支显示该行的时间，空分支产生空序列。表格始终可见。计划表中的 SQL、参数编码、页布局细节和版本摘要从略。

```json
{
  "version": 1,
  "root": "answer",
  "views": {
    "answer/table/0": {
      "state": {
        "offset": {"kind": "int", "initial": 0, "min": 0},
        "windowSize": {"kind": "int", "initial": 25, "min": 1, "max": 100}
      }
    }
  },
  "nodes": {
    "window": {"kind": "value", "reads": ["context.Now"]},
    "peak": {"kind": "query", "depends": ["window"], "plan": "peakPlan",
             "result_layout": {"kind": "optionalRow", "columns": [
               {"name": "ts", "decode": "DateTimeUtc", "nullable": true}
             ]}},
    "peakView": {"kind": "match", "input": "peak",
                 "some": {"bind": "r", "root": "peakTime"},
                 "none": {"root": "empty"}},
    "peakTime": {"kind": "tree", "reads": ["local.r", "context.ClientTz"]},
    "empty": {"kind": "tree"},
    "page": {"kind": "query", "depends": ["window"], "view": "answer/table/0",
             "reads": ["state.offset", "state.windowSize"], "plan": "pagePlan",
             "result_layout": {"kind": "viewport"}},
    "answer": {"kind": "tree", "depends": ["peakView", "page"]}
  }
}
```

```js
(function createDariModule() {
  "use strict"
  return {
    window(ix) { return ix.pure.rollingDays(ix.context.Now, 1) },
    peak(ix) {
      const {start, end} = ix.values.window
      return {plan: 'peakPlan', bindings: [start, end]}
    },
    peakTime(ix) {
      return [ix.pure.kpi('峰值时间', ix.local.r.ts, ix.context.ClientTz)]
    },
    empty() { return [] },
    page(ix) {
      const {start, end} = ix.values.window
      return {plan: 'pagePlan', bindings: [start, end, ix.state.windowSize, ix.state.offset]}
    },
    answer(ix) {
      return [ix.pure.answer([
        ...ix.values.peakView,
        ix.pure.table('answer/table/0', ix.values.page)
      ])]
    }
  }
})()
```

首轮采用立即调用的函数表达式（IIFE），同步得到函数表，避免为每份源码创建独立的动态 ESM 模块。清单独立于函数表。Host 在执行任何生成代码前校验依赖、分支、局部槽位、计划和状态引用的闭合性，拒绝环和越界引用。实例化后核对可调用入口。`match` 是清单中的调度节点，无对应 JS 函数。

每个函数只接收本次声明的只读输入和确定性纯函数。查询节点同步返回请求。Host 核对计划标识和参数，异步执行、校验并解码，再把结果发布给下游。`ix.values.peak` 已经是可选记录。`answer` 返回组件描述，渲染与推送由 Host 分别完成。示例中的窗口上限来自已证明的计划。

## 条件激活与局部绑定

编译器先检查所有声明及所有分支，再从 `answer` 反向标记可能到达的节点。不可达节点不进入执行清单。条件的两支都可能可达，只有当前命中的依赖边激活。Host 按需求从根遍历，不能先调度所有入度为零的查询。

`if` 先求布尔条件。`match` 先求 `input`，在 `Some` 分支将解包后的行写入该分支的局部槽位，在 `None` 分支不创建该槽位。分支结果成为条件节点的值。示例中 `r` 便于阅读，实际槽位由编译器按绑定身份分配。嵌套同名绑定互不覆盖，局部参数可供分支内查询绑定使用，不能泄漏到兄弟分支。缓存含局部引用的计算时须区分绑定实例与输入值。

如果两个消费边指向同一个查询，其中任一边激活就可以请求该查询。两个消费者同时激活且请求等价时只执行一次。退出一支只撤销该支的需求，不能取消其他消费者仍需的请求。仅由未命中分支消费的查询执行次数为零。

## 客户端交互和实例身份

`viewId` 由编译器根据声明身份和静态组件路径确定，路径包含分支标识与同级组件序号。同一源码和编译配置应产生相同标识。`instanceId` 由 Host 结合交付身份、`viewId` 和动态实例键确定。运行时可见组件的渲染顺序不参与编号。不同版本间不承诺自动迁移状态。

翻页与缩放是组件参数变化。客户端只提交实例标识、修订号和允许修改的参数。Host 校验实例归属、参数类型、范围和组合约束，拒绝客户端提供的 SQL、函数、计划和编解码器。缩放可映射到 `offset`、`windowSize` 与概览桶数，只有已证明支持概览的计划才能接受该模式。

首次求值固定上下文和业务输入。翻页保留原始 `Now`。Host 按声明的直接依赖传播失效，仅调度当前激活的需求。旧修订的异步结果不能覆盖新视图，已退出的分支不得接收迟到的交互。只在权限、数据快照、计划、参数和结果契约均相同时共享请求。数据源无法固定快照时，固定 `Now` 也不能保证数据一致。

## 类型与执行边界

完整类型和证据用于编译期组合。生成器按已确定的语义选择值表示，保留 SQL 参数编码、结果解码、数量单位、展示格式及外部输入校验所需的信息。以时间为例，`DateTimeUtc` 和 `EpochMillis` 可以分别指定解码方式，解码后字段访问和可选行转换直接传递时间值。Host 不再用逻辑名称查第二套类型表。可空记录与记录中的可空字段必须分别表达。

SQL 物化边界由 `result_layout` 约束。`optionalRow` 接受零行或一行，分别发布 `{tag: 'None'}` 或 `{tag: 'Some', value: row}`。`oneRow` 要求恰好一行。普通 `Table` 若还被其他组件消费，可以保留原表布局，再由生成的纯函数对已校验的表执行 `into_opt()` 或 `into_one()`。不能为一个消费者改变其他消费者的输入形态。

按 [Dari 的 map_opt 语义](../docs/LANGUAGE.md) 和[现有标量推导](../telora/src/scalar.telora)，只有投影结果归一化嵌套可空性。不得在解码时提前丢弃记录的存在性。

| SQL 结果 | `peak` | `if let Some(r)` | `map_opt(peak, $.ts)` |
| --- | --- | --- | --- |
| 零行 | `None` | 不进入 | `null` |
| 一行，`ts` 为空 | `Some({ts: null})` | 进入 | `null` |
| 一行，`ts` 有值 | `Some({ts: t})` | 进入 | `t` |
| 两行或更多 | 契约错误 | 不求值 | 不求值 |

缺失必需列与合法空值不同。禁止用可选链或默认值掩盖列缺失。整数精度、时间精度、枚举未知值、三值逻辑和单位换算沿用现有语义。不能证明等价的操作调用受控运行时函数。SQL 返回了两行却承诺至多一行时，Host 报结果契约错误，禁止静默取首行。类型擦除不取消对外部数据的校验。

生成的 JS 只能来自受信编译通道。源文本中的标识符、标签和值按数据编码，禁止原样拼入可执行片段。Host 在装载前校验制品来源、版本、完整性和依赖闭合性。运行环境限制可访问的能力与资源，不能向生成函数暴露数据库、文件、网络、时钟或全局宿主对象。IIFE 只规定加载格式。只读参数、禁用动态代码生成或 `node:vm` 单独使用均不构成安全边界。资源限制须覆盖模块实例化及每次函数调用。执行隔离与资源预算通过验证前，实验不得接入对外执行入口。

## 验证与迁移

| 阶段 | 需要交付的证据 |
| --- | --- |
| P0 基线 | 记录当前 `frontendProgram`、`packProgram`、`loadProgram` 的职责，保存失败用例、构建大小、冷启动、热编译与执行耗时、峰值内存 |
| P1 最小闭环 | 生成 JS 和清单，关闭编译器后独立执行 D1-025。验证空 `Answer` 零查询、非法死声明仍报错。用 `map_opt`、`UseValue` 和 `if let` 覆盖上表，核对局部遮蔽、未选分支零查询及共享需求 |
| P2 交互 | 同一关系供表格和折线图消费。验证独立翻页、缩放、条件隐藏、组件标识稳定、乱序返回和交付释放。记录各计划执行次数，未激活分支和无关组件新增查询数为零 |
| P3 兼容性 | 对照参考卷和现有正反例，比较结果、渲染、参数、诊断与性能。覆盖时间、枚举、引用、物理量、可空值和分页边界 |
| P4 收口 | 删除旧执行制品的重建与解释路径，保留独立编辑信息。正式入口不得静默回退到旧执行器 |

在伞仓运行 `just test-optional-time-row 10924` 复现基线。当前三份用例位于伞仓 `tests/dari-cases/D1-025/`，随实验工作区提供。补充反例验证无消费者的非法声明仍报错。完整对照使用 `just test-frontend`、`just test-frontend-execution 10924`、`just test-feature-operators 10924` 和 `just test-frontend-sql 10924 <输出目录>`。UQL 使用本地参考执行器，真实引擎兼容性单独记录。

实验期间用同一份源码和数据分别运行基线与新制品。分别测量清单生成、JS 发射、实例化和首次求值。循环编译、加载并释放不同源码，记录内存是否持续增长。验收结果须包含生成 JS 的字节数、计划数量、每次交互发出的 SQL 数，以及执行端关闭编译服务后能否继续工作。P1、P2 通过后再决定是否扩大迁移范围。

## 待决问题

- 动态序列如何取得稳定业务键？分支重新进入时恢复还是重置交互参数？
- 编译缓存和执行实例的容量、淘汰与资源预算如何确定？
- 哪些执行环境允许加载生成模块，如何验证来源并限制 CPU、内存和运行时能力？
- 查询后端无法固定快照时，交互刷新如何向用户说明数据版本变化？
