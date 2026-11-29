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
const ctx = {
  tools: { register: (definition) => tools.set(definition.name, definition) },
  logger: { info() {}, warn() {} },
  inject: (names, callback) => {
    if (names.includes('agents')) return callback({ agents: { get: () => ({ status: 'idle' }) } })
    if (names.includes('systemPrompt')) return callback({ systemPrompt: { section: () => () => {} } })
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
