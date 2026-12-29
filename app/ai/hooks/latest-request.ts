export function latestRequest() {
  let generation = 0
  function capture() {
    const current = generation
    return () => current === generation
  }
  return {
    capture,
    start() {
      generation++
      return capture()
    },
    invalidate() {
      generation++
    }
  }
}
