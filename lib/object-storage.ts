import 'server-only'
import { Agent, globalAgent } from 'node:https'
import { PutObjectCommand } from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'
import { HttpError } from './http.ts'
import { Files } from 'files-sdk'
import { neon, type NeonAdapter } from 'files-sdk/neon'

// 按用途固定桶名，调用方仍需在服务端校验用户和文件归属。
function privateBucket(bucket: 'uploads' | 'rag') {
  let files: Files<NeonAdapter> | undefined
  return () => {
    // 普通聊天不依赖存储配置，实际访问文件时再初始化。
    if (!files) {
      const { AWS_ENDPOINT_URL_S3, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY } = process.env
      if (!AWS_ENDPOINT_URL_S3 || !AWS_ACCESS_KEY_ID || !AWS_SECRET_ACCESS_KEY)
        throw new HttpError(503, '文件存储暂不可用')
      files = new Files({
        adapter: neon({ bucket, accessKeyId: AWS_ACCESS_KEY_ID, secretAccessKey: AWS_SECRET_ACCESS_KEY })
      })
      // AWS SDK 会另建 Agent。本地读回与浏览器使用同一套已有代理设置，不更改全局网络。
      const handler = files.raw.config.requestHandler
      const localProxy =
        process.env.NODE_ENV !== 'production' &&
        process.env.NODE_USE_ENV_PROXY !== '0' &&
        (process.env.HTTPS_PROXY || process.env.https_proxy)
      if (
        (globalAgent.options.proxyEnv || localProxy) &&
        'updateHttpClientConfig' in handler &&
        typeof handler.updateHttpClientConfig === 'function'
      ) {
        const agent = globalAgent.options.proxyEnv ? globalAgent : new Agent({ keepAlive: true, proxyEnv: process.env })
        handler.updateHttpClientConfig('httpsAgent', agent)
      }
    }
    return files
  }
}

export const getChatAttachments = privateBucket('uploads')
export const getKnowledgeDocuments = privateBucket('rag')

export type UploadOptions = {
  key: string
  size: number
  contentType: string
  digest: string
  expiresIn: number
}

export async function signUpload(
  files: Files<NeonAdapter>,
  { key, size, contentType, digest, expiresIn }: UploadOptions
) {
  const checksum = Buffer.from(digest, 'hex').toString('base64')
  const command = new PutObjectCommand({
    Bucket: files.adapter.bucket,
    Key: key,
    ContentLength: size,
    ContentType: contentType,
    ChecksumSHA256: checksum
  })
  const url = await getSignedUrl(files.raw, command, {
    expiresIn,
    signableHeaders: new Set(['content-type', 'content-length']),
    unhoistableHeaders: new Set(['x-amz-checksum-sha256'])
  })
  const signed = new URL(url).searchParams.get('X-Amz-SignedHeaders')?.split(';')
  if (!['content-length', 'content-type', 'x-amz-checksum-sha256'].every((header) => signed?.includes(header))) {
    throw new HttpError(503, '暂时无法安全地上传文件')
  }
  // 浏览器根据 File 的长度自动设置 Content-Length。
  return {
    url,
    method: 'PUT' as const,
    headers: { 'Content-Type': contentType, 'x-amz-checksum-sha256': checksum },
    expiresAt: new Date(Date.now() + expiresIn * 1000).toISOString()
  }
}
