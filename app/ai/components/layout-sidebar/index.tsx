import { useState } from 'react'
import Link from 'next/link'
import { usePathname } from 'next/navigation'
import { BookOpenText, Settings2 } from 'lucide-react'
import { UserButton } from '@clerk/nextjs'
import { Brand } from '@/components/brand'
import { Separator } from '@/components/ui/separator'
import { ThemeSwitch } from '@/components/theme-switch'
import { SidebarToggleIcon } from '@/app/ai/components/icon/sidebar-toggle'
import { NewChat } from '@/app/ai/components/icon/new-chat'
import { ConversationList } from './conversation/list'
import { cn } from '@/lib/utils'

function LayoutSidebar({ pending = false }: { pending?: boolean }) {
  const [compact, setCompact] = useState(false)
  const pathname = usePathname()
  const navItem = cn(
    'flex shrink-0 items-center gap-3 rounded-lg border-0 text-sm font-medium text-sidebar-foreground transition-colors hover:bg-gold/7 dark:hover:bg-gold/10 aria-[current=page]:bg-sidebar-accent aria-[current=page]:text-gold',
    compact ? 'size-10 justify-center' : 'h-10 w-full justify-start px-2.5'
  )

  return (
    <aside
      id="chat-sidebar"
      aria-label="聊天导航"
      className={cn(
        'flex shrink-0 flex-col border-r bg-sidebar text-sidebar-foreground',
        compact ? 'w-16 px-3' : 'w-[clamp(10.5rem,24vw,16.625rem)] px-3.5'
      )}
    >
      <div
        className={cn(
          'flex shrink-0 items-center',
          compact ? 'flex-col gap-4 pt-6 pb-3' : 'h-19 justify-between gap-2 pl-1.5'
        )}
      >
        <Link href="/" aria-label="AI Chat 首页" className="inline-flex min-w-0 rounded-md">
          {/* 只展示图标所在的第一行，放不下的名称会整块移出可见区域。 */}
          <Brand
            compact={compact}
            className="h-[1.08em] min-w-0 shrink flex-wrap overflow-clip text-2xl leading-none"
          />
        </Link>
        <SidebarToggleIcon expanded={!compact} onToggle={() => setCompact(!compact)} />
      </div>

      <nav aria-label="快捷入口" className="flex shrink-0 flex-col gap-1">
        <NewChat compact={compact} className={navItem} />
        <Link
          href="/ai/knowledge"
          aria-current={pathname.startsWith('/ai/knowledge') ? 'page' : undefined}
          aria-label="我的知识库"
          title={compact ? '我的知识库' : undefined}
          className={navItem}
        >
          <BookOpenText className="size-4.5" />
          {!compact && '我的知识库'}
        </Link>
        <Link
          href="/ai/config"
          aria-current={pathname === '/ai/config' ? 'page' : undefined}
          aria-label="个人配置"
          title={compact ? '个人配置' : undefined}
          className={navItem}
        >
          <Settings2 className="size-4.5" />
          {!compact && '个人配置'}
        </Link>
      </nav>
      <div className={cn('flex min-h-0 flex-1 flex-col', compact && 'hidden')}>
        <div className="mx-2 mt-6 mb-2 flex items-center gap-3 text-xs text-muted-foreground">
          历史对话
          <Separator className="min-w-0 flex-1" />
        </div>
        {!pending && <ConversationList />}
      </div>
      <div
        className={cn(
          'mt-auto flex shrink-0 items-center gap-3 border-t py-3.5',
          compact ? 'flex-col-reverse' : 'justify-between pl-1.5'
        )}
      >
        {!pending && <UserButton />}
        <ThemeSwitch compact />
      </div>
    </aside>
  )
}

export { LayoutSidebar }
export default LayoutSidebar
