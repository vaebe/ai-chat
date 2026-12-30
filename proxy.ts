import { HttpError } from '@/lib/http'
import { sendError } from '@/lib/response'
import { clerkMiddleware } from '@clerk/nextjs/server'

export default clerkMiddleware(async (auth, req) => {
  const { pathname } = req.nextUrl
  if (pathname === '/' || /^\/sign-(?:in|up)(?:\/|$)/.test(pathname)) return
  // 任务入口由处理器独立校验服务凭据。
  if (pathname === '/api/knowledge/jobs') return

  // 页面、聊天流和附件跳转保留原有鉴权行为。
  const jsonApi =
    (pathname === '/api' || pathname.startsWith('/api/')) &&
    pathname !== '/api/chat' &&
    !(pathname === '/api/chat/attachments' && req.method === 'GET')
  if (jsonApi && !(await auth()).userId) return sendError(new HttpError(401, '请先登录'))

  // 提前引导未登录用户，受保护的接口和服务端操作仍需自行鉴权。
  await auth.protect()
})

export const config = {
  matcher: [
    // Skip Next.js internals and all static files, unless found in search params
    '/((?!_next|[^?]*\\.(?:html?|css|js(?!on)|jpe?g|webp|png|gif|svg|ttf|woff2?|ico|csv|docx?|xlsx?|zip|webmanifest)).*)',
    // Always run for API routes
    '/(api|trpc)(.*)'
  ]
}
