import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const home = await mkdtemp(join(tmpdir(), 'bmad-hub-server-'))
process.env.DSH_HOME = home

const { putTask } = await import('../lib/store.js')
const { registerOverview, projectDetail, projectArtifacts, handleAction, normalizeTicketAnswer } = await import('../lib/server.js')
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

test('a run whose ticket is building in a subagent is not reported as stalled', async () => {
  const dir = join(root, 'subagent-run')
  await mkdir(dir, { recursive: true })
  writeRun(dir, { id: 'run-sub', status: 'running', maxTickets: 5, completed: [], current: { ref: '1.1' } }, { event: 'start', ticket: '1.1' })
  const journal = join(stateDir(dir), 'journal.jsonl')
  const { readFile } = await import('node:fs/promises')
  const aged = (await readFile(journal, 'utf8')).replace(/"at":"[^"]+"/g, `"at":"${new Date(Date.now() - 60 * 60_000).toISOString()}"`)
  await writeFile(journal, aged, 'utf8')
  const child = [{ kind: 'child', id: 'c-1', label: 'ticket 1.1', activity: 'running' }]
  const busy = await projectDetail(task('t-sub', { path: dir, sessionId: 's-sub' }), skillsRoot, () => 'idle', () => child)
  assert.deepEqual(busy.inbox, [])
  assert.equal(busy.subagents[0].current, true)
  const idle = await projectDetail(task('t-sub', { path: dir, sessionId: 's-sub' }), skillsRoot, () => 'idle', () => [])
  assert.equal(idle.inbox[0]?.kind, 'stalled')
})

