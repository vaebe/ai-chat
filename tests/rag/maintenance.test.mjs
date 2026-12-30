import './paths.mjs'
import assert from 'node:assert/strict'
import { test } from 'node:test'

const { expiredChatAttachments, chatObjectKey, orphanedChatAttachments } =
  await import('@/app/api/chat/attachments/keys')

test('聊天清理只核对超过 24 小时的合法附件，保留刚到期、时间异常及其他目录的文件', () => {
  const cutoff = Date.parse('2026-12-01T00:00:00Z')
  const now = Date.parse('2026-12-02T00:00:00Z')
  const digest = 'a'.repeat(64)
  const old = `messages/first/${digest}`
  const items = [
    { key: old, lastModified: cutoff - 1 },
    { key: `messages/boundary/${digest}`, lastModified: cutoff },
    { key: `messages/recent/${digest}`, lastModified: cutoff + 1 },
    { key: `messages/unknown/${digest}` },
    { key: `messages/zero/${digest}`, lastModified: 0 },
    { key: `documents/first/${digest}`, lastModified: cutoff - 1 },
    { key: 'messages/first/other', lastModified: cutoff - 1 }
  ]
  assert.deepEqual(expiredChatAttachments(items, now), new Map([['first', new Set([old])]]))
})

test('同一轮只保留落库引用，清掉重传后弃用和没有消息的附件', () => {
  const file = {
    type: 'file',
    mediaType: 'text/plain',
    filename: '手册.txt',
    url: `/api/chat/attachments?message=turn&file=1700000000000-0-12-${'b'.repeat(64)}`
  }
  const kept = chatObjectKey('user', 'chat', 'turn', file)
  const discarded = chatObjectKey('user', 'chat', 'turn', { ...file, filename: '草稿.txt' })
  const missing = `messages/absent/${'c'.repeat(64)}`
  const candidates = new Map([
    ['turn', new Set([kept, discarded])],
    ['absent', new Set([missing])]
  ])
  const message = {
    id: 'turn',
    userId: 'user',
    conversationId: 'chat',
    conversation: { userId: 'user' },
    parts: JSON.stringify([file])
  }
  assert.deepEqual(orphanedChatAttachments(candidates, [message]), { keys: [discarded, missing], skipped: 0 })
})

test('消息与会话的账号不一致、内容损坏或附件属于另一轮时整轮跳过', () => {
  const message = { userId: 'user', conversationId: 'chat', conversation: { userId: 'user' } }
  const url = `/api/chat/attachments?message=other&file=1700000000000-0-12-${'b'.repeat(64)}`
  const records = [
    { ...message, id: 'owner', conversation: { userId: 'another' }, parts: '[{"type":"text","text":"你好"}]' },
    { ...message, id: 'broken', parts: '{' },
    { ...message, id: 'turn', parts: JSON.stringify([{ type: 'file', mediaType: 'text/plain', url }]) }
  ]
  const candidates = new Map(records.map(({ id }) => [id, new Set([`messages/${id}/${'a'.repeat(64)}`])]))
  assert.deepEqual(orphanedChatAttachments(candidates, records), { keys: [], skipped: 3 })
})
