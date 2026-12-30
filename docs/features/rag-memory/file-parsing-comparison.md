# AI 知识库文件解析选型对比

调研日期 2026-12-28 · 适用项目 ai-chat · 仅比较能用 Node.js / TypeScript 接入的库或托管 API，无需自建 Python 或 Docker 服务。

本文供扩展文件格式时参考。价格和限制按调研当时记录。[本次重构](../../ai-architecture-simplification.md)保留现有解析服务和文件格式，不新增供应商或格式。

## 先选哪几个

**优先保留现有 PDF.js 和 DOCX 解析，用 officeParser 补 PPTX 等格式，用 SheetJS CE 处理需要精确引用的表格，扫描件和复杂版面继续评估已接入的 LlamaParse。** 文本、电子表格和扫描件各有适合的读取方式，用户仍可从同一入口导入。

- **只想维护一家云服务**，先试 LlamaParse。它覆盖新旧 Office、图片、电子书、表格和音频，已有 PDF 任务可以复用。若必须覆盖 EML 和 MSG 邮件，优先比较 Unstructured。
- **侧重国内办公文件**，先试阿里云 Document Mind，尤其是 EPUB、MOBI 和图表。遇到原生 WPS 格式，再用腾讯云的接口对照。
- **以中文扫描书、论文为主**，先用同一批页面比较 LlamaParse 两档和 MinerU。若需要标出识别不确定的文字，再加入 Mistral OCR。未经样本验证，无法给出中文识别率排名。

下文的“本地”指浏览器或自己的 Node.js 服务进程内解析。当前应用仍会存储原件、调用向量服务。仅关闭云端解析，不能保证整条链路都在本机运行。

## 10 个方案横向对比

共 2 个本地库、8 个托管 API。价格以处理 **1,000 页普通 PDF** 为口径，允许分成多份文件，按公开标准价估算，未抵扣免费额度、缓存或折扣。美元和人民币保留原币种。计算、存储、网络、向量化和问答费用另计。链接指向对应的能力说明和计价依据。

