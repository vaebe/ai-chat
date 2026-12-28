export async function getFileHash(file: File) {
  const arrayBuffer = await file.arrayBuffer()
  const hashBuffer = await crypto.subtle.digest('SHA-256', arrayBuffer)
  const hashArray = Array.from(new Uint8Array(hashBuffer))
  return hashArray.map((b) => b.toString(16).padStart(2, '0')).join('')
}

// 直传原件时只携带签名要求的请求头，不发送登录信息或当前页面地址。
export async function uploadFile(
  ticket: { url: string; headers?: Record<string, string> },
  file: File,
  request = fetch,
  signal?: AbortSignal
) {
  const upload = await request(ticket.url, {
    method: 'PUT',
    headers: ticket.headers,
    body: file,
    signal,
    credentials: 'omit',
    referrerPolicy: 'no-referrer',
    redirect: 'error'
  }).catch(() => {
    signal?.throwIfAborted()
    throw new Error('文件上传中断，请重试')
  })
  if (!upload.ok) throw new Error('文件上传失败，请重试')
}
