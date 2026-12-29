import { useLayoutEffect, useRef, type PointerEvent, type KeyboardEvent } from 'react'

const margin = 12
const clamp = (n: number, limit: number) => Math.max(margin, Math.min(limit - margin, n))

// 记住靠近的水平边缘。胶囊和面板尺寸不同，展开时仍要完整留在视口里。
export function useFloatingPosition() {
  const ref = useRef<HTMLDivElement>(null)
  const anchor = useRef({ right: true, gap: 20, top: 20 })
  const drag = useRef<{ id: number; x: number; y: number; left: number; top: number } | null>(null)
  const moved = useRef(false)
  function place() {
    const el = ref.current
    if (!el) return
    const width = window.innerWidth - el.offsetWidth
    const { right, gap, top } = anchor.current
    el.style.left = clamp(right ? width - gap : gap, width) + 'px'
    el.style.top = clamp(top, window.innerHeight - el.offsetHeight) + 'px'
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(place)
    observer.observe(ref.current!)
    window.addEventListener('resize', place)
    place()
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', place)
    }
  }, [])
  function move(left: number, top: number) {
    const el = ref.current!
    const width = window.innerWidth - el.offsetWidth
    const right = left > width / 2
    anchor.current = {
      right,
      gap: clamp(right ? width - left : left, width),
      top: clamp(top, window.innerHeight - el.offsetHeight)
    }
    place()
  }
  function onKeyDown(event: KeyboardEvent) {
    const { key } = event
    if (!['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(key)) return
    event.preventDefault()
    const el = ref.current!
    const step = event.shiftKey ? 40 : 12
    move(
      el.offsetLeft + step * (Number(key === 'ArrowRight') - Number(key === 'ArrowLeft')),
      el.offsetTop + step * (Number(key === 'ArrowDown') - Number(key === 'ArrowUp'))
    )
  }
  const handle = {
    onPointerDown(event: PointerEvent) {
      if (!event.isPrimary || event.button !== 0) return
      moved.current = false
      const el = ref.current!
      drag.current = { id: event.pointerId, left: el.offsetLeft, top: el.offsetTop, x: event.clientX, y: event.clientY }
      event.currentTarget.setPointerCapture(event.pointerId)
    },
    onPointerMove(event: PointerEvent) {
      const start = drag.current
      if (start?.id !== event.pointerId) return
      const dx = event.clientX - start.x
      const dy = event.clientY - start.y
      if (!moved.current && Math.hypot(dx, dy) < 4) return
      moved.current = true
      move(start.left + dx, start.top + dy)
    },
    onLostPointerCapture() {
      drag.current = null
    }
  }
  return { ref, handle, onKeyDown, moved }
}
