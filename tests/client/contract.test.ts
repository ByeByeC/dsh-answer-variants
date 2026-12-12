import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = path.dirname(fileURLToPath(import.meta.url))
const clientSource = await readFile(path.join(here, '..', '..', 'client.js'), 'utf8')

interface Tree {
  type: string
  props: any
}

function textOf(node: unknown): string {
  if (node === null || node === undefined || node === false) return ''
  if (typeof node === 'string' || typeof node === 'number') return String(node)
  if (Array.isArray(node)) return node.map(textOf).join(' ')
  const tree = node as Tree
  if (typeof tree.type === 'function') return textOf((tree.type as any)(tree.props))
  return textOf(tree.props && tree.props.children)
}

function findAll(node: unknown, predicate: (tree: Tree) => boolean, out: Tree[] = []): Tree[] {
  if (node === null || node === undefined || typeof node !== 'object') return out
  if (Array.isArray(node)) { for (const child of node) findAll(child, predicate, out); return out }
  const tree = node as Tree
  if (typeof tree.type === 'function') { findAll((tree.type as any)(tree.props), predicate, out); return out }
  if (predicate(tree)) out.push(tree)
  findAll(tree.props && tree.props.children, predicate, out)
  return out
}

function fakeReact() {
  let hooks: any[] = []
  let cursor = 0
  const React = {
    createElement(type: any, props: any, ...children: any[]) {
      return { type, props: { ...(props ?? {}), children: children.length <= 1 ? children[0] : children } }
    },
    useState(initial: any) {
      const index = cursor++
      if (hooks.length <= index) hooks[index] = initial
      return [hooks[index], (next: any) => { hooks[index] = typeof next === 'function' ? next(hooks[index]) : next }]
    },
    useRef(initial: any) {
      const index = cursor++
      if (hooks.length <= index) hooks[index] = { current: initial }
      return hooks[index]
    },
    useEffect(effect: () => unknown) {
      cursor++
      effect()
    },
    useCallback(fn: any) { cursor++; return fn },
    useMemo(fn: () => unknown) { cursor++; return fn() },
    useId() { return 'test-id-' + cursor++ },
    Fragment: 'fragment',
  }
  return {
    React,
    reset() { hooks = []; cursor = 0 },
  }
}

