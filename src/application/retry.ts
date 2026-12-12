/**
 * Retry coordination (task 05).
 *
 * Owns the ordered steps a retry needs and the guarantees the plan requires:
 *  - one generation per logical conversation at a time (in-process serial queue);
 *  - operationId idempotency (a retried network call never creates a second candidate);
 *  - guidance cleanup on every terminal path;
 *  - completion and activation are separate: activation uses the domain CAS and
 *    never overwrites a newer user choice;
 *  - failures keep the previous active answer and are recorded on the run.
 *
 * The coordinator writes through VersionRepository.mutate so every step is a
 * locked read-modify-write with storeRevision CAS.
 */
import type { AgentOptions, CapturedBase, CandidatePlan, DshContextAdapter, GenerationObservation, GenerationRefs } from '../host/adapter.ts'
import type { GuideSnapshot, HostRef, LogicalConversation, RetryRun } from '../domain/model.ts'
import { DomainError, terminalRunState } from '../domain/model.ts'
import {
  activateIfCurrent,
  beginRun,
  cancelRun,
  completeRun,
  failRun,
  markRunRecoveryRequired,
  markRunRunning,
  markRunSubmitted,
  sameRef,
  selectBranch,
  selectVariant,
} from '../domain/transitions.ts'
import type { VersionRepository } from '../storage/version-repository.ts'

export interface Clock {
  now(): string
}

export interface RetryCoordinatorDeps {
  repository: VersionRepository
  adapter: DshContextAdapter
  clock?: Clock
}

export interface RetryRequest {
  conversationId: string
  /** Open source session whose last completed turn is retried. */
  sessionId: string
  streamRewrite?: boolean
  turnId: string
  operationId: string
  payloadHash: string
  guide: GuideSnapshot | null
  expectedRevision: number
  expectedHeadRef: HostRef | null
  agentOptions?: AgentOptions
}

export interface RetryResult {
  runId: string
  variantId: string | null
  branchId: string | null
  state: RetryRun['state']
  activated: boolean
  deduplicated: boolean
  conversation: LogicalConversation
}

const systemClock: Clock = { now: () => new Date().toISOString() }

export class RetryCoordinator {
  private readonly cancelledRuns = new Set<string>()
  private readonly ownedRuns = new Set<string>()
  private readonly displays = new Map<string, { conversationId: string; sessionId: string; ready: () => void }>()
  private readonly repository: VersionRepository
  private readonly adapter: DshContextAdapter
  private readonly clock: Clock
  private readonly queues = new Map<string, Promise<unknown>>()

  constructor(deps: RetryCoordinatorDeps) {
    this.repository = deps.repository
    this.adapter = deps.adapter
    this.clock = deps.clock ?? systemClock
  }

  /** A published answer may still be waiting for its guarded activation. */
  isSettling(runId: string): boolean {
    return this.ownedRuns.has(runId)
  }

  /** Serialize operations per logical conversation; retries never interleave. */
  private serial<T>(conversationId: string, work: () => Promise<T>): Promise<T> {
    const previous = this.queues.get(conversationId) ?? Promise.resolve()
    const next = previous.then(work, work)
    this.queues.set(conversationId, next.catch(() => undefined))
    return next
  }

  private async transition(
    conversationId: string,
    runId: string,
    apply: (conversation: LogicalConversation, runId: string) => LogicalConversation,
  ): Promise<void> {
    await this.repository.mutate(conversationId, (conversation) => ({
      conversation: apply(conversation, runId),
      result: null,
    }))
  }

  async retry(request: RetryRequest): Promise<RetryResult> {
    return this.serial(request.conversationId, () => this.retryInner(request))
  }

  async rewrite(request: RetryRequest): Promise<RetryResult> {
    return this.serial(request.conversationId, () => this.retryInner({ ...request, payloadHash: `rewrite:${request.payloadHash}` }, true))
  }

  displayed(conversationId: string, runId: string, sessionId: string): boolean {
    const pending = this.displays.get(runId)
    if (!pending || pending.conversationId !== conversationId || pending.sessionId !== sessionId) return false
    pending.ready()
    return true
  }

