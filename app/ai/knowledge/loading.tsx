'use client'

import { usePathname } from 'next/navigation'
import { KnowledgeFrame } from './frame'

export default function KnowledgeLoading() {
  return <KnowledgeFrame detail={usePathname().startsWith('/ai/knowledge/')} />
}
