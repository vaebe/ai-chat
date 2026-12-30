import { knowledgeError } from '@/app/api/knowledge/response'
import { readJson, requireSameOrigin } from '@/lib/http'
import { requireUserId } from '@/lib/auth'
import { sendJson, sendError } from '@/lib/response'
import { withImportTransaction } from '@/app/api/knowledge/documents'
import { id, pendingUpload } from '@/app/api/knowledge/versions'
import { planKey } from '@/app/api/knowledge/storage'
import { getKnowledgeDocuments, signUpload } from '@/lib/object-storage'
import { planFile } from '../../validate-plan'

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  try {
    requireSameOrigin(request)
    const userId = await requireUserId()
    const versionId = id.parse((await params).id)
    const file = planFile.parse(await readJson(request))
    const version = await withImportTransaction(userId, async (tx) => pendingUpload(await tx.version(versionId)))
    const data = await signUpload(getKnowledgeDocuments(), {
      key: planKey(version, file.digest),
      size: file.size,
      contentType: 'application/json',
      digest: file.digest,
      expiresIn: 300
    })
    return sendJson({ data })
  } catch (error) {
    return sendError(knowledgeError(error))
  }
}
