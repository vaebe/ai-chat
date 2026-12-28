import { existsSync } from 'node:fs'
import { registerHooks } from 'node:module'
import { Socket } from 'node:net'
import { after } from 'node:test'
import assert from 'node:assert/strict'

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

// 每个测试文件在独立进程中运行。即便调用方吞掉了异常也要让测试失败。
let attempts = 0
function forbidNetwork() {
  attempts++
  throw new Error('离线测试禁止网络请求')
}
globalThis.fetch = forbidNetwork
Socket.prototype.connect = forbidNetwork
after(() => assert.equal(attempts, 0, '发生意外网络访问'))
