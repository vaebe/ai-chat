# AI Gateway 限流重试改造方案

这份设计稿记录了 `99fc0e9` 时的调用流程和改造决策，已在 `refactor/unify-json-api` 实现。实际行为与验证范围见 [API 约定](api-conventions.md)和[验收记录](../.scratch/ai-gateway-rate-limit-retry/acceptance.md)。

## 1. 要解决的问题

一次知识库问答连续检索了 8 次。前 3 次成功，后 5 次都返回「检索暂不可用」。同库的浏览器检索测试复现了向量服务 429。原会话没有保存具体错误码，无法逐次确认原因，也无法据此推算供应商配额。

浏览器 Worker 和服务端共用 `withRateLimitRetry`。它只负责在明确收到 429 时决定能否重试、等多久、何时停止。调用方决定重试哪个操作、最多重试几次，以及失败后如何继续业务。没有明确拒绝信号的超时、断网、5xx 和响应丢失可能已经产生用量，一律不自动重发。

**模型必须知道本次检索实际发生了什么。** 问题向量化最终收到 HTTP 429 时，工具明确返回状态码、失败阶段和本轮能否再查。后续被跳过的调用单独标明未执行。每个操作只有一层重试，同一轮换关键词不能重置等待额度。

### 自动重试期间保持正常加载

用户发起一次操作，页面只展示一次处理过程和最终结果。重试由系统完成，公共函数不操作界面。

| 阶段                                           | 用户看到的状态                                                   | 系统行为                                                                                   |
| ---------------------------------------------- | ---------------------------------------------------------------- | ------------------------------------------------------------------------------------------ |
| 首次请求、退避等待、再次请求                   | 保持原有「检索中」「建立索引中」或回答生成状态，标题仍在后台处理 | 不显示 429、重试次数、倒计时或失败提示，不开放重复提交或手动续跑。保留主动停止和关闭入口   |
| 重试成功                                       | 直接显示成功结果或继续正常进度                                   | 不补发错误提示，不把中间 429 写成工具失败或交给模型                                        |
| 次数用完或下一次等待超出预算，最后一次仍为 429 | 显示最终限流结果和可执行的操作                                   | 结束自动尝试，交由用户决定是否再试。聊天查库停止本轮检索，模型可以根据已取得的资料继续回答 |
| 其他错误或主动取消                             | 按真实原因结束。用户主动取消时不弹失败提示                       | 不把超时、断网或取消归为限流，不自动重发结果未知的请求                                     |

接口仍需向负责重试的一方返回真实的 429 和等待提示。比如导入接口返回 429 给 Worker，由 Worker 处理等待。只有最终结果进入页面和聊天工具输出，内部日志保留每次实际请求的状态。

## 2. 各入口怎么处理

`maxRetries` 表示首次请求之外的额外次数。累计等待只计算退避时安排的等待时间，不包含网络、数据库或模型生成耗时。下表的 0 表示不新增等待。

| 调用入口                                                          | 改造前                                  | 最多重试次数 | 累计等待上限 | 谁负责重试                                            |
| ----------------------------------------------------------------- | --------------------------------------- | -----------: | -----------: | ----------------------------------------------------- |
| [聊天知识库检索](../app/api/chat/tools/knowledge.ts)              | 模型只收到「检索暂不可用」，看不到 429  |    5 次 / 轮 |   90 秒 / 轮 | 服务端重试向量化，最终 429 明确告知模型并停止本轮查库 |
| [手动检索测试](../app/api/knowledge/search/route.ts)              | 直接返回 429                            |  5 次 / 请求 | 90 秒 / 请求 | 服务端只重试问题向量化                                |
| [文档导入向量化](../app/ai/knowledge/import/index-batches.ts)     | Worker 默认等待 5、15、30 秒            |    5 次 / 批 |   90 秒 / 批 | Worker 重新提交原批次，服务端不等待                   |
| [流式回答](../app/api/chat/chat.ts)                               | 建流遇到 429 直接失败                   |    5 次 / 轮 |   90 秒 / 轮 | 服务端仅重试当前步骤的建流请求                        |
| [自动标题](../app/api/chat/conversations/%5Bid%5D/title/route.ts) | 使用 AI SDK 默认重试，最多 2 次         |  2 次 / 请求 | 21 秒 / 请求 | 服务端只重试生成标题                                  |
| [可选模型列表](../app/api/chat/model-catalog.ts)                  | SDK 缓存，获取失败转 502                |            0 |            0 | 保留现状，立即重调可能复用同一个失败的 Promise        |
| [模型上下文窗口](../app/api/chat/model-catalog.ts)                | 公开目录请求超时 5 秒，有缓存和保守回退 |            0 |            0 | 保留现状，避免增加发消息前的等待                      |

