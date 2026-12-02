import test from 'node:test'
import assert from 'node:assert/strict'
import { cp, mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, dirname } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const sandbox = await mkdtemp(join(tmpdir(), 'bmad-hub-tools-'))
const home = await mkdtemp(join(tmpdir(), 'bmad-hub-tools-home-'))
process.env.DSH_HOME = home

// Copy the plugin beside a stub of the only external import, so index.js can be
// imported and its handlers driven without a DSH host.
await cp(pluginRoot, sandbox, {
  recursive: true,
  filter: (source) => !source.includes('node_modules') && !source.includes(`${join(pluginRoot, 'test')}`),
})
await mkdir(join(sandbox, 'node_modules', '@deepseek-ai', 'dsh-tools'), { recursive: true })
await writeFile(join(sandbox, 'node_modules', '@deepseek-ai', 'dsh-tools', 'package.json'),
  JSON.stringify({ name: '@deepseek-ai/dsh-tools', version: '0.0.0', type: 'module', exports: './index.js' }), 'utf8')
await writeFile(join(sandbox, 'node_modules', '@deepseek-ai', 'dsh-tools', 'index.js'), [
  'export function defineTool(definition) { return definition }',
  'export class ToolArgsError extends Error {}',
  '',
].join('\n'), 'utf8')

const load = (relative) => import(pathToFileURL(join(sandbox, relative)).href)
const store = await load('lib/store.js')
const { writeRun } = await load('lib/dshloop.js')
const { apply } = await load('index.js')

const tools = new Map()
const agentStatus = {}
// Answers the next gate card; the default mirrors a host where no answerer accepts.
const questions = {
  asked: [],
  answer: undefined,
  async ask(request) {
    this.asked.push(request)
    if (typeof this.answer === 'function') return this.answer(request)
    if (this.answer === undefined) throw Object.assign(new Error('no answerer'), { code: 'NO_PROVIDER' })
    return this.answer
  },
}
const ctx = {
  tools: { register: (definition) => tools.set(definition.name, definition) },
  logger: { info() {}, warn() {} },
  inject: (names, callback) => {
    if (names.includes('agents')) return callback({ agents: { get: (id) => (agentStatus[id] === 'gone' ? undefined : { status: agentStatus[id] ?? 'idle' }) } })
    if (names.includes('systemPrompt')) return callback({ systemPrompt: { section: () => () => {} } })
    if (names.includes('userQuestions')) return callback({ userQuestions: questions })
    return undefined
  },
}
apply(ctx, { projectsRoot: join(sandbox, 'projects') })

const projectDir = join(sandbox, 'projects', 'demo')
await mkdir(projectDir, { recursive: true })
await writeFile(join(projectDir, 'TASK.md'), '# demo\n\n- 状态：created\n\n## 结果\n\n_pending_\n', 'utf8')

const now = new Date().toISOString()
const record = {
  id: 't-tool', title: 'Tool test', path: projectDir, mode: 'bmad', status: 'created',
  createdAt: now, updatedAt: now, sessionId: 'session-tool',
}
await store.putTask(record)

const exec = { agent: { id: 'session-tool' }, signal: { throwIfAborted() {} } }
const run = (name, args) => tools.get(name).execute(args, exec)

test('the plugin registers its tools', () => {
  for (const name of ['bmad_task_init', 'bmad_task_list', 'bmad_task_get', 'bmad_task_archive', 'bmad_task_finish', 'bmad_loop_start', 'bmad_loop_checkpoint', 'bmad_loop_state', 'bmad_loop_stop']) {
    assert.ok(tools.has(name), `${name} not registered`)
  }
})

test('bmad_task_list reports the stored project', async () => {
  const text = await run('bmad_task_list', {})
  assert.match(text, /t-tool/)
  assert.match(text, /Tool test/)
})

test('bmad_loop_stop clears a paused run and blocks the task', async () => {
  writeRun(projectDir, {
    id: 'run-tool', status: 'paused', maxTickets: 5, completed: [],
    attempts: {}, current: { ref: '1.1', title: 'x', startedAt: now, baseline: null },
  }, { event: 'start', ticket: '1.1' })
  const text = await run('bmad_loop_stop', { taskId: 't-tool', reason: 'test' })
  assert.match(text, /已停止/)
  const task = await store.getTask('t-tool')
  assert.equal(task.status, 'stopped')
  const { readRun } = await load('lib/dshloop.js')
  assert.equal(readRun(projectDir).status, 'stopped')
  assert.equal(readRun(projectDir).current, undefined)
})

