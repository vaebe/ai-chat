'use client'
import { FC } from 'react'
import ReactDOM from 'react-dom'

interface Props {
  isLoading: boolean
  message?: string
}

export const FullScreenLoading: FC<Props> = ({ isLoading, message = 'Loading...' }) => {
  if (!isLoading) return null

  return ReactDOM.createPortal(
    <div className="fixed inset-0 z-[99999] flex items-center justify-center bg-scrim">
      <div className="flex flex-col items-center rounded-xl border bg-card px-7 py-5 shadow-panel">
        <div className="size-7 border-t-2 border-gold border-solid rounded-full animate-spin"></div>
        <p className="mt-3 text-sm text-secondary-foreground">{message}</p>
      </div>
    </div>,
    document.body
  )
}