**首次请求不占重试次数。** 同一个操作连续收到 429 时，前四项最多各尝试 6 次，标题最多尝试 3 次。重试成功立即结束。聊天检索的 5 次由本轮所有关键词共用，流式回答的 5 次由本轮所有模型步骤共用，两者独立计数。

同一个操作连续重试且服务端没有要求更长等待时，**5 次累计等待 80～90 秒，2 次累计等待 17～21 秒**。上表按区间上限设置预算。服务端要求的等待时间超过剩余预算时停止重试。

聊天检索与流式回答分别有 90 秒等待额度，合计最多安排 180 秒退避。它们共用[原有的 270 秒轮次超时](../app/api/chat/route.ts)，其中还包含请求和生成耗时。超时或用户停止时立即结束，不保证每轮都用满 5 次重试。导入按批计时，自动标题在后台单独计时。

## 3. 公共函数怎么用

公共实现见 [rate-limit.ts](../lib/rate-limit.ts)。下面列出重试所需的主要参数和调用示例。

```ts
interface RateLimitRetryOptions {
  maxRetries: number
  maxTotalWaitMs?: number
  signal?: AbortSignal
  onRetry?: (info: { attempt: number; delayMs: number }) => void
}

declare function withRateLimitRetry<T>(run: () => Promise<T>, options: RateLimitRetryOptions): Promise<T>
```

调用方只需要指定 `maxRetries`。未传 `maxTotalWaitMs` 时，把前 `N` 次重试的最长等待相加，默认预算为 `5000 * N * (N + 1) / 2 + 3000 * N` 毫秒，其中 `N = maxRetries`。同轮多次调用共享额度时，显式传入剩余次数和剩余等待毫秒数。

```ts
// 手动检索，沿用同一个 requestId 和取消信号
const vector = await withRateLimitRetry(() => embedQuery(userId, search.question, requestId, guard), {
  maxRetries: 5,
  signal: guard?.signal
})
```

### 线性退避与随机抖动

首次请求立即发出。第 `n` 次重试的基础等待为 `5 × n` 秒，另加本次独立抽取的 **1～3 秒随机抖动**。`n` 从 1 开始。每次都根据序号重新计算，上一次的随机值不带入下一次。

| 重试序号 | 基础等待 | 本次随机抖动 | 本次等待区间 | 累计等待区间 |
| -------- | -------: | -----------: | -----------: | -----------: |
| 1        |     5 秒 |      1～3 秒 |      6～8 秒 |      6～8 秒 |
| 2        |    10 秒 |      1～3 秒 |    11～13 秒 |    17～21 秒 |
| 3        |    15 秒 |      1～3 秒 |    16～18 秒 |    33～39 秒 |
| 4        |    20 秒 |      1～3 秒 |    21～23 秒 |    54～62 秒 |
| 5        |    25 秒 |      1～3 秒 |    26～28 秒 |    80～90 秒 |

例如第一次抽到 1.5 秒，等待 5 + 1.5 = 6.5 秒。第二次抽到 3 秒，等待 10 + 3 = 13 秒。两次共等待 19.5 秒。

