import './offline.mjs'
import assert from 'node:assert/strict'
import test from 'node:test'

const { prepareChatFile } = await import('@/app/ai/components/chat-image')

const mb = 1024 * 1024

test('聊天附件在图片压缩前按类型区分边界，符合要求时直接保留原件', async () => {
  for (const [type, limit] of [
    ['image/jpeg', 1],
    ['image/gif', 1],
    ['application/pdf', 5],
    ['text/plain', 1]
  ]) {
    const file = new File([new Uint8Array(limit * mb)], '原件', { type })
    assert.equal(await prepareChatFile(file), file)
    if (!type.startsWith('image/')) {
      await assert.rejects(prepareChatFile(new File([file, '!'], '超限', { type })), new RegExp(limit + ' MB'))
    }
  }
})

test('超限动画不截为首帧，损坏的 PNG 不会一直占用处理队列', async () => {
  const data = new Uint8Array(mb + 1)
  for (const [type, header] of [
    ['image/gif', 'GIF89a'],
    ['image/avif', '0000ftypavis'],
    ['image/webp', 'RIFF0000WEBPVP8X0000\x02'],
    ['image/png', '\x89PNG\r\n\x1a\n\0\0\0\rIHDR' + '0'.repeat(17) + '\0\0\0\b' + 'acTL']
  ]) {
    const animated = new File([Buffer.from(header, 'latin1'), data], '动图', { type })
    await assert.rejects(prepareChatFile(animated), /动图/)
  }
  await assert.rejects(prepareChatFile(new File([data], '损坏.png', { type: 'image/png' })), /无法识别图片/)
})

test('编码后仍过大时保持比例缩小，直接上传处理后的文件，释放解码资源', async (t) => {
  let closed = false
  const sizes = []
  const canvas = {
    getContext: () => ({ drawImage() {} }),
    toBlob(resolve, type) {
      sizes.push([this.width, this.height])
      resolve(new Blob([new Uint8Array(sizes.length > 2 ? mb : 2 * mb)], { type }))
    }
  }
  globalThis.createImageBitmap = async () => ({
    width: 2400,
    height: 1200,
    close() {
      closed = true
    }
  })
  globalThis.document = { createElement: () => canvas }
  t.after(() => {
    delete globalThis.createImageBitmap
    delete globalThis.document
  })
  const source = new File([new Uint8Array(3 * mb)], '示例.jpeg', { type: 'image/jpeg' })
  const output = await prepareChatFile(source)
  assert.equal(output.name, '示例.jpg')
  assert.equal(output.size, mb)
  assert.equal(output.type, 'image/jpeg')
  assert.equal(sizes.length, 3)
  const [width, height] = sizes.at(-1)
  assert.ok(width < sizes[0][0] && Math.abs(width - height * 2) <= 1)
  assert.ok(closed)
})
