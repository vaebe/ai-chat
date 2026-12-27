import Link from 'next/link'
import { UserButton } from '@clerk/nextjs'
import { Brand } from '@/components/brand'
import { Separator } from '@/components/ui/separator'
import { ThemeSwitch } from '@/components/theme-switch'
import { SidebarToggleIcon } from '@/app/ai/components/icon/sidebar-toggle'
import { NewChat } from '@/app/ai/components/icon/new-chat'
import { ConversationList } from './conversation/list'
import { useUIStore } from '@/app/ai/store/ui-store'
import { cn } from '@/lib/utils'

function LayoutSidebar() {
  const compact = useUIStore((state) => !state.showSidebar)

  return (
    <aside
      id="chat-sidebar"
      aria-label="聊天导航"
      className={cn(
        'flex shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground',
        compact ? 'w-16 px-3' : 'w-[clamp(13.5rem,24vw,16.625rem)] px-3.5'
      )}
    >
      <div
        className={cn(
          'flex shrink-0 items-center',
          compact ? 'flex-col gap-4 pt-6 pb-3' : 'h-19 justify-between pl-1.5'
        )}
      >
        <Link href="/" aria-label="AI Chat 首页" className="inline-flex rounded-md">
          <Brand compact={compact} className="text-2xl" />
        </Link>
        <SidebarToggleIcon />
      </div>

      <NewChat compact={compact} />
      <div className={cn('flex min-h-0 flex-1 flex-col', compact && 'hidden')}>
        <div className="mx-2 mt-7 mb-2.5 flex items-center gap-3 text-xs text-muted-foreground">
          历史对话
          <Separator className="min-w-0 flex-1" />
        </div>
        <ConversationList />
      </div>
      <div
        className={cn(
          'mt-auto flex shrink-0 items-center gap-3 border-t py-3.5',
          compact ? 'flex-col-reverse' : 'justify-between pl-1.5'
        )}
      >
        <UserButton />
        <ThemeSwitch compact />
      </div>
    </aside>
  )
}

export { LayoutSidebar }
export default LayoutSidebar
