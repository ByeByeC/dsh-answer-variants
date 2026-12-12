import { test } from 'node:test'
import assert from 'node:assert/strict'
import { AgentEphemeralPrompt } from '../../experiments/e10-probe/host-patch/ephemeral-prompt.mjs'

test('request guidance is isolated by agent and has a stable immutable request identity', () => {
  const a = new AgentEphemeralPrompt('a')
  const b = new AgentEphemeralPrompt('b')
  const off = a.set('a', 'guide A')
  assert.equal(a.get('a'), 'guide A')
  assert.equal(a.get('b'), undefined)
  assert.equal(b.get('a'), undefined)
  assert.equal(b.get('b'), undefined)
  assert.equal(a.message('a'), a.message('a'))
  assert.throws(() => a.message('a').content[0].text = 'changed', TypeError)
  assert.throws(() => a.set('b', 'wrong agent'), /scope mismatch/)
  assert.throws(() => a.set('a', 'overlap'), /already active/)
  off()
  assert.equal(a.message('a'), undefined)
})

test('end-of-turn cleanup and stale disposers cannot remove a later run guide', () => {
  const prompt = new AgentEphemeralPrompt('a')
  const old = prompt.set('a', 'old')
  const firstId = prompt.message('a').id
  prompt.clear()
  const current = prompt.set('a', 'new')
  assert.notEqual(firstId, prompt.message('a').id)
  old()
  assert.equal(prompt.get('a'), 'new')
  current()
  current()
  assert.equal(prompt.get('a'), undefined)
  assert.throws(() => prompt.set('a', ' '), /required/)
})
