import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDshAdapter } from '../../src/host/dsh-adapter.ts'
import type { CandidatePlan } from '../../src/host/adapter.ts'

const plan: CandidatePlan = {
  conversationId: 'conversation', turnId: 'turn', runId: 'run',
  base: {
    baseRef: { sessionId: 'source', seq: -1 }, inputBundleRef: { content: [[{ type: 'text', text: 'question' }]], attachments: [] },
    seedEvents: [], inheritedEventCount: 0, cwd: null, agentPreset: null, anchorMessageId: null, responseStartSeq: null, responseEndSeq: null,
  },
  guide: { presetId: null, presetVersion: null, instruction: 'this run only' },
  agentOptions: { provider: 'mock', model: 'mock-answer' },
}

function fixture(ephemeral: unknown) {
  const sections: unknown[] = []
  const calls: unknown[] = []
  let disposals = 0
  const systemPrompt = { section: (value: unknown) => { sections.push(value); return () => { disposals += 1 } } }
  const scoped = {
    get: (key: string) => key === 'ephemeralPrompt' ? ephemeral : key === 'systemPrompt' ? systemPrompt : undefined,
    on: () => () => {},
  }
  const adapter = createDshAdapter({
    get: (key: string) => key === 'agents' ? {
      create: async (options: any) => {
        calls.push(options.sessionId)
        await options.setup(scoped)
        return { agent: { session: { id: options.sessionId, seq: 0 } }, dispose: async () => {} }
      },
    } : undefined,
    on: () => () => {},
  })
  return { adapter, sections, calls, disposals: () => disposals }
}

test('adapter uses the candidate-scoped ephemeral service and disposes the exact registration once', async () => {
  let disposed = 0
  let registration: unknown[] = []
  const f = fixture({ set: (...args: unknown[]) => { registration = args; return () => { disposed += 1 } } })
  const candidate = await f.adapter.prepareCandidate(plan)
  assert.deepEqual(registration, [candidate.sessionId, 'this run only'])
  assert.deepEqual(f.sections, [])
  await f.adapter.finishGuidance(plan.runId)
  await f.adapter.finishGuidance(plan.runId)
  await f.adapter.close()
  assert.equal(disposed, 1)
})

test('adapter preserves legacy host guidance and cleans it on unmount', async () => {
  const f = fixture(undefined)
  await f.adapter.prepareCandidate(plan)
  assert.deepEqual(f.sections, [{ name: 'answer-variants:guide', order: 9000, text: 'this run only' }])
  await f.adapter.close()
  assert.equal(f.disposals(), 1)
})

test('adapter refuses an incompatible ephemeral service instead of silently using leaky fallback', async () => {
  for (const service of [{}, { set: () => undefined }]) {
    const f = fixture(service)
    await assert.rejects(f.adapter.prepareCandidate(plan), { code: 'NO_SERVICE' })
    assert.deepEqual(f.sections, [])
  }
})
