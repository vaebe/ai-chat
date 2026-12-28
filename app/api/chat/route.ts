import { auth } from '@clerk/nextjs/server'
import { consumeStream, createUIMessageStream, createUIMessageStreamResponse } from 'ai'
import { ZodError } from 'zod'
import { HttpError } from '@/lib/http'
import { prepareChat } from '@/app/ai/server/chat'

export const maxDuration = 300

export async function POST(request: Request) {
  const { userId } = await auth()
  if (!userId) return new Response('请先登录', { status: 401 })
  try {
    const execute = await prepareChat(userId, await request.json())
    const stream = createUIMessageStream({
      execute,
      onError: () => '处理消息失败，请重试'
    })
    return createUIMessageStreamResponse({ stream, consumeSseStream: consumeStream })
  } catch (error) {
    if (error instanceof HttpError) return new Response(error.message, { status: error.status })
    if (error instanceof ZodError || error instanceof SyntaxError)
      return new Response('请检查问题、附件和模型设置', { status: 400 })
    return new Response('处理聊天请求失败，请重试', { status: 500 })
  }
}
