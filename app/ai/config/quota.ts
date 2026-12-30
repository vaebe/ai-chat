import type { getProjectQuota } from '@/app/api/config/quota'

export type ProjectQuota = Awaited<ReturnType<typeof getProjectQuota>>

export function quotaLabel(quota: ProjectQuota) {
  if (!quota) return '额度暂不可见'
  const { used, remaining } = quota
  const points = (remaining ?? used).toLocaleString('zh-CN', { maximumSignificantDigits: 12 })
  if (remaining === null) return `本月项目已用 ${points} 点`
  return `本月项目剩余额度 ${points} 点 · 项目共享`
}
