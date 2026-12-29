# JSON 接口与调用方式

项目的普通 JSON 接口使用 [ApiResponse<T>](../lib/http.ts)。成功时返回 `{ code: 0, msg: '成功', data }`，没有内容时用 `data: null`。失败时保留 HTTP 错误状态，返回例如 `{ code: 409, msg: '会话范围已更新，请确认后重发' }`。业务错误详情放在可选的 `data` 中。

## 新增一个接口

1. 在原生 GET、POST 的 try 块里用 [requireUserId](../lib/auth.ts) 获取当前用户，成功时返回 [sendJson({ data })](../lib/response.ts)，catch 中返回 `sendError(error)`。仅 `HttpError` 的状态码和提示可公开，错误详情通过第二个参数显式传入。用 `readJson(request)` 读取请求体，在业务函数里校验参数。维护任务单独校验服务凭据。
2. 在业务模块的 `api.ts` 定义有类型的接口函数，集中维护路径和入参。页面和 Worker 只调用这些函数。
3. [request.get 和 request.post](../lib/request.ts) 成功时统一返回 `{ code, msg, data }`。只需要业务数据时解构 `data`，`useResource` 直接接收完整响应。请求失败时捕获 `ApiError`，用 `code` 读取业务码，`statusCode` 读取 HTTP 状态，`data` 读取错误详情。公共层不弹提示、不自动重试。

例如 [模型列表](../app/api/models/route.ts) 在服务端鉴权后直接调用 `listChatModels()`，[前端接口函数](../app/ai/api.ts) 调用 `request.get<ChatModel[]>('/api/models', { signal })`，页面只调用 `getAiGatewayModels(signal)`。

## 导入和特殊协议

- [导入接口](../app/ai/knowledge/import/api.ts) 每次只发一个请求。[导入流程](../app/ai/knowledge/import/import-file.ts) 负责轮询、合并和进度。JSON 分片文件不重复序列化。超过 4 MiB 的分片文件走签名直传，最多 32 MiB。
- [识别接口](../app/api/knowledge/uploads/[id]/recognize/route.ts) 自行分段输出一份 JSON。失败时，已知用量放在 `data.usage`，提交结果不明时返回 `data.retryable: false`，禁止再次发送原件。
- [索引接口](../app/api/knowledge/versions/[id]/process/route.ts) 在限流且有等待时间时设置 `Retry-After`。[索引批次](../app/ai/knowledge/import/index-batches.ts) 收到 429 后从 `ApiError.headers` 读取该响应头。没有有效等待时间时依次等待 5、15、30 秒，最多重试三次。
- 聊天消息流、附件 GET 跳转、对象存储直传和第三方协议保持原有格式。Server Actions 继续直接返回业务结果。

发布时应等旧标签页完成导入，再刷新页面加载新版 Worker。旧客户端读取的识别错误字段位置与新版不同。
