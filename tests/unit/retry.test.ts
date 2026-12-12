import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { LogicalConversation } from '../../src/domain/model.ts'
import { DomainError } from '../../src/domain/model.ts'
import { addTurn, createConversation, markRunRunning, markRunSubmitted, beginRun } from '../../src/domain/transitions.ts'
import { VersionRepository } from '../../src/storage/version-repository.ts'
import { RetryCoordinator } from '../../src/application/retry.ts'
import { FakeAdapter } from '../helpers/fake-adapter.ts'

let tick = 0
const clock = { now: () => new Date(Date.UTC(2026, 10, 2, 2, 0, tick++)).toISOString() }

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'variants-coord-'))
  const repository = new VersionRepository({ root: dir })
  let conversation = createConversation('conv-1', clock)
  conversation = addTurn(conversation, {
    id: 'turn-1',
    conversationId: 'conv-1',
    parentVariantId: null,
    baseRef: { sessionId: 'source-1', seq: 17 },
    anchorMessageId: 'assistant-anchor-1',
    inputBundleRef: { content: [[{ type: 'text', text: 'Q1' }]], attachments: [] },
    createdAt: clock.now(),
  })
  await repository.write(conversation)
  const adapter = new FakeAdapter()
  const coordinator = new RetryCoordinator({ repository, adapter, clock })
  return { dir, repository, adapter, coordinator }
}

const request = (overrides: Record<string, unknown> = {}) => ({
  conversationId: 'conv-1',
  sessionId: 'source-1',
  turnId: 'turn-1',
  operationId: 'op-1',
  payloadHash: 'hash-1',
  guide: null,
  expectedRevision: 0,
  expectedHeadRef: null,
  ...overrides,
})

test('retry completes a candidate, activates it and records everything', async (t) => {
  const { dir, repository, adapter, coordinator } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))

  const result = await coordinator.retry(request())
  assert.equal(result.state, 'READY')
  assert.equal(result.activated, true)
  assert.equal(result.variantId, 'variant-run-op-1')
  assert.equal(result.branchId, 'candidate-1')
  assert.equal(result.deduplicated, false)

  const conversation = (await repository.read('conv-1')) as LogicalConversation
  assert.equal(conversation.activeBranchId, 'candidate-1')
  assert.equal(conversation.revision, 1)
  assert.equal(conversation.variants['variant-run-op-1'].status, 'ready')
  assert.deepEqual(adapter.calls, [
    'captureBase',
    'prepareCandidate',
    'startGeneration',
    'observeGeneration',
    'finishGuidance',
  ])
})

test('retry is idempotent for the same operationId', async (t) => {
  const { dir, adapter, coordinator } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))

  const first = await coordinator.retry(request())
  const second = await coordinator.retry(request())
  assert.equal(second.deduplicated, true)
  assert.equal(second.runId, first.runId)
  assert.equal(adapter.calls.filter((call) => call === 'prepareCandidate').length, 1)
})

