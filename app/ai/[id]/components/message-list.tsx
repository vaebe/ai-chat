'use client'

import { CopyIcon } from 'lucide-react'
import { useState } from 'react'
import { defaultComponents } from 'streamdown'
import type { KnowledgeCitation } from '@/app/ai/knowledge/types'
import { linkCitations, webSourcesForTurn } from '@/app/ai/knowledge/citation-text'
import type { ChatMetadata, KnowledgeStage } from '@/app/ai/context/chat-state'
import { KnowledgeSources, CitationPreview, WebSources } from './knowledge-sources'
import { TurnReport } from '@/app/ai/knowledge/retrieval-report'
import { Brand } from '@/components/brand'
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ai-elements/conversation'
import {
  Message,
  MessageAttachment,
  MessageAttachments,
  MessageContent,
  MessageResponse
} from '@/components/ai-elements/message'
import { ChatStatus, getToolName, isFileUIPart, isToolUIPart, UIMessage } from 'ai'
import { AssistantProgress, ReplyProgress } from './reply-progress'
import { Actions, Action } from '@/components/ai-elements/actions'
import { Loading } from '@/components/loading'
import { Tool, ToolContent, ToolHeader, ToolInput, getStatusBadge } from '@/components/ai-elements/tool'
import { toast } from 'sonner'

function handleCopy(text: string) {
  navigator.clipboard
    .writeText(text)
    .then(() => {
      toast.success('复制成功!')
    })
    .catch(() => {
      toast.warning('复制失败!')
    })
}

interface MessageListProps {
  messages: UIMessage[]
  status: ChatStatus
  loading?: boolean
  stage?: KnowledgeStage
}

export const MessageList = ({ messages, status, loading = false, stage }: MessageListProps) => {
  const isDone = !['submitted', 'streaming'].includes(status)
  const waiting = !isDone && !loading
  const replies = new Set(
    messages
      .filter((message) => message.role === 'assistant')
      .map((message) => (message.metadata as ChatMetadata | undefined)?.turnId)
  )

  const processedMessages = messages.map((message, messageIndex) => ({
    message,
    messageIndex,
    isLastMessage: messageIndex === messages.length - 1
  }))

  return (
    <Conversation className="min-h-0 min-w-0">
      <ConversationContent
        scrollClassName="overflow-y-auto overscroll-contain"
        className="mx-auto w-[88%] max-w-184 px-0 pt-6 pb-4"
      >
        <div className="min-w-0 space-y-6">
          {loading && <Loading text="加载消息中..." className="p-8" />}

          {processedMessages.map(({ message, messageIndex, isLastMessage }) => (
            <div key={message.id}>
              {message.role === 'assistant' && (
                <>
                  <Brand className="mb-3 text-xl text-gold" />
                  <AssistantProgress message={message} active={waiting && isLastMessage} stage={stage} />
                </>
              )}
              <ToolsInfo message={message} />
              <IMessage message={message} messageIndex={messageIndex} isDone={isDone} isLastMessage={isLastMessage} />
              {(message.metadata as ChatMetadata | undefined)?.turnStatus === 'local' && (
                <p role="status" className="mt-2 text-sm text-muted-foreground">
                  已停止接收，服务端可能仍在生成。
                </p>
              )}
              {message.role === 'user' && !replies.has(message.id) && <MissingReply message={message} />}
            </div>
          ))}

          {waiting && messages.at(-1)?.role !== 'assistant' && <ReplyProgress stage={stage} />}
        </div>
      </ConversationContent>
      <ConversationScrollButton aria-label="回到底部" />
    </Conversation>
  )
}

function MissingReply({ message }: { message: UIMessage }) {
  const status = (message.metadata as ChatMetadata | undefined)?.turnStatus
  if (status === 'cancelled') return <p className="mt-2 text-sm text-muted-foreground">已停止本轮回答</p>
  if (status === 'failed') return <p className="mt-2 text-sm text-destructive">回答失败，请重试</p>
  if (status === 'timeout' || status === 'unavailable')
    return (
      <p role="status" className="mt-2 text-sm text-muted-foreground">
        {status === 'timeout' ? '等待回答超时' : '暂时无法确认回答状态'}，请稍后刷新会话。
      </p>
    )
  return null
}

interface IMessageProps {
  message: UIMessage
  messageIndex: number
  isDone: boolean
  isLastMessage: boolean
}

