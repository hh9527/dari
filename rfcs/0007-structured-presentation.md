# RFC 0007 · 结构化答案交付

Dari #104 已在实验分支 `experiment/dari-js` 实现。基线为伞仓标签 `rfc-0006-baseline` 指向的提交 `5e2fc42`，对应 Dari `edcfa3f`。本文记录实验分支的交付协议、实现限制和验收结果。编译与求值沿用 [RFC 0006](plans/0006-abi.md)。

## 目标与边界

基线 Web 依赖 HTML 占位与标记恢复交互，静态输出压平部分容器后难以还原作者的布局。实验分支由 Host 一次求值得到有序展示树和组件快照，Web 直接渲染这两份数据。同一交付仍提供可独立阅读的 HTML、SVG、报告与数据文档。

本轮只改变答案的展示和传输。保持 `.dari` 语法、类型证明、清单计划、权限与 SQL 调度不变。展示树只含已经选中的分支和已经格式化的展示数据。浏览器不接收 `.dari` 源码、生成 JS、执行清单、查询计划或编解码器，也不解释表达式。

## 从合法嵌套到展示树

以下程序已用基线工作区的 IC 模型检查并执行。`Answer` 是答案的唯一根，`Report` 单独声明。`UseReport` 在正文中生成链接，报告内部的组件不进入答案的组件数组。

```dari
data n = 2;
data rows = table([{v: 1}, {v: 2}]);
report detail = tree! { Report(title = "详情") [p ["明细"]] };
answer tree! { Answer [
  section(id = "summary", class = "card", lang = "zh", title = "概览") [
    h1 ["设备概览"],
    div [Grid(cols = 2) [
      Kpi(label = "设备数", note = "台") [UseValue(ref = n)],
      Note(title = "说明") [p ["详见", UseReport(ref = detail)]]
    ]],
    Table(data = rows)
  ]
] };
```

`run.answerTree` 只去掉 `Answer` 外壳。示例中首节点是 `section`，直接子节点依次为 `h1`、`div`、`Widget`。`div` 下仍有 `Grid`，其两列分别包含 `Kpi` 和 `Note`。旧静态 HTML 可以继续压平 `section` 和 `div`，展示树必须保留两者、子节点顺序和允许的属性。空答案产生 `[]`。序列按源顺序展开，未命中的条件分支不占位、不注册实例、不新增取数。

## Host 输出与附件协议

交互答案由同一次 `renderAnswer` 返回 `run.answerTree`、`run.answerWidgets` 和 `run.answerHtml`。Host 对同一批已物化值做一次展示决策，复用图表编号、格式化文本、表格单元格、报告和图片附件。生成静态与结构化两种输出不得再次求值、重复取数或重复记录数据文档。附件发布取得最终地址后，同步更新静态链接和树中的资源引用，再签名。

```ts
type PresentationNode = string | {
  kind: string
  props?: Record<string, string | number>
  children?: PresentationNode[]
  widgetId?: string
}
type TablePayload = {
  columns: {label: string, align?: 'right'}[]
  rows: string[][]
}
type Widget = AnswerWidgetMeta & {
  caption: string
  tablePayload?: TablePayload
  chartPayload?: ChartClientPayload
  instanceId?: string
  revision?: number
}
type ManifestV2 = Omit<DeliverableManifestV1, 'version' | 'widgets'> & {
  version: 2
  tree: PresentationNode[]
  widgets: Widget[]
}
```

`DeliverableManifestV1` 指基线 HTML 交付清单。`version: 2` 仅标识 HTML 附件协议，与编译制品及执行清单的版本独立。保留 `deliveryId`、`sessionId`、`workspaceRoot`、`sourceHash`、`startedAt`、`context`、`clientTimeZoneStatus`、`contextContractId` 和可选 `model`。交付注册后把 `answerTree` 写入 `tree`，把已补实例身份的 `answerWidgets` 写入 `widgets`。两者都是数组。签名对象另带 `sig`。

### 节点白名单

