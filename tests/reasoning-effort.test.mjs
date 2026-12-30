import assert from 'node:assert/strict'
import { test } from 'node:test'
import { getReasoningEfforts, reasoningEffortSchema } from '../app/ai/reasoning.ts'
import { selectReasoningEffort, useInputStore } from '../app/ai/store/input-store.ts'

test('默认模型的离线选项与服务端一致，未选择时沿用模型默认值', () => {
  const state = useInputStore.getInitialState()
  assert.deepEqual(state.models, [
    {
      id: 'deepseek/deepseek-v4.1-flash-1214',
      name: 'DeepSeek V4.1 Flash 1214',
      brand: 'deepseek',
      provider: 'baseten',
      reasoningEfforts: ['none', 'low', 'high', 'max']
    }
  ])
  assert.deepEqual(state.models[0].reasoningEfforts, getReasoningEfforts(state.selectedModel))
  assert.equal(selectReasoningEffort(state), undefined)
})

test('只提供模型可用的思考强度，未知模型和非推理模型不提供选项', () => {
  assert.deepEqual(getReasoningEfforts('deepseek/deepseek-v4.1-flash-1214'), ['none', 'low', 'high', 'max'])
  assert.deepEqual(getReasoningEfforts('openai/gpt-5.4-pro'), ['medium', 'high', 'xhigh'])
  assert.deepEqual(getReasoningEfforts('openai/gpt-4o'), [])
  assert.deepEqual(getReasoningEfforts('unknown/model'), [])
  assert.equal(reasoningEffortSchema.safeParse('invalid').success, false)
})

test('按模型选择强度，切换模型或档位失效时不会带上其他设置', () => {
  const deepseek = 'deepseek/deepseek-v4.1-flash-1214'
  const gpt = 'openai/gpt-5.4'
  const state = {
    models: [deepseek, gpt].map((id) => ({ id, reasoningEfforts: getReasoningEfforts(id) })),
    reasoningByModel: { [deepseek]: 'none', [gpt]: 'xhigh' }
  }
  assert.equal(selectReasoningEffort({ ...state, selectedModel: deepseek }), 'none')
  assert.equal(selectReasoningEffort({ ...state, selectedModel: gpt }), 'xhigh')
  state.reasoningByModel[gpt] = 'max'
  assert.equal(selectReasoningEffort({ ...state, selectedModel: gpt }), undefined)
})
