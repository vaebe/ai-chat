import { create } from 'zustand'
import { nanoid } from 'nanoid'
import type { ImportInput, ImportEvent, WorkerInput, ImportUpdate } from './import-file'
import type { BatchProgress, Checkpoint } from './index-batches'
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
  }

export const useImportTasks = create<{ tasks: ImportTask[] }>(() => ({ tasks: [] }))
const active = new Map<string, Worker>()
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

export function currentProgress() {
  const progress = new Map<string, BatchProgress>()
  for (const task of useImportTasks.getState().tasks) {
    if (!task.endedAt && task.progress) progress.set(task.progress.id, task.progress)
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
    (task.cloudVersionId &&
      useImportTasks.getState().tasks.some((other) => !other.endedAt && other.cloudVersionId === task.cloudVersionId))
  )
    return
  const worker = new Worker(new URL('./import.worker.ts', import.meta.url), { type: 'module' })
  active.set(id, worker)
  useImportTasks.setState(({ tasks }) => ({
    tasks: [...tasks.filter((t) => !(t.endedAt && documentId && t.documentId === documentId)), task]
  }))
  if (task.progress) changed(baseId, task.progress)
  function update(patch: Partial<ImportTask>) {
    task = { ...task, ...patch }
    useImportTasks.setState(({ tasks }) => ({ tasks: tasks.map((t) => (t.id === id ? task : t)) }))
  }
  function finish(error?: string) {
    if (active.get(id) !== worker) return
    active.delete(id)
    worker.terminate()
    update({ endedAt: Date.now(), error })
    changed(baseId)
  }
  worker.onerror = () => finish('解析进程异常，请稍后重试')
  worker.onmessageerror = () => finish('无法读取解析结果')
  worker.onmessage = ({ data }: MessageEvent<ImportEvent>) => {
    if (active.get(id) !== worker) return
    if ('error' in data) return finish(data.error)
    if ('result' in data) return finish()
    const first = !task.progress
    update({ ...data, documentId: data.progress?.documentId ?? data.documentId ?? task.documentId })
    // 首次保存分片后同步文档列表，重试和后续批次只更新本地进度。
    if (data.progress) changed(baseId, first ? undefined : data.progress)
  }
  try {
    worker.postMessage(input)
  } catch {
    finish('无法启动导入')
  }
}

export function startImport(input: ImportInput, baseName: string) {
  const { requestId, retryVersionId, ...target } = input.target
  run(
    {
      ...target,
      baseName,
      id: requestId,
      cloudVersionId: retryVersionId,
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
  if (currentProgress().has(checkpoint.id)) return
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