async function loadClient(liveKind?: 'retry' | 'rewrite', adopt?: (view: any) => any) {
  const timers = new Map<number, () => unknown>()
  const intervals = new Map<number, () => unknown>()
  let timerId = 0
  let intervalId = 0
  const runTimer = async () => {
    const next = timers.entries().next().value
    assert.ok(next, 'expected a scheduled anchor refresh')
    timers.delete(next[0])
    await next[1]()
  }
  const runInterval = async () => {
    const next = intervals.entries().next().value
    assert.ok(next, 'expected a scheduled status poll')
    await next[1]()
  }
  const react = fakeReact()
  const requests: { url: string; body: any }[] = []
  const overrides = new Map<string, (body: any) => unknown>()
  const opened: string[] = []
  let registration: any = null
  const loaded: { id: string; exports: any } = { id: '', exports: null }

  const window: any = {
    __ModuleLoader__: {
      load(spec: any) {
        loaded.id = spec.id
        loaded.exports = spec.factory((name: string) => {
          if (name === 'react') return react.React
          if (name === '@deepseek-ai/dsh-client-ui-primitives') {
            const element = (type: string) => (props: any) => ({ type, props })
            return { Button: element('button'), Input: element('input'), Modal: element('dialog'), Menu: element('menu'), IconChevronLeftOutlineRegular: element('svg'), IconChevronRightOutlineRegular: element('svg'), IconChevronDownOutlineRegular: element('svg') }
          }
          throw new Error('unexpected require: ' + name)
        })
      },
    },
  }
  let attachment = false
  const document = {
    querySelectorAll: () => [],
    querySelector: (selector: string) => selector.includes('contenteditable')
      ? { closest: () => ({ querySelector: () => attachment ? {} : null }) } : null,
    createElement: () => ({ dataset: {} }),
    head: { appendChild: () => undefined },
  }

  let active: 'a' | 'b' = 'a'
  let selectedSession: string | undefined
  let resolved = false
  const view = (selected: 'a' | 'b') => ({
    conversationId: 'session-A',
    revision: selected === 'a' ? 1 : 2,
    storeRevision: 2,
    activeBranchId: 'branch-' + selected,
    activeSessionId: 'candidate-' + selected,
    activeHeadRef: { sessionId: 'candidate-' + selected, seq: selected === 'a' ? 27 : 28 },
    turns: [{
      turnId: 'turn@session-A',
      anchorMessageId: 'message-1',
      selectedVariantId: 'variant-' + selected,
      variants: [
        { variantId: 'variant-a', branchId: 'branch-a', sessionId: 'candidate-a', status: 'ready', selected: selected === 'a', anchorMessageId: 'answer-a', responseEndSeq: 27, createdAt: '2026-11-02T00:00:00.000Z' },
        { variantId: 'variant-b', branchId: 'branch-b', sessionId: 'candidate-b', status: 'ready', selected: selected === 'b', anchorMessageId: 'answer-b', responseEndSeq: 28, createdAt: '2026-11-02T00:00:01.000Z' },
      ],
    }],
    runs: liveKind ? [{ runId: 'run-live', turnId: 'turn@session-A', state: 'RUNNING', kind: liveKind, sessionId: 'candidate-live' }] : [],
  })

  const responder = (url: string, body: any) => {
    if (url.endsWith('/resolve')) return resolved ? { ok: true, found: true, view: view(active) } : { ok: true, found: false }
    if (url.endsWith('/adopt') && adopt) return adopt(view(active))
    if (url.endsWith('/adopt') || url.endsWith('/view')) return { ok: true, view: view(active) }
    if (url.endsWith('/select')) return { ok: true, view: view('b') }
    if (url.endsWith('/branch')) return { ok: true, view: view('b') }
    if (url.endsWith('/retry') || url.endsWith('/rewrite')) {
      return {
        ok: true,
        runId: 'run-x',
        state: 'READY',
        variantId: 'variant-b',
        branchId: 'branch-b',
        activated: true,
        deduplicated: false,
        view: view('b'),
      }
    }
    if (url.endsWith('/status')) return {
      ok: true,
      run: { state: liveKind ? 'RUNNING' : 'READY', runId: body.runId, branchId: liveKind ? 'candidate-live' : 'branch-b' },
    }
    if (url.endsWith('/cancel')) {
      liveKind = undefined
      active = 'a'
      return { ok: true, view: view('a') }
    }
    return { ok: false, code: 'NOT_FOUND', message: 'unexpected ' + url }
  }

  const fetchImpl = async (url: string, init: any) => {
    const body = init && typeof init.body === 'string' ? JSON.parse(init.body) : null
    requests.push({ url, body })
    const handler = overrides.get(url.split('/').at(-1)!)
    return { status: 200, json: async () => handler ? handler(body) : responder(url, body) }
  }
  vm.runInNewContext(clientSource, { window, document, console, AbortSignal,
    setTimeout: adopt ? (fn: () => unknown) => { timers.set(++timerId, fn); return timerId } : setTimeout,
    clearTimeout: adopt ? (id: number) => { timers.delete(id) } : clearTimeout,
    setInterval: (fn: () => unknown) => { intervals.set(++intervalId, fn); return intervalId },
    clearInterval: (id: number) => { intervals.delete(id) },
    fetch: fetchImpl })

  const ctx = {
    get(name: string) {
      if (name === 'locale') {
        return {
          register: () => () => undefined,
          bind: () => (key: string) => undefined,
        }
      }
      if (name === 'uiWorkspace') return {
        openSession: (id: string) => opened.push(id),
        selection: { getSnapshot: () => ({ sessionId: selectedSession }) },
      }
      return undefined
    },
    effect(fn: () => unknown) { fn(); return () => undefined },
    slots: {
      inject(_name: string, factory: () => unknown) { factory(); return () => undefined },
      register(spec: any, component: any) { registration = { spec, component }; return () => undefined },
    },
  }
  Object.assign(ctx, { fetchImpl, requests, opened, react, view })

  globalThis.fetch = fetchImpl as never
  loaded.exports.apply(ctx)
  return {
    loaded, registration, requests, opened, react, view, ctx, runTimer, runInterval, timers, overrides, intervals,
    completeLive() { liveKind = undefined; active = 'b' },
    setAttachment(value: boolean) { attachment = value },
    useResolve() { resolved = true },
    selectPhysical(id: string) { selectedSession = id },
  }
}