| #   | 方案与接入方式                                                                                                                                                | 主要输入与有用的输出                                                                                                                                                                  | 费用参考                                                                                                                                                                                                                                         | 关键限制与适用场景                                                                                                                                                                                               |
| --- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | [LlamaParse v2](https://developers.llamaindex.ai/llamaparse/general/supported_document_types/) · 云 API                                                       | 130 多种格式，含 PDF、DOC/X、PPT/X、XLS/X、CSV、EPUB、图片、音频。[逐页 Markdown 和结构化元素](https://developers.llamaindex.ai/llamaparse/parse/guides/response-format/)方便保留页码 | [按量](https://developers.llamaindex.ai/llamaparse/general/pricing/) Cost-effective 3.75 美元，Agentic 12.50 美元                                                                                                                                | Parse [上限 512 MB，默认最多选取 10,000 页](https://developers.llamaindex.ai/llamaparse/general/limitations/)。本项目已支持 PDF 和 DOCX 的云端识别。适合做通用云端入口                                          |
| 2   | [officeParser](https://github.com/harshankur/officeParser) · Node.js / 浏览器                                                                                 | DOCX、PPTX、XLSX、ODT/ODS/ODP、RTF、HTML、CSV、PDF 等，可读取文档结构树，区分标题、表格、幻灯片等                                                                                     | 本地解析无按页服务费                                                                                                                                                                                                                             | 适合批量增加办公格式。优先读取原生内容，保留现有 PDF 路径。[依赖清单](https://github.com/harshankur/officeParser/blob/master/package.json)含 PDF.js、Tesseract.js，接入前验证打包体积和内存。旧 DOC/PPT 另走云端 |
| 3   | [SheetJS CE](https://docs.sheetjs.com/docs/miscellany/formats/) · Node.js / 浏览器                                                                            | XLS、XLSX、XLSB、CSV、ODS 等，可保留[工作表和单元格范围](https://docs.sheetjs.com/docs/csf/general/)，适合回答“哪个月、哪一行、多少元”                                                | 本地解析无按页服务费，PDF 不适用                                                                                                                                                                                                                 | 表格专用。可以读[公式和已保存的结果](https://docs.sheetjs.com/docs/csf/features/formulae/)，不能假定会自动重算。截图、扫描表格另走 OCR                                                                           |
| 4   | [阿里云 Document Mind 文档解析大模型版](https://help.aliyun.com/zh/document-mind/developer-reference/document-parsing-large-model-version) · 异步 API         | PDF、Word、PPT、Excel、图片、HTML、EPUB、MOBI、音视频等。可返回版面信息和 Markdown，可选公式及图表增强                                                                                | [基础 20 元，增强 40 元](https://help.aliyun.com/zh/document-mind/product-overview/pay-as-you-go)                                                                                                                                                | PDF 等文档最大 150 MB、15,000 页，单张图片 20 MB。完成后 24 小时内取回结果。适合中文办公、电子书和长文档                                                                                                         |
| 5   | [MinerU 精准解析 API](https://mineru.net/doc/docs/) · 异步 API                                                                                                | PDF、图片、DOC/X、PPT/X，另有 HTML 模型。支持表格、公式，返回 Markdown、内容列表和版面 JSON                                                                                           | 未核实统一商用单价。每日 2,000 页最高优先级，超出后优先级降低                                                                                                                                                                                    | 200 MB、600 页。[接口限流](https://mineru.net/doc/docs/limit/)另计。适合做论文和扫描件对照。轻量接口另列 XLS/XLSX，限制为 10 MB、20 页，不能混用规格                                                             |
| 6   | [Mistral OCR 4.1](https://docs.mistral.ai/studio/document-processing) · 云 API                                                                                | PDF、图片、Word、PPT、XLSX、CSV、EPUB 等。逐页 Markdown，可取文字块坐标、置信度和保留合并单元格的 HTML 表格                                                                           | [普通 OCR 4 美元，带注释 5 美元](https://docs.mistral.ai/models/ocr-4-1)                                                                                                                                                                         | [50 MB、PDF 1,000 页、XLSX 100 张工作表](https://docs.mistral.ai/resources/known-limitations)。适合需要高亮原文、提示低置信度的场景                                                                              |
| 7   | [腾讯云多模态解析（文档版）](https://cloud.tencent.com/document/product/1341/138925) · 云 API                                                                 | PDF、Word、PPT、Excel、WPS、图片、MD、TXT。返回阅读顺序、层级和图片，支持 Markdown、JSON、XML                                                                                         | [按量 80 元](https://cloud.tencent.com/document/product/866/17619)                                                                                                                                                                               | 单次最高 150M、300 页。适合 WPS 和中文办公资料，500 页书需分批并还原页码                                                                                                                                         |
| 8   | [Unstructured Pipelines](https://docs.unstructured.io/pipelines/supported-file-types) · 云 API                                                                | PDF、图片、Office、HTML、EML、MSG 等，按文档元素输出正文和元数据。另有音视频策略                                                                                                      | [Balanced 10 美元，Best 15 美元](https://unstructured.io/pricing)                                                                                                                                                                                | [本地文件上传任务](https://docs.unstructured.io/api-reference/workflow/overview)每次最多 10 文件、每个 50 MB。适合邮件和多数据源同步。若只要解析，注意避免重复分块和向量化                                       |
| 9   | [Azure Document Intelligence Layout](https://learn.microsoft.com/en-us/azure/ai-services/document-intelligence/prebuilt/layout?view=doc-intel-4.0.0) · 云 API | PDF、TIFF、图片、DOCX、PPTX、XLSX、HTML。可输出段落、表格、位置与 Markdown                                                                                                            | S0 [微软问答示例约 10 美元](https://learn.microsoft.com/en-au/answers/questions/1512278/whats-the-pricing-for-reading-an-engineering-spec)，当前地区价需在[定价页](https://azure.microsoft.com/en-us/pricing/details/document-intelligence/)核实 | 付费层 500 MB，PDF/TIFF 最多 2,000 页。Office 内嵌图片不提取，XLSX 输入不支持表格分析。适合长 PDF 和已有 Azure 环境                                                                                              |
| 10  | [Google Document AI Layout Parser](https://docs.cloud.google.com/document-ai/docs/layout-parse-chunk) · 云 API                                                | PDF、HTML、DOCX、PPTX、XLSX、XLSM。能按章节和版面生成内容块                                                                                                                           | [首档 10 美元，含初次分块](https://cloud.google.com/products/document-ai/pricing)                                                                                                                                                                | 在线 PDF 20 MB、15 页，批量 PDF 1 GB、500 页。跨页表格可能断开，Excel 多表检测受限。适合已有 Google Cloud 环境、希望按结构分块的项目                                                                             |

## 放到当前项目里怎么选

[上传校验](../../../app/ai/knowledge/import/formats.ts)目前接受 MD、TXT、PDF、DOCX。[DOCX 解析](../../../app/ai/knowledge/import/docx.ts)保留标题和段落，[PDF 接口](../../../app/ai/knowledge/import/pdf.ts)要求页码连续且包含空页。项目对 PDF 限制为 200 MiB、2,000 页、200 万个 Unicode 码点、12,000 段。供应商限额更低时，先按两边较严的限制判断。

| 用户上传的内容                     | 建议处理方式                                                                                                          | 引用应能回到哪里                                               |
| ---------------------------------- | --------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- |
| MD、TXT、普通 DOCX、带文字层的 PDF | 沿用现有读取方式。PDF 自动模式按页检查乱码和未提取的图文                                                              | 标题路径、段落或原始 PDF 页                                    |
| PPTX、ODT、RTF、HTML               | 先用 officeParser 读结构。图片型幻灯片在用户同意后使用云端识别                                                        | 幻灯片序号、章节或段落，备注与正文分开                         |
| XLS、XLSX、CSV                     | 默认按工作表和行范围拆分，每段重复表头及单位。简单预览可先试 officeParser，需要按地址核对时用 SheetJS CE              | 例如“华东销售表 · 4 月 · B12:F18”，并保留原始行号              |
| 扫描 PDF、照片、多栏论文、复杂表格 | 先确认是否允许传原件，再按大小、页数和费用选 LlamaParse 或对照服务。合并单元格优先保留结构化数据                      | 原页码、表格标题、行列关系，必要时保留坐标                     |
| 老版 Office、电子书、WPS、邮件     | DOC/PPT、EPUB 先试 LlamaParse，MOBI 试阿里云，WPS 试腾讯云，EML/MSG 试 Unstructured。仅在确认存在这类需求时增加供应商 | 章节、幻灯片、邮件主题与附件名。没有固定页码的内容避免虚构页码 |

**要区分两个问题。** “这份报表里华东区 4 月的销售额是多少”需要找回对应行和表头。“把全年所有行按区域求和”需要读取完整数据做计算。只检索最相似的几段文字，可能漏掉参与汇总的行。

### 接入时最容易漏掉的三件事

1. **定位信息要跟着文本入库。** [当前分块](../../../app/ai/knowledge/import/split.ts)和[引用查询](../../../app/ai/knowledge/server/citations.ts)主要保留标题、页码、段落。新增工作表、单元格范围和幻灯片编号时，导入、存储、分块、预览、引用都需要能传递这些信息。切换解析器版本后，保留旧版引用对应的原文。
2. **按页判断有局限。** [PDF 自动模式](../../../app/ai/knowledge/import/browser-pdf.ts)保留空白页，只发送浏览器读不全的页面。即使已读出页眉，未提取的扫描正文也可能需要识别。比较不同方案时应核对原页码、空页和实际发送范围，另行检查识别准确率。
3. **费用由供应商管理。** [项目 PDF 说明](./pdf.md)明确不设应用内月上限，[当前云端配置](../../../app/ai/knowledge/import/server/cloud.ts)按密钥启用。批量导入前核对供应商余额、自动充值和账单告警。[提交流程](../../../app/ai/knowledge/import/server/cloud.ts)通过[任务记录](../../../app/ai/knowledge/server/documents.ts)避免在提交结果不明时自动重传，接入其他服务时也应保留这一点。

## 实际要花多少钱

以未命中缓存、无附加选项的 PDF 为例，LlamaParse [按量每千积分 1.25 美元](https://developers.llamaindex.ai/llamaparse/general/pricing/)。当前代码用 `cost_effective` 和 `latest`。按[官方档位建议](https://developers.llamaindex.ai/llamaparse/parse/guides/tiers/)，扫描页、多栏和复杂表格值得对照 Agentic。正式比较应记录实际版本，避免模型更新影响复测。

| 情况                                     | Cost-effective，每页 3 积分 |  Agentic，每页 10 积分 |
| ---------------------------------------- | --------------------------: | ---------------------: |
| 500 页全部送云端                         |    1,500 积分，约 1.88 美元 |  5,000 积分，6.25 美元 |
| 500 页中只提交 50 页，按实际发送页数估算 |      150 积分，约 0.19 美元 | 500 积分，约 0.63 美元 |
| 每月导入 10 万页，其中 20% 需要云解析    |        60,000 积分，75 美元 | 200,000 积分，250 美元 |

同样的 500 页 PDF，若大小符合各自限制，阿里云基础链路约 10 元、增强约 20 元，Mistral OCR 4.1 约 2 美元。腾讯云需至少两批，Google 需批量模式。**一本 120 MB、800 页的书**，按页面和体积初筛，LlamaParse、阿里云和 Azure 付费层可优先试整本，仍要检查项目正文长度、运行内存和超时。

表格和音频要单独计费。LlamaParse 的表格按每张工作表每 20,000 个非空单元格向上取整，至少 1 积分，音频按每分钟 3 积分。[阿里云的页数折算](https://help.aliyun.com/zh/document-mind/product-overview/billing-overview)也因格式而异。LlamaParse [默认保留普通 Parse 源文件、任务和结果 48 小时](https://developers.llamaindex.ai/llamaparse/general/data_retention/)。阿里云的 24 小时是结果查询窗口，不能据此推断文件删除时间。

## 如何用小样本作出决定

建议准备 4 组允许用于测试的文件，每组 4 份。先人工标注每份 3 个问题的正确答案和出处，固定分块、检索和问答配置，仅更换解析方式。

| 样本组                                     | 首轮对照                                         | 优先核对                                                     |
| ------------------------------------------ | ------------------------------------------------ | ------------------------------------------------------------ |
| 中文文字 PDF、双栏论文、扫描书、混合空白页 | PDF.js、LlamaParse 两档、MinerU                  | 页码有无偏移，单双栏阅读顺序，中文数字、公式是否正确         |
| PPTX、带图 DOCX、旧版 PPT、EPUB            | officeParser、LlamaParse、阿里云，按支持范围分组 | 幻灯片和备注是否混在一起，标题、图片文字是否遗漏             |
| 多工作表、合并表头、带公式 XLSX、中文 CSV  | SheetJS CE、officeParser                         | 单位、负号、日期、前导零、空值、缓存公式值与原单元格是否一致 |
| 跨页表格、拍照件、盖章扫描件、图表报告     | LlamaParse、Mistral、阿里云                      | 表头与数值是否串列，能否定位原页，模糊文字会不会被误读       |

每组报告有效样本数、答案及出处同时正确的题数、解析耗时、实际费用、漏页与失败次数。遇到不支持的格式单列，不能把它们算成成功。相同样本若发生漏页、金额错列或引用跳错页，先排查解析、分块和引用各环节，再决定是否换供应商。

本次仅核对项目源码、官方文档和公开报价。未上传原件、未调用付费 API、未做同样本跑分。本文不改变现有导入行为。