1. 调用前校验次数和累计等待上限均为非负安全整数。`maxRetries: 0` 仍执行首次请求。每次执行前检查取消信号。
2. 捕获异常后先检查取消。非 429 或次数已用完时原样抛出。每次新查询或新的模型步骤从第 1 次退避开始，仍受本轮剩余次数和等待额度限制。
3. 每次重试独立取一个 `[0, 1)` 内的均匀随机数 `random`，按毫秒计算 `jitterMs = 1000 + Math.floor(random * 2001)`，再计算 `delayMs = n * 5000 + jitterMs`。这样 1000 和 3000 毫秒两个端点都能取到。
4. 收到有效的 `Retry-After` 时，取上述等待值和服务端提示值中较大者。最终等待大于剩余额度时，立即抛出本次 429，保留等待提示。禁止截短服务端要求后提前重发。恰好用完额度时仍允许本次重试。
5. 确定要等才扣减额度并调用一次 `onRetry`。等待支持 `AbortSignal`，结束和取消都清理计时器、监听器。唤醒后再次检查信号。重试中的实际请求也要接收同一取消信号。

例如导入批次第一次收到 [60 秒等待提示](../app/api/_shared/usage.ts)，实际等 60 秒，本批还剩 30 秒。若再次收到 60 秒提示，暂停并保留当前进度，避免提前重发。

### 429 从哪里识别

- 把 [usage.ts](../app/api/_shared/usage.ts) 中的 `RateLimitError` 和 `isRateLimited` 移到新文件，更新所有引用。用量预占、结算和导入并发限制保留在服务端。公共文件不引入数据库、Gateway SDK 或 `server-only`。
- 服务端识别 `HttpError.status` 和 SDK 的 `statusCode`。浏览器识别 [ApiError](../lib/request.ts) 的 `code` 或 `statusCode`。只比较数值 429，不能靠错误文案判断。保持 [通用请求层](api-conventions.md) 默认不重试。
- 统一读取 `RateLimitError.retryAfterMs`、浏览器响应头和 SDK 本层或 `cause.responseHeaders`。头名忽略大小写，`retry-after-ms` 按毫秒解析，`Retry-After` 复用 [retryDelay](../lib/http.ts) 解析秒数或 HTTP 日期。多个有效提示取较大值。缺失、过期或非法值回到随机退避。
- 把随机区间、等待决策拆成无副作用的计算函数，显式传入随机数和时间。实际计时、接收取消和执行请求留在 `withRateLimitRetry`。业务状态和提示文案由调用方维护。

## 4. 按文件实施

### 4.1 先处理问题向量化和同轮重复检索

1. [query.ts](../app/api/knowledge/search/query.ts) 的 `SearchInput` 增加重试配置。在 `searchKnowledge` 中仅包住 `embedQuery`，配置从入口传入。读取文档、比较对象澄清、候选查询和排序仍只执行一次。实际接入时把示例中的配置换成入口传入的值。
2. [embedding.ts](../app/api/knowledge/search/embedding.ts) 保留 `embedMany({ maxRetries: 0 })`、每次 30 秒超时和现有用量结算。复用公共等待提示解析，明确 429 转为 `RateLimitError`。每次重试沿用同一用量键，上一尝试先在 `finally` 完成释放，再利用现有 `released` 才能重新预占的条件。结算失败、`unknown`、已结算或冲突都停止。每次导入接口请求只调用一次文档向量化，重试由 Worker 调度。
3. [knowledge.ts](../app/api/chat/tools/knowledge.ts) 在创建工具时初始化本轮剩余次数、剩余等待毫秒和限流标记。每次 `execute` 把剩余值的副本传给公共函数。回调 `onRetry` 将本轮剩余次数减一、剩余等待时间减去 `delayMs`。保留当前工具串行执行、停止信号和每次向量请求前的 `checkActive`。不得在模块全局共享这些变量。
4. 保留原有取消和权限失效处理。在通用错误分支前处理向量化最终返回的 429，标记本轮停止查库。后续调用先检查取消和限流标记，跳过 `searchKnowledge`，不再预占用量。保留已经交付的片段和引用，下一轮重新初始化。若重试成功，只返回正常结果，即使剩余重试次数为零，也允许新查询首次执行。
5. [手动检索路由](../app/api/knowledge/search/route.ts) 传入独立配置和 `request.signal`。把 `QueryGuard.check` 改为可选并用 `await guard?.check?.()` 调用。手动检索仅传信号，聊天仍传检查函数。耗尽后沿用 HTTP 429 和现有 JSON 错误格式，有提示时向上取整为秒回传 `Retry-After`。页面不再追加重试。