test('an epic boundary reads the retrospective the run located from the epic folder', async () => {
  const dir = join(root, 'epic-run')
  const retro = join(dir, 'elsewhere', 'epic-x', 'epic-x-retrospective.md')
  await mkdir(join(dir, 'elsewhere', 'epic-x'), { recursive: true })
  await writeFile(retro, '---\nverdict: rejected\n---\n', 'utf8')
  writeRun(dir, {
    id: 'run-epic', status: 'awaiting-operator', awaitingKind: 'epic', epicPending: 'epic-x', epicRetrospective: retro,
    maxTickets: 5, completed: [],
  }, { event: 'awaiting-epic', epic: 'epic-x' })
  const detail = await projectDetail(task('t-epic', { path: dir }), skillsRoot, () => 'unknown')
  assert.match(JSON.stringify(detail.inbox), /rejected/)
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

test('standalone epic status flows through normalizeTicketAnswer and progress', () => {
  const open = normalizeTicketAnswer({
    ok: true,
    data: {
      container_type: 'epic', folder: 'epic-solo', container_status: '',
      counts: { total: 1, done: 1 },
      tickets: [{ ref: '1', title: 'one', state: 'done', status: 'done', epic: 'epic-solo', refined: true }],
    },
  })
  assert.equal(open.ok, true)
  assert.equal(open.epics.length, 1)
  assert.equal(open.epics[0].slug, 'epic-solo')
  assert.equal(open.epics[0].status, '')
  assert.equal(open.progress.epics, 1)
  const closed = normalizeTicketAnswer({
    ok: true,
    data: {
      container_type: 'epic', folder: 'epic-solo', container_status: 'done',
      counts: { total: 1, done: 1 },
      tickets: [{ ref: '1', title: 'one', state: 'done', status: 'done', epic: 'epic-solo', refined: true }],
    },
  })
  assert.equal(closed.epics[0].status, 'done')
})

test('completed ticket evidence and set-aside info are exposed in run summary', async () => {
  const dir = join(root, 'evidence-run')
  await mkdir(dir, { recursive: true })
  writeRun(dir, {
    id: 'run-ev', status: 'done', maxTickets: 5,
    completed: [{
      ref: '1.1', title: 'Core', epic: 'epic-a', at: '2026-12-01T10:00:00.000Z',
      summary: 'built core', commit: 'abc1234567890', verify: ['npm test → ok'],
      review: { route: 'thorough', lenses: ['blind-hunter', 'edge-case-hunter'], followupCycles: 1 },
      deferredHarvested: 2, warnings: ['oversized'],
    }],
    setAside: [{ ref: '1.2', reason: 'failed', preserved: ['attempt-preserve/1.2-x'] }],
  }, { event: 'run-done' })
  const detail = await projectDetail(task('t-ev', { path: dir, adopted: true }), skillsRoot, () => 'unknown')
  assert.equal(detail.adopted, true)
  assert.equal(detail.run.completed.length, 1)
  assert.equal(detail.run.completed[0].commit, 'abc1234567890')
  assert.equal(detail.run.completed[0].review.followupCycles, 1)
  assert.equal(detail.run.completed[0].deferredHarvested, 2)
  assert.deepEqual(detail.run.setAside[0].preserved, ['attempt-preserve/1.2-x'])
})

test('artifacts route reads TASK.md, deferred ledger, retrospectives and git commits', async () => {
  const { execFileSync } = await import('node:child_process')
  const dir = join(root, 'artifacts-proj')
  await mkdir(join(dir, '_bmad-output', 'initiative-a', 'tickets', 'epic-a'), { recursive: true })
  await writeFile(join(dir, 'TASK.md'), '# Demo Task\n\nAll good.\n', 'utf8')
  await writeFile(join(dir, '_bmad-output', 'initiative-a', 'deferred-work.md'), '# Deferred\n- item 1\n', 'utf8')
  await writeFile(join(dir, '_bmad-output', 'initiative-a', 'tickets', 'epic-a', 'epic-a-retrospective.md'), '---\nverdict: accepted\n---\n# Retro\n', 'utf8')
  execFileSync('git', ['init', '-q'], { cwd: dir })
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=tester', '-c', 'user.email=t@local', 'commit', '-q', '-m', 'init demo'], { cwd: dir })
  await putTask(task('t-art', { path: dir }))

  const artRoute = routes.find((route) => route.path === '/bmad-hub/api/artifacts')
  const res = await call(artRoute, { method: 'GET', url: '/bmad-hub/api/artifacts?id=t-art' })
  assert.equal(res.code, 200)
  const body = JSON.parse(res.body)
  assert.match(body.taskDoc.content, /Demo Task/)
  assert.match(body.deferredDoc.content, /item 1/)
  assert.equal(body.retrospectives.length, 1)
  assert.equal(body.retrospectives[0].verdict, 'accepted')
  assert.equal(body.git.commits.length, 1)
  assert.equal(body.git.commits[0].subject, 'init demo')
  assert.equal(body.git.dirtyCount, 0)

  const missing = await call(artRoute, { method: 'GET', url: '/bmad-hub/api/artifacts?id=nope' })
  assert.equal(missing.code, 404)
})

test('action route enforces POST, loopback and CSRF header, and supports archive/unarchive/stop_loop', async () => {
  const actionRoute = routes.find((route) => route.path === '/bmad-hub/api/action')
  assert.equal((await call(actionRoute, { method: 'GET' })).code, 405)
  assert.equal((await call(actionRoute, { method: 'POST', headers: {} })).code, 403)
  assert.equal((await call(actionRoute, {
    method: 'POST', headers: { 'x-dsh-bmad-action': '1', origin: 'https://evil.example' },
  })).code, 403)

  const dir = join(root, 'action-proj')
  await mkdir(dir, { recursive: true })
  writeRun(dir, {
    id: 'run-act', status: 'running', maxTickets: 5, completed: [],
    current: { ref: '1.1', title: 'One' }, owner: 's-live',
  }, { event: 'start', ticket: '1.1' })
  await putTask(task('t-act', { path: dir, status: 'running', sessionId: 's-live' }))

  // Cannot archive while running.
  const archBlocked = await handleAction({ action: 'archive', id: 't-act' })
  assert.equal(archBlocked.status, 409)

  // Stopping while owner is visibly working asks for force first.
  const stopNeedsForce = await handleAction({ action: 'stop_loop', id: 't-act' }, { getAgentStatus: () => 'running' })
  assert.equal(stopNeedsForce.status, 409)
  assert.equal(stopNeedsForce.payload.needsForce, true)

  // Force stop succeeds through HTTP route with proper headers.
  const stopForced = await call(actionRoute, {
    method: 'POST',
    headers: { 'x-dsh-bmad-action': '1', origin: 'http://127.0.0.1:23626' },
    body: { action: 'stop_loop', id: 't-act', force: true },
  })
  assert.equal(stopForced.code, 200)

  // Now archive and unarchive work, and overview counts/filters archived projects.
  const archived = await handleAction({ action: 'archive', id: 't-act' })
  assert.equal(archived.status, 200)
  assert.equal(archived.payload.status, 'archived')

  const ovDefault = JSON.parse((await call(overviewRoute, { method: 'GET', url: '/bmad-hub/api/overview?refresh=1' })).body)
  assert.equal(ovDefault.projects.some((p) => p.id === 't-act'), false)
  assert.ok(ovDefault.archivedCount >= 1)

  const ovAll = JSON.parse((await call(overviewRoute, { method: 'GET', url: '/bmad-hub/api/overview?includeArchived=1' })).body)
  assert.equal(ovAll.projects.some((p) => p.id === 't-act' && p.status === 'archived'), true)

  const unarchived = await handleAction({ action: 'unarchive', id: 't-act' })
  assert.equal(unarchived.status, 200)
  assert.equal(unarchived.payload.status, 'stopped')
})
