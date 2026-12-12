import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DomainError, type HostRef } from '../../src/domain/model.ts'
import {
  addContinuationBranch,
  addTurn,
  activateIfCurrent,
  admitInput,
  advanceBranchHead,
  assertInvariants,
  beginRun,
  cancelRun,
  completeRun,
  createConversation,
  failRun,
  hasContinuation,
  markRunRunning,
  markRunSubmitted,
  sameRef,
  selectBranch,
  selectVariant,
} from '../../src/domain/transitions.ts'

let tick = 0
const clock = { now: () => new Date(Date.UTC(2026, 10, 2, 0, 0, tick++)).toISOString() }

const conv = () => createConversation('conv-1', clock)
const ref = (seq: number, sessionId = 'sess-base'): HostRef => ({ sessionId, seq })

function seeded() {
  let c = conv()
  c = addTurn(c, {
    id: 'turn-1',
    conversationId: c.id,
    parentVariantId: null,
    baseRef: ref(0),
    inputBundleRef: { content: [{ type: 'text', text: 'Q1' }], attachments: [] },
    createdAt: clock.now(),
  })
  c = beginRun(c, {
    runId: 'run-a',
    operationId: 'op-a',
    payloadHash: 'hash-a',
    turnId: 'turn-1',
    expectedRevision: c.revision,
    expectedHeadRef: null,
    guideSnapshot: null,
  }).conversation
  c = markRunSubmitted(c, 'run-a', clock)
  c = markRunRunning(c, 'run-a', clock)
  c = completeRun(
    c,
    {
      runId: 'run-a',
      branch: {
        id: 'branch-a',
        sessionId: 'sess-a',
        parentCheckpointRef: ref(0),
        headCheckpointRef: ref(10, 'sess-a'),
        headVariantId: 'variant-a',
        createdAt: clock.now(),
      },
      variant: {
        id: 'variant-a',
        turnId: 'turn-1',
        branchId: 'branch-a',
        runId: 'run-a',
        status: 'ready',
        responseStartRef: ref(4, 'sess-a'),
        responseEndRef: ref(10, 'sess-a'),
        createdAt: clock.now(),
      },
    },
    clock,
  )
  return c
}

test('new conversation starts empty with revision 0', () => {
  const c = conv()
  assert.equal(c.revision, 0)
  assert.equal(c.storeRevision, 0)
  assert.equal(c.activeBranchId, null)
  assertInvariants(c)
})

test('beginRun is idempotent for the same operation and payload', () => {
  let c = conv()
  c = addTurn(c, {
    id: 'turn-1', conversationId: c.id, parentVariantId: null,
    baseRef: ref(0), inputBundleRef: { content: [], attachments: [] }, createdAt: clock.now(),
  })
  const input = {
    runId: 'run-1', operationId: 'op-1', payloadHash: 'h', turnId: 'turn-1',
    expectedRevision: c.revision, expectedHeadRef: null, guideSnapshot: null,
  }
  const first = beginRun(c, input, clock)
  const again = beginRun(first.conversation, input, clock)
  assert.equal(again.deduplicated, true)
  assert.equal(Object.keys(again.conversation.runs).length, 1)
})

test('beginRun rejects a reused operationId with a different payload', () => {
  let c = conv()
  c = addTurn(c, {
    id: 'turn-1', conversationId: c.id, parentVariantId: null,
    baseRef: ref(0), inputBundleRef: { content: [], attachments: [] }, createdAt: clock.now(),
  })
  c = beginRun(c, {
    runId: 'run-1', operationId: 'op-1', payloadHash: 'h1', turnId: 'turn-1',
    expectedRevision: c.revision, expectedHeadRef: null, guideSnapshot: null,
  }, clock).conversation
  assert.throws(
    () => beginRun(c, {
      runId: 'run-2', operationId: 'op-1', payloadHash: 'h2', turnId: 'turn-1',
      expectedRevision: c.revision, expectedHeadRef: null, guideSnapshot: null,
    }, clock),
    (error: unknown) => error instanceof DomainError && error.code === 'OPERATION_CONFLICT',
  )
})

test('beginRun rejects a stale expectedRevision', () => {
  let c = conv()
  c = addTurn(c, {
    id: 'turn-1', conversationId: c.id, parentVariantId: null,
    baseRef: ref(0), inputBundleRef: { content: [], attachments: [] }, createdAt: clock.now(),
  })
  assert.throws(
    () => beginRun(c, {
      runId: 'run-1', operationId: 'op-1', payloadHash: 'h', turnId: 'turn-1',
      expectedRevision: 99, expectedHeadRef: null, guideSnapshot: null,
    }, clock),
    (error: unknown) => error instanceof DomainError && error.code === 'REVISION_MISMATCH',
  )
})

test('completion does not change the active branch', () => {
  const c = seeded()
  assert.equal(c.activeBranchId, null)
  assert.equal(c.runs['run-a'].state, 'READY')
  assert.equal(c.variants['variant-a'].status, 'ready')
  assertInvariants(c)
})

