import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { LogicalConversation } from '../../src/domain/model.ts'
import {
  activateIfCurrent,
  addTurn,
  beginRun,
  completeRun,
  createConversation,
  markRunRunning,
  markRunSubmitted,
  selectVariant,
} from '../../src/domain/transitions.ts'
import { projectConversation } from '../../src/application/projection.ts'

let tick = 0
const clock = { now: () => new Date(Date.UTC(2026, 10, 2, 3, 0, tick++)).toISOString() }

function build(): LogicalConversation {
  let conversation = createConversation('conv-1', clock)
  conversation = addTurn(conversation, {
    id: 'turn-1',
    conversationId: 'conv-1',
    parentVariantId: null,
    baseRef: { sessionId: 'source-1', seq: 17 },
    inputBundleRef: { content: [[{ type: 'text', text: 'Q1' }]], attachments: [] },
    createdAt: clock.now(),
  })
  conversation = beginRun(conversation, {
    runId: 'run-a', operationId: 'op-a', payloadHash: 'h-a', turnId: 'turn-1',
    expectedRevision: 0, expectedHeadRef: null, guideSnapshot: null,
  }, clock).conversation
  conversation = markRunSubmitted(conversation, 'run-a', clock)
  conversation = markRunRunning(conversation, 'run-a', clock)
  conversation = completeRun(conversation, {
    runId: 'run-a',
    branch: {
      id: 'candidate-a', sessionId: 'candidate-a', parentCheckpointRef: { sessionId: 'source-1', seq: 17 },
      headCheckpointRef: { sessionId: 'candidate-a', seq: 27 }, headVariantId: 'variant-a', createdAt: clock.now(),
    },
    variant: {
      id: 'variant-a', turnId: 'turn-1', branchId: 'candidate-a', runId: 'run-a', status: 'ready',
      responseStartRef: { sessionId: 'candidate-a', seq: 25 }, responseEndRef: { sessionId: 'candidate-a', seq: 27 }, createdAt: clock.now(),
    },
  }, clock)
  return activateIfCurrent(conversation, 'run-a', clock).conversation
}

test('projection derives selection from the single active branch', () => {
  const conversation = build()
  const view = projectConversation(conversation)
  assert.equal(view.activeBranchId, 'candidate-a')
  assert.equal(view.activeSessionId, 'candidate-a')
  assert.equal(view.turns.length, 1)
  assert.equal(view.turns[0].anchorMessageId, null)
  assert.equal(view.turns[0].selectedVariantId, 'variant-a')
  assert.equal(view.turns[0].variants[0].selected, true)
  assert.equal(view.turns[0].variants[0].sessionId, 'candidate-a')
  assert.equal(view.turns[0].variants[0].responseEndSeq, 27)
  assert.deepEqual(view.runs.map((run) => [run.runId, run.state]), [['run-a', 'READY']])
})

test('projection marks only the branch carrying the variant head as selected', () => {
  const conversation = build()
  const selectedB = selectVariant(conversation, {
    variantId: 'variant-a',
    expectedRevision: conversation.revision,
    expectedHeadRef: { sessionId: 'candidate-a', seq: 27 },
    targetHasContinuation: false,
  }, clock)
  // selecting the same variant keeps it selected after the revision bump
  const viewB = projectConversation(selectedB)
  assert.equal(viewB.turns[0].variants[0].selected, true)
  assert.equal(viewB.revision, 2)

  const edited = {
    ...selectedB,
    activeBranchId: 'candidate-b',
    branches: {
      ...selectedB.branches,
      'candidate-b': {
        id: 'candidate-b', sessionId: 'candidate-b', parentCheckpointRef: null,
        headCheckpointRef: null, headVariantId: null, createdAt: clock.now(),
      },
    },
  }
  const viewEdited = projectConversation(edited)
  assert.equal(viewEdited.turns[0].selectedVariantId, null)
  assert.equal(viewEdited.activeSessionId, 'candidate-b')
})

