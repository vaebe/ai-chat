export function estimateTokens(text: string) {
  const latin = text.match(/[\x00-\x7f]/g)?.length ?? 0
  return Math.ceil(latin / 3) + text.length - latin
}
