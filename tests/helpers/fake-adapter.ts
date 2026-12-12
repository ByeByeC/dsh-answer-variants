import type {
  CandidateHandle,
  CandidatePlan,
  CapturedBase,
  DshContextAdapter,
  GenerationObservation,
  GenerationRefs,
  HostCapabilities,
} from '../../src/host/adapter.ts'

/** Scriptable adapter used by coordinator/service/projection tests. */
export class FakeAdapter implements DshContextAdapter {
  calls: string[] = []
  script: GenerationObservation['state'][] = ['accepted', 'running', 'completed']
  failure: string | null = null
  captureError: Error | null = null
  baseRefSeq = 17
  responseStartSeq = 5
  responseEndSeq = 9
  candidateEndSeq = 9
  anchorMessageId: string | null = 'assistant-anchor-1'
  private counter = 0
  private continuationCount = 0
  failAfterCancel = false
  private cancelSignal: (() => void) | null = null
  existingSessions = true
  lastRefs: GenerationRefs | null = null

  async inspectCapabilities(): Promise<HostCapabilities> {
    return { forkPrefix: true, scopedGuidance: true, sessionSwitch: false, completedTurnBoundary: true, limitations: [] }
  }

  async captureBase(input = { sessionId: 'source-1' }): Promise<CapturedBase> {
    this.calls.push('captureBase')
    if (this.captureError !== null) throw this.captureError
    return {
      baseRef: { sessionId: input.sessionId, seq: this.baseRefSeq },
      inputBundleRef: { content: [[{ type: 'text', text: 'Q1' }]], attachments: [] },
      seedEvents: [{ seq: 0, type: 'session/end-seed', data: { inherited: true } }],
      inheritedEventCount: 18,
      cwd: '/tmp/work',
      agentPreset: 'standard',
      anchorMessageId: this.anchorMessageId,
      responseStartSeq: this.responseStartSeq,
      responseEndSeq: this.responseEndSeq,
    }
  }

  async prepareCandidate(): Promise<CandidateHandle> {
    this.calls.push('prepareCandidate')
    this.counter += 1
    const id = `candidate-${this.counter}`
    return { branchId: id, sessionId: id }
  }

  async startGeneration(plan: CandidatePlan & { candidate: CandidateHandle }): Promise<GenerationObservation> {
    this.calls.push('startGeneration')
    this.lastRefs = {
      responseStartRef: { sessionId: plan.candidate.sessionId, seq: this.responseStartSeq },
      responseEndRef: { sessionId: plan.candidate.sessionId, seq: this.candidateEndSeq },
      anchorMessageId: 'candidate-anchor-' + this.counter,
    }
    return { runId: plan.runId, sessionId: plan.candidate.sessionId, state: 'accepted', refs: null, error: null }
  }

  async *observeGeneration(runId: string): AsyncIterable<GenerationObservation> {
    this.calls.push('observeGeneration')
    if (this.failAfterCancel) {
      await new Promise<void>((resolve) => { this.cancelSignal = resolve })
      yield { runId, sessionId: 'candidate-x', state: 'failed' as never, refs: null, error: 'cancelled' } as never
      return
    }
    for (const state of this.script) {
      yield {
        runId,
        sessionId: 'candidate-x',
        state,
        refs: state === 'completed' ? this.lastRefs : null,
        error: state === 'failed' ? (this.failure ?? 'generation failed') : null,
      }
    }
  }

  async captureCompletedTurn(): Promise<GenerationRefs> {
    this.calls.push('captureCompletedTurn')
    if (this.lastRefs === null) throw new Error('no refs')
    return this.lastRefs
  }

  async finishGuidance(): Promise<void> {
    this.calls.push('finishGuidance')
  }

  async rewriteCandidate(_plan: CandidatePlan): Promise<{ candidate: CandidateHandle; refs: GenerationRefs }> {
    this.calls.push('rewriteCandidate')
    const sessionId = 'rewritten-1'
    return { candidate: { branchId: sessionId, sessionId }, refs: {
      responseStartRef: { sessionId, seq: 5 }, responseEndRef: { sessionId, seq: 9 }, anchorMessageId: 'rewritten-answer',
    } }
  }

  async resolveContinuation(input: { branchId: string }): Promise<{ sessionId: string }> {
    return { sessionId: input.branchId }
  }

  async sessionExists(): Promise<boolean> {
    return this.existingSessions
  }

  async capturePrefix(): Promise<{ seedEvents: unknown[]; inheritedEventCount: number; cwd: string | null; agentPreset: string | null }> {
    this.calls.push('capturePrefix')
    return {
      seedEvents: [{ seq: 0, type: 'session/end-seed', data: { inherited: true } }],
      inheritedEventCount: 18,
      cwd: '/tmp/work',
      agentPreset: 'standard',
    }
  }

  async createContinuation(): Promise<CandidateHandle> {
    this.calls.push('createContinuation')
    this.continuationCount += 1
    const id = `continuation-${this.continuationCount}`
    return { branchId: id, sessionId: id }
  }

  async cancelGeneration(runId: string): Promise<GenerationObservation> {
    this.calls.push('cancelGeneration')
    if (this.cancelSignal !== null) { this.cancelSignal(); this.cancelSignal = null }
    return { runId, sessionId: 'candidate-x', state: 'cancelled', refs: null, error: null }
  }
}
