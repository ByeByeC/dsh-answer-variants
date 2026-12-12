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
export const SCHEMA_VERSION = 1;
export const RUN_STATES = [
    'PREPARING',
    'SUBMITTED',
    'RUNNING',
    'READY',
    'FAILED',
    'CANCELLED',
    'RECOVERY_REQUIRED',
];
export const VARIANT_STATUSES = ['running', 'ready', 'failed', 'cancelled'];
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
];
export class DomainError extends Error {
    code;
    constructor(code, message) {
        super(message);
        this.name = 'DomainError';
        this.code = code;
    }
}
export function emptyConversation(id, now) {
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
    };
}
export function findRunByOperation(conversation, operationId) {
    return Object.values(conversation.runs).find((run) => run.operationId === operationId);
}
export function findVariant(conversation, variantId) {
    return conversation.variants[variantId];
}
export function findBranch(conversation, branchId) {
    return branchId === null ? undefined : conversation.branches[branchId];
}
export function activeBranch(conversation) {
    return findBranch(conversation, conversation.activeBranchId);
}
export function variantsForTurn(conversation, turnId) {
    return Object.values(conversation.variants)
        .filter((variant) => variant.turnId === turnId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
}
export function readyVariantsForTurn(conversation, turnId) {
    return variantsForTurn(conversation, turnId).filter((variant) => variant.status === 'ready');
}
/** The chosen variant for a turn is derived from the active path; never stored separately. */
export function selectedVariantForTurn(conversation, turnId) {
    const branch = activeBranch(conversation);
    if (branch === undefined || branch.headVariantId === null)
        return null;
    const variant = conversation.variants[branch.headVariantId];
    if (variant === undefined || variant.turnId !== turnId)
        return null;
    return variant;
}
export function terminalRunState(state) {
    return state === 'READY' || state === 'FAILED' || state === 'CANCELLED';
}