  private async waitForDisplay(conversationId: string, runId: string, sessionId: string, signal: AbortSignal): Promise<void> {
    let ready!: () => void
    const mounted = new Promise<void>(resolve => { ready = resolve })
    this.displays.set(runId, { conversationId, sessionId, ready })
    try {
      await this.transition(conversationId, runId, (c, id) => markRunSubmitted(c, id, this.clock, sessionId))
      const gate = AbortSignal.any([signal, AbortSignal.timeout(15_000)])
      gate.throwIfAborted()
      gate.addEventListener('abort', ready, { once: true })
      await mounted
      gate.removeEventListener('abort', ready)
      signal.throwIfAborted()
      if (gate.aborted) throw new DomainError('STALE_HEAD', '新版会话未打开，已保留原回复')
      await this.transition(conversationId, runId, (c, id) => markRunRunning(c, id, this.clock))
    } finally {
      this.displays.delete(runId)
    }
  }

  private async retryInner(request: RetryRequest, rewrite = false): Promise<RetryResult> {
    const begun = await this.repository.mutate(request.conversationId, (conversation) => {
      const result = beginRun(conversation, {
        kind: rewrite ? 'rewrite' : 'retry',
        runId: `run-${request.operationId}`,
        operationId: request.operationId,
        payloadHash: request.payloadHash,
        turnId: request.turnId,
        expectedRevision: request.expectedRevision,
        expectedHeadRef: request.expectedHeadRef,
        guideSnapshot: request.guide,
      }, this.clock)
      return { conversation: result.conversation, result: { run: result.run, deduplicated: result.deduplicated } }
    })

    if (begun.deduplicated) {
      const conversation = (await this.repository.read(request.conversationId)) as LogicalConversation
      const run = conversation.runs[begun.run.id]
      return {
        runId: run.id,
        variantId: run.variantId,
        branchId: run.branchId,
        state: run.state,
        activated: false,
        deduplicated: true,
        conversation,
      }
    }

    const runId = begun.run.id
    this.ownedRuns.add(runId)
    let base: CapturedBase | null = null
    try {
      base = await this.adapter.captureBase({
        conversationId: request.conversationId,
        sessionId: request.sessionId,
        turnId: request.turnId,
      })
      // The live session must still end at the turn this request was prepared for;
      // otherwise a stale UI would retry the wrong question.
      const registered = await this.repository.read(request.conversationId)
      const registeredTurn = registered?.turns[request.turnId]
      if (registered === null || registeredTurn === undefined) {
        throw new DomainError('NOT_FOUND', `turn "${request.turnId}" is not registered`)
      }
      // Repeated prompts can have identical content. Match the selected answer
      // in its physical session before starting a model call or replaying tools.
      const branch = registered.activeBranchId === null ? null : registered.branches[registered.activeBranchId]
      const head = branch?.headVariantId ? registered.variants[branch.headVariantId] : null
      // A seeded continuation keeps the parent's checkpoint, but has its own session id.
      const sameAnswer = branch === null
        ? sameRef(registeredTurn.baseRef, base.baseRef) && registeredTurn.anchorMessageId === base.anchorMessageId
        : branch.sessionId === request.sessionId && head?.turnId === request.turnId &&
          head.anchorMessageId === base.anchorMessageId && head.responseEndRef?.seq === base.responseEndSeq
      if (!sameAnswer || !base.anchorMessageId || base.baseRef.sessionId !== request.sessionId ||
          registered.revision !== request.expectedRevision ||
          !sameRef(branch?.headCheckpointRef ?? null, request.expectedHeadRef ?? null) ||
          JSON.stringify(registeredTurn.inputBundleRef.content) !== JSON.stringify(base.inputBundleRef.content)) {
        throw new DomainError('STALE_HEAD', 'the session moved past the registered turn; refresh and retry')
      }
      const plan: CandidatePlan = {
        conversationId: request.conversationId,
        turnId: request.turnId,
        runId,
        base,
        guide: request.guide,
        ...(request.agentOptions === undefined ? {} : { agentOptions: request.agentOptions }),
      }
      const earlyCancel = await this.cancelledResult(request.conversationId, runId)
      if (earlyCancel) return earlyCancel
      if (rewrite) {
        if (request.streamRewrite) {
          plan.waitForDisplay = (sessionId, signal) => this.waitForDisplay(request.conversationId, runId, sessionId, signal)
        } else {
          await this.transition(request.conversationId, runId, (conversation, id) => markRunSubmitted(conversation, id, this.clock))
          await this.transition(request.conversationId, runId, (conversation, id) => markRunRunning(conversation, id, this.clock))
        }
        const beforeCall = await this.cancelledResult(request.conversationId, runId)
        if (beforeCall) return beforeCall
        if (this.cancelledRuns.has(runId)) return (await this.cancelledResult(request.conversationId, runId))!
        const { candidate, refs, canActivate } = await this.adapter.rewriteCandidate(plan)
        const cancelled = await this.cancelledResult(request.conversationId, runId)
        if (cancelled) return cancelled
        return await this.completeCandidate(request, runId, candidate, base, refs, canActivate)
      }
      const candidate = await this.adapter.prepareCandidate(plan)
      const cancelled = await this.cancelledResult(request.conversationId, runId)
      if (cancelled) { await this.adapter.finishGuidance(runId); return cancelled }
      await this.transition(request.conversationId, runId, (conversation, id) => markRunSubmitted(conversation, id, this.clock, candidate.sessionId))
      const beforeStart = await this.cancelledResult(request.conversationId, runId)
      if (beforeStart) { await this.adapter.finishGuidance(runId); return beforeStart }
      await this.adapter.startGeneration({ ...plan, candidate })
      await this.transition(request.conversationId, runId, (conversation, id) => markRunRunning(conversation, id, this.clock))

      let terminal: GenerationObservation | null = null
      for await (const observation of this.adapter.observeGeneration(runId)) {
        terminal = observation
      }
      await this.adapter.finishGuidance(runId)

      if (terminal === null) {
        throw new DomainError('INVALID_STATE', 'generation produced no observation')
      }
      if (terminal.state === 'completed') {
        const refs = terminal.refs ?? (await this.adapter.captureCompletedTurn(runId))
        return await this.completeCandidate(request, runId, candidate, base, refs)
      }
      const error = terminal.error ?? terminal.state
      await this.failIfLive(request.conversationId, runId, error)
      return await this.resultOf(request.conversationId, runId, false, false)
    } catch (error) {
      await this.adapter.finishGuidance(runId).catch(() => undefined)
      const message = error instanceof Error ? error.message : String(error)
      await this.failIfLive(request.conversationId, runId, message)
      const cancelled = await this.cancelledResult(request.conversationId, runId)
      if (cancelled) return cancelled
      throw error
    } finally {
      this.ownedRuns.delete(runId)
      this.cancelledRuns.delete(runId)
    }
  }

