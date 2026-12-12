/**
 * DSH adapter contract (task 04).
 *
 * Every DSH-specific behavior lives behind this interface so the domain and
 * coordinator stay host-agnostic and unit-testable. The concrete
 * implementation (dsh-adapter.ts) targets DSH 0.2.1-rc.5 and is verified by
 * experiments/adapter-probe against a real host.
 */
import type { GuideSnapshot, HostRef } from '../domain/model.ts'

export interface AgentOptions {
  provider: string
  model: string
}

export interface HostCapabilities {
  /** Can create a candidate session from a captured prefix? */
  forkPrefix: boolean
  /** Can scope guidance to one generation and remove it afterwards? */
  scopedGuidance: boolean
  /** Can the client switch the whole conversation to another session? */
  sessionSwitch: boolean
  /** Can the host report a completed turn and its durable boundary? */
  completedTurnBoundary: boolean
  /** Machine-readable reasons for anything above that is false. */
  limitations: string[]
}

export interface CapturedBase {
  /** Inclusive closed boundary before the original question; seq -1 means empty. */
  baseRef: HostRef
  /** The turn's original input, content blocks included. */
  inputBundleRef: { content: unknown[]; attachments: string[] }
  /** Events that form the inherited prefix (including the inherited marker). */
  seedEvents: unknown[]
  inheritedEventCount: number
  /** Session working directory recorded in the source header, when present. */
  cwd: string | null
  /** Agent preset recorded in the source header or its latest selection event. */
  agentPreset: string | null
  /** Assistant message the action strip is attached to for the captured turn. */
  anchorMessageId: string | null
  /** First assistant message seq of the captured turn. */
  responseStartSeq: number | null
  /** Turn end seq of the captured turn (the fixed completion boundary). */
  responseEndSeq: number | null
}

export interface CandidatePlan {
  conversationId: string
  turnId: string
  runId: string
  base: CapturedBase
  /** Streaming clients mount this exact session before the first model request. */
  waitForDisplay?: (sessionId: string, signal: AbortSignal) => Promise<void>
  guide: GuideSnapshot | null
  agentOptions?: AgentOptions
}

export interface CandidateHandle {
  branchId: string
  sessionId: string
}

export interface GenerationRefs {
  responseStartRef: HostRef
  responseEndRef: HostRef
  /** Assistant message carrying the completed turn's action strip. */
  anchorMessageId: string | null
}

export interface GenerationObservation {
  runId: string
  sessionId: string
  /** Host-reported progress; "accepted" and "running" are not completion. */
  state: 'accepted' | 'running' | 'completed' | 'failed' | 'cancelled' | 'recovery-required'
  refs: GenerationRefs | null
  error: string | null
}

export interface CapturedPrefix {
  seedEvents: unknown[]
  inheritedEventCount: number
  cwd: string | null
  agentPreset: string | null
}

export interface DshContextAdapter {
  /** Probe the installed host before touching any session. */
  inspectCapabilities(): Promise<HostCapabilities>
  /** Capture the closed history before the original question, once per turn. */
  captureBase(input: { conversationId: string; sessionId: string; turnId: string }): Promise<CapturedBase>
  /** Create the candidate session from the captured prefix. */
  prepareCandidate(plan: CandidatePlan): Promise<CandidateHandle>
  /** Admit the original input exactly once and start the agent turn. */
  startGeneration(plan: CandidatePlan & { candidate: CandidateHandle }): Promise<GenerationObservation>
  /** Rewrite the final answer with a tool-free LLM call. The optional synchronous guard protects activation after async work. */
  rewriteCandidate(plan: CandidatePlan): Promise<{ candidate: CandidateHandle; refs: GenerationRefs; canActivate?: () => boolean }>
  leaveRevision?(runId: string, sessionId: string): void
  /** Observe progress until a terminal state; never infers completion from heartbeats. */
  observeGeneration(runId: string): AsyncIterable<GenerationObservation>
  /** Capture the fixed completed-turn boundary after the host reported completion. */
  captureCompletedTurn(runId: string): Promise<GenerationRefs>
  /** Remove this run's guidance scope (called on completion, failure and cancel). */
  finishGuidance(runId: string): Promise<void>
  /** Resolve the session an ordinary follow-up must target (branchId = sessionId). */
  resolveContinuation(input: { branchId: string }): Promise<{ sessionId: string }>
  /** Whether a physical session still exists in memory or on disk. */
  sessionExists(sessionId: string): Promise<boolean>
  /** Capture a closed prefix up to a boundary (used to branch off a completed version). */
  capturePrefix(input: { sessionId: string; boundarySeq: number }): Promise<CapturedPrefix>
  /** Create a session from a closed prefix without starting a generation. */
  createContinuation(input: {
    seedEvents: unknown[]
    inheritedEventCount: number
    cwd: string | null
    agentPreset: string | null
    parentSessionId: string
  }): Promise<CandidateHandle>
  /** Cancel one generation and report the real terminal state. */
  cancelGeneration(runId: string): Promise<GenerationObservation>
}
