import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDshAdapter } from '../../src/host/dsh-adapter.ts'
import type { CandidatePlan, CapturedPrefix } from '../../src/host/adapter.ts'

function events(withSelection = false): any[] {
  return [
    ...(withSelection ? [{ seq: 0, type: 'agent-preset/selected', data: { agentPreset: 'selected-preset' } }] : []),
    { seq: withSelection ? 1 : 0, type: 'turn/start', data: { turn: 1 } },
    { seq: withSelection ? 2 : 1, type: 'user/message', data: { id: 'q', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'question' }] } },
    { seq: withSelection ? 3 : 2, type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'a', role: 'assistant', content: [{ type: 'text', text: 'answer' }] } } },
    { seq: withSelection ? 4 : 3, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

function candidatePlan(agentPreset: string | null): CandidatePlan {
  return {
    conversationId: 'conversation', turnId: 'turn', runId: 'run',
    base: {
      baseRef: { sessionId: 'source', seq: -1 },
      inputBundleRef: { content: [[{ type: 'text', text: 'question' }]], attachments: [] },
      seedEvents: [], inheritedEventCount: 0, cwd: '/tmp/source', agentPreset,
      anchorMessageId: null, responseStartSeq: null, responseEndSeq: null,
    },
    guide: null,
    agentOptions: { provider: 'mock', model: 'mock-answer' },
  }
}

test('prepareCandidate joins the live source composition and records its preset', async () => {
  const created: any[] = [], composed: any[] = []
  const sourceAgent = { ctx: { name: 'source' } }
  const adapter = createDshAdapter({
    get(name: string) {
      if (name === 'agents') return {
        get: () => sourceAgent,
        create: async (options: any) => {
          created.push(options)
          await options.setup({ name: 'candidate' })
          return { agent: { session: { id: options.sessionId, seq: 0 } }, dispose: async () => {} }
        },
      }
      if (name === 'agentPresets') return {
        composedPreset: () => 'live-preset',
        composeFrom: (agentCtx: unknown, parentCtx: unknown) => { composed.push([agentCtx, parentCtx]) },
      }
    },
    on: () => () => {},
  })

  await adapter.prepareCandidate(candidatePlan('recorded-preset'))
  assert.equal(created[0].meta.agentPreset, 'live-preset')
  assert.equal(created[0].meta.cwd, '/tmp/source')
  assert.deepEqual(composed, [[{ name: 'candidate' }, { name: 'source' }]])
  await adapter.close()
})

test('online continuation prefers the latest recorded preset selection', async () => {
  const sessionEvents = events(true)
  const session = { id: 'source', seq: 5, header: { cwd: '/tmp/online', agentPreset: 'header-preset' } }
  const sourceAgent = { ctx: { name: 'source' } }
  const created: any[] = [], composed: any[] = []
  const adapter = createDshAdapter({
    get(name: string) {
      if (name === 'sessions') return { get: () => session, flush: async () => {} }
      if (name === 'sessionPersistence') return {
        stat: async () => ({ header: session.header }),
        open: async () => ({ read: async () => ({ events: sessionEvents, eventState: 'detached-copy' }), close: async () => {} }),
      }
      if (name === 'agents') return {
        get: () => sourceAgent,
        create: async (options: any) => { created.push(options); await options.setup({ name: 'branch' }) },
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'mock', model: 'writer' }) }
      if (name === 'agentPresets') return {
        composedPreset: () => 'selected-preset',
        composeFrom: (agentCtx: unknown, parentCtx: unknown) => { composed.push([agentCtx, parentCtx]) },
      }
    },
    on: () => () => {},
  })

  const prefix = await adapter.capturePrefix({ sessionId: 'source', boundarySeq: 4 })
  assert.equal(prefix.agentPreset, 'selected-preset')
  await adapter.createContinuation({ ...prefix, parentSessionId: 'source' })
  assert.equal(created[0].meta.agentPreset, 'selected-preset')
  assert.equal(created[0].meta.cwd, '/tmp/online')
  assert.deepEqual(composed, [[{ name: 'branch' }, { name: 'source' }]])
})

test('cold continuation restores cwd and mounts the persisted preset', async () => {
  const sessionEvents = events()
  const created: any[] = [], mounted: any[] = []
  const adapter = createDshAdapter({
    get(name: string) {
      if (name === 'sessions') return { get: () => undefined }
      if (name === 'sessionPersistence') return {
        stat: async () => ({ header: { cwd: '/tmp/cold', agentPreset: 'cold-preset' } }),
        open: async () => ({ read: async () => ({ events: sessionEvents, eventState: 'detached-copy' }), close: async () => {} }),
      }
      if (name === 'agents') return {
        get: () => undefined,
        create: async (options: any) => { created.push(options); await options.setup({ name: 'branch' }) },
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'mock', model: 'writer' }) }
      if (name === 'agentPresets') return {
        mount: async (agentCtx: unknown, preset: string) => { mounted.push([agentCtx, preset]) },
      }
    },
    on: () => () => {},
  })

  const prefix: CapturedPrefix = await adapter.capturePrefix({ sessionId: 'cold', boundarySeq: 3 })
  assert.equal(prefix.cwd, '/tmp/cold')
  assert.equal(prefix.agentPreset, 'cold-preset')
  await adapter.createContinuation({ ...prefix, parentSessionId: 'cold' })
  assert.equal(created[0].meta.cwd, '/tmp/cold')
  assert.equal(created[0].meta.agentPreset, 'cold-preset')
  assert.deepEqual(mounted, [[{ name: 'branch' }, 'cold-preset']])
})

test('a recorded preset without the preset service fails before creating a branch', async () => {
  let creates = 0
  const adapter = createDshAdapter({
    get(name: string) {
      if (name === 'agents') return { get: () => undefined, create: async () => { creates += 1 } }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'mock', model: 'writer' }) }
    },
    on: () => () => {},
  })
  const prefix: CapturedPrefix = {
    seedEvents: [], inheritedEventCount: 0, cwd: '/tmp/cold', agentPreset: 'standard',
  }
  await assert.rejects(adapter.createContinuation({ ...prefix, parentSessionId: 'cold' }), { code: 'NO_SERVICE' })
  assert.equal(creates, 0)
})

test('a rosterless source without a preset keeps the bare host composition', async () => {
  const created: any[] = []
  const adapter = createDshAdapter({
    get(name: string) {
      if (name === 'agents') return { get: () => undefined, create: async (options: any) => { created.push(options) } }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'mock', model: 'writer' }) }
    },
    on: () => () => {},
  })
  const prefix: CapturedPrefix = {
    seedEvents: [], inheritedEventCount: 0, cwd: null, agentPreset: null,
  }
  await adapter.createContinuation({ ...prefix, parentSessionId: 'bare' })
  assert.equal(created.length, 1)
  assert.equal(created[0].meta.agentPreset, undefined)
  assert.equal(created[0].setup, undefined)
})
