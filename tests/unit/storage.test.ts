import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, stat, utimes, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { DomainError } from '../../src/domain/model.ts'
import { addTurn, createConversation } from '../../src/domain/transitions.ts'
import { VersionRepository } from '../../src/storage/version-repository.ts'

let clockTick = 0
const clock = { now: () => new Date(Date.UTC(2026, 10, 2, 1, 0, clockTick++)).toISOString() }

async function workspace(): Promise<{ dir: string; repo: VersionRepository }> {
  const dir = await mkdtemp(path.join(tmpdir(), 'variants-store-'))
  return { dir, repo: new VersionRepository({ root: dir, staleLockMs: 1000 }) }
}

function conversation() {
  let c = createConversation('conv-1', clock)
  c = addTurn(c, {
    id: 'turn-1',
    conversationId: c.id,
    parentVariantId: null,
    baseRef: { sessionId: 'sess-1', seq: 0 },
    inputBundleRef: { content: [{ type: 'text', text: 'Q1' }], attachments: [] },
    createdAt: clock.now(),
  })
  return c
}

test('write/read round-trips and increments storeRevision', async (t) => {
  const { dir, repo } = await workspace()
  t.after(() => rm(dir, { recursive: true, force: true }))

  const first = await repo.write(conversation())
  assert.equal(first.storeRevision, 1)
  const loaded = await repo.read('conv-1')
  assert.equal(loaded?.id, 'conv-1')
  assert.equal(loaded?.storeRevision, 1)
  assert.equal(Object.keys(loaded?.turns ?? {}).length, 1)

  const second = await repo.write(first, { expectedStoreRevision: 1 })
  assert.equal(second.storeRevision, 2)
})

test('write with a stale expectedStoreRevision fails without touching the file', async (t) => {
  const { dir, repo } = await workspace()
  t.after(() => rm(dir, { recursive: true, force: true }))

  const first = await repo.write(conversation())
  const stale = { ...first, storeRevision: 1 }
  await assert.rejects(
    () => repo.write(stale, { expectedStoreRevision: 0 }),
    (error: unknown) => error instanceof DomainError && error.code === 'REVISION_MISMATCH',
  )
  const loaded = await repo.read('conv-1')
  assert.equal(loaded?.storeRevision, 1)
})

test('a corrupt file raises RECOVERY_REQUIRED and is preserved', async (t) => {
  const { dir, repo } = await workspace()
  t.after(() => rm(dir, { recursive: true, force: true }))
  const file = repo.fileFor('conv-1')
  await writeFile(file, '{ not json', 'utf8')

  await assert.rejects(
    () => repo.read('conv-1'),
    (error: unknown) => error instanceof DomainError && error.code === 'RECOVERY_REQUIRED',
  )
  assert.equal((await readFile(file, 'utf8')).includes('not json'), true)
})

test('unsafe conversation ids are rejected', async (t) => {
  const { repo } = await workspace()
  assert.throws(() => repo.fileFor('../escape'), (error: unknown) => error instanceof DomainError)
  assert.throws(() => repo.fileFor('a/b'), (error: unknown) => error instanceof DomainError)
})

test('writer lock is exclusive and released by the returned disposer', async (t) => {
  const { dir, repo } = await workspace()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(dir, { recursive: true })

  const release = await repo.acquireWriter('conv-1')
  await assert.rejects(
    () => repo.acquireWriter('conv-1'),
    (error: unknown) => error instanceof DomainError && error.code === 'CONFLICT',
  )
  await release()
  const again = await repo.acquireWriter('conv-1')
  await again()
})

test('a stale lock owned by a dead process is reclaimed', async (t) => {
  const { dir, repo } = await workspace()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(dir, { recursive: true })
  const lock = repo.lockFileFor('conv-1')
  await writeFile(lock, JSON.stringify({ pid: 2 ** 30, startedAt: new Date(0).toISOString() }), 'utf8')
  await utimes(lock, new Date(0), new Date(0))

  const release = await repo.acquireWriter('conv-1')
  assert.equal((await stat(lock)).isFile(), true)
  await release()
})

test('mutate runs a locked read-modify-write and rejects missing conversations', async (t) => {
  const { dir, repo } = await workspace()
  t.after(() => rm(dir, { recursive: true, force: true }))

  await repo.write(conversation())
  const revision = await repo.mutate('conv-1', (current) => ({
    conversation: { ...current, revision: current.revision + 1 },
    result: current.revision + 1,
  }))
  assert.equal(revision, 1)
  assert.equal((await repo.read('conv-1'))?.revision, 1)

  await assert.rejects(
    () => repo.mutate('missing', (current) => ({ conversation: current, result: null })),
    (error: unknown) => error instanceof DomainError && error.code === 'NOT_FOUND',
  )
})

test('startup and concurrent resolves share one scan; warm lookup reads just the matching file', async (t) => {
  const { dir, repo } = await workspace()
  t.after(() => rm(dir, { recursive: true, force: true }))
  await repo.write(conversation())
  for (let i = 0; i < 12; i++) await repo.write(createConversation('extra-' + i, clock))
  const cold = new VersionRepository({ root: dir })
  const scan = t.mock.method(cold, 'list')
  const reads = t.mock.method(cold, 'read')
  const [loaded, found, missing] = await Promise.all([
    cold.initializeIndex(), cold.findBySession('sess-1'), cold.findBySession('unknown'),
  ])
  assert.equal(loaded.length, 13)
  assert.equal(scan.mock.callCount(), 1)
  assert.equal(found?.id, 'conv-1')
  assert.equal(missing, null)
  reads.mock.resetCalls()
  assert.equal((await cold.findBySession('sess-1'))?.storeRevision, 1)
  assert.equal(await cold.findBySession('unknown'), null)
  assert.equal(reads.mock.callCount(), 1)
  assert.equal(scan.mock.callCount(), 1)
  await cold.write(createConversation('conv-1', clock))
  assert.equal(await cold.findBySession('sess-1'), null)
  assert.equal(reads.mock.callCount(), 1)
})
