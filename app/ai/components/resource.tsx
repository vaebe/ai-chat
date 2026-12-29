import { useCallback, useEffect, useState } from 'react'
import { latestRequest } from '../hooks/latest-request'
import { Button } from '@/components/ui/button'
import { Loading } from '@/components/loading'
import { resultOf, type ApiResponse } from '@/lib/http'

export function useResource<T>(load: () => Promise<ApiResponse<T>>) {
  const [data, setData] = useState<T>()
  const [error, setError] = useState('')
  const [requests] = useState(latestRequest)
  const refresh = useCallback(async () => {
    const current = requests.start()
    setError('')
    try {
      const value = resultOf(await load())
      if (current()) {
        setData(value)
      }
    } catch (error) {
      if (current()) {
        setData(undefined)
        setError(error instanceof Error ? error.message : '加载失败')
      }
    }
  }, [load, requests])

  useEffect(() => {
    const current = requests.start()
    queueMicrotask(() => {
      if (current()) void refresh()
    })
    return requests.invalidate
  }, [refresh, requests])

  return { data, error, refresh }
}

export function ResourceStatus({ error, refresh }: { error: string; refresh: () => void }) {
  if (!error) return <Loading text="正在加载…" className="py-12" />
  return (
    <div className="flex items-center justify-center gap-3 py-12 text-sm text-muted-foreground" role="alert">
      {error}
      <Button variant="outline" onClick={refresh}>
        重试
      </Button>
    </div>
  )
}