test('client module registers one assistant-actions entry with the expected shape', async () => {
  const { loaded, registration } = await loadClient()
  assert.equal(loaded.id, '@byebyec/dsh-answer-variants')
  assert.deepEqual(Array.from(loaded.exports.inject), ['slots'])
  assert.equal(typeof loaded.exports.apply, 'function')
  assert.equal(registration.spec.name, 'conversation.chat.assistant-actions')
  assert.equal(registration.spec.id, 'answer-variants')
  assert.equal(typeof registration.spec.order, 'number')
})

test('controls render only on the anchor message and show the version counter', async () => {
  const { registration, react, ctx } = await loadClient()
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  react.reset()
  const tree = registration.component({ messageId: 'message-1', ...injected })
  const text = textOf(tree)
  assert.match(text, /重新回答/)
  assert.match(text, /修改回复/)
  assert.match(text, /1\/2/)

  // a candidate branch shows its own assistant message, but its anchor still maps to the same turn
  react.reset()
  const candidateTree = registration.component({ messageId: 'answer-b', ...injected })
  assert.match(textOf(candidateTree), /1\/2/)

  react.reset()
  assert.equal(registration.component({ messageId: 'other-message', ...injected }), null)
  void ctx
})

test('a finalized new row recovers its buttons when adoption sees an unfinished or stale host snapshot', async () => {
  let attempt = 0
  const { registration, react, runTimer, timers } = await loadClient(undefined, (view) => {
    ++attempt
    if (attempt === 2) return { ok: false, code: 'NO_COMPLETED_TURN', message: 'waiting for events' }
    if (attempt >= 4) view.turns.push({ ...view.turns[0], turnId: 'turn-new', anchorMessageId: 'message-new' })
    return { ok: true, view }
  })
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  react.reset()
  assert.equal(registration.component({ messageId: 'message-new', ...injected }), null)
  await new Promise((resolve) => setImmediate(resolve))
  await runTimer()
  await runTimer()
  assert.equal(attempt, 4)
  assert.equal(timers.size, 0)
  react.reset()
  assert.match(textOf(registration.component({ messageId: 'message-new', ...injected })), /重新回答/)
})

test('unmatched historical rows share one bounded adoption loop', async () => {
  let attempt = 0
  const { registration, react, runTimer, timers } = await loadClient(undefined, (view) => {
    ++attempt
    return { ok: true, view }
  })
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  for (const messageId of ['unknown-old-a', 'unknown-old-b']) {
    react.reset()
    assert.equal(registration.component({ messageId, ...injected }), null)
  }
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(attempt, 2)
  assert.equal(timers.size, 1)
  for (let i = 0; i < 5; i++) await runTimer()
  assert.equal(attempt, 7)
  assert.equal(timers.size, 0)
})

test('an unsupported turn does not schedule retries or lose existing controls', async () => {
  let attempt = 0
  const { registration, react, timers } = await loadClient(undefined, (view) =>
    ++attempt === 1
      ? { ok: true, view }
      : { ok: false, code: 'UNSUPPORTED_INPUT', message: 'unsupported content block: image' })
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  react.reset()
  assert.equal(registration.component({ messageId: 'image-answer', ...injected }), null)
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(attempt, 2)
  assert.equal(timers.size, 0)
  react.reset()
  assert.match(textOf(registration.component({ messageId: 'message-1', ...injected })), /重新回答/)
})

test('selecting a version posts the CAS body and switches the conversation session', async () => {
  const { registration, requests, opened } = await loadClient()
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  const result = await injected.controller.select('variant-b')

  assert.equal(result.ok, true)
  const select = requests.find((request) => request.url.endsWith('/select'))
  assert.ok(select)
  assert.equal(select.body.conversationId, 'session-A')
  assert.equal(select.body.variantId, 'variant-b')
  assert.equal(select.body.expectedRevision, 1)
  assert.deepEqual(select.body.expectedHeadRef, { sessionId: 'candidate-a', seq: 27 })
  assert.deepEqual(opened, ['candidate-b'])
})

