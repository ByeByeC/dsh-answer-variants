import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  boundaryBeforeTurn,
  buildForkSeed,
  lastAssistantMessageId,
  checkReplayable,
  completionRefs,
  failureOfTurn,
  inputsOfTurn,
  lastCompletedTurn,
  type SessionEventLike,
} from '../../src/host/session-events.ts'

function log(): SessionEventLike[] {
  return [
    { seq: 0, type: 'permission/preset', data: {} },
    { seq: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 2, type: 'system/message', data: { turn: 1, step: 1, message: { role: 'system', content: [] } } },
    { seq: 3, type: 'user/message', data: { id: 'u1', role: 'user', content: [{ type: 'text', text: 'H' }], source: { kind: 'user' } } },
    { seq: 4, type: 'user/message', data: { id: 'ctx', role: 'user', content: [{ type: 'text', text: 'runtime' }], source: { kind: 'runtime-context' } } },
    { seq: 5, type: 'assistant/message', data: { turn: 1, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'A' }] } } },
    { seq: 6, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
    { seq: 7, type: 'turn/start', data: { turn: 2 } },
    { seq: 8, type: 'user/message', data: { id: 'u2', role: 'user', content: [{ type: 'text', text: 'Q1' }], source: { kind: 'user' } } },
    { seq: 9, type: 'assistant/message', data: { turn: 2, step: 1, message: { role: 'assistant', content: [{ type: 'text', text: 'A2' }] } } },
    { seq: 10, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
  ]
}

test('lastCompletedTurn finds the closing turn and requires the log to end there', () => {
  const events = log()
  assert.deepEqual(lastCompletedTurn(events), { turn: 2, startSeq: 7, endSeq: 10 })
  assert.equal(lastCompletedTurn(events.slice(0, 10)), null)
  const interrupted = [...events.slice(0, 10), { seq: 11, type: 'turn/end', data: { turn: 2, reason: { kind: 'interrupted' } } }]
  assert.equal(lastCompletedTurn(interrupted), null)
})

test('boundaryBeforeTurn points at the previous turn end, or -1 for the first turn', () => {
  const events = log()
  assert.equal(boundaryBeforeTurn(events, 2), 6)
  assert.equal(boundaryBeforeTurn(events, 1), -1)
  assert.equal(boundaryBeforeTurn(events, 3), 10)
})

test('inputsOfTurn keeps user inputs and drops runtime context', () => {
  const events = log()
  const inputs = inputsOfTurn(events, { turn: 1, startSeq: 1, endSeq: 6 })
  assert.equal(inputs.length, 1)
  assert.equal(inputs[0].seq, 3)
  const second = inputsOfTurn(events, { turn: 2, startSeq: 7, endSeq: 10 })
  assert.equal(second.length, 1)
  assert.deepEqual(second[0].content, [{ type: 'text', text: 'Q1' }])
})

test('checkReplayable rejects multi-input, empty and non-text turns', () => {
  assert.equal(checkReplayable([]).ok, false)
  assert.equal(checkReplayable([
    { seq: 1, content: [{ type: 'text', text: 'a' }], source: {} },
    { seq: 2, content: [{ type: 'text', text: 'b' }], source: {} },
  ]).ok, false)
  const image = checkReplayable([{ seq: 1, content: [{ type: 'image', attachment: 'x' }], source: {} }])
  assert.equal(image.ok, false)
  assert.match(image.reason ?? '', /image/)
  assert.equal(checkReplayable([{ seq: 1, content: [{ type: 'text', text: 'ok' }], source: {} }]).ok, true)
})

test('buildForkSeed copies the inclusive prefix and appends the inherited marker', () => {
  const events = log()
  const { seed, inheritedEventCount } = buildForkSeed(events, 6)
  assert.equal(inheritedEventCount, 7)
  assert.equal(seed.length, 8)
  assert.equal(seed.at(-1)?.type, 'session/end-seed')
  assert.equal(seed.at(-1)?.seq, 7)
  assert.equal(events[7].type, 'turn/start')
  assert.notEqual(seed[0], events[0], 'events are copied, not shared')
})

test('buildForkSeed supports an empty prefix for first-turn retries', () => {
  const { seed, inheritedEventCount } = buildForkSeed(log(), -1)
  assert.equal(inheritedEventCount, 0)
  assert.equal(seed.length, 1)
  assert.equal(seed[0].type, 'session/end-seed')
  assert.equal(seed[0].seq, 0)
})

test('completionRefs locates the assistant start and completed turn end', () => {
  const events = log()
  assert.deepEqual(completionRefs(events, 6), {
    responseStartRef: { seq: 9 },
    responseEndRef: { seq: 10 },
  })
  assert.equal(completionRefs(events, 10), null)
})

test('a queued follow-up cannot become the rerun answer', () => {
  const events = [
    ...log(),
    { seq: 11, type: 'turn/start', data: { turn: 3 } },
    { seq: 12, type: 'assistant/message', data: { message: { id: 'follow-up' } } },
    { seq: 13, type: 'turn/end', data: { turn: 3, reason: { kind: 'completed' } } },
  ]
  assert.deepEqual(completionRefs(events, 6), {
    responseStartRef: { seq: 9 },
    responseEndRef: { seq: 10 },
  })
})

test('failureOfTurn reports abnormal turn endings', () => {
  const events = log()
  assert.equal(failureOfTurn(events, 6), null)
  const failed = [...events.slice(0, 10), { seq: 11, type: 'turn/end', data: { turn: 2, reason: { kind: 'aborted' } } }]
  assert.equal(failureOfTurn(failed, 6), 'aborted')
})
test('lastAssistantMessageId returns the strip anchor of the captured turn', () => {
  const events: SessionEventLike[] = [
    { seq: 0, type: 'assistant/message', data: { message: { id: 'old-anchor', content: [] } } },
    { seq: 1, type: 'assistant/message', data: { message: { id: 'new-anchor', content: [] } } },
    { seq: 2, type: 'turn/end', data: { turn: 2, reason: { kind: 'completed' } } },
  ]
  assert.equal(lastAssistantMessageId(events, 2), 'new-anchor')
  assert.equal(lastAssistantMessageId(events, 0), 'old-anchor')
  assert.equal(lastAssistantMessageId([], 0), null)
})
test('trailing bookkeeping events do not hide the last completed turn', () => {
  const events = [...log(), { seq: 11, type: 'session/end-seed', data: {} }]
  assert.deepEqual(lastCompletedTurn(events), { turn: 2, startSeq: 7, endSeq: 10 })
  const withTitle = [...events, { seq: 12, type: 'session/title', data: { title: 'T' } }]
  assert.deepEqual(lastCompletedTurn(withTitle), { turn: 2, startSeq: 7, endSeq: 10 })
  // A new turn that started but did not finish keeps the log unforkable.
  const openTurn = [...withTitle, { seq: 13, type: 'turn/start', data: { turn: 3 } }]
  assert.equal(lastCompletedTurn(openTurn), null)
  const onlyMarker = [{ seq: 0, type: 'session/end-seed', data: {} }]
  assert.equal(lastCompletedTurn(onlyMarker), null)
})
