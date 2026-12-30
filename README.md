# ai-chat

ai-chat 是一款面向桌面浏览器的 AI 聊天应用。你可以在对话中发附件、查网页，也可以把常用资料整理成知识库，跨会话提问并核对原文。

## 当前版本的主要功能

### 日常对话 · 让 AI 帮忙排时间表

假设你要办一场春日换书会，24 位读者，每人带两本书，活动只有 40 分钟。把这些条件告诉 AI，就能得到一份时间表。表格可以直接复制、下载或全屏查看。

![Qwen 根据人数、书本数量和时长生成换书会时间表与开场白](public/img/guide/chat.png)

回复会逐步显示。模型提供公开思考摘要时，摘要会自动展开，正文开始后收起，点击可以回看。没有摘要时只显示当前状态。

可以只发图片、PDF 等附件，也可以带着附件提问。选库前后的[发送限制](app/ai/message-parts.ts)相同，每条消息最多 10 万字、20 个附件，还需符合所选模型的容量和格式要求。聊天附件不会自动入库。你可以从侧栏继续之前的对话，或重命名、删除会话。

### 导入知识库 · 只把读不全的页面交给云端

在「我的知识库」中新建一个库，点击「导入文档」。支持 Markdown、TXT、PDF、DOCX，也可以直接粘贴文本。

以《春日换书会手册》为例，这份 PDF 有 3 页。第 1、3 页有文字层，第 2 页的场次安排是一张图片。选择「自动」后，浏览器提取了两页文字，只将第 2 页交给 LlamaParse 识别。

| 正在识别图片页                                                                          | 已可检索                                                                        |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| ![导入进度显示浏览器已提取两页，云端正在识别一页](public/img/guide/import-progress.png) | ![导入完成，站点消耗三点，共建立六段索引](public/img/guide/import-complete.png) |

导入时可以拖动浮窗，或将它收成胶囊，点击再展开。保持标签页打开，就可以继续聊天。图中示例使用了 **3 点站点额度**，浮窗按文件显示服务返回的实际用量。

#### PDF 解析选项和 LlamaParse 配置

「自动」逐页检查，浏览器能读全时无需云端解析。整份扫描件可能需要识别全部页面。「云端」直接提交整份原件。无论选择哪种方式，原件都会上传至知识库私有存储，正文会分批发送给在线向量模型建立索引。详见 [PDF 导入说明](docs/features/rag-memory/pdf.md)。

![导入 PDF 时选择自动或云端，并确认使用的额度来源](public/img/guide/pdf-import.png)

云端解析默认使用站点额度。也可以从侧栏进入「个人配置」，填入自己的 LlamaCloud 项目 Key，点击「测试并保存」。连接测试只读取项目信息，不提交文档。启用个人 Key 后可查看项目共享额度，额度不足时不会自动切回站点。

![LlamaParse 个人配置中的站点默认、个人 Key 和测试并保存入口](public/img/guide/llamaparse.png)

### 知识库问答 · 点击引用核对原文

文档显示「可用」后，点击「开始提问」。也可以在聊天输入框点击「知识库」，选一个库并确认。点击输入框上方库名旁的 × 即可取消。

> 我报名了春日换书会的下午场，几点到哪里签到？最多能带几本书？

图中回答引用了两段原文。**〔1〕** 指向第 2 页图片里的场次安排，**〔2〕** 指向第 1 页的带书规则。展开「参考资料」可以查看所有引用的文档和页码。

![知识库回答列出签到安排和带书规则，参考资料标出各段原文所在的页码](public/img/guide/knowledge-answer.png)

点击 **〔1〕** 就能核对这个容易混淆的细节。手册写明下午场 **14:20 开始**，凭报名码在二楼青禾厅门口签到，但没有写下午场几点开放签到。「提前十五分钟」只出现在上午场的说明里。

![第 2 页下午场原文，显示活动时间和青禾厅门口的签到要求](public/img/guide/citation.png)

换库后，AI 只能从新选的库查资料。取消后，AI 不再查库。同一会话里，你仍可以讨论之前的问题、回答和附件。比如，查完换书会手册再取消选库，让 AI 把刚才的回答改成通知。

### 联网工具

**联网和选库独立。** 两者都开时，AI 可以直接回答、只查手册、只查网页，或在同一轮多次查两边。实际查库后才有「本轮详情」，没查到也可以继续回答。正文里的引用和网页来源只列最终回答用到的出处。