test('retry posts the guide for this generation and opens the new session', async () => {
  const { registration, requests, opened } = await loadClient()
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  const turn = injected.controller.lastTurn()
  const result = await injected.controller.retry(turn.turnId, 'GUIDE_ONLY_B_43')

  assert.equal(result.ok, true)
  const retry = requests.find((request) => request.url.endsWith('/retry'))
  assert.ok(retry)
  assert.equal(retry.body.conversationId, 'session-A')
  assert.equal(retry.body.sessionId, 'session-A')
  assert.equal(retry.body.turnId, 'turn@session-A')
  assert.equal(retry.body.expectedRevision, 1)
  assert.deepEqual(retry.body.expectedHeadRef, { sessionId: 'candidate-a', seq: 27 })
  assert.deepEqual(retry.body.guide, { presetId: null, presetVersion: null, instruction: 'GUIDE_ONLY_B_43' })
  assert.match(retry.body.operationId, /^op-/)
  assert.match(retry.body.payloadHash, /^h/)
  assert.deepEqual(opened, ['candidate-b'])
})
test('plugin controls do not add a duplicate branch action', async () => {
  const { registration, react } = await loadClient()
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  react.reset()
  const tree = registration.component({ messageId: 'message-1', ...injected })
  assert.equal(findAll(tree, (node) => node.props?.className === 'av-branch').length, 0)
  assert.equal(typeof injected.controller.branch, 'undefined')
})

test('retry snapshots the saved style identity and the effective instructions', async () => {
  const { registration, requests } = await loadClient()
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  await injected.controller.retry(injected.controller.lastTurn().turnId, 'saved guidance with a one-off edit', { id: 'style-abc', version: 3 })
  const retry = requests.find((request) => request.url.endsWith('/retry'))
  assert.deepEqual(retry?.body.guide, { presetId: 'style-abc', presetVersion: 3, instruction: 'saved guidance with a one-off edit' })
})

test('the retry button turns into a disabled spinner while a generation runs', async () => {
  const { registration, react, loaded } = await loadClient()
  const dict = loaded.exports.__test.DICT.zh
  const t = (key: string) => dict[key] ?? key
  const turn = {
    turnId: 'turn@session-A',
    anchorMessageId: 'message-1',
    variants: [{ variantId: 'variant-a', sessionId: 'candidate-a', status: 'ready', selected: true }],
  }
  const baseState = { phase: 'ready', view: {}, error: null, running: null, notice: null, conversationId: 'session-A' }
  const controllerWith = (state: any) => ({
    load: () => Promise.resolve(),
    attach: () => undefined,
    detach: () => undefined,
    refresh: () => Promise.resolve(),
    turnForMessage: (id: string) => (id === 'message-1' ? turn : null),
    lastTurn: () => turn,
    snapshot: () => state,
    subscribe: () => () => undefined,
    select: () => Promise.resolve(),
    cancel: () => Promise.resolve(),
  })
  const retryButton = (tree: any) =>
    findAll(tree, (node) => String(node.props?.className ?? '').includes('av-retry'))[0]
  const spinners = (tree: any) =>
    findAll(tree, (node) => String(node.props?.className ?? '') === 'av-spinner')

  react.reset()
  const idle = registration.component({ messageId: 'message-1', controller: controllerWith(baseState), t })
  const idleRetry = retryButton(idle)
  assert.equal(idleRetry.props.disabled, false)
  assert.equal(idleRetry.props['data-running'], 'false')
  assert.equal(idleRetry.props['aria-busy'], undefined)
  assert.equal(spinners(idle).length, 0)
  assert.match(textOf(idleRetry), /重新回答/)

  react.reset()
  const running = registration.component({
    messageId: 'message-1',
    controller: controllerWith({ ...baseState, running: { runId: 'run-1' } }),
    t,
  })
  const runningRetry = retryButton(running)
  assert.equal(runningRetry.props.disabled, true)
  assert.equal(runningRetry.props['aria-busy'], 'true')
  assert.equal(runningRetry.props['data-running'], 'true')
  assert.equal(spinners(running).length, 1)
  assert.match(textOf(runningRetry), /生成中/)
  assert.doesNotMatch(textOf(runningRetry), /重新回答/)
})

test('revise posts to its own route and switches to the revised version without using retry', async () => {
  const { registration, requests, opened } = await loadClient()
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  const result = await injected.controller.rewrite('turn@session-A', 'Make it concise', { id: 'brief', version: 1 })
  assert.equal(result.ok, true)
  const request = requests.find((request) => request.url.endsWith('/rewrite'))
  assert.equal(request?.body.streamRewrite, true)
  assert.equal(request?.body.guide.instruction, 'Make it concise')
  assert.equal(request?.body.expectedRevision, 1)
  assert.equal(requests.some((request) => request.url.endsWith('/retry')), false)
  assert.deepEqual(opened, ['candidate-b'])
})