test('bmad_loop_stop refuses a finished run', async () => {
  writeRun(projectDir, { id: 'run-done', status: 'done', maxTickets: 5, completed: [] }, { event: 'run-done' })
  const text = await run('bmad_loop_stop', { taskId: 't-tool' })
  assert.match(text, /已 done/)
})

test('bmad_task_archive hides the task', async () => {
  const text = await run('bmad_task_archive', { taskId: 't-tool' })
  assert.match(text, /已归档/)
  assert.equal((await store.getTask('t-tool')).status, 'archived')
})

test('bmad_task_rename names the project', async () => {
  const text = await run('bmad_task_rename', { taskId: 't-tool', name: 'My Project' })
  assert.match(text, /My Project/)
  assert.equal((await store.getTask('t-tool')).name, 'My Project')
})

test('bmad_task_finish writes TASK.md and closes the task', async () => {
  await store.patchTask('t-tool', { status: 'created' })
  const text = await run('bmad_task_finish', { taskId: 't-tool', summary: 'shipped' })
  assert.match(text, /已标记完成/)
  const { readFile } = await import('node:fs/promises')
  const taskFile = await readFile(join(projectDir, 'TASK.md'), 'utf8')
  assert.match(taskFile, /^- 状态：done$/m)
  assert.match(taskFile, /shipped/)
})

test('bmad_task_finish keeps a written 结果 and commits only TASK.md', async () => {
  const { spawnSync } = await import('node:child_process')
  const { readFile } = await import('node:fs/promises')
  const dir = join(sandbox, 'projects', 'finished')
  await mkdir(dir, { recursive: true })
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', ...args], { cwd: dir, encoding: 'utf8' })
  git('init', '-q')
  git('config', 'user.name', 'Ada')
  git('config', 'user.email', 'ada@example.com')
  await writeFile(join(dir, 'TASK.md'), '# done\n\n- 状态：created\n\n## 结果\n\n**交付物**\n\n- the detailed write-up\n', 'utf8')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  await writeFile(join(dir, 'notes.txt'), 'a person is editing this\n', 'utf8')
  await store.putTask({ ...record, id: 't-finished', path: dir, status: 'created' })

  const text = await run('bmad_task_finish', { taskId: 't-finished', summary: 'one line' })
  assert.match(text, /保留原样/)
  assert.match(text, /已单独提交/)
  const taskFile = await readFile(join(dir, 'TASK.md'), 'utf8')
  assert.match(taskFile, /^- 状态：done$/m)
  assert.match(taskFile, /the detailed write-up/)
  assert.doesNotMatch(taskFile, /one line/)
  assert.match(git('log', '-1', '--format=%an|%B').stdout, /^Ada \(BMAD\)\|task: done\n\nBmad-Task: t-finished/)
  assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n'), ['TASK.md'])
  assert.equal(git('status', '--porcelain').stdout.trim(), '?? notes.txt')
})

test('bmad_task_finish refuses while the loop is running', async () => {
  await store.patchTask('t-tool', { status: 'created' })
  writeRun(projectDir, {
    id: 'run-live', status: 'running', maxTickets: 5, completed: [], attempts: {}, current: { ref: '1.1' },
  }, { event: 'start', ticket: '1.1' })
  await assert.rejects(run('bmad_task_finish', { taskId: 't-tool', summary: 'x' }), /loop 还在运行/)
  writeRun(projectDir, { id: 'run-live', status: 'stopped', maxTickets: 5, completed: [] }, { event: 'stopped' })
})

test('archive remembers the previous status and unarchive restores it', async () => {
  await store.patchTask('t-tool', { status: 'done' })
  await run('bmad_task_archive', { taskId: 't-tool' })
  assert.equal((await store.getTask('t-tool')).previousStatus, 'done')
  await run('bmad_task_unarchive', { taskId: 't-tool' })
  assert.equal((await store.getTask('t-tool')).status, 'done')
})

