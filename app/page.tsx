import Link from 'next/link'
import { ArrowDown, ArrowRight, ArrowUp, ArrowUpRight, Globe, MessageSquare, Zap } from 'lucide-react'
import { BookLandscape } from '@/components/book-landscape'
import { Brand } from '@/components/brand'
import { ThemeSwitch } from '@/components/theme-switch'
import { buttonVariants } from '@/components/ui/button'
import { cn } from '@/lib/utils'

const container = 'mx-auto w-[88%] max-w-6xl'
const heading = 'text-[26px] leading-snug'
const ghost = buttonVariants({ variant: 'ghost' })
const outlined = cn(ghost, 'gap-3 rounded-[2px] border border-gold text-gold hover:bg-gold/7 hover:text-gold')

function HomeHeader() {
  return (
    <header className="sticky top-0 z-30 bg-background bg-fixed [background-image:var(--ground)]">
      <nav
        aria-label="主导航"
        className={`${container} flex h-(--nav-height) items-center justify-between gap-1 border-b border-gold/25`}
      >
        <Link href="/" className="shrink-0 hover:text-gold">
          <Brand />
        </Link>
        <div className="flex items-center gap-3">
          <ThemeSwitch />
          <span className="mx-0.5 h-4 w-px bg-border" />
          <Link href="/sign-in" className={cn(ghost, 'h-10 px-3 font-normal')}>
            登录
          </Link>
        </div>
      </nav>
    </header>
  )
}

function HeroSection() {
  return (
    <section className="relative grid min-h-[calc(100vh-var(--nav-height))] animate-rise grid-cols-[47%_53%] items-center pt-6 pb-16">
      <div>
        <h1 className="text-[clamp(2rem,5.23vw,4.125rem)] leading-[1.35]">
          功能完整的
          <br />
          现代化 <span className="font-display text-[1.14em] leading-none">AI</span> 助手
        </h1>
        <p className="mt-5 mb-8 leading-[1.9] text-secondary-foreground">
          支持实时流式响应、联网搜索
          <br />与 GitHub 代码分析。
        </p>
        <Link href="/ai" className={cn(buttonVariants({ size: 'lg' }), 'h-13 gap-6 text-base has-[>svg]:px-7')}>
          开始聊天 <ArrowRight className="size-5" aria-hidden />
        </Link>
      </div>
      <BookLandscape className="ml-[-7%] w-[114%] max-w-none text-gold" />
      <div className="absolute inset-x-0 bottom-5 flex items-center gap-5 before:h-px before:flex-1 before:bg-gold/25 after:h-px after:flex-1 after:bg-gold/25">
        <a href="#preview" className={cn(ghost, 'h-10 text-[13px] font-normal text-gold hover:text-gold')}>
          界面预览 <ArrowDown aria-hidden />
        </a>
      </div>
    </section>
  )
}

function PreviewSection() {
  return (
    <section id="preview" className="scroll-mt-(--nav-height) pt-11 text-center">
      <h2 className={heading}>界面预览</h2>
      <p className="mt-2 mb-6 text-[15px] leading-relaxed text-secondary-foreground">
        基于 Next.js 16 和 Vercel AI SDK 构建，提供流畅的对话体验。
      </p>
      <article
        aria-label="示例对话"
        className="mx-auto max-w-[780px] rounded-xl border border-gold/25 bg-card px-[min(8%,62px)] py-6 text-left text-[15px] leading-[1.9] shadow-soft [background-image:var(--ground)]"
      >
        <p className="mb-6 ml-auto w-fit max-w-[88%] rounded-xl rounded-br-[3px] border bg-card px-4 py-2.5">
          想为一家临河的书店写一段序言，名字叫「慢读」。希望读起来安静一点。
        </p>
        <Brand className="text-xl text-gold" />
        <h3 className="mt-4 text-xl">慢读，在河边</h3>
        <p className="my-2.5">推门时，先听见的是水声。沿河的窗开着，风把桌上的书翻过一页，又停下来，像在等人读完。</p>
        <p>这里的书按我们相遇的顺序摆放。一本在旧街上买来，一本是朋友寄的，还有一本，封面上留着一圈浅浅的茶渍。</p>
        <blockquote className="mt-3.5 border-l border-gold pl-3.5 font-serif text-[17px] font-medium text-secondary-foreground">
          你可以从任何一页开始读。靠窗的位置，留给不赶时间的人。
        </blockquote>
        <Link
          href="/ai"
          className={cn(
            ghost,
            'mt-6 h-12 w-full justify-between rounded-xl border border-border font-normal text-muted-foreground has-[>svg]:px-4'
          )}
        >
          询问任何问题？ <ArrowUp className="size-[18px]" aria-hidden />
        </Link>
      </article>
    </section>
  )
}

const features = [
  { icon: MessageSquare, title: '智能对话', description: '自然流畅的交流体验，智能理解上下文。' },
  { icon: Zap, title: '极速响应', description: '实时流式传输，即刻呈现 AI 思考结果。' },
  { icon: Globe, title: '联网搜索', description: '集成全网搜索能力，获取最新资讯与答案。' }
]

function FeaturesSection() {
  return (
    <section className="py-14 text-center">
      <h2 className={heading}>简单，却不简单</h2>
      <div className="mt-10 grid grid-cols-3 divide-x divide-gold/25 text-left">
        {features.map(({ icon: Icon, title, description }) => (
          <article key={title} className="px-6 first:pl-0 last:pr-0">
            <h3 className="flex items-center gap-2.5 text-lg">
              <Icon className="size-5 text-gold" aria-hidden />
              {title}
            </h3>
            <p className="mt-2 text-sm leading-[1.8] text-secondary-foreground">{description}</p>
          </article>
        ))}
      </div>
    </section>
  )
}

function CTASection() {
  return (
    <section className="border border-gold/45 px-5 py-11 text-center outline outline-offset-[-6px] outline-gold/25 [background-image:var(--ground)]">
      <h2 className={heading}>
        开启您的 <span className="font-display text-[1.14em] leading-none">AI</span> 之旅
      </h2>
      <p className="mt-2 mb-6 text-[15px] text-secondary-foreground">现在注册，立即体验。</p>
      <Link href="/ai" className={cn(outlined, 'h-11 has-[>svg]:px-6')}>
        免费开始 <ArrowRight aria-hidden />
      </Link>
    </section>
  )
}

function Footer() {
  return (
    <footer className={`${container} flex items-center gap-3 py-6 text-sm text-muted-foreground`}>
      <Link href="/" className="text-foreground hover:text-gold">
        <Brand className="text-[22px]" />
      </Link>
      © 2026
      <a
        href="https://github.com/vaebe/ai-chat"
        target="_blank"
        rel="noopener noreferrer"
        className="ml-auto inline-flex items-center gap-1.5 py-2 text-secondary-foreground hover:text-gold"
      >
        GitHub <ArrowUpRight className="size-4" aria-hidden />
      </a>
    </footer>
  )
}

export default function Home() {
  return (
    <div className="[--nav-height:5.125rem]">
      <HomeHeader />
      <main className={container}>
        <HeroSection />
        <PreviewSection />
        <FeaturesSection />
        <CTASection />
      </main>
      <Footer />
    </div>
  )
}
