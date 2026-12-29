import { auth } from '@clerk/nextjs/server'
import { sendJson } from '@/lib/utils'

export async function GET() {
  await auth.protect()
  return sendJson({ data: 'hello world' })
}
