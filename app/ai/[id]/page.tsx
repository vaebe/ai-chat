'use client'

import { useParams } from 'next/navigation'
import Link from 'next/link'
import { useMessageOperations } from '@/app/ai/hooks/use-message-operations'
import { MessageList } from './components/message-list'
import { MessageComposer } from '../components/message-composer'
import { ResourceStatus } from '@/app/ai/components/resource'

function ChatContent({ conversationId }: { conversationId: string }) {
  const {
    messages,
    initialFiles,
    status,
    stage,
    scope,
    loading,
    error,
    unavailable,
    saving,
    cancelling,
    reload,
    changeScope,
    submit,
    stop
  } = useMessageOperations(conversationId)

  if (unavailable) {
    return (
      <div className="flex flex-1 animate-rise flex-col items-center justify-center gap-4">
        <p className="font-serif text-xl font-medium">对话不存在或已删除</p>
        <Link className="text-sm text-gold underline-offset-4 hover:underline" href="/ai" replace>
          开启新对话
        </Link>
      </div>
    )
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <MessageList messages={messages} status={status} loading={loading} stage={stage} />
      {error && <ResourceStatus error={error} refresh={reload} />}
      {scope && (
        <MessageComposer
          compact
          draftId={conversationId}
          initialFiles={initialFiles}
          status={status}
          scope={scope}
          disabled={loading || saving || !!error || cancelling}
          onChangeScope={changeScope}
          onSubmit={submit}
          onStop={stop}
          className="mx-auto mt-2 mb-6 w-[88%] max-w-184 shrink-0"
        />
      )}
    </div>
  )
}

export default function Page() {
  const conversationId = useParams<{ id: string }>().id
  return <ChatContent key={conversationId} conversationId={conversationId} />
}