test('completeRun refuses to skip the run lifecycle', () => {
  let c = conv()
  c = addTurn(c, {
    id: 'turn-1', conversationId: c.id, parentVariantId: null,
    baseRef: ref(0), inputBundleRef: { content: [], attachments: [] }, createdAt: clock.now(),
  })
  c = beginRun(c, {
    runId: 'run-1', operationId: 'op-1', payloadHash: 'h', turnId: 'turn-1',
    expectedRevision: c.revision, expectedHeadRef: null, guideSnapshot: null,
  }, clock).conversation
  assert.throws(
    () => completeRun(c, {
      runId: 'run-1',
      branch: { id: 'b', sessionId: 's', parentCheckpointRef: null, headCheckpointRef: null, headVariantId: 'v', createdAt: clock.now() },
      variant: {
        id: 'v', turnId: 'turn-1', branchId: 'b', runId: 'run-1', status: 'ready',
        responseStartRef: null, responseEndRef: null, createdAt: clock.now(),
      },
    }, clock),
    (error: unknown) => error instanceof DomainError && error.code === 'INVALID_STATE',
  )
})

test('activateIfCurrent activates a ready candidate when nothing moved', () => {
  const c0 = seeded()
  const result = activateIfCurrent(c0, 'run-a', clock)
  assert.equal(result.activated, true)
  assert.equal(result.conversation.activeBranchId, 'branch-a')
  assert.equal(result.conversation.revision, c0.revision + 1)
})

test('activateIfCurrent does not overwrite a newer revision', () => {
  const c0 = seeded()
  const newer = selectVariant(
    { ...c0, activeBranchId: 'branch-x', branches: { ...c0.branches, 'branch-x': { ...c0.branches['branch-a'], id: 'branch-x', sessionId: 'sess-x', headVariantId: null } }, revision: 5 },
    { variantId: 'variant-a', expectedRevision: 5, expectedHeadRef: ref(10, 'sess-a'), targetHasContinuation: false },
    clock,
  )
  assert.equal(newer.revision, 6)
  assert.equal(activateIfCurrent(newer, 'run-a', clock).activated, false)
})

test('activateIfCurrent does not overwrite a moved branch head', () => {
  const c0 = seeded()
  const moved = advanceBranchHead(
    { ...c0, activeBranchId: 'branch-a' },
    'branch-a',
    ref(20, 'sess-a'),
    'variant-a',
    clock,
  )
  assert.equal(activateIfCurrent(moved, 'run-a', clock).activated, false)
})

test('selectVariant switches the active branch and bumps revision', () => {
  const c0 = seeded()
  const activated = activateIfCurrent(c0, 'run-a', clock).conversation
  const next = selectVariant(
    activated,
    { variantId: 'variant-a', expectedRevision: activated.revision, expectedHeadRef: ref(10, 'sess-a'), targetHasContinuation: false },
    clock,
  )
  assert.equal(next.activeBranchId, 'branch-a')
  assert.equal(next.revision, activated.revision + 1)
})

test('selectVariant rejects stale revision, stale head, running variant and continuation', () => {
  const c0 = seeded()
  const base = { ...c0, activeBranchId: 'branch-a', revision: 3 }
  assert.throws(
    () => selectVariant(base, { variantId: 'variant-a', expectedRevision: 1, expectedHeadRef: ref(10, 'sess-a'), targetHasContinuation: false }, clock),
    (error: unknown) => error instanceof DomainError && error.code === 'REVISION_MISMATCH',
  )
  assert.throws(
    () => selectVariant(base, { variantId: 'variant-a', expectedRevision: 3, expectedHeadRef: ref(99, 'sess-a'), targetHasContinuation: false }, clock),
    (error: unknown) => error instanceof DomainError && error.code === 'STALE_HEAD',
  )
  assert.throws(
    () => selectVariant(base, { variantId: 'variant-a', expectedRevision: 3, expectedHeadRef: ref(10, 'sess-a'), targetHasContinuation: true }, clock),
    (error: unknown) => error instanceof DomainError && error.code === 'HAS_CONTINUATION',
  )
  const running = { ...base, variants: { ...base.variants, 'variant-a': { ...base.variants['variant-a'], status: 'running' as const } } }
  assert.throws(
    () => selectVariant(running, { variantId: 'variant-a', expectedRevision: 3, expectedHeadRef: ref(10, 'sess-a'), targetHasContinuation: false }, clock),
    (error: unknown) => error instanceof DomainError && error.code === 'VARIANT_NOT_READY',
  )
})

test('admitInput advances the context revision only', () => {
  const c0 = seeded()
  const activated = activateIfCurrent(c0, 'run-a', clock).conversation
  const next = admitInput(activated, clock)
  assert.equal(next.revision, activated.revision + 1)
  assert.equal(next.storeRevision, activated.storeRevision)
})

