import { Brain, ChevronRight } from 'lucide-react'
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { getToolName, isToolUIPart, type UIMessage } from 'ai'
import type { ChatMetadata, KnowledgeStage } from '@/app/ai/context/chat-state'
import styles from './reply-progress.module.css'

const stages = {
  uploading: '正在上传附件',
  searching: '正在查找资料',
  answering: '正在思考'
}

export function ReplyProgress({ stage = 'answering' }: { stage?: KnowledgeStage }) {
  return (
    <div role="status" className="flex min-h-7.5 items-center gap-2 text-sm font-medium text-gold">
      <Brain aria-hidden className="size-4.5" />
      <span className={styles.shimmer}>{stages[stage]}</span>
    </div>
  )
}

function LiveTime({ elapsedMs = 0, stage = 'answering' }: { elapsedMs?: number; stage?: KnowledgeStage }) {
  const [seconds, setSeconds] = useState(Math.floor(elapsedMs / 1000))
  useEffect(() => {
    const start = performance.now() - elapsedMs
    const timer = setInterval(() => setSeconds(Math.floor((performance.now() - start) / 1000)), 250)
    return () => clearInterval(timer)
  }, [elapsedMs])
  return (
    <>
      <span className={styles.shimmer}>{stages[stage]}</span>
      <span className="text-[13px] font-normal text-muted-foreground tabular-nums">· {seconds} 秒</span>
    </>
  )
}

function Summary({
  text,
  thinking,
  metadata,
  stage
}: {
  text: string
  thinking: boolean
  metadata?: ChatMetadata
  stage?: KnowledgeStage
}) {
  const [open, setOpen] = useState(thinking)
  const id = useId()
  const viewport = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  useLayoutEffect(() => {
    const node = viewport.current
    // 只在新增摘要时跟随。展开历史消息时保留原来的阅读位置。
    if (node && !node.hidden && follow.current) node.scrollTop = node.scrollHeight
  }, [text])

  const duration = metadata?.thinkingDurationMs
  return (
    <div className="mb-3 text-sm text-muted-foreground">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        onClick={() => setOpen(!open)}
        className="inline-flex min-h-7.5 items-center gap-2 font-medium hover:text-foreground"
      >
        <Brain aria-hidden className={thinking ? 'size-4.5 text-gold' : 'size-4.5'} />
        {thinking ? (
          <LiveTime elapsedMs={metadata?.thinkingElapsedMs} stage={stage} />
        ) : typeof duration === 'number' && duration >= 0 ? (
          `已思考 ${Math.floor(duration / 1000)} 秒`
        ) : (
          '思考摘要'
        )}
        <ChevronRight aria-hidden className={open ? 'size-4 rotate-90' : 'size-4'} />
      </button>
      <div
        id={id}
        ref={viewport}
        hidden={!open}
        tabIndex={0}
        onScroll={({ currentTarget: node }) => {
          follow.current = node.scrollHeight - node.scrollTop - node.clientHeight < 4
        }}
        className="mt-2 ml-2 max-h-[180px] overflow-y-auto overscroll-contain border-l-2 border-gold/25 px-4 leading-6 wrap-anywhere whitespace-pre-wrap [overflow-anchor:none] [scrollbar-gutter:stable]"
      >
        {text}
      </div>
    </div>
  )
}

export function AssistantProgress({
  message,
  active,
  stage
}: {
  message: UIMessage
  active: boolean
  stage?: KnowledgeStage
}) {
  const currentStep = message.parts.findLastIndex((part) => part.type === 'step-start' || isToolUIPart(part))
  const answered = message.parts.slice(currentStep + 1).some((part) => part.type === 'text' && part.text.trim())
  const summary = message.parts
    .map((part) => (part.type === 'data-thinking-summary' && typeof part.data === 'string' ? part.data : ''))
    .join('')
  const thinking = active && !answered
  const searching =
    thinking &&
    message.parts.some(
      (part) =>
        isToolUIPart(part) &&
        (part.state === 'input-streaming' || part.state === 'input-available') &&
        ['search_knowledge', 'web_search', 'web_fetch'].includes(getToolName(part))
    )
  const current = searching ? 'searching' : stage
  if (!summary.trim()) return thinking ? <ReplyProgress stage={current} /> : null
  // 只有正文首次出现时切换 key。后续片段和完成事件沿用用户的开合选择。
  return (
    <Summary
      key={answered ? 'answer' : 'waiting'}
      text={summary}
      thinking={thinking}
      stage={current}
      metadata={message.metadata as ChatMetadata}
    />
  )
}
