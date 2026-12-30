import 'server-only'

// 只提取错误类型、错误码和调用位置。原始 message 可能包含签名 URL 或文档内容。
export function logFailure(stage: string, error: unknown, details: Record<string, unknown> = {}) {
  const causes = []
  for (let cause = error; cause instanceof Error && causes.length < 4; cause = cause.cause) {
    const code = 'code' in cause ? cause.code : undefined
    causes.push({
      type: cause.name,
      code: typeof code === 'string' && /^[\w.-]{1,64}$/.test(code) ? code : undefined,
      frames: cause.stack?.match(/^ +at [^?\n]+/gm)?.slice(0, 3)
    })
  }
  console.error('接口请求失败', JSON.stringify({ stage, ...details, causes }))
}
