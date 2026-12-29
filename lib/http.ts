// API 响应类型
export interface ApiResponse<T = unknown> {
  code: number
  msg: string
  data?: T
}

export type PaginationResponse<T> = ApiResponse<{
  list: T[]
  total: number
  currentPage: number
  totalPages: number
}>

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

// 同时限制流式请求，避免只检查 Content-Length 时被绕过。
export async function boundedBody(request: Request, max: number) {
  if (Number(request.headers.get('content-length')) > max) throw new HttpError(413, '提交的内容过大')
  const reader = request.body?.getReader()
  if (!reader) throw new HttpError(400, '缺少请求内容')
  const chunks = []
  let size = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.length
    if (size > max) {
      await reader.cancel()
      throw new HttpError(413, '提交的内容过大')
    }
    chunks.push(value)
  }
  return new Response(new Blob(chunks), { headers: { 'Content-Type': request.headers.get('content-type') ?? '' } })
}

export function resultOf<T>(response: ApiResponse<T>) {
  if (response.code !== 0 || response.data === undefined) throw new Error(response.msg || '暂时无法读取资料')
  return response.data
}
