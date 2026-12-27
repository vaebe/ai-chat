import Link from 'next/link'
import { Brand } from '@/components/brand'
import { ThemeSwitch } from '@/components/theme-switch'

export function AuthPage({ children }: { children: React.ReactNode }) {
  return (
    <div className="mx-auto flex min-h-screen w-full max-w-6xl flex-col">
      <header className="mx-8 flex h-20 items-center justify-between border-b border-gold/25">
        <Link href="/" aria-label="AI Chat 首页">
          <Brand />
        </Link>
        <ThemeSwitch />
      </header>
      <main className="flex flex-1 items-center justify-center px-3 pt-8 pb-16">{children}</main>
    </div>
  )
}
