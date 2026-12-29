import 'server-only'
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { z } from 'zod'
import { sql } from '@/lib/db'
import { HttpError } from '@/lib/http'

export type LlamaSettings = { source: 'site' | 'personal'; last4: string | null }
type PersonalKey = { key: string; projectId: string; organizationId: string }
const defaults: LlamaSettings = { source: 'site', last4: null }

export async function getLlamaSettings(userId: string): Promise<LlamaSettings> {
  const [row] = await sql<LlamaSettings>('SELECT source, last4 FROM llamaparse_settings WHERE "userId" = $1', [userId])
  return row ?? defaults
}

function encryptionKey() {
  const value = process.env.LLAMA_KEY_ENCRYPTION_KEY?.trim()
  const key = Buffer.from(value ?? '', 'base64')
  if (key.length !== 32 || key.toString('base64') !== value) throw new HttpError(503, '站点尚未配置个人 Key 加密密钥')
  return key
}

// 每次保存使用新的随机数，并把密文绑定到登录账号。存储顺序为 IV、认证标签、密文。
function encrypt(userId: string, secret: Buffer, value: PersonalKey) {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret, iv)
  cipher.setAAD(Buffer.from(userId))
  const encrypted = Buffer.concat([cipher.update(JSON.stringify(value)), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64')
}

// 只供服务端复测、查额度和解析使用，不能把返回值传给客户端。
export async function getPersonalKey(userId: string): Promise<PersonalKey> {
  const [row] = await sql<{ credential: string }>('SELECT credential FROM llamaparse_settings WHERE "userId" = $1', [
    userId
  ])
  if (!row) throw new HttpError(404, '尚未保存个人 Key')
  const bytes = Buffer.from(row.credential, 'base64')
  const key = encryptionKey()
  try {
    const decipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12))
    decipher.setAAD(Buffer.from(userId))
    decipher.setAuthTag(bytes.subarray(12, 28))
    return JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)), decipher.final()]).toString())
  } catch {
    throw new HttpError(503, '无法读取已保存的个人 Key，请检查站点加密配置')
  }
}

const projects = z.object({
  items: z.tuple([z.object({ id: z.string().min(1), organization_id: z.string().min(1) })])
})

async function checkProject(key: string): Promise<PersonalKey> {
  const signal = AbortSignal.timeout(10_000)
  try {
    const response = await fetch('https://api.cloud.llamaindex.ai/api/v2/projects', {
      method: 'GET',
      headers: { Authorization: 'Bearer ' + key },
      signal,
      redirect: 'error',
      cache: 'no-store'
    })
    if (response.status === 429) throw new HttpError(429, 'LlamaCloud 限流，请稍后重试')
    if (response.status >= 500) throw new HttpError(503, 'LlamaCloud 暂不可用，请稍后重试')
    if (!response.ok) throw new HttpError(400, '无法验证个人 Key，请检查 Key 和项目权限')
    const [project] = projects.parse(await response.json()).items
    return { key, projectId: project.id, organizationId: project.organization_id }
  } catch (error) {
    if (error instanceof HttpError) throw error
    if (signal.aborted || (error instanceof Error && error.name === 'TimeoutError'))
      throw new HttpError(504, '连接 LlamaCloud 超时，请稍后重试')
    if (error instanceof SyntaxError || error instanceof z.ZodError)
      throw new HttpError(503, '无法确认所属项目，请检查是否使用项目 Key')
    throw new HttpError(503, '连接 LlamaCloud 失败，请检查网络后重试')
  }
}

export async function savePersonalKey(userId: string, input: string) {
  const key = typeof input === 'string' ? input.trim() : ''
  if (!/^[!-~]{5,512}$/.test(key)) throw new HttpError(400, '请填写有效的 LlamaCloud 项目 Key')
  const secret = encryptionKey()
  const credential = encrypt(userId, secret, await checkProject(key))
  const [settings] = await sql<LlamaSettings>(
    `INSERT INTO llamaparse_settings ("userId", source, last4, credential)
     VALUES ($1, 'personal', $2, $3)
     ON CONFLICT ("userId") DO UPDATE SET source = 'personal', last4 = EXCLUDED.last4, credential = EXCLUDED.credential
     RETURNING source, last4`,
    [userId, key.slice(-4), credential]
  )
  return settings
}

export async function testPersonalKey(userId: string) {
  const { key } = await getPersonalKey(userId)
  await checkProject(key)
  return getLlamaSettings(userId)
}

export async function switchSource(userId: string, source: LlamaSettings['source']) {
  if (source !== 'site' && source !== 'personal') throw new HttpError(400, '请选择解析来源')
  const [settings] = await sql<LlamaSettings>(
    'UPDATE llamaparse_settings SET source = $2 WHERE "userId" = $1 RETURNING source, last4',
    [userId, source]
  )
  if (!settings && source === 'personal') throw new HttpError(404, '请先保存个人 Key')
  return settings ?? defaults
}

export async function removePersonalKey(userId: string) {
  await sql('DELETE FROM llamaparse_settings WHERE "userId" = $1', [userId])
  return defaults
}
