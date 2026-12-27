# ai-chat

![Next.js](https://img.shields.io/badge/Next.js-16-black?style=flat-square&logo=next.js)
![TypeScript](https://img.shields.io/badge/TypeScript-7.1-blue?style=flat-square&logo=typescript)
![React](https://img.shields.io/badge/React-19.3-blue?style=flat-square&logo=react)
![License](https://img.shields.io/badge/license-MIT-green?style=flat-square)

**ai-chat** 使用 Next.js 16、React 19、TypeScript 7 和 AI SDK 7 构建，支持流式对话、网络搜索、网页抓取和 GitHub 集成。

## ✨ 主要特性

### 🤖 AI 聊天体验

- **实时流式响应** - 基于 Vercel AI SDK 的流式传输，提供流畅的对话体验
- **对话历史管理** - 完整的对话持久化和历史记录管理
- **智能标题生成** - 自动为对话生成有意义的标题

### 🛠️ 高级工具集成

- **联网工具** - 打开联网开关后，模型可以调用 Keenable 搜索公开网页或读取指定链接，回答中可查看来源
- **GitHub 集成** - 通过 MCP (Model Context Protocol) 实现 GitHub 仓库搜索和代码分析
- **动态工具系统** - 灵活的工具管理系统，支持自动工具选择和使用

### 👤 用户认证与管理

- **Clerk 认证** - 安全的用户认证和会话管理
- **受保护路由** - API 路由的访问控制
- **用户会话** - 完整的用户会话生命周期管理

### 🎨 现代化 UI/UX

- **桌面端布局** - 使用 Tailwind CSS 构建，支持侧栏展开和收起
- **主题切换** - 支持深色/浅色主题切换
- **实时消息渲染** - 流畅的消息展示和更新
- **shadcn/ui 组件** - 使用高质量的可复用 UI 组件

### ⚡ 性能与安全

- **请求优化** - 智能的 API 请求缓存和优化
- **状态管理** - 使用 Zustand 进行高效的客户端状态管理

### 🔧 开发者友好

- **TypeScript** - 完整的类型安全保障
- **Prisma ORM** - 类型安全的数据库操作
- **代码规范** - ESLint 和 Prettier 配置
- **Git Hooks** - 自动化的代码质量检查

## � 界面预览

### 浅色主题

![浅色主题界面预览](public/img/chat-light.png)

### 深色主题

![深色主题界面预览](public/img/chat-dark.png)

## �🚀 技术栈

| 类别         | 技术                       |
| ------------ | -------------------------- |
| **前端框架** | Next.js 16 (App Router)    |
| **UI 框架**  | React 19.3                 |
| **编程语言** | TypeScript 7.1             |
| **样式方案** | Tailwind CSS 4 + shadcn/ui |
| **状态管理** | Zustand                    |
| **AI SDK**   | Vercel AI SDK 7            |
| **用户认证** | Clerk Next.js 7            |
| **数据库**   | PostgreSQL + Prisma ORM 8  |
| **部署平台** | Vercel                     |

## 📋 前置要求

在开始之前，请确保您的开发环境满足以下要求：

- **Node.js** 22.22.1 以上的 22.x、24.11 以上的 24.x 或 26 及以上
- **pnpm** 12（本次验证使用 12.31.0）
- **PostgreSQL** 数据库实例，项目按 PostgreSQL 15 的能力生成 Prisma 契约
- 以下服务的账户：
  - [Clerk](https://clerk.com/) - 用户认证
  - [Vercel](https://vercel.com/) - 部署
  - [GitHub](https://github.com/) - MCP 集成
  - [Keenable](https://docs.keenable.ai/api-reference/search) - 启用联网工具时需要

## 🎯 快速开始

### 1. 克隆项目

```bash
git clone https://github.com/vaebe/ai-chat.git
cd ai-chat
```

### 2. 安装依赖

```bash
pnpm install --frozen-lockfile
```

### 3. 环境配置

复制环境变量模板并填写必要的信息：

```bash
cp .env.example .env
```

需要配置的环境变量：

```env
# 站点配置 - dev 模式下设置
NEXT_PUBLIC_SITE_URL=""

# 数据库配置
DATABASE_URL="postgresql://user:password@host:port/database"

# GitHub MCP 配置
GITHUB_TOKEN="your_github_personal_access_token"

# Vercel AI Gateway 配置
AI_GATEWAY_API_KEY="your_ai_gateway_api_key"

# DeepSeek AI 配置
DEEPSEEK_API_KEY="your_deepseek_api_key"

# Keenable 联网搜索和网页抓取，仅在服务端读取
KEENABLE_API_KEY=""

# Clerk 用户认证服务
NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY="your_clerk_publishable_key"
CLERK_SECRET_KEY="your_clerk_secret_key"
NEXT_PUBLIC_CLERK_SIGN_UP_URL=""
NEXT_PUBLIC_CLERK_SIGN_IN_URL=""
NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL=""
NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL=""
```

### 4. 准备数据库

项目包含 Prisma 8 生成的契约。修改 `prisma/schema.prisma` 后运行以下命令，更新 `prisma/contract.json` 和 `prisma/contract.d.ts`。这个步骤不连接数据库。

```bash
pnpm db:generate
```

首次部署请先按[数据库管理](#-数据库管理)区分已有数据库和空库。生成契约本身不会建表。

### 5. 启动开发服务器

```bash
pnpm run dev
```

访问 [http://localhost:3000](http://localhost:3000) 查看应用。

## 📦 数据库管理

**已有 Prisma 7 数据库**请先核对目标库和备份。按 [Prisma 官方迁移指南](https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql)确认后，运行 `pnpm exec prisma db sign` 校验表结构并写入签名，再运行 `pnpm exec prisma migration plan --name init` 生成基线。对结构一致的旧库，预期只有基线，没有额外表变更。若出现差异，先检查计划。

**全新空库**使用已审核的 Prisma 8 基线运行 `pnpm exec prisma db migrate`。若项目还没有基线，先在本地运行 `pnpm exec prisma migration plan --name init` 并审核建表计划。Prisma 8 使用根目录的 `migrations/`。旧目录 `prisma/migrations/` 仅保留历史。

签名和执行迁移都会写数据库。安装、构建和测试脚本不会自动运行这些命令。

## 联网工具

在 `.env` 填入 `KEENABLE_API_KEY` 并重启服务。新对话和已有对话使用同一个联网开关。关闭时不会向模型提供以下两个工具。

- [`web_search`](https://docs.keenable.ai/api-reference/search) 接收 `query`，最多返回 6 条结果，每条摘要最多 1000 个字符。
- [`web_fetch`](https://docs.keenable.ai/api-reference/fetch-post) 接收 `urls`，一次读取 1 至 20 个公开网页，每页最多返回 8000 个字符。部分失败时仍保留成功页面。

运行 `pnpm test:keenable` 使用模拟响应检查请求和异常处理，无需密钥。更多细节见[依赖升级记录](docs/features/dependency-upgrade/development.md)。

## 🎨 UI 组件管理

添加新的 shadcn/ui 组件：

```bash
npx shadcn@latest add button
```

## 🔧 开发工具

### 测试 MCP 集成

```bash
npx @modelcontextprotocol/inspector node mcp/githubSearch.mjs
```

### 生成网站图标

使用 [RealFaviconGenerator](https://realfavicongenerator.net/) 生成完整的网站图标包。

## 📁 项目结构

```ts
ai-chat/
├── app/                      # Next.js App Router
│   ├── ai/                   # AI 聊天界面
│   │   ├── components/       # AI 相关组件
│   │   ├── hooks/            # 自定义 Hooks
│   │   └── store/            # Zustand 状态管理
│   ├── api/                  # API 路由
│   │   └── chat/             # 聊天 API
│   ├── sign-in/              # 登录页面
│   └── sign-up/              # 注册页面
├── components/               # 共享组件
│   ├── ai-elements/          # AI 元素组件
│   └── ui/                   # shadcn/ui 组件
├── lib/                      # 工具函数
├── prisma/                   # Prisma 配置和迁移
├── public/                   # 静态资源
└── types/                    # TypeScript 类型定义
```

## 🔑 环境变量说明

| 变量名                                            | 说明                         | 必需 |
| ------------------------------------------------- | ---------------------------- | ---- |
| `NEXT_PUBLIC_SITE_URL`                            | 站点 URL（开发模式配置）     | ✅   |
| `DATABASE_URL`                                    | PostgreSQL 数据库连接字符串  | ✅   |
| `GITHUB_TOKEN`                                    | GitHub Personal Access Token | ✅   |
| `AI_GATEWAY_API_KEY`                              | Vercel AI Gateway API 密钥   | ✅   |
| `DEEPSEEK_API_KEY`                                | DeepSeek AI API 密钥         | ✅   |
| `KEENABLE_API_KEY`                                | Keenable 搜索和抓取密钥      | 联网时 |
| `NEXT_PUBLIC_CLERK_PUBLISHABLE_KEY`               | Clerk 前端密钥               | ✅   |
| `CLERK_SECRET_KEY`                                | Clerk 后端密钥               | ✅   |
| `NEXT_PUBLIC_CLERK_SIGN_UP_URL`                   | Clerk 注册页面 URL           | ✅   |
| `NEXT_PUBLIC_CLERK_SIGN_IN_URL`                   | Clerk 登录页面 URL           | ✅   |
| `NEXT_PUBLIC_CLERK_SIGN_UP_FALLBACK_REDIRECT_URL` | Clerk 注册失败重定向 URL     | ✅   |
| `NEXT_PUBLIC_CLERK_SIGN_IN_FALLBACK_REDIRECT_URL` | Clerk 登录失败重定向 URL     | ✅   |

## 🚢 生产部署

### 构建生产版本

```bash
pnpm run build
```

### 部署到 Vercel

1. 将代码推送到 GitHub
2. 在 Vercel 中导入项目
3. 配置环境变量
4. 部署

## 🤝 贡献指南

欢迎贡献！请遵循以下步骤：

1. Fork 本仓库
2. 创建特性分支 (`git checkout -b feature/AmazingFeature`)
3. 提交更改 (`git commit -m 'Add some AmazingFeature'`)
4. 推送到分支 (`git push origin feature/AmazingFeature`)
5. 开启 Pull Request

## 📄 许可证

本项目采用 MIT 许可证 - 详见 [LICENSE](LICENSE) 文件。

## 📞 联系方式

如有问题或建议，请通过以下方式联系：

- 提交 [Issue](https://github.com/vaebe/ai-chat/issues)
- 发起 [Pull Request](https://github.com/vaebe/ai-chat/pulls)

## 🙏 致谢

感谢以下开源项目和服务：

- [Next.js](https://nextjs.org/)
- [Vercel AI SDK](https://sdk.vercel.ai/)
- [shadcn/ui](https://ui.shadcn.com/)
- [Clerk](https://clerk.com/)
- [Prisma](https://www.prisma.io/)
- [DeepSeek](https://www.deepseek.com/)
