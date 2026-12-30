import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'

function SidebarToggleIcon({ expanded, onToggle }: { expanded: boolean; onToggle: () => void }) {
  const label = expanded ? '关闭侧边栏' : '打开侧边栏'
  const Icon = expanded ? PanelLeftClose : PanelLeftOpen

  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <Button
            variant="ghost"
            size="icon"
            className="text-secondary-foreground aria-expanded:bg-transparent aria-expanded:text-secondary-foreground aria-expanded:hover:bg-accent"
          />
        }
        aria-label={label}
        aria-expanded={expanded}
        aria-controls="chat-sidebar"
        onClick={onToggle}
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}

export { SidebarToggleIcon }
export default SidebarToggleIcon
