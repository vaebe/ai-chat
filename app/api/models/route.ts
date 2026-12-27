import { gateway } from '@ai-sdk/gateway'
import { auth } from '@clerk/nextjs/server'

export async function GET() {
  const { userId } = await auth()
  if (!userId) {
    return Response.json({ error: '请先登录' }, { status: 401 })
  }

  try {
    // Gateway 的认证请求头只由服务端发送。
    const { models } = await gateway.getAvailableModels()
    const chatModels = models.filter(({ modelType, pricing }) => {
      return modelType == 'language' && pricing
    })

    return Response.json({ models: chatModels })
  } catch (error) {
    console.error('获取 Gateway 模型列表失败', error instanceof Error ? error.name : 'UnknownError')
    return Response.json({ error: '获取模型列表失败' }, { status: 502 })
  }
}