const { readRun } = await load('lib/dshloop.js')
const { APPROVE, GATE_QUESTION_ID, HOLD } = await load('lib/gate.js')
// Each card test starts from a fresh answerer, so one failing test cannot leak its answer into the next.
const awaitDone = () => {
  questions.asked = []
  questions.answer = undefined
  writeRun(projectDir, {
    id: 'run-gate', status: 'awaiting-operator', awaitingKind: 'done', doneCheckpointRef: '1.2', maxTickets: 5, attempts: {},
    completed: [{ ref: '1.2', commit: '5d1eaaff378f1b41', verify: ['python -m unittest → ok'] }],
  }, { event: 'awaiting-done-checkpoint', ticket: '1.2' })
}
const answer = (selected, custom) => ({ answers: [{ id: GATE_QUESTION_ID, selected, ...(custom ? { custom } : {}) }] })

test('a gate with no card answerer keeps the text gate', async () => {
  awaitDone()
  questions.asked = []
  questions.answer = undefined
  const text = await run('bmad_loop_start', { taskId: 't-tool' })
  assert.equal(questions.asked.length, 1)
  assert.equal(questions.asked[0].agent, exec.agent)
  assert.match(questions.asked[0].questions[0].detail, /提交：5d1eaaff378f/)
  assert.match(text, /approveDone: true/)
  assert.doesNotMatch(text, /审批卡/)
  assert.equal(readRun(projectDir).status, 'awaiting-operator')
})

test('holding on the card keeps the run paused and passes the note on', async () => {
  awaitDone()
  questions.answer = answer([HOLD])
  assert.match(await run('bmad_loop_start', { taskId: 't-tool' }), /选择先停在这里/)
  questions.answer = answer([], '输出格式不对')
  assert.match(await run('bmad_loop_start', { taskId: 't-tool' }), /留言：「输出格式不对」/)
  assert.equal(readRun(projectDir).status, 'awaiting-operator')
  assert.equal(readRun(projectDir).awaitingKind, 'done')
})

test('approving on the card clears the gate the way approveDone does and moves on', async () => {
  awaitDone()
  questions.answer = answer([APPROVE.done])
  const text = await run('bmad_loop_start', { taskId: 't-tool' })
  assert.match(text, /用户已在审批卡上批准 ticket 1\.2 的落地检查/)
  const after = readRun(projectDir)
  assert.equal(after.awaitingKind, undefined)
  assert.equal(after.doneCheckpointRef, undefined)
  const { readJournal } = await load('lib/server.js')
  assert.ok((await readJournal(projectDir)).some((entry) => entry.event === 'done-checkpoint-cleared'))
  questions.answer = undefined
})

test('an unanswered card closes before the tool times out and leaves the text gate', async (t) => {
  awaitDone()
  t.mock.timers.enable({ apis: ['setTimeout'] })
  let opened
  const shown = new Promise((resolve) => { opened = resolve })
  questions.answer = ({ signal }) => new Promise((_resolve, reject) => {
    signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })))
    opened()
  })
  const pending = run('bmad_loop_start', { taskId: 't-tool' })
  await shown
  t.mock.timers.tick(900_000)
  const text = await pending
  assert.equal(tools.get('bmad_loop_start').timeoutMs, 900_000)
  assert.match(text, /审批卡等了约 14 分钟没人回答/)
  assert.match(text, /不要代为批准，也不要换别的方式另问一遍/)
  assert.match(text, /approveDone: true/)
  assert.equal(readRun(projectDir).status, 'awaiting-operator')
  questions.answer = undefined
})

test('a host below subagent depth 2 refuses the loop before it touches the project', async () => {
  const shallow = new Map()
  apply({
    ...ctx,
    get: (service) => (service === 'subagents' ? { resolveMaxDepth: () => 1 } : undefined),
    tools: { register: (definition) => shallow.set(definition.name, definition) },
  }, { projectsRoot: join(sandbox, 'projects') })
  const before = JSON.stringify(readRun(projectDir))
  const text = await shallow.get('bmad_loop_start').execute({ taskId: 't-tool' }, exec)
  assert.match(text, /层数上限是 1/)
  assert.equal(JSON.stringify(readRun(projectDir)), before)
})