test('a submitted rewrite opens the new session before completion, only once', async () => {
  const { registration, overrides, opened, runInterval, view } = await loadClient()
  const { controller } = registration.spec.inject('candidate-a')
  await controller.load()
  const editing = Promise.withResolvers<any>()
  overrides.set('rewrite', () => editing.promise)
  overrides.set('status', () => ({ ok: true, run: { state: 'SUBMITTED', sessionId: 'candidate-b' } }))
  const pending = controller.rewrite('turn@session-A', 'shorten')
  await runInterval()
  assert.deepEqual(opened, ['candidate-b'])
  assert.equal(controller.snapshot().running.kind, 'rewrite')
  await runInterval()
  editing.resolve({ ok: true, state: 'READY', view: view('b'), activated: true })
  await pending
  assert.deepEqual(opened, ['candidate-b'])
})

test('loading a live revision restores the correct action type', async () => {
  const { registration } = await loadClient('rewrite')
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  assert.equal(injected.controller.snapshot().running.kind, 'rewrite')
  injected.controller.dispose()
})

test('returning to A allows revising A even with a newer turn on B', async () => {
  const { registration, requests } = await loadClient(undefined, (view) => {
    view.turns.push({ turnId: 'b-followup', anchorMessageId: 'other', selectedVariantId: null, variants: [] })
    return { ok: true, view }
  })
  const { controller } = registration.spec.inject('candidate-a')
  await controller.load()
  assert.equal(controller.lastTurn().turnId, 'turn@session-A')
  assert.equal((await controller.rewrite('turn@session-A', 'shorter')).ok, true)
  assert.equal(requests.at(-1)?.body.sessionId, 'candidate-a')
  assert.equal(requests.at(-1)?.body.turnId, 'turn@session-A')
})

test('single-version historical rows hide navigation and cannot submit a stale edit', async () => {
  const { registration, react, requests } = await loadClient(undefined, (view) => {
    view.turns.unshift({ turnId: 'earlier', anchorMessageId: 'old', selectedVariantId: 'v0',
      variants: [{ variantId: 'v0', selected: true, branchId: 'earlier-branch' }] })
    return { ok: true, view }
  })
  const props = registration.spec.inject('candidate-a')
  await props.controller.load()
  react.reset()
  const tree = registration.component({ messageId: 'old', ...props })
  assert.doesNotMatch(textOf(tree), /1\/1/)
  assert.equal(findAll(tree, node => node.props?.className === 'av-icon').length, 0)
  const actions = findAll(tree, node => ['av-rewrite', 'av-retry'].includes(node.props?.className))
  assert.equal(actions.length, 2)
  assert.ok(actions.every(action => action.props.disabled))
  assert.equal((await props.controller.rewrite('earlier', 'shorter')).ok, false)
  assert.match(props.controller.snapshot().notice.text, /刷新/)
  assert.ok(!requests.some(request => request.url.endsWith('/rewrite')))
})

for (const late of ['cancelled', 'error', 'ready']) {
  test('a late ' + late + ' response cannot settle the run started after stop', async () => {
    const { registration, overrides, intervals, opened, view } = await loadClient()
    const { controller } = registration.spec.inject('candidate-a')
    await controller.load()
    const first = Promise.withResolvers<any>()
    const second = Promise.withResolvers<any>()
    overrides.set('rewrite', () => first.promise)
    overrides.set('retry', () => second.promise)
    const pending = controller.rewrite('turn@session-A', 'shorter')
    await controller.cancel()
    const next = controller.retry('turn@session-A', 'again')
    const active = controller.snapshot().running.runId
    if (late === 'error') first.reject(new Error('old request failed'))
    else first.resolve({ ok: true, state: late.toUpperCase(), view: view('b'), activated: late === 'ready' })
    await pending
    assert.equal(controller.snapshot().running?.runId, active)
    assert.equal(controller.snapshot().notice, null)
    assert.equal(controller.snapshot().view.activeSessionId, 'candidate-a')
    assert.equal(intervals.size, 1)
    assert.deepEqual(opened, [])
    second.resolve({ ok: true, state: 'READY', view: view('b'), activated: true })
    await next
    assert.equal(controller.snapshot().running, null)
    assert.equal(intervals.size, 0)
    assert.deepEqual(opened, ['candidate-b'])
  })
}

