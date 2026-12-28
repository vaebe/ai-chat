import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'
import prettier from 'eslint-config-prettier/flat'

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
    files: ['app/ai/**/server/**/*.{ts,tsx}', 'app/ai/actions.ts'],
    ignores: ['app/ai/server/{chat,generation,answer}.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['**/api/chat/**'], message: '会话和知识库服务不能依赖聊天 API。' },
            { group: ['**/api/**/route', '**/api/**/route.*'], message: '服务不能反向调用路由。' }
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
