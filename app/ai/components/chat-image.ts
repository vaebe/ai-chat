import { attachmentError, attachmentLimit } from '../context/message-parts.ts'

// Canvas 只能保留一帧。超限的 GIF 或带动画标志的图片需要用户自行处理。
async function mayAnimate(file: File) {
  if (file.type === 'image/gif') return true
  if (file.type === 'image/jpeg') return false
  if (file.type === 'image/png') {
    // APNG 的 acTL 必须在首个 IDAT 之前，跳过元数据而不把整张图片读进内存。
    let offset = 8
    for (let i = 0; i < 128 && offset + 8 <= file.size; i++) {
      const chunk = new DataView(await file.slice(offset, offset + 8).arrayBuffer())
      const type = chunk.getUint32(4)
      if (i === 0 && type !== 0x49484452) break // IHDR
      if (type === 0x6163544c) return true // acTL
      if (type === 0x49444154) return false // IDAT
      offset += 12 + chunk.getUint32(0)
    }
    throw new Error('无法识别图片格式，请检查文件后重试')
  }
  const header = await file.slice(0, 256).arrayBuffer()
  if (file.type === 'image/webp') {
    const view = new DataView(header)
    return header.byteLength > 20 && view.getUint32(12) === 0x56503858 && (view.getUint8(20) & 2) !== 0 // VP8X
  }
  return new TextDecoder().decode(header).includes('avis')
}

async function compressImage(file: File, limit: number) {
  const bitmap = await createImageBitmap(file)
  const canvas = document.createElement('canvas')
  try {
    const context = canvas.getContext('2d')
    if (!context) throw new Error()
    const format = file.type === 'image/jpeg' ? 'image/jpeg' : 'image/webp'
    let scale = Math.min(1, 4096 / Math.max(bitmap.width, bitmap.height))
    for (let pass = 0; pass < 6; pass++) {
      canvas.width = Math.max(1, Math.round(bitmap.width * scale))
      canvas.height = Math.max(1, Math.round(bitmap.height * scale))
      context.imageSmoothingQuality = 'high'
      context.drawImage(bitmap, 0, 0, canvas.width, canvas.height)
      const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, format, pass === 0 ? 0.9 : 0.78))
      if (!blob) throw new Error()
      if (blob.size <= limit) {
        const ext = blob.type === 'image/jpeg' ? 'jpg' : blob.type.split('/')[1]
        const name = file.name.replace(/\.[^.]+$/, '').slice(0, 254 - ext.length) + '.' + ext
        return new File([blob], name, { type: blob.type, lastModified: file.lastModified })
      }
      // 先降编码质量，仍超限时按大小比例缩放，每次从原图重绘。
      if (pass > 0) scale *= Math.min(0.85, Math.sqrt(limit / blob.size) * 0.9)
    }
    throw new Error()
  } finally {
    bitmap.close()
    canvas.width = canvas.height = 0
  }
}

export async function prepareChatFile(file: File) {
  const limit = attachmentLimit(file.type)
  if (limit && file.type.startsWith('image/') && file.size > limit) {
    if (await mayAnimate(file)) throw new Error('动图不会自动压缩，请选择 1 MB 以内的文件')
    file = await compressImage(file, limit).catch(() => {
      throw new Error('图片无法压缩，请检查格式或自行缩小后重试')
    })
  }
  const error = attachmentError(file.type, file.size)
  if (error) throw new Error(error)
  if (file.name.length > 255) throw new Error('文件名不能超过 255 字')
  return file
}
