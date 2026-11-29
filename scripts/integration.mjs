/**
 * End-to-end check of the deterministic core, without a DSH host:
 * scaffold a real project (_bmad via bmad setup), create a real ticket tree,
 * run start → work → checkpoint primitives, and read the result back through
 * the same progress/overview code the panel uses.
 *
 * Run: node test/integration.mjs
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'

const skillsRoot = join(process.env.USERPROFILE ?? process.env.HOME, '.agents', 'skills')
const bmadSkillPath = join(skillsRoot, 'bmad')
process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'bmad-hub-e2e-home-'))

const { scaffoldProject, commitBaseline } = await import('../lib/scaffold.js')
const { commitTicket, gitState, markTicket, nextTickets, readRun, writeRun, acquireProject, stateDir, workChanged } = await import('../lib/dshloop.js')
const { projectProgress } = await import('../lib/progress.js')
const { putTask } = await import('../lib/store.js')
const { registerOverview } = await import('../lib/server.js')

const root = await mkdtemp(join(tmpdir(), 'bmad-hub-e2e-'))
const log = (message) => process.stdout.write(`· ${message}\n`)

try {
  log('scaffolding a real project (bmad setup)…')
  const scaffold = await scaffoldProject({
    projectsRoot: root,
    title: 'Integration demo',
    brief: 'Create greeting.txt.',
    mode: 'loop',
    slug: 'integration-demo',
    bmadSkillPath,
  })
  assert.equal(scaffold.bmadInstalled, true, `bmad setup failed: ${scaffold.warnings.join('; ')}`)
  const dir = scaffold.dir
  const baseline = await commitBaseline(dir)
  assert.equal(baseline.ok, true, `initial commit failed: ${baseline.error}`)
  log(`project ready: ${dir}`)

  // A minimal v7 ticket tree: one initiative, one epic, one ready story.
  const out = join(dir, '_bmad-output')
  await mkdir(join(out, 'initiative-demo', 'tickets', 'epic-alpha', 'tickets'), { recursive: true })
  await writeFile(join(dir, '_bmad', 'custom', 'config.user.toml'), '[core]\nactive_initiative = "initiative-demo"\n', 'utf8')
  await writeFile(join(out, 'initiative-demo', 'initiative-demo.md'), [
    '---', 'type: initiative', 'title: Demo initiative', 'refined: true', 'risk: low', '---', '',
    '# Demo initiative', '', '## Description', '', 'A fixture initiative.', '',
    '## Requirements', '', '- R1 (E01): the demo story works.', '',
  ].join('\n'), 'utf8')
  await writeFile(join(out, 'initiative-demo', 'tickets', 'tickets.toml'), [
    '[[epic]]', 'id = 1', 'slug = "epic-alpha"', 'title = "Demo epic"',
    'description = "Everything in the demo epic works."', 'covers = ["R1"]', '',
  ].join('\n'), 'utf8')
  await writeFile(join(out, 'initiative-demo', 'tickets', 'epic-alpha', 'epic-alpha.md'), [
    '---', 'type: epic', 'title: Demo epic', 'refined: true', 'risk: low', '---', '',
    '# Demo epic', '', '## Description', '', 'One story.', '',
  ].join('\n'), 'utf8')
  await writeFile(join(out, 'initiative-demo', 'tickets', 'epic-alpha', 'tickets', 'tickets.toml'), [
    '[[entry]]', 'id = 1', 'type = "story"', 'title = "Write the greeting"',
    'description = "A greeting file exists and says hello."',
    'verify = "`greeting.txt` contains hello."', 'risk = "low"', '',
  ].join('\n'), 'utf8')
  await writeFile(join(out, 'initiative-demo', 'tickets', 'epic-alpha', 'tickets', 'story-write-greeting.md'), [
    '---', 'id: 1', 'type: story', 'title: Write the greeting', 'refined: true', 'hitl: false', 'risk: low', '---', '',
    '# Write the greeting', '', '## Description', '', 'Create `greeting.txt` with `hello`.', '',
    '## Requirements', '', 'Verify: `greeting.txt` contains hello.', '',
  ].join('\n'), 'utf8')
  execFileSync('git', ['add', '-A'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'tickets'], { cwd: dir })
  log('ticket tree written')

  const listing = await nextTickets(dir, skillsRoot)
  assert.equal(listing.ok, true, `next failed: ${listing.error}`)
  assert.equal(listing.ready.length, 1, `expected one ready ticket, got ${JSON.stringify(listing)}`)
  assert.equal(listing.ready[0].ref, '1.1')
  log(`next ticket: ${listing.ready[0].ref}`)

  const before = await projectProgress(dir, { skillsRoot })
  assert.equal(before.planned, true)
  assert.equal(before.total, 1)
  assert.equal(before.percent, 0)

  const head = await gitState(dir)
  assert.ok(head && head.head, 'git baseline missing')
  // No work yet: the checkpoint decision must be "nothing changed".
  const stillClean = await gitState(dir)
  assert.equal(workChanged({ baseline: head.head, baselineStatus: head.status }, stillClean), false)
  // An untracked file is evidence even before a commit.
  await writeFile(join(dir, 'scratch.txt'), 'wip\n', 'utf8')
  const dirty = await gitState(dir)
  assert.equal(workChanged({ baseline: head.head, baselineStatus: head.status }, dirty), true)
  execFileSync('git', ['add', 'scratch.txt'], { cwd: dir })
  execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '-m', 'wip'], { cwd: dir })
  log('worktree evidence check ok')
  const run = {
    id: 'run-e2e',
    startedAt: new Date().toISOString(),
    maxTickets: 2,
    status: 'running',
    completed: [],
    attempts: {},
    current: { ref: '1.1', title: 'Write the greeting', startedAt: new Date().toISOString(), baseline: head.head },
  }
  writeRun(dir, run, { event: 'start', ticket: '1.1' })
  assert.equal(acquireProject(dir) !== undefined, true)
  log('run started')

  // Simulate the agent's work, then let the orchestrator own the commit.
  await writeFile(join(dir, 'greeting.txt'), 'hello\n', 'utf8')
  const committed = await commitTicket(dir, '1.1', 'Write the greeting')
  assert.equal(committed.ok, true, `commit failed: ${committed.error}`)
  assert.equal(committed.committed, true)
  log(`orchestrator commit: ${committed.sha?.slice(0, 7)}`)

  const changed = await gitState(dir)
  assert.notEqual(changed.head, head.head, 'worktree verification would not detect the change')

  const marked = await markTicket(dir, skillsRoot, '1.1', 'done')
  assert.equal(marked.ok, true, `mark failed: ${JSON.stringify(marked)}`)
  const refused = await markTicket(dir, skillsRoot, '9.9', 'done')
  assert.equal(refused.ok, false, `an unknown ref must fail, got ${JSON.stringify(refused)}`)
  log('board write accepted; unknown ref refused')
  run.completed.push({ ref: '1.1', title: 'Write the greeting', at: new Date().toISOString(), summary: 'greeting.txt' })
  run.current = undefined
  run.status = 'done'
  writeRun(dir, run, { event: 'run-done' })
  log('ticket marked done')

  const after = await projectProgress(dir, { skillsRoot })
  assert.equal(after.done, 1)
  assert.equal(after.percent, 100)
  assert.deepEqual(readRun(dir).completed.map((item) => item.ref), ['1.1'])
  const journal = await readFile(join(stateDir(dir), 'journal.jsonl'), 'utf8')
  assert.equal(journal.trim().split('\n').length, 2)
  log(`progress: ${after.done}/${after.total} (${after.percent}%)`)

  // Panel API over the same data.
  await putTask({
    id: 't-e2e', title: 'Integration demo', brief: 'x', slug: 'integration-demo', path: dir,
    mode: 'loop', status: 'done', sessionId: 'session-e2e',
    createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  })
  const routes = []
  registerOverview({ register: (route) => { routes.push(route); return () => {} } }, {
    projectsRoot: root, skillsRoot, getAgentStatus: () => 'running',
  })
  const call = (route, req) => new Promise((resolve) => {
    const res = {
      writeHead(code, headers) { this.code = code; this.headers = headers },
      end(body) { resolve({ code: this.code, headers: this.headers, body }) },
    }
    route.handler(req, res)
  })

  const overviewRoute = routes.find((route) => route.path === '/bmad-hub/api/overview')
  const response = await call(overviewRoute, { method: 'GET' })
  assert.equal(response.code, 200)
  assert.equal(response.headers['content-type'], 'application/json; charset=utf-8')
  const payload = JSON.parse(response.body)
  assert.equal(payload.projects.length, 1)
  assert.equal(payload.projects[0].progress.percent, 100)
  assert.equal(payload.projects[0].loop.count, 1)
  log('panel overview API ok')

  const projectRoute = routes.find((route) => route.path === '/bmad-hub/api/project')
  const detailResponse = await call(projectRoute, { method: 'GET', url: '/bmad-hub/api/project?id=t-e2e' })
  assert.equal(detailResponse.code, 200)
  const detail = JSON.parse(detailResponse.body)
  assert.equal(detail.title, 'Integration demo')
  assert.equal(detail.tickets.length, 1)
  assert.equal(detail.tickets[0].ref, '1.1')
  assert.equal(detail.run.count, 1)
  assert.ok(Array.isArray(detail.journal) && detail.journal.length === 2)
  assert.equal(detail.sessionStatus, 'running')
  assert.ok(detail.board, 'board missing')
  assert.deepEqual(detail.board.epics.map((epic) => epic.slug), ['epic-alpha'])
  assert.equal(detail.board.totals.tickets, 1)
  assert.equal(detail.board.totals.done, 1)
  assert.equal(detail.board.initiative.type, 'initiative')
  assert.ok(detail.board.initiative.folder)
  log('panel detail API ok')

  process.stdout.write('\nALL INTEGRATION CHECKS PASSED\n')
} finally {
  await rm(root, { recursive: true, force: true })
  await rm(process.env.DSH_HOME, { recursive: true, force: true })
}