test('rewrite creates a switchable version without replaying the question or installing guidance', async (t) => {
  const { dir, coordinator, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const first = await coordinator.rewrite(request())
  assert.equal(first.state, 'READY')
  assert.equal(first.activated, true)
  assert.equal(first.conversation.activeBranchId, 'rewritten-1')
  assert.deepEqual(adapter.calls, ['captureBase', 'rewriteCandidate'])
  const second = await coordinator.rewrite(request())
  assert.equal(second.deduplicated, true)
  assert.equal(adapter.calls.filter((call) => call === 'rewriteCandidate').length, 1)
  await assert.rejects(() => coordinator.retry(request()), (error: any) => error.code === 'OPERATION_CONFLICT')
})

test('live editing waits for its own session to be displayed and publishes only after completion', async (t) => {
  const { dir, coordinator, adapter, repository } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const edit = adapter.rewriteCandidate.bind(adapter)
  let displayed!: () => void
  const prepared = new Promise<void>(resolve => { displayed = resolve })
  adapter.rewriteCandidate = async plan => {
    const ready = plan.waitForDisplay!('rewritten-1', new AbortController().signal)
    displayed()
    await ready
    return edit(plan)
  }
  const pending = coordinator.rewrite(request({ streamRewrite: true }))
  await prepared
  for (let attempt = 0; attempt < 100; attempt++) {
    if ((await repository.read('conv-1'))?.runs['run-op-1'].state === 'SUBMITTED') break
    await new Promise(resolve => setTimeout(resolve, 10))
  }
  const before = await repository.read('conv-1')
  assert.equal(before?.runs['run-op-1'].candidateSessionId, 'rewritten-1')
  assert.equal(before?.activeBranchId, null)
  assert.equal(coordinator.displayed('conv-1', 'run-op-1', 'source-1'), false)
  assert.equal(coordinator.displayed('other', 'run-op-1', 'rewritten-1'), false)
  assert.ok(!adapter.calls.includes('rewriteCandidate'))
  assert.equal(coordinator.displayed('conv-1', 'run-op-1', 'rewritten-1'), true)
  assert.equal((await pending).activated, true)
  assert.equal(coordinator.displayed('conv-1', 'run-op-1', 'rewritten-1'), false)
})

test('stopping a rewrite during source capture records CANCELLED without calling the model', async (t) => {
  const { dir, coordinator, adapter, repository } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let release!: () => void, started!: () => void
  const captured = new Promise<void>((resolve) => { started = resolve })
  const waiting = new Promise<void>((resolve) => { release = resolve })
  const originalCapture = adapter.captureBase.bind(adapter)
  adapter.captureBase = async () => { started(); await waiting; return originalCapture() }
  adapter.cancelGeneration = async () => { throw Object.assign(new Error('no adapter handle yet'), { code: 'RUN_NOT_FOUND' }) }
  const pending = coordinator.rewrite(request())
  await captured
  const cancelled = await coordinator.cancel('conv-1', 'run-op-1')
  assert.equal(cancelled.state, 'CANCELLED')
  release()
  assert.equal((await pending).state, 'CANCELLED')
  assert.equal((await repository.read('conv-1'))?.runs['run-op-1'].state, 'CANCELLED')
  assert.equal(adapter.calls.includes('rewriteCandidate'), false)
})

test('a source change at activation saves the revision without moving the active conversation', async (t) => {
  const { dir, coordinator, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const originalRewrite = adapter.rewriteCandidate.bind(adapter)
  adapter.rewriteCandidate = async (plan) => ({ ...await originalRewrite(plan), canActivate: () => false })
  const result = await coordinator.rewrite(request())
  assert.equal(result.state, 'READY')
  assert.equal(result.activated, false)
  assert.equal(result.conversation.activeBranchId, null)
  assert.equal(result.conversation.runs['run-op-1'].kind, 'rewrite')
})

test('stopping while RUNNING is being persisted prevents a later editing call', async (t) => {
  const { dir, coordinator, adapter, repository } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let reached!: () => void, release!: () => void
  const ready = new Promise<void>((resolve) => { reached = resolve })
  const waiting = new Promise<void>((resolve) => { release = resolve })
  const originalMutate = repository.mutate.bind(repository)
  let paused = false
  repository.mutate = async <T>(id: string, change: Parameters<typeof repository.mutate<T>>[1]): Promise<T> => {
    const result = await originalMutate<T>(id, change)
    if (!paused && (await repository.read('conv-1'))?.runs['run-op-1']?.state === 'RUNNING') {
      paused = true; reached(); await waiting
    }
    return result
  }
  adapter.cancelGeneration = async () => { throw Object.assign(new Error('not started'), { code: 'RUN_NOT_FOUND' }) }
  const pending = coordinator.rewrite(request())
  await ready
  assert.equal((await coordinator.cancel('conv-1', 'run-op-1')).state, 'CANCELLED')
  release()
  assert.equal((await pending).state, 'CANCELLED')
  assert.equal(adapter.calls.includes('rewriteCandidate'), false)
})

test('retry rejects a reused operationId with different parameters', async (t) => {
  const { dir, coordinator } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))

  await coordinator.retry(request())
  await assert.rejects(
    () => coordinator.retry(request({ payloadHash: 'other-hash', expectedRevision: 1 })),
    (error: unknown) => error instanceof DomainError && error.code === 'OPERATION_CONFLICT',
  )
})

test('a failed generation keeps the previous answer and records the failure', async (t) => {
  const { dir, adapter, coordinator } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  adapter.script = ['accepted', 'running', 'failed']
  adapter.failure = 'model rejected'

  const result = await coordinator.retry(request())
  assert.equal(result.state, 'FAILED')
  assert.equal(result.activated, false)
  assert.equal(result.conversation.activeBranchId, null)
  assert.equal(result.conversation.runs['run-op-1'].error, 'model rejected')
  assert.deepEqual(adapter.calls.slice(-2), ['observeGeneration', 'finishGuidance'])
})

test('adapter errors fail the run and release guidance', async (t) => {
  const { dir, repository, adapter, coordinator } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  adapter.captureError = new Error('source session not live')

  await assert.rejects(() => coordinator.retry(request()), /source session not live/)
  const conversation = (await repository.read('conv-1')) as LogicalConversation
  assert.equal(conversation.runs['run-op-1'].state, 'FAILED')
  assert.equal(conversation.runs['run-op-1'].error, 'source session not live')
  assert.equal(conversation.activeBranchId, null)
})

