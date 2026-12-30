# JSON 接口与调用方式

页面通过[会话](../app/ai/api.ts)、[知识库](../app/ai/knowledge/api.ts)和[个人配置](../app/ai/config/api.ts)各自的 `api.ts` 发请求。原有 22 个 Server Action 已迁至 17 个 HTTP 路由，方法、路径和函数名见[接口对照表](./ai-architecture-simplification.md#endpoints)。

项目的普通 JSON 接口使用 [ApiResponse<T>](../lib/http.ts)。成功时返回 `{ code: 0, msg: '成功', data }`，没有内容时用 `data: null`。失败时保留 HTTP 错误状态，返回例如 `{ code: 409, msg: '会话范围已更新，请确认后重发' }`。业务错误详情放在可选的 `data` 中。

## 会话、选库和检索

- [创建会话](../app/api/chat/conversations/route.ts)传 `{ baseId }`，值为一个库的 ID 或 `null`。[换库或取消](../app/api/chat/conversations/%5Bid%5D/knowledge/route.ts)另传 `expectedRevision`。发消息和申请附件上传时带上 `scopeRevision`。选库版本过期返回 409，刷新后确认选择再发送。
- [发送消息](../app/api/chat/route.ts)用 `POST /api/chat`。开始发送消息流前出错可返回 HTTP 错误状态和纯文本，流内失败发 `error`，回复保存成功才发 `finish`。刷新等待和停止用 `{ id, turnId }` 标识原轮次，分别查状态或取消。
- [手动检索](../app/api/knowledge/search/route.ts)用 `POST /api/knowledge/search`，传 `{ baseId, query }`。[聊天工具](../app/api/chat/tools/knowledge.ts)只让模型提供 `query`，从会话取库，直接调用 [searchKnowledge](../app/api/knowledge/search/query.ts)。1,800 字的上限只适用于查询词。

## 新增一个接口

1. 在 GET、POST 的 try 块里用 [requireUserId](../lib/auth.ts) 获取当前用户，核对资源归属。写操作还要检查请求来源。有 JSON 正文时用 `readJson(request)` 读取并校验，参数错误转为 400。成功时返回 [sendJson({ data })](../lib/response.ts)，catch 中返回 `sendError(error)`。仅 `HttpError` 的状态码和提示可公开，错误详情通过第二个参数显式传入。维护任务单独校验服务凭据。
2. 在业务模块的 `api.ts` 定义有类型的接口函数，集中维护路径和入参。页面和 Worker 只调用这些函数。
3. [request.get 和 request.post](../lib/request.ts) 成功时统一返回 `{ code, msg, data }`。只需要业务数据时解构 `data`，`useResource` 直接接收完整响应。请求失败时捕获 `ApiError`，用 `code` 读取业务码，`statusCode` 读取 HTTP 状态，`data` 读取错误详情。公共层不弹提示、不自动重试。

例如 [模型列表](../app/api/models/route.ts) 在服务端鉴权后直接调用 `listChatModels()`，[前端接口函数](../app/ai/api.ts) 调用 `request.get<ChatModel[]>('/api/models', { signal })`，页面只调用 `getAiGatewayModels(signal)`。

## 导入和特殊协议

- [导入接口](../app/ai/knowledge/import/api.ts) 每次只发一个请求。[导入流程](../app/ai/knowledge/import/import-file.ts) 负责轮询、合并和进度。JSON 分片文件不重复序列化。超过 4 MiB 的分片文件走签名直传，最多 32 MiB。
- [识别接口](../app/api/knowledge/uploads/%5Bid%5D/recognize/route.ts) 自行分段输出一份 JSON。失败时，已知用量放在 `data.usage`，提交结果不明时返回 `data.retryable: false`，禁止再次发送原件。
- [索引接口](../app/api/knowledge/versions/%5Bid%5D/process/route.ts) 返回版本进度。批次失败且进度已保存时返回 HTTP 200，`data.status` 为 `failed`。限流等请求错误仍返回对应的 HTTP 错误状态，限流且有等待时间时设置 `Retry-After`。[索引批次](../app/ai/knowledge/import/index-batches.ts) 收到 429 后从 `ApiError.headers` 读取该响应头。没有有效等待时间时依次等待 5、15、30 秒，最多重试三次。
- 附件 GET 跳转、对象存储直传和第三方协议保持各自格式。

更新导入协议时，先等旧标签页完成导入，再刷新页面加载新版 Worker。
