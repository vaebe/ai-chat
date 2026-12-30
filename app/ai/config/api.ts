import { request } from '@/lib/request'
import type { LlamaSettings } from '@/app/api/config/llamaparse'
import type { ProjectQuota } from './quota'

const endpoint = '/api/config/llamaparse'

export function readLlamaSettings() {
  return request.get<LlamaSettings>(`${endpoint}/settings`)
}

export function setLlamaSource(source: LlamaSettings['source']) {
  return request.post<LlamaSettings>(`${endpoint}/settings`, { source })
}

export function testLlamaKey() {
  return request.post<LlamaSettings>(`${endpoint}/test`)
}

export function removeLlamaKey() {
  return request.post<LlamaSettings>(`${endpoint}/remove-key`)
}

export function readQuota() {
  return request.get<ProjectQuota>(endpoint)
}

export function saveKey(key: string) {
  return request.post<LlamaSettings>(endpoint, { key })
}