| `kind` 或值 | 字段与语义 |
| --- | --- |
| 字符串 | 纯文本，保留空串、空白和顺序。 |
| `section`、`div`、`h1` 至 `h3`、`p`、`span`、`ul`、`ol`、`li`、`blockquote`、`pre`、`code`、`strong`、`em` | 递归渲染 `children`。`br`、`hr` 为叶节点。 |
| `a` | `props.href` 为经过校验的链接，链接正文来自 `children`。 |
| `Grid` | `props.cols` 为 2 至 4 的整数，默认 2。列内容按 `children` 顺序排列。 |
| `Kpi` | `props.label` 必填，`props.note` 可选。值来自 `children`，保留 `UseValue` 语义。 |
| `Note` | 可选 `props.title`，正文来自 `children`。 |
| `UseValue` | 叶节点。`props.text` 是 Host 按精度、单位、时区和空值语义得到的最终文本，`props.ref` 是用于标识的引用路径。Web 不沿路径重新取值。 |
| `UseReport` | 叶节点，不带 `children`。必填的 `props.href` 指向发布后的报告，`props.text` 为必填的链接文本，取报告标题或声明名。 |
| `Image` | 叶节点。`props.src` 和 `props.title` 表示静态图片地址及替代文本。无客户端图表载荷的图用此节点。 |
| `Widget` | 叶节点。顶层 `widgetId` 必填。图表另带 `props.src` 指向初始 SVG 兜底，表格从对应组件读取数据。 |

通用字符串 `props` 白名单为 `id`、`class`、`lang`、`title`、`data-oks-shrink`。保留来源组件允许且实际提供的值。`cols` 是专用数值字段，其他专用文本字段只在对应节点接受。`widgetId` 只属于 `Widget`。禁止任意属性透传、事件、内联样式和原始 HTML。

源码与展示节点有不同的入口。基线 `tree!` 用 `组件(属性 = 值) [子节点]`，无属性时可省略圆括号。`Table`、图表、`UseValue`、`UseReport` 不接受非空子列表。`Image` 和 `Widget` 由 Host 生成，不能作为新增源码组件使用。基线组件校验列有 `data-oks-shrink`，但 `Attribute` 使用 `Name`，裸写连字符和用引号包住属性名均无法解析。协议保留该键，本轮不扩展文法。

### 组件与数据

每个 `Widget.widgetId` 必须唯一匹配 `widgets` 中的一个条目，每个条目也恰好被引用一次。拒绝重复、悬空、孤立和组件载荷错配。数组顺序可用于阅读，关联一律按 `widgetId`。同一绑定多次展示要分配不同的组件标识。普通 `Image` 不登记组件。

- 保留 `component`、`binding`、`interactive`、`viewId`、可选 `instanceKey`、`title`、`summary`、`tieNote`、窗口和计数等现有元数据。新增 `caption` 由 Host 一次生成，含图表编号和适用的标题。摘要、并列提示单列，Web 不重复拼入标题。
- `component: 'table'` 必须携带 `tablePayload`。普通表、透视表和视口表共用该格式。列序、标签、右对齐及每格的最终展示文本由 Host 决定。行宽等于列数，空表保留列和空行数组。不能用 HTML、原始值或浏览器二次格式化代替单元格字符串。
- `component: 'chart'` 沿用 `chartPayload` 的数据、精度、概览和缩放语义。加载图表失败时展示 `Widget.props.src` 和 `caption`。初始 SVG 只代表首屏，刷新失败时保留上次成功状态并说明失败，不能将首屏图片标成新窗口。

## 签名与 Web 渲染

延用 HTML 中 `data-dari-delivery` 的 JSON 脚本块。v2 按固定字段顺序将版本、原有交付身份及上下文、完整 `tree` 和 `widgets` 纳入 HMAC-SHA256，排除 `sig` 本身。写入时转义脚本结束标记等特殊字符，验签使用还原后的同一规范载荷。树、资源地址、标题、单元格、图表数据和实例身份的修改均须使验签失败。签名仅覆盖清单。外围 HTML、SVG 和报告文件的内容不在签名范围内，清单中签名的资源地址也不能代替读取资源时的授权。

