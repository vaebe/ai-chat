'use client'

import '@/lib/date'
import { ThemeProvider } from 'next-themes'
import { ClerkProvider } from '@clerk/nextjs'
import { shadcn } from '@clerk/ui/themes'
import { Toaster } from '@/components/ui/sonner'
import { TooltipProvider } from '@/components/ui/tooltip'

// 复用 Clerk 的 shadcn 主题和原生表单、账户菜单。颜色随根节点的 CSS 变量同步更新。
const appearance = {
  theme: shadcn,
  cssLayerName: 'components',
  variables: {
    colorInput: 'var(--background)',
    colorModalBackdrop: 'var(--scrim)',
    colorSuccess: 'var(--success)',
    colorWarning: 'var(--gold)',
    colorRing: 'var(--ring)',
    borderRadius: 'var(--radius)'
  },
  elements: {
    cardBox: 'rounded-xl border shadow-soft',
    popoverBox: 'rounded-xl border shadow-panel',
    footerActionLink: { color: 'var(--gold)' }
  }
}

export function Providers({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider attribute="class" defaultTheme="system" enableSystem>
      <ClerkProvider appearance={appearance}>
        <TooltipProvider>{children}</TooltipProvider>
        <Toaster position="top-center" />
      </ClerkProvider>
    </ThemeProvider>
  )
}