test('projection includes failed runs without making them selectable', () => {
  let conversation = build()
  conversation = beginRun(conversation, {
    runId: 'run-b', operationId: 'op-b', payloadHash: 'h-b', turnId: 'turn-1',
    expectedRevision: conversation.revision, expectedHeadRef: { sessionId: 'candidate-a', seq: 27 }, guideSnapshot: null,
  }, clock).conversation
  conversation = markRunSubmitted(conversation, 'run-b', clock)
  conversation = markRunRunning(conversation, 'run-b', clock)
  conversation = {
    ...conversation,
    runs: { ...conversation.runs, 'run-b': { ...conversation.runs['run-b'], state: 'FAILED', error: 'model rejected' } },
  }
  const view = projectConversation(conversation)
  assert.equal(view.runs.length, 2)
  assert.equal(view.runs[1].state, 'FAILED')
  assert.equal(view.runs[1].error, 'model rejected')
  assert.equal(view.turns[0].variants.length, 1)
})
test('historical turns derive their selected version from the active leaf path', () => {
  let conversation = build()
  // Ask a follow-up on the selected variant's branch: turn 2 continues variant-a.
  conversation = addTurn(conversation, {
    id: 'turn-2',
    conversationId: conversation.id,
    parentVariantId: 'variant-a',
    baseRef: { sessionId: 'candidate-a', seq: 27 },
    inputBundleRef: { content: [[{ type: 'text', text: 'Q2' }]], attachments: [] },
    anchorMessageId: 'anchor-q2',
    createdAt: clock.now(),
  })
  conversation = beginRun(conversation, {
    runId: 'run-t2', operationId: 'op-t2', payloadHash: 'h-t2', turnId: 'turn-2',
    expectedRevision: conversation.revision, expectedHeadRef: { sessionId: 'candidate-a', seq: 27 }, guideSnapshot: null,
  }, clock).conversation
  conversation = markRunSubmitted(conversation, 'run-t2', clock)
  conversation = markRunRunning(conversation, 'run-t2', clock)
  conversation = completeRun(conversation, {
    runId: 'run-t2',
    branch: {
      id: 'branch-t2', sessionId: 'candidate-a', parentVariantId: 'variant-a',
      parentCheckpointRef: { sessionId: 'candidate-a', seq: 27 }, headCheckpointRef: null, headVariantId: 'variant-t2', createdAt: clock.now(),
    },
    variant: {
      id: 'variant-t2', turnId: 'turn-2', branchId: 'branch-t2', runId: 'run-t2', status: 'ready',
      responseStartRef: null, responseEndRef: null, anchorMessageId: 'anchor-q2', createdAt: clock.now(),
    },
  }, clock)
  conversation = { ...conversation, activeBranchId: 'branch-t2', revision: conversation.revision + 1 }

  const view = projectConversation(conversation)
  assert.equal(view.turns.length, 2)
  assert.equal(view.turns[0].selectedVariantId, 'variant-a')
  assert.equal(view.turns[1].selectedVariantId, 'variant-t2')
  assert.equal(view.turns[0].variants.find((variant) => variant.selected)?.variantId, 'variant-a')
})

test('version titles describe the generated answer without exposing whole instructions', () => {
  const data = build()
  const run = data.runs['run-a']
  run.kind = 'rewrite'
  run.guideSnapshot = { presetId: 'brief', presetName: '简洁', presetVersion: 1, instruction: 'short' }
  const item = () => projectConversation(data).turns[0].variants[0]
  assert.equal(item().origin, 'rewrite')
  assert.equal(item().label, '简洁')
  run.guideSnapshot = { presetId: null, presetVersion: null, instruction: 'one\ntwo ' + 'a'.repeat(100) }
  assert.match(item().label, /^one two a+…$/)
  assert.equal(item().label.length, 42)
})
