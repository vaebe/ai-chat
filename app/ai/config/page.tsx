'use client'

import { useRef, useState, useTransition } from 'react'
import { ArrowUpRight, ChevronDown, CircleCheck, FileText, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { ResourceStatus, useResource } from '@/app/ai/components/resource'
import { Button } from '@/components/ui/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible'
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
    <div className="min-h-0 flex-1 overflow-y-auto px-3 py-6 sm:px-6 xl:px-8">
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
    <div className="flex flex-wrap items-center gap-2 border-t pt-4">
      <div className="space-y-1 tabular-nums" role="status">
        <p>{loading ? '正在查询项目额度…' : quotaLabel(data ?? null)}</p>
        {data && (
          <time className="text-xs text-muted-foreground" dateTime={data.updatedAt}>
            更新于 {new Date(data.updatedAt).toLocaleString('zh-CN')}
          </time>
        )}
      </div>
      <Button
        variant="link"
        size="sm"
        className="ml-auto gap-1.5 px-0 text-gold"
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
    <section className="w-full space-y-5 rounded-xl border bg-card p-3 text-sm shadow-soft sm:p-4 lg:p-5">
      <header>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="flex items-center gap-2 text-xl">
            <FileText className="size-5 text-gold" />
            LlamaParse
          </h2>
          <span className="ml-auto inline-flex items-center gap-2 text-xs text-gold" role="status">
            <span className="size-1.5 rounded-full bg-current" />
            当前使用 · {personal ? '个人 Key' : '站点默认'}
          </span>
        </div>
        <p className="mt-1.5 text-muted-foreground">选择知识库文档在云端解析时使用的额度。</p>
      </header>

      <div className="grid grid-cols-[clamp(8.5rem,26%,16.875rem)_minmax(0,1fr)] border-t pt-5">
        <fieldset disabled={busy} className="min-w-0 space-y-3 pr-3">
          <legend className="mb-3 font-medium">使用来源</legend>
          <label className="flex cursor-pointer items-start gap-2">
            <input
              className="mt-0.5 size-3.5 shrink-0 accent-gold"
              type="radio"
              name="source"
              checked={!personal && !editing}
              onChange={() => choose('site')}
            />
            <span>
              站点默认
              <small className="mt-0.5 block text-xs text-muted-foreground">由站点提供额度</small>
            </span>
          </label>
          <label className="flex cursor-pointer items-start gap-2">
            <input
              className="mt-0.5 size-3.5 shrink-0 accent-gold"
              type="radio"
              name="source"
              checked={personal || editing}
              onChange={() => choose('personal')}
            />
            <span>
              个人 Key
              <small className="mt-0.5 block text-xs text-muted-foreground">使用个人项目额度</small>
            </span>
          </label>
        </fieldset>

        <div className="min-w-0 space-y-4 border-l pl-3 wrap-anywhere sm:pl-4 lg:pl-5">
          {!personal && !editing && (
            <p className="flex items-start gap-2 text-muted-foreground">
              <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
              由站点提供云端解析额度，无需配置。
            </p>
          )}
          {editing ? (
            <Collapsible className="space-y-3">
              <div className="flex flex-wrap items-center gap-2">
                <label htmlFor="llamaparse-key" className="font-medium">
                  {last4 ? '更换项目 Key' : 'LlamaCloud 项目 Key'}
                </label>
                <CollapsibleTrigger className="group ml-auto inline-flex items-center gap-1 text-sm text-gold hover:underline">
                  如何获取 Key
                  <ChevronDown className="size-4 transition-transform group-aria-expanded:rotate-180" />
                </CollapsibleTrigger>
              </div>
              <Input
                id="llamaparse-key"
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
              <p className="text-xs leading-relaxed text-muted-foreground">
                测试只读取项目信息。通过后启用新 Key，失败时保留原配置。
              </p>
              <CollapsibleContent className="space-y-2 rounded-lg bg-muted p-3 text-muted-foreground sm:px-4">
                <ol className="list-decimal space-y-1 pl-5">
                  <li>注册或登录 LlamaCloud，在项目的 API Key 页面选择「Generate New Key」。</li>
                  <li>创建后立即复制项目 Key，回到这里粘贴并点击「测试并保存」。</li>
                </ol>
                <a
                  className="ml-auto flex w-fit max-w-full items-center gap-1 text-gold hover:underline"
                  href="https://cloud.llamaindex.ai/"
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  前往 LlamaCloud <ArrowUpRight className="size-4 shrink-0" />
                </a>
              </CollapsibleContent>
              <div className="flex flex-wrap justify-end gap-2 pt-1">
                <Button size="lg" disabled={busy} variant="outline" onClick={() => setEditing(false)}>
                  取消
                </Button>
                <Button size="lg" disabled={busy} onClick={save}>
                  {busy ? '测试中…' : '测试并保存'}
                </Button>
              </div>
            </Collapsible>
          ) : (
            last4 && (
              <div className="flex flex-wrap items-center gap-3">
                <span className="font-medium">
                  已保存个人 Key <code className="ml-2 text-muted-foreground">•••• {last4}</code>
                </span>
                <div className="ml-auto flex flex-wrap justify-end gap-2">
                  <Button
                    variant="ghost"
                    className="text-destructive"
                    disabled={busy}
                    onClick={() => setRemoving(true)}
                  >
                    移除
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={() => setEditing(true)}>
                    更换
                  </Button>
                  <Button variant="outline" disabled={busy} onClick={() => run(testLlamaKey, '已连接')}>
                    测试连接
                  </Button>
                </div>
              </div>
            )
          )}
          {personal && !editing && <ProjectQuota disabled={busy} />}
        </div>
      </div>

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
