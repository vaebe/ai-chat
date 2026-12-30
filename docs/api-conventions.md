# JSON 接口与调用方式

页面通过[会话](../app/ai/api.ts)、[知识库](../app/ai/knowledge/api.ts)和[个人配置](../app/ai/config/api.ts)各自的 `api.ts` 发请求。常用操作的函数名和请求路径见[接口对照表](#endpoints)。

项目的普通 JSON 接口使用 [ApiResponse<T>](../lib/http.ts)。成功时返回 `{ code: 0, msg: '成功', data }`，没有内容时用 `data: null`。失败时保留 HTTP 错误状态，返回例如 `{ code: 409, msg: '会话范围已更新，请确认后重发' }`。业务错误详情放在可选的 `data` 中。

## 会话、选库和检索

- [创建会话](../app/api/chat/conversations/route.ts)传 `{ baseId }`，值为一个库的 ID 或 `null`。[换库或取消](../app/api/chat/conversations/%5Bid%5D/knowledge/route.ts)另传 `expectedRevision`。发消息和申请附件上传时带上 `scopeRevision`。选库版本过期返回 409，刷新后确认选择再发送。
- [自动标题](../app/api/chat/conversations/%5Bid%5D/title/route.ts)在后台处理。选库首轮直接截取首问。需要模型生成时，只有标题模型明确返回 429 才重试，每次请求最多额外尝试 2 次，累计等待最多 21 秒。取消请求会中断等待和生成。最终受限时返回 HTTP 429，页面只提示一次「自动标题生成受限，可手动改名」，已完成的回答仍可阅读。写入只执行一次，且仅更新仍为默认名称的会话。
- [发送消息](../app/api/chat/route.ts)用 `POST /api/chat`。开始发送消息流前出错可返回 HTTP 错误状态和纯文本，流内失败发 `error`，回复保存成功才发 `finish`。刷新等待和停止用 `{ id, turnId }` 标识原轮次，分别查状态或取消。
- [回答模型](../app/api/chat/chat.ts)在建立当前步骤的流时明确返回 429，服务端才自动重试。每个建流请求独立重试最多 5 次，不设累计等待上限。等待期间页面保持生成状态，主动停止可中断等待，浏览器断开后服务端仍继续处理。最终受限时通过 SSE 发一次 `error`，提示「回答模型限流，请稍后重试」。模型一旦返回流，即使首个事件就报错，也不会重放当前步骤。
- [手动检索](../app/api/knowledge/search/route.ts)用 `POST /api/knowledge/search`，传 `{ baseId, query }`。[聊天工具](../app/api/chat/tools/knowledge.ts)只让模型提供 `query`，从会话取库，直接调用 [searchKnowledge](../app/api/knowledge/search/query.ts)。1,800 字的上限只适用于查询词。
- 聊天查库时，每次问题向量化独立重试最多 5 次，不设累计等待上限。重试成功只返回成功结果。用完重试仍收到 429 时返回 `rate_limited`，同轮后续查询返回 `skipped`。查库和建流均受整轮 270 秒超时和主动停止控制。
- 手动检索每次提交只发一个 HTTP 请求。问题向量化明确收到 429 且用量预占已释放后，服务端复用同一请求标识，最多额外尝试 5 次，累计等待最多 90 秒。每次向量请求单独限时 30 秒。关闭弹窗会取消等待和进行中的请求。最终仍受限时返回 HTTP 429 和 `{ code: 429, msg: '向量服务限流（HTTP 429），请稍后重试' }`，有等待提示时设置 `Retry-After`（向上取整到秒）。页面恢复检索按钮，不自动重发。

## 新增一个接口

1. 在 GET、POST 的 try 块里用 [requireUserId](../lib/auth.ts) 获取当前用户，核对资源归属。写操作还要检查请求来源。有 JSON 正文时用 `readJson(request)` 读取并校验，参数错误转为 400。成功时返回 [sendJson({ data })](../lib/response.ts)，catch 中返回 `sendError(error)`。仅 `HttpError` 的状态码和提示可公开，错误详情通过第二个参数显式传入。维护任务单独校验服务凭据。
2. 在业务模块的 `api.ts` 定义有类型的接口函数，集中维护路径和入参。页面和 Worker 只调用这些函数。
3. [request.get 和 request.post](../lib/request.ts) 成功时统一返回 `{ code, msg, data }`。只需要业务数据时解构 `data`，`useResource` 直接接收完整响应。请求失败时捕获 `ApiError`，用 `code` 读取业务码，`statusCode` 读取 HTTP 状态，`data` 读取错误详情。公共层不弹提示、不自动重试。

例如 [模型列表](../app/api/models/route.ts) 在服务端鉴权后直接调用 `listChatModels()`，[前端接口函数](../app/ai/api.ts) 调用 `request.get<ChatModel[]>('/api/models', { signal })`，页面只调用 `getAiGatewayModels(signal)`。

## 导入和特殊协议

- [导入接口](../app/ai/knowledge/import/api.ts) 每次只发一个请求。[导入流程](../app/ai/knowledge/import/import-file.ts) 负责轮询、合并和进度。JSON 分片文件不重复序列化。超过 4 MiB 的分片文件走签名直传，最多 32 MiB。
- [识别接口](../app/api/knowledge/uploads/%5Bid%5D/recognize/route.ts) 自行分段输出一份 JSON。失败时，已知用量放在 `data.usage`，提交结果不明时返回 `data.retryable: false`，禁止再次发送原件。
- [索引接口](../app/api/knowledge/versions/%5Bid%5D/process/route.ts) 接收 `{ offset }`。手动续跑首个请求带 `resume: true`，同批自动重发只带 `autoRetry: true`，两者同时为真返回 400。批次失败且进度已保存时返回 HTTP 200 和 `data.status = failed`，保留 `data.error`。限流时先释放本次租约，再返回 HTTP 429。已知来源为 `data.source = gateway`（向量服务）或 `local`（任务繁忙），有等待提示时设置 `Retry-After`。
- [Worker](../app/ai/knowledge/import/index-batches.ts) 每批只对 429 最多重试 5 次，累计等待最多 90 秒。最终仍受限才调用一次 [POST /api/knowledge/versions/{id}/pause](../app/api/knowledge/versions/%5Bid%5D/pause/route.ts)，提交 `{ offset }`。该接口仅核对并保存进度，不请求向量服务。以返回的最新状态为准，`paused` 表示确认暂停，存在 `resume` 才可继续。库中没有可检索版本和正在处理的文档、且有暂停版本时，手动检索返回 HTTP 409 和「导入已暂停，请到知识库继续导入」。
- 附件 GET 跳转、对象存储直传和第三方协议保持各自格式。

更新导入协议时，先等旧标签页完成导入，再刷新页面加载新版 Worker。

<a id="endpoints"></a>

## 接口对照表

路径中的 `[id]` 代表对应资源的 ID。同一路径的 GET 和 POST 共用一个 `route.ts`。

### 会话

| 操作 | 前端函数 | HTTP 入口 |
| --- | --- | --- |
| 侧栏加载、翻页 | `getAiConversationList` | `GET /api/chat/conversations?offset=…` |
| 创建会话，同时保存单选结果 | `createAiConversation` | `POST /api/chat/conversations` |
| 打开会话，读消息和选库 | `getAiMessages` | `GET /api/chat/conversations/[id]` |
| 改名或描述 | `updateAiConversation` | `POST /api/chat/conversations/[id]` |
| 删除会话 | `removeAiConversation` | `POST /api/chat/conversations/[id]/delete` |
| 首次发送结束后尝试起标题 | `generateAiConversationTitle` | `POST /api/chat/conversations/[id]/title` |
| 换库或取消选库 | `updateConversationKnowledge` | `POST /api/chat/conversations/[id]/knowledge` |
| 刷新后查看未完成回答 | `getTurnStatus` | `GET /api/chat/turns/status?id=…&turnId=…` |
| 停止本次回答 | `cancelTurn` | `POST /api/chat/turns/cancel` |

### 知识库

| 操作 | 前端函数 | HTTP 入口 |
| --- | --- | --- |
| 列表、聊天选库器 | `listKnowledgeBases` | `GET /api/knowledge/bases` |
| 创建库 | `createKnowledgeBase` | `POST /api/knowledge/bases` |
| 打开库 | `getKnowledgeBase` | `GET /api/knowledge/bases/[id]` |
| 编辑库 | `updateKnowledgeBase` | `POST /api/knowledge/bases/[id]` |
| 删库 | `deleteKnowledgeBase` | `POST /api/knowledge/bases/[id]/delete` |
| 删除文档 | `deleteKnowledgeDocument` | `POST /api/knowledge/documents/[id]/delete` |
| 文档预览 | `previewKnowledgeDocument` | `GET /api/knowledge/versions/[id]/preview?page=…` |
| 分页或定位某段 | `listKnowledgeChunks` | `GET /api/knowledge/versions/[id]/chunks?baseId=…`，另传 `page` 或 `chunkId` |
| 测试检索 | `testRetrieval` | `POST /api/knowledge/search`，手动测试单个库 |

### 个人配置

另有 [GET 和 POST /api/config/llamaparse](../app/api/config/llamaparse/route.ts)，分别查询额度和保存密钥。

| 操作 | 前端函数 | HTTP 入口 |
| --- | --- | --- |
| 读取解析来源和密钥末四位 | `readLlamaSettings` | `GET /api/config/llamaparse/settings` |
| 切换站点默认或个人来源 | `setLlamaSource` | `POST /api/config/llamaparse/settings`，提交 `{ source }` |
| 测试已保存的个人密钥 | `testLlamaKey` | `POST /api/config/llamaparse/test` |
| 移除个人密钥并恢复站点默认 | `removeLlamaKey` | `POST /api/config/llamaparse/remove-key` |
