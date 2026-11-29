import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bmad-hub-server-'))
process.env.DSH_HOME = home

const { putTask } = await import('../lib/store.js')
const { registerOverview, projectDetail, normalizeTicketAnswer } = await import('../lib/server.js')
const { writeRun, stateDir } = await import('../lib/dshloop.js')

const root = await mkdtemp(join(tmpdir(), 'bmad-hub-server-proj-'))
const projectDir = join(root, 'proj')
await mkdir(projectDir, { recursive: true })
const skillsRoot = join(root, 'no-skills')

const routes = []
registerOverview({ register: (route) => { routes.push(route); return () => {} } }, {
  projectsRoot: root,
  skillsRoot,
  getAgentStatus: (id) => (id === 's-live' ? 'running' : 'unknown'),
})

function call(route, req) {
  return new Promise((resolve) => {
    const res = {
      writeHead(code, headers) { this.code = code; this.headers = headers },
      end(body) { resolve({ code: this.code, headers: this.headers, body }) },
    }
    route.handler(req, res)
  })
}

const projectRoute = routes.find((route) => route.path === '/bmad-hub/api/project')
const overviewRoute = routes.find((route) => route.path === '/bmad-hub/api/overview')

function task(id, extra = {}) {
  const now = new Date().toISOString()
  return {
    id, title: id, path: projectDir, mode: 'bmad', status: 'created',
    createdAt: now, updatedAt: now, ...extra,
  }
}

test('a tickets.py domain error is reported, not shown as an empty board', () => {
  const answer = normalizeTicketAnswer({ ok: true, data: { error: 'no active initiative' } })
  assert.equal(answer.ok, false)
  assert.match(answer.error, /还没有 active initiative/)
  assert.deepEqual(answer.tickets, [])
})

test('ticket rows are normalized for the panel', () => {
  const answer = normalizeTicketAnswer({
    ok: true,
    data: { tickets: [{ ref: '1.1', title: 'a', state: 'in-progress', status: 'blocked', blocked_reason: 'wait', after: [1], refined: false }] },
  })
  assert.equal(answer.ok, true)
  assert.equal(answer.tickets[0].blockedReason, 'wait')
  assert.equal(answer.tickets[0].refined, false)
  assert.deepEqual(answer.tickets[0].after, [1])
})

test('a task without a session is never probed and reports unknown', async () => {
  const detail = await projectDetail(task('t-plain'), skillsRoot, () => { throw new Error('must not probe') })
  assert.equal(detail.sessionId, null)
  assert.equal(detail.sessionStatus, 'unknown')
})

test('a recorded session is probed with its id', async () => {
  const probed = []
  const detail = await projectDetail(task('t-live', { sessionId: 's-live' }), skillsRoot, (id) => { probed.push(id); return 'running' })
  assert.equal(detail.sessionStatus, 'running')
  assert.deepEqual(probed, ['s-live'])
})

test('the detail route answers 404 for unknown and prototype ids', async () => {
  const unknown = await call(projectRoute, { method: 'GET', url: '/bmad-hub/api/project?id=nope' })
  assert.equal(unknown.code, 404)
  const proto = await call(projectRoute, { method: 'GET', url: '/bmad-hub/api/project?id=constructor' })
  assert.equal(proto.code, 404)
})

test('two polls inside the cache window share one detail read', async () => {
  await putTask(task('t-cache', { sessionId: 's-cache' }))
  let probes = 0
  const routes2 = []
  registerOverview({ register: (route) => { routes2.push(route); return () => {} } }, {
    projectsRoot: root, skillsRoot, getAgentStatus: () => { probes += 1; return 'idle' },
  })
  const route = routes2.find((item) => item.path === '/bmad-hub/api/project')
  const first = await call(route, { method: 'GET', url: '/bmad-hub/api/project?id=t-cache' })
  const second = await call(route, { method: 'GET', url: '/bmad-hub/api/project?id=t-cache' })
  assert.equal(first.code, 200)
  assert.equal(second.code, 200)
  assert.equal(probes, 1)
})

test('the detail journal is capped at the newest 20 entries', async () => {
  const dir = join(root, 'journal-proj')
  await mkdir(dir, { recursive: true })
  for (let index = 0; index < 25; index += 1) {
    writeRun(dir, { id: 'run-j', status: 'done', completed: [], maxTickets: 5 }, { event: 'tick', ticket: String(index) })
  }
  const detail = await projectDetail(task('t-journal', { path: dir }), skillsRoot, () => 'unknown')
  assert.equal(detail.journal.length, 20)
  assert.equal(detail.journal[0].ticket, '5')
  assert.equal(detail.journal.at(-1).ticket, '24')
})

test('a JSON null run file does not break the detail', async () => {
  const dir = join(root, 'null-run')
  await mkdir(dir, { recursive: true })
  await mkdir(stateDir(dir), { recursive: true })
  await writeFile(join(stateDir(dir), 'run.json'), 'null', 'utf8')
  const detail = await projectDetail(task('t-null', { path: dir }), skillsRoot, () => 'unknown')
  assert.equal(detail.run.status, null)
  const view = await call(overviewRoute, { method: 'GET' })
  assert.equal(view.code, 200)
})

test('the route refuses a non-loopback Host header', async () => {
  const denied = await call(overviewRoute, { method: 'GET', headers: { host: 'evil.example.com' } })
  assert.equal(denied.code, 403)
  assert.match(denied.body, /loopback/)
})

test('deferred tickets are reported by the detail route', async () => {
  const dir = join(root, 'deferred-run')
  await mkdir(dir, { recursive: true })
  writeRun(dir, {
    id: 'run-deferred', status: 'paused', maxTickets: 5, completed: [],
    deferred: [{ ref: '1.2', reason: 'verify failed' }],
  }, { event: 'deferred', ticket: '1.2' })
  const detail = await projectDetail(task('t-deferred', { path: dir }), skillsRoot, () => 'unknown')
  assert.equal(detail.run.deferred, 1)
  assert.deepEqual(detail.run.deferredRefs, ['1.2'])
})
