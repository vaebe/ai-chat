# AGENTS.md

1. 本项目只需支持桌面端，无需适配移动端。
2. 当前项目只有一个数据库，开发线上都使用同一个。
3. 这是个人项目，用户授权在功能验收和故障复现时使用真实桌面浏览器、当前账号、实际文件和已配置的真实服务，包括数据库、对象存储、LlamaParse、向量服务和对话模型。按任务需要走完整流程，避免重复扣费。用户当次指定的范围和用量优先。
4. 功能测试只走真实桌面浏览器，禁止模拟任务、替换服务、伪造响应或拦截请求。遇到限流或断线，先核对真实进度，再从原任务继续。无法完成时如实说明卡在哪一步。
5. 仓库仅保留不依赖模拟的纯函数测试和真实检查。反馈时把代码检查和浏览器实测结果分开写清楚。

<!-- BEGIN:nextjs-agent-rules -->

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

<!-- BEGIN:nextjs-agent-upgrade -->

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the `experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining upgrades.

<!-- END:nextjs-agent-upgrade -->
