/**
 * DSH 0.2.1-rc.5 implementation of the answer-variants adapter.
 *
 * Grounded in the measurements recorded in docs/compatibility.md:
 *  - base capture reads the durable header and log (session flush +
 *    sessionPersistence stat/read handle) instead of deprecated in-memory readers;
 *  - a candidate is a real Session created from the captured prefix via
 *    agents.create({ seed, inheritedEventCount, meta });
 *  - per-generation guidance prefers the host's request-only scoped service;
 *    legacy hosts fall back to a system-prompt section (E10 limitation);
 *  - completion is read from the session/event feed, including the fixed
 *    response start and turn end refs.
 */
import { randomUUID } from 'node:crypto'
import { answerText, MAX_REWRITE_CHARS, REWRITE_SYSTEM, revisedText, rewrittenMessage, validateRewrite } from './rewrite.ts'
import type {
  AgentOptions,
  CandidateHandle,
  CandidatePlan,
  CapturedBase,
  CapturedPrefix,
  DshContextAdapter,
  GenerationObservation,
  GenerationRefs,
  HostCapabilities,
} from './adapter.ts'
import {
  buildForkSeed,
  checkReplayable,
  completionRefs,
  failureOfTurn,
  firstAssistantMessageSeq,
  inputsOfTurn,
  lastAssistantMessageId,
  lastCompletedTurn,
  recordedAgentPreset,
  type SessionEventLike,
} from './session-events.ts'

export type AdapterErrorCode =
  | 'NO_SERVICE'
  | 'NOT_LIVE'
  | 'NOT_MATERIALIZED'
  | 'NO_COMPLETED_TURN'
  | 'UNSUPPORTED_INPUT'
  | 'NO_MODEL'
  | 'RUN_NOT_FOUND'
  | 'NOT_COMPLETED'

export class AdapterError extends Error {
  readonly code: AdapterErrorCode

  constructor(code: AdapterErrorCode, message: string) {
    super(message)
    this.name = 'AdapterError'
    this.code = code
  }
}

/** Minimal structural view of the host services this adapter needs. */
export interface HostContextLike {
  get(name: string): any
  on(event: string, listener: (...args: any[]) => void): () => void
}

interface SessionLike {
  id: string
  seq: number
  header?: { cwd?: string; agentPreset?: string }
}

interface AgentHandleLike {
  agent: {
    session: SessionLike
    followup(message: unknown): void
    cancel(cause: { kind: string }): void
    whenIdle(): Promise<void>
  }
  dispose(): Promise<void>
}

interface LiveRewriteAgent {
  runMaintenance<T>(job: (signal: AbortSignal) => Promise<T>): Promise<T>
  dispatch: { emit(name: 'agent/assistant-stream', payload: { frame: object }): void }
  session: {
    append(type: string, data: unknown, options?: { surfaceOp: 'append' }): SessionEventLike
  }
}

interface ReadHandleLike {
  read(offset?: number, length?: number, options?: unknown): Promise<{ events: SessionEventLike[]; eventState: string }>
  close(): Promise<void> | void
}

interface SourceCapture {
  events: SessionEventLike[]
  eventState: string
  cwd: string | null
  agentPreset: string | null
}

interface BranchComposition {
  agentPreset: string | null
  setup?: (agentCtx: HostContextLike) => void | Promise<void>
}

interface RunRecord {
  runId: string
  sessionId: string
  handle: AgentHandleLike
  events: SessionEventLike[]
  off: (() => void) | null
  startSeq: number
  guideDispose: (() => void) | null
  terminal: GenerationObservation | null
}

function messageFor(content: unknown[]): unknown {
  return {
    id: randomUUID(),
    role: 'user',
    content: JSON.parse(JSON.stringify(content)),
    source: { kind: 'user' },
  }
}

export class DshAdapter implements DshContextAdapter {
  private readonly ctx: HostContextLike
  private readonly runs = new Map<string, RunRecord>()
  private readonly rewrites = new Map<string, AbortController>()
  private readonly revisionPages = new Map<string, { sessionId: string; leave: () => void }>()
  private closed = false

  constructor(ctx: HostContextLike) {
    this.ctx = ctx
  }

