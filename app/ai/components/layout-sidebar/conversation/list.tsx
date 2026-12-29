import { useEffect } from 'react'
import { ChevronDown } from 'lucide-react'
import { Loading } from '@/components/loading'
import { Button } from '@/components/ui/button'
import { Pagination, PaginationContent, PaginationItem, PaginationLink } from '@/components/ui/pagination'
import { useConversationStore } from '@/app/ai/store/conversation-store'
import { ConversationItem } from './item'
import { useParams } from 'next/navigation'

export const ConversationList = () => {
  const { id } = useParams()
  const conversationList = useConversationStore((state) => state.conversationList)
  const status = useConversationStore((state) => state.conversationListStatus)
  const hasMore = useConversationStore((state) => state.hasMoreConversations)
  const fetchConversationList = useConversationStore((state) => state.fetchConversationList)

  useEffect(() => {
    void fetchConversationList()
  }, [fetchConversationList])

  return (
    <nav aria-label="历史对话" className="min-h-0 flex-1 space-y-0.5 overflow-y-auto overscroll-contain pb-4">
      {conversationList.map((item) => (
        <ConversationItem key={item.id} item={item} isActive={id === item.id} />
      ))}
      {status === 'loading' && <Loading text="加载中..." size="sm" className="p-3" />}
      {status === 'error' && (
        <div role="alert" className="flex items-center justify-between px-2 py-2 text-sm text-muted-foreground">
          加载对话失败
          <Button type="button" variant="link" size="sm" onClick={() => fetchConversationList(hasMore)}>
            重试
          </Button>
        </div>
      )}
      {status === 'success' && !conversationList.length && !hasMore && (
        <p className="px-2 py-3 text-sm text-muted-foreground">暂无对话</p>
      )}
      {status === 'success' && hasMore && (
        <Pagination aria-label="历史对话分页" className="mt-1">
          <PaginationContent className="w-full">
            <PaginationItem className="w-full">
              <PaginationLink
                size="default"
                className="w-full justify-start"
                onClick={() => fetchConversationList(true)}
              >
                <ChevronDown data-icon="inline-start" />
                加载更多
              </PaginationLink>
            </PaginationItem>
          </PaginationContent>
        </Pagination>
      )}
    </nav>
  )
}
