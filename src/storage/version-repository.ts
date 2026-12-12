/**
 * Durable storage for logical conversations.
 *
 * One JSON file per conversation, written atomically (temp file + fsync +
 * rename + directory fsync), guarded by a per-conversation writer lock.
 *
 * Two revisions, never mixed:
 *  - conversation.revision  — context revision owned by domain transitions;
 *  - conversation.storeRevision — file update revision owned by this module.
 */
import { constants } from 'node:fs'
import { access, mkdir, open, readdir, readFile, rename, unlink, utimes } from 'node:fs/promises'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { DomainError, type LogicalConversation } from '../domain/model.ts'
import { assertInvariants } from '../domain/transitions.ts'

export interface VersionRepositoryOptions {
  root: string
  /** Age after which a lock owned by a dead process may be reclaimed. */
  staleLockMs?: number
}

interface LockRecord {
  pid: number
  startedAt: string
}

function assertSafeId(id: string): void {
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw new DomainError('INVALID_STATE', `unsafe conversation id "${id}"`)
}

async function exists(file: string): Promise<boolean> {
  try {
    await access(file, constants.F_OK)
    return true
  } catch {
    return false
  }
}

function processAlive(pid: number): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === 'EPERM'
  }
}

function sessionIds(conversation: LogicalConversation): Set<string> {
  const branches = Object.values(conversation.branches)
  const sessions = new Set(branches.map(branch => branch.sessionId))
  for (const run of Object.values(conversation.runs)) {
    if (run.candidateSessionId) sessions.add(run.candidateSessionId)
  }
  if (!branches.length) {
    for (const turn of Object.values(conversation.turns)) sessions.add(turn.baseRef.sessionId)
  }
  return sessions
}

export class VersionRepository {
  readonly root: string
  readonly staleLockMs: number
  private readonly held = new Set<string>()
  private readonly ownerBySession = new Map<string, string>()
  private readonly sessionsByOwner = new Map<string, Set<string>>()
  private indexing?: Promise<LogicalConversation[]>
  private indexed = false

  constructor(options: VersionRepositoryOptions) {
    this.root = path.resolve(options.root)
    this.staleLockMs = options.staleLockMs ?? 30_000
  }

  fileFor(conversationId: string): string {
    assertSafeId(conversationId)
    return path.join(this.root, `${conversationId}.json`)
  }

  lockFileFor(conversationId: string): string {
    assertSafeId(conversationId)
    return path.join(this.root, `${conversationId}.lock`)
  }

  async init(): Promise<void> {
    await mkdir(this.root, { recursive: true })
  }