  private service(name: string): any {
    const service = this.ctx.get(name)
    if (service === undefined || service === null) {
      throw new AdapterError('NO_SERVICE', `required host service "${name}" is unavailable`)
    }
    return service
  }

  async inspectCapabilities(): Promise<HostCapabilities> {
    const limitations: string[] = []
    const has = (name: string): boolean => {
      const value = this.ctx.get(name)
      if (value === undefined || value === null) {
        limitations.push(`missing service: ${name}`)
        return false
      }
      return true
    }
    const sessions = has('sessions')
    const persistence = has('sessionPersistence')
    const agents = has('agents')
    const systemPrompt = has('systemPrompt')
    has('agentDefaultModel')
    return {
      forkPrefix: sessions && persistence && agents,
      scopedGuidance: agents && systemPrompt,
      sessionSwitch: false,
      completedTurnBoundary: sessions,
      limitations,
    }
  }

  private async captureSource(sessionId: string): Promise<SourceCapture> {
    const persistence = this.service('sessionPersistence')
    const snapshot = await persistence.stat(sessionId)
    const handle: ReadHandleLike = await persistence.open(sessionId, 'read')
    let events: SessionEventLike[]
    let eventState: string
    try {
      const result = await handle.read(0, undefined)
      events = result.events
      eventState = result.eventState
    } finally {
      await handle.close()
    }
    const header = snapshot?.header
    return {
      events,
      eventState,
      cwd: header?.cwd ?? null,
      agentPreset: recordedAgentPreset(header, events),
    }
  }

  private branchComposition(sourceSessionId: string, recordedPreset: string | null): BranchComposition {
    const agents = this.service('agents')
    const presets = this.ctx.get('agentPresets')
    const sourceAgent = typeof agents.get === 'function' ? agents.get(sourceSessionId) : undefined
    if (sourceAgent !== undefined && presets !== undefined && presets !== null) {
      if (typeof presets.composeFrom !== 'function' || typeof presets.composedPreset !== 'function') {
        throw new AdapterError('NO_SERVICE', 'agentPresets service has an incompatible contract')
      }
      return {
        agentPreset: presets.composedPreset(sourceAgent.ctx) ?? recordedPreset,
        setup: (agentCtx) => { presets.composeFrom(agentCtx, sourceAgent.ctx) },
      }
    }
    if (recordedPreset !== null) {
      if (presets === undefined || presets === null || typeof presets.mount !== 'function') {
        throw new AdapterError('NO_SERVICE', 'agentPresets service is required to inherit the source preset')
      }
      return {
        agentPreset: recordedPreset,
        setup: async (agentCtx) => { await presets.mount(agentCtx, recordedPreset) },
      }
    }
    return { agentPreset: null }
  }

  async captureBase(input: { conversationId: string; sessionId: string; turnId: string }): Promise<CapturedBase> {
    const sessions = this.service('sessions')
    const session: SessionLike | undefined = sessions.get(input.sessionId)
    if (session === undefined) {
      throw new AdapterError('NOT_LIVE', `session "${input.sessionId}" is not live; open it before capturing a baseline`)
    }
    await sessions.flush(session)

    const { events, eventState, cwd, agentPreset } = await this.captureSource(input.sessionId)
    if (eventState === 'detached' || events.length === 0) {
      throw new AdapterError('NOT_MATERIALIZED', `session "${input.sessionId}" has no durable events yet`)
    }

    const window = lastCompletedTurn(events)
    if (window === null) {
      throw new AdapterError('NO_COMPLETED_TURN', 'the session tail is not a completed turn')
    }
    const inputs = inputsOfTurn(events, window)
    const replay = checkReplayable(inputs)
    if (!replay.ok) {
      throw new AdapterError('UNSUPPORTED_INPUT', replay.reason ?? 'unsupported input')
    }
    const boundary = (() => {
      let value = -1
      for (const event of events) {
        if (event.type !== 'turn/end') continue
        const data = event.data as { turn?: unknown } | undefined
        const turn = typeof data?.turn === 'number' ? data.turn : null
        if (turn !== null && turn < window.turn && event.seq > value) value = event.seq
      }
      return value
    })()
    const { seed, inheritedEventCount } = buildForkSeed(events, boundary)
    return {
      baseRef: { sessionId: input.sessionId, seq: boundary },
      inputBundleRef: { content: [JSON.parse(JSON.stringify(inputs[0].content))], attachments: [] },
      seedEvents: seed,
      inheritedEventCount,
      cwd,
      agentPreset,
      anchorMessageId: lastAssistantMessageId(events, window.endSeq),
      responseStartSeq: firstAssistantMessageSeq(events, window.startSeq, window.endSeq),
      responseEndSeq: window.endSeq,
    }
  }

