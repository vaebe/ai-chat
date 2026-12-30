// API 响应类型
export interface ApiResponse<T = unknown> {
  code: number
  msg: string
  data?: T
}

export class HttpError extends Error {
  status: number
  constructor(status: number, message: string) {
    super(message)
    this.status = status
  }
}

export function missing(): never {
  throw new HttpError(404, '未找到该资源')
}

export function requireSameOrigin(request: Request) {
  const url = new URL(request.url)
  const host = request.headers.get('host') ?? url.host
  if (request.headers.get('origin') !== `${url.protocol}//${host}`) throw new HttpError(403, '请求来源无效')
}

// 浏览器和服务端共用此上限，超过时分片数据走对象存储直传。
export const MAX_BODY_SIZE = 4 * 1024 * 1024

// 同时限制流式请求，避免只检查 Content-Length 时被绕过。
export async function readJson(request: Request): Promise<unknown> {
  if (Number(request.headers.get('content-length')) > MAX_BODY_SIZE) throw new HttpError(413, '提交的内容过大')
  const reader = request.body?.getReader()
  if (!reader) throw new HttpError(400, '缺少请求内容')
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > MAX_BODY_SIZE) {
      await reader.cancel()
      throw new HttpError(413, '提交的内容过大')
    }
    chunks.push(value)
  }
  const text = await new Blob(chunks).text()
  try {
    return JSON.parse(text)
  } catch {
    throw new HttpError(400, '请求体不是有效的 JSON')
  }
}

// Retry-After 可以是秒数或 HTTP 日期。无效或过期时由调用方选择等待时间。
export function retryDelay(value: string | null | undefined, now = Date.now()) {
  const text = value?.trim()
  if (!text) return
  // Date.parse 会把 -45 等非法秒数解析成年份。HTTP 日期以星期开头。
  const seconds = /^\d+$/.test(text)
  if (!seconds && !/^(Mon|Tue|Wed|Thu|Fri|Sat|Sun)[a-z]*,? /i.test(text)) return
  const ms = seconds ? Number(text) * 1000 : Date.parse(text) - now
  if (ms > 0 && Number.isFinite(new Date(now + ms).getTime())) return ms
}
