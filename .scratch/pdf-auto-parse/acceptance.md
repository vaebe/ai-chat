# PDF 自动识别验收记录

本地集成分支 `codex/pdf-auto-parse`，起点 `46a2f7b`，验收版本 `c267d13`。见[规格](./spec.md)和[导入说明](../../docs/features/rag-memory/pdf.md)。

**验收结论**　默认「自动」逐页判断。300 页样本仅向模拟解析服务提交一次，发出的 PDF 只有原第 12、203 页。选择「云端」直接发送整份原件。两种模式都保留知识库私有存储的原件，建索引时仍会把正文发送给向量模型。

## 2026-12-29 真实浏览器与 LlamaParse

用户追加授权后，在开发和线上共用的 PostgreSQL 中新增了 `public.document_version."pdfSelection" jsonb` 和 `public.document_pdf.recognized text[]`。事务提交后和验收结束时各检查一次，两个字段都可为空且没有默认值。只执行了 [knowledge.sql](../../prisma/knowledge.sql) 中的两条增列语句。

使用已登录的桌面浏览器和独立测试库。首次在原有 `localhost:3000` 实例提交纯文字 PDF，浏览器直传成功，临时对象与样本摘要相符，服务端完成接口报「原件保存失败」。这次没有请求解析服务。原实例保持运行，未查明该次保存失败的根因。后续在同一提交的临时 Next.js 实例 `localhost:3187` 上沿用本机代理，连接真实登录、存储、共享数据库、向量服务和 LlamaParse。三个文档都显示已可检索。临时实例已关闭。