  private resolveAgentOptions(explicit: AgentOptions | undefined): AgentOptions {
    if (explicit !== undefined) return explicit
    const model = this.service('agentDefaultModel')
    const selection = typeof model.currentSelection === 'function' ? model.currentSelection() : null
    if (!selection || !selection.provider || !selection.model) {
      throw new AdapterError('NO_MODEL', 'no provider/model selection available for the candidate')
    }
    return { provider: String(selection.provider), model: String(selection.model) }
  }

  async prepareCandidate(plan: CandidatePlan): Promise<CandidateHandle> {
    if (this.closed) throw new AdapterError('NO_SERVICE', 'adapter is closed')
    const agents = this.service('agents')
    const composition = this.branchComposition(plan.base.baseRef.sessionId, plan.base.agentPreset)
    const sessionId = `answer-variant-${randomUUID()}`
    const record: RunRecord = {
      runId: plan.runId,
      sessionId,
      handle: undefined as unknown as AgentHandleLike,
      events: [],
      off: null,
      startSeq: 0,
      guideDispose: null,
      terminal: null,
    }
    const setupGuidance = (agentCtx: HostContextLike): void => {
      if (plan.guide === null || plan.guide.instruction.trim() === '') return
      const ephemeral = agentCtx.get('ephemeralPrompt')
      if (ephemeral !== undefined && ephemeral !== null) {
        if (typeof ephemeral.set !== 'function') {
          throw new AdapterError('NO_SERVICE', 'ephemeralPrompt service has an incompatible contract')
        }
        const dispose = ephemeral.set(sessionId, plan.guide.instruction)
        if (typeof dispose !== 'function') {
          throw new AdapterError('NO_SERVICE', 'ephemeralPrompt.set must return a disposer')
        }
        record.guideDispose = dispose
        return
      }
      const systemPrompt = agentCtx.get('systemPrompt')
      if (systemPrompt === undefined || systemPrompt === null) {
        throw new AdapterError('NO_SERVICE', 'systemPrompt service unavailable in the agent scope')
      }
      record.guideDispose = systemPrompt.section({
        name: 'answer-variants:guide',
        order: 9000,
        text: plan.guide.instruction,
      })
    }
    const options: Record<string, unknown> = {
      sessionId,
      seed: JSON.parse(JSON.stringify(plan.base.seedEvents)),
      inheritedEventCount: plan.base.inheritedEventCount,
      meta: {
        ...(plan.base.cwd === null ? {} : { cwd: plan.base.cwd }),
        ...(composition.agentPreset === null ? {} : { agentPreset: composition.agentPreset }),
        parentSession: plan.base.baseRef.sessionId,
        isSeeded: true,
      },
      agentOptions: this.resolveAgentOptions(plan.agentOptions),
      setup: async (agentCtx: HostContextLike) => {
        await composition.setup?.(agentCtx)
        setupGuidance(agentCtx)
      },
    }
    const handle: AgentHandleLike = await agents.create(options)
    record.handle = handle
    this.runs.set(plan.runId, record)
    return { branchId: sessionId, sessionId }
  }