  private async cancelledResult(conversationId: string, runId: string): Promise<RetryResult | null> {
    const current = await this.repository.read(conversationId)
    if (current?.runs[runId]?.state === 'CANCELLED') return this.resultOf(conversationId, runId, false, false)
    if (!this.cancelledRuns.has(runId)) return null
    await this.failIfLive(conversationId, runId, 'cancelled')
    return this.resultOf(conversationId, runId, false, false)
  }

  private async completeCandidate(
    request: RetryRequest,
    runId: string,
    candidate: { branchId: string; sessionId: string },
    base: CapturedBase,
    refs: GenerationRefs,
    canActivate?: () => boolean,
  ): Promise<RetryResult> {
    const variantId = `variant-${runId}`
    const before = await this.repository.read(request.conversationId)
    const parentVariantId = before?.turns[request.turnId]?.parentVariantId ?? null
    const at = this.clock.now()
    await this.repository.mutate(request.conversationId, (conversation) => ({
      conversation: completeRun(conversation, {
        runId,
        branch: {
          id: candidate.branchId,
          sessionId: candidate.sessionId,
          parentVariantId,
          parentCheckpointRef: base.baseRef,
          headCheckpointRef: refs.responseEndRef,
          headVariantId: variantId,
          createdAt: at,
        },
        variant: {
          id: variantId,
          turnId: request.turnId,
          branchId: candidate.branchId,
          runId,
          status: 'ready',
          responseStartRef: refs.responseStartRef,
          responseEndRef: refs.responseEndRef,
          anchorMessageId: refs.anchorMessageId,
          createdAt: at,
        },
      }, this.clock),
      result: null,
    }))

    const activated = await this.repository.mutate(request.conversationId, (conversation) => {
      // Check the live source at the activation boundary, after all asynchronous branch creation.
      if (canActivate && !canActivate()) return { conversation, result: false }
      const result = activateIfCurrent(conversation, runId, this.clock)
      return { conversation: result.conversation, result: result.activated }
    })
    return this.resultOf(request.conversationId, runId, activated, false)
  }

  private async resultOf(
    conversationId: string,
    runId: string,
    activated: boolean,
    deduplicated: boolean,
  ): Promise<RetryResult> {
    const conversation = (await this.repository.read(conversationId)) as LogicalConversation
    const run = conversation.runs[runId]
    if (run === undefined) throw new DomainError('NOT_FOUND', `run "${runId}" disappeared`)
    return {
      runId,
      variantId: run.variantId,
      branchId: run.branchId,
      state: run.state,
      activated,
      deduplicated,
      conversation,
    }
  }