test('late stop and poll responses leave the next revision running', async () => {
  const { registration, overrides, intervals, view, runInterval, opened } = await loadClient('rewrite')
  const { controller } = registration.spec.inject('candidate-a')
  await controller.load()
  const stopped = Promise.withResolvers<any>()
  const polled = Promise.withResolvers<any>()
  const refreshed = Promise.withResolvers<any>()
  const reading = Promise.withResolvers<void>()
  const next = Promise.withResolvers<any>()
  overrides.set('cancel', () => stopped.promise)
  overrides.set('adopt', () => refreshed.promise)
  overrides.set('status', () => ({ ok: true, run: { state: 'CANCELLED' } }))
  overrides.set('view', () => { reading.resolve(); return polled.promise })
  overrides.set('rewrite', () => next.promise)
  const oldView = view('b')
  const refresh = controller.refresh()
  const poll = runInterval()
  await reading.promise
  const stop = controller.cancel()
  // A second stop completes first, making the buttons available again.
  overrides.delete('cancel')
  await controller.cancel()
  const pending = controller.rewrite('turn@session-A', 'again')
  const current = controller.snapshot().running.runId
  stopped.resolve({ ok: true, view: view('b') })
  polled.resolve({ ok: true, view: oldView })
  refreshed.resolve({ ok: true, view: oldView })
  await Promise.all([poll, stop, refresh])
  assert.equal(controller.snapshot().running?.runId, current)
  assert.equal(controller.snapshot().view.activeSessionId, 'candidate-a')
  assert.equal(controller.snapshot().notice, null)
  assert.equal(intervals.size, 1)
  assert.deepEqual(opened, [])
  next.resolve({ ok: true, state: 'READY', view: view('b'), activated: true })
  await pending
})

test('returning to A reconnects the same running candidate without stealing B or rerunning', async () => {
  let release!: () => void
  const responseGate = new Promise<void>((resolve) => { release = resolve })
  const { registration, opened, requests } = await loadClient('retry', async (view) => {
    await responseGate
    return { ok: true, view }
  })
  const injected = registration.spec.inject('session-A')
  const loading = injected.controller.load()
  injected.controller.detach()
  release()
  await loading
  assert.deepEqual(opened, [], 'the late A response must not change B')

  injected.controller.attach()
  await injected.controller.load()
  assert.deepEqual(opened, ['candidate-live'])
  assert.equal(injected.controller.snapshot().running.runId, 'run-live')
  assert.equal(requests.some((request) => request.url.endsWith('/retry')), false)

  await injected.controller.cancel()
  const cancel = requests.find((request) => request.url.endsWith('/cancel'))
  assert.equal(cancel?.body.runId, 'run-live')
  injected.controller.dispose()
})

test('returning to A after background completion shows and continues from the activated second version', async () => {
  const { registration, opened, requests, runInterval, completeLive } = await loadClient('retry')
  const injected = registration.spec.inject('session-A')
  await injected.controller.load()
  opened.length = 0
  injected.controller.detach()

  completeLive()
  await runInterval()
  assert.deepEqual(opened, [], 'background completion must not change B')

  injected.controller.attach()
  await injected.controller.load()
  const state = injected.controller.snapshot()
  assert.deepEqual(opened, ['candidate-b'])
  assert.equal(state.running, null)
  assert.equal(state.view.activeSessionId, 'candidate-b')
  assert.equal(state.view.turns[0].variants.length, 2)
  assert.equal(state.view.turns[0].selectedVariantId, 'variant-b')
  assert.equal(requests.some((request) => request.url.endsWith('/retry')), false)
  injected.controller.dispose()
})

test('a cold return reads the selected branch and opens it rather than showing 2/2 over the original', async () => {
  const { registration, opened, completeLive, useResolve } = await loadClient()
  completeLive()
  useResolve()
  const { controller } = registration.spec.inject('session-A')
  await controller.load()
  assert.deepEqual(opened, ['candidate-b'])
  assert.equal(controller.snapshot().view.turns[0].selectedVariantId, 'variant-b')
  controller.dispose()
})