  async startGeneration(plan: CandidatePlan & { candidate: CandidateHandle }): Promise<GenerationObservation> {
    const record = this.runs.get(plan.runId)
    if (record === undefined) throw new AdapterError('RUN_NOT_FOUND', `run "${plan.runId}" was not prepared`)
    if (record.off !== null) throw new AdapterError('RUN_NOT_FOUND', `run "${plan.runId}" already started`)

    record.startSeq = record.handle.agent.session.seq
    record.off = this.ctx.on('session/event', (session: SessionLike, event: SessionEventLike) => {
      if (session === null || session === undefined || session.id !== record.sessionId) return
      record.events.push(event)
      // A follow-up queued in the candidate's native session must not see
      // the temporary guidance for the replayed turn.
      if (event.type === 'turn/end' && event.seq >= record.startSeq) {
        void this.finishGuidance(record.runId).catch(() => undefined)
      }
    })
    const content = plan.base.inputBundleRef.content
    const first = content[0]
    if (!Array.isArray(first)) throw new AdapterError('UNSUPPORTED_INPUT', 'input bundle has no replayable content')
    record.handle.agent.followup(messageFor(first))
    return { runId: record.runId, sessionId: record.sessionId, state: 'accepted', refs: null, error: null }
  }

  async rewriteCandidate(plan: CandidatePlan): Promise<{ candidate: CandidateHandle; refs: GenerationRefs; canActivate: () => boolean }> {
    if (this.closed) throw new AdapterError('NO_SERVICE', 'adapter is closed')
    const abort = new AbortController()
    const signal = AbortSignal.any([abort.signal, AbortSignal.timeout(120_000)])
    this.rewrites.set(plan.runId, abort)
    try {
      const sessions = this.service('sessions')
      const source = sessions.get(plan.base.baseRef.sessionId)
      const sourceSeq = source?.seq
      if (typeof sourceSeq !== 'number') throw new AdapterError('NOT_LIVE', 'source session revision is unavailable')
      const canActivate = () => !signal.aborted && !this.closed && sessions.get(plan.base.baseRef.sessionId) === source && source.seq === sourceSeq
      const boundary = plan.base.responseEndSeq
      if (boundary === null) throw new AdapterError('NOT_COMPLETED', 'answer has no completion boundary')
      const prefix = await this.capturePrefix({ sessionId: plan.base.baseRef.sessionId, boundarySeq: boundary })
      const events = prefix.seedEvents as SessionEventLike[]
      const original = [...events].reverse().find((event) => event.type === 'assistant/message')
      if (!original || (original.data as any)?.message?.id !== plan.base.anchorMessageId) {
        throw new AdapterError('NOT_COMPLETED', 'the source answer changed; refresh and retry')
      }
      let text: string
      try { text = answerText(original) } catch (error) { throw new AdapterError('UNSUPPORTED_INPUT', (error as Error).message) }
      const question = plan.base.inputBundleRef.content.flatMap((blocks: any) => blocks.map((block: any) => block.text)).join('\n')
      const instruction = plan.guide?.instruction ?? ''
      if (text.length + question.length + instruction.length > MAX_REWRITE_CHARS || instruction.length > 8000) {
        throw new AdapterError('UNSUPPORTED_INPUT', 'answer and guidance are too long to revise')
      }
      const model = this.resolveAgentOptions(plan.agentOptions)
      const llm = this.service('llm')
      const generate = async (activeSignal: AbortSignal, onText?: (text: string) => void) => {
        activeSignal.throwIfAborted()
        const output = await revisedText(llm.stream({
          ...model,
          messages: [
            { role: 'system', content: [{ type: 'text', text: REWRITE_SYSTEM }] },
            { role: 'user', content: [{ type: 'text', text: JSON.stringify({ question, answer: text, instructions: instruction }) }] },
          ],
          tools: [], signal: activeSignal,
        }), activeSignal, onText)
        validateRewrite(text, output)
        const latest = await this.captureBase({ conversationId: plan.conversationId, sessionId: plan.base.baseRef.sessionId, turnId: plan.turnId })
        if (latest.anchorMessageId !== plan.base.anchorMessageId || latest.responseEndSeq !== boundary) {
          throw new AdapterError('NOT_COMPLETED', 'the source answer changed while revising; refresh and retry')
        }
        activeSignal.throwIfAborted()
        return output
      }
      if (plan.waitForDisplay) {
        const parentSessionId = plan.base.baseRef.sessionId
        const sessionId = `answer-rewrite-${randomUUID()}`
        const composition = this.branchComposition(parentSessionId, prefix.agentPreset)
        const seed = events.slice(0, events.indexOf(original))
        // Keep the original input, tool history and open final step. The new
        // session owns the final message, step/end and turn/end from here on.
        const handle = await this.service('agents').create({
          sessionId, seed, inheritedEventCount: seed.length,
          meta: {
            parentSession: parentSessionId, isSeeded: true,
            ...(prefix.cwd === null ? {} : { cwd: prefix.cwd }),
            ...(composition.agentPreset === null ? {} : { agentPreset: composition.agentPreset }),
          },
          agentOptions: model, setup: composition.setup,
        })
        const agent = handle.agent
        const waitForDisplay = plan.waitForDisplay
        const initialSeq = agent.session.seq
        let leave!: () => void
        const left = new Promise<void>(resolve => { leave = resolve })
        this.revisionPages.set(plan.runId, { sessionId, leave })
        try {
          if (typeof agent.runMaintenance !== 'function' || typeof agent.dispatch?.emit !== 'function' || typeof agent.session?.append !== 'function') {
            throw new AdapterError('NO_SERVICE', 'Host does not support live answer revisions')
          }
          const refs = await this.streamRevision(agent, {
            sessionId, original, model, signal, waitForDisplay, canActivate, generate,
            responseStartSeq: plan.base.responseStartSeq,
          })
          this.revisionPages.delete(plan.runId)
          return { candidate: { branchId: sessionId, sessionId }, canActivate, refs }
        } catch (error) {
          // An abandoned edit appends only its two closing events. Never hide
          // a session with extra activity, a saved answer or a queued input.
          const empty = agent.session.seq === initialSeq + 2
          await handle.dispose().catch(() => undefined)
          const registry = this.ctx.get('workspaceRegistry')
          if (empty && agent.session.seq === initialSeq + 2 && typeof registry?.archiveSession === 'function') {
            // Archiving the open page clears the host's selection. Wait for
            // explicit navigation away, without blocking the failed request.
            const expire = setTimeout(() => this.revisionPages.delete(plan.runId), 30_000)
            expire.unref()
            void left.then(async () => {
              clearTimeout(expire)
              if (this.closed || this.service('sessions').get(sessionId)) return
              await registry.archiveSession(sessionId)
            }).catch(() => undefined)
          } else {
            this.revisionPages.delete(plan.runId)
          }
          throw error
        }
      }
      const output = await generate(signal)
      const replacement = rewrittenMessage(original, output, model)
      const seedEvents = events.map((event) => event.seq === original.seq ? replacement : event)
      const candidate = await this.createContinuation({ ...prefix, seedEvents, parentSessionId: plan.base.baseRef.sessionId })
      const anchorMessageId = (replacement.data as any).message.id as string
      return { candidate, canActivate, refs: {
        responseStartRef: { sessionId: candidate.sessionId, seq: plan.base.responseStartSeq ?? original.seq },
        responseEndRef: { sessionId: candidate.sessionId, seq: boundary }, anchorMessageId,
      } }
    } finally {
      this.rewrites.delete(plan.runId)
    }
  }

