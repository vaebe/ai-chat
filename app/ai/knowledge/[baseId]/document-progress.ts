import type { VersionProgress } from '@/app/ai/knowledge/types'
import type { ImportTask } from '../import/import-session'

export function documentProgress(
  version: VersionProgress,
  { live, refreshing, task }: { live: boolean; refreshing: boolean; task?: ImportTask | null }
) {
  const text = version.totalChunks ? `已处理 ${version.completedChunks} / ${version.totalChunks} 段` : '正在解析'
  if (live) return { text, inactive: false }
  if (task && !task.endedAt) return { text: task.stage === 'cloud' ? '云端识别中' : '正在导入', inactive: false }
  if (task?.error && task.stage === 'cloud') return { text: '云端识别失败 · ' + task.error, inactive: false }
  if (version.status === 'paused') {
    const message = task?.paused && task.error ? task.error : '导入已暂停'
    return { text: message + ' · ' + text, inactive: !!version.resume && !refreshing }
  }
  if (version.resume) {
    if (refreshing) return { text: '正在更新文档状态', inactive: false }
    return {
      text: [(task?.paused ? undefined : task?.error) ?? version.error, text].filter(Boolean).join(' · '),
      inactive: true
    }
  }
  if (task?.error) return { text: task.error, inactive: false }
  if (version.status === 'failed') return { text: version.error || '处理失败', inactive: false }
  if (version.status === 'ready') return { text: '可用', inactive: false }
  if (version.status === 'uploading')
    return { text: version.retryCloud ? '云端识别未完成，请重新选择原文件重试' : '等待完成上传', inactive: false }
  if (!live && (version.status === 'indexing' || version.status === 'pending')) {
    if (refreshing) return { text: '正在更新文档状态', inactive: false }
    return { text: '本页没有正在执行的导入，可重新上传', inactive: true }
  }
  return { text, inactive: false }
}
