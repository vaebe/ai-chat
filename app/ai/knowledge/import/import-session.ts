import { create } from 'zustand'
import { nanoid } from 'nanoid'
import type { ImportInput, ImportEvent, ImportError, WorkerInput, ImportUpdate } from './import-file'
import type { Checkpoint } from './index-batches'
import type { PageCounts } from '../types'

type DocumentTarget = {
  name: string
  baseId: string
  baseName: string
  documentId?: string
}
export type ImportTask = DocumentTarget &
  ImportUpdate & {
    id: string
    mode?: ImportInput['mode']
    startedAt: number
    endedAt?: number
    error?: string
    paused?: boolean
    canResume?: boolean
  }

export const useImportTasks = create<{ tasks: ImportTask[] }>(() => ({ tasks: [] }))
const active = new Map<string, Worker>()
const listeners = new Set<(baseId: string) => void>()
export function onDocumentsChanged(listener: (baseId: string) => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
function changed(baseId: string) {
  for (const listener of listeners) listener(baseId)
}

export function currentProgress(tasks: ImportTask[]) {
  const progress = new Map<string, ImportTask>()
  for (const task of tasks) {
    const versionId = task.progress?.id ?? task.versionId
    if (versionId) progress.set(versionId, task)
  }
  return progress
}

// 退出工作区时一并释放本地页、等待重试的计时器和所有 Worker。
export function stopImports() {
  for (const worker of active.values()) worker.terminate()
  active.clear()
  useImportTasks.setState({ tasks: [] })
}

export function dismissImport(id: string) {
  useImportTasks.setState(({ tasks }) => ({ tasks: tasks.filter((t) => t.id !== id || !t.endedAt) }))
}

function run(task: ImportTask, input: WorkerInput) {
  const { id, baseId, documentId } = task
  if (
    active.has(id) ||
    (documentId && useImportTasks.getState().tasks.some((other) => !other.endedAt && other.documentId === documentId))
  )
    return
  const worker = new Worker(new URL('./import.worker.ts', import.meta.url), { type: 'module' })
  active.set(id, worker)
  useImportTasks.setState(({ tasks }) => ({
    tasks: [...tasks.filter((t) => !(t.endedAt && documentId && t.documentId === documentId)), task]
  }))
  function update(patch: Partial<ImportTask>) {
    task = { ...task, ...patch }
    useImportTasks.setState(({ tasks }) => ({ tasks: tasks.map((t) => (t.id === id ? task : t)) }))
  }
  function finish(failure?: ImportError) {
    if (active.get(id) !== worker) return
    active.delete(id)
    worker.terminate()
    update({ endedAt: Date.now(), ...failure })
    changed(baseId)
  }
  worker.onerror = () => finish({ error: '解析进程异常，请稍后重试' })
  worker.onmessageerror = () => finish({ error: '无法读取解析结果' })
  worker.onmessage = ({ data }: MessageEvent<ImportEvent>) => {
    if (active.get(id) !== worker) return
    if ('error' in data) return finish(data)
    if ('done' in data) return finish()
    const confirmed = task.stage === 'submit' && data.progress
    update({ ...data, documentId: data.progress?.documentId ?? data.documentId ?? task.documentId })
    // 首次保存分片后同步文档列表，重试和后续批次只更新本地进度。
    if (confirmed) changed(baseId)
  }
  try {
    worker.postMessage(input)
  } catch {
    finish({ error: '无法启动导入' })
  }
}

export function startImport(input: ImportInput, baseName: string) {
  const { requestId, retryVersionId, ...target } = input.target
  run(
    {
      ...target,
      baseName,
      id: requestId,
      versionId: retryVersionId,
      mode: input.mode,
      startedAt: Date.now(),
      stage: 'read'
    },
    input
  )
}

export function retryCloudImport(task: ImportTask) {
  if (!task.retryCloud || !task.error || !useImportTasks.getState().tasks.includes(task)) return
  run(
    { ...task, error: undefined, endedAt: undefined, retryCloud: undefined, startedAt: Date.now(), stage: 'cloud' },
    task.retryCloud
  )
}

export function resumeImport(target: DocumentTarget, checkpoint: Checkpoint, pages?: PageCounts) {
  const task = currentProgress(useImportTasks.getState().tasks).get(checkpoint.id)
  if (task && !task.endedAt) return
  const { id, documentId, totalChunks, completedChunks } = checkpoint
  const resume = { id, documentId, totalChunks, completedChunks }
  const { name, baseId, baseName } = target
  run(
    {
      id: nanoid(),
      name,
      baseId,
      baseName,
      documentId,
      pages,
      progress: resume,
      stage: 'index',
      startedAt: Date.now()
    },
    { resume }
  )
}
