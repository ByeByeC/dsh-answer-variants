import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import type { LogicalConversation } from '../../src/domain/model.ts'
import { DomainError } from '../../src/domain/model.ts'
import { addTurn } from '../../src/domain/transitions.ts'
import { VersionRepository } from '../../src/storage/version-repository.ts'
import { RetryCoordinator } from '../../src/application/retry.ts'
import { AnswerVariantsService } from '../../src/application/service.ts'
import { FakeAdapter } from '../helpers/fake-adapter.ts'

let tick = 0
const clock = { now: () => new Date(Date.UTC(2026, 10, 2, 4, 0, tick++)).toISOString() }

async function setup() {
  const dir = await mkdtemp(path.join(tmpdir(), 'variants-service-'))
  const repository = new VersionRepository({ root: dir })
  const adapter = new FakeAdapter()
  const coordinator = new RetryCoordinator({ repository, adapter, clock })
  const service = new AnswerVariantsService({ repository, adapter, coordinator, clock })
  return { dir, repository, adapter, coordinator, service }
}

const retryInput = (overrides: Record<string, unknown> = {}) => ({
  conversationId: 'conv-1',
  sessionId: 'source-1',
  turnId: 'turn-1',
  operationId: 'op-1',
  payloadHash: 'hash-1',
  guide: null,
  expectedRevision: 1,
  expectedHeadRef: { sessionId: 'source-1', seq: 9 },
  ...overrides,
})

test('adopt registers a conversation from an open session and is idempotent', async (t) => {
  const { dir, service } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))

  const adopted = await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  assert.equal(adopted.turns.length, 1)
  assert.equal(adopted.turns[0].variants.length, 1)
  assert.equal(adopted.turns[0].variants[0].status, 'ready')
  assert.equal(adopted.turns[0].selectedVariantId?.startsWith('base-variant-'), true)
  assert.equal(adopted.revision, 1)
  assert.equal(adopted.storeRevision, 1)
  assert.equal(adopted.turns[0].anchorMessageId, 'assistant-anchor-1')

  const again = await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  assert.equal(again.storeRevision, 1)
  assert.equal(again.turns[0].variants.length, 1)
})

test('retry produces a selectable candidate and the view reflects it', async (t) => {
  const { dir, service } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })

  const result = await service.retry(retryInput())
  assert.equal(result.state, 'READY')
  assert.equal(result.activated, true)
  assert.equal(result.view.activeSessionId, 'candidate-1')
  assert.equal(result.view.turns[0].selectedVariantId, 'variant-run-op-1')
  assert.equal(result.view.turns[0].variants.length, 2)

  const status = await service.status({ conversationId: 'conv-1', runId: 'run-op-1' })
  assert.equal(status.state, 'READY')
  assert.equal(status.activeBranchId, 'candidate-1')

  const view = await service.view('conv-1')
  assert.equal(view.turns[0].variants.filter((variant) => variant.selected).length, 1)
  assert.equal(view.turns[0].variants.find((variant) => variant.selected)?.variantId, 'variant-run-op-1')
})

test('selection is CAS-guarded end to end', async (t) => {
  const { dir, service } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  await service.retry(retryInput())

  await assert.rejects(
    () => service.select({
      conversationId: 'conv-1',
      variantId: 'variant-run-op-1',
      expectedRevision: 0,
      expectedHeadRef: null,
      targetHasContinuation: false,
    }),
    (error: unknown) => error instanceof DomainError && error.code === 'REVISION_MISMATCH',
  )

  const selected = await service.select({
    conversationId: 'conv-1',
    variantId: 'variant-run-op-1',
    expectedRevision: 2,
    expectedHeadRef: { sessionId: 'candidate-1', seq: 9 },
    targetHasContinuation: false,
  })
  // selecting the already-active branch is a no-op (revision unchanged)
  assert.equal(selected.revision, 2)
  assert.equal(selected.activeSessionId, 'candidate-1')
})

test('capabilities come from the adapter and unknown conversations are NOT_FOUND', async (t) => {
  const { dir, service } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const capabilities = await service.capabilities()
  assert.equal(capabilities.forkPrefix, true)
  assert.equal(capabilities.sessionSwitch, false)
  await assert.rejects(
    () => service.view('missing'),
    (error: unknown) => error instanceof DomainError && error.code === 'NOT_FOUND',
  )
})
test('resolve finds the logical conversation that owns a candidate session', async (t) => {
  const { dir, service } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  assert.equal((await service.resolve('source-1'))?.conversationId, 'conv-1')
  assert.equal(await service.resolve('candidate-1'), null)
  await service.retry(retryInput())

  const found = await service.resolve('candidate-1')
  assert.ok(found)
  assert.equal(found?.conversationId, 'conv-1')
  assert.equal(found?.turns[0].variants.length, 2)
  assert.equal(await service.resolve('unknown-session'), null)
})
test('selecting the active version is a no-op', async (t) => {
  const { dir, service } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  const retried = await service.retry(retryInput())
  const activeVariant = retried.variantId as string

  const view = await service.select({
    conversationId: 'conv-1',
    variantId: activeVariant,
    expectedRevision: retried.view.revision,
    expectedHeadRef: null,
    targetHasContinuation: false,
  })
  assert.equal(view.revision, retried.view.revision)
  assert.equal(view.activeSessionId, retried.view.activeSessionId)
})