test('a second candidate can be selected only through CAS', async (t) => {
  const { dir, coordinator, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))

  const first = await coordinator.retry(request())
  assert.equal(first.activated, true)
  adapter.script = ['accepted', 'running', 'completed']
  adapter.anchorMessageId = 'candidate-anchor-1'
  const second = await coordinator.retry(request({
    sessionId: 'candidate-1',
    operationId: 'op-2',
    expectedRevision: 1,
    expectedHeadRef: { sessionId: 'candidate-1', seq: 9 },
    guide: { presetId: null, presetVersion: null, instruction: 'GUIDE' },
  }))
  assert.equal(second.state, 'READY')
  assert.equal(second.activated, true)
  assert.equal(second.conversation.activeBranchId, 'candidate-2')
  assert.equal(second.conversation.revision, 2)

  const selected = await coordinator.select('conv-1', {
    variantId: first.variantId as string,
    expectedRevision: 2,
    expectedHeadRef: { sessionId: 'candidate-2', seq: 9 },
    targetHasContinuation: false,
  })
  assert.equal(selected.activeBranchId, 'candidate-1')
  assert.equal(selected.revision, 3)

  await assert.rejects(
    () => coordinator.select('conv-1', {
      variantId: first.variantId as string,
      expectedRevision: 1,
      expectedHeadRef: null,
      targetHasContinuation: false,
    }),
    (error: unknown) => error instanceof DomainError && error.code === 'REVISION_MISMATCH',
  )
})

test('a running retry persists its candidate session for view recovery', async (t) => {
  const { dir, repository, adapter, coordinator } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  let release!: () => void, observing!: () => void
  const waiting = new Promise<void>((resolve) => { release = resolve })
  const observed = new Promise<void>((resolve) => { observing = resolve })
  adapter.observeGeneration = async function* () {
    observing()
    await waiting
    yield { runId: 'run-op-1', sessionId: 'candidate-1', state: 'completed', refs: adapter.lastRefs, error: null }
  }

  const pending = coordinator.retry(request())
  await observed
  const running = await repository.read('conv-1')
  assert.equal(running?.runs['run-op-1'].state, 'RUNNING')
  assert.equal(running?.runs['run-op-1'].candidateSessionId, 'candidate-1')
  assert.equal(running?.runs['run-op-1'].branchId, null, 'an unfinished candidate is not a published branch')

  assert.equal((await repository.findBySession('candidate-1'))?.id, 'conv-1')
  assert.deepEqual(await coordinator.recover('conv-1', running!), [], 'startup must not interrupt a locally owned run')
  release()
  assert.equal((await pending).state, 'READY')
})

test('cancel stops a live run and records CANCELLED', async (t) => {
  const { dir, repository, adapter, coordinator } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  // seed a run already in RUNNING, as a live generation would be
  await repository.mutate('conv-1', (conversation) => {
    const begun = beginRun(conversation, {
      runId: 'run-live', operationId: 'op-live', payloadHash: 'hash-live', turnId: 'turn-1',
      expectedRevision: conversation.revision, expectedHeadRef: null, guideSnapshot: null,
    }, clock)
    let next = markRunSubmitted(begun.conversation, 'run-live', clock)
    next = markRunRunning(next, 'run-live', clock)
    return { conversation: next, result: null }
  })

  const result = await coordinator.cancel('conv-1', 'run-live')
  assert.equal(result.state, 'CANCELLED')
  assert.equal(result.conversation.activeBranchId, null)
  assert.equal(adapter.calls.includes('cancelGeneration'), true)
})

test('recovery marks non-terminal runs as RECOVERY_REQUIRED and keeps the selection', async (t) => {
  const { dir, repository, coordinator } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await repository.mutate('conv-1', (conversation) => {
    const begun = beginRun(conversation, {
      runId: 'run-live', operationId: 'op-live', payloadHash: 'hash-live', turnId: 'turn-1',
      expectedRevision: conversation.revision, expectedHeadRef: null, guideSnapshot: null,
    }, clock)
    return { conversation: markRunSubmitted(begun.conversation, 'run-live', clock), result: null }
  })

  const before = await repository.read('conv-1')
  const marked = await coordinator.recover('conv-1')
  assert.deepEqual(marked, ['run-live'])
  const conversation = (await repository.read('conv-1')) as LogicalConversation
  assert.equal(conversation.runs['run-live'].state, 'RECOVERY_REQUIRED')
  const write = t.mock.method(repository, 'write')
  assert.deepEqual(await coordinator.recover('conv-1', before!), [], 'a stale scan rechecks under the lock')
  assert.deepEqual(await coordinator.recover('conv-1'), [])
  assert.equal(write.mock.callCount(), 0)
  assert.equal(conversation.activeBranchId, null)
})

test('startup skips completed conversations without rereading, locking or touching them', async (t) => {
  const { dir, coordinator, repository } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await coordinator.retry(request())
  const [snapshot] = await repository.initializeIndex()
  const read = t.mock.method(repository, 'read')
  const lock = t.mock.method(repository, 'acquireWriter')
  const write = t.mock.method(repository, 'write')
  assert.deepEqual(await coordinator.recover(snapshot.id, snapshot), [])
  assert.equal(read.mock.callCount(), 0)
  assert.equal(lock.mock.callCount(), 0)
  assert.equal(write.mock.callCount(), 0)
})
