'use client'

import { CopyIcon } from 'lucide-react'
import { Brand } from '@/components/brand'
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ai-elements/conversation'
import {
  Message,
  MessageAttachment,
  MessageAttachments,
  MessageContent,
  MessageResponse
} from '@/components/ai-elements/message'
import { ChatStatus, getToolName, isFileUIPart, isToolUIPart, TextUIPart, UIMessage } from 'ai'
import { Loader } from '@/components/ai-elements/loader'
import { Actions, Action } from '@/components/ai-elements/actions'
import { Loading } from '@/components/loading'
import { Tool, ToolContent, ToolHeader, ToolInput, getStatusBadge } from '@/components/ai-elements/tool'
import { Source, Sources, SourcesContent, SourcesTrigger } from '@/components/ai-elements/sources'
import { toast } from 'sonner'

function handleCopy(part: TextUIPart) {
  if (part && part.type === 'text' && 'text' in part) {
    navigator.clipboard
      .writeText(part.text)
      .then(() => {
        toast.success('复制成功!')
      })
      .catch(() => {
        toast.warning('复制失败!')
      })
  }
}

interface MessageListProps {
  messages: UIMessage[]
  status: ChatStatus
  loading?: boolean
}

export const MessageList = ({ messages, status, loading = false }: MessageListProps) => {
  const isDone = !['submitted', 'streaming'].includes(status)

  const processedMessages = messages.map((message, messageIndex) => ({
    message,
    messageIndex,
    isLastMessage: messageIndex === messages.length - 1
  }))

  return (
    <Conversation className="min-h-0 min-w-0">
      <ConversationContent
        scrollClassName="overflow-y-auto overscroll-contain"
        className="mx-auto w-[88%] max-w-[46rem] px-0 pt-6 pb-4"
      >
        <div className="min-w-0 space-y-6">
          {loading && <Loading text="加载消息中..." className="p-8" />}

          {processedMessages.map(({ message, messageIndex, isLastMessage }) => (
            <div key={message.id}>
              {message.role === 'assistant' && <Brand className="mb-3 text-xl text-gold" />}
              <ToolsInfo message={message} />
              <WebSearchInfo message={message} />
              <IMessage message={message} messageIndex={messageIndex} isDone={isDone} isLastMessage={isLastMessage} />
            </div>
          ))}

          {!isDone && !loading && (
            <div className="flex items-center gap-2 text-sm text-secondary-foreground" role="status">
              <Loader className="text-gold" />
              正在生成回复…
            </div>
          )}
        </div>
      </ConversationContent>
      <ConversationScrollButton aria-label="回到底部" />
    </Conversation>
  )
}

interface IMessageProps {
  message: UIMessage
  messageIndex: number
  isDone: boolean
  isLastMessage: boolean
}

const IMessage = ({ message, isDone, isLastMessage, messageIndex }: IMessageProps) => {
  const files = message.parts.filter(isFileUIPart)
  const part = message.parts.findLast((item) => item.type === 'text')
  // 仅发送附件时，新旧消息都可能带有发送端补上的占位文本。
  const isPlaceholder = message.role === 'user' && files.length > 0 && part?.text === 'Sent with attachments'
  const showText = part !== undefined && part.text.trim() !== '' && !isPlaceholder
  if (!showText && !files.length) return null

  const showCopyAction = isLastMessage ? isDone : message.role === 'assistant'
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
            <MessageResponse key={`${message.id}-${messageIndex}`}>{part.text}</MessageResponse>
          </MessageContent>
        )}
      </Message>

      {showText && showCopyAction && (
        <Actions className={message.role === 'user' ? 'mt-1 justify-end' : 'mt-1'}>
          <Action className="h-8 w-auto gap-1.5 text-xs font-normal" onClick={() => handleCopy(part)}>
            <CopyIcon className="size-4" />
            复制
          </Action>
        </Actions>
      )}
    </>
  )
}

interface ToolsInfoProps {
  message: UIMessage
}

const WebSearchInfo = ({ message }: ToolsInfoProps) => {
  const sources = new Map<string, string>()
  for (const part of message.parts) {
    if (!isToolUIPart(part) || !['web_search', 'web_fetch'].includes(getToolName(part))) continue

    // 历史搜索消息可能直接存储了结果数组。
    const { output } = part
    const results = output && typeof output === 'object' && 'results' in output ? output.results : output
    if (!Array.isArray(results)) continue
    for (const result of results) {
      if (result?.error || typeof result?.url !== 'string' || !/^https?:\/\//i.test(result.url)) continue
      const title = typeof result.title === 'string' && result.title.trim()
      sources.set(result.url, title || sources.get(result.url) || result.url)
    }
  }

  if (sources.size === 0) {
    return null
  }

  return (
    <Sources>
      <SourcesTrigger count={sources.size} />
      <SourcesContent>
        {Array.from(sources, ([url, title]) => (
          <Source href={url} title={title} key={url} />
        ))}
      </SourcesContent>
    </Sources>
  )
}

const ToolsInfo = ({ message }: ToolsInfoProps) => {
  const tools = message.parts.filter((item) => item.type === 'dynamic-tool')

  const lastTool = tools[tools.length - 1]

  if (!lastTool) {
    return null
  }

  return (
    <Tool defaultOpen={false}>
      <ToolHeader state={lastTool.state} type={`tool-${lastTool.toolName}`} />
      <ToolContent>
        <ul>
          {tools.map((item, index) => (
            <li key={index}>
              <div className="flex items-center justify-between gap-3 px-4 pt-4">
                <p className="min-w-0 text-sm wrap-anywhere text-secondary-foreground">{item.toolName}</p>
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
