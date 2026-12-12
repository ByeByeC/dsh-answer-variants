/**
 * Application service behind the HTTP routes: adoption, retry, selection,
 * cancellation and read models. It composes the coordinator (writes) and the
 * repository (reads) and never touches host sessions directly.
 */
import type { AgentOptions, CapturedBase, GenerationRefs, HostCapabilities, DshContextAdapter } from '../host/adapter.ts'
import type { Branch, GuideSnapshot, HostRef, LogicalConversation } from '../domain/model.ts'
import { DomainError } from '../domain/model.ts'
import {
  addContinuationBranch,
  addTurn,
  beginRun,
  completeRun,
  createConversation,
  markRunRunning,
  markRunSubmitted,
  recordContinuationPreference,
} from '../domain/transitions.ts'
import type { VersionRepository } from '../storage/version-repository.ts'
import type { RetryCoordinator, RetryResult } from './retry.ts'
import { projectConversation, type ConversationView } from './projection.ts'

export interface Clock {
  now(): string
}

export interface AnswerVariantsServiceDeps {
  repository: VersionRepository
  adapter: DshContextAdapter
  coordinator: RetryCoordinator
  clock?: Clock
}

export interface AdoptInput {
  conversationId: string
  sessionId: string
  turnId: string
}

export interface RetryInput {
  streamRewrite?: boolean
  conversationId: string
  sessionId: string
  turnId: string
  operationId: string
  payloadHash: string
  guide: GuideSnapshot | null
  expectedRevision: number
  expectedHeadRef: HostRef | null
  agentOptions?: AgentOptions
}

export interface RetryResponse extends RetryResult {
  view: ConversationView
}

export interface SelectInput {
  conversationId: string
  variantId: string
  expectedRevision: number
  expectedHeadRef: HostRef | null
  targetHasContinuation: boolean
}

export interface RunStatus {
  runId: string
  state: string
  variantId: string | null
  branchId: string | null
  error: string | null
  activeBranchId: string | null
  sessionId: string | null
  settling: boolean
}

const systemClock: Clock = { now: () => new Date().toISOString() }

/** Each follow-up records one hop. Follow those choices to the actual session tail. */
function continuationLeaf(conversation: LogicalConversation, variantId: string): Branch | undefined {
  const children = new Map<string, Branch[]>()
  for (const branch of Object.values(conversation.branches)) {
    if (!branch.parentVariantId) continue
    const siblings = children.get(branch.parentVariantId) ?? []
    siblings.push(branch)
    children.set(branch.parentVariantId, siblings)
  }
  const visited = new Set<string>()
  let leaf: Branch | undefined
  while (!visited.has(variantId)) {
    visited.add(variantId)
    const choices = children.get(variantId)
    if (!choices) break
    const preferred = conversation.continuationPreferences[variantId]?.lastVisitedLeafBranchId
    const next = choices.length === 1 ? choices[0] : choices.find(child => child.id === preferred)
    if (!next || !next.headVariantId) break
    leaf = next
    variantId = next.headVariantId
  }
  return leaf
}

export class AnswerVariantsService {
  private readonly repository: VersionRepository
  private readonly adapter: DshContextAdapter
  private readonly coordinator: RetryCoordinator
  private readonly clock: Clock

  constructor(deps: AnswerVariantsServiceDeps) {
    this.repository = deps.repository
    this.adapter = deps.adapter
    this.coordinator = deps.coordinator
    this.clock = deps.clock ?? systemClock
  }

  async capabilities(): Promise<HostCapabilities> {
    return this.adapter.inspectCapabilities()
  }