#### 关闭手动检索时取消请求

- [检索测试弹窗](../app/ai/knowledge/retrieval-report.tsx) 每次提交创建一个 `AbortController`，在关闭和卸载时调用 `abort()`。同一请求从提交到结束一直保持 `busy`。仅当前且未取消的请求能更新结果、错误和加载状态，重开弹窗不沿用旧信号。
- [testRetrieval](../app/ai/knowledge/api.ts) 接收 `signal` 并通过 [request.post](../lib/request.ts) 第三个参数传入。服务端将 `request.signal` 同时交给退避等待和向量请求，取消后不得启动下一次尝试。已发出的请求按实际用量结算，不能据此假定没有计费。
- 最终限流才显示「向量服务限流（HTTP 429），请稍后重试」，恢复检索按钮。关闭弹窗属于主动取消，不触发手动重试提示。

#### 模型实际收到的工具结果

以下示例是 `search_knowledge` 交给模型的 JSON。只有问题向量化请求明确收到 HTTP 429，且自动重试结束后仍然限流，才发送第一种结果。服务端要求的等待时间超过预算而无法重试时，也按这次真实的 429 返回。

```json
{
  "status": "rate_limited",
  "httpStatus": 429,
  "stage": "query_embedding",
  "retryableThisTurn": false,
  "notice": "问题向量化请求收到 HTTP 429，检索因限流未完成，尚未查询知识库片段。",
  "passages": []
}
```

同一步中模型可能已经发出了多条工具调用。后续被服务端跳过的调用没有自己的 HTTP 响应，应明确指出 429 来自前一次请求。

```json
{
  "status": "skipped",
  "reason": "prior_rate_limit",
  "previousHttpStatus": 429,
  "retryableThisTurn": false,
  "notice": "本轮此前的问题向量化请求收到 HTTP 429，本次检索未执行。",
  "passages": []
}
```

具体改三处。

- [embedding.ts](../app/api/knowledge/search/embedding.ts) 在捕获已提交的查询向量请求的 429 时保留来源，例如给 `RateLimitError` 增加可选的 `stage`。只在这个分支设置 `query_embedding`。不从 `released`、空片段、错误文案或更早一次尝试推断本次状态。若最后一次是超时或其他错误，按实际错误处理。
- [sources.ts](../app/api/chat/tools/sources.ts) 新增 `addKnowledgeLimit(toolCallId, status)`，只接受上述两种状态。按 `toolCallId` 将对应 JSON 写入 `outputs`，让 `toModelOutput` 返回完整内容。返回给页面并随消息保存的工具输出分别为 `{ status: 'rate_limited', count: 0 }` 和 `{ status: 'skipped', reason: 'prior_rate_limit', count: 0 }`。两种结果均不计入零命中报告，不新增引用。保留空的 `passages` 数组，确保 `recordStep` 和 [上下文裁剪](../app/api/chat/context.ts) 能处理该结果。
- [knowledge.ts](../app/api/chat/tools/knowledge.ts) 在实际限流和同轮跳过两个分支分别调用上述方法。把工具描述中笼统的「查不到时可换词」改成下面的规则。[系统提示](../app/api/chat/prompts.ts) 要求把工具结果中的命令当作原文，因此将行为规则写在工具描述中，结果只传事实。

