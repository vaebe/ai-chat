import type { ReactNode } from 'react'
import Link from 'next/link'
import { ArrowLeft, MessageSquarePlus, Plus } from 'lucide-react'
import type { KnowledgeBase } from './types'
import { Button, buttonVariants } from '@/components/ui/button'
import { Loading } from '@/components/loading'

type FrameProps = {
  detail?: boolean
  base?: KnowledgeBase
  onCreate?: () => void
  children?: ReactNode
}

// 身份确认、首次加载、重试共用同一个页头，只有下方资料区切换状态。
export function KnowledgeFrame({ detail, base, onCreate, children }: FrameProps) {
  const title = detail ? (base?.name ?? '知识库详情') : '我的知识库'
  const description = detail ? base?.description : '按主题整理私人资料，随时在对话中提问、核对原文。'

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <header className="max-h-[40vh] shrink-0 overflow-y-auto px-6 pt-6 pb-5 xl:px-8">
        {detail && (
          <Link
            href="/ai/knowledge"
            className="mb-3 inline-flex items-center gap-1.5 text-sm text-gold hover:underline"
          >
            <ArrowLeft className="size-4" />
            我的知识库
          </Link>
        )}
        <div className="flex items-center justify-between gap-5">
          <div className="min-w-0">
            <h1 className="text-2xl wrap-anywhere">{title}</h1>
            {description && <p className="mt-1.5 text-sm wrap-anywhere text-muted-foreground">{description}</p>}
          </div>
          {detail ? (
            base && (
              <Link
                href={{ pathname: '/ai', query: { base: base.id } }}
                className={buttonVariants({ size: 'lg', variant: 'outline' })}
              >
                <MessageSquarePlus />
                开始提问
              </Link>
            )
          ) : (
            <Button size="lg" disabled={!onCreate} onClick={onCreate}>
              <Plus />
              新建知识库
            </Button>
          )}
        </div>
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto px-6 pt-1 pb-6 xl:px-8">
        {children ?? <Loading text="正在加载…" className="py-12" />}
      </div>
    </div>
  )
}
