import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createDshAdapter } from '../../src/host/dsh-adapter.ts'
import { answerText, revisedText, rewrittenMessage, validateRewrite } from '../../src/host/rewrite.ts'
import type { CandidatePlan } from '../../src/host/adapter.ts'

const text = 'Original answer.'
function source(): any[] {
  return [
    { seq: 0, time: 1, type: 'turn/start', data: { turn: 1 } },
    { seq: 1, time: 1, type: 'user/message', data: { id: 'q', role: 'user', source: { kind: 'user' }, content: [{ type: 'text', text: 'Original question' }] } },
    { seq: 2, time: 1, type: 'assistant/message', data: { turn: 1, step: 1, message: { id: 'call', content: [{ type: 'tool-call', name: 'read' }] } } },
    { seq: 3, time: 1, type: 'tool/result', data: { result: 'Already read: do not read again' } },
    { seq: 4, time: 1, type: 'assistant/message', surfaceOp: 'append', data: { turn: 1, step: 2, usage: { outputTokens: 10 }, message: { id: 'answer', content: [{ type: 'reasoning', text: 'original thought' }, { type: 'text', text }], source: { kind: 'model', provider: 'old', model: 'old', replayState: { signed: 'old' } } }, stream: [] } },
    { seq: 5, time: 1, type: 'turn/end', data: { turn: 1, reason: { kind: 'completed' } } },
  ]
}

