import { type ClassValue, clsx } from 'clsx'
import { NextResponse } from 'next/server'
import { twMerge } from 'tailwind-merge'
import { NextRequest } from 'next/server'
import type { ChatModel } from '@/types/ai'

export function cn(...inputs: ClassValue[]) {
  return twMerge(clsx(inputs))
}

interface SendJson<T = unknown> {
  code?: number
  data?: T
  msg?: string
}

export interface ApiRes<T = unknown> {
  code: number
  msg: string
  data?: T
}

export interface PaginationResData<T = unknown> {
  code: number
  msg: string
  data?: {
    list: T[]
    total: number
    currentPage: number
    totalPages: number
  }
}

export function sendJson(opts: Partial<SendJson>) {
  return NextResponse.json({ code: 0, msg: '', ...opts }, { status: 200 })
}

export const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/

export async function getFileHash(file: File) {
  const arrayBuffer = await file.arrayBuffer()
  const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('')
}

export function getClientIp(req: NextRequest) {
  return (
    req.headers.get('x-forwarded-for')?.split(',')[0] || // Vercel 代理
    req.headers.get('cf-connecting-ip') || // Cloudflare 代理
    req.headers.get('x-real-ip') || // 备用
    'Unknown'
  )
}

// 品牌图标映射表，用于处理特殊情况
const PROVIDER_ICON_MAP: Record<string, string> = {
  alibaba: 'alibaba',
  anthropic: 'anthropic',
  deepseek: 'deepseek',
  google: 'google',
  meta: 'llama', // Meta 的模型使用 llama 图标
  mistral: 'mistral',
  openai: 'openai'
}

// 根据模型 ID 获取正确的图标 provider
function getModelIconProvider(modelId: string): string {
  // 从 modelId 中提取品牌部分（斜杠前的部分）
  // 例如: "alibaba/qwen-3-14b" -> "alibaba"
  const brand = modelId.split('/')[0]?.toLowerCase() || ''

  // 使用映射表获取对应的图标 provider，如果没有映射则直接使用品牌名
  return PROVIDER_ICON_MAP[brand] || brand
}

export async function getAiGatewayModels(signal: AbortSignal): Promise<ChatModel[]> {
  const response = await fetch('/api/models', { signal })
  if (!response.ok) throw new Error(`获取模型列表失败 (HTTP ${response.status})`)

  const { models }: { models: ChatModel[] } = await response.json()
  if (!Array.isArray(models) || !models.length) throw new Error('没有可用的模型')

  return models.map((model) => {
    return {
      ...model,
      specification: {
        ...model.specification,
        apiProvider: model.specification.provider,


        
        provider: getModelIconProvider(model.specification.modelId || model.id)
      }
    }
  })
}
