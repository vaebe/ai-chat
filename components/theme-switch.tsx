'use client'

import { useTheme } from 'next-themes'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { useSyncExternalStore } from 'react'

const noopSubscribe = () => () => {}

// 服务端和浏览器首次渲染时都先显示占位内容，避免主题不一致。
export function useHydratedTheme() {
  const theme = useTheme()
  const mounted = useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false
  )
  return mounted ? theme : null
}

export function ThemeSwitch() {
  const theme = useHydratedTheme()
  if (!theme) {
    return null
  }

  const { setTheme, resolvedTheme } = theme
  const isDark = resolvedTheme === 'dark'

  function themeChange(checked: boolean) {
    setTheme(checked ? 'dark' : 'light')
  }

  return (
    <div className="flex items-center space-x-2">
      <Switch id="theme-switch" className="cursor-pointer" checked={isDark} onCheckedChange={themeChange} />
      <Label htmlFor="theme-switch">{isDark ? '深色' : '浅色'}</Label>
    </div>
  )
}
