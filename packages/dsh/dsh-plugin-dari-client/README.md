# dsh-plugin-dari-client

Web 客户端的通用能力包：让 host 插件把一段 Markdown 作为消息推入会话，既进入模型上下文，也作为卡片出现在对话流里。与具体业务插件无关。

## 契约

host 插件推送一条 user 消息，`source.kind` 使用保留值：

```js
agent.inject({
  id: messageId,
  role: 'user',
  source: { kind: 'push-to-user', label: 'dari', href: 'file:///path/to/answer.md' },
  content: [{ type: 'text', text: 'Answer delivered' }],
});
```

| 字段 | 说明 |
| --- | --- |
| `source.kind` | 必须是 `push-to-user`，客户端据此认领该消息 |
| `source.label` | 可选，显示在卡片左上角的来源名；缺省时回退到 `source.kind` |
| `source.format` | 缺省按 Markdown 渲染，`html` 表示答案交付 |
| `source.href` | 附件的 file URL 或同源 HTTP(S) URL。Markdown 和历史交付通过该地址读取，v2 只向验签接口取数 |
| `source.presentationVersion` | 结构化交付固定为数字 `2`。旧消息和内联 HTML 只展示静态内容，未知版本报错 |
| `source.deliveryId`、`source.sessionId` | v2 必填。首屏和实例更新均校验所属交付及会话 |
| `source.attachmentRef` | v2 必填，含 `attachmentId`、`name`、`bytes`，用于定位签名附件 |
| `source.wsPath` | 可选（`format: 'html'` 时提供），同源 WebSocket 路径（如 `/api/dari/ws`），仅用于 `fit_to_view()` 表格与图表翻页和调整窗口大小 |
| `content` | 合法 DSH 文本块；无 `href` 时直接展示，有 `href` 时作为简短交付通知进入模型上下文 |

## 行为

- 模型侧：普通 user 消息，正文进入上下文；外置模式的附件内容由客户端加载
- 外置模式：同源请求携带会话凭据；显示加载与失败状态，失败不回退为另一份正文
- v2 首屏通过同源 `GET /api/dari/presentation` 读取已验签的 `tree` 和 `widgets`，请求参数为 `id`、`name`、`bytes`、`deliveryId` 和 `sessionId`。请求或校验失败时显示错误，不读取附件正文兜底。
- React 按白名单递归渲染展示树，按 `widgetId` 关联组件。表格使用格式化字符串，支持复制和本地分页。图表保留 ECharts 数据视图、缩放和平移，首次加载失败时显示静态 SVG。
- 用户首次调整远程窗口时，客户端通过同源 WebSocket 发送 `viewport.update`。同一来源的不同组件独立维护修订号。校验响应身份及 `tablePayload` 或 `chartPayload` 后才更新该实例，失败保留上次内容。
- 旧 HTML 使用禁止脚本的沙箱，仅允许同源 `/api/file` 图片。`src/presentation.ts` 中的 `delivery` 用于离线协议测试，浏览器只挂载验签接口经过 `decodePresentation` 校验的返回值。
- 界面侧：淡色卡片、来源标签、圆角背景，不折叠
- 没有这类消息的会话里不渲染任何内容

客户端认领该事件时使用独占匹配，因此同一条消息不会再生成默认的隐藏上下文行。

## 为什么需要独立客户端包

DSH 默认把非 `source.kind === 'user'` 的用户消息归为上下文，而可见性策略隐藏普通上下文行。要让它出现在对话流里，必须由客户端注册自己的对话节点。浏览器侧只有一个应用实例，客户端插件是 profile 级的，不能像宿主工具那样按 preset 隔离。

## 加载形态

包同时声明：

```json
"dsh": {
  "bundle": { "patch": "./cordis.patch.yml" },
  "client": { "inject": [...], "platform": "web" }
}
```

客户端模块只扫描 profile 层的 loader entry，因此这个包必须列进 profile 的 `dsh.profile.bundles`；preset 里挂载的插件不会被扫描到。

## 依赖

客户端只 `require` 宿主模块图注入的包（`react`、`@deepseek-ai/dsh-client-ui-primitives` 等），其余依赖一律在构建期打包。`scripts/pack.mjs` 会拒绝清单外的 `require`。

## 安装

在包含 `packages/dari-core/src/presentation-contract.ts` 的 Dari 工作区副本中，进入本包目录运行 `npm run build && node tests/client-test.mjs`。构建先做类型检查，再打包。测试加载本次生成的浏览器脚本。

仓库根目录的 `just deploy <PORT>` 会构建并安装这个包，把 `lib/` 与 patch 复制到独立部署目录，写入 profile 依赖并加入 bundles。已有构建产物可使用 `just install-profile` 安装。
