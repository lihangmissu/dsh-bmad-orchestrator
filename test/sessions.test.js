import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bmad-hub-sessions-'))
process.env.DSH_HOME = home

const sessionsDir = join(home, 'storages', 'session_projcache', 'sessions')
await mkdir(sessionsDir, { recursive: true })

const project = 'D:\\workspace\\dsh-projects\\demo'
const other = 'D:\\workspace\\dsh-projects\\other'

async function writeSession(id, { cwd = project, lastPromptAt = 0, title = null, subagent = false, emptySubagent = false, archived = false }) {
  const rows = {
    workingDirectory: { val: cwd },
    sessionListMetadata: { val: { lastPromptAt } },
  }
  if (title !== null) rows.title = { val: title }
  if (emptySubagent) rows.subagent = { val: {} }
  if (subagent) rows.subagent = { val: { identity: { mode: 'continuable' } } }
  const record = { identity: { cwd, createdAt: lastPromptAt }, rows }
  await writeFile(join(sessionsDir, `${id}.json`), JSON.stringify({ version: 7, record }), 'utf8')
  return { id, archived }
}

const b = await writeSession('b-older', { lastPromptAt: 100, title: 'B' })
const a = await writeSession('a-newer', { lastPromptAt: 200, title: 'A' })
await writeSession('c-subagent', { lastPromptAt: 300, subagent: true })
await writeSession('h-main-empty', { lastPromptAt: 50, emptySubagent: true, title: 'H' })
await writeSession('d-archived', { lastPromptAt: 400, archived: true })
await writeSession('e-other', { cwd: other, lastPromptAt: 500 })
await writeSession('g-root', { cwd: 'D:\\workspace\\dsh-projects', lastPromptAt: 250, title: 'Root' })
await writeSession('f-project-archive-only', { cwd: 'D:\\workspace\\dsh-projects\\archived-only', lastPromptAt: 10 })

await writeFile(join(home, 'storages', 'workspace.json'), JSON.stringify({
  global: { archivedSessionIds: ['d-archived', 'f-project-archive-only'] },
}), 'utf8')

const { findSessionForProject, sessionCandidatesForProject, sessionsIndex } = await import('../lib/sessions.js')

test('the index skips subagent sessions but keeps main sessions with an empty projection', async () => {
  const ids = (await sessionsIndex()).map((session) => session.id)
  assert.ok(ids.includes('a-newer'))
  assert.ok(ids.includes('h-main-empty'))
  assert.ok(!ids.includes('c-subagent'))
})

test('the newest non-archived session in the project directory wins', async () => {
  const match = await findSessionForProject(project)
  assert.equal(match.id, a.id)
  assert.equal(match.title, 'A')
})

test('another directory does not match', async () => {
  assert.equal((await findSessionForProject(other)).id, 'e-other')
  assert.equal(await findSessionForProject('D:\\workspace\\dsh-projects\\none'), undefined)
})

test('an archived session is still returned when it is the only one', async () => {
  const match = await findSessionForProject('D:\\workspace\\dsh-projects\\archived-only')
  assert.equal(match.id, 'f-project-archive-only')
  assert.equal(match.archived, true)
})

test('b-older is never returned while a newer non-archived session exists', async () => {
  const match = await findSessionForProject(project)
  assert.notEqual(match.id, b.id)
})

test('candidates include the project and its workspace directory, newest first', async () => {
  const candidates = await sessionCandidatesForProject(project)
  assert.deepEqual(candidates.slice(0, 3).map((session) => session.id), ['g-root', 'a-newer', 'b-older'])
  assert.ok(!candidates.some((session) => session.id === 'c-subagent'))
})