async function* output(text = 'Revised answer.') {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

function fixture(stream: (options: any) => AsyncIterable<any> = () => output(), onCreate?: (events: any[]) => void) {
  const events = source()
  const session = { header: { cwd: '/tmp', agentPreset: 'standard' }, get seq() { return events.length } }
  const requests: any[] = [], created: any[] = [], compositions: any[] = []
  const frames: any[] = [], appended: any[] = []
  const sourceAgent = { ctx: { name: 'source-agent' } }
  const adapter = createDshAdapter({
    get(name: string) {
      if (name === 'sessions') return { get: () => session, flush: async () => {} }
      if (name === 'sessionPersistence') return {
        stat: async () => ({ header: session.header }),
        open: async () => ({ read: async () => ({ events, eventState: 'detached-copy' }), close: async () => {} }),
      }
      if (name === 'agentDefaultModel') return { currentSelection: () => ({ provider: 'mock', model: 'writer' }) }
      if (name === 'agentPresets') return {
        composedPreset: () => 'standard',
        composeFrom: (agentCtx: unknown, parentCtx: unknown) => { compositions.push([agentCtx, parentCtx]) },
      }
      if (name === 'llm') return { stream: (options: any) => { requests.push(options); return stream(options) } }
      if (name === 'agents') return {
        get: () => sourceAgent,
        create: async (options: any) => {
          created.push(options)
          await options.setup?.({ name: 'candidate-agent' })
          onCreate?.(events)
          return { agent: {
            followup() { assert.fail('rewrites must never execute the Agent') },
            runMaintenance: (job: any) => job(new AbortController().signal),
            dispatch: { emit: (_name: string, { frame }: any) => frames.push(frame) },
            session: { append(type: string, data: any) {
              const event = { type, data, seq: options.seed.length + 1 + appended.length }
              appended.push(event)
              return event
            } },
          }, dispose: async () => {} }
        },
      }
    },
    on: () => () => {},
  })
  const plan = async (): Promise<CandidatePlan> => ({
    conversationId: 'conversation', turnId: 'turn', runId: 'rewrite-run',
    base: await adapter.captureBase({ conversationId: 'conversation', sessionId: 'source', turnId: 'turn' }),
    guide: { presetId: null, presetVersion: null, instruction: 'Make it concise' },
  })
  return { adapter, events, created, compositions, requests, plan, frames, appended }
}

test('live revision switches before the request, streams only text and commits in the same session', async () => {
  const f = fixture(async function* () {
    yield { type: 'reasoning-delta', index: 0, text: 'hidden' }
    yield { type: 'text-delta', index: 1, text: 'First' }
    assert.equal(f.frames.at(-1).chunk.text, 'First')
    assert.equal(f.appended.length, 0)
    yield { type: 'text-delta', index: 1, text: ' part' }
    yield { type: 'block-end', index: 1, block: { type: 'text', text: 'First part' } }
    yield { type: 'block-end', index: 2, block: { type: 'text', text: 'Second' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  })
  const result = await f.adapter.rewriteCandidate({
    ...await f.plan(),
    waitForDisplay: async sessionId => {
      assert.equal(sessionId, f.created[0].sessionId)
      assert.deepEqual(f.created[0].seed, source().slice(0, 4))
      assert.equal(f.requests.length, 0)
      assert.equal(f.frames.length, 0)
    },
  })
  assert.equal(result.candidate.sessionId, f.created[0].sessionId)
  assert.deepEqual(f.requests[0].tools, [])
  assert.deepEqual(f.appended.map(event => event.type), ['assistant/message', 'step/end', 'turn/end'])
  assert.equal(result.refs.responseEndRef.seq, f.appended.at(-1).seq)
  assert.equal(result.refs.anchorMessageId, f.appended[0].data.message.id)
  const deltas = f.frames.filter(frame => frame.chunk?.type === 'text-delta').map(frame => frame.chunk.text)
  assert.deepEqual(deltas, ['First', ' part', '\n\nSecond'])
  assert.equal(answerText(f.appended[0]), deltas.join(''))
  assert.equal(f.frames.at(-1).outcome.seq, f.appended[0].seq)
  assert.ok(!JSON.stringify(f.frames).includes('hidden'))
  assert.deepEqual(f.events, source())
})

test('failed or stopped live edits never persist a partial reply', async () => {
  for (const stop of [false, true]) {
    const f = fixture(async function* () {
      yield { type: 'text-delta', index: 0, text: 'partial' }
      if (stop) await f.adapter.cancelGeneration('rewrite-run')
      yield { type: 'finish', reason: { kind: stop ? 'stop' : 'error' } }
    })
    const plan = { ...await f.plan(), waitForDisplay: async () => {} }
    await assert.rejects(f.adapter.rewriteCandidate(plan), stop ? /cancelled/ : /did not complete/)
    assert.deepEqual(f.appended.map(event => event.type), ['step/end', 'turn/end'])
    assert.equal(f.appended.at(-1).data.reason.kind, 'interrupted')
    assert.equal(f.frames.at(-1).outcome.kind, 'abandoned')
  }
})

test('revision uses one tool-free request and preserves the source and tool history in a new branch', async () => {
  const f = fixture()
  const before = structuredClone(f.events)
  const result = await f.adapter.rewriteCandidate(await f.plan())
  assert.equal(f.requests.length, 1)
  assert.deepEqual(f.requests[0].tools, [])
  assert.equal(f.requests[0].messages.length, 2, 'Agent rules/history are not replayed into the editing call')
  assert.equal(JSON.parse(f.requests[0].messages[1].content[0].text).answer, text)
  assert.equal(JSON.parse(f.requests[0].messages[1].content[0].text).instructions, 'Make it concise')
  assert.deepEqual(f.events, before, 'the original session is immutable')
  assert.equal(f.created.length, 1)
  assert.equal(f.created[0].meta.cwd, '/tmp')
  assert.equal(f.created[0].meta.agentPreset, 'standard')
  assert.deepEqual(f.compositions, [[{ name: 'candidate-agent' }, { name: 'source-agent' }]])
  const seed = f.created[0].seed
  for (const i of [0, 1, 2, 3, 5]) assert.deepEqual(seed[i], before[i])
  assert.equal(answerText(seed[4]), 'Revised answer.')
  assert.notEqual(result.refs.anchorMessageId, 'answer')
  assert.equal(result.refs.anchorMessageId, seed[4].data.message.id)
  assert.equal(result.refs.responseEndRef.seq, 5)
  assert.equal(seed.at(-1).type, 'session/end-seed')
  assert.equal(seed[4].data.usage, undefined)
  assert.equal(seed[4].data.message.source.replayState, undefined)
})

test('revision saves code block language and content changes without modifying the original', async () => {
  const original = 'Example:\n```js\nrun(1)\n```'
  for (const revised of [original.replace('```js', '```javascript'), original.replace('run(1)', 'run(2)')]) {
    const f = fixture(() => output(revised))
    f.events[4].data.message.content[1].text = original
    const before = structuredClone(f.events)
    await f.adapter.rewriteCandidate(await f.plan())
    assert.deepEqual(f.events, before, 'the original session is immutable')
    assert.equal(f.created.length, 1)
    assert.equal(answerText(f.created[0].seed[4]), revised)
  }
})

test('revision refuses tool output, model errors, truncation and missing finish without creating a branch', async () => {
  for (const chunks of [
    [{ type: 'tool-call-delta', index: 0, id: 'call', name: 'write', argumentsDelta: '{}' }],
    [{ type: 'finish', reason: { kind: 'error' } }],
    [{ type: 'text-delta', index: 0, text: 'partial' }, { type: 'finish', reason: { kind: 'max-tokens' } }],
    [{ type: 'text-delta', index: 0, text: 'partial' }],
  ]) {
    const f = fixture(async function* () { yield* chunks })
    await assert.rejects(() => f.plan().then((plan) => f.adapter.rewriteCandidate(plan)))
    assert.equal(f.created.length, 0)
  }
})

test('revision rejects a source that advances during editing', async () => {
  const f = fixture(async function* () {
    yield* output()
    f.events.push({ seq: 6, type: 'turn/start', data: { turn: 2 } })
  })
  await assert.rejects(() => f.plan().then((plan) => f.adapter.rewriteCandidate(plan)), /not a completed turn/)
  assert.equal(f.created.length, 0)
})

test('revision cancellation aborts the model call and never creates a branch', async () => {
  let started!: () => void
  const ready = new Promise<void>((resolve) => { started = resolve })
  const f = fixture(async function* (options) {
    started()
    await new Promise<void>((_resolve, reject) => options.signal.addEventListener('abort', () => reject(options.signal.reason), { once: true }))
    yield* output()
  })
  const pending = f.adapter.rewriteCandidate(await f.plan())
  await ready
  await f.adapter.cancelGeneration('rewrite-run')
  await assert.rejects(pending, /cancelled/)
  assert.equal(f.created.length, 0)
})

test('a source advancing while the branch is created cannot be automatically activated', async () => {
  const f = fixture(() => output(), (events) => events.push({ seq: 6, type: 'turn/start', data: { turn: 2 } }))
  const result = await f.adapter.rewriteCandidate(await f.plan())
  assert.equal(result.canActivate(), false)
})

test('link checks compare contents and block changed links or empty revisions', () => {
  const original = 'Example:\n```js\nrun(1)\n```\nhttps://example.test/page'
  validateRewrite(original, original.replace('Example:', 'Usage:'))
  validateRewrite(original, original.replace('run(1)', 'run(2)'))
  assert.throws(() => validateRewrite(original, original.replace('/page', '/other')), /link/)
  assert.throws(() => validateRewrite('https://example.test/a(b)c', 'https://example.test/a(b)d'), /link/)
  assert.throws(() => validateRewrite(original, ''), /empty/)
  assert.throws(() => answerText(source()[2]), /text answers/)
})

test('synthetic settlement has matching text chunks and drops old response metadata', async () => {
  const event = rewrittenMessage(source()[4], 'Edited', { provider: 'new', model: 'writer' })
  const data = event.data as any
  assert.deepEqual(data.message.content, [{ type: 'text', text: 'Edited' }])
  assert.equal(data.stream[1].texts[0], data.message.content[0].text)
  assert.deepEqual(data.message.source, { kind: 'model', provider: 'new', model: 'writer' })
  assert.equal(data.usage, undefined)
  assert.equal(await revisedText(output('Edited'), new AbortController().signal), 'Edited')
})

test('link checks ignore adjacent prose punctuation but preserve destinations and multiplicity', () => {
  const url = 'https://example.test/a(b)c?q=1#part'
  validateRewrite('参考 ' + url + '。接下来', '请见 ' + url + '！')
  validateRewrite('见 [文档](' + url + ')。', '[详情](' + url + ')，请阅读')
  validateRewrite('(' + url + '), see <' + url + '>', url + '。' + url)
  assert.throws(() => validateRewrite(url + '。' + url, url), /link/)
  assert.throws(() => validateRewrite('[文档](' + url + '。)', '[详情](' + url + ')'), /link/)
  assert.throws(() => validateRewrite('[文档](' + url + ')。', '[文档](' + url + '2)！'), /link/)
})
