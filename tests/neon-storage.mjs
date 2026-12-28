import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'

// 只记录定位问题所需的信息，SDK 的原始异常可能包含签名或访问地址。
function reportFailure(error) {
  const cause = error.cause ?? error
  const response = cause.$response
  const contentType = response?.headers?.['content-type']?.split(';')[0]
  const status = cause.$metadata?.httpStatusCode ?? response?.statusCode
  console.error('存储验证失败', {
    time: new Date().toISOString(),
    code: error.code ?? error.name,
    status,
    response: ['text/html', 'application/xml', 'text/xml', 'application/json'].includes(contentType)
      ? contentType
      : '其他',
    hasRequestId: Boolean(cause.$metadata?.requestId)
  })
}

// 两个桶使用同一个随机路径，验证写入和删除不会互相影响。
async function verifyStorage() {
  const { getChatAttachments, getKnowledgeDocuments } = await import('../lib/object-storage.ts')
  const chat = getChatAttachments()
  const knowledge = getKnowledgeDocuments()
  assert.equal(chat.adapter.bucket, 'uploads')
  assert.equal(knowledge.adapter.bucket, 'rag')

  const key = `storage-check/${randomUUID()}.txt`
  const samples = new Map([
    [chat, 'AI Chat 对话附件上传测试。'],
    [knowledge, 'AI Chat 知识库原件上传测试。']
  ])
  console.log('验证路径', key)

  const pending = new Set()
  async function remove(files) {
    console.log(files.adapter.bucket, '删除测试文件并复查')
    await files.delete(key)
    const { items } = await files.list({ prefix: key })
    assert.ok(!items.some((item) => item.key === key))
    pending.delete(files)
    console.log(files.adapter.bucket, '测试文件已删除')
  }

  try {
    for (const [files, text] of samples) {
      const file = new File([text], 'check.txt', { type: 'text/plain' })
      console.log(files.adapter.bucket, '上传')
      await files.upload(key, file, { contentType: file.type })
      pending.add(files)
    }
    for (const [files, text] of samples) {
      console.log(files.adapter.bucket, '列出测试文件')
      const { items } = await files.list({ prefix: key })
      const item = items.find((entry) => entry.key === key)
      assert.equal(item?.size, Buffer.byteLength(text))
      console.log(files.adapter.bucket, '读回测试文件')
      const content = await (await files.download(key)).text()
      assert.ok(content === text, '读回内容不一致')
      console.log(files.adapter.bucket, key, item.size, 'bytes', content)
    }
    await remove(chat)
    const remaining = await (await knowledge.download(key)).text()
    assert.ok(remaining === samples.get(knowledge), '对话附件删除影响了知识库')
    console.log('删除对话附件后，知识库同名文件仍可读取')
  } finally {
    const cleanup = await Promise.allSettled([...pending].map(remove))
    assert.ok(
      cleanup.every((r) => r.status === 'fulfilled'),
      '测试文件清理失败'
    )
  }
}

if (process.argv.includes('--live')) {
  try {
    await verifyStorage()
  } catch (error) {
    reportFailure(error)
    process.exitCode = 1
  }
}