test('failed and cancelled runs keep the old active answer', () => {
  let c = seeded()
  c = activateIfCurrent(c, 'run-a', clock).conversation
  const before = c.activeBranchId
  c = beginRun(c, {
    runId: 'run-b', operationId: 'op-b', payloadHash: 'hb', turnId: 'turn-1',
    expectedRevision: c.revision, expectedHeadRef: ref(10, 'sess-a'), guideSnapshot: null,
  }, clock).conversation
  c = markRunSubmitted(c, 'run-b', clock)
  const failed = failRun(c, 'run-b', 'model rejected', clock)
  assert.equal(failed.activeBranchId, before)
  assert.equal(failed.runs['run-b'].state, 'FAILED')
  assert.equal(activateIfCurrent(failed, 'run-b', clock).activated, false)

  let c2 = seeded()
  c2 = beginRun(c2, {
    runId: 'run-c', operationId: 'op-c', payloadHash: 'hc', turnId: 'turn-1',
    expectedRevision: c2.revision, expectedHeadRef: null, guideSnapshot: null,
  }, clock).conversation
  c2 = markRunSubmitted(c2, 'run-c', clock)
  c2 = markRunRunning(c2, 'run-c', clock)
  c2 = cancelRun(c2, 'run-c', clock)
  assert.equal(c2.runs['run-c'].state, 'CANCELLED')
  assert.equal(activateIfCurrent(c2, 'run-c', clock).activated, false)
})

test('assertInvariants rejects dangling references', () => {
  const c = seeded()
  const broken = { ...c, activeBranchId: 'missing' }
  assert.throws(() => assertInvariants(broken), (error: unknown) => error instanceof DomainError && error.code === 'INVALID_STATE')
})

test('sameRef compares session and seq', () => {
  assert.equal(sameRef(ref(1), ref(1)), true)
  assert.equal(sameRef(ref(1), ref(2)), false)
  assert.equal(sameRef(null, null), true)
  assert.equal(sameRef(null, ref(1)), false)
})
test('hasContinuation distinguishes later questions from retries of the same turn', () => {
  let c = seeded()
  assert.equal(hasContinuation(c, 'variant-a'), false)
  // a continuation turn starts at/after the answer's completion boundary on that branch
  c = addTurn(c, {
    id: 'turn-2',
    conversationId: c.id,
    parentVariantId: 'variant-a',
    baseRef: { sessionId: 'branch-a', seq: 10 },
    inputBundleRef: { content: [[{ type: 'text', text: 'Q2' }]], attachments: [] },
    createdAt: clock.now(),
  })
  assert.equal(hasContinuation(c, 'variant-a'), true)

  // a retry of the same question starts before the answer boundary on the same session
  let retried = seeded()
  retried = addTurn(retried, {
    id: 'turn-retry',
    conversationId: retried.id,
    parentVariantId: null,
    baseRef: { sessionId: 'branch-a', seq: 0 },
    inputBundleRef: { content: [[{ type: 'text', text: 'Q1' }]], attachments: [] },
    createdAt: clock.now(),
  })
  assert.equal(hasContinuation(retried, 'variant-a'), false)
})
test('addContinuationBranch forks a branch from a completed version and activates it', () => {
  const base = seeded()
  const next = addContinuationBranch(base, {
    branchId: 'branch-new',
    sessionId: 'session-new',
    parentVariantId: 'variant-a',
    checkpointRef: { sessionId: 'branch-a', seq: 10 },
  }, clock)
  const branch = next.branches['branch-new']
  assert.equal(branch.parentVariantId, 'variant-a')
  assert.equal(branch.headVariantId, 'variant-a')
  assert.deepEqual(branch.headCheckpointRef, { sessionId: 'branch-a', seq: 10 })
  assert.equal(next.activeBranchId, 'branch-new')
  assert.equal(next.revision, base.revision + 1)
  assertInvariants(next)
})
test('selectBranch activates an existing branch with CAS', () => {
  let c = seeded()
  c = addContinuationBranch(c, {
    branchId: 'branch-c', sessionId: 'session-c', parentVariantId: 'variant-a',
    checkpointRef: { sessionId: 'branch-a', seq: 10 },
  }, clock)
  c = { ...c, activeBranchId: 'branch-a', revision: c.revision + 1 }
  const next = selectBranch(c, {
    branchId: 'branch-c',
    expectedRevision: c.revision,
    expectedHeadRef: { sessionId: 'sess-a', seq: 10 },
  }, clock)
  assert.equal(next.activeBranchId, 'branch-c')
  assert.equal(next.revision, c.revision + 1)
  assert.throws(
    () => selectBranch(c, { branchId: 'branch-c', expectedRevision: 0, expectedHeadRef: null }, clock),
    (error: unknown) => error instanceof DomainError && error.code === 'REVISION_MISMATCH',
  )
})
