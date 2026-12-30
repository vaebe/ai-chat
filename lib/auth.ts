import 'server-only'
import { auth } from '@clerk/nextjs/server'
import { HttpError } from '@/lib/http'

export async function requireUserId() {
  const { userId } = await auth()
  if (!userId) throw new HttpError(401, '请先登录')
  return userId
}
