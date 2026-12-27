import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PanelLeftClose, PanelLeftOpen } from 'lucide-react'
import { useUIStore } from '@/app/ai/store/ui-store'

function SidebarToggleIcon() {
  const showSidebar = useUIStore((state) => state.showSidebar)
  const setShowSidebar = useUIStore((state) => state.setShowSidebar)

  const label = showSidebar ? '关闭侧边栏' : '打开侧边栏'
  const Icon = showSidebar ? PanelLeftClose : PanelLeftOpen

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
        aria-expanded={showSidebar}
        aria-controls="chat-sidebar"
        onClick={() => setShowSidebar(!showSidebar)}
      >
        <Icon />
      </TooltipTrigger>
      <TooltipContent side="right">{label}</TooltipContent>
    </Tooltip>
  )
}

export { SidebarToggleIcon }
export default SidebarToggleIcon
