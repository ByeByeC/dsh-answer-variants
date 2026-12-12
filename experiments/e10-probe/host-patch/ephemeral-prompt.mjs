import { randomUUID } from 'node:crypto'

/** One agent's request-only contribution. Never writes Session events. */
export class AgentEphemeralPrompt {
  #sessionId
  #current = null

  constructor(sessionId) {
    this.#sessionId = sessionId
  }

  set(sessionId, text) {
    if (sessionId !== this.#sessionId) throw new Error('ephemeralPrompt: session scope mismatch')
    if (typeof text !== 'string' || text.trim() === '') throw new TypeError('ephemeralPrompt: text is required')
    if (this.#current !== null) throw new Error('ephemeralPrompt: a contribution is already active')
    const contribution = Object.freeze({
      id: `ephemeral-${randomUUID()}`,
      role: 'user',
      content: Object.freeze([Object.freeze({ type: 'text', text })]),
      source: Object.freeze({ kind: 'ephemeral' }),
    })
    this.#current = contribution
    return () => {
      if (this.#current === contribution) this.#current = null
    }
  }

  get(sessionId) {
    return this.message(sessionId)?.content[0].text
  }

  message(sessionId) {
    return sessionId === this.#sessionId ? this.#current ?? undefined : undefined
  }

  clear() {
    this.#current = null
  }
}
