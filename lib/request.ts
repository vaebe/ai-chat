import type { ApiResponse } from './http.ts'

export class ApiError extends Error {
  readonly code: number
  readonly statusCode: number
  readonly data?: unknown
  readonly headers?: Headers

  constructor(message: string, code: number, statusCode: number, data?: unknown, headers?: Headers) {
    super(message)
    this.code = code
    this.statusCode = statusCode
    this.data = data
    this.headers = headers
  }
}

type Options = Pick<RequestInit, 'signal' | 'headers'> & {
  // 聊天传输层在每次请求前复核当前账号。
  fetch?: typeof fetch
}

class HttpRequest {
  get<T>(url: string, options?: Options) {
    return this.send<T>(url, 'GET', options)
  }

  post<T>(url: string, body?: unknown, options?: Options) {
    return this.send<T>(url, 'POST', options, body)
  }

  private async send<T>(
    url: string,
    method: 'GET' | 'POST',
    { signal, headers, fetch: sendRequest = fetch }: Options = {},
    body?: unknown
  ): Promise<ApiResponse<T> & { data: T }> {
    const init: RequestInit = { method, signal, headers, cache: 'no-store', redirect: 'error' }
    if (body !== undefined) {
      init.headers = new Headers(headers)
      init.headers.set('Content-Type', 'application/json')
      init.body = body instanceof Blob ? body : JSON.stringify(body)
    }
    const response = await sendRequest(url, init).catch(() => {
      signal?.throwIfAborted()
      throw new ApiError('网络请求失败，请检查连接后重试', -1, 0)
    })
    const payload = await response.json().catch(() => {
      signal?.throwIfAborted()
      return null
    })
    if (response.ok && payload?.code === 0 && typeof payload.msg === 'string' && payload.data !== undefined)
      return payload

    const validError = Number.isInteger(payload?.code) && payload.code !== 0 && typeof payload.msg === 'string'
    const fallback = response.ok ? -1 : response.status
    throw new ApiError(
      validError && payload.msg ? payload.msg : '服务响应异常，请稍后重试',
      validError ? payload.code : fallback,
      response.status,
      validError ? payload.data : undefined,
      response.headers
    )
  }
}

export const request = new HttpRequest()
