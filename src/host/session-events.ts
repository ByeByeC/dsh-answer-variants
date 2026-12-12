/**
 * Pure helpers over DSH SessionEvent streams.
 *
 * The adapter uses these to find the last completed turn, capture the closed
 * boundary before its question, replay the original input, and locate the
 * fixed completion boundary. They operate on plain JSON events (no host types)
 * so they can be unit-tested against captured evidence.
 */

export interface SessionEventLike {
  seq: number
  type: string
  time?: number
  data?: unknown
}

export interface TurnWindow {
  turn: number
  startSeq: number
  endSeq: number
}

export interface CapturedInput {
  seq: number
  content: unknown[]
  source: unknown
}

export interface ReplayCheck {
  ok: boolean
  reason: string | null
}

function dataOf(event: SessionEventLike): Record<string, unknown> {
  const data = event.data
  return data !== null && typeof data === 'object' ? (data as Record<string, unknown>) : {}
}

function turnOf(event: SessionEventLike): number | null {
  const value = dataOf(event).turn
  return typeof value === 'number' && Number.isSafeInteger(value) ? value : null
}

export function lastCompletedTurn(events: SessionEventLike[]): TurnWindow | null {
  // Bookkeeping events (title generation, a restore marker) may be appended
  // after a turn ends, so look for the last turn/end instead of requiring the
  // log to end with one. A later turn/start means a turn is still open.
  let endIndex = -1
  for (let index = events.length - 1; index >= 0; index -= 1) {
    if (events[index].type === 'turn/end') {
      endIndex = index
      break
    }
  }
  if (endIndex < 0) return null
  if (events.slice(endIndex + 1).some((event) => event.type === 'turn/start')) return null
  const last = events[endIndex]
  const reason = dataOf(last).reason
  const kind = reason !== null && typeof reason === 'object' ? (reason as Record<string, unknown>).kind : undefined
  if (kind !== 'completed') return null
  const turn = turnOf(last)
  if (turn === null) return null
  const start = [...events.slice(0, endIndex)].reverse().find((event) => event.type === 'turn/start' && turnOf(event) === turn)
  if (start === undefined) return null
  return { turn, startSeq: start.seq, endSeq: last.seq }
}

/** Inclusive seq of the previous completed turn's end, or -1 when the turn is the first. */
export function boundaryBeforeTurn(events: SessionEventLike[], turn: number): number {
  let boundary = -1
  for (const event of events) {
    if (event.type !== 'turn/end') continue
    const value = turnOf(event)
    if (value === null || value >= turn) continue
    if (event.seq > boundary) boundary = event.seq
  }
  return boundary
}

export function inputsOfTurn(events: SessionEventLike[], window: TurnWindow): CapturedInput[] {
  const inputs: CapturedInput[] = []
  for (const event of events) {
    if (event.seq <= window.startSeq || event.seq >= window.endSeq) continue
    if (event.type !== 'user/message') continue
    const data = dataOf(event)
    const source = data.source
    const kind = source !== null && typeof source === 'object' ? (source as Record<string, unknown>).kind : undefined
    if (kind !== 'user') continue
    const content = data.content
    if (!Array.isArray(content)) continue
    inputs.push({ seq: event.seq, content, source })
  }
  return inputs
}

/** P1 replays text-only, single-input turns; anything else is rejected before creating a candidate. */
export function checkReplayable(inputs: CapturedInput[]): ReplayCheck {
  if (inputs.length === 0) return { ok: false, reason: 'turn has no user input to replay' }
  if (inputs.length > 1) {
    return { ok: false, reason: `turn has ${inputs.length} user inputs (P1 replays a single input only)` }
  }
  const blocks = inputs[0].content
  for (const block of blocks) {
    const type = block !== null && typeof block === 'object' ? (block as Record<string, unknown>).type : undefined
    if (type !== 'text') return { ok: false, reason: `unsupported content block: ${String(type)}` }
  }
  return { ok: true, reason: null }
}

