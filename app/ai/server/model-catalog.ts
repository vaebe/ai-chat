import 'server-only'
import { HttpError } from '@/lib/http'
import { logFailure } from '@/lib/log'
import { gateway } from '@ai-sdk/gateway'
import { getReasoningEfforts } from '@/app/ai/reasoning'

export async function listChatModels() {
  // Gateway 的认证请求头只由服务端发送。
  const { models } = await gateway.getAvailableModels().catch((error: unknown) => {
    logFailure('获取模型列表', error)
    throw new HttpError(502, '获取模型列表失败')
  })
  return models
    .filter(({ modelType, pricing }) => modelType === 'language' && pricing)
    .map((model) => ({ ...model, reasoningEfforts: getReasoningEfforts(model.id) }))
}

// 当前 SDK 的 getAvailableModels() 不保留 context_window。公开目录无需密钥，也不发送用户数据。
export function createContextLookup(request = fetch, now = Date.now) {
  let windows = new Map<string, number>()
  let refreshAt = 0
  let pending: Promise<void> | undefined

  async function refresh() {
    try {
      const response = await request('https://ai-gateway.vercel.sh/v1/models', {
        signal: AbortSignal.timeout(5000),
        redirect: 'error',
        cache: 'no-store'
      })
      if (!response.ok) return
      const { data } = await response.json()
      if (!Array.isArray(data)) return
      const next = new Map<string, number>()
      for (const model of data) {
        if (typeof model?.id === 'string' && Number.isSafeInteger(model.context_window) && model.context_window > 0)
          next.set(model.id, model.context_window)
      }
      if (next.size) {
        windows = next
        refreshAt = now() + 60 * 60_000
      }
    } catch {
      // 目录故障时继续使用上一次的结果，首次请求失败则由 inputBudget 使用保守值。
    }
  }

  return async (model: string) => {
    if (!pending && now() >= refreshAt) {
      refreshAt = now() + 60_000
      pending = refresh().finally(() => {
        pending = undefined
      })
    }
    await pending
    return windows.get(model)
  }
}

export const modelContextWindow = createContextLookup()