const other = { agent: { id: 'session-other' }, signal: { throwIfAborted() {} } }
const liveRun = () => writeRun(projectDir, {
  id: 'run-live', status: 'running', maxTickets: 5, completed: [], attempts: {},
  current: { ref: '1.1', title: 'x', startedAt: now, baseline: null },
}, { event: 'start', ticket: '1.1' })
const settle = async () => {
  for (const id of Object.keys(agentStatus)) delete agentStatus[id]
  writeRun(projectDir, { id: 'run-live', status: 'stopped', maxTickets: 5, completed: [] }, { event: 'stopped' })
  await store.patchTask('t-tool', { sessionId: 'session-tool' })
}
/** The tools on a host whose subagents service lists `children` under every session, as DSH does. */
const withSubagents = (children = []) => {
  const hosted = new Map()
  apply({
    ...ctx,
    get: (service) => (service === 'subagents' ? { resolveMaxDepth: () => 2, listDescendants: () => children } : undefined),
    tools: { register: (definition) => hosted.set(definition.name, definition) },
  }, { projectsRoot: join(sandbox, 'projects') })
  return hosted
}

test('bmad_task_list shows the panel name a user would say', async () => {
  await store.patchTask('t-tool', { name: '记账小工具' })
  const text = await run('bmad_task_list', {})
  assert.match(text, /记账小工具（Tool test）/)
})

test('another session cannot start or close a ticket while the owning session is still at work', async (t) => {
  t.after(settle)
  liveRun()
  agentStatus['session-tool'] = 'running'
  const before = JSON.stringify(readRun(projectDir))
  assert.match(await tools.get('bmad_loop_start').execute({ taskId: 't-tool' }, other), /正在另一个会话里做/)
  assert.match(await tools.get('bmad_loop_checkpoint').execute({ taskId: 't-tool' }, other), /正在另一个会话里做/)
  assert.match(await tools.get('bmad_task_get').execute({ taskId: 't-tool' }, other), /正在另一个会话里做/)
  assert.equal(JSON.stringify(readRun(projectDir)), before)
  assert.equal((await store.getTask('t-tool')).sessionId, 'session-tool')
})

test('a subagent still building under the owning session also counts as at work', async (t) => {
  t.after(settle)
  liveRun()
  const busy = new Map()
  apply({
    ...ctx,
    get: (service) => (service === 'subagents'
      ? { resolveMaxDepth: () => 2, listDescendants: () => [{ kind: 'child', id: 'child-1', label: 'ticket 1.1', activity: 'running' }] }
      : undefined),
    tools: { register: (definition) => busy.set(definition.name, definition) },
  }, { projectsRoot: join(sandbox, 'projects') })
  assert.match(await busy.get('bmad_loop_checkpoint').execute({ taskId: 't-tool' }, other), /正在另一个会话里做/)
})

for (const [state, status] of [['idle', 'idle'], ['closed or not loaded since a restart', 'gone']]) {
  test(`a new session takes over a run whose session is ${state}, and owns it from then on`, async (t) => {
    t.after(settle)
    liveRun()
    agentStatus['session-tool'] = status
    const hosted = withSubagents([])
    const text = await hosted.get('bmad_loop_start').execute({ taskId: 't-tool' }, other)
    assert.match(text, /那个会话已经停了/)
    assert.match(text, /先 bmad_loop_checkpoint 验收/)
    const taken = readRun(projectDir)
    assert.equal(taken.owner, 'session-other')
    assert.equal(taken.current.takenOver, true)
    assert.equal((await store.getTask('t-tool')).sessionId, 'session-other')
    const detail = await hosted.get('bmad_task_get').execute({ taskId: 't-tool' }, other)
    assert.match(detail, /loop：running · 当前 ticket 1\.1/)
    assert.match(detail, /bmad_loop_start 会接着跑/)

    agentStatus['session-other'] = 'running'
    agentStatus['session-tool'] = 'idle'
    const before = JSON.stringify(readRun(projectDir))
    assert.match(await hosted.get('bmad_loop_checkpoint').execute({ taskId: 't-tool' }, exec), /正在另一个会话里做/)
    assert.equal(JSON.stringify(readRun(projectDir)), before, 'the session that came back changed the run it no longer owns')
  })
}

test('when DSH cannot tell whether the owner runs, only the person\'s word hands the run over', async (t) => {
  t.after(settle)
  liveRun()
  agentStatus['session-tool'] = 'idle'
  const before = JSON.stringify(readRun(projectDir))
  const refused = await tools.get('bmad_loop_start').execute({ taskId: 't-tool' }, other)
  assert.match(refused, /看不出那个会话是否还在运行/)
  assert.match(refused, /takeover: true/)
  assert.match(await tools.get('bmad_loop_checkpoint').execute({ taskId: 't-tool' }, other), /看不出那个会话是否还在运行/)
  assert.equal(JSON.stringify(readRun(projectDir)), before)
  const taken = await tools.get('bmad_loop_start').execute({ taskId: 't-tool', takeover: true }, other)
  assert.match(taken, /先 bmad_loop_checkpoint 验收/)
  assert.equal(readRun(projectDir).owner, 'session-other')
})