  leaveRevision(runId: string, sessionId: string): void {
    const page = this.revisionPages.get(runId)
    if (page?.sessionId !== sessionId) return
    this.revisionPages.delete(runId)
    page.leave()
  }

  /** Native DSH frames are transient. Only the validated final message enters history. */
  private streamRevision(agent: LiveRewriteAgent, options: {
    sessionId: string
    original: SessionEventLike
    responseStartSeq: number | null
    model: AgentOptions
    signal: AbortSignal
    waitForDisplay: NonNullable<CandidatePlan['waitForDisplay']>
    canActivate: () => boolean
    generate: (signal: AbortSignal, onText: (delta: string) => void) => Promise<string>
  }): Promise<GenerationRefs> {
    const { sessionId, original, responseStartSeq, model, signal, waitForDisplay, canActivate, generate } = options
    return agent.runMaintenance(async (lifetime: AbortSignal) => {
      const active = AbortSignal.any([signal, lifetime])
      const { turn, step } = original.data as { turn: number; step: number }
      const attemptId = sessionId + ':rewrite'
      let revision = 0, index = 0
      const frame = (data: object) => agent.dispatch.emit('agent/assistant-stream', {
        frame: { ...data, attemptId, revision: ++revision },
      })
      const push = (chunk: object) => frame({ type: 'chunk', index: index++, time: Date.now(), chunk })
      let settled = false
      try {
        await waitForDisplay(sessionId, active)
        active.throwIfAborted()
        if (!canActivate()) throw new AdapterError('NOT_COMPLETED', 'source changed before editing')
        frame({ type: 'start', turn, step })
        push({ type: 'block-start', index: 0, blockType: 'text' })
        const output = await generate(active, text => push({ type: 'text-delta', index: 0, text }))
        active.throwIfAborted()
        push({ type: 'block-end', index: 0, block: { type: 'text', text: output } })
        const replacement = rewrittenMessage({ ...original, time: Date.now() }, output, model)
        const message = agent.session.append('assistant/message', replacement.data, { surfaceOp: 'append' })
        frame({ type: 'end', index, outcome: { kind: 'committed', eventType: 'assistant/message', seq: message.seq } })
        settled = true
        agent.session.append('step/end', { turn, step })
        const end = agent.session.append('turn/end', { turn, reason: { kind: 'completed' } })
        await this.service('sessions').flush(agent.session)
        return {
          responseStartRef: { sessionId, seq: responseStartSeq === original.seq ? message.seq : responseStartSeq ?? message.seq },
          responseEndRef: { sessionId, seq: end.seq },
          anchorMessageId: (message.data as { message: { id: string } }).message.id,
        }
      } finally {
        if (!settled) {
          if (revision) frame({ type: 'end', index, outcome: { kind: 'abandoned' } })
          agent.session.append('step/end', { turn, step })
          agent.session.append('turn/end', { turn, reason: { kind: 'interrupted' } })
        }
      }
    })
  }

