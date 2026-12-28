import { auth } from '@clerk/nextjs/server'
import { listChatModels } from '@/app/ai/server/model-catalog'

export async function GET() {
  const { userId } = await auth()
  if (!userId) {
    return Response.json({ error: '请先登录' }, { status: 401 })
  }

  try {
    return Response.json({ models: await listChatModels() })
  } catch (error) {
    console.error('获取 Gateway 模型列表失败', error instanceof Error ? error.name : 'UnknownError')
    return Response.json({ error: '获取模型列表失败' }, { status: 502 })
  }
}
