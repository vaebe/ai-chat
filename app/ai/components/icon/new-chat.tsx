import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { SquarePen } from 'lucide-react'
import { useRouter, usePathname } from 'next/navigation'

function NewChat({ compact, className }: { compact: boolean; className: string }) {
  const router = useRouter()
  const pathname = usePathname()

  function newChat() {
    if (pathname === '/ai' && !window.location.search) {
      return
    }

    router.replace('/ai')
  }

  return (
    <Tooltip disabled={!compact}>
      <TooltipTrigger
        render={<Button variant="ghost" size={compact ? 'icon-lg' : 'default'} className={className} />}
        aria-label="开启新对话"
        aria-current={pathname === '/ai' ? 'page' : undefined}
        onClick={newChat}
      >
        <SquarePen className="size-4.5" />
        {!compact && <span>开启新对话</span>}
      </TooltipTrigger>
      {compact && <TooltipContent side="right">开启新对话</TooltipContent>}
    </Tooltip>
  )
}

export { NewChat }
export default NewChat