在测试实例发送前核对实际 PDF、允许的样本和页数，每种需要云端的样本只允许提交一次。请求和响应均未模拟。共提交两次，合计 3 页，两个任务都返回 `COMPLETED`，每页均标记成功。提交档位为 `cost_effective`，按[官方基础费率](https://developers.llamaindex.ai/llamaparse/general/pricing/)每页 3 积分估算共 9 积分，未核对实际账单。

| 样本 | 实际送给 LlamaParse | 导入与预览结果 |
| --- | --- | --- |
| 自动，纯文字 1 页 | 0 页 | 1 个分片，浏览器正文保留，数据库无识别提交记录。 |
| 自动，图文、纯文字、扫描表格各 1 页 | 1 份 2 页 PDF，原第 1、3 页 | 进度显示 2 / 3。原件 78,366 字节，外发 37,493 字节。发出文件的文字层不含中间页标记。合并后仍为 3 页，共 4 个分片。 |
| 云端，纯文字 1 页 | 1 页 | 实际发出文件与 670 字节的原件摘要一致。返回编号 CLOUD MAPLE 9318，形成 1 个分片。 |

**识别局限**　混合 PDF 第 1 页返回了图片中的 GREEN COMET 和编号 58462，但未返回图片上方的可读文字 `Product summary with a scanned reference card.`。按确认的整页取值规则，预览里也没有这句话。没有补写、重试或换服务。第 2 页完整保留本地文字 BLUE HARBOR 7605。第 3 页识别出表格中的 367 和 249。真实检索 `SILVER PINE Red apples` 后，前两条结果均指向原第 3 页，从表格分片点击「定位原文」后高亮正确。没有调用聊天模型。

[第 1 页](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/live/page-1.png) · [第 2 页](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/live/page-2.png) · [第 3 页](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/live/page-3.png) · [检索结果](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/live/search.png) · [原文高亮](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/live/located.png) · [解析请求记录](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/live/llamaparse.ndjson) · [清理前的测试结果](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/live/results.json)

**清理**　浏览器确认测试库包含 3 份文档、0 个关联对话后删除。仅处理该库 4 个已删除版本，包括首次失败的版本。逐项核实原件和临时对象已移除，数据库保留软删除记录，正文、识别暂存和 6 个向量分片均已清理。[字段和清理复核](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/live/verified.json)。未核验第三方服务内部留存。

## 先前的隔离浏览器验收

使用桌面 Chrome 159.0.8154.113 无头模式，视口 1440 × 1024。隔离页面挂载实际导入弹窗、后台 Worker、PDF.js、通知、来源组件和预览。调用项目上传、识别、分片、批处理与引用路由，使用真实的搜索和预览 SQL。数据库为带 pgvector 的内存 PGlite。模拟了登录、对象存储、向量、聊天消息和云端解析响应。云端解析在服务端插件发起请求处截获，解析实际提交的 PDF。测试服务未加载真实密钥，未匹配的外部请求无法发出。另以生产构建生成的 Worker 脚本在隔离页面复测。

| 场景 | 观察结果 |
| --- | --- |
| 新建、替换和切换格式 | PDF 只有「自动」「云端」，默认「自动」。换选 PDF 恢复默认，DOCX 恢复浏览器提取，TXT、Markdown、粘贴文本不显示 PDF 选项。 |
| 纯文字、主动云端、纯扫描 | 纯文字自动模式零次提交。相同内容选云端及全扫描自动模式分别提交一次完整两页原件，通知显示 2 / 2。 |
| 300 页混排 | 通知显示 2 / 300。提交的第 1 页有原第 12 页文字和图片，第 2 页有原第 203 页扫描图。合并后 300 页、299 段，第 47 页仍为空白，第 300 页可读。 |
| 检索和聊天引用 | 用模拟结果中的两个唯一关键词检索，打开原文预览并检查高亮。以入选片段创建测试消息，点击「参考资料」，引用接口和侧栏显示原第 12、203 页和对应文字。 |
| 三页 OCR | 第 1 页底图与文字行对应，留在本地。第 2 页有额外代码截图，第 3 页只读出页码。发出的 PDF 只有后两页。 |
| 云端不可用 | 云端选项禁用时，纯文字仍能导入。混合文档列出第 12、203 页及原因，未新增版本或调用解析。模拟额度不足时替换失败，旧版表格关键词仍可检索。 |
| 空内容 | 空白文档零次识别。识别页明确返回空串时，若其他页有正文则保留空页并发布。合并后全文为空时停止，版本结束且不可检索。 |
| 连续替换 | 在同一文档上依次替换为扫描件、主动云端的文字件、混排件和本地文字件，均成功。 |

[导入弹窗](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/dialog.png) · [识别进度](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/progress.png) · [来源原页](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/citation.png) · [未配置提示](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/disabled.png)

复测时额外放入纯色插页、只有分隔线的插页、共享图案和图形软蒙版、最后只剩页脚的 PDF，以及云端返回全空文字的 DOCX。前两种插页留空。两种无法安全分离的文件在提交前停止。最后两种会结束失败版本，旧版仍可查，再次替换成功。

## 离线检查

- `pnpm test:rag` 通过 215 项。`node --test tests/*.test.mjs` 通过 8 项。通过类型检查、变更文件 ESLint 和 `git diff --check`。
- 通过真实上传申请路由检查 2,000 页文档，分别选中 1,000 个奇数页和第 2 至 2,000 页。逐页核对模拟服务实际收到的图像和顺序。验证 16 KiB 边界、非法页码、摘要、重复请求、版本冲突、并发重放、缺页、跨页与内容篡改。
- 先在旧结构中建立本地、云端两种历史版本及一条聊天引用，在 PGlite 连续执行两遍新版 SQL。验证旧版空白页、末页预览、历史引用、范围复用、切换与冲突、暂存清理和原页边界。模拟原件复制错误后用同一请求重试，复用已确认结果，识别只提交一次。模拟额度不足后原请求不能重启收费任务，新请求可继续。
- 隔离目录按锁文件安装，使用占位环境变量通过 Next.js 生产构建。核实识别路由打包跟踪包含 QPDF JS、WASM 和 PDF.js Worker。另在临时构建探针中调用编译后的抽页逻辑，300 页输入得到 2 页且保留图文。探针未加入项目。最后一笔提交只将校验代码换行，构建及桌面验收使用 `8801966` 的代码。

最终工作区 `c267d13` 的知识库测试再次通过 215 项，未跳过用例。[完整测试日志](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/verification/root-all.log) · [桌面主流程](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/verification/production-final.log) · [审核复测](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/verification/edges-final.log) · [旧版与重试](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/verification/legacy.log) · [生产构建](/Users/vae/.codex/visualizations/2026/12/29/01a2bfcb-b8aa-7191-8c91-7bec20cda49c/verification/build-accepted.log)

## 隔离测试的范围和限制

- 隔离阶段只在 PGlite 运行升级。后续已按追加授权在共享库执行，见上方真实验收。
- 对版面做启发式判断，无法校验 OCR 每个字的准确性。复杂或无法确认的页面可能送识别。抽页失败时不扩大外发范围。
- 300 页和 2,000 页样本仅经过隔离测试。未核实生产站点表现、实际计费或大文档在线识别耗时。未推送或部署。

## Standards

两名审核者分别从项目约定和规格审核了 `46a2f7b..139d79f`。以下文件位置以该次审核为准。后续修复集中在 `139d79f..c267d13`。

**与项目约定冲突的 3 项**

1. `import/server/cloud.ts:76,194` 和 `import/import-file.ts:108–113` 把 PDF 的阶段性空结果规则扩大到 DOCX。全空 DOCX 替换没有记录失败，违反 [development.md](../../docs/features/rag-memory/development.md) 第 104、107 行。已恢复服务端的 DOCX 全文校验。
2. `server/documents.ts:97–98` 及 `import/server/imports.ts:176–179` 在复制原件失败后删除已确认识别结果，同一请求重试却误报提交不明，违反开发说明第 104 行的补传约定。存储暂时失败后可在同一版本重用已确认结果。对已终止且没有可复用结果的任务，原请求不会再次获得上传授权。
3. `import/browser-pdf.ts:93–100` 和 `import/pdf-layout.ts:120–122` 在没有文字时只认白纸，违反 [pdf.md](../../docs/features/rag-memory/pdf.md) 第 18 行的装饰规则。已补纯背景、仅分隔线的对照。

**4 项可维护性建议**　审核将这些归为判断性意见。
- `import/import-file.ts:86` 从中文报错判断是否未配置（Primitive Obsession）。改为仅 PDF 未配置云端时使用固定的 HTTP 424 状态，Worker 不再匹配文案。
- `[baseId]/import-dialog.tsx:39`、`import/import-file.ts:108`、`import/server/imports.ts:158,267` 多处判断扩展名（Repeated Switches / Shotgun Surgery）。现在由格式注册表声明是否支持选页。
- `import/pdf.ts:25,44` 两个分页校验函数用途不清（Mysterious Name）。已标明合并前可全空、合并后须有正文的区别。
- `tests/rag/worker-import.test.mjs:383,444`、`tests/rag/pdf-uploads.test.mjs:50`、`tests/rag/route.test.mjs:345` 有相似的上传与轮询模拟（Duplicated Code）。Worker 正常流程共用提交拦截和轮询响应。路由和复用测试保留各自对接收文件和任务的检查。


## Spec

1. **P1**　[规格](./spec.md)第 88 行要求排除无关内容和附件。原 `import/server/cloud.ts:117–138` 输出的共享图案或图形软蒙版里仍能找到未选择页的水印。原 `tests/rag/worker-import.test.mjs:586,671–674` 搜索压缩字节无法证明标记已排除。现在检查 QPDF 的对象字典，发现无法确认安全的图案或图形软蒙版会在外发前停止。正常图片的透明通道保留。测试会解压内容核验标记。
2. **P2**　规格第 66 行要求无独立内容的装饰留在本地。单一纯色背景、单条分隔线插页均应保留原位，不产生识别请求。Chrome 复测已通过。
3. **P2**　规格第 91 行和任务 02 第 13 行要求没有可索引内容时停止并清理。原 `import/import-file.ts:108–113` 只检查去除空格后的文本。仅剩页脚被分片器过滤后会锁住版本。现在根据实际分片结果通知服务端结束本次上传，区分无正文、字数、分片数量与大小限制。
4. **P2**　规格第 126 行保留 DOCX 规则。原实现让全空的 DOCX 版本停在上传中。已恢复整份无正文时报错，验证旧版仍可检索且允许再次替换。

审查共发现 Standards 3 项约定冲突、4 项建议，影响最大的是已识别版本补传失败。Spec 有 4 项发现，其中最严重的是共享资源外发。
