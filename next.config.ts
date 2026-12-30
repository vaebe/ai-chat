import type { NextConfig } from 'next'

const nextConfig: NextConfig = {
  outputFileTracingIncludes: {
    '/api/knowledge/uploads/*/recognize': [
      'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs',
      'node_modules/@neslinesli93/qpdf-wasm/dist/qpdf.wasm'
    ]
  },
  serverExternalPackages: ['pdfjs-dist', '@neslinesli93/qpdf-wasm'],
  reactStrictMode: false,
  reactCompiler: true, // 启用 React Compiler 实现自动记忆化优化
  images: {
    formats: ['image/avif', 'image/webp'] // 优先 avif，其次 webp
  }
}

export default nextConfig