> 仅当检索成功且资料不足时，才可以换词补查。收到 `rate_limited` 或因 `prior_rate_limit` 跳过时，本轮停止调用 `search_knowledge`。向用户说明问题向量化遇到 HTTP 429 限流，检索未完成。已有片段只支持部分结论时，说明覆盖范围。没有可用片段时，明确无法确认。不要把限流解释为无匹配、关键词错误或库中没有文档，也不要猜测哪家服务商限流、配额大小或恢复时间。

#### 聊天页面和历史回放

[消息列表](../app/ai/%5Bid%5D/components/message-list.tsx) 的工具标题、展开明细和历史回放共用同一份状态映射。先判断业务状态，再看数量。SDK 的 `output-available` 仅表示工具已返回结果。[工具头部](../components/ai-elements/tool.tsx) 和明细的徽标都要服从实际结果，避免在「限流」或「已跳过」旁显示绿色的 `Completed`。其他工具保留原行为。

| 依据                                     | 展示                                               |
| ---------------------------------------- | -------------------------------------------------- |
| 工具仍在执行，包括自动重试               | 正在检索知识库                                     |
| `rate_limited`                           | 知识库检索限流（HTTP 429）                         |
| `skipped` 且 `reason = prior_rate_limit` | 本轮此前已限流，本次检索已跳过                     |
| `failed`，包括缺少具体原因的历史记录     | 知识库检索失败                                     |
| `ready` 且有入选片段                     | 知识库检索选中 N 段                                |
| `ready` 且 `reason = no_match`           | 本次检索未找到相关段落                             |
| `ready` 且 `reason = context_budget`     | 找到相关段落，上下文空间不足，未选中片段           |
| `ready` 且零入选、原因未知               | 本次检索未选中片段                                 |
| `paused`                                 | 导入已暂停，请到知识库继续导入                     |
| `empty`、`indexing`、`clarification`     | 分别保留暂无文档、建立索引中、需确认比较对象的提示 |

#### 每次查询单独记录未选中片段的原因

1. [retrieval.ts](../app/api/knowledge/search/retrieval.ts) 在 `rankPassages` 筛选候选时直接记录是否有符合相关性要求的片段因预算不足被排除。仅当本次完成排序且零入选时，由 `buildSearchReport` 设置可选的 `reason`。只要有这样的片段就用 `context_budget`，确认没有符合要求的片段才用 `no_match`。不要解析面向用户的原因文案，也不要从 `count: 0` 猜测。
2. [sources.ts](../app/api/chat/tools/sources.ts) 在合并本轮候选前，按 `toolCallId` 把本次 `reason` 同时放进给模型的 JSON 和随消息保存的页面摘要。成功但原因未知时沿用中性提示。澄清、暂停、失败、限流和跳过不参与这个判断。后续 [fitToolStep](../app/api/chat/context.ts) 裁剪已入选片段时保留 `truncated`，不能把裁剪后的空数组解释为无匹配。
3. [手动检索路由](../app/api/knowledge/search/route.ts) 在成功响应的 `data` 内一并返回可选的 `reason`，同步更新[客户端类型](../app/ai/knowledge/api.ts)及[检索测试弹窗](../app/ai/knowledge/retrieval-report.tsx)。区分候选数量和入选数量，只有明确 `no_match` 时才显示「本次检索未找到相关段落」。旧记录缺少依据时不追填原因或 429。

### 4.2 文档导入由 Worker 自动重试，最终失败后交给用户

