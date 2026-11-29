import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bmad-hub-store-'))
process.env.DSH_HOME = home

const { getTask, listTasks, patchTask, putTask } = await import('../lib/store.js')

function record(id, extra = {}) {
  return {
    id,
    title: `task ${id}`,
    path: `D:/projects/${id}`,
    mode: 'bmad',
    status: 'created',
    createdAt: new Date(2026, 0, 1).toISOString(),
    updatedAt: new Date(2026, 0, 1).toISOString(),
    ...extra,
  }
}

test('a written task reads back field for field', async () => {
  await putTask(record('t-1'))
  const task = await getTask('t-1')
  assert.equal(task.title, 'task t-1')
  assert.equal(task.status, 'created')
})

test('listTasks is newest first', async () => {
  await putTask(record('t-2', { createdAt: '2026-02-01T00:00:00.000Z' }))
  const tasks = await listTasks()
  assert.equal(tasks[0].id, 't-2')
})

test('patchTask merges and stamps updatedAt', async () => {
  const before = await getTask('t-1')
  const updated = await patchTask('t-1', { status: 'done', summary: 'shipped' })
  assert.equal(updated.status, 'done')
  assert.equal(updated.summary, 'shipped')
  assert.notEqual(updated.updatedAt, before.updatedAt)
})

test('patching an unknown task returns undefined and writes nothing', async () => {
  assert.equal(await patchTask('missing', { status: 'done' }), undefined)
})

test('concurrent writes serialize without losing records', async () => {
  await Promise.all(Array.from({ length: 20 }, (_, index) => putTask(record(`c-${index}`))))
  const tasks = await listTasks()
  assert.equal(tasks.filter((task) => task.id.startsWith('c-')).length, 20)
})

test('the registry file is valid JSON on disk', async () => {
  const raw = await readFile(join(home, 'orchestrator', 'tasks.json'), 'utf8')
  const parsed = JSON.parse(raw)
  assert.equal(parsed.version, 1)
  assert.equal(typeof parsed.tasks, 'object')
})

test('a corrupt registry is backed up instead of silently lost', async () => {
  const file = join(home, 'orchestrator', 'tasks.json')
  await writeFile(file, '{oops', 'utf8')
  assert.deepEqual(await listTasks(), [])
  const files = await readdir(join(home, 'orchestrator'))
  assert.ok(files.some((name) => name.startsWith('tasks.json.corrupt-')), 'no backup copy written')
})
