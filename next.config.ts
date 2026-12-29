import type { NextConfig } from 'next'

// 中文 PDF 解析器在运行时按路径读取字符映射、字体和 worker。
const pdfAssets = [
  'node_modules/pdfjs-dist/cmaps/**/*',
  'node_modules/pdfjs-dist/standard_fonts/**/*',
  'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'
]
const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    '/api/knowledge/uploads/*/recognize': [...pdfAssets, 'node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm'],
    '/api/knowledge/versions/*/process': pdfAssets,
    '/ai/knowledge/*': pdfAssets
  },
  serverExternalPackages: ['pdfjs-dist', '@neslinesli93/qpdf-wasm'],
  reactStrictMode: false,
  reactCompiler: true, // 启用 React Compiler 实现自动记忆化优化
  images: {
    formats: ['image/avif', 'image/webp'] // 优先 avif，其次 webp
  }
}

export default nextConfig