### 首屏读取与验签

仅当交付消息标明 `source.presentationVersion = 2` 时，浏览器才请求结构化首屏。该标记只选择协议。浏览器使用附件引用中的 `id`、`name`、`bytes` 和当前交付、会话标识构造以下同源请求，各参数按 URL 查询参数编码。

```http
GET /api/dari/presentation?id=...&name=...&bytes=...&deliveryId=...&sessionId=...
```

登录和附件访问权限由 DSH 提供。展示接口检查同源请求及五个查询参数，通过附件服务读取文件，核对实际字节数并验证 v2 清单签名。签名清单中的 `deliveryId` 和 `sessionId` 必须与请求一致，文件名必须为 `<deliveryId>-answer.html`。任一步失败均拒绝请求，不返回部分展示数据。密钥留在服务端。

成功时服务只返回下列 JSON 字段，按白名单构造响应。浏览器无需取得原始附件来解析首屏，也不接收 `sig`、`workspaceRoot`、`sourceHash`、执行上下文或模型信息。

```ts
type PresentationResponse = {
  version: 2
  deliveryId: string
  sessionId: string
  tree: PresentationNode[]
  widgets: Widget[]
}
```

服务端和浏览器共用 [presentation-contract.ts](../packages/dari-core/src/presentation-contract.ts)。服务端在返回前、浏览器在渲染前分别调用 `validatePresentation(tree, widgets)` 检查节点、资源地址、组件关联与实例状态。浏览器还须核对响应版本与两个身份标识。交互更新用 `validatePayload` 对照目标组件校验载荷。结构校验不能替代服务端验签或身份校验。

### 渲染与兼容

Web 从校验后的 v2 数据递归创建白名单组件，不从 HTML 搜索占位符、不按标签名动态执行组件、不用 `innerHTML` 插入文本或表格。通用属性逐项赋值，隔离 `id` 和 `class` 的作用范围，禁止覆盖宿主页面标识与样式。普通链接校验协议和目标，拒绝脚本、协议相对地址及路径逃逸。附件地址限本次授权资源，新窗口链接隔离 opener。

旧版交付仅通过原有安全静态附件路径展示，不请求展示接口，不从 HTML 推测树或恢复交互。未知版本、跨源请求、验签失败、非法响应或读取失败均不得启用交互。v2 失败时明确提示错误，禁止改读原始 HTML 或回退到旧交互路径。独立报告与静态 SVG 继续按附件处理。

## 交互与生命周期

`widgetId` 关联首屏数据。`interactive: 'viewport'` 的活动实例另有 `instanceId` 和从 0 开始的 `revision`。`bounded` 组件只用首屏载荷。Host 依照交付身份、静态 `viewId` 和实例键登记活动实例。客户端不能用组件序号、绑定名或 SQL 选择查询。

1. 客户端只提交 `deliveryId`、`instanceId`、递增的 `revision`、`offset` 和 `windowSize`，另带既有传输层路由字段。服务校验归属、存活状态、修订和窗口边界。
2. Host 仅刷新目标实例。响应返回相同的交付、实例与修订标识，以及该组件的 `widgetId`、种类、有效窗口、计数、摘要和对应的 `tablePayload` 或 `chartPayload`。保留未变化的标题和提示。禁止返回 `tableHtml`、整棵树、兄弟组件或可执行内容。
3. Web 核对请求身份、最新修订、组件种类和载荷后原子更新目标实例。迟到响应、已释放交付、跨会话或已失活实例不得覆盖当前界面。失败保留上次成功内容。更新不改写已签名首屏附件。
4. 沿用 RFC 0006 的交付释放、过期和缓存隔离。只要已签名附件和对应密钥仍可用，交付过期后仍能读取首屏快照。翻页和缩放需要存活的执行实例，过期后须重新提交。共享计划的表格和图表各自持有窗口及修订。

