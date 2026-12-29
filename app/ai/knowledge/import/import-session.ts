import { toast } from 'sonner'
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
    toast.error(label + '导入失败', {
      id,
      description: message,
      classNames: { description: 'max-h-60 overflow-y-auto' }
    })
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
