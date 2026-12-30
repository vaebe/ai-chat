import 'server-only'
import { hash } from 'node:crypto'
import { logFailure } from '@/lib/log'
import { FilesError } from 'files-sdk'
import { z } from 'zod'
import { availableCloudSource, getPersonalKey } from '@/app/api/config/llamaparse'
import { pluginFor } from '@/app/ai/knowledge/import/formats'
import { HttpError } from '@/lib/http'
import { unconfirmedCloudMessage, type Version } from '@/app/ai/knowledge/server/versions'
import {
  cloudSourceLabels,
  maxPages,
  pdfPages,
  pdfPageSequence,
  textOptions,
  type CloudSource
} from '@/app/ai/knowledge/import/pdf'
import { pdfBytes } from '@/app/ai/knowledge/import/limits'

const submitted = z.object({ id: z.string().regex(/^[\w-]{1,128}$/) })
const result = z.object({
  job: submitted.extend({
    status: z.enum(['PENDING', 'RUNNING', 'COMPLETED', 'FAILED', 'CANCELLED']),
    // 费用缺失或异常时仍然使用已解析好的正文。
    usage: z.object({ credits: z.number().nonnegative() }).nullish().catch(null)
  }),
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

// 云端已返回用量时，页序或正文校验失败也要把本次消耗带回浮窗。
export class CloudParseError extends HttpError {
  usage?: { source: CloudSource; credits: number }
  constructor(error: HttpError, source: CloudSource, credits: number | null) {
    super(error.status, error.message)
    if (credits !== null) this.usage = { source, credits }
  }
}

// 已发出提交请求却未拿到任务号，此时即使是 503 也不能再次发送原件。
export class UnconfirmedSubmission extends HttpError {}

// 不记录原文、签名 URL、密钥或外部服务返回的错误正文。
export function recognitionFailure(versionId: string, stage: string, error: unknown) {
  if (error instanceof HttpError) return error
  const storage = error instanceof FilesError ? error : undefined
  const upstream = storage?.cause as
    | { $metadata?: { httpStatusCode?: number; requestId?: string }; $response?: { headers?: Record<string, string> } }
    | undefined
  const status = upstream?.$metadata?.httpStatusCode
  const headers = upstream?.$response?.headers
  const contentType = headers?.['content-type']?.split(';')[0]
  const html = contentType === 'text/html'
  logFailure(stage, error, {
    versionId,
    status,
    contentType,
    server: headers?.server,
    requestId: upstream?.$metadata?.requestId ?? headers?.['x-amz-request-id'],
    region: process.env.VERCEL_REGION
  })
  if (status === 403 && html) return new HttpError(503, '存储网关拒绝读取原件（403），请检查服务端网络后重试')
  if (storage?.code === 'Unauthorized') return new HttpError(503, '无法读取原件，请检查对象存储权限后重试')
  return new HttpError(503, stage + '暂时不可用，请重试')
}

export type CloudCredentials = { source: CloudSource; key: string; keyHash: string }

// 新任务读取当前来源，查询已有任务只读原来的凭据。
export async function cloudCredentials(userId: string, pinned?: CloudSource): Promise<CloudCredentials | undefined> {
  const source = pinned ?? (await availableCloudSource(userId))
  if (!source) return
  const key = source === 'personal' ? (await getPersonalKey(userId)).key : process.env.LLAMA_CLOUD_API_KEY?.trim()
  if (key) return { source, key, keyHash: hash('sha256', key) }
}

const endpoint = 'https://api.cloud.llamaindex.ai/api/v2/parse'
async function call({ key, source }: CloudCredentials, path: string, body?: FormData) {
  const stage = body ? 'LlamaParse 提交' : 'LlamaParse 查询'
  const signal = AbortSignal.timeout(body ? 90_000 : 30_000)
  let response
  try {
    response = await fetch(endpoint + path, {
      method: body ? 'POST' : 'GET',
      headers: { Authorization: 'Bearer ' + key },
      body,
      signal,
      redirect: 'error',
      cache: 'no-store'
    })
  } catch (error) {
    logFailure(stage, error)
    if (signal.aborted || (error instanceof Error && error.name === 'TimeoutError'))
      throw new HttpError(504, '云端解析请求超时')
    throw new HttpError(503, '云端解析网络异常')
  }
  if (!response.ok) {
    logFailure(stage, null, { status: response.status, requestId: response.headers.get('x-request-id') })
    if (response.status === 402) throw new HttpError(402, cloudSourceLabels[source] + '解析额度不足')
    if (response.status === 401 || response.status === 403)
      throw new HttpError(400, 'LlamaParse 鉴权失败，请检查 API 密钥和项目权限')
    if (response.status === 429) throw new HttpError(429, '云端解析限流，请稍后重试')
    throw new HttpError(response.status >= 500 ? 503 : 400, '云端解析请求失败，请检查文件及服务配置')
  }
  return response.json().catch((error) => {
    logFailure(stage, error, { status: response.status })
    throw new HttpError(503, '云端解析结果异常')
  })
}

export async function queryCloud(credentials: CloudCredentials, jobId: string, expectedPages?: number) {
  const data = result.safeParse(await call(credentials, '/' + encodeURIComponent(jobId) + '?expand=markdown,usage'))
  if (!data.success || data.data.job.id !== jobId) throw new HttpError(503, '云端解析结果异常')
  const { job, markdown } = data.data
  if (job.status === 'PENDING' || job.status === 'RUNNING') return { status: 'pending' as const, jobId }
  const credits = job.usage?.credits ?? null
  try {
    if (job.status !== 'COMPLETED' || !markdown || markdown.pages.some((page) => !page.success))
      throw new HttpError(400, '云端未能完整解析文档，请检查文件后重新导入')
    const output = markdown.pages.map(({ page_number, markdown }) => ({ page: page_number, text: markdown }))
    // PDF 合并本地页后才判断全文是否为空。DOCX 的实际页数由云端确定。
    const pages = expectedPages
      ? pdfPageSequence(output, expectedPages)
      : pdfPages(output, undefined, '云端未识别到可建立索引的正文')
    return { status: 'ready' as const, pages, credits }
  } catch (error) {
    if (error instanceof HttpError) throw new CloudParseError(error, credentials.source, credits)
    throw error
  }
}

export async function submitCloud(credentials: CloudCredentials, body: FormData) {
  try {
    const job = submitted.parse(await call(credentials, '/upload', body))
    return { status: 'pending' as const, jobId: job.id }
  } catch (error) {
    if (error instanceof HttpError) {
      if (error.status === 400 || error.status === 402) throw error
      if (error.status === 429) throw new HttpError(400, '云端解析限流，请稍后重新导入')
      throw new UnconfirmedSubmission(error.status, error.message + '。' + unconfirmedCloudMessage)
    }
    throw new UnconfirmedSubmission(503, unconfirmedCloudMessage)
  }
}

export async function prepareCloudFile(version: Version, bytes: Uint8Array) {
  const plugin = pluginFor(version.name)
  if (!plugin.cloud) throw new HttpError(400, '此格式不支持云端解析')
  const isPdf = plugin.supportsPdfSelection
  // DOCX 的分页取决于服务端排版，提交前没有可靠的页数。
  let pageCount = isPdf
    ? await countPdfPages(bytes).catch((error) => {
        throw recognitionFailure(version.id, 'PDF 页数检查', error)
      })
    : maxPages
  if (pageCount < 1 || pageCount > maxPages) throw new HttpError(413, 'PDF 页数无效或超限，请拆分文档')
  const selection = version.pdfSelection
  if (selection) {
    if (selection.pageCount !== pageCount) throw new HttpError(400, 'PDF 原件页数与选页信息不匹配')
    bytes = await extractPdf(bytes, selection.pages).catch((error) => {
      if (error instanceof HttpError) throw error
      throw new HttpError(400, '无法安全抽取 PDF 指定页，请重新导出')
    })
    pageCount = selection.pages.length
  }

  const body = new FormData()
  body.set('file', new Blob([new Uint8Array(bytes)], { type: plugin.mime }), 'document' + plugin.extension)
  body.set(
    'configuration',
    JSON.stringify({
      tier: 'cost_effective',
      version: 'latest',
      page_ranges: isPdf ? { max_pages: pageCount } : undefined,
      output_options: { markdown: { tables: { output_tables_as_markdown: true } } }
    })
  )
  return { body, pageCount }
}

// 仅在提交云端前核对 PDF 页数，正文由浏览器或云端提取。
async function countPdfPages(bytes: Uint8Array) {
  const { getDocument, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs')
  const task = getDocument({
    ...textOptions,
    data: new Uint8Array(bytes),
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

// 每次使用独立的内存文件系统。从空文档开始，避免沿用原件的目录、附件和未使用的共享图片。
async function extractPdf(bytes: Uint8Array, pages: number[]) {
  const { default: createQpdf } = await import('@neslinesli93/qpdf-wasm')
  const qpdf = await createQpdf({
    // 使用 qpdf 自带的包目录。Turbopack 会把 require.resolve 的路径替换为数字模块 ID。
    locateFile: (name = 'qpdf.wasm', prefix = '') => prefix + name
  })
  const fs = qpdf.FS as typeof qpdf.FS & { writeFile(path: string, data: Uint8Array): void }
  fs.writeFile('/original.pdf', bytes)
  // Emscripten 的 CLI 会改写 Node 进程退出码。
  function run(args: string[]) {
    const previous = process.exitCode
    try {
      if (qpdf.callMain(args) !== 0) throw new Error()
    } finally {
      process.exitCode = previous
    }
  }
  run([
    '--empty',
    '--remove-unreferenced-resources=yes',
    '--remove-metadata',
    '--object-streams=disable',
    '--pages',
    '/original.pdf',
    pages.join(','),
    '--',
    '/selected.pdf'
  ])
  const output = fs.readFile('/selected.pdf')
  if (!output.length || output.length > pdfBytes || (await countPdfPages(output)) !== pages.length) throw new Error()
  // qpdf 将字典写成明文且统一名称和空白。目标页关联的文件或附件批注仍可能被复制。
  const data = Buffer.from(output.buffer, output.byteOffset, output.length)
  if (['/EmbeddedFile', '/FileAttachment', '/EF ', '/AF '].some((key) => data.includes(key)))
    throw new HttpError(400, '指定页可能含有附件，已停止发送，请移除附件后重新导入')
  // qpdf 清理未引用的字体和图片后，共享图案或图形软遮罩仍可能携带其他页的内容流。
  // 仅在命中时读取对象字典，不展开二进制流。已选图像自身的透明通道可以保留。
  if (data.includes('/Pattern ') || data.includes('/SMask ')) {
    run(['/selected.pdf', '--json-output', '--json-stream-data=none', '/objects.json'])
    JSON.parse(new TextDecoder().decode(fs.readFile('/objects.json')), (_, value) => {
      if (value?.['/Pattern'] || (value?.['/SMask'] && value['/SMask'] !== '/None' && value['/Subtype'] !== '/Image'))
        throw new HttpError(400, '无法安全抽取含共享图案或图形软遮罩的 PDF 指定页，已停止发送，请重新导出')
      return value
    })
  }
  return output
}
