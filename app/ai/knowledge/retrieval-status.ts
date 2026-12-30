import type { ToolUIPart } from 'ai'
import type { KnowledgeDocument } from './types'

export function canTestRetrieval(readyCount: number, documents: KnowledgeDocument[]) {
  return readyCount > 0 || documents.some((doc) => doc.pending?.status === 'paused')
}

export function unselectedStatus(reason: unknown) {
  if (reason === 'no_match') return { title: '本次检索未找到相关段落', badge: '无匹配' }
  if (reason === 'context_budget') return { title: '找到相关段落，上下文空间不足，未选中片段', badge: '空间不足' }
  return { title: '本次检索未选中片段', badge: '未选中' }
}

// 工具有输出只代表调用已结束。实时消息和历史回放都按本次的业务结果展示。
export function retrievalStatus(state: ToolUIPart['state'], output?: unknown) {
  const failed = { title: '知识库检索失败', badge: '失败' }
  if (state === 'output-error' || state === 'output-denied') return failed
  if (state !== 'output-available') return { title: '正在检索知识库', badge: '检索中' }
  if (!output || typeof output !== 'object' || !('status' in output)) return { title: '检索知识库', badge: '结果未知' }
  switch (output.status) {
    case 'clarification':
      return { title: '需要确认要比较的文档', badge: '待确认' }
    case 'paused':
      return { title: '导入已暂停，请到知识库继续导入', badge: '已暂停' }
    case 'indexing':
      return { title: '知识库正在建立索引', badge: '索引中' }
    case 'empty':
      return { title: '知识库暂无文档', badge: '无文档' }
    case 'rate_limited':
      return { title: '知识库检索限流（HTTP 429）', badge: '限流' }
    case 'skipped':
      return {
        title:
          'reason' in output && output.reason === 'prior_rate_limit'
            ? '本轮此前已限流，本次检索已跳过'
            : '本次检索已跳过',
        badge: '已跳过'
      }
    case 'ready':
      if ('count' in output && typeof output.count === 'number' && output.count > 0)
        return { title: `知识库检索选中 ${output.count} 段`, badge: '已选中' }
      return unselectedStatus('reason' in output ? output.reason : undefined)
    default:
      return failed
  }
}