## 实现上限

| 对象 | 代码执行的约束 |
| --- | --- |
| HTML 附件 | `MAX_DELIVERABLE_BYTES` 为 16 MiB（16,777,216 B）。按完整 HTML 的 UTF-8 字节数检查，包含静态正文和清单。签发和读取均检查，首屏接口另核对声明长度与实读长度。 |
| 附件引用 | `id` 和 `name` 均非空，各最多 256 个 UTF-16 码元。`bytes` 为非负安全整数，最多 16 MiB。 |
| 展示树 | 最多 100,000 个节点，包含字符串。顶层对象深度从 0 计，要求 `depth < 128`，即最多嵌套 128 层对象。末端字符串计入节点总量，不再检查对象深度。 |
| 表格和窗口 | 行宽必须等于列数，`rows.length` 等于 `fetched`，且不超过 `windowSize` 和剩余行数。视口窗口为正整数，偏移与窗口之和必须是安全整数。除带概览的图表外，窗口不得超过组件声明的 `maxWindowSize`。 |

[共享契约](../packages/dari-core/src/presentation-contract.ts)没有为单个字符串或整份展示的单元格总数另设固定上限。它们受附件字节预算和组件载荷约束。超出限制时拒绝签发或读取。附件大小与身份检查见[签发实现](../packages/dari-model/src/delivery-html.ts)和[展示接口](../packages/dari-model/src/web-hydration.ts)。

## 实验分支验收结果

| 验收 | 实测结果 |
| --- | --- |
| 参考答案 | 237 份参考答案分别使用 SQLite、Uql，合计 **474/474** 份完成附件签发和客户端首屏构造。 |
| 参考答案样本峰值 | 最大附件 **46,432 B**，展示树最大深度 **4**，最多 **27** 个节点，最多 **298** 个单元格。各项独立统计。 |
| Chromium 隔离验收 | **13/13** 通过。覆盖 60 层嵌套、移除 HTML 占位、反转 `widgets` 数组、表格分页、图表缩放和篡改拒绝。 |

60 层嵌套来自专门构造的浏览器用例，未计入参考答案样本峰值。Chromium 验收使用适配器提供 DSH 登录和存储能力，覆盖范围不含真实 DSH 登录流程与存储后端。474 份签发和首屏构造与 13 项浏览器验收分开计数。

## 回归检查与风险

| 验收层 | 回归检查项 |
| --- | --- |
| Host | 以上示例逐层断言 `section/div`、通用属性、`Grid/Kpi/Note`、报告链接和组件映射。覆盖空答案、条件、重复引用、可空值、时间与单位。与基线对照 SQL 次数、图表编号、附件和数据文档，确认没有为第二种输出再求值。 |
| 协议 | 表格、透视表、空表、图表和静态图做签名往返。打乱组件顺序仍能关联。篡改树、载荷或实例应拒绝。对合法签名但结构非法的输入测试重复 ID、缺失引用、列宽不符和未知节点。 |
| 首屏读取 | 断言 v2 仅向同源展示接口发送带齐五个参数的 GET，成功响应恰含约定的五个字段。覆盖附件替换、名称或字节数不符、跨会话、交付标识不符、无权限、签名错误和响应身份错配。失败时不读取原始 HTML，旧交付不请求该接口。 |
| Web | 在没有 HTML 占位的条件下完整渲染 v2。验证文本转义、恶意链接、脚本结束标记、深层嵌套、图表失败兜底和 v1 静态阅读。检查无 HTML 片段参与交互更新。 |
| 交互 | 同源表格和图表分别翻页、缩放，确认只更新目标组件。覆盖乱序响应、越界、伪造身份、跨交付、释放和执行端关闭。未选分支和无关组件不增加 SQL。 |

静态内容和结构化载荷并存会增加附件大小。参考答案的样本峰值不能代表所有输入。后续回归需关注大型表格和图表的附件体积、静态与 Web 格式漂移、签名后资源地址被重写、透视表误用明细计数，以及旧客户端误启用交互。
