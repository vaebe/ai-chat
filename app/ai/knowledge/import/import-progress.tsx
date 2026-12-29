'use client'

import { useEffect, useState } from 'react'
import {
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleMinus,
  Clock3,
  FileText,
  GripVertical,
  Library,
  LoaderCircle,
  X
} from 'lucide-react'
import { cn } from 'cn'
import { Button } from '@/components/ui/button'
import { Separator } from '@/components/ui/separator'
import { dismissImport, resumeImport, retryCloudImport, useImportTasks, type ImportTask } from './import-session'
import { useFloatingPosition } from './floating-position'
import { cloudSourceLabels } from './pdf'

const stages = {
  read: '浏览器解析中',
  prepare: '正在准备原件',
  upload: '正在上传原件',
  cloud: '云端识别中',
  split: '正在分片',
  submit: '正在保存分片',
  index: '建立索引中'
}

const failures = {
  read: '读取文件失败',
  prepare: '准备原件失败',
  upload: '上传原件失败',
  cloud: '云端识别失败',
  split: '分片失败',
  submit: '保存分片失败',
  index: '索引已暂停'
}

function summary(task: ImportTask) {
  if (task.error) return task.progress ? '导入暂停' : '导入失败'
  if (task.endedAt) return '已可检索'
  if (task.progress?.retry) return '等待重试'
  if (task.progress) return '建立索引中 · ' + percentage(task.progress) + '%'
  if (task.stage === 'cloud' && task.pages) return '云端识别中 · ' + task.pages.cloud + ' 页'
  return stages[task.stage]
}

function percentage({ completedChunks, totalChunks }: NonNullable<ImportTask['progress']>) {
  return Math.floor((completedChunks * 100) / totalChunks)
}

function FileSummary({ task, compact }: { task: ImportTask; compact?: boolean }) {
  const mode =
    task.mode === 'auto' ? '自动解析' : task.mode === 'cloud' ? '云端解析' : task.mode ? '浏览器解析' : '继续导入'
  return (
    <>
      <span className="relative shrink-0 text-primary" aria-hidden>
        <FileText className="size-10" strokeWidth={1.3} />
        <span className="absolute bottom-1 left-0 rounded-sm bg-primary px-1 text-[10px] font-semibold leading-4 text-primary-foreground">
          {task.name.split('.').at(-1)?.toUpperCase()}
        </span>
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-1 text-left">
        <span
          className={cn('text-[15px] font-medium leading-snug wrap-anywhere', compact && 'truncate')}
          title={task.name}
        >
          {task.name}
        </span>
        <span className="flex items-center gap-1.5 text-[13px] text-muted-foreground">
          <Library className="size-3.5 shrink-0" aria-label="知识库" />
          <span className="truncate" title={task.baseName}>
            {task.baseName}
          </span>
          <span className="shrink-0">·</span>
          {compact ? (
            <span className={cn('shrink-0 text-gold', task.error && 'text-destructive')}>{summary(task)}</span>
          ) : (
            <span className="shrink-0">
              {mode}
              {task.pages && ' · ' + task.pages.total + ' 页'}
            </span>
          )}
        </span>
        {task.usage && (
          <span className="text-[13px] text-muted-foreground tabular-nums">
            本次云端消耗 · {cloudSourceLabels[task.usage.source]}{' '}
            {task.usage.credits === null ? '暂不可查' : task.usage.credits + ' 点'}
          </span>
        )}
      </span>
    </>
  )
}

type State = 'done' | 'skip' | 'active' | 'pending' | 'error'
function Indicator({ state }: { state: State }) {
  if (state === 'done') return <CircleCheck aria-hidden className="size-5 fill-success text-card" />
  if (state === 'error') return <CircleAlert aria-hidden className="size-5 text-destructive" />
  if (state === 'active') return <LoaderCircle aria-hidden className="size-5 text-gold motion-safe:animate-spin" />
  const Icon = state === 'skip' ? CircleMinus : Circle
  return <Icon aria-hidden className="m-0.5 size-4 text-muted-foreground/60" />
}

