function branchOf(conversation, variant) {
    return conversation.branches[variant.branchId];
}
/**
 * Variants on the active path: walk from the active branch backwards through
 * each branch's parent variant. This makes historical turns show which of
 * their versions the current leaf path came from (P2).
 */
function selectedVariantIds(conversation) {
    const selected = new Set();
    const visited = new Set();
    let branchId = conversation.activeBranchId;
    while (branchId !== null && !visited.has(branchId)) {
        visited.add(branchId);
        const branch = conversation.branches[branchId];
        if (branch === undefined)
            break;
        if (branch.headVariantId !== null)
            selected.add(branch.headVariantId);
        const parentId = branch.parentVariantId ?? null;
        if (parentId === null)
            break;
        selected.add(parentId);
        const parent = conversation.variants[parentId];
        if (parent === undefined)
            break;
        branchId = parent.branchId;
        if (branchId === undefined)
            break;
    }
    return selected;
}
export function projectConversation(conversation, isSettling = () => false) {
    const selectedIds = selectedVariantIds(conversation);
    const continued = new Set(Object.values(conversation.turns).map(turn => turn.parentVariantId));
    function metadata(variant) {
        const run = conversation.runs[variant.runId];
        const guide = run?.guideSnapshot;
        const title = (guide?.presetName || guide?.instruction || '').replace(/\s+/g, ' ').trim();
        return {
            origin: variant.id.startsWith('base-variant-') ? 'original' : run?.kind ?? 'retry',
            label: title.length > 42 ? title.slice(0, 41) + '…' : title,
            hasFollowUp: continued.has(variant.id),
        };
    }
    const turns = Object.values(conversation.turns)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .map((turn) => {
        const variants = Object.values(conversation.variants)
            .filter((variant) => variant.turnId === turn.id)
            .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
            .map((variant) => ({
            ...metadata(variant),
            variantId: variant.id,
            branchId: variant.branchId,
            sessionId: branchOf(conversation, variant)?.sessionId ?? null,
            status: variant.status,
            selected: selectedIds.has(variant.id),
            anchorMessageId: variant.anchorMessageId ?? null,
            responseEndSeq: variant.responseEndRef?.seq ?? null,
            createdAt: variant.createdAt,
        }));
        const selected = variants.find((variant) => variant.selected);
        return {
            turnId: turn.id,
            anchorMessageId: turn.anchorMessageId ?? null,
            variants,
            selectedVariantId: selected?.variantId ?? null,
        };
    });
    const runs = Object.values(conversation.runs)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
        .map((run) => ({
        kind: run.kind ?? 'retry',
        runId: run.id,
        turnId: run.turnId,
        state: run.state,
        sessionId: run.candidateSessionId ?? null,
        settling: run.state === 'READY' && isSettling(run.id),
        variantId: run.variantId,
        error: run.error,
    }));
    const activeBranch = conversation.activeBranchId === null ? undefined : conversation.branches[conversation.activeBranchId];
    return {
        conversationId: conversation.id,
        revision: conversation.revision,
        storeRevision: conversation.storeRevision,
        activeBranchId: conversation.activeBranchId,
        activeSessionId: activeBranch?.sessionId ?? null,
        activeHeadRef: activeBranch?.headCheckpointRef ?? null,
        turns,
        runs,
    };
}
