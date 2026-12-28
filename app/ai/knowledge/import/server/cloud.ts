import 'server-only'
import { z } from 'zod'
import { pluginFor } from '@/app/ai/knowledge/import/formats'
import { HttpError } from '@/lib/http'
import { createRequire } from 'node:module'
import { dirname } from 'node:path'
import type { ImportStore } from '@/app/ai/knowledge/server/documents'
import type { Version } from '@/app/ai/knowledge/server/versions'
import { maxPages, pdfPages, textOptions, type CloudPdfParser } from '@/app/ai/knowledge/import/pdf'

const submitted = z.object({ id: z.string().regex(/^[\w-]{1,128}$/) })
const result = z.object({
  job: submitted.extend({ status: z.enum(['PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED']) }),
  markdown: z
    .object({
      pages: z.array(
        z.object({
          page_number: z.number().int(),
          success: z.boolean(),
          markdown: z.string().optional()
        })
      )
    })
    .nullish()
})

export function llamaParse(key: string, request = fetch): CloudPdfParser {
  const endpoint = 'https://api.cloud.llamaindex.ai/api/v2/parse'
  async function call(path: string, body?: FormData) {
    const response = await request(endpoint + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + key },
      body,
      signal: AbortSignal.timeout(body ? 90_000 : 30_000),
      redirect: 'error',
      cache: 'no-store'
    })
    if (!response.ok) {
      if (response.status === 402) throw new HttpError(402, 'LlamaParse 额度不足，请检查账户余额或存储配额')
      if (response.status === 401 || response.status === 403)
        throw new HttpError(400, 'LlamaParse 鉴权失败，请检查 API 密钥和项目权限')
      if (response.status === 429) throw new HttpError(429, '云端解析限流，请稍后重试')
      throw new HttpError(response.status >= 500 ? 503 : 400, '云端解析请求失败，请检查文件及服务配置')
    }
    return response.json()
  }
  return {
    id: 'llamaparse',
    label: 'LlamaParse',
    async parse(input) {
      if ('bytes' in input) {
        const body = new FormData()
        const plugin = pluginFor(input.name ?? 'document.pdf')
        if (!plugin.cloud) throw new HttpError(400, '此格式不支持云端解析')
        body.set('file', new Blob([new Uint8Array(input.bytes)], { type: plugin.mime }), 'document' + plugin.extension)
        body.set(
          'configuration',
          JSON.stringify({
            tier: 'cost_effective',
            version: 'latest',
            page_ranges: input.pageCount ? { max_pages: input.pageCount } : undefined,
            output_options: { markdown: { tables: { output_tables_as_markdown: true } } }
          })
        )
        const job = submitted.parse(await call('/upload', body))
        return { status: 'pending', jobId: job.id }
      }
      const data = result.safeParse(await call('/' + encodeURIComponent(input.jobId) + '?expand=markdown'))
      if (!data.success || data.data.job.id !== input.jobId) throw new HttpError(503, '云端解析结果异常')
      const { job, markdown } = data.data
      if (job.status === 'PENDING' || job.status === 'RUNNING') return { status: 'pending', jobId: job.id }
      if (job.status !== 'COMPLETED' || !markdown || markdown.pages.some((page) => !page.success))
        throw new HttpError(400, '云端未能完整解析 PDF，请检查文件后重新导入')
      const pages = markdown.pages.map(({ page_number, markdown }) => ({ page: page_number, text: markdown }))
      return { status: 'ready', pages: pdfPages(pages) }
    }
  }
}

// 只在服务端选择插件，浏览器拿不到凭据，也不能指定外部请求地址。
export function cloudPdf() {
  const key = process.env.LLAMA_CLOUD_API_KEY?.trim()
  return key ? llamaParse(key) : undefined
}

// 仅在提交云端前核对 PDF 页数，正文由浏览器或云端提取。
async function countPdfPages(bytes: Uint8Array) {
  const { getDocument, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const assets = dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'))
  const task = getDocument({
    ...textOptions,
    data: new Uint8Array(bytes),
    cMapUrl: assets + '/cmaps/',
    standardFontDataUrl: assets + '/standard_fonts/',
    useWorkerFetch: false,
    verbosity: VerbosityLevel.ERRORS
  })
  try {
    return (await task.promise).numPages
  } catch {
    throw new HttpError(400, '请检查 PDF 是否损坏或受密码保护')
  } finally {
    await task.destroy()
  }
}

export async function processCloudPdf(
  parser: CloudPdfParser,
  store: ImportStore,
  version: Version,
  readBytes: () => Promise<Uint8Array>,
  validate: (current: Version) => void,
  now: () => number
) {
  const { id, userId } = version
  const state = await store.atomic(userId, async (tx) => {
    validate(await tx.version(id))
    return tx.pdf.state(id)
  })
  const uncertain = new HttpError(400, '云端提交结果未确认，为避免重复扣费已停止，请核对后重新导入')
  if (state && !state.jobId) throw new HttpError(409, '云端识别已提交，请勿重复提交')
  if (state && now() - +state.submittedAt > 24 * 60 * 60_000) throw new HttpError(400, '云端解析任务超时，请重新导入')

  const isPdf = /\.pdf$/i.test(version.name)
  async function submit() {
    const bytes = await readBytes()
    // DOCX 的分页取决于服务端排版，提交前没有可靠的页数。
    const pageCount = isPdf ? await countPdfPages(bytes) : maxPages
    if (pageCount < 1 || pageCount > maxPages) throw new HttpError(413, 'PDF 页数无效或超限，请拆分文档')
    await store.atomic(userId, async (tx) => {
      validate(await tx.version(id))
      if (await tx.pdf.state(id)) throw new HttpError(409, '该文档已提交识别，请勿重复提交')
      await tx.pdf.markSubmitted(id, pageCount)
    })
    try {
      return { result: await parser.parse(isPdf ? { bytes, pageCount } : { bytes, name: version.name }), pageCount }
    } catch (error) {
      if (error instanceof HttpError) {
        if (error.status === 400 || error.status === 402) throw error
        if (error.status === 429) throw new HttpError(400, '云端解析限流，请稍后重新导入')
      }
      throw uncertain
    }
  }

  // 每轮只调用一次插件。轮询失败时重用任务号，不重新下载和发送 PDF。
  const { result, pageCount } = state?.jobId
    ? { result: await parser.parse({ jobId: state.jobId }), pageCount: state.pageCount }
    : await submit()
  if (result.status === 'pending') return result
  return { status: 'ready' as const, pages: pdfPages(result.pages, isPdf ? pageCount : undefined) }
}
