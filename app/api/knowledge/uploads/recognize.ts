import 'server-only'
import { pluginFor } from '@/app/ai/knowledge/import/formats'
import { cloudSourceLabels } from '@/app/ai/knowledge/import/pdf'
import { withImportTransaction, type ImportTx } from '@/app/ai/knowledge/server/documents'
import { id, pendingUpload, unconfirmedCloudMessage, type Version } from '@/app/ai/knowledge/server/versions'
import { readOriginal, temporaryKey } from '@/app/api/knowledge/storage'
import { HttpError } from '@/lib/http'
import { retryDatabase } from '@/lib/db'
import {
  CloudParseError,
  cloudCredentials,
  prepareCloudFile,
  queryCloud,
  recognitionFailure,
  submitCloud,
  UnconfirmedSubmission,
  type CloudCredentials
} from './cloud'

async function savedPages(tx: ImportTx, version: Version) {
  const stored = await tx.pdf.recognized(version.id)
  if (stored)
    return {
      status: 'ready' as const,
      pages: stored.recognized.map((text, i) => ({ page: i + 1, text })),
      usage: { source: version.cloudSource ?? 'site', credits: stored.credits }
    }
}

// 原件与抽页均在事务外读取。提交前再锁定当前版本，防止并发请求发送两份原件。
async function submit(version: Version, credentials: CloudCredentials) {
  const bytes = await readOriginal(version, temporaryKey(version.id)).catch((error: unknown) => {
    throw recognitionFailure(version.id, '原件读取服务', error)
  })
  const { body, pageCount } = await prepareCloudFile(version, bytes)
  await withImportTransaction(version.userId, async (tx) => {
    pendingUpload(await tx.version(version.id))
    if (await tx.pdf.state(version.id)) throw new UnconfirmedSubmission(409, unconfirmedCloudMessage)
    await tx.pdf.markSubmitted(version.id, pageCount)
  })
  const result = await submitCloud(credentials, body)
  return { ...result, pageCount }
}

export async function recognizeUpload(userId: string, versionId: string) {
  const { version, state, stored } = await withImportTransaction(userId, async (tx) => {
    const version = pendingUpload(await tx.version(id.parse(versionId)))
    if (version.preparation !== 'worker-cloud') throw new HttpError(400, '当前文档未选择云端识别')
    const state = await tx.pdf.state(version.id)
    return { version, state, stored: state?.staged ? await savedPages(tx, version) : undefined }
  })
  if (stored) return stored
  if (state && !state.jobId) throw new UnconfirmedSubmission(409, unconfirmedCloudMessage)

  const source = version.cloudSource ?? 'site'
  const isPdf = pluginFor(version.name).supportsPdfSelection
  async function recognize() {
    const credentials = await cloudCredentials(userId, source).catch((error) => {
      if (source === 'personal' && error instanceof HttpError && error.status === 404)
        throw new HttpError(400, '个人 Key 已移除，无法继续云端识别')
      throw recognitionFailure(version.id, '读取云端配置', error)
    })
    if (!credentials) throw new HttpError(400, '站点 Key 已停用，无法继续云端识别')
    if (version.cloudKeyHash && credentials.keyHash !== version.cloudKeyHash)
      throw new HttpError(400, cloudSourceLabels[source] + ' Key 已更换，无法继续云端识别')

    if (!state?.jobId) return submit(version, credentials)
    const result = await queryCloud(credentials, state.jobId, isPdf ? state.pageCount : undefined)
    return { ...result, pageCount: state.pageCount }
  }

  const result = await recognize().catch((error: unknown) => ({
    status: 'error' as const,
    error: recognitionFailure(version.id, '云端识别', error)
  }))
  // 数据库断线仅重试落库，不允许重发云端请求。并发轮询以最先保存的结果为准。
  const saved = await retryDatabase(() =>
    withImportTransaction(userId, async (tx) => {
      const current = pendingUpload(await tx.version(version.id))
      const existing = await savedPages(tx, current)
      if (existing) return existing
      if (result.status === 'error') {
        const { error } = result
        if (error.status === 409 || error.status === 404) throw error
        current.status = error instanceof UnconfirmedSubmission ? 'uploading' : 'failed'
        current.uploadUntil = null
        current.errorCode = error.message
        // 只有云端已明确结束且结果不可用时才清空任务号。密钥变化、限流或断线仍保留原任务。
        if (error instanceof CloudParseError) await tx.pdf.clearRecognition(version.id)
        await tx.save(current)
        return result
      }
      if (result.status === 'pending') {
        if (!state?.jobId) await tx.pdf.pending(version.id, result.jobId)
        return { status: 'pending' as const, pageCount: isPdf ? result.pageCount : undefined }
      }
      await tx.pdf.stage(
        version.id,
        result.pages.map(({ text }) => text),
        result.credits
      )
      return { status: 'ready' as const, pages: result.pages, usage: { source, credits: result.credits } }
    })
  ).catch((error: unknown) => {
    // 云端已受理但任务号落库失败时，不能引导浏览器重发。已知费用也应随错误返回。
    if (
      result.status === 'error' &&
      (result.error instanceof UnconfirmedSubmission || result.error instanceof CloudParseError)
    )
      throw result.error
    if (result.status === 'pending' && !state?.jobId) {
      recognitionFailure(version.id, '保存识别任务号', error)
      throw new UnconfirmedSubmission(503, unconfirmedCloudMessage)
    }
    if (result.status === 'ready' && result.credits !== null)
      throw new CloudParseError(recognitionFailure(version.id, '保存识别结果', error), source, result.credits)
    throw error
  })
  if (saved.status === 'error') throw saved.error
  return saved
}