  private refsOf(record: RunRecord): GenerationRefs | null {
    const refs = completionRefs(record.events, record.startSeq - 1)
    if (refs === null) return null
    return {
      responseStartRef: { sessionId: record.sessionId, seq: refs.responseStartRef.seq },
      responseEndRef: { sessionId: record.sessionId, seq: refs.responseEndRef.seq },
      anchorMessageId: lastAssistantMessageId(record.events, refs.responseEndRef.seq),
    }
  }

  async *observeGeneration(runId: string): AsyncIterable<GenerationObservation> {
    const record = this.runs.get(runId)
    if (record === undefined) throw new AdapterError('RUN_NOT_FOUND', `run "${runId}" was not started`)
    if (record.terminal !== null) {
      yield record.terminal
      return
    }
    yield { runId, sessionId: record.sessionId, state: 'accepted', refs: null, error: null }
    yield { runId, sessionId: record.sessionId, state: 'running', refs: null, error: null }
    await record.handle.agent.whenIdle()
    const refs = this.refsOf(record)
    let terminal: GenerationObservation
    if (refs !== null) {
      terminal = { runId, sessionId: record.sessionId, state: 'completed', refs, error: null }
    } else {
      const failure = failureOfTurn(record.events, record.startSeq - 1)
      terminal = {
        runId,
        sessionId: record.sessionId,
        state: 'failed',
        refs: null,
        error: failure ?? 'turn ended without an assistant message',
      }
    }
    record.terminal = terminal
    yield terminal
  }

  async captureCompletedTurn(runId: string): Promise<GenerationRefs> {
    const record = this.runs.get(runId)
    if (record === undefined) throw new AdapterError('RUN_NOT_FOUND', `run "${runId}" was not started`)
    const refs = this.refsOf(record)
    if (refs === null) throw new AdapterError('NOT_COMPLETED', `run "${runId}" has no completed turn`)
    return refs
  }

  async finishGuidance(runId: string): Promise<void> {
    const record = this.runs.get(runId)
    if (record === undefined) return
    const dispose = record.guideDispose
    record.guideDispose = null
    if (dispose !== null) await dispose()
  }

  async resolveContinuation(input: { branchId: string }): Promise<{ sessionId: string }> {
    // Branch identity is the candidate session id in this adapter.
    return { sessionId: input.branchId }
  }

