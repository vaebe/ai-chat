# ai-chat

ai-chat 是一款面向桌面浏览器的 AI 聊天应用。你可以在对话中发附件、查网页，也可以把常用资料整理成知识库，跨会话提问并核对原文。

## 当前版本的主要功能

### 日常对话 · 让 AI 帮忙排时间表

假设你要办一场春日换书会，24 位读者，每人带两本书，活动只有 40 分钟。把这些条件告诉 AI，就能得到一份时间表。表格可以直接复制、下载或全屏查看。

![Qwen 根据人数、书本数量和时长生成换书会时间表与开场白](public/img/guide/chat.png)

回复会逐步显示。模型提供公开思考摘要时，摘要会自动展开，正文开始后收起，点击可以回看。没有摘要时只显示当前状态。

你也可以发送图片、PDF 等附件，从侧栏继续之前的对话，或重命名、删除会话。

### 导入知识库 · 只把读不全的页面交给云端

在「我的知识库」中新建一个库，点击「导入文档」。支持 Markdown、TXT、PDF、DOCX，也可以直接粘贴文本。

以《春日换书会手册》为例，这份 PDF 有 3 页。第 1、3 页有文字层，第 2 页的场次安排是一张图片。选择「自动」后，浏览器提取了两页文字，只将第 2 页交给 LlamaParse 识别。

| 正在识别图片页                                                                          | 已可检索                                                                        |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------- |
| ![导入进度显示浏览器已提取两页，云端正在识别一页](public/img/guide/import-progress.png) | ![导入完成，站点消耗三点，共建立六段索引](public/img/guide/import-complete.png) |

导入时可以拖动浮窗，或将它收成胶囊，点击再展开。保持标签页打开，就可以继续聊天。本次云端解析使用了 **3 点站点额度**，浮窗按文件显示服务返回的实际用量。

#### PDF 解析选项和 LlamaParse 配置

「自动」逐页检查，浏览器能读全时无需云端解析。整份扫描件可能需要识别全部页面。「云端」直接提交整份原件。无论选择哪种方式，原件都会上传至知识库私有存储，正文会分批发送给在线向量模型建立索引。详见 [PDF 导入说明](docs/features/rag-memory/pdf.md)。

![导入 PDF 时选择自动或云端，并确认使用的额度来源](public/img/guide/pdf-import.png)

云端解析默认使用站点额度。也可以从侧栏进入「个人配置」，填入自己的 LlamaCloud 项目 Key，点击「测试并保存」。连接测试只读取项目信息，不提交文档。启用个人 Key 后可查看项目共享额度，额度不足时不会自动切回站点。

![LlamaParse 个人配置中的站点默认、个人 Key 和测试并保存入口](public/img/guide/llamaparse.png)

### 知识库问答 · 点击引用核对原文

文档显示「可用」后，点击「开始提问」。也可以在聊天输入框点击「知识库」，选择要查的资料。

> 我报名了春日换书会的下午场，几点到哪里签到？最多能带几本书？

回答同时引用了两种来源。**〔1〕** 指向第 2 页图片里的场次安排，**〔2〕** 指向第 1 页的带书规则。展开「参考资料」可以查看所有引用的文档和页码。

![知识库回答列出签到安排和带书规则，参考资料标出各段原文所在的页码](public/img/guide/knowledge-answer.png)

点击 **〔1〕** 就能核对这个容易混淆的细节。手册写明下午场 **14:20 开始**，凭报名码在二楼青禾厅门口签到，但没有写下午场几点开放签到。「提前十五分钟」只出现在上午场的说明里。

![第 2 页下午场原文，显示活动时间和青禾厅门口的签到要求](public/img/guide/citation.png)

### 联网工具

开启联网后，可以搜索公开网页、读取指定链接并查看网页来源。当前版本在选库并联网时会弹出搜索词确认框。只填写可公开的关键词，或跳过这次联网。

普通对话还支持搜索 GitHub 仓库和代码，查看提交记录、Issue 和 Pull Request。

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

知识库默认开启。使用支持 pgvector 的 PostgreSQL，在同一事务中依次执行 [knowledge.sql](prisma/knowledge.sql) 和 [rag-chat.sql](prisma/rag-chat.sql)。

已有知识库本次升级也要重新执行 `prisma/knowledge.sql`，给 `document_version` 添加 `cloudSource`、`cloudKeyHash`，给 `document_pdf` 添加 `credits`。新库和已有库都要接着执行 [llamaparse.sql](prisma/llamaparse.sql) 创建个人配置表。

站点默认 Key 使用服务端变量 `LLAMA_CLOUD_API_KEY`。用户也可以在「个人配置」中填写自己的 LlamaCloud 项目 Key。

### 启动应用

```bash
pnpm dev
```

打开 [localhost:3000](http://localhost:3000) 登录并开始对话。

## 开发与测试

对话与知识库的后续开发以[重构清单](docs/ai-architecture-simplification.md)为准。计划让用户最多选一个库，独立控制联网，由 AI 决定是否调用工具。这些改动尚未实施。

想了解文档如何分片、检索和引用，可以从[知识库架构](docs/features/rag-memory/architecture.md)开始。扩展文件格式时可以参考[解析方案对比](docs/features/rag-memory/file-parsing-comparison.md)。

功能验收只用真实桌面浏览器、已登录账号、实际文件和已配置的真实服务。禁止模拟任务、替换服务、拦截请求或伪造响应。开发和线上共用数据库，导入和对话会写入数据，也可能产生费用。

以下命令检查本地函数、文件解析、类型和代码风格。检查结果与浏览器实测结果分开记录。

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
