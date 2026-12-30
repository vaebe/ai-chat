import { importFile, type ImportEvent, type WorkerInput } from './import-file'

function send(message: ImportEvent) {
  self.postMessage(message)
}
self.onmessage = async ({ data }: MessageEvent<WorkerInput>) => {
  try {
    await importFile(data, send)
    send({ done: true })
  } catch (error) {
    send({ error: error instanceof Error ? error.message : '文档导入失败' })
  }
}
