import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { VersionRepository } from '../../src/storage/version-repository.ts'
import { RetryCoordinator } from '../../src/application/retry.ts'
import { AnswerVariantsService } from '../../src/application/service.ts'
import { createRoutes, type RouteRequest } from '../../src/host/routes.ts'
import { FakeAdapter } from '../helpers/fake-adapter.ts'

let tick = 0
const clock = { now: () => new Date(Date.UTC(2026, 10, 2, 5, 0, tick++)).toISOString() }

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'variants-routes-'))
  const repository = new VersionRepository({ root: dir })
  const adapter = new FakeAdapter()
  const coordinator = new RetryCoordinator({ repository, adapter, clock })
  const service = new AnswerVariantsService({ repository, adapter, coordinator, clock })
  const routes = new Map(createRoutes(service).map((route) => [route.path, route]))
  const call = async (path: string, body: unknown): Promise<{ status: number; json: any }> => {
    const route = routes.get(path)
    assert.ok(route, 'route exists: ' + path)
    const request: RouteRequest = { json: async () => body }
    const response = await route.fetch(request)
    return { status: response.status, json: await response.json() as any }
  }
  return { dir, call }
}

const BASE = {
  conversationId: 'conv-1',
  sessionId: 'source-1',
  turnId: 'turn-1',
}

test('capabilities and adopt routes answer with the shared envelope', async (t) => {
  const { dir, call } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))

  const capabilities = await call('/api/answer-variants/capabilities', {})
  assert.equal(capabilities.status, 200)
  assert.equal(capabilities.json.ok, true)
  assert.equal(capabilities.json.capabilities.forkPrefix, true)

  const adopted = await call('/api/answer-variants/adopt', BASE)
  assert.equal(adopted.status, 200)
  assert.equal(adopted.json.ok, true)
  assert.equal(adopted.json.view.turns.length, 1)
})

test('retry and status routes expose the candidate state', async (t) => {
  const { dir, call } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await call('/api/answer-variants/adopt', BASE)

  const retry = await call('/api/answer-variants/retry', {
    ...BASE,
    operationId: 'op-1',
    payloadHash: 'hash-1',
    guide: { instruction: 'GUIDE' },
    expectedRevision: 1,
    expectedHeadRef: { sessionId: 'source-1', seq: 9 },
  })
  assert.equal(retry.status, 200)
  assert.equal(retry.json.state, 'READY')
  assert.equal(retry.json.activated, true)
  assert.equal(retry.json.view.activeSessionId, 'candidate-1')

  const status = await call('/api/answer-variants/status', { conversationId: 'conv-1', runId: 'run-op-1' })
  assert.equal(status.json.run.state, 'READY')
  assert.equal(status.json.run.activeBranchId, 'candidate-1')
})

test('routes map domain and adapter errors to stable codes', async (t) => {
  const { dir, call } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))

  const missing = await call('/api/answer-variants/view', { conversationId: 'missing' })
  assert.equal(missing.status, 404)
  assert.equal(missing.json.code, 'NOT_FOUND')

  const bad = await call('/api/answer-variants/adopt', { conversationId: 'conv-1' })
  assert.equal(bad.status, 409)
  assert.equal(bad.json.ok, false)
  assert.equal(bad.json.code, 'INVALID_STATE')
})

test('select route enforces the expected revision', async (t) => {
  const { dir, call } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await call('/api/answer-variants/adopt', BASE)
  await call('/api/answer-variants/retry', {
    ...BASE,
    operationId: 'op-1',
    payloadHash: 'hash-1',
    guide: null,
    expectedRevision: 1,
    expectedHeadRef: { sessionId: 'source-1', seq: 9 },
  })

  const stale = await call('/api/answer-variants/select', {
    conversationId: 'conv-1',
    variantId: 'variant-run-op-1',
    expectedRevision: 0,
    expectedHeadRef: null,
    targetHasContinuation: false,
  })
  assert.equal(stale.status, 409)
  assert.equal(stale.json.code, 'REVISION_MISMATCH')

  const selected = await call('/api/answer-variants/select', {
    conversationId: 'conv-1',
    variantId: 'variant-run-op-1',
    expectedRevision: 2,
    expectedHeadRef: { sessionId: 'candidate-1', seq: 9 },
    targetHasContinuation: false,
  })
  assert.equal(selected.status, 200)
  assert.equal(selected.json.view.revision, 2)
})
test('resolve route connects a candidate session back to its conversation', async (t) => {
  const { dir, call } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await call('/api/answer-variants/adopt', BASE)
  await call('/api/answer-variants/retry', {
    ...BASE, operationId: 'op-1', payloadHash: 'hash-1', guide: null, expectedRevision: 1, expectedHeadRef: { sessionId: 'source-1', seq: 9 },
  })

  const found = await call('/api/answer-variants/resolve', { sessionId: 'candidate-1' })
  assert.equal(found.status, 200)
  assert.equal(found.json.found, true)
  assert.equal(found.json.view.conversationId, 'conv-1')

  const missing = await call('/api/answer-variants/resolve', { sessionId: 'nope' })
  assert.equal(missing.json.found, false)
})
test('branch route starts a new conversation from a version', async (t) => {
  const { dir, call } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await call('/api/answer-variants/adopt', BASE)
  const retried = await call('/api/answer-variants/retry', {
    ...BASE, operationId: 'op-1', payloadHash: 'hash-1', guide: null,
    expectedRevision: 1, expectedHeadRef: { sessionId: 'source-1', seq: 9 },
  })
  const branched = await call('/api/answer-variants/branch', {
    conversationId: 'conv-1',
    variantId: retried.json.variantId,
    expectedRevision: retried.json.view.revision,
  })
  assert.equal(branched.status, 200)
  assert.equal(branched.json.view.activeSessionId, 'continuation-1')
})