const IMessage = ({ message, isDone, isLastMessage, messageIndex }: IMessageProps) => {
  const [source, setSource] = useState<KnowledgeCitation>()
  const info = message.role === 'assistant' ? (message.metadata as ChatMetadata | undefined) : undefined
  const completed = !isLastMessage || isDone
  const saved = completed && info?.turnStatus === 'completed'
  const answered = saved && info.answerStatus === 'answered'
  const citations = answered ? (info.citations ?? []) : []
  const web = answered ? webSourcesForTurn(info.webSources) : []
  const scopedAnswer = !!info?.baseId
  const files = message.parts.filter(isFileUIPart)
  // 同一步可能拆成多个文本块。展示和复制都只取最后一次工具调用后的完整正文。
  let text = ''
  for (const part of message.parts) {
    if (part.type === 'step-start' || isToolUIPart(part)) text = ''
    else if (part.type === 'text') text += part.text
  }
  // 仅发送附件时，新旧消息都可能带有发送端补上的占位文本。
  const isPlaceholder = message.role === 'user' && files.length > 0 && text === 'Sent with attachments'
  const showText = text.trim() !== '' && !isPlaceholder
  if (!showText && !files.length && !info?.answerStatus) return null

  const showCopyAction = showText && (isLastMessage ? isDone : message.role === 'assistant')
  const showReport = saved && info.retrieval
  return (
    <>
      <Message from={message.role}>
        {files.length > 0 && (
          <MessageAttachments>
            {files.map((file, index) => (
              <MessageAttachment key={index} data={file} />
            ))}
          </MessageAttachments>
        )}
        {showText && (
          <MessageContent>
            <MessageResponse
              key={`${message.id}-${messageIndex}`}
              components={
                scopedAnswer || citations.length || web.length
                  ? {
                      // 选库回答不自动加载模型拼出的远程图片，链接只认已核对的引用。
                      img: scopedAnswer ? ({ alt }) => <span>{alt}</span> : defaultComponents.img,
                      a: (props) => {
                        const page = web.find((item) => props.href === `#web-source-${item.order}`)
                        if (page)
                          return (
                            <a
                              href={page.url}
                              target="_blank"
                              rel="noreferrer"
                              title={page.title}
                              className="font-medium text-gold hover:underline"
                            >
                              〔网{page.order}〕
                            </a>
                          )
                        const citation = citations.find((item) => props.href === `#source-${item.ref}`)
                        if (!citation)
                          return scopedAnswer ? <span>{props.children}</span> : <defaultComponents.a {...props} />
                        return (
                          <button
                            type="button"
                            className="font-medium text-gold hover:underline"
                            title={citation.name}
                            onClick={() => setSource(citation)}
                          >
                            〔{citation.order}〕
                          </button>
                        )
                      }
                    }
                  : undefined
              }
            >
              {linkCitations(text, citations, web)}
            </MessageResponse>
          </MessageContent>
        )}
      </Message>
      {completed && info?.notice && <p className="mt-2 text-sm text-muted-foreground">{info.notice}</p>}
      {completed && info?.answerStatus === 'cancelled' && (
        <p className="mt-2 text-sm text-muted-foreground">已停止，回答未完成</p>
      )}
      {completed && info?.answerStatus === 'failed' && (
        <p className="mt-2 text-sm text-destructive">回答未完成，请重试</p>
      )}
      {citations.length > 0 && <KnowledgeSources items={citations} open={setSource} />}
      {web.length > 0 && <WebSources items={web} />}
      {source && <CitationPreview messageId={message.id} source={source} close={() => setSource(undefined)} />}
      {(showCopyAction || showReport) && (
        <Actions className={message.role === 'user' ? 'mt-1 justify-end' : 'mt-1'}>
          {showCopyAction && (
            <Action className="h-8 w-auto gap-1.5 text-xs font-normal" onClick={() => handleCopy(text)}>
              <CopyIcon className="size-4" />
              复制
            </Action>
          )}
          {showReport && (
            <TurnReport
              messageId={message.id}
              report={info.retrieval}
              citations={citations}
              usage={info.usageDetails}
            />
          )}
        </Actions>
      )}
    </>
  )
}

function toolTitle(name: string, output: unknown) {
  const labels: Record<string, string> = {
    search_knowledge: '检索知识库',
    web_search: '搜索网页',
    web_fetch: '读取网页'
  }
  const title = labels[name] ?? name
  if (!output || typeof output !== 'object' || !('count' in output) || typeof output.count !== 'number') return title
  const { status } = output as { status?: string }
  if (status === 'indexing') return '知识库正在建立索引'
  if (status === 'empty') return '知识库暂无文档'
  if (status === 'failed') return title + '失败'
  if (name === 'search_knowledge') return output.count ? `知识库选用 ${output.count} 段` : '知识库未找到相关段落'
  return `${title} · ${output.count} 条`
}

function ToolsInfo({ message }: { message: UIMessage }) {
  const tools = message.parts.filter(isToolUIPart)
  const lastTool = tools.at(-1)
  if (!lastTool) return null

  const title = toolTitle(getToolName(lastTool), lastTool.output)
  return (
    <Tool defaultOpen={false}>
      <ToolHeader state={lastTool.state} type={`tool-${getToolName(lastTool)}`} title={title} />
      <ToolContent>
        <ul>
          {tools.map((item) => (
            <li key={item.toolCallId}>
              <div className="flex items-center justify-between gap-3 px-4 pt-4">
                <p className="min-w-0 text-sm wrap-anywhere text-secondary-foreground">
                  {toolTitle(getToolName(item), item.output)}
                </p>
                {getStatusBadge(item.state)}
              </div>
              <ToolInput input={item.input} />
            </li>
          ))}
        </ul>
      </ToolContent>
    </Tool>
  )
}
