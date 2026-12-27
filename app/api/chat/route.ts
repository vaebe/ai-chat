import {
  convertToModelMessages,
  createIdGenerator,
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  smoothStream,
  isStepCount,
  toUIMessageStream,
  wrapLanguageModel,
  extractReasoningMiddleware,
  consumeStream
} from 'ai'
import { auth } from '@clerk/nextjs/server'
import type { NextRequest } from 'next/server'
import { ZodError } from 'zod'
import { createAiMessage } from '@/lib/ai-message'
import { getReasoningEfforts } from '@/lib/ai-reasoning'
import { createTools } from './tools/tool-manager'
import { ChatRequestSchema, loadChatHistory, createErrorStreamResponse } from './utils'
import { gateway } from '@ai-sdk/gateway'
import { createSystemPrompt } from './prompts'

export const maxDuration = 300

export async function POST(req: NextRequest) {
  const { userId } = await auth()
  if (!userId) {
    return createErrorStreamResponse('401 无权限!')
  }

  let toolManager: Awaited<ReturnType<typeof createTools>> | null = null

  try {
    const body = await req.json()
    const validatedData = ChatRequestSchema.parse(body)
    const { message, id: chatId, userTools, timestamp, date, model: modelName, reasoningEffort } = validatedData

    const chatHistoryRes = await loadChatHistory(chatId)
    if (chatHistoryRes.code === 404) {
      return new Response('对话不存在或已删除', { status: 404 })
    }
    if (chatHistoryRes.code !== 0) {
      return createErrorStreamResponse(chatHistoryRes.msg || '加载聊天历史失败')
    }

    const saved = await createAiMessage({ message, chatId })
    if (saved.code !== 0) {
      return saved.code === 404
        ? new Response('对话不存在或已删除', { status: 404 })
        : new Response('消息未保存，请重试', { status: 500 })
    }

    const model = wrapLanguageModel({
      model: gateway(modelName),
      middleware: extractReasoningMiddleware({ tagName: 'think' })
    })

    toolManager = await createTools(userTools)

    const systemPrompt = createSystemPrompt({
      toolsDescription: toolManager.getDesc(),
      enabledTools: toolManager.getNames(),
      timestamp,
      date
    })

    const messages = await convertToModelMessages([...chatHistoryRes.data, message])
    const tools = toolManager.getAllTools()

    const result = streamText({
      model,
      reasoning:
        reasoningEffort && getReasoningEfforts(modelName).includes(reasoningEffort) ? reasoningEffort : undefined,
      instructions: systemPrompt,
      // 客户端和历史消息中的 system 文本只作为普通内容，系统指令由服务端提供。
      messages: messages.map((item) => (item.role === 'system' ? { role: 'user', content: item.content } : item)),
      experimental_transform: smoothStream(),
      tools,
      toolChoice: 'auto',
      stopWhen: isStepCount(10),
      onStepEnd: (step) => {
        console.log('Step finished:', {
          toolCalls: step.toolCalls?.length || 0,
          toolResults: step.toolResults?.length || 0,
          textLength: step.text?.length || 0,
          finishReason: step.finishReason,
          usage: step.usage
        })
      },
      prepareStep: ({ messages }) => {
        if (messages.length > 10) {
          return {
            messages: [messages[0], ...messages.slice(-5)]
          }
        }
        return {}
      },
      onEnd: ({ finalStep, steps }) => {
        console.log('Stream finished:', {
          finishReason: finalStep.finishReason,
          usage: finalStep.usage,
          steps: steps.length
        })
      }
    })

    const stream = createUIMessageStream({
      execute({ writer }) {
        const reply = toUIMessageStream({
          stream: result.stream,
          tools,
          sendReasoning: true,
          sendSources: true,
          generateMessageId: createIdGenerator({ prefix: 'msg', size: 16 }),
          messageMetadata: ({ part }) => {
            if (part.type === 'start') {
              return { createdAt: Date.now(), model: modelName, availableTools: toolManager?.getNames() || [] }
            }
            if (part.type === 'finish') {
              return { ...part, endAt: Date.now() }
            }
          },
          onEnd: async ({ responseMessage }) => {
            try {
              if (responseMessage.parts.every((part) => part.type === 'step-start')) return

              const savedReply = await createAiMessage({ message: responseMessage, chatId })
              // 正文已发到浏览器，保存失败时通过同一条流告知用户。
              if (savedReply.code !== 0) {
                writer.write({ type: 'error', errorText: '回复未保存，刷新后将丢失，请先复制需要的内容' })
              }
            } finally {
              await toolManager?.close()
            }
          },
          onError: (error) => {
            console.error('Stream error:', error)
            return '生成回复失败，请重试'
          }
        })
        writer.merge(reply)
      }
    })

    return createUIMessageStreamResponse({ stream, consumeSseStream: consumeStream })
  } catch (error) {
    await toolManager?.close()
    if (error instanceof ZodError) {
      console.error('请求参数验证失败:', error.issues)
      return createErrorStreamResponse('请求 AI 对话参数错误!')
    }
    console.error('Chat processing error:', error)
    return createErrorStreamResponse('处理 AI 对话请求时发生错误!')
  }
}
