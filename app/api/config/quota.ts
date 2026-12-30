import 'server-only'
import { z } from 'zod'
import { getLlamaSettings, getPersonalKey } from '@/app/api/config/llamaparse'

const monthly = 'limit_monthly_usage_credits'
const metrics = z.object({
  group_by: z.tuple([z.literal('project_id')]),
  buckets: z.tuple([
    z.object({
      dimensions: z.object({ project_id: z.string() }),
      total_credits: z.number().nonnegative()
    })
  ])
})
const limits = z.object({
  items: z.array(
    z.object({
      source_type: z.string(),
      source_id: z.string(),
      configuration_type: z.string(),
      status: z.string(),
      configuration_value: z.object({ numerator: z.number().nonnegative() })
    })
  )
})

export async function getProjectQuota(userId: string) {
  if ((await getLlamaSettings(userId)).source !== 'personal') return null
  const { key, projectId, organizationId } = await getPersonalKey(userId)
  const signal = AbortSignal.timeout(10_000)
  async function read(path: string, params: Record<string, string>) {
    const response = await fetch(
      'https://api.cloud.llamaindex.ai/api/v1/beta/' + path + '?' + new URLSearchParams(params),
      {
        method: 'GET',
        headers: { Authorization: 'Bearer ' + key },
        signal,
        redirect: 'error',
        cache: 'no-store'
      }
    )
    return response.ok ? response.json() : null
  }

  // LlamaCloud 的用量按 UTC 日期汇总，月初和今天都包含在查询范围内。
  const updatedAt = new Date().toISOString()
  const [usage, quota] = await Promise.all([
    read('usage-metrics/aggregate', {
      organization_id: organizationId,
      project_id: projectId,
      group_by: 'project_id',
      day_on_or_after: updatedAt.slice(0, 8) + '01',
      day_on_or_before: updatedAt.slice(0, 10)
    }).catch(() => null),
    read('quota-management', { source_type: 'project', source_id: projectId, configuration_type: monthly }).catch(
      () => null
    )
  ])
  const bucket = metrics.safeParse(usage).data?.buckets[0]
  const result = projectQuota(projectId, bucket, limits.safeParse(quota).data?.items)
  return result && { ...result, updatedAt }
}

export function projectQuota(
  projectId: string,
  bucket: z.infer<typeof metrics>['buckets'][number] | undefined,
  items: z.infer<typeof limits>['items'] = []
) {
  if (!bucket || bucket.dimensions.project_id !== projectId) return null
  const used = bucket.total_credits
  const active = items.filter(
    (item) =>
      item.source_type === 'project' &&
      item.source_id === projectId &&
      item.configuration_type === monthly &&
      item.status === 'ACTIVE'
  )
  const limit = active.length === 1 ? active[0].configuration_value.numerator : null
  return { used, remaining: limit === null ? null : Math.max(0, limit - used) }
}