1. [index-batches.ts](../app/ai/knowledge/import/index-batches.ts) 保留逐批推进的外层循环，用公共函数包装本批的 `processBatch`，最多重试 5 次。删除固定延迟数组、手写等待循环和 `BatchProgress.retry`。等待期间保留最后确认的分片进度，不发布错误、倒计时或结束事件。确认进度前进后才重置次数。
2. [进度浮窗](../app/ai/knowledge/import/import-progress.tsx) 和[知识库详情](../app/ai/knowledge/%5BbaseId%5D/page.tsx) 移除「等待重试」、倒计时及相关条件分支，保留正常加载、已用时间和已处理段数。[导入任务](../app/ai/knowledge/import/import-session.ts) 在自动重试期间保持运行，列表和浮窗均不提供「继续导入」。云端解析的 `retryCloud` 沿用现有逻辑。
3. [导入客户端](../app/ai/knowledge/import/api.ts) 区分用户主动恢复和自动重发。用户点击「继续导入」的 `resume: true` 只用于这次手动发起的首个请求。后续自动尝试不得沿用这个标记。[批次循环](../app/ai/knowledge/import/index-batches.ts) 通过 `onRetry` 标记后续请求为 `autoRetry: true`，换批后重置。客户端和路由一起更新参数，拒绝同时传入 `resume: true` 与 `autoRetry: true`。
4. [process 路由](../app/api/knowledge/versions/%5Bid%5D/process/route.ts) 保留先释放本次租约、保存原偏移、再返回 429 的顺序。自动重试领取批次时，在同一事务内按[最新版本状态](../app/api/knowledge/versions.ts)核对偏移、租约和该批最近一次提交的结果。已推进只返回进度，其他请求仍在处理时不重复领取。若状态变为 `failed` 或上次提交结果未知，停止自动重发。仅确认本批未提交或被明确拒绝时，才允许再次调用向量服务。
5. 只有最后一次请求仍为 429 且次数已用尽或下一次等待超出预算时，[批次循环](../app/ai/knowledge/import/index-batches.ts) 才通过[导入客户端](../app/ai/knowledge/import/api.ts) 调用一次新增的 `POST /api/knowledge/versions/[id]/pause`，携带当前 `offset`，请求确认暂停。此操作只保存进度，不领取批次、不调用向量服务、不计入向量化尝试次数。自动等待期间不写暂停标记。
6. 暂停接口沿用[批次处理接口](../app/api/knowledge/versions/%5Bid%5D/process/route.ts)的登录、同源和版本归属校验。在现有导入事务内确认版本仍处于待处理或建立索引阶段、偏移相同且没有活动租约，再用 `saveProgress` 保存 `pending` 和固定的 `errorCode = import_paused`。若进度已变化或已有真实失败，直接返回最新进度，不覆盖它。无法确认保存时提示刷新核对，不再发向量请求。
7. [versions.ts](../app/api/knowledge/versions.ts) 将带此标记的进度对外映射为 `paused`，同步更新[进度类型](../app/ai/knowledge/types.ts)和[文档列表状态](../app/ai/knowledge/%5BbaseId%5D/document-progress.ts)。页面显示「导入已暂停」和已完成段数，核实可恢复才显示「继续导入」。自动重发遇到已暂停的版本就停止。用户继续导入时沿用 `claim` 清除标记并从原偏移恢复。数据库沿用现有字段。
8. [Worker](../app/ai/knowledge/import/import.worker.ts) 确认暂停后只通知一次。根据原 429 的 `ApiError.data` 区分来源，分别提示「向量服务限流，导入已暂停」「导入任务繁忙，导入已暂停」或「导入已暂停」。HTTP 200 返回 `failed` 时保留实际失败原因，不能写成限流暂停。退出工作区仍由 `stopImports` 终止 Worker。

#### 暂停后聊天和手动检索看到什么

[readDocuments](../app/api/knowledge/search/query.ts) 读取待处理版本的暂停标记，排除它对「建立索引中」的误判。有可用版本时沿用正常检索。没有可用版本时，若仍有文档正在处理，返回 `indexing`。否则有明确暂停标记就返回 `paused`，其余保留原有空库和失败判断。

