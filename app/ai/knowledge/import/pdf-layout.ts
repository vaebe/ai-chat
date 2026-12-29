import type { PDFDocumentProxy, PDFPageProxy } from 'pdfjs-dist'
import type { TextContent } from 'pdfjs-dist/types/src/display/api'

// PDF.js 默认通过 document 创建画布。Worker 的缩略图和解码中间画布都用 OffscreenCanvas。
export class WorkerCanvasFactory {
  create(width: number, height: number) {
    const canvas = new OffscreenCanvas(width, height)
    const context = canvas.getContext('2d', { willReadFrequently: true })
    if (!context) throw new Error('无法读取 PDF 图像')
    return { canvas, context }
  }
  reset({ canvas }: { canvas: OffscreenCanvas }, width: number, height: number) {
    canvas.width = width
    canvas.height = height
  }
  destroy({ canvas }: { canvas: OffscreenCanvas }) {
    canvas.width = canvas.height = 0
  }
}

type Box = { left: number; right: number; baseline: number; size: number }

// 每个可见行块都要在相应基线附近找到同等字号的文字，且不能跨过边栏或栏间的空白。
function matchesLine(top: number, bottom: number, columns: Uint16Array, boxes: Box[]) {
  const height = bottom - top
  const center = (top + bottom) / 2
  const covered = new Uint8Array(columns.length)
  for (const { left, right, baseline, size } of boxes) {
    if (height < 0.35 * size || height > 1.25 * size) continue
    if (Math.abs(center - (baseline - size * 0.32)) > size * 0.3) continue
    const start = Math.max(0, Math.floor(left) - 1)
    const end = Math.min(columns.length, Math.ceil(right) + 1)
    // 一个横跨全页的大框，或实心色块，不能证明这行文字已经提取。
    let ink = 0
    let gap = 0
    for (let x = start; x < end; x++) {
      ink += columns[x]
      gap = columns[x] ? 0 : gap + 1
      if (gap > size * 1.5) break
    }
    if (gap <= size * 1.5 && ink > 0 && ink < (end - start) * height * 0.8) covered.fill(1, start, end)
  }
  return columns.every((count, x) => !count || covered[x])
}

// 只豁免一条连续的细实线。虚线、折线和多根线可能属于图表。
function isDivider(columns: Uint16Array, height: number) {
  const left = columns.findIndex(Boolean)
  const right = columns.findLastIndex(Boolean)
  const width = right - left + 1
  return (
    Math.min(width, height) <= 4 &&
    Math.max(width, height) >= 48 &&
    columns.subarray(left + 1, right).every((count) => count === height)
  )
}

function matchesLayout({ width, height, data }: ImageData, boxes: Box[]) {
  // 横向投影划分行块，再在每个行块内核对纵向投影，行间和两侧的独立图文不能被忽略。
  const columns = new Uint16Array(width)
  let top = 0
  let divider = false
  for (let y = 0; y <= height; y++) {
    let ink = false
    for (let x = 0; y < height && x < width; x++) {
      const i = (y * width + x) * 4
      // 从纸张左上角取底色，只容忍颜色量化误差，任一通道有明显差异都算前景。
      if (
        Math.abs(data[i] - data[0]) > 4 ||
        Math.abs(data[i + 1] - data[1]) > 4 ||
        Math.abs(data[i + 2] - data[2]) > 4
      ) {
        columns[x]++
        ink = true
      }
    }
    if (ink) continue
    if (y > top) {
      if (!divider && isDivider(columns, y - top)) divider = true
      else if (!matchesLine(top, y, columns, boxes)) return false
      columns.fill(0)
    }
    top = y + 1
  }
  return true
}

export async function graphicsCovered(
  doc: PDFDocumentProxy,
  page: PDFPageProxy,
  content: TextContent,
  operationsFilter?: (index: number) => boolean
) {
  // 使用原页方向，把文字基线和扫描底图一起转换到同一张限长缩略图，包含裁切框偏移和 UserUnit。
  const natural = page.getViewport({ scale: 1, rotation: 0 })
  const scale = 1024 / Math.max(natural.width, natural.height)
  const viewport = page.getViewport({ scale, rotation: 0 })
  const boxes: Box[] = []
  for (const item of content.items) {
    if (!('str' in item) || !item.str.trim()) continue
    const [a, b, c, d, x, y] = item.transform
    if (a <= 0 || b || c || d <= 0 || item.dir === 'ttb') continue
    const [left, baseline] = viewport.convertToViewportPoint(x, y)
    const [right, top] = viewport.convertToViewportPoint(x + item.width, y + item.height)
    boxes.push({ left, right, baseline, size: baseline - top })
  }
  const factory = doc.canvasFactory as WorkerCanvasFactory
  const width = Math.floor(viewport.width)
  const height = Math.floor(viewport.height)
  const surface = factory.create(width, height)
  try {
    // 有文字时不画已经提取的文字，避免让文字本身成为“扫描底图已覆盖”的证据。
    await page.render({
      canvas: null,
      canvasContext: surface.context as unknown as CanvasRenderingContext2D,
      viewport,
      operationsFilter
    }).promise
    const image = surface.context.getImageData(0, 0, width, height)
    // 未读到文字时完整渲染，只有白纸才能确认为空白插页。
    if (!operationsFilter) return image.data.every((value) => value === 255)
    return matchesLayout(image, boxes)
  } finally {
    factory.destroy(surface)
  }
}