export interface ForkSeed {
  seed: SessionEventLike[]
  inheritedEventCount: number
}

/** Resolve the composition recorded for a session, with the newest selection winning. */
export function recordedAgentPreset(
  header: { agentPreset?: string } | undefined,
  events: readonly SessionEventLike[],
): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.type !== 'agent-preset/selected') continue
    const value = dataOf(event).agentPreset
    if (typeof value === 'string') return value
  }
  return header?.agentPreset ?? null
}

/**
 * Same construction as dsh-session's buildForkSeed for a closed boundary:
 * an inclusive prefix plus a synthetic inherited marker. The boundary must be
 * the seq of a turn/end (or -1 for an empty prefix), so no open step/turn needs
 * synthetic closers.
 */
export function buildForkSeed(events: SessionEventLike[], boundarySeq: number): ForkSeed {
  const prefix = events
    .filter((event) => event.seq <= boundarySeq)
    .map((event) => JSON.parse(JSON.stringify(event)) as SessionEventLike)
  const nextSeq = prefix.length
  prefix.push({
    seq: nextSeq,
    type: 'session/end-seed',
    time: prefix.at(-1)?.time ?? 0,
    data: { inherited: true },
  })
  return { seed: prefix, inheritedEventCount: nextSeq }
}

export interface CompletionRefs {
  responseStartRef: { sessionId?: string; seq: number }
  responseEndRef: { sessionId?: string; seq: number }
}

/** Locate the first assistant message and the turn end added after a start point. */
export function completionRefs(events: SessionEventLike[], fromSeqExclusive: number): CompletionRefs | null {
  const tail = events.filter((event) => event.seq > fromSeqExclusive)
  // Returning to the live candidate can make it possible to queue another
  // prompt. Only the first (replayed) turn belongs to this variant.
  const end = tail.find((event) => event.type === 'turn/end')
  if (end === undefined) return null
  const start = tail.find((event) => event.type === 'assistant/message' && event.seq < end.seq)
  if (start === undefined) return null
  const reason = dataOf(end).reason
  const kind = reason !== null && typeof reason === 'object' ? (reason as Record<string, unknown>).kind : undefined
  if (kind !== 'completed') return null
  return { responseStartRef: { seq: start.seq }, responseEndRef: { seq: end.seq } }
}

/** Seq of the first assistant message inside a closed turn window, if any. */
export function firstAssistantMessageSeq(events: SessionEventLike[], fromSeqExclusive: number, toSeqInclusive: number): number | null {
  for (const event of events) {
    if (event.seq <= fromSeqExclusive || event.seq > toSeqInclusive) continue
    if (event.type === 'assistant/message') return event.seq
  }
  return null
}

/** Identity of the last assistant message at or before a seq (the action-strip anchor). */
export function lastAssistantMessageId(events: SessionEventLike[], endSeq: number): string | null {
  for (let index = events.length - 1; index >= 0; index -= 1) {
    const event = events[index]
    if (event.seq > endSeq) continue
    if (event.type !== 'assistant/message') continue
    const message = dataOf(event).message
    const id = message !== null && typeof message === 'object' ? (message as Record<string, unknown>).id : undefined
    if (typeof id === 'string' && id !== '') return id
  }
  return null
}

/** Terminal failure reason of the turn opened after a start point, when it ended abnormally. */
export function failureOfTurn(events: SessionEventLike[], fromSeqExclusive: number): string | null {
  const tail = events.filter((event) => event.seq > fromSeqExclusive)
  const end = tail.find((event) => event.type === 'turn/end')
  if (end === undefined) return null
  const reason = dataOf(end).reason
  const kind = reason !== null && typeof reason === 'object' ? (reason as Record<string, unknown>).kind : undefined
  return kind === undefined || kind === 'completed' ? null : String(kind)
}