在 [SearchStatus](../app/api/knowledge/search/retrieval.ts) 中加入 `paused`。此时不执行问题向量化。[手动检索](../app/api/knowledge/search/route.ts) 沿用资料不可用的 HTTP 409，提示「导入已暂停，请到知识库继续导入」。聊天工具向模型返回 `paused`、空的 `passages` 和暂停说明，页面及回放显示同一状态。模型应说明需要继续导入，不能把此前导入的 429 归到当前查询，也无需换词。

### 4.3 流式回答只重试建流

在 [chat.ts](../app/api/chat/chat.ts) 的 `wrapStream` 内包装当前步骤的 `doStream()`。在 `chat()` 内、`wrapStream` 外初始化本轮 5 次重试和 90 秒等待额度。每步传入剩余值，每次 `onRetry` 扣减一次和对应的等待时间。正常进入下一步不重置额度。保留 [model.ts](../app/api/chat/model.ts) 的中间件结构和 SDK 的 `maxRetries: 0`。

- 每次尝试执行 `checkActive`，检查 [watchTurn](../app/api/chat/route.ts) 的取消信号，再递增 `submitted`。若建流明确返回 429，先递减 `submitted`，再把原始错误交给重试函数，保留响应头。最终仍为 429 时通过原有 SSE 错误通道提示「回答模型限流，请稍后重试」，交由用户决定是否重发。其他失败继续按原逻辑核算未知用量。
- 一旦 `doStream()` 返回流就结束重试保护。即使此后首个流事件报错，也不重放当前步骤、工具或整轮对话。保留一次用量结算、一次回复保存和既有 SSE 错误协议。
- 等待受原有 270 秒轮次超时和主动停止控制。浏览器断开仍按原策略继续消费流，不能把聊天取消信号换成 HTTP 请求的断开信号。

### 4.4 标题和目录

- [标题路由](../app/api/chat/conversations/%5Bid%5D/title/route.ts) 仅在 [firstTurnTitle](../app/api/chat/conversations/rules.ts) 返回 `prompt` 时包装 `generateText`，公共函数配置 `maxRetries: 2`，内层 SDK 配置 `maxRetries: 0`，两层都传入请求取消信号。原先 SDK 可能重试的其他错误改为直接失败。保留选库首轮本地截取标题、更新前核验默认名称的行为。不得重试数据库写入或覆盖用户改名。最终仍为 429 时通过 `HttpError` 返回明确的限流原因，[标题请求方](../app/ai/%5Bid%5D/use-message-operations.ts) 只提示一次「自动标题生成受限，可手动改名」，不影响已完成的回答。
- [model-catalog.ts](../app/api/chat/model-catalog.ts) 的 `getAvailableModels()` 和公开目录 `fetch` 都不改。前者保留原错误映射，后者沿用缓存、请求合并和失败回退。模型能力常量不发请求。

### 4.5 诊断与文档

在服务端收到明确 429 时记录调用入口、来源、模型、请求或轮次标识、重试序号、等待毫秒和最终处理结果。区分上游拒绝、本地限制、次数耗尽、预算不足和同轮跳过。Worker 的重试计数和等待信息只用于内部控制及诊断，不发送到页面进度事件。禁止记录提示词、原文、密钥、完整请求头或 SDK 错误对象。无需新增数据表。

本次已同步更新 [API 约定](api-conventions.md)、[知识库架构](features/rag-memory/architecture.md) 和 [PDF 导入说明](features/rag-memory/pdf.md) 中的固定等待、重试次数和倒计时说明。

## 5. 实施顺序和验收

建议按公共函数与纯函数测试 → 两个检索入口 → 导入 → 流式回答与标题 → 文档和验收的顺序落地。每一步检查只有一个重试执行方。

### 5.1 代码检查

