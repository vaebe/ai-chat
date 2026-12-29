# ai-chat

ai-chat 是一款面向桌面浏览器的 AI 聊天应用。你可以在对话中发附件、查网页，也可以把常用资料整理成知识库，跨会话提问并核对原文。

![ai-chat 浅色主题](public/img/chat-light.png)

<details>
<summary>查看深色主题</summary>

![ai-chat 深色主题](public/img/chat-dark.png)

</details>

## 主要功能

### 日常对话

选择模型后，回答会逐步显示。你可以在对话中发送图片、PDF 等附件，随时从侧栏继续之前的对话，也可以重命名或删除会话。

### 知识库问答

把 Markdown、TXT、PDF 或 DOCX 导入知识库，也可以直接粘贴文本。每轮最多选择 3 个知识库，适合查阅手册、连续追问或比较不同版本的资料。

[PDF 导入](docs/features/rag-memory/pdf.md)默认由浏览器逐页检查。启用 LlamaParse 后，「自动」只发送需要识别的页面，可能是部分或全部页面。「云端」直接发送整份原件。第三方识别服务可能收费。

例如，导入新旧两版产品手册后，可以让 AI 列出新版调整的导出限制。点击回答中的引用，就能查看原文片段及对应的 PDF 页码或 DOCX 段落。

### 联网工具

开启联网后，可以搜索公开网页、读取指定链接并查看网页来源。结合知识库提问时，你可以逐轮确认要公开搜索的关键词，也可以跳过联网，只查所选资料。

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

站点默认 Key 使用服务端变量 `LLAMA_CLOUD_API_KEY`。如需让用户保存自己的项目 Key，请用 `openssl rand -base64 32` 生成独立的 `LLAMA_KEY_ENCRYPTION_KEY`。所有连接同一数据库的实例都要使用同一份加密密钥。请单独备份，直接更换会导致已保存的 Key 无法读取。

### 启动应用

```bash
pnpm dev
```

打开 [localhost:3000](http://localhost:3000) 登录并开始对话。

## 部署到 Vercel

将仓库导入 Vercel，配置生产环境变量。需要定期清理过期文件和聊天附件时，需设置 `CRON_SECRET` 并定时调用 [维护接口](app/api/knowledge/jobs/route.ts)。

## 许可证

[MIT](LICENSE)
