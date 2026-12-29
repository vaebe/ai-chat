import { cpSync, mkdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'

// 只发布浏览器文字提取需要的静态资源，worker 与主库始终来自同一个安装版本。
const require = createRequire(import.meta.url)
const source = dirname(require.resolve('pdfjs-dist/package.json'))
const target = join('public', 'pdfjs', require('pdfjs-dist/package.json').version)
mkdirSync(target, { recursive: true })
for (const name of ['cmaps', 'standard_fonts']) cpSync(join(source, name), join(target, name), { recursive: true })
cpSync(join(source, 'build/pdf.worker.min.mjs'), join(target, 'pdf.worker.min.mjs'))