test('a takeover is checked inside the lock against the run on disk, not a stale record', async (t) => {
  t.after(settle)
  liveRun()
  const run = readRun(projectDir)
  writeRun(projectDir, { ...run, owner: 'session-third' }, { event: 'takeover', from: 'session-tool', to: 'session-third' })
  agentStatus['session-tool'] = 'idle'
  agentStatus['session-third'] = 'running'
  const hosted = withSubagents([])
  assert.match(await hosted.get('bmad_loop_checkpoint').execute({ taskId: 't-tool' }, other), /正在另一个会话里做/)
  assert.equal(readRun(projectDir).owner, 'session-third')
})

test('a session refused the run puts up no second approval card for it', async (t) => {
  t.after(settle)
  awaitDone()
  agentStatus['session-tool'] = 'running'
  questions.answer = answer([APPROVE.done])
  const before = JSON.stringify(readRun(projectDir))
  assert.match(await tools.get('bmad_loop_start').execute({ taskId: 't-tool' }, other), /正在另一个会话里做/)
  assert.equal(questions.asked.length, 0)
  assert.equal(JSON.stringify(readRun(projectDir)), before)
  questions.answer = undefined
})

test('stopping is the person\'s call: refused while the owner visibly works, allowed when DSH cannot tell', async (t) => {
  t.after(settle)
  liveRun()
  agentStatus['session-tool'] = 'running'
  assert.match(await tools.get('bmad_loop_stop').execute({ taskId: 't-tool' }, other), /正在另一个会话里做/)
  assert.equal(readRun(projectDir).status, 'running')
  agentStatus['session-tool'] = 'idle'
  assert.match(await tools.get('bmad_loop_stop').execute({ taskId: 't-tool' }, other), /已停止/)
  assert.equal(readRun(projectDir).status, 'stopped')
})

test('bmad_task_get tells a new session how to add work to a finished project', async () => {
  const detail = await tools.get('bmad_task_get').execute({ taskId: 't-tool' }, other)
  assert.match(detail, /working_directory 进入项目目录/)
  assert.match(detail, /交给 bmad-agent-po 加进这个项目的 ticket 树/)
  // t-tool is a bmad-mode project: the session is told the user decides each step.
  assert.match(detail, /bmad 模式：用户在场，每一步由用户决定/)
  assert.match(detail, /然后停下，等用户说开始/)
  assert.match(detail, /不要把整张 ticket 交给 subagent/)
})

test('bmad_task_adopt refuses what it cannot adopt safely and never registers a repository twice', async () => {
  assert.ok(tools.has('bmad_task_adopt'))
  await assert.rejects(run('bmad_task_adopt', { path: 'relative/shop' }), /绝对路径/)
  assert.match(await run('bmad_task_adopt', { path: join(sandbox, 'projects') }), /放 BMAD 项目的根目录/)
  assert.match(await run('bmad_task_adopt', { path: join(projectDir, 'inner') }), /嵌套/)
  const again = await run('bmad_task_adopt', { path: `${projectDir}/` })
  assert.match(again, /已经接入过：任务 t-tool/)
  assert.equal((await store.listTasks()).filter((task) => task.path === projectDir).length, 1)
})

test('finishing an adopted repository leaves its TASK.md alone', async () => {
  const repo = join(sandbox, 'adopted-repo')
  await mkdir(repo, { recursive: true })
  await writeFile(join(repo, 'TASK.md'), '# theirs\n', 'utf8')
  await store.putTask({ id: 't-adopted', title: 'shop', name: 'shop', path: repo, mode: 'bmad', status: 'created', adopted: true, createdAt: now, updatedAt: now })
  const text = await run('bmad_task_finish', { taskId: 't-adopted', summary: 'done' })
  assert.match(text, /不写 TASK\.md/)
  const { readFile } = await import('node:fs/promises')
  assert.equal(await readFile(join(repo, 'TASK.md'), 'utf8'), '# theirs\n')
  assert.match(await run('bmad_task_get', { taskId: 't-adopted' }), /AGENTS\.md（有的话）/)
})
