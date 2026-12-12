/**
 * Pure state transitions for answer variants.
 *
 * Every function returns a new LogicalConversation (or the same object for an
 * idempotent no-op) and never performs I/O. The coordinator composes these with
 * the repository, which owns storeRevision and atomic file writes.
 */
import { DomainError, SCHEMA_VERSION, emptyConversation, findRunByOperation, terminalRunState, } from "./model.js";
const SYSTEM_CLOCK = { now: () => new Date().toISOString() };
export function createConversation(id, clock = SYSTEM_CLOCK) {
    return emptyConversation(id, clock.now());
}
export function sameRef(left, right) {
    if (left === null || right === null)
        return left === right;
    return left.sessionId === right.sessionId && left.seq === right.seq;
}
function touch(conversation, at) {
    return { ...conversation, updatedAt: at };
}
export function addTurn(conversation, turn, clock = SYSTEM_CLOCK) {
    if (conversation.turns[turn.id] !== undefined) {
        throw new DomainError('INVALID_STATE', `turn "${turn.id}" already exists`);
    }
    if (turn.conversationId !== conversation.id) {
        throw new DomainError('INVALID_STATE', 'turn belongs to another conversation');
    }
    return touch({ ...conversation, turns: { ...conversation.turns, [turn.id]: turn } }, clock.now());
}
const ALLOWED_TRANSITIONS = {
    PREPARING: ['SUBMITTED', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED'],
    SUBMITTED: ['RUNNING', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED'],
    RUNNING: ['READY', 'FAILED', 'CANCELLED', 'RECOVERY_REQUIRED'],
    RECOVERY_REQUIRED: ['READY', 'FAILED', 'CANCELLED'],
    READY: [],
    FAILED: [],
    CANCELLED: [],
};
function transitionRun(conversation, runId, next, clock) {
    const run = conversation.runs[runId];
    if (run === undefined)
        throw new DomainError('NOT_FOUND', `run "${runId}" not found`);
    if (!ALLOWED_TRANSITIONS[run.state].includes(next)) {
        throw new DomainError('INVALID_STATE', `run "${runId}" cannot move ${run.state} -> ${next}`);
    }
    const updated = { ...run, state: next, updatedAt: clock.now() };
    return {
        conversation: touch({ ...conversation, runs: { ...conversation.runs, [runId]: updated } }, clock.now()),
        run: updated,
    };
}
/**
 * Register a retry operation before any host session is created.
 * Same operationId + same payload returns the original run; different payload
 * is a conflict (the client must allocate a new operationId for a new intent).
 */
export function beginRun(conversation, input, clock = SYSTEM_CLOCK) {
    if (conversation.turns[input.turnId] === undefined) {
        throw new DomainError('NOT_FOUND', `turn "${input.turnId}" not found`);
    }
    const existing = findRunByOperation(conversation, input.operationId);
    if (existing !== undefined) {
        if (existing.payloadHash !== input.payloadHash) {
            throw new DomainError('OPERATION_CONFLICT', 'operationId reused with different parameters');
        }
        return { conversation, run: existing, deduplicated: true };
    }
    if (conversation.revision !== input.expectedRevision) {
        throw new DomainError('REVISION_MISMATCH', `expected revision ${input.expectedRevision}, current ${conversation.revision}`);
    }
    const at = clock.now();
    const run = {
        kind: input.kind ?? 'retry',
        id: input.runId,
        operationId: input.operationId,
        payloadHash: input.payloadHash,
        turnId: input.turnId,
        expectedRevision: input.expectedRevision,
        expectedHeadRef: input.expectedHeadRef,
        guideSnapshot: input.guideSnapshot,
        state: 'PREPARING',
        variantId: null,
        branchId: null,
        error: null,
        createdAt: at,
        updatedAt: at,
    };
    return {
        conversation: touch({ ...conversation, runs: { ...conversation.runs, [run.id]: run } }, at),
        run,
        deduplicated: false,
    };
}
export function markRunSubmitted(conversation, runId, clock = SYSTEM_CLOCK, candidateSessionId) {
    const { conversation: next, run } = transitionRun(conversation, runId, 'SUBMITTED', clock);
    if (candidateSessionId === undefined)
        return next;
    return { ...next, runs: { ...next.runs, [runId]: { ...run, candidateSessionId } } };
}
export function markRunRunning(conversation, runId, clock = SYSTEM_CLOCK) {
    return transitionRun(conversation, runId, 'RUNNING', clock).conversation;
}
export function markRunRecoveryRequired(conversation, runId, reason, clock = SYSTEM_CLOCK) {
    const result = transitionRun(conversation, runId, 'RECOVERY_REQUIRED', clock);
    const run = result.run;
    return touch({
        ...result.conversation,
        runs: {
            ...result.conversation.runs,
            [runId]: { ...run, error: reason, updatedAt: clock.now() },
        },
    }, clock.now());
}
export function failRun(conversation, runId, error, clock = SYSTEM_CLOCK) {
    const result = transitionRun(conversation, runId, 'FAILED', clock);
    const run = result.run;
    return touch({
        ...result.conversation,
        runs: {
            ...result.conversation.runs,
            [runId]: { ...run, error, updatedAt: clock.now() },
        },
    }, clock.now());
}
export function cancelRun(conversation, runId, clock = SYSTEM_CLOCK) {
    return transitionRun(conversation, runId, 'CANCELLED', clock).conversation;
}
/**
 * Mark a candidate as a complete, usable answer.
 * Completion never moves the active branch: activation is a separate,
 * CAS-guarded step so several candidates may become ready simultaneously.
 */
export function completeRun(conversation, input, clock = SYSTEM_CLOCK) {
    const run = conversation.runs[input.runId];
    if (run === undefined)
        throw new DomainError('NOT_FOUND', `run "${input.runId}" not found`);
    if (conversation.branches[input.branch.id] !== undefined) {
        throw new DomainError('INVALID_STATE', `branch "${input.branch.id}" already exists`);
    }
    if (conversation.variants[input.variant.id] !== undefined) {
        throw new DomainError('INVALID_STATE', `variant "${input.variant.id}" already exists`);
    }
    if (input.variant.runId !== run.id) {
        throw new DomainError('INVALID_STATE', 'variant does not belong to this run');
    }
    if (input.variant.status !== 'ready') {
        throw new DomainError('INVALID_STATE', 'completed variant must be ready');
    }
    if (run.state === 'READY') {
        return conversation;
    }
    const transitioned = transitionRun(conversation, input.runId, 'READY', clock).conversation;
    const at = clock.now();
    return touch({
        ...transitioned,
        branches: { ...transitioned.branches, [input.branch.id]: input.branch },
        variants: { ...transitioned.variants, [input.variant.id]: input.variant },
        runs: {
            ...transitioned.runs,
            [run.id]: {
                ...transitioned.runs[run.id],
                variantId: input.variant.id,
                branchId: input.branch.id,
                updatedAt: at,
            },
        },
    }, at);
}
/**
 * True when the variant's branch already contains a later question (a turn whose
 * base boundary sits at or after this variant's completion). Such a variant is
 * P2 territory: switching to it would need to restore its own continuation.
 */
export function hasContinuation(conversation, variantId) {
    const variant = conversation.variants[variantId];
    if (variant === undefined)
        return false;
    const end = variant.responseEndRef?.seq ?? -1;
    for (const turn of Object.values(conversation.turns)) {
        if (turn.id === variant.turnId)
            continue;
        if (turn.baseRef.sessionId !== variant.branchId)
            continue;
        if (turn.baseRef.seq >= end)
            return true;
    }
    return false;
}
/**
 * Conditionally activate a completed candidate.
 * The CAS uses the run's expectedRevision plus the expected head of the branch
 * that was current when the run started, so a later user choice or a new input
 * cannot be overwritten by a background completion.
 */
export function activateIfCurrent(conversation, runId, clock = SYSTEM_CLOCK) {
    const run = conversation.runs[runId];
    if (run === undefined)
        throw new DomainError('NOT_FOUND', `run "${runId}" not found`);
    if (run.state !== 'READY' || run.branchId === null)
        return { conversation, activated: false };
    if (conversation.revision !== run.expectedRevision)
        return { conversation, activated: false };
    const currentHead = conversation.activeBranchId === null ? null : conversation.branches[conversation.activeBranchId]?.headCheckpointRef ?? null;
    if (!sameRef(currentHead, run.expectedHeadRef))
        return { conversation, activated: false };
    const at = clock.now();
    return {
        conversation: touch({ ...conversation, activeBranchId: run.branchId, revision: conversation.revision + 1 }, at),
        activated: true,
    };
}
export function selectVariant(conversation, input, clock = SYSTEM_CLOCK) {
    const variant = conversation.variants[input.variantId];
    if (variant === undefined)
        throw new DomainError('NOT_FOUND', `variant "${input.variantId}" not found`);
    if (variant.status !== 'ready') {
        throw new DomainError('VARIANT_NOT_READY', `variant "${variant.id}" is ${variant.status}`);
    }
    if (conversation.revision !== input.expectedRevision) {
        throw new DomainError('REVISION_MISMATCH', `expected revision ${input.expectedRevision}, current ${conversation.revision}`);
    }
    const currentHead = conversation.activeBranchId === null ? null : conversation.branches[conversation.activeBranchId]?.headCheckpointRef ?? null;
    if (!sameRef(currentHead, input.expectedHeadRef)) {
        throw new DomainError('STALE_HEAD', 'active branch head changed since the client read it');
    }
    if (input.targetHasContinuation) {
        throw new DomainError('HAS_CONTINUATION', 'target variant already has later turns (P2 territory)');
    }
    const at = clock.now();
    return touch({ ...conversation, activeBranchId: variant.branchId, revision: conversation.revision + 1 }, at);
}
/**
 * Activate an existing branch (used when restoring a continuation path or a
 * remembered leaf branch). CAS: the active head must still be the one the
 * client read.
 */
export function selectBranch(conversation, input, clock = SYSTEM_CLOCK) {
    const branch = conversation.branches[input.branchId];
    if (branch === undefined)
        throw new DomainError('NOT_FOUND', `branch "${input.branchId}" not found`);
    if (branch.headVariantId === null) {
        throw new DomainError('INVALID_STATE', `branch "${branch.id}" has no head variant`);
    }
    const variant = conversation.variants[branch.headVariantId];
    if (variant === undefined)
        throw new DomainError('NOT_FOUND', 'branch head variant not found');
    if (variant.status !== 'ready')
        throw new DomainError('VARIANT_NOT_READY', `variant "${variant.id}" is ${variant.status}`);
    if (conversation.revision !== input.expectedRevision) {
        throw new DomainError('REVISION_MISMATCH', `expected revision ${input.expectedRevision}, current ${conversation.revision}`);
    }
    const currentHead = conversation.activeBranchId === null ? null : conversation.branches[conversation.activeBranchId]?.headCheckpointRef ?? null;
    if (!sameRef(currentHead, input.expectedHeadRef)) {
        throw new DomainError('STALE_HEAD', 'active branch head changed since the client read it');
    }
    return touch({ ...conversation, activeBranchId: branch.id, revision: conversation.revision + 1 }, clock.now());
}
/**
 * Admit an ordinary follow-up input on the active path.
 * Advances the context revision so late completions can detect they are stale.
 */
export function admitInput(conversation, clock = SYSTEM_CLOCK) {
    if (conversation.activeBranchId === null) {
        throw new DomainError('INVALID_STATE', 'cannot admit input without an active branch');
    }
    return touch({ ...conversation, revision: conversation.revision + 1 }, clock.now());
}
/** Record the fixed completion boundary of a branch after its turn is durable. */
export function advanceBranchHead(conversation, branchId, headRef, headVariantId, clock = SYSTEM_CLOCK) {
    const branch = conversation.branches[branchId];
    if (branch === undefined)
        throw new DomainError('NOT_FOUND', `branch "${branchId}" not found`);
    return touch({
        ...conversation,
        branches: {
            ...conversation.branches,
            [branchId]: { ...branch, headCheckpointRef: headRef, headVariantId },
        },
    }, clock.now());
}
/**
 * P2 "start a new conversation from this version": create a branch whose
 * history ends exactly at the variant's completion, and make it active.
 */
export function addContinuationBranch(conversation, input, clock = SYSTEM_CLOCK) {
    const variant = conversation.variants[input.parentVariantId];
    if (variant === undefined)
        throw new DomainError('NOT_FOUND', `variant "${input.parentVariantId}" not found`);
    if (variant.responseEndRef === null) {
        throw new DomainError('VARIANT_NOT_READY', `variant "${input.parentVariantId}" has no completion boundary`);
    }
    if (conversation.branches[input.branchId] !== undefined) {
        throw new DomainError('INVALID_STATE', `branch "${input.branchId}" already exists`);
    }
    const at = clock.now();
    const branch = {
        id: input.branchId,
        sessionId: input.sessionId,
        parentVariantId: variant.id,
        parentCheckpointRef: input.checkpointRef,
        headCheckpointRef: input.checkpointRef,
        headVariantId: variant.id,
        createdAt: at,
    };
    return touch({
        ...conversation,
        branches: { ...conversation.branches, [branch.id]: branch },
        activeBranchId: branch.id,
        revision: conversation.revision + 1,
    }, at);
}
export function upsertGuidePreset(conversation, preset, clock = SYSTEM_CLOCK) {
    const others = conversation.guidePresets.filter((entry) => entry.id !== preset.id);
    return touch({ ...conversation, guidePresets: [...others, preset] }, clock.now());
}
/** P2 helper: remember the last actively visited leaf for a variant. */
export function recordContinuationPreference(conversation, variantId, branchId, clock = SYSTEM_CLOCK) {
    return touch({
        ...conversation,
        continuationPreferences: {
            ...conversation.continuationPreferences,
            [variantId]: { variantId, lastVisitedLeafBranchId: branchId },
        },
    }, clock.now());
}
/** Structural checks that must hold before a conversation is persisted. */
export function assertInvariants(conversation) {
    if (conversation.schemaVersion !== SCHEMA_VERSION) {
        throw new DomainError('INVALID_STATE', `unexpected schemaVersion ${conversation.schemaVersion}`);
    }
    if (conversation.activeBranchId !== null && conversation.branches[conversation.activeBranchId] === undefined) {
        throw new DomainError('INVALID_STATE', 'activeBranchId points at a missing branch');
    }
    for (const [id, branch] of Object.entries(conversation.branches)) {
        if (id !== branch.id)
            throw new DomainError('INVALID_STATE', 'branch key/id mismatch');
        if (branch.headVariantId !== null && conversation.variants[branch.headVariantId] === undefined) {
            throw new DomainError('INVALID_STATE', `branch "${id}" headVariantId references a missing variant`);
        }
    }
    // Branches of different turns may legally share one physical session (a base
    // answer per turn lives in the same session); within one turn they must not.
    for (const turn of Object.values(conversation.turns)) {
        const seenSessions = new Map();
        for (const variant of Object.values(conversation.variants)) {
            if (variant.turnId !== turn.id)
                continue;
            const branch = conversation.branches[variant.branchId];
            if (branch === undefined)
                continue;
            const existing = seenSessions.get(branch.sessionId);
            if (existing !== undefined) {
                throw new DomainError('INVALID_STATE', `branches "${existing}" and "${branch.id}" share a sessionId in turn "${turn.id}"`);
            }
            seenSessions.set(branch.sessionId, branch.id);
        }
    }
    for (const [id, variant] of Object.entries(conversation.variants)) {
        if (id !== variant.id)
            throw new DomainError('INVALID_STATE', 'variant key/id mismatch');
        if (conversation.turns[variant.turnId] === undefined) {
            throw new DomainError('INVALID_STATE', `variant "${id}" references a missing turn`);
        }
        if (conversation.branches[variant.branchId] === undefined) {
            throw new DomainError('INVALID_STATE', `variant "${id}" references a missing branch`);
        }
        if (conversation.runs[variant.runId] === undefined) {
            throw new DomainError('INVALID_STATE', `variant "${id}" references a missing run`);
        }
    }
    for (const [id, run] of Object.entries(conversation.runs)) {
        if (id !== run.id)
            throw new DomainError('INVALID_STATE', 'run key/id mismatch');
        if (conversation.turns[run.turnId] === undefined) {
            throw new DomainError('INVALID_STATE', `run "${id}" references a missing turn`);
        }
        if (terminalRunState(run.state) && run.variantId !== null && conversation.variants[run.variantId] === undefined) {
            throw new DomainError('INVALID_STATE', `run "${id}" references a missing variant`);
        }
    }
}