test('switching to a version with its own continuation restores that branch', async (t) => {
  const { dir, repository, service, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  const first = await service.retry(retryInput())
  adapter.anchorMessageId = 'candidate-anchor-1'
  const second = await service.retry(retryInput({
    sessionId: 'candidate-1',
    operationId: 'op-2',
    payloadHash: 'hash-2',
    expectedRevision: first.view.revision,
    expectedHeadRef: { sessionId: 'candidate-1', seq: 9 },
  }))
  assert.equal(second.activated, true)

  // A later question was asked on the first candidate's branch.
  await repository.mutate('conv-1', (conversation) => ({
    conversation: addTurn(conversation, {
      id: 'turn-2',
      conversationId: conversation.id,
      parentVariantId: first.variantId,
      baseRef: { sessionId: 'candidate-1', seq: 9 },
      inputBundleRef: { content: [[{ type: 'text', text: 'Q2' }]], attachments: [] },
      createdAt: '2026-11-02T06:00:00.000Z',
    }, clock),
    result: null,
  }))

  // P2: switching to that version restores the branch that already contains its own continuation.
  const restored = await service.select({
    conversationId: 'conv-1',
    variantId: first.variantId as string,
    expectedRevision: second.view.revision,
    expectedHeadRef: { sessionId: 'candidate-2', seq: 9 },
    targetHasContinuation: false,
  })
  assert.equal(restored.activeSessionId, 'candidate-1')
  assert.equal(restored.revision, second.view.revision + 1)
})
test('a continuation turn links to the selected variant it continues from', async (t) => {
  const { dir, repository, service, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  const retried = await service.retry(retryInput())

  adapter.anchorMessageId = 'followup-2'
  await service.adopt({ conversationId: 'conv-1', sessionId: 'candidate-1', turnId: 'turn-2' })
  const conversation = (await repository.read('conv-1')) as LogicalConversation
  const turn2 = conversation.turns['turn-2']
  assert.equal(turn2?.parentVariantId, retried.variantId)
  const activeBranch = conversation.activeBranchId === null ? undefined : conversation.branches[conversation.activeBranchId]
  assert.equal(activeBranch?.parentVariantId, retried.variantId)
  assert.equal(activeBranch?.headVariantId?.startsWith('base-variant-'), true)
})
test('branch creates a continuation session from the selected version', async (t) => {
  const { dir, repository, service, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  const retried = await service.retry(retryInput())

  const view = await service.branch({
    conversationId: 'conv-1',
    variantId: retried.variantId as string,
    expectedRevision: retried.view.revision,
  })
  assert.equal(view.activeSessionId, 'continuation-1')
  assert.equal(adapter.calls.includes('capturePrefix'), true)
  const conversation = (await repository.read('conv-1')) as LogicalConversation
  const branch = conversation.branches['continuation-1']
  assert.equal(branch?.parentVariantId, retried.variantId)
  assert.equal(conversation.activeBranchId, 'continuation-1')
  assert.equal(conversation.revision, retried.view.revision + 1)
})
test('a version restores the continuation leaf the user last chose', async (t) => {
  const { dir, repository, service, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  const first = await service.retry(retryInput())

  const branchOne = await service.branch({ conversationId: 'conv-1', variantId: first.variantId as string, expectedRevision: first.view.revision })
  const branchTwo = await service.branch({ conversationId: 'conv-1', variantId: first.variantId as string, expectedRevision: branchOne.revision })
  const afterBranches = (await repository.read('conv-1')) as LogicalConversation
  assert.equal(afterBranches.continuationPreferences[first.variantId as string]?.lastVisitedLeafBranchId, branchTwo.activeBranchId)

  // Move away to another candidate, then select the first version again.
  adapter.anchorMessageId = 'candidate-anchor-1'
  const second = await service.retry(retryInput({
    sessionId: branchTwo.activeSessionId,
    operationId: 'op-2',
    payloadHash: 'hash-2',
    expectedRevision: branchTwo.revision,
    expectedHeadRef: { sessionId: 'candidate-1', seq: 9 },
  }))
  assert.equal(second.activated, true)
  const restored = await service.select({
    conversationId: 'conv-1',
    variantId: first.variantId as string,
    expectedRevision: second.view.revision,
    expectedHeadRef: { sessionId: 'candidate-2', seq: 9 },
    targetHasContinuation: false,
  })
  assert.equal(restored.activeBranchId, branchTwo.activeBranchId)
})

test('adopting a continuation records the leaf preference of its parent version', async (t) => {
  const { dir, repository, service, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  const retried = await service.retry(retryInput())
  adapter.anchorMessageId = 'followup-2'
  await service.adopt({ conversationId: 'conv-1', sessionId: 'candidate-1', turnId: 'turn-2' })
  const conversation = (await repository.read('conv-1')) as LogicalConversation
  assert.equal(
    conversation.continuationPreferences[retried.variantId as string]?.lastVisitedLeafBranchId,
    conversation.activeBranchId,
  )
})
test('selecting a version whose session is gone fails explicitly', async (t) => {
  const { dir, service, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  const retried = await service.retry(retryInput())
  const baseVariant = retried.view.turns[0].variants.find((variant) => variant.variantId.startsWith('base-variant-'))
  assert.ok(baseVariant)
  adapter.existingSessions = false
  await assert.rejects(
    () => service.select({
      conversationId: 'conv-1',
      variantId: baseVariant!.variantId,
      expectedRevision: retried.view.revision,
      expectedHeadRef: { sessionId: 'candidate-1', seq: 9 },
      targetHasContinuation: false,
    }),
    (error: unknown) => error instanceof DomainError && error.code === 'NOT_FOUND' && /no longer exists/.test(error.message),
  )
})
test('a corrupt store is refused without being rewritten', async (t) => {
  const { dir, repository, service } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  const file = repository.fileFor('conv-1')
  await writeFile(file, '{ corrupt', 'utf8')

  await assert.rejects(
    () => service.view('conv-1'),
    (error: unknown) => error instanceof DomainError && error.code === 'RECOVERY_REQUIRED',
  )
  await assert.rejects(
    () => service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-2' }),
    (error: unknown) => error instanceof DomainError && error.code === 'RECOVERY_REQUIRED',
  )
  assert.equal((await readFile(file, 'utf8')).startsWith('{ corrupt'), true)
})
test('retry checks the selected candidate boundary even when it differs from the original', async (t) => {
  const { dir, service, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await service.adopt({ conversationId: 'conv-1', sessionId: 'source-1', turnId: 'turn-1' })
  adapter.candidateEndSeq = 29
  const first = await service.retry(retryInput())
  adapter.responseEndSeq = 29
  adapter.anchorMessageId = 'candidate-anchor-1'
  adapter.baseRefSeq = 18
  const second = await service.retry(retryInput({
    sessionId: 'candidate-1',
    operationId: 'op-2',
    payloadHash: 'hash-2',
    expectedRevision: first.view.revision,
    expectedHeadRef: { sessionId: 'candidate-1', seq: 29 },
  }))
  assert.equal(second.state, 'READY')
})

test('identical input cannot authorize a different answer, boundary or source session', async (t) => {
  const { dir, service, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const original = await service.adopt(retryInput())
  for (const action of ['retry', 'rewrite'] as const) {
    for (const [index, [anchor, seq, sessionId]] of ([
      ['later-answer', 19, 'source-1'],
      ['changed-answer', 9, 'source-1'],
      ['assistant-anchor-1', 19, 'source-1'],
      ['assistant-anchor-1', 9, 'another-session'],
    ] as const).entries()) {
      adapter.anchorMessageId = anchor
      adapter.responseEndSeq = seq
      await assert.rejects(
        service[action](retryInput({ sessionId, operationId: action + index })),
        (error: unknown) => error instanceof DomainError && error.code === 'STALE_HEAD',
      )
    }
  }
  assert.ok(!adapter.calls.includes('prepareCandidate') && !adapter.calls.includes('rewriteCandidate'))
  const after = await service.view('conv-1')
  assert.equal(after.activeBranchId, original.activeBranchId)
  assert.deepEqual(after.turns, original.turns)
})

test('switching A → B after two follow-ups restores the actual last answer on each path', async (t) => {
  const { dir, service, adapter } = await setup()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const original = await service.adopt(retryInput())
  const b = await service.retry(retryInput())
  const followup = async (n: number) => {
    adapter.anchorMessageId = 'followup-' + n
    adapter.responseEndSeq = n * 10
    return service.adopt({ conversationId: 'conv-1', sessionId: 'candidate-1', turnId: 'turn-' + n })
  }
  await followup(2)
  const latest = await followup(3)
  const a = await service.select({
    conversationId: 'conv-1', variantId: original.turns[0].selectedVariantId!,
    expectedRevision: latest.revision, expectedHeadRef: latest.activeHeadRef, targetHasContinuation: false,
  })
  assert.equal(a.activeSessionId, 'source-1')
  const restored = await service.select({
    conversationId: 'conv-1', variantId: b.variantId!,
    expectedRevision: a.revision, expectedHeadRef: a.activeHeadRef, targetHasContinuation: false,
  })
  assert.deepEqual(restored.activeHeadRef, latest.activeHeadRef)
  assert.equal(restored.turns[2].selectedVariantId, latest.turns[2].selectedVariantId)
  const result = await service.rewrite(retryInput({
    operationId: 'revise-q3', sessionId: restored.activeSessionId, turnId: 'turn-3',
    expectedRevision: restored.revision, expectedHeadRef: restored.activeHeadRef,
  }))
  assert.equal(result.activated, true)
})