  async sessionExists(sessionId: string): Promise<boolean> {
    const sessions = this.ctx.get('sessions')
    if (sessions !== undefined && sessions !== null && typeof sessions.get === 'function') {
      if (sessions.get(sessionId) !== undefined) return true
    }
    const persistence = this.ctx.get('sessionPersistence')
    if (persistence === undefined || persistence === null) return false
    try {
      const stat = await persistence.stat(sessionId)
      return stat !== undefined && stat !== null
    } catch {
      return false
    }
  }

  async capturePrefix(input: { sessionId: string; boundarySeq: number }): Promise<CapturedPrefix> {
    const sessions = this.service('sessions')
    const live: SessionLike | undefined = sessions.get(input.sessionId)
    if (live !== undefined) await sessions.flush(live)
    const { events, cwd, agentPreset } = await this.captureSource(input.sessionId)
    const boundaryEvent = events.find((event) => event.seq === input.boundarySeq)
    if (boundaryEvent === undefined) {
      throw new AdapterError('NO_COMPLETED_TURN', `boundary seq ${input.boundarySeq} is not in session "${input.sessionId}"`)
    }
    if (boundaryEvent.type !== 'turn/end') {
      throw new AdapterError('NO_COMPLETED_TURN', 'a continuation can only branch off a completed turn')
    }
    const { seed, inheritedEventCount } = buildForkSeed(events, input.boundarySeq)
    return { seedEvents: seed, inheritedEventCount, cwd, agentPreset }
  }

  async createContinuation(input: {
    seedEvents: unknown[]
    inheritedEventCount: number
    cwd: string | null
    agentPreset: string | null
    parentSessionId: string
  }): Promise<CandidateHandle> {
    const agents = this.service('agents')
    const composition = this.branchComposition(input.parentSessionId, input.agentPreset)
    const sessionId = `answer-branch-${randomUUID()}`
    const options: Record<string, unknown> = {
      sessionId,
      seed: JSON.parse(JSON.stringify(input.seedEvents)),
      inheritedEventCount: input.inheritedEventCount,
      meta: {
        ...(input.cwd === null ? {} : { cwd: input.cwd }),
        ...(composition.agentPreset === null ? {} : { agentPreset: composition.agentPreset }),
        parentSession: input.parentSessionId,
        isSeeded: true,
      },
      agentOptions: this.resolveAgentOptions(undefined),
      ...(composition.setup === undefined ? {} : { setup: composition.setup }),
    }
    await agents.create(options)
    return { branchId: sessionId, sessionId }
  }

  async cancelGeneration(runId: string): Promise<GenerationObservation> {
    const rewrite = this.rewrites.get(runId)
    if (rewrite) {
      rewrite.abort(new Error('Revision cancelled'))
      return { runId, sessionId: '', state: 'cancelled', refs: null, error: null }
    }
    const record = this.runs.get(runId)
    if (record === undefined) throw new AdapterError('RUN_NOT_FOUND', `run "${runId}" was not started`)
    record.handle.agent.cancel({ kind: 'user' })
    await record.handle.agent.whenIdle()
    const terminal: GenerationObservation = {
      runId,
      sessionId: record.sessionId,
      state: 'cancelled',
      refs: this.refsOf(record),
      error: null,
    }
    record.terminal = terminal
    return terminal
  }

  /** Release feeds and agent handles owned by this adapter (plugin unmount / probe cleanup). */
  async close(): Promise<void> {
    this.closed = true
    this.revisionPages.clear()
    for (const abort of this.rewrites.values()) abort.abort(new Error('Plugin closed'))
    for (const record of this.runs.values()) {
      if (record.off !== null) record.off()
      record.off = null
      if (record.guideDispose !== null) {
        const dispose = record.guideDispose
        record.guideDispose = null
        try {
          await dispose()
        } catch {
          // best effort: the agent scope may already be gone
        }
      }
      try {
        await record.handle.dispose()
      } catch {
        // already disposed by the owner
      }
    }
    this.runs.clear()
  }
}

export function createDshAdapter(ctx: HostContextLike): DshAdapter {
  return new DshAdapter(ctx)
}