function Stage({ state, label, detail }: { state: State; label: string; detail?: string }) {
  return (
    <li
      aria-current={state === 'active' ? 'step' : undefined}
      className={cn(
        'relative flex min-h-10 items-center gap-3 not-last:after:absolute not-last:after:top-8 not-last:after:left-2.5 not-last:after:h-4 not-last:after:w-px not-last:after:bg-border',
        state === 'active' && 'font-semibold text-gold',
        state === 'error' && 'text-destructive',
        (state === 'skip' || state === 'pending') && 'text-muted-foreground'
      )}
    >
      <Indicator state={state} />
      {label}
      <span className={cn('ml-auto text-right tabular-nums', state === 'done' && 'text-muted-foreground')}>
        {detail ?? (state === 'pending' ? '等待中' : '')}
      </span>
    </li>
  )
}

function Details({ task }: { task: ImportTask }) {
  const { stage, pages, progress, error, endedAt } = task
  const done = !!endedAt && !error
  const current: State = error ? 'error' : 'active'
  const preparing =
    !done && !progress && stage !== 'cloud' && stage !== 'submit' && !(stage === 'split' && pages?.cloud)
  const label = error ? failures[stage] : stage === 'read' && task.mode === 'cloud' ? stages.prepare : stages[stage]
  const cloud = pages ? pages.cloud > 0 : task.mode === 'cloud' || stage === 'cloud'
  const local = pages ? pages.total - pages.cloud : undefined
  const percent = progress ? percentage(progress) : 0
  const indexing = !preparing && stage !== 'cloud'
  const indexLabel = progress?.retry && !error ? '等待重试' : label
  return (
    <div className="px-5 pb-4">
      <Separator />
      <ol className="pt-2">
        {preparing ? (
          <Stage state={current} label={label} />
        ) : (
          <Stage
            state={local === 0 || (!pages && cloud) ? 'skip' : 'done'}
            label={local === 0 || (!pages && cloud) ? '浏览器提取' : '浏览器已提取'}
            detail={local === undefined ? (cloud ? '已跳过' : undefined) : local + ' 页'}
          />
        )}
        {(pages || cloud || task.mode === 'auto') && (
          <Stage
            state={stage === 'cloud' && !done ? current : preparing ? 'pending' : cloud ? 'done' : 'skip'}
            label={stage === 'cloud' && !done ? label : cloud && !preparing ? '云端已识别' : '云端识别'}
            detail={pages?.cloud ? pages.cloud + ' 页' : !cloud && !preparing ? '无需识别' : undefined}
          />
        )}
        <Stage
          state={done ? 'done' : indexing ? current : 'pending'}
          label={done ? '索引已建立' : indexing ? indexLabel : '建立索引'}
          detail={
            progress
              ? done
                ? progress.totalChunks + ' 段'
                : `${progress.completedChunks} / ${progress.totalChunks} 段 · ${percent}%`
              : undefined
          }
        />
      </ol>
      {progress && !done && (
        <progress
          className="ml-8 block h-1.5 w-[calc(100%-2rem)] overflow-hidden rounded-full accent-gold [&::-webkit-progress-bar]:bg-border [&::-webkit-progress-value]:bg-gold"
          aria-label="建立索引进度"
          max={progress.totalChunks}
          value={progress.completedChunks}
        />
      )}
      {error && (
        <p role="alert" className="mt-3 max-h-28 overflow-y-auto text-sm wrap-anywhere text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

function Footer({ task }: { task: ImportTask }) {
  const { endedAt, error, progress, pages } = task
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (endedAt) return
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [endedAt])
  const elapsed = Math.max(0, Math.floor(((endedAt ?? now) - task.startedAt) / 1000))
  const retry = progress?.retry
  return (
    <footer className="flex min-h-12 shrink-0 items-center justify-between gap-2 border-t bg-secondary/55 px-5 py-2 text-[13px] text-muted-foreground">
      <span className="flex shrink-0 items-center gap-1.5 tabular-nums">
        <Clock3 className="size-4" />
        {endedAt ? '耗时' : '已用'}{' '}
        <time className="text-foreground">
          {String(Math.floor(elapsed / 60)).padStart(2, '0')}:{String(elapsed % 60).padStart(2, '0')}
        </time>
      </span>
      {endedAt ? (
        <div className="flex items-center gap-2">
          {!error && (
            <span className="flex items-center gap-1 text-success">
              <Check className="size-4" />
              已可检索
            </span>
          )}
          <Button variant="ghost" size="sm" onClick={() => dismissImport(task.id)}>
            {error ? '移除记录' : '完成'}
          </Button>
          {error && task.retryCloud && (
            <Button size="sm" onClick={() => retryCloudImport(task)}>
              重试
            </Button>
          )}
          {error && progress && (
            <Button size="sm" onClick={() => resumeImport(task, progress, pages)}>
              继续导入
            </Button>
          )}
        </div>
      ) : retry ? (
        <span className="text-gold tabular-nums">
          服务繁忙，{Math.max(0, Math.ceil((retry.at - now) / 1000))} 秒后重试（{retry.attempt}/{retry.limit}）
        </span>
      ) : (
        '请保持当前标签页打开'
      )}
    </footer>
  )
}

export function ImportProgress() {
  const tasks = useImportTasks((s) => s.tasks)
  return tasks.length ? <FloatingTasks tasks={tasks} /> : null
}

function FloatingTasks({ tasks }: { tasks: ImportTask[] }) {
  const [mini, setMini] = useState(false)
  const [selected, setSelected] = useState<string>()
  const { ref, handle, moved, onKeyDown } = useFloatingPosition()
  const running = tasks.filter((t) => !t.endedAt)
  const failed = tasks.filter((t) => t.error).length
  const task = tasks.find((t) => t.id === selected) ?? running[0] ?? tasks[0]
  const count =
    [running.length && running.length + ' 份进行中', failed && failed + ' 份失败'].filter(Boolean).join(' · ') ||
    tasks.length + ' 份已完成'
  return (
    <div
      ref={ref}
      onKeyDown={(event) => {
        if (event.key === 'Escape') setMini(true)
        else onKeyDown(event)
      }}
      className="fixed z-40 w-max max-w-[calc(100vw-24px)] text-sm"
      aria-label="导入进度"
      role="region"
    >
      <span className="sr-only" role="status">
        {task.name}，{summary(task)}，{count}
      </span>
      {mini ? (
        <button
          type="button"
          {...handle}
          aria-expanded={false}
          onClick={(event) => {
            if (!moved.current || event.detail === 0) setMini(false)
          }}
          className="flex h-12 touch-none items-center gap-2.5 rounded-full border bg-card px-4 font-medium shadow-panel transition-colors select-none hover:border-gold active:cursor-grabbing"
        >
          <Indicator state={running.length ? 'active' : failed ? 'error' : 'done'} />
          {tasks.length === 1 ? summary(task) : count}
          <span className="flex items-center gap-1 border-l pl-3 text-[13px] text-gold">
            点击展开
            <ChevronDown className="size-4" />
          </span>
        </button>
      ) : (
        <section className="flex max-h-[calc(100vh-24px)] w-[432px] max-w-full flex-col overflow-hidden rounded-2xl border bg-card shadow-panel">
          <header className="flex h-13 shrink-0 items-center border-b pr-2.5">
            <div
              {...handle}
              className="flex h-full flex-1 cursor-grab touch-none items-center gap-2 pl-4 select-none active:cursor-grabbing"
            >
              <GripVertical className="size-4 text-muted-foreground" aria-hidden />
              <h2 className="text-[17px]">导入进度</h2>
              {tasks.length > 1 && (
                <span className="ml-1 border-l pl-3 text-[13px] text-muted-foreground">{count}</span>
              )}
            </div>
            <Button
              variant="ghost"
              size="icon"
              aria-label="收起为胶囊"
              title="收起为胶囊"
              onClick={() => setMini(true)}
            >
              <X />
            </Button>
          </header>
          <div className="min-h-0 overflow-y-auto">
            <div className="flex items-center gap-3 px-5 py-4">
              <FileSummary task={task} />
            </div>
            <Details task={task} />
            {tasks
              .filter((other) => other.id !== task.id)
              .map((other) => (
                <button
                  type="button"
                  key={other.id}
                  onClick={() => setSelected(other.id)}
                  className="flex w-full items-center gap-3 border-t px-5 py-3 hover:bg-accent"
                >
                  <FileSummary task={other} compact />
                  <ChevronDown className="size-4 shrink-0 text-muted-foreground" />
                </button>
              ))}
          </div>
          <Footer key={task.progress?.retry?.at ?? task.id} task={task} />
        </section>
      )}
    </div>
  )
}
