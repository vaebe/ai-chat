import { HttpError, retryDelay } from './http.ts'
import { ApiError } from './request.ts'

export class RateLimitError extends HttpError {
  readonly retryAfterMs?: number

  constructor(message: string, retryAfterMs?: number) {
    super(429, message)
    if (retryAfterMs !== undefined && Number.isFinite(retryAfterMs) && retryAfterMs > 0)
      this.retryAfterMs = retryAfterMs
  }
}

export function errorStatusCode(error: unknown) {
  if (error instanceof HttpError) return error.status
  if (error instanceof ApiError && error.code === 429) return 429
  if (typeof error !== 'object' || error === null || !('statusCode' in error)) return
  const code = error.statusCode
  if (typeof code === 'number' && Number.isInteger(code) && code >= 100 && code <= 599) return code
}

export function isRateLimited(error: unknown) {
  return errorStatusCode(error) === 429
}

// Gateway 可能只在 cause 中保留原始响应头。
export function retryAfterMs(error: unknown, now = Date.now()) {
  type Failure = { responseHeaders?: Record<string, string> }
  const sdk = error as (Failure & { cause?: Failure }) | null
  let longest = error instanceof RateLimitError ? (error.retryAfterMs ?? 0) : 0
  const client = error instanceof ApiError ? error.headers : undefined
  for (const headers of [client, sdk?.responseHeaders, sdk?.cause?.responseHeaders]) {
    if (!headers) continue
    for (const [name, value] of headers instanceof Headers ? headers : Object.entries(headers)) {
      if (typeof value !== 'string') continue
      const key = name.toLowerCase()
      if (key === 'retry-after') longest = Math.max(longest, retryDelay(value, now) ?? 0)
      if (key === 'retry-after-ms' && /^\d+$/.test(value.trim()) && Number.isSafeInteger(Number(value)))
        longest = Math.max(longest, Number(value))
    }
  }
  return longest || undefined
}

export type RateLimitRetryOptions = {
  maxRetries: number
  maxTotalWaitMs?: number
  signal?: AbortSignal
  onRetry?: (info: { attempt: number; delayMs: number }) => void
  diagnostics?: { entry: string; model: string; requestId: string; source: string }
}

// 查库和回答各创建一份。串行步骤读取当前余额，只有实际安排的等待才扣减本轮额度。
export function createTurnRetryBudget(maxRetries: number, maxTotalWaitMs: number) {
  const remaining = {
    maxRetries,
    maxTotalWaitMs,
    onRetry({ delayMs }: { delayMs: number }) {
      remaining.maxRetries--
      remaining.maxTotalWaitMs -= delayMs
    }
  }
  return remaining
}

export function retryBudget({ maxRetries, maxTotalWaitMs }: RateLimitRetryOptions) {
  if (!Number.isSafeInteger(maxRetries) || maxRetries < 0) throw new RangeError('重试次数无效')
  const budget =
    maxTotalWaitMs === undefined ? 2500 * maxRetries * (maxRetries + 1) + 3000 * maxRetries : maxTotalWaitMs
  if (!Number.isSafeInteger(budget) || budget < 0) throw new RangeError('累计等待上限无效')
  return budget
}

export function retryDecision(input: {
  attempt: number
  maxRetries: number
  remainingMs: number
  random: number
  hintMs?: number
}) {
  if (input.attempt > input.maxRetries) return { stop: 'retries_exhausted' }
  const backoff = input.attempt * 5000 + 1000 + Math.floor(input.random * 2001)
  const delayMs = Math.max(backoff, input.hintMs ?? 0)
  if (delayMs > input.remainingMs) return { stop: 'wait_budget_exceeded' }
  return { delayMs }
}

function waitForRetry(delayMs: number, signal?: AbortSignal) {
  signal?.throwIfAborted()
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      signal?.removeEventListener('abort', abort)
      resolve()
    }, delayMs)
    function abort() {
      clearTimeout(timer)
      reject(signal?.reason)
    }
    signal?.addEventListener('abort', abort, { once: true })
  })
}

export async function withRateLimitRetry<T>(run: () => Promise<T>, options: RateLimitRetryOptions): Promise<T> {
  const { signal, maxRetries, diagnostics } = options
  let remainingMs = retryBudget(options)
  let attempt = 0
  let outcome = 'failed'
  function log(result: string, delayMs = 0, statusCode?: number) {
    if (!diagnostics) return
    const { entry, model, requestId, source } = diagnostics
    console.info('限流处理', JSON.stringify({ entry, model, requestId, source, attempt, delayMs, result, statusCode }))
  }

  try {
    while (true) {
      signal?.throwIfAborted()
      try {
        const result = await run()
        log(signal?.aborted ? 'cancelled' : 'success')
        return result
      } catch (error) {
        signal?.throwIfAborted()
        if (!isRateLimited(error)) throw error
        const decision = retryDecision({
          maxRetries,
          remainingMs,
          attempt: attempt + 1,
          random: Math.random(),
          hintMs: retryAfterMs(error)
        })
        if (decision.stop !== undefined) {
          outcome = decision.stop
          throw error
        }
        const { delayMs } = decision
        attempt++
        remainingMs -= delayMs
        log('retry', delayMs, 429)
        options.onRetry?.({ attempt, delayMs })
        await waitForRetry(delayMs, signal)
      }
    }
  } catch (error) {
    log(signal?.aborted ? 'cancelled' : outcome, 0, errorStatusCode(error))
    throw error
  }
}