  private async failIfLive(conversationId: string, runId: string, message: string): Promise<void> {
    const conversation = await this.repository.read(conversationId)
    const run = conversation?.runs[runId]
    if (conversation === null || run === undefined || terminalRunState(run.state)) return
    if (this.cancelledRuns.has(runId)) {
      if (!this.ownedRuns.has(runId)) this.cancelledRuns.delete(runId)
      await this.transition(conversationId, runId, (current, id) => cancelRun(current, id, this.clock))
      return
    }
    await this.transition(conversationId, runId, (current, id) => failRun(current, id, message, this.clock))
  }

  /**
   * Cancel one live generation and record the terminal run state.
   * Cancellation intentionally bypasses the serial queue: queueing it behind the
   * running retry would make "stop" wait for the very generation it interrupts.
   */
  async cancel(conversationId: string, runId: string): Promise<RetryResult> {
    // The abort may surface as a generation failure before the explicit cancel
    // transition runs; remember the intent so the run still settles CANCELLED.
    this.cancelledRuns.add(runId)
    try {
      try { await this.adapter.cancelGeneration(runId) } catch (error) {
        // A run is cancellable as soon as it is recorded, before the adapter owns a handle.
        if ((error as { code?: string })?.code !== 'RUN_NOT_FOUND') throw error
      }
      // The owning retry settles through failIfLive and consumes the intent. Wait
      // for that instead of racing it for the writer lock.
      for (let attempt = 0; attempt < 120; attempt += 1) {
        const conversation = await this.repository.read(conversationId)
        const run = conversation?.runs[runId]
        if (conversation === null || run === undefined || terminalRunState(run.state)) break
        try {
          await this.transition(conversationId, runId, (current, id) => cancelRun(current, id, this.clock))
          break
        } catch (error) {
          if (!(error instanceof DomainError) || error.code !== 'CONFLICT') throw error
          await new Promise((resolve) => setTimeout(resolve, 25))
        }
      }
    } finally {
      if (!this.ownedRuns.has(runId)) this.cancelledRuns.delete(runId)
    }
    return this.resultOf(conversationId, runId, false, false)
  }

  /** Switch the active branch with CAS; P1 rejects targets that already have later turns. */
  async select(
    conversationId: string,
    input: { variantId: string; expectedRevision: number; expectedHeadRef: HostRef | null; targetHasContinuation: boolean },
  ): Promise<LogicalConversation> {
    return this.serial(conversationId, async () => {
      return this.repository.mutate(conversationId, (conversation) => {
        const next = selectVariant(conversation, input, this.clock)
        return { conversation: next, result: next }
      })
    })
  }

  /** Activate one existing branch with CAS (continuation-leaf restore). */
  async selectBranch(
    conversationId: string,
    input: { branchId: string; expectedRevision: number; expectedHeadRef: HostRef | null },
  ): Promise<LogicalConversation> {
    return this.serial(conversationId, async () => {
      return this.repository.mutate(conversationId, (conversation) => {
        const next = selectBranch(conversation, input, this.clock)
        return { conversation: next, result: next }
      })
    })
  }

  /**
   * Startup recovery: any run that is not terminal cannot be observed after a
   * restart, so it must stop pretending to be live. The previous active answer
   * stays selected; automation must not resubmit.
   */
  async recover(conversationId: string, snapshot?: LogicalConversation): Promise<string[]> {
    const source = snapshot ?? await this.repository.read(conversationId)
    if (!source) return []
    const pending = new Set(Object.values(source.runs)
      .filter(run => !terminalRunState(run.state) && run.state !== 'RECOVERY_REQUIRED' && !this.ownedRuns.has(run.id))
      .map(run => run.id))
    if (!pending.size) return []
    return this.serial(conversationId, async () => {
      const marked: string[] = []
      await this.repository.mutate(conversationId, (conversation) => {
        let next = conversation
        for (const run of Object.values(conversation.runs)) {
          if (!pending.has(run.id) || terminalRunState(run.state) || run.state === 'RECOVERY_REQUIRED') continue
          next = markRunRecoveryRequired(next, run.id, 'host restarted while the run was live', this.clock)
          marked.push(run.id)
        }
        return { conversation: marked.length ? next : null, result: marked }
      })
      return marked
    })
  }
}
