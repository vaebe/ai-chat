import { toast } from 'sonner'
import type { VersionProgress } from '@/app/ai/knowledge/types'
import type { ImportInput, ImportEvent, BatchProgress } from './import-file'

const listeners = new Set<(id: string, progress?: BatchProgress) => void>()
export function onImportChange(listener: (id: string, progress?: BatchProgress) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function changed(baseId: string, progress?: BatchProgress) {
  for (const listener of listeners) listener(baseId, progress)
}

// Worker 跟随 /ai 布局，切换账号或离开工作区时停止发起后续请求。
const active = new Map<string, Worker>()
let progress = new Map<string, BatchProgress>()
export function currentProgress() {
  return progress
}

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

export function stopImports() {
  for (const [id, worker] of active) {
    worker.terminate()
    toast.dismiss(id)
  }
  active.clear()
  progress = new Map()
}

export function startImport(input: ImportInput) {
  const { requestId: id, baseId, name } = input.target
  const label = '「' + name + '」'
  const worker = new Worker(new URL('./import.worker.ts', import.meta.url), { type: 'module' })
  active.set(id, worker)
  let versionId: string | undefined
  function finish() {
    if (versionId) {
      progress = new Map(progress)
      progress.delete(versionId)
    }
    active.delete(id)
    worker.terminate()
    changed(baseId)
  }
  function fail(message: string) {
    if (!active.has(id)) return
    finish()
    toast.error(label + '导入失败', { id, description: message })
  }
  worker.onerror = () => fail('解析进程异常，请重新导入')
  worker.onmessageerror = () => fail('无法读取解析结果')
  worker.onmessage = ({ data }: MessageEvent<ImportEvent>) => {
    if (!active.has(id)) return
    if ('error' in data) return fail(data.error)
    if ('stage' in data) {
      if (data.progress) {
        versionId = data.progress.id
        progress = new Map(progress).set(versionId, data.progress)
        changed(baseId, data.progress)
      }
      toast.loading(label + data.stage, { id })
      return
    }
    if (!('result' in data)) return
    finish()
    toast.success(label + '已可检索', { id })
  }
  toast.loading(label + '正在准备导入', { id })
  worker.postMessage(input)
}
