import { request } from '@/lib/request'
import type { LlamaSettings } from './server/llamaparse'
import type { ProjectQuota } from './quota'

const endpoint = '/api/config/llamaparse'

export function readQuota() {
  return request.get<ProjectQuota>(endpoint)
}

export function saveKey(key: string) {
  return request.post<LlamaSettings>(endpoint, { key })
}
