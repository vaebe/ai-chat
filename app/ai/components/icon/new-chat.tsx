import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { cn } from '@/lib/utils'
import { SquarePen } from 'lucide-react'
import { useRouter, usePathname } from 'next/navigation'

function NewChat({ compact }: { compact: boolean }) {
  const router = useRouter()
  const pathname = usePathname()

  function newChat() {
    if (pathname === '/ai') {
      return
    }

    router.replace('/ai')
  }

  return (
    <Tooltip disabled={!compact}>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size={compact ? 'icon-lg' : 'default'}
            className={cn(
              'border-gold/25 bg-accent text-gold hover:border-gold hover:bg-gold/15 hover:text-gold dark:hover:bg-gold/15',
              !compact && 'h-11 w-full'
            )}
          />
        }
        aria-label="开启新对话"
        onClick={newChat}
      >
        <SquarePen data-icon={compact ? undefined : 'inline-start'} />
        {!compact && <span>开启新对话</span>}
      </TooltipTrigger>
      {compact && <TooltipContent side="right">开启新对话</TooltipContent>}
    </Tooltip>
  )
}

export { NewChat }
export default NewChat
