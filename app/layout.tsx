import './globals.css'
import { Cormorant_Garamond, Noto_Sans_SC, Noto_Serif_SC } from 'next/font/google'
import { cn } from '@/lib/utils'
import Script from 'next/script'
import { Providers } from './providers'
import { Metadata } from 'next'

const sans = Noto_Sans_SC({ variable: '--font-noto-sans', preload: false })
const serif = Noto_Serif_SC({ variable: '--font-noto-serif', preload: false })
const display = Cormorant_Garamond({ variable: '--font-cormorant', subsets: ['latin'] })

export const metadata: Metadata = {
  title: 'AI Chat',
  description:
    '我是 Vaebe，一名全栈开发者，专注于前端技术。我的主要技术栈是 Vue 及其全家桶，目前也在使用 React 来构建项目，比如这个 AI Chat，它使用 Next.js。',
  icons: {
    icon: [
      {
        url: '/favicon/favicon-96x96.png',
        sizes: '96x96',
        type: 'image/png'
      },
      {
        url: '/favicon/favicon.svg',
        type: 'image/svg+xml'
      }
    ],
    shortcut: ['/favicon/favicon.ico']
  },
  manifest: '/favicon/site.webmanifest',
  alternates: {
    types: {
      'application/rss+xml': '/feed.xml'
    }
  }
}

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="zh-CN" className={cn(sans.variable, serif.variable, display.variable)} suppressHydrationWarning>
      <Script src="//busuanzi.ibruce.info/busuanzi/2.3/busuanzi.pure.mini.js" strategy="lazyOnload" />
      <body className="flex min-h-screen flex-col">
        <Providers>{children}</Providers>
      </body>
    </html>
  )
}
