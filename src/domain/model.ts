/**
 * Domain model for answer variants.
 *
 * Invariants this model is built around:
 *  - exactly one authoritative active branch per logical conversation;
 *  - "candidate is ready" and "candidate is selected" are different facts;
 *  - revisions guard context changes (select / input admitted / path advanced),
 *    while storeRevision guards file updates; the two are never mixed.
 *
 * All ids are opaque strings supplied by the coordinator; this module never
 * reads clocks or the filesystem so it stays deterministic and testable.
 */

export const SCHEMA_VERSION = 1
export const RUN_STATES = [
  'PREPARING',
  'SUBMITTED',
  'RUNNING',
  'READY',
  'FAILED',
  'CANCELLED',
  'RECOVERY_REQUIRED',
] as const
export type RunState = (typeof RUN_STATES)[number]

export const VARIANT_STATUSES = ['running', 'ready', 'failed', 'cancelled'] as const
export type VariantStatus = (typeof VARIANT_STATUSES)[number]

export const ERROR_CODES = [
  'NOT_FOUND',
  'CONFLICT',
  'OPERATION_CONFLICT',
  'REVISION_MISMATCH',
  'STALE_HEAD',
  'VARIANT_NOT_READY',
  'VARIANT_RUNNING',
  'HAS_CONTINUATION',
  'RUN_NOT_TERMINAL',
  'RECOVERY_REQUIRED',
  'INVALID_STATE',
] as const
export type ErrorCode = (typeof ERROR_CODES)[number]

export class DomainError extends Error {
  readonly code: ErrorCode

  constructor(code: ErrorCode, message: string) {
    super(message)
    this.name = 'DomainError'
    this.code = code
  }
}

/** Durable, opaque reference to a host session boundary or checkpoint. */
export interface HostRef {
  sessionId: string
  seq: number
}

export interface InputBundleRef {
  /** Original user content blocks; never only the concatenated text. */
  content: unknown[]
  /** Attachment references carried by the original input. */
  attachments: string[]
}

export interface LogicalTurn {
  id: string
  conversationId: string
  /** Variant whose completion introduced the follow-up question, if any. */
  parentVariantId: string | null
  /** Closed history before the original question (and before any guide). */
  baseRef: HostRef
  inputBundleRef: InputBundleRef
  /** Assistant message that carries the action strip for this turn, when known. */
  anchorMessageId?: string | null
  createdAt: string
}

export interface Branch {
  id: string
  /** Physical DSH session id backing this branch. */
  sessionId: string
  /** Boundary this branch was forked from (null for the conversation root). */
  parentCheckpointRef: HostRef | null
  /** Variant this branch continues from (its turn's parent variant). */
  parentVariantId?: string | null
  /** Fixed boundary captured when the branch's latest variant completed. */
  headCheckpointRef: HostRef | null
  headVariantId: string | null
  createdAt: string
}

export interface Variant {
  id: string
  turnId: string
  branchId: string
  runId: string
  status: VariantStatus
  /** First event of this answer inside the branch session. */
  responseStartRef: HostRef | null
  /** Last event of the completed turn inside the branch session. */
  responseEndRef: HostRef | null
  /** Assistant message that carries this variant's action strip in its branch. */
  anchorMessageId?: string | null
  createdAt: string
}

export interface GuideSnapshot {
  presetName?: string
  presetId: string | null
  presetVersion: number | null
  instruction: string
}

export interface RetryRun {
  /** Missing on older stores, which contain only retry runs. */
  kind?: 'retry' | 'rewrite'
  id: string
  operationId: string
  payloadHash: string
  turnId: string
  expectedRevision: number
  expectedHeadRef: HostRef | null
  guideSnapshot: GuideSnapshot | null
  state: RunState
  variantId: string | null
  /** Physical session of an in-flight rerun, before it has a published branch. */
  candidateSessionId?: string
  branchId: string | null
  error: string | null
  createdAt: string
  updatedAt: string
}

export interface GuidePreset {
  id: string
  version: number
  name: string
  instruction: string
}

export interface ContinuationPreference {
  variantId: string
  lastVisitedLeafBranchId: string
}

export interface LogicalConversation {
  id: string
  schemaVersion: number
  /** Authoritative selection: the branch the next ordinary request uses. */
  activeBranchId: string | null
  /** Context revision: changes on select, admitted input, active path advance. */
  revision: number
  /** File update revision: changes on every persisted write. */
  storeRevision: number
  turns: Record<string, LogicalTurn>
  branches: Record<string, Branch>
  variants: Record<string, Variant>
  runs: Record<string, RetryRun>
  guidePresets: GuidePreset[]
  continuationPreferences: Record<string, ContinuationPreference>
  updatedAt: string
}

export function emptyConversation(id: string, now: string): LogicalConversation {
  return {
    id,
    schemaVersion: SCHEMA_VERSION,
    activeBranchId: null,
    revision: 0,
    storeRevision: 0,
    turns: {},
    branches: {},
    variants: {},
    runs: {},
    guidePresets: [],
    continuationPreferences: {},
    updatedAt: now,
  }
}

export function findRunByOperation(conversation: LogicalConversation, operationId: string): RetryRun | undefined {
  return Object.values(conversation.runs).find((run) => run.operationId === operationId)
}

export function findVariant(conversation: LogicalConversation, variantId: string): Variant | undefined {
  return conversation.variants[variantId]
}

export function findBranch(conversation: LogicalConversation, branchId: string | null): Branch | undefined {
  return branchId === null ? undefined : conversation.branches[branchId]
}

export function activeBranch(conversation: LogicalConversation): Branch | undefined {
  return findBranch(conversation, conversation.activeBranchId)
}

export function variantsForTurn(conversation: LogicalConversation, turnId: string): Variant[] {
  return Object.values(conversation.variants)
    .filter((variant) => variant.turnId === turnId)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
}

export function readyVariantsForTurn(conversation: LogicalConversation, turnId: string): Variant[] {
  return variantsForTurn(conversation, turnId).filter((variant) => variant.status === 'ready')
}

/** The chosen variant for a turn is derived from the active path; never stored separately. */
export function selectedVariantForTurn(conversation: LogicalConversation, turnId: string): Variant | null {
  const branch = activeBranch(conversation)
  if (branch === undefined || branch.headVariantId === null) return null
  const variant = conversation.variants[branch.headVariantId]
  if (variant === undefined || variant.turnId !== turnId) return null
  return variant
}

export function terminalRunState(state: RunState): boolean {
  return state === 'READY' || state === 'FAILED' || state === 'CANCELLED'
}