test('host selection prevents navigation even if the former A component has not unmounted yet', async () => {
  const { registration, opened, completeLive, useResolve, selectPhysical } = await loadClient()
  completeLive()
  useResolve()
  selectPhysical('unrelated-B')
  const { controller } = registration.spec.inject('session-A')
  await controller.load()
  assert.deepEqual(opened, [])
  controller.dispose()
})

for (const kind of ['retry', 'rewrite']) {
  test(kind + ' requires explicit attachment confirmation before starting', async () => {
    const { registration, requests, opened, setAttachment, intervals } = await loadClient()
    const { controller } = registration.spec.inject('candidate-a')
    await controller.load()
    setAttachment(true)
    let started = 0
    const options = { confirmAttachments: false, onStart: () => { started++ } }
    const submit = () => controller[kind]('turn@session-A', 'guide', null, options)
    assert.equal((await submit()).needsConfirm, true)
    assert.equal(started, 0)
    assert.equal(controller.snapshot().running, null)
    assert.equal(intervals.size, 0)
    assert.equal(requests.some(r => r.url.endsWith('/' + kind)), false)
    assert.deepEqual(opened, [])
    options.confirmAttachments = true
    assert.equal((await submit()).ok, true)
    assert.equal(started, 1)
    assert.deepEqual(opened, ['candidate-b'])
    assert.equal(requests.filter(r => r.url.endsWith('/' + kind)).length, 1)
  })
}

test('repeated poll failures replace the spinner, keep stop available and reconnect without resubmitting', async () => {
  const { registration, requests, runInterval, overrides, intervals, react, completeLive } = await loadClient('rewrite')
  const props = registration.spec.inject('candidate-live')
  const { controller } = props
  await controller.load()
  const offline = () => { throw new Error('offline') }
  overrides.set('status', offline)
  overrides.set('view', offline)
  await runInterval()
  await runInterval()
  assert.ok(!controller.snapshot().running.disconnected)
  await runInterval()
  assert.equal(controller.snapshot().running.disconnected, true)
  react.reset()
  const tree = registration.component({ ...props, messageId: 'message-1' })
  assert.match(textOf(tree), /重连/)
  assert.equal(findAll(tree, node => node.props?.className === 'av-spinner').length, 0)
  assert.equal(findAll(tree, node => node.props?.className === 'av-cancel').length, 1)
  assert.equal((await controller.retry('turn@session-A', 'again')).busy, true)
  overrides.clear()
  await runInterval()
  assert.equal(controller.snapshot().running.disconnected, false)
  completeLive()
  await runInterval()
  assert.equal(controller.snapshot().running, null)
  assert.equal(intervals.size, 0)
  assert.equal(requests.some(r => /\/(retry|rewrite)$/.test(r.url)), false)
})

test('status failure falls back to a fresh view, and a terminal status cannot settle from a stale view', async () => {
  const { registration, runInterval, overrides, view, completeLive, opened } = await loadClient('retry')
  const { controller } = registration.spec.inject('candidate-a')
  await controller.load()
  completeLive()
  overrides.set('view', () => ({ ok: false, message: 'offline' }))
  for (let i = 0; i < 3; i++) await runInterval()
  assert.equal(controller.snapshot().running.disconnected, true)
  overrides.set('status', () => ({ ok: false, message: 'status down' }))
  overrides.set('view', () => ({ ok: true, view: { ...view('b'), runs: [{ runId: 'run-live', sessionId: 'candidate-b', state: 'READY' }] } }))
  await runInterval()
  assert.equal(controller.snapshot().running, null)
  assert.deepEqual(opened, ['candidate-b'])
})

test('recent prompts stay local to this conversation and failed rewrites retain their instructions', async () => {
  const { registration, overrides } = await loadClient()
  const { controller } = registration.spec.inject('candidate-a')
  await controller.load()
  overrides.set('rewrite', () => ({ ok: false, code: 'INTERNAL', message: 'failed' }))
  for (const text of ['A', 'B', 'C', 'D', 'C']) await controller.rewrite('turn@session-A', text)
  assert.deepEqual(Array.from(controller.recent()), ['C', 'D', 'B'])
  assert.equal(controller.failedAttempt(controller.lastTurn()).guide, 'C')
  assert.equal(controller.failedAttempt({ ...controller.lastTurn(), selectedVariantId: 'different' }), null)
  assert.equal(registration.spec.inject('another-session').controller.recent().length, 0)
})
