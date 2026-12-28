# 依赖升级与 Keenable 接入

本次升级在 `chore/upgrade-dependencies` 分支完成。核对了 [npm 官方仓库](https://registry.npmjs.org/) 的稳定版本、配套依赖和运行环境要求，并在上游允许的版本范围内更新了间接依赖。用户确认迁移 Prisma 8 的代码，真实数据库操作另行确认。联网搜索从 Exa 切换到 Keenable。

## 主要变化

| 模块     | 版本和依据                                                                                                                                                                                                                                       | 项目中的处理                                                                                                                                 |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------- |
| 应用框架 | [Next.js 16.5.3](https://github.com/vercel/next.js/releases/tag/v16.5.3)、[React 19.3.1](https://github.com/facebook/react/releases/tag/v19.3.1)                                                                                                 | 保留 App Router、Turbopack 和 React Compiler，主题开关在浏览器接管后显示。                                                                   |
| 聊天     | [AI SDK 6 到 7](https://ai-sdk.dev/docs/migration-guides/migration-guide-7-0)，本次使用 7.1.20                                                                                                                                                   | 使用独立的 UI 消息流转换和响应函数。仅服务端提示词进入系统指令，历史与请求中的 system 文本按普通用户内容传入。流中途失败时保留已生成的内容。 |
| 登录     | [Clerk Core 3](https://clerk.com/docs/guides/development/upgrading/upgrade-guides/core-3)，Next.js SDK 7.15.3                                                                                                                                    | 将主题和样式迁至 `@clerk/ui`，保留现有登录、注册入口和路由保护。                                                                             |
| 数据库   | [Prisma 7 到 8 的 PostgreSQL 指南](https://www.prisma.io/docs/guides/upgrade-prisma-orm/postgresql)，CLI 和 ORM 8.0.1                                                                                                                            | 复用原有表、字段和时间类型。对话改名、删除和标题操作按当前用户过滤。软删除对话与更新关联消息在同一事务执行。                                 |
| 开发工具 | [Next.js 的 TypeScript 7 配置](https://nextjs.org/docs/app/api-reference/config/eslint#with-typescript-7)                                                                                                                                        | `tsc` 运行 7.1.2。ESLint 通过 npm 别名读取 TypeScript 6 的 JavaScript API。使用 Next.js 原生扁平配置，移除旧的 FlatCompat。                  |
| UI       | [Lucide 1](https://lucide.dev/guide/react/migration)、[Motion 15](https://motion.dev/docs/react-upgrade-guide)、[Shiki 4](https://shiki.style/blog/v4)、[Streamdown 2.8.4](https://github.com/vercel/streamdown/releases/tag/streamdown%402.8.4) | 调整动画组件、推理内容和输入框，保留 Markdown、附件与语音输入的使用方式。                                                                    |

项目原有 69 个直接依赖，9 个已是当前版本，另有 5 个旧包被迁移或移除。新清单共 72 个直接依赖，包含 Prisma 8 所需的平台包和 TypeScript 兼容包。版本以 `pnpm-lock.yaml` 为准。保留 [pnpm 默认的 24 小时发布等待期](https://pnpm.io/settings/dependency-resolution#minimumreleaseage)，查询时有 18 个 AI SDK 和 Radix 包的新补丁仍在等待期内。

## 联网工具

在 [工具管理器](../../../app/api/chat/tools/tool-manager.ts) 中，`enableWebSearch` 同时控制两个 [Keenable 工具](../../../app/api/chat/tools/keenable.ts)。关闭时不向模型注册它们。打开后由模型按需选择，使用服务端 `KEENABLE_API_KEY` 作为 `X-API-Key`，无需在前端填写。

| 用户操作                   | 调用与结果                                                                                                                                                             |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 询问需要查资料的问题       | `web_search` 调用 [POST /v1/search](https://docs.keenable.ai/api-reference/search)，保留标题、网址、摘要和日期。                                                       |
| 要求阅读指定链接或查看原文 | `web_fetch` 调用 [POST /v1/fetch](https://docs.keenable.ai/api-reference/fetch-post)，网址先去重，单页上限 8000 字符。部分页面失败时，工具同时返回可读正文和失败原因。 |
| 查看来源或重新打开对话     | 从消息里的工具结果读取来源，兼容旧数组和新的 `results` 对象。相同网址仅展示一次，失败项不作为来源。                                                                    |
| 密钥缺失或服务异常         | 缺少密钥时工具直接返回错误，不发出请求。HTTP 错误仅提供状态码。响应中的账户和计费字段不传给模型。                                                                      |

## 交付边界

- 数据库契约由 `pnpm db:generate` 在本地生成。原来的 SQL 迁移历史保留，尚未接管真实数据库。签名、基线和迁移的顺序见 [README](../../../README.md#-数据库管理)。
- 统一验收包括冻结安装、契约再生成、类型检查、ESLint、[Keenable 模拟用例](../../../tests/keenable.test.mjs)和生产构建。离线模拟可以检查流式输出、工具调用和生成的 SQL，真实登录、付费服务、浏览器交互与数据库仍需独立联调。
- Next.js 已支持 ESLint 10，三个间接插件 `eslint-plugin-import`、`eslint-plugin-react` 和 `eslint-plugin-jsx-a11y` 的支持范围仍只声明到 9。保留 pnpm 的提示。
- 审计剩余告警来自开发依赖 `prisma → @prisma/compute-sdk → @vercel/nft → @mapbox/node-pre-gyp → tar@7.5.24`。[tar 8](https://github.com/isaacs/node-tar/releases/tag/v8.0.0) 移除了上游仍使用的回调和 Node 流接口，暂不强制跨主版本覆盖。
