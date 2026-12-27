'use client'

import { useSyncExternalStore } from 'react'
import { ChevronDown, Monitor, Moon, Sun } from 'lucide-react'
import { useTheme } from 'next-themes'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { cn } from '@/lib/utils'

const themes = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Monitor }
]

const noopSubscribe = () => () => {}

export function ThemeSwitch({ compact = false }: { compact?: boolean }) {
  const { theme, setTheme } = useTheme()
  // 触发器用 CSS 反映当前明暗，客户端挂载后再标记用户实际选择的模式。
  const mounted = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  )
  const current = mounted ? theme : undefined
  const label = themes.find((item) => item.value === current)?.label

  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={<Button variant="ghost" size={compact ? 'icon-lg' : 'default'} />}
        aria-label={label ? `切换主题，当前${label}` : '切换主题'}
        className={cn('h-10 shrink-0 gap-2 font-normal text-secondary-foreground', compact ? 'w-10 px-0' : 'px-3')}
      >
        <Sun className="size-[18px] text-gold dark:hidden" />
        <Moon className="hidden size-[18px] text-gold dark:block" />
        {!compact && (
          <span className="flex items-center gap-1.5">
            <span className="dark:hidden">浅色</span>
            <span className="hidden dark:inline">深色</span>
            <ChevronDown className="size-3.5" />
          </span>
        )}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" sideOffset={6} className="w-40">
        <DropdownMenuRadioGroup value={current ?? 'system'} onValueChange={setTheme} aria-label="选择主题">
          {themes.map(({ value, label, icon: Icon }) => (
            <DropdownMenuRadioItem closeOnClick value={value} key={value}>
              <Icon className="text-gold" />
              {label}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