  /** Read a conversation; throws RECOVERY_REQUIRED for corrupt files (file kept). */
  async read(conversationId: string): Promise<LogicalConversation | null> {
    const file = this.fileFor(conversationId)
    const raw = await readFile(file, 'utf8').catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return null
      throw error
    })
    if (raw === null) return null
    let parsed: unknown
    try {
      parsed = JSON.parse(raw)
    } catch (error) {
      throw new DomainError('RECOVERY_REQUIRED', `corrupt conversation file ${file}: ${String(error)}`)
    }
    const record = parsed as { schemaVersion?: unknown; conversation?: unknown } | null
    if (record === null || typeof record !== 'object' || record.conversation === null || typeof record.conversation !== 'object') {
      throw new DomainError('RECOVERY_REQUIRED', `unexpected conversation file shape ${file}`)
    }
    const conversation = record.conversation as LogicalConversation
    try {
      assertInvariants(conversation)
    } catch (error) {
      throw new DomainError('RECOVERY_REQUIRED', `invalid conversation file ${file}: ${String(error)}`)
    }
    return conversation
  }

  private indexSessions(conversation: LogicalConversation): void {
    const sessions = sessionIds(conversation)
    for (const id of this.sessionsByOwner.get(conversation.id) ?? []) {
      if (this.ownerBySession.get(id) === conversation.id) this.ownerBySession.delete(id)
    }
    this.sessionsByOwner.set(conversation.id, sessions)
    for (const id of sessions) this.ownerBySession.set(id, conversation.id)
  }

  // Share the startup scan with early resolve requests. Keep only IDs afterwards,
  // and always read the current version of the matching conversation from disk.
  async initializeIndex(): Promise<LogicalConversation[]> {
    if (this.indexing) return this.indexing
    if (this.indexed) return []
    this.indexing = this.list().then(conversations => {
      for (const conversation of conversations) {
        // A write during the scan has already indexed a newer snapshot.
        if (!this.sessionsByOwner.has(conversation.id)) this.indexSessions(conversation)
      }
      this.indexed = true
      return conversations
    }).finally(() => { this.indexing = undefined })
    return this.indexing
  }

  async findBySession(sessionId: string): Promise<LogicalConversation | null> {
    if (!this.indexed) await this.initializeIndex()
    const id = this.ownerBySession.get(sessionId)
    if (!id) return null
    const conversation = await this.read(id)
    return conversation && sessionIds(conversation).has(sessionId) ? conversation : null
  }

  /** Load every readable conversation; corrupt files are skipped (recovery shows them separately). */
  async list(): Promise<LogicalConversation[]> {
    const entries = await readdir(this.root).catch((error: NodeJS.ErrnoException) => {
      if (error.code === 'ENOENT') return [] as string[]
      throw error
    })
    const conversations: LogicalConversation[] = []
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue
      const id = entry.slice(0, -'.json'.length)
      try {
        const conversation = await this.read(id)
        if (conversation !== null) conversations.push(conversation)
      } catch {
        // corrupt files stay on disk for recovery; they are not part of the catalog
      }
    }
    return conversations
  }

  /**
   * Persist a conversation. With expectedStoreRevision set, the write is
   * compare-and-set; a concurrent writer that won first makes this one fail
   * with REVISION_MISMATCH instead of silently overwriting.
   */
  async write(
    conversation: LogicalConversation,
    options: { expectedStoreRevision?: number } = {},
  ): Promise<LogicalConversation> {
    assertInvariants(conversation)
    await this.init()
    if (options.expectedStoreRevision !== undefined && conversation.storeRevision !== options.expectedStoreRevision) {
      throw new DomainError(
        'REVISION_MISMATCH',
        `storeRevision changed: expected ${options.expectedStoreRevision}, file has ${conversation.storeRevision}`,
      )
    }
    const next: LogicalConversation = {
      ...conversation,
      storeRevision: conversation.storeRevision + 1,
      updatedAt: new Date().toISOString(),
    }
    assertInvariants(next)
    const file = this.fileFor(next.id)
    const payload = JSON.stringify({ schemaVersion: next.schemaVersion, storeRevision: next.storeRevision, conversation: next }, null, 2)
    const tmp = `${file}.tmp-${process.pid}-${randomUUID()}`
    const handle = await open(tmp, 'wx')
    try {
      await handle.writeFile(payload, 'utf8')
      await handle.sync()
    } finally {
      await handle.close()
    }
    await rename(tmp, file)
    this.indexSessions(next)
    const dir = await open(this.root, 'r')
    try {
      await dir.sync()
    } finally {
      await dir.close()
    }
    return next
  }

  /** Create a lock file; fails fast when another live writer holds it. */
  async acquireWriter(conversationId: string): Promise<() => Promise<void>> {
    await this.init()
    const file = this.lockFileFor(conversationId)
    const record: LockRecord = { pid: process.pid, startedAt: new Date().toISOString() }
    const attempt = async (allowReclaim: boolean): Promise<boolean> => {
      try {
        const handle = await open(file, 'wx')
        try {
          await handle.writeFile(JSON.stringify(record), 'utf8')
          await handle.sync()
        } finally {
          await handle.close()
        }
        return true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
        if (allowReclaim && (await this.reclaimIfStale(file))) return attempt(false)
        return false
      }
    }
    if (!(await attempt(true))) {
      throw new DomainError('CONFLICT', `conversation "${conversationId}" already has a writer`)
    }
    this.held.add(conversationId)
    return async () => {
      if (!this.held.has(conversationId)) return
      this.held.delete(conversationId)
      await unlink(file).catch(() => undefined)
    }
  }

  private async reclaimIfStale(file: string): Promise<boolean> {
    let record: LockRecord
    let mtimeMs: number
    try {
      record = JSON.parse(await readFile(file, 'utf8')) as LockRecord
      const { stat } = await import('node:fs/promises')
      mtimeMs = (await stat(file)).mtimeMs
    } catch {
      return false
    }
    const age = Date.now() - mtimeMs
    if (age < this.staleLockMs || processAlive(record.pid)) return false
    await utimes(file, new Date(0), new Date(0)).catch(() => undefined)
    await unlink(file).catch(() => undefined)
    return !(await exists(file))
  }

  /** Run under the writer lock. Return a null conversation to skip an obsolete write. */
  async mutate<T>(
    conversationId: string,
    change: (conversation: LogicalConversation) => { conversation: LogicalConversation | null; result: T } | Promise<{ conversation: LogicalConversation | null; result: T }>,
  ): Promise<T> {
    const release = await this.acquireWriter(conversationId)
    try {
      const current = await this.read(conversationId)
      if (current === null) throw new DomainError('NOT_FOUND', `conversation "${conversationId}" not found`)
      const { conversation, result } = await change(current)
      if (conversation !== null) await this.write(conversation, { expectedStoreRevision: current.storeRevision })
      return result
    } finally {
      await release()
    }
  }
}