使用网页工具时，搜索服务会收到模型生成的搜索词或网址，无需逐轮确认。系统提示模型只用公开信息，无法保证自动去除隐私内容。GitHub 工具始终可用，能搜索仓库和代码、查看提交记录、Issue 和 Pull Request。

## 技术栈

- **应用**　Next.js 16、React 19、TypeScript 7、Vercel AI SDK 7
- **界面**　Tailwind CSS、shadcn/ui、Zustand
- **用户与数据**　Clerk、PostgreSQL、Prisma ORM、pgvector、Neon Object Storage

## 本地运行

准备符合 [package.json](package.json) 版本要求的 Node.js 和 pnpm 12，然后安装依赖并复制[环境变量模板](.env.example)。

```bash
git clone https://github.com/vaebe/ai-chat.git
cd ai-chat
pnpm install --frozen-lockfile
cp .env.example .env
```

在 `.env` 中配置站点地址、Clerk、数据库和模型服务。联网搜索使用 Keenable，聊天附件和知识库文件使用 [Neon 对象存储](neon.ts)。

### 📦 数据库管理

会话和消息保存在 PostgreSQL 中。首次运行前，按 [Prisma 数据模型](prisma/schema.prisma) 准备数据库。已有数据库请先备份并核对迁移基线。

### 启用知识库

知识库默认开启，需要支持 pgvector 的 PostgreSQL。新数据库在同一事务中依次执行 [knowledge.sql](prisma/knowledge.sql) 和 [rag-chat.sql](prisma/rag-chat.sql)，再用 [llamaparse.sql](prisma/llamaparse.sql) 创建个人配置表。已有库按实际缺失的字段和表核对[云解析配置](docs/features/rag-memory/pdf.md#启用与部署)。

**共享数据库已完成单库切换。** [chat-single-base.sql](prisma/chat-single-base.sql) 只用于旧版的一次性切换。它要求事务内旧聊天六表已清空，移除旧模式字段和约束，并将选库关联表主键改成 `conversationId`。脚本不清表、不删附件，日常升级无需重跑。详见[切换记录](.scratch/chat-knowledge/cutover.md)。

站点默认 Key 使用服务端变量 `LLAMA_CLOUD_API_KEY`。用户也可以在「个人配置」中填写自己的 LlamaCloud 项目 Key。

### 启动应用

```bash
pnpm dev
```

打开 [localhost:3000](http://localhost:3000) 登录并开始对话。

## 开发与测试

从[聊天入口](app/api/chat/route.ts)可以跟到[模型作答](app/api/chat/chat.ts)和[回复保存](app/api/chat/turns.ts)。页面请求见[接口约定](docs/api-conventions.md)和[接口对照表](docs/ai-architecture-simplification.md#endpoints)。

想了解文档如何分片、检索和引用，可以从[知识库架构](docs/features/rag-memory/architecture.md)开始。扩展文件格式时可以参考[解析方案对比](docs/features/rag-memory/file-parsing-comparison.md)。

功能验收只用真实桌面浏览器、已登录账号、实际文件和已配置的真实服务。禁止模拟任务、替换服务、拦截请求或伪造响应。开发和线上共用数据库，导入和对话会写入数据，也可能产生费用。

以下命令检查本地函数、文件解析、类型和代码风格。文中截图用于举例，本次重构的实测结果见[验收记录](.scratch/chat-knowledge/acceptance.md)。

```bash
pnpm test:rag
node --conditions=react-server --test tests/*.test.mjs
pnpm typecheck
pnpm lint
```

## 部署到 Vercel

将仓库导入 Vercel，在项目的 **Settings → Environment Variables** 中为 **Production** 配置[环境变量](.env.example)。

- `DATABASE_URL` 使用 Neon 提供的连接串。将其中的 `sslmode=require` 改为 `sslmode=verify-full`，保留其他参数，确保校验证书和主机名。
- `CRON_SECRET` 用于定时清理。运行 `openssl rand -hex 32`，只把生成的字符串填入 Value。Vercel 会自动添加 `Bearer` 前缀。缺少密钥或密钥不匹配时，[维护接口](app/api/knowledge/jobs/route.ts)返回 401。

保存后重新部署到生产环境。[定时任务](vercel.json)每天在北京时间凌晨 4 点（UTC 20:00）调用一次 `GET /api/knowledge/jobs`，清理过期文档版本、临时文件、无引用的聊天附件和过期取消标记。Hobby 套餐可能在该小时内任意时刻触发。

## 许可证

[MIT](LICENSE)