  /**
   * Register a conversation from an open host session, capturing the closed
   * boundary of the turn that may later be retried. Idempotent: an existing
   * conversation is returned unchanged.
   */
  async adopt(input: AdoptInput): Promise<ConversationView> {
    const base = await this.adapter.captureBase({
      conversationId: input.conversationId,
      sessionId: input.sessionId,
      turnId: input.turnId,
    })
    const existing = await this.repository.read(input.conversationId)
    if (existing === null) {
      let conversation = createConversation(input.conversationId, this.clock)
      conversation = addTurn(conversation, {
        id: input.turnId,
        conversationId: input.conversationId,
        parentVariantId: null,
        baseRef: base.baseRef,
        inputBundleRef: base.inputBundleRef,
        anchorMessageId: base.anchorMessageId,
        createdAt: this.clock.now(),
      }, this.clock)
      conversation = this.registerBaseAnswer(conversation, base, input.turnId)
      const written = await this.repository.write(conversation)
      return projectConversation(written)
    }

    // The live session may have advanced to a new question since the last adopt.
    const known =
      Object.values(existing.turns).some((turn) => turn.anchorMessageId === base.anchorMessageId) ||
      Object.values(existing.variants).some((variant) => variant.anchorMessageId === base.anchorMessageId)
    if (known) return projectConversation(existing)

    const activeBranch = existing.activeBranchId === null ? undefined : existing.branches[existing.activeBranchId]
    const parentVariantId = activeBranch?.headVariantId ?? null
    const turnId = Object.keys(existing.turns).includes(input.turnId)
      ? `${input.turnId}#${base.anchorMessageId ?? Object.keys(existing.turns).length + 1}`
      : input.turnId
    const updated = await this.repository.mutate(input.conversationId, (conversation) => {
      let next = addTurn(conversation, {
        id: turnId,
        conversationId: conversation.id,
        parentVariantId,
        baseRef: base.baseRef,
        inputBundleRef: base.inputBundleRef,
        anchorMessageId: base.anchorMessageId,
        createdAt: this.clock.now(),
      }, this.clock)
      next = this.registerBaseAnswer(next, base, turnId)
      if (parentVariantId !== null && next.activeBranchId !== null) {
        next = recordContinuationPreference(next, parentVariantId, next.activeBranchId, this.clock)
      }
      return { conversation: next, result: next }
    })
    return projectConversation(updated)
  }

  async view(conversationId: string): Promise<ConversationView> {
    const conversation = await this.repository.read(conversationId)
    if (conversation === null) throw new DomainError('NOT_FOUND', `conversation "${conversationId}" not found`)
    return projectConversation(conversation, (id) => this.coordinator.isSettling(id))
  }

  /**
   * Find the logical conversation that owns a physical session. Used by the
   * client after switching to a candidate session: the version list must stay
   * reachable no matter which branch is currently displayed.
   */
  async resolve(sessionId: string): Promise<ConversationView | null> {
    const conversation = await this.repository.findBySession(sessionId)
    return conversation && projectConversation(conversation, id => this.coordinator.isSettling(id))
  }

  /**
   * Register the answer that already exists for a captured turn as its first
   * variant. Without this the original answer would not be switchable, and the
   * first retry would look like "1/1" instead of "2/2".
   */
  private registerBaseAnswer(conversation: LogicalConversation, base: CapturedBase, turnId: string): LogicalConversation {
    const anchor = base.anchorMessageId ?? turnId
    const variantId = `base-variant-${anchor}`
    if (conversation.variants[variantId] !== undefined) return conversation
    const runId = `base-run-${anchor}`
    const branchId = `base-branch-${anchor}`
    const baseSession = base.baseRef.sessionId
    const started = beginRun(conversation, {
      runId,
      operationId: `base:${anchor}`,
      payloadHash: 'base-answer',
      turnId,
      expectedRevision: conversation.revision,
      expectedHeadRef: null,
      guideSnapshot: null,
    }, this.clock)
    let next = markRunSubmitted(started.conversation, runId, this.clock)
    next = markRunRunning(next, runId, this.clock)
    next = completeRun(next, {
      runId,
      branch: {
        id: branchId,
        sessionId: baseSession,
        parentVariantId: conversation.turns[turnId]?.parentVariantId ?? null,
        parentCheckpointRef: base.baseRef,
        headCheckpointRef: base.responseEndSeq === null ? null : { sessionId: baseSession, seq: base.responseEndSeq },
        headVariantId: variantId,
        createdAt: this.clock.now(),
      },
      variant: {
        id: variantId,
        turnId,
        branchId,
        runId,
        status: 'ready',
        responseStartRef: base.responseStartSeq === null ? null : { sessionId: baseSession, seq: base.responseStartSeq },
        responseEndRef: base.responseEndSeq === null ? null : { sessionId: baseSession, seq: base.responseEndSeq },
        anchorMessageId: base.anchorMessageId,
        createdAt: this.clock.now(),
      },
    }, this.clock)
    return { ...next, activeBranchId: branchId, revision: next.revision + 1 }
  }

  async retry(input: RetryInput): Promise<RetryResponse> {
    const result = await this.coordinator.retry(input)
    return { ...result, view: projectConversation(result.conversation) }
  }

  async rewrite(input: RetryInput): Promise<RetryResponse> {
    const result = await this.coordinator.rewrite(input)
    return { ...result, view: projectConversation(result.conversation) }
  }

  displayed(conversationId: string, runId: string, sessionId: string): boolean {
    return this.coordinator.displayed(conversationId, runId, sessionId)
  }

  leaveRevision(runId: string, sessionId: string): void {
    this.adapter.leaveRevision?.(runId, sessionId)
  }

