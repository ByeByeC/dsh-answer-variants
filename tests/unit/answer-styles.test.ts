import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { AnswerStyleRepository } from '../../src/storage/answer-styles.ts'
import { VersionRepository } from '../../src/storage/version-repository.ts'
import { createStyleRoutes } from '../../src/host/style-routes.ts'

async function fixture(t: { after(fn: () => Promise<unknown>): void }) {
  const root = await mkdtemp(path.join(tmpdir(), 'answer-styles-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  return { root, repository: new AnswerStyleRepository(root) }
}

test('named styles and the selected default survive a new repository instance without polluting conversations', async (t) => {
  const { root, repository } = await fixture(t)
  const initial = await repository.read()
  assert.equal(initial.defaultStyleId, 'default')
  const saved = await repository.update({ action: 'save', expectedRevision: 0, name: '代码审查', instruction: '先报告问题，再给证据。' })
  assert.equal(saved.styles.at(-1)?.version, 1)
  assert.equal(saved.defaultStyleId, 'default')
  assert.deepEqual(await new AnswerStyleRepository(root).read(), saved)
  assert.deepEqual(await new VersionRepository({ root }).list(), [])
  const selected = await repository.update({ action: 'select', expectedRevision: saved.revision, id: 'brief' })
  assert.equal((await new AnswerStyleRepository(root).read()).defaultStyleId, selected.defaultStyleId)
})

test('editing versions a style while existing snapshots remain unchanged; deleting the default restores default style', async (t) => {
  const { repository } = await fixture(t)
  const saved = await repository.update({ action: 'save', expectedRevision: 0, name: '我的风格', instruction: '旧要求' })
  const snapshot = structuredClone(saved.styles.at(-1)!)
  const edited = await repository.update({ action: 'save', expectedRevision: 1, id: snapshot.id, name: '已编辑', instruction: '新要求' })
  assert.equal(edited.styles.at(-1)?.version, 2)
  assert.equal(snapshot.instruction, '旧要求')
  assert.equal(snapshot.version, 1)
  const selected = await repository.update({ action: 'select', expectedRevision: 2, id: snapshot.id })
  assert.equal(selected.defaultStyleId, snapshot.id)
  const deleted = await repository.update({ action: 'delete', expectedRevision: 3, id: snapshot.id })
  assert.equal(deleted.defaultStyleId, 'default')
  assert.equal(deleted.styles.length, 3)
})

test('stale writes and duplicate names fail without overwriting saved styles', async (t) => {
  const { repository } = await fixture(t)
  const saved = await repository.update({ action: 'save', expectedRevision: 0, name: '唯一', instruction: '要求' })
  const bytes = await readFile(repository.file, 'utf8')
  await assert.rejects(repository.update({ action: 'save', expectedRevision: 0, name: '过期', instruction: '要求' }), { code: 'REVISION_MISMATCH' })
  await assert.rejects(repository.update({ action: 'save', expectedRevision: 1, name: '唯一', instruction: '要求' }), { code: 'OPERATION_CONFLICT' })
  assert.equal(await readFile(repository.file, 'utf8'), bytes)
  assert.deepEqual(await repository.read(), saved)
})

test('concurrent settings writers cannot lose an update', async (t) => {
  const { root, repository } = await fixture(t)
  const requests = ['甲', '乙'].map((name) => new AnswerStyleRepository(root).update({ action: 'save', expectedRevision: 0, name, instruction: name }))
  const results = await Promise.allSettled(requests)
  assert.equal(results.filter((result) => result.status === 'fulfilled').length, 1)
  assert.equal((await repository.read()).styles.length, 4)
})

test('corrupt settings are preserved and do not silently reset to defaults', async (t) => {
  const { repository } = await fixture(t)
  await repository.update({ action: 'select', expectedRevision: 0, id: 'brief' })
  await writeFile(repository.file, '{corrupt')
  await assert.rejects(repository.read(), { code: 'RECOVERY_REQUIRED' })
  await assert.rejects(repository.update({ action: 'select', expectedRevision: 1, id: 'default' }), { code: 'RECOVERY_REQUIRED' })
  assert.equal(await readFile(repository.file, 'utf8'), '{corrupt')
})

test('settings reject builtin edits, oversized input and unknown selections', async (t) => {
  const { repository } = await fixture(t)
  for (const input of [
    { action: 'save', id: 'brief', name: '改内置', instruction: 'x' },
    { action: 'delete', id: 'default' },
    { action: 'save', name: 'x', instruction: 'x'.repeat(8001) },
  ]) await assert.rejects(repository.update({ expectedRevision: 0, ...input }), { code: 'INVALID_STATE' })
  await assert.rejects(repository.update({ action: 'select', expectedRevision: 0, id: 'gone' }), { code: 'NOT_FOUND' })
})

test('settings routes disable caching and return stable conflict errors', async (t) => {
  const { repository } = await fixture(t)
  const routes = createStyleRoutes(repository)
  const read = await routes[0].fetch({ json: async () => ({}) })
  assert.equal(read.headers.get('cache-control'), 'no-store')
  assert.equal((await read.json()).settings.styles.length, 3)
  const save = await routes[1].fetch({ json: async () => ({ action: 'save', expectedRevision: 0, name: '风格', instruction: '要求' }) })
  assert.equal((await save.json()).ok, true)
  const conflict = await routes[1].fetch({ json: async () => ({ action: 'select', expectedRevision: 0, id: 'default' }) })
  assert.equal(conflict.status, 409)
  assert.equal((await conflict.json()).code, 'REVISION_MISMATCH')
  const malformed = await routes[1].fetch({ json: async () => { throw new SyntaxError('bad JSON') } })
  assert.equal(malformed.status, 409)
  assert.equal((await malformed.json()).code, 'INVALID_STATE')
  assert.equal((await repository.read()).revision, 1)
})