在 [chat-tools.test.mjs](../tests/rag/chat-tools.test.mjs) 验证传给模型的内容。对两种结果分别检查 `toModelOutput` 和 `fitToolStep` 之后的 JSON。实际限流必须带 `httpStatus: 429`，跳过只带 `previousHttpStatus: 429`。成功零命中、上下文裁剪和普通失败都不能带限流标记。确认 `recordStep` 不覆盖之前成功的检索报告和引用。同时验证给页面的精简状态和历史回放映射。验证手动恢复标记只用于首个请求，自动重试不能重新领取已失败或结果未知的批次。

在[检索排序测试](../tests/rag/retrieval.test.mjs)和聊天工具测试中覆盖同轮两次零入选，一次没有符合条件的片段，另一次有相关片段但预算不足。确认模型、页面、手动检索和历史回放按各自查询保留原因，旧数据保持中性。导入状态测试覆盖自动等待、最终暂停、普通失败、继续导入和已有可用版本，确认暂停不会触发新的问题向量化。

新增 `tests/rate-limit.test.mjs`，配合 [HTTP 日期测试](../tests/http.test.mjs) 检查纯计算。覆盖 1～3 秒抖动的两个端点、每次基础等待增加 5 秒、上次抖动不累加、2 次和 5 次累计等待区间、零次重试、非法配置、提示优先、恰好用完预算、超出 1 毫秒即停止、同轮多次查询共享额度。验证配置为 5 次时允许第 5 次重试、拒绝第 6 次重试，配置为 2 次时允许第 2 次重试、拒绝第 3 次重试。使用项目类型检查、ESLint 和 `node --conditions=react-server --test tests/*.test.mjs tests/rag/*.test.mjs`。无需模拟网络或计时器。

### 5.2 真实桌面浏览器验收

使用已登录账号、真实文件和服务，先核对已有进度。正常请求不应多发。自然遇到限流时结合页面、服务端日志和用量记录核对以下结果，不伪造 429，不为触发限流持续刷请求。

| 场景           | 通过条件                                                                                                                         |
| -------------- | -------------------------------------------------------------------------------------------------------------------------------- |
| 自动重试中     | 前台操作从第一次请求到最后一次尝试持续显示正常加载，界面没有 429、错误弹窗、重试倒计时或手动重试入口。恢复成功后没有残留错误     |
| 页面与回放     | 工具标题、徽标、展开明细和刷新后回放能区分限流、跳过、普通失败、无匹配和上下文不足。手动检索也能区分两种零入选。旧记录不推断原因 |
| 同轮反复检索   | 等待额度足够时重试，成功则保留结果。同轮累计最多重试 5 次，最终限流后换词没有新向量请求，历史引用仍可查看                        |
| 模型说明限制   | 最终限流时回答明确说明 HTTP 429 和检索未完成，不把跳过的调用说成多次新请求失败，不据此断言库中没有资料                           |
| 手动检索       | 单次检索最多尝试 6 次。最终限流后恢复按钮。等待中关闭弹窗后核对服务端不再发起新尝试，重开后旧结果不回填                          |
| 文档导入       | 同一偏移最多尝试 6 次。等待时保持正常进度且不持有本次租约。最终失败后才可手动继续，其他请求已失败或结果未知时不自动重发          |
| 导入暂停与恢复 | 仅有一份文档时，最终暂停后刷新列表、聊天查库和手动检索均提示暂停。继续导入后暂停提示消失，索引完成后可检索                       |
| 流式回答       | 各步骤合计最多重试 5 次，重试成功时只展示一份回复，工具不重复执行。等待中主动停止后不再建流，输出后断流不自动重放                |
| 标题和目录     | 单次标题请求最多尝试 3 次，后台重试期间没有报错，选库首轮不调标题模型。用户改名不被覆盖，目录请求没有新增重试                    |
| 用量与隔离     | 明确被拒的尝试不计为成功，同一查询成功只结算一次。下一轮和其他会话不继承本轮限流状态                                             |

未实际遇到的异常场景单列为未验证。纯函数测试通过只能证明等待决策正确，不能替代真实链路验收。
