import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'
import prettier from 'eslint-config-prettier/flat'

const noRoutes = { group: ['**/route', '**/route.*'], message: '服务不能反向调用路由。' }

export default defineConfig([
  ...nextVitals,
  ...nextTs,
  prettier,
  {
    files: ['lib/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        { patterns: [{ group: ['@/app/**', '**/app/**'], message: '公共代码不能依赖具体页面或业务模块。' }] }
      ]
    }
  },
  {
    files: ['app/ai/**/*.{ts,tsx}'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [{ group: ['**/api/**'], allowTypeImports: true, message: '页面和 Worker 通过 HTTP 调用服务端。' }]
        }
      ]
    }
  },
  {
    files: ['app/api/**/*.{ts,tsx}'],
    rules: { 'no-restricted-imports': ['error', { patterns: [noRoutes] }] }
  },
  {
    files: ['app/api/{knowledge,config,_shared}/**/*.{ts,tsx}'],
    // 维护入口需要分别调用聊天和知识库的清理函数。
    ignores: ['app/api/knowledge/jobs/route.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            noRoutes,
            { group: ['**/chat/**'], allowTypeImports: true, message: '知识库、配置和共用服务不能依赖聊天实现。' }
          ]
        }
      ]
    }
  },
  // Prisma 的历史类型快照与当前 contract.d.ts 一样由工具生成，不手工改写空类型占位符。
  {
    files: ['migrations/snapshots/*/contract.d.ts'],
    rules: { '@typescript-eslint/no-empty-object-type': 'off' }
  },
  globalIgnores([
    'public/pdfjs/**',
    '.next/**',
    'out/**',
    'build/**',
    'generated/**',
    'next-env.d.ts',
    'prisma/contract.d.ts'
  ])
])
