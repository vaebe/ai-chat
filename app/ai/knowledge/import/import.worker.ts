import { importFile, type ImportEvent, type ImportInput } from './import-file'

function send(message: ImportEvent) {
  self.postMessage(message)
}
self.onmessage = async ({ data }: MessageEvent<ImportInput>) => {
  try {
    const result = await importFile(data, (stage, progress) => send({ stage, progress }))
    send({ result })
  } catch (error) {
    send({ error: error instanceof Error ? error.message : '文档导入失败' })
  }
}
