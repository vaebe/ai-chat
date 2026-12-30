import './paths.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { projectQuota } = await import('@/app/api/config/quota')

const usage = { dimensions: { project_id: 'project-a' }, total_credits: 1240 }
const monthly = {
  source_type: 'project',
  source_id: 'project-a',
  configuration_type: 'limit_monthly_usage_credits',
  configuration_value: { numerator: 5000 },
  status: 'ACTIVE'
}

test('按当前项目生效的月上限计算剩余额度，已超额时剩余为零', () => {
  const limits = [monthly, { ...monthly, source_id: 'project-b' }, { ...monthly, status: 'INACTIVE' }]
  assert.deepEqual(projectQuota('project-a', usage, limits), { used: 1240, remaining: 3760 })
  assert.deepEqual(projectQuota('project-a', { ...usage, total_credits: 6000 }, limits), { used: 6000, remaining: 0 })
})

test('无法确认项目月上限时只报告已用点数，缺少当前项目用量时不报告额度', () => {
  const usedOnly = { used: 1240, remaining: null }
  assert.deepEqual(projectQuota('project-a', usage, undefined), usedOnly)
  assert.deepEqual(projectQuota('project-a', usage, [monthly, monthly]), usedOnly)
  assert.equal(projectQuota('project-a', undefined, [monthly]), null)
  assert.equal(projectQuota('project-b', usage, [monthly]), null)
})
