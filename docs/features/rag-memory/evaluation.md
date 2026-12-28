# Gemini Embedding 001 中文检索对比

**建议 ai-chat 第一版先试 768 维。** 同一批短文本上，增加到 1536 维没有多找回一条必需证据。按 [pgvector 的单精度向量存储公式](https://github.com/pgvector/pgvector#vector-type)，每条分别约占 3,080 和 6,152 字节。向量本身可以省近一半空间，原件、元数据和索引另算。两个维度的输入 token 用量相同。

## 实测结果

使用项目已有的 AI SDK 和 Vercel AI Gateway 调用 [Gemini Embedding 001](https://vercel.com/ai-gateway/models/google/gemini-embedding-001)。42 段自编的简体中文产品手册片段，30 道题。两组只改变输出维度，未发送用户文件或聊天内容。结果基于本次调用，未对模型输出做人工调序。

| 指标                               |      768 维 |     1536 维 |
| ---------------------------------- | ----------: | ----------: |
| 单一出处的问题，正确片段排第一     |     17 / 18 |     17 / 18 |
| 需要两份资料的问题，前五段找齐双方 |       6 / 6 |       6 / 6 |
| 有答案的问题，前三段找齐依据       |     24 / 24 |     24 / 24 |
| 有答案的问题，前五段找齐依据       |     24 / 24 |     24 / 24 |
| 无答案题中最高的首位相似度         |      0.7292 |      0.7193 |
| 有答案题中最低的首位相似度         |      0.6711 |      0.6618 |
| 文档与问题输入 token               | 1,077 + 431 | 1,077 + 431 |
| 按输入量估算的额度消耗             |  $0.0002262 |  $0.0002262 |

两组成功请求共 10 批，合计 3,016 个输入 token。按当时[网关标价](https://vercel.com/ai-gateway/models/google/gemini-embedding-001)每百万输入 token 0.15 美元估算，合计约 **0.0004524 美元额度**。未充值。额度接口能核对余额，未区分赠送和购买额度，以上为用量估算，未核对最终账单。

## 两个直接影响产品的发现

1. **检索到相关内容，还要检查原文能否回答问题。** 问“能把会话回收站的清理时间改成六十天吗？”时，第一名只写了七天后清除和管理员能提前清空。768 维给出 0.7292。另一个有答案的问题“更新手册没成功，同事现在能查到哪个版本？”首位仅 0.6711，正确出处排第二。用一个分数门槛无法把这两题分开。回答应区分“手册写明七天”和“手册未说明能否更改”，不能由默认值推断可配置性。
2. **有余额也会限流。** 第一组连续完成五批，第二组开始时收到 HTTP 429。冷却后仅补跑 1536 维，分批间隔约 13 秒，五批完成。这个间隔仅为实验设置。一次限流不足以推断固定的每分钟请求上限。导入进度应按批保存，限制全站并发，给在线问题留出机会。详见[网关限流说明](https://vercel.com/docs/ai-gateway/rate-limits)。

## 复核方法与边界

- [题库](../../../tests/rag/embedding-cases.mjs)的每段有独立 ID，故意加入相近错误码和相似功能。六道追问已人工附上前问，六道比较题必须同时找齐两处证据。另六道无答案题不计入命中分母，也没有测聊天模型能否拒答。
- [实验脚本](../../../tests/rag/compare-embeddings.mjs)每次最多 16 条，文档用 `RETRIEVAL_DOCUMENT`，提问用 `RETRIEVAL_QUERY`。检查输出长度及数值，再按 [Google 的说明](https://ai.google.dev/gemini-api/docs/embeddings)归一化，在内存中按余弦相似度精确排序。没有关键词检索、重排、过滤阈值或聊天模型参与。
- 在仓库根目录运行 `node tests/rag/compare-embeddings.mjs` 只校验题库与计分。带 `--live` 才访问网关并消耗额度，可在后面加 `768` 或 `1536` 单独复测一组。实验工具供开发验证使用，在线用户无需运行脚本。
- 这组短文本未经过实际文件解析或 600 字切片。未测试真实大库、自动补全追问、数据库耗时、并发吞吐或最终回答正确率。下一轮用完整文档、相邻章节、不同版本、无关资料和留出的题复核，再决定是否固定维度、切片和检索数量。

## 逐题记录

“找齐名次”是最后一份必需证据在排序中的位置，两组这项逐题相同。“最高分”是第一名的分数，第一名有可能答非所问。下表的 ID 对应题库中的 `passages`。

| 题目        | 找齐名次 | 768 最高分 | 1536 最高分 | 768 前五段                                    | 1536 前五段                                   |
| ----------- | -------: | ---------: | ----------: | --------------------------------------------- | --------------------------------------------- |
| 同义改写1   |        1 |     0.7408 |      0.7323 | page · search · link · basic · pro            | page · search · link · pro · basic            |
| 同义改写2   |        1 |     0.7828 |      0.7793 | scope · attachment · cancel · reset · history | scope · attachment · cancel · reset · history |
| 同义改写3   |        2 |     0.6711 |      0.6618 | s201 · replace · s211 · k024 · citation       | s201 · replace · s211 · k024 · citation       |
| 同义改写4   |        1 |     0.7363 |      0.7202 | cancel · reset · preference · abort · scope   | cancel · reset · preference · abort · pro     |
| 同义改写5   |        1 |     0.7603 |      0.7548 | preference · cancel · language · reset · pro  | preference · cancel · language · reset · link |
| 同义改写6   |        1 |     0.7885 |      0.7784 | citation · link · replace · transfer · scope  | citation · link · replace · transfer · scope  |
| 精确编号1   |        1 |     0.7528 |      0.7538 | e301 · e310 · e311 · s201 · s211              | e301 · e310 · e311 · s201 · k024              |
| 精确编号2   |        1 |     0.7682 |      0.7693 | e310 · e311 · e301 · u107 · u171              | e310 · e311 · e301 · u107 · u171              |
| 精确编号3   |        1 |     0.7681 |      0.7606 | k042 · k043 · k024 · cancel · u107            | k042 · k043 · k024 · u107 · cancel            |
| 精确编号4   |        1 |     0.7572 |      0.7567 | k024 · k042 · k043 · link · u107              | k024 · k042 · k043 · u107 · link              |
| 精确编号5   |        1 |     0.7109 |      0.7098 | u171 · u170 · u107 · share · k024             | u171 · u170 · u107 · k024 · link              |
| 精确编号6   |        1 |     0.7856 |      0.7835 | s201 · s211 · s210 · e301 · k042              | s201 · s211 · s210 · e301 · k042              |
| 连续追问1   |        1 |     0.7762 |      0.7721 | invite · transfer · share · team · history    | invite · transfer · share · team · history    |
| 连续追问2   |        1 |     0.7881 |      0.7817 | share · invite · transfer · trash · mobile    | share · invite · trash · mobile · transfer    |
| 连续追问3   |        1 |     0.7839 |      0.7722 | trash · backup · mobile · history · desktop   | trash · backup · mobile · history · desktop   |
| 连续追问4   |        1 |     0.7325 |      0.7254 | history · reset · trash · cancel · attachment | history · trash · reset · cancel · attachment |
| 连续追问5   |        1 |     0.7546 |      0.7490 | mobile · desktop · scope · link · s201        | mobile · desktop · scope · link · s201        |
| 连续追问6   |        1 |     0.7513 |      0.7489 | desktop · mobile · attachment · s201 · scope  | desktop · mobile · attachment · s201 · scope  |
| 跨文档比较1 |        2 |     0.7703 |      0.7602 | share · invite · transfer · history · pro     | share · invite · transfer · history · link    |
| 跨文档比较2 |        2 |     0.7336 |      0.7245 | trash · history · backup · cancel · mobile    | trash · history · backup · cancel · mobile    |
| 跨文档比较3 |        2 |     0.7444 |      0.7381 | desktop · mobile · s201 · link · backup       | desktop · mobile · s201 · link · personal     |
| 跨文档比较4 |        2 |     0.7749 |      0.7708 | team · personal · u171 · pro · importText     | team · personal · u171 · pro · importText     |
| 跨文档比较5 |        2 |     0.7642 |      0.7549 | importScan · importText · e311 · e310 · u107  | importScan · importText · e311 · e310 · u107  |
| 跨文档比较6 |        2 |     0.8247 |      0.8203 | pro · basic · u170 · quota · u107             | pro · basic · u170 · quota · u107             |
| 无答案1     |        — |     0.6354 |      0.6219 | pro · share · basic · link · search           | pro · share · basic · link · search           |
| 无答案2     |        — |     0.6622 |      0.6476 | pro · team · basic · invite · quota           | pro · team · invite · basic · quota           |
| 无答案3     |        — |     0.6554 |      0.6463 | e301 · e310 · e311 · u107 · u170              | e311 · e301 · e310 · u107 · u170              |
| 无答案4     |        — |     0.6852 |      0.6811 | mobile · desktop · link · search · share      | mobile · desktop · link · share · search      |
| 无答案5     |        — |     0.7292 |      0.7193 | history · share · invite · trash · reset      | history · share · trash · invite · mobile     |
| 无答案6     |        — |     0.6165 |      0.6056 | personal · quota · team · share · k024        | quota · personal · team · share · k024        |
