import type { VersionProgress } from '@/app/ai/knowledge/types'

export function documentProgress(
  version: VersionProgress,
  { live, refreshing }: { live: boolean; refreshing: boolean }
) {
  if (version.status === 'failed') return { text: version.error || '处理失败', inactive: false }
  if (version.status === 'ready') return { text: '可用', inactive: false }
  if (version.status === 'uploading') return { text: '等待完成上传', inactive: false }
  if (!live && (version.status === 'indexing' || version.status === 'pending')) {
    if (refreshing) return { text: '正在更新文档状态', inactive: false }
    return { text: '本页没有正在执行的导入，可重新上传', inactive: true }
  }
  const text = version.totalChunks ? `已处理 ${version.completedChunks} / ${version.totalChunks} 段` : '正在解析'
  return { text, inactive: false }
}