  async select(input: SelectInput): Promise<ConversationView> {
    const current = await this.repository.read(input.conversationId)
    if (current === null) throw new DomainError('NOT_FOUND', `conversation "${input.conversationId}" not found`)
    const variant = current.variants[input.variantId]
    if (variant === undefined) throw new DomainError('NOT_FOUND', `variant "${input.variantId}" not found`)
    if (current.revision !== input.expectedRevision) {
      throw new DomainError(
        'REVISION_MISMATCH',
        `expected revision ${input.expectedRevision}, current ${current.revision}`,
      )
    }
    const child = continuationLeaf(current, variant.id)
    const targetBranchId = child?.id ?? variant.branchId
    if (current.activeBranchId === targetBranchId) return projectConversation(current)
    const targetBranch = current.branches[targetBranchId]
    if (targetBranch === undefined) throw new DomainError('NOT_FOUND', 'target branch not found')
    if (!(await this.adapter.sessionExists(targetBranch.sessionId))) {
      throw new DomainError('NOT_FOUND', `target session "${targetBranch.sessionId}" no longer exists; the version cannot be opened`)
    }
    if (child !== undefined) {
      const branched = await this.coordinator.selectBranch(input.conversationId, {
        branchId: child.id,
        expectedRevision: input.expectedRevision,
        expectedHeadRef: input.expectedHeadRef,
      })
      return projectConversation(branched)
    }
    const conversation = await this.coordinator.select(input.conversationId, {
      variantId: input.variantId,
      expectedRevision: input.expectedRevision,
      expectedHeadRef: input.expectedHeadRef,
      targetHasContinuation: false,
    })
    return projectConversation(conversation)
  }

  /**
   * P2: start a new conversation from a completed version. The new session
   * inherits history up to that version's answer boundary and becomes active.
   */
  async branch(input: { conversationId: string; variantId: string; expectedRevision: number }): Promise<ConversationView> {
    const conversation = await this.repository.read(input.conversationId)
    if (conversation === null) throw new DomainError('NOT_FOUND', `conversation "${input.conversationId}" not found`)
    if (conversation.revision !== input.expectedRevision) {
      throw new DomainError('REVISION_MISMATCH', `expected revision ${input.expectedRevision}, current ${conversation.revision}`)
    }
    const variant = conversation.variants[input.variantId]
    if (variant === undefined) throw new DomainError('NOT_FOUND', `variant "${input.variantId}" not found`)
    if (variant.status !== 'ready') throw new DomainError('VARIANT_NOT_READY', `variant "${variant.id}" is ${variant.status}`)
    if (variant.responseEndRef === null) throw new DomainError('VARIANT_NOT_READY', 'variant has no completion boundary')
    const ownerBranch = conversation.branches[variant.branchId]
    if (ownerBranch === undefined) throw new DomainError('NOT_FOUND', 'variant branch not found')
    const prefix = await this.adapter.capturePrefix({
      sessionId: ownerBranch.sessionId,
      boundarySeq: variant.responseEndRef.seq,
    })
    const created = await this.adapter.createContinuation({
      seedEvents: prefix.seedEvents,
      inheritedEventCount: prefix.inheritedEventCount,
      cwd: prefix.cwd,
      agentPreset: prefix.agentPreset,
      parentSessionId: ownerBranch.sessionId,
    })
    return this.repository.mutate(input.conversationId, (current) => {
      let next = addContinuationBranch(current, {
        branchId: created.branchId,
        sessionId: created.sessionId,
        parentVariantId: variant.id,
        checkpointRef: variant.responseEndRef as { sessionId: string; seq: number },
      }, this.clock)
      next = recordContinuationPreference(next, variant.id, created.branchId, this.clock)
      return { conversation: next, result: projectConversation(next) }
    })
  }

  async cancel(input: { conversationId: string; runId: string }): Promise<ConversationView> {
    const result = await this.coordinator.cancel(input.conversationId, input.runId)
    return projectConversation(result.conversation)
  }

  async status(input: { conversationId: string; runId: string }): Promise<RunStatus> {
    const conversation: LogicalConversation | null = await this.repository.read(input.conversationId)
    if (conversation === null) throw new DomainError('NOT_FOUND', `conversation "${input.conversationId}" not found`)
    const run = conversation.runs[input.runId]
    if (run === undefined) throw new DomainError('NOT_FOUND', `run "${input.runId}" not found`)
    return {
      runId: run.id,
      state: run.state,
      variantId: run.variantId,
      branchId: run.branchId,
      error: run.error,
      activeBranchId: conversation.activeBranchId,
      sessionId: run.candidateSessionId ?? null,
      settling: run.state === 'READY' && this.coordinator.isSettling(run.id),
    }
  }
}

export type { GenerationRefs }
