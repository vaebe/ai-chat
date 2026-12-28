import { useState } from 'react'
import { FileUp } from 'lucide-react'
import { nanoid } from 'nanoid'
import { toast } from 'sonner'
import { validateUpload, acceptedFiles, plugins, findPlugin, type ParseMode } from '@/app/ai/knowledge/import/formats'
import type { KnowledgeDocument } from '@/app/ai/knowledge/types'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Textarea } from '@/components/ui/textarea'
import { currentProgress, startImport } from '../import/import-session'

interface ImportDialogProps {
  baseId: string
  documents: KnowledgeDocument[]
  pdfCloud: { id: string; label: string } | null
  target?: KnowledgeDocument
  onClose: () => void
}

export function ImportDialog({ baseId, documents, pdfCloud, target, onClose }: ImportDialogProps) {
  const [paste, setPaste] = useState(false)
  const [file, setFile] = useState<File>()
  const [parseMode, setParseMode] = useState<ParseMode>('browser')
  const [text, setText] = useState('')
  const [title, setTitle] = useState(target?.name ?? '')
  const [choice, setChoice] = useState('')
  const inputName = paste ? title.trim() : (file?.name ?? '')
  const name = paste && inputName && !/\.(md|txt)$/i.test(inputName) ? inputName + '.txt' : inputName
  const duplicates = !target ? documents.filter((doc) => doc.name === name) : []
  const plugin = findPlugin(name)
  function busy(doc: KnowledgeDocument) {
    return !!doc.pending && (!doc.pending.canReplace || currentProgress().has(doc.pending.id))
  }
  function changed() {
    setChoice('')
    setParseMode('browser')
  }

  function submit() {
    const documentId = target?.id ?? duplicates.find((doc) => doc.id === choice)?.id
    try {
      const original = paste ? new File([text], name, { type: 'text/plain; charset=utf-8' }) : file
      if (!original) throw new Error('请先选择文件')
      validateUpload(name, original.size)
      startImport({
        file: original,
        mode: paste ? 'browser' : parseMode,
        target: { baseId, requestId: nanoid(), name, ...(documentId ? { documentId } : {}) }
      })
      onClose()
    } catch (error) {
      toast.error(error instanceof Error ? error.message : '无法开始导入')
    }
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto">
        <DialogHeader>
          <DialogTitle>{target ? '替换文档' : '导入文档'}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {target && `「${target.name}」将在新版本可用后更新。`}
            文档文本会发送给在线向量模型，用于检索。请确认你可以分享这些资料。
            提交后可继续聊天或切换知识库，完成后会通知你。请保持此标签页打开。
          </DialogDescription>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
          className="space-y-4"
        >
          <fieldset className="grid min-w-0 gap-4">
            <div className="flex gap-1 rounded-lg bg-secondary p-1">
              {['上传文件', '粘贴文本'].map((label, i) => (
                <Button
                  key={label}
                  type="button"
                  variant="ghost"
                  aria-pressed={paste === !!i}
                  className="flex-1 aria-pressed:bg-card aria-pressed:text-gold aria-pressed:shadow-soft"
                  onClick={() => {
                    if (paste !== !!i) {
                      setPaste(!!i)
                      changed()
                    }
                  }}
                >
                  {label}
                </Button>
              ))}
            </div>
            {paste ? (
              <>
                <Input
                  aria-label="文档名称"
                  placeholder="文档名称"
                  required
                  value={title}
                  onChange={(event) => {
                    changed()
                    setTitle(event.target.value)
                  }}
                />
                <Textarea
                  aria-label="文档正文"
                  placeholder="粘贴正文，最多 200 万字…"
                  required
                  className="max-h-56 min-h-36"
                  value={text}
                  onChange={(event) => {
                    changed()
                    setText(event.target.value)
                  }}
                />
              </>
            ) : (
              <label className="relative grid cursor-pointer justify-items-center gap-2 rounded-xl border border-dashed border-gold/45 bg-accent/45 px-6 py-8 text-center focus-within:ring-2 focus-within:ring-gold">
                <FileUp className="size-7 text-gold" strokeWidth={1.5} />
                <span className="max-w-full wrap-anywhere">{file?.name ?? '点击选择或拖入一份文件'}</span>
                <span className="text-xs text-muted-foreground">
                  {plugins.map((item) => (
                    <span key={item.extension} className="block">
                      {item.hint}
                    </span>
                  ))}
                </span>
                <input
                  className="absolute inset-0 size-full cursor-pointer opacity-0"
                  type="file"
                  accept={acceptedFiles}
                  onChange={(event) => {
                    changed()
                    const selected = event.target.files?.[0]
                    setFile(selected)
                  }}
                />
              </label>
            )}
            {!paste && plugin?.cloud && (
              <fieldset className="grid gap-2 text-sm">
                <legend className="mb-2 font-medium">解析方式</legend>
                {(
                  [
                    ['browser', '浏览器提取文字'],
                    ['auto', '自动选择（任一页缺少文字时整份交给云端）'],
                    ['cloud', '云端 AI 识别']
                  ] as const
                ).map(
                  ([value, label]) =>
                    (value !== 'auto' || plugin.output === 'pages') && (
                      <label key={value} className="flex items-center gap-2 has-disabled:opacity-50">
                        <input
                          type="radio"
                          name="parser"
                          disabled={!pdfCloud && value !== 'browser'}
                          checked={parseMode === value}
                          onChange={() => setParseMode(value)}
                        />
                        {label}
                      </label>
                    )
                )}
                {parseMode !== 'browser' && pdfCloud ? (
                  <p className="text-xs text-gold">云端解析会将整份原件发送至 {pdfCloud.label}，服务商可能收费。</p>
                ) : (
                  <p className="text-xs text-muted-foreground">
                    {plugin.output === 'pages' && '浏览器只读取文字层，扫描件需要云端识别。'}
                    {!pdfCloud && '当前站点未启用云端识别。'}
                  </p>
                )}
              </fieldset>
            )}
            {duplicates.length > 0 && (
              <fieldset className="grid gap-2">
                <legend className="mb-1 text-gold">已有同名文档，请选择导入方式</legend>
                {duplicates.map((doc) => (
                  <label key={doc.id} className="flex items-center gap-2">
                    <input
                      type="radio"
                      name="duplicate"
                      required
                      disabled={busy(doc)}
                      checked={choice === doc.id}
                      onChange={() => setChoice(doc.id)}
                    />
                    替换已有文档（{new Date(doc.updatedAt).toLocaleString('zh-CN')}）{busy(doc) && ' · 处理中'}
                  </label>
                ))}
                <label className="flex items-center gap-2">
                  <input
                    type="radio"
                    name="duplicate"
                    required
                    checked={choice === 'new'}
                    onChange={() => setChoice('new')}
                  />
                  另存为新文档
                </label>
              </fieldset>
            )}
          </fieldset>
          <DialogFooter>
            <Button type="button" variant="secondary" onClick={onClose}>
              取消
            </Button>
            <Button type="submit" disabled={!name || (paste && !text.trim()) || (!!duplicates.length && !choice)}>
              确认导入
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}
