'use server'

import { authorized } from '@/app/ai/knowledge/server/response'
import {
  getLlamaSettings,
  removePersonalKey,
  switchSource,
  testPersonalKey,
  type LlamaSettings
} from '@/app/ai/config/server/llamaparse'

export async function readLlamaSettings() {
  return authorized(getLlamaSettings, '个人配置读取失败，请重试')
}

export async function testLlamaKey() {
  return authorized(testPersonalKey, '连接测试失败，请重试')
}

export async function setLlamaSource(source: LlamaSettings['source']) {
  return authorized((userId) => switchSource(userId, source), '来源切换失败，请重试')
}

export async function removeLlamaKey() {
  return authorized(removePersonalKey, '个人 Key 移除失败，请重试')
}
