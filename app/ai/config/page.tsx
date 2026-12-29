'use client'

import { useRef, useState, useTransition } from 'react'
import { ArrowUpRight, FileText, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { ResourceStatus, useResource } from '@/app/ai/components/resource'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import type { ApiResponse } from '@/lib/http'
import type { LlamaSettings } from './server/llamaparse'
import { readLlamaSettings, removeLlamaKey, setLlamaSource, testLlamaKey } from './actions'
import { quotaLabel, readQuota } from './quota'

export default function ConfigPage() {
  const { data, error, refresh } = useResource(readLlamaSettings)
  return (
    <div className="min-h-0 flex-1 overflow-y-auto p-6 xl:px-8">
      <h1 className="mb-6 text-2xl">个人配置</h1>
      {data ? <LlamaCard initial={data} /> : <ResourceStatus error={error} refresh={refresh} />}
    </div>
  )
}

async function saveKey(key: string): Promise<ApiResponse<LlamaSettings>> {
  const response = await fetch('/api/config/llamaparse', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ key }),
    redirect: 'error'
  })
  return response.json()
}

function ProjectQuota({ disabled }: { disabled: boolean }) {
  const { data, error, refresh } = useResource(readQuota)
  const [refreshing, startTransition] = useTransition()
  const loading = data === undefined && !error
  return (
    <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2">
      <div className="space-y-1 tabular-nums" role="status">
        <p>{loading ? '正在查询项目额度…' : quotaLabel(data ?? null)}</p>
        {data && (
          <time className="text-xs text-muted-foreground" dateTime={data.updatedAt}>
            更新于 {new Date(data.updatedAt).toLocaleString('zh-CN')}
          </time>
        )}
      </div>
      <Button
        variant="ghost"
        size="sm"
        disabled={disabled || loading || refreshing}
        onClick={() => startTransition(refresh)}
      >
        <RefreshCw className="size-4" />
        {refreshing ? '刷新中…' : '刷新额度'}
      </Button>
    </div>
  )
}

function LlamaCard({ initial }: { initial: LlamaSettings }) {
  const [settings, setSettings] = useState(initial)
  const [editing, setEditing] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const { source, last4 } = settings
  const personal = source === 'personal'

  async function run(action: () => Promise<ApiResponse<LlamaSettings>>, success: string) {
    if (busy) return
    setBusy(true)
    try {
      const { code, data, msg } = await action()
      if (code !== 0 || !data) {
        toast.error(msg)
        return
      }
      setSettings(data)
      setEditing(false)
      setRemoving(false)
      toast.success(success)
    } catch {
      toast.error('操作未确认，请刷新页面检查当前配置')
    } finally {
      setBusy(false)
    }
  }

  function choose(next: LlamaSettings['source']) {
    if (next === source) return setEditing(false)
    if (next === 'personal' && !last4) return setEditing(true)
    void run(() => setLlamaSource(next), next === 'site' ? '已切回站点默认' : '已启用个人 Key')
  }

  function save() {
    const key = input.current?.value.trim()
    if (!key) return toast.error('请填写 LlamaCloud 项目 Key')
    void run(() => saveKey(key), '已连接，个人 Key 已启用')
  }

  return (
    <section className="max-w-2xl space-y-5 rounded-xl border bg-card p-6 text-sm shadow-soft">
      <header>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-xl">
            <FileText className="size-5 text-gold" />
            LlamaParse
          </h2>
          <span className="text-xs text-gold" role="status">
            当前使用 · {personal ? '个人 Key' : '站点默认'}
          </span>
        </div>
        <p className="mt-2 text-muted-foreground">选择知识库文档云端解析时使用的额度。</p>
      </header>

      <fieldset disabled={busy} className="flex flex-wrap gap-x-6 gap-y-2">
        <legend className="mb-2 font-medium">使用来源</legend>
        <label className="flex items-center gap-2">
          <input type="radio" name="source" checked={!personal && !editing} onChange={() => choose('site')} />
          站点默认
        </label>
        <label className="flex items-center gap-2">
          <input type="radio" name="source" checked={personal || editing} onChange={() => choose('personal')} />
          个人 Key
        </label>
      </fieldset>
      {!personal && !editing && <p className="text-muted-foreground">由站点提供，无需配置。</p>}

      {editing ? (
        <div className="space-y-3 border-t pt-4">
          <label className="grid gap-2 font-medium">
            {last4 ? '更换项目 Key' : 'LlamaCloud 项目 Key'}
            <Input
              ref={input}
              type="password"
              autoComplete="off"
              maxLength={512}
              disabled={busy}
              placeholder="粘贴项目 Key"
              onKeyDown={(event) => {
                if (event.key === 'Enter' && !event.nativeEvent.isComposing) save()
              }}
            />
          </label>
          <div className="flex items-center gap-2">
            <Button disabled={busy} onClick={save}>
              {busy ? '测试中…' : '测试并保存'}
            </Button>
            <Button disabled={busy} variant="outline" onClick={() => setEditing(false)}>
              取消
            </Button>
          </div>
          <p className="text-xs text-muted-foreground">测试只读取项目信息。通过后启用新 Key，失败时保留原配置。</p>
          <div className="space-y-2 pt-1">
            <a
              className="inline-flex items-center gap-1 text-gold hover:underline"
              href="https://cloud.llamaindex.ai/"
              target="_blank"
              rel="noopener noreferrer"
            >
              注册或获取 Key <ArrowUpRight className="size-4" />
            </a>
            <ol className="list-decimal space-y-1 pl-5 text-muted-foreground">
              <li>注册或登录 LlamaCloud，在项目的 API Key 页面选择「Generate New Key」。</li>
              <li>创建后立即复制项目 Key，回到这里粘贴并点击「测试并保存」。</li>
            </ol>
          </div>
        </div>
      ) : (
        last4 && (
          <div className="flex flex-wrap items-center gap-2 border-t pt-4">
            <span className="mr-auto">
              已保存个人 Key · <code>•••• {last4}</code>
            </span>
            <Button variant="outline" disabled={busy} onClick={() => run(testLlamaKey, '已连接')}>
              测试连接
            </Button>
            <Button variant="outline" disabled={busy} onClick={() => setEditing(true)}>
              更换
            </Button>
            <Button variant="ghost" className="text-destructive" disabled={busy} onClick={() => setRemoving(true)}>
              移除
            </Button>
          </div>
        )
      )}

      {personal && !editing && <ProjectQuota disabled={busy} />}

      <Dialog open={removing} onOpenChange={(open) => !busy && setRemoving(open)}>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>移除个人 Key？</DialogTitle>
            <DialogDescription>移除后，将使用站点默认解析。此操作对当前账号的所有设备生效。</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="secondary" disabled={busy} onClick={() => setRemoving(false)}>
              取消
            </Button>
            <Button variant="destructive" disabled={busy} onClick={() => run(removeLlamaKey, '已移除个人 Key')}>
              确认移除
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </section>
  )
}
