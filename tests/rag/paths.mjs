import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'

// Node 不读取 tsconfig 的 @/ 映射。依赖别名的模块在此钩子注册后用 await import 加载。
const root = new URL('../../', import.meta.url)
registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context)
    const path = name.slice(2)
    const file = new URL(path + '.ts', root)
    return next(existsSync(file) ? file.href : new URL(path + '/index.ts', root).href, context)
  }
})
