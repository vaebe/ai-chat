import type { Turn } from '../turns.ts'
import { githubTools } from './github-tools.ts'
import { webTools } from './keenable.ts'
import { knowledgeTool } from './knowledge.ts'
import type { TurnSources } from './sources.ts'

export function getChatTools(turn: Turn, enableWebSearch: boolean, sources: TurnSources, controller: AbortController) {
  const { baseId } = turn.scope
  return {
    ...githubTools,
    ...(enableWebSearch && webTools(sources)),
    ...(baseId && { search_knowledge: knowledgeTool(turn, baseId, sources, controller) })
  }
}
