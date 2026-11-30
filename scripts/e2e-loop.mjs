/**
 * End-to-end loop acceptance: real project, real BMAD setup, real tool handlers.
 *
 * Run with `node scripts/e2e-loop.mjs`. It copies the plugin beside a stub of the
 * host-only `@deepseek-ai/dsh-tools`, creates a project through `bmad_task_init`
 * (uv + bundled skills), writes a two-ticket tree, then drives
 * start → checkpoint → no-work checkpoint → work → checkpoint.
 */
import { cp, mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const sandbox = await mkdtemp(join(tmpdir(), 'bmad-e2e-'))
const home = await mkdtemp(join(tmpdir(), 'bmad-e2e-home-'))
const projectsRoot = join(sandbox, 'projects')
process.env.DSH_HOME = home

await cp(pluginRoot, sandbox, {
  recursive: true,
  filter: (source) => !source.includes('node_modules') && !source.includes(`${join(pluginRoot, 'test')}`) && !source.includes(`${join(pluginRoot, 'skills')}`),
})
await mkdir(join(sandbox, 'node_modules', '@deepseek-ai', 'dsh-tools'), { recursive: true })
await writeFile(join(sandbox, 'node_modules', '@deepseek-ai', 'dsh-tools', 'package.json'),
  JSON.stringify({ name: '@deepseek-ai/dsh-tools', version: '0.0.0', type: 'module', exports: './index.js' }), 'utf8')
await writeFile(join(sandbox, 'node_modules', '@deepseek-ai', 'dsh-tools', 'index.js'),
  'export function defineTool(definition) { return definition }\nexport class ToolArgsError extends Error {}\n', 'utf8')

const load = (relative) => import(pathToFileURL(join(sandbox, relative)).href)
const { apply } = await load('index.js')
const { readRun, findTicket } = await load('lib/dshloop.js')

const tools = new Map()
const ctx = {
  tools: { register: (definition) => tools.set(definition.name, definition) },
  logger: { info() {}, warn() {} },
  inject: (names, callback) => {
    if (names.includes('agents')) return callback({ agents: { get: () => undefined } })
    if (names.includes('systemPrompt')) return callback({ systemPrompt: { section: () => () => {} } })
    return undefined
  },
}
apply(ctx, {
  projectsRoot,
  bmadSkillPath: join(pluginRoot, 'skills', 'bmad'),
  maxTickets: 5,
  maxAttempts: 4,
  review: 'required',
  epicGate: false,
})

const exec = { agent: { id: 'session-e2e' }, signal: { throwIfAborted() {} } }
const call = (name, args) => tools.get(name).execute(args, exec)
const assert = (condition, message) => { if (!condition) throw new Error(message) }

const init = await call('bmad_task_init', { title: 'Loop e2e', brief: 'two ticket end-to-end acceptance', mode: 'loop' })
const taskId = /t-[a-z0-9-]+/.exec(init)[0]
const task = JSON.parse(await readFile(join(home, 'orchestrator', 'tasks.json'), 'utf8')).tasks[taskId]
assert(task !== undefined, 'task record missing')
assert(existsSync(join(task.path, '_bmad', 'method', 'scripts', 'tickets.py')), 'BMAD was not installed')

const out = join(task.path, '_bmad-output', 'initiative-e2e')
const epic = join(out, 'tickets', 'epic-e2e')
await mkdir(join(epic, 'tickets'), { recursive: true })
await writeFile(join(task.path, '_bmad', 'custom', 'config.user.toml'), '[core]\nactive_initiative = "initiative-e2e"\n', 'utf8')
await writeFile(join(task.path, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(0)"' } }), 'utf8')
await writeFile(join(out, 'initiative-e2e.md'), [
  '---', 'type: initiative', 'title: Loop e2e', 'refined: true', 'risk: low', '---', '',
  '# Loop e2e', '', '## Requirements', '', '- R1: two small tickets.',
].join('\n'), 'utf8')
await writeFile(join(out, 'tickets', 'tickets.toml'), [
  '[[epic]]', 'id = 1', 'slug = "epic-e2e"', 'title = "E2E"', 'description = "two tickets"', 'covers = ["R1"]',
].join('\n'), 'utf8')
await writeFile(join(epic, 'epic-e2e.md'), [
  '---', 'type: epic', 'title: E2E', 'refined: true', 'risk: low', '---', '', '# E2E', '', '## Requirements', '', '- R1: two small tickets.',
].join('\n'), 'utf8')
await writeFile(join(epic, 'tickets', 'tickets.toml'), [
  '[[entry]]', 'id = 1', 'type = "story"', 'title = "Write first"', 'description = "create a.txt"', 'verify = "a.txt exists"', 'risk = "low"', '',
  '[[entry]]', 'id = 2', 'type = "story"', 'title = "Write second"', 'description = "create b.txt"', 'verify = "b.txt exists"', 'risk = "low"',
].join('\n'), 'utf8')
for (const [file, title] of [['story-one.md', 'Write first'], ['story-two.md', 'Write second']]) {
  await writeFile(join(epic, 'tickets', file), [
    '---', 'refined: true', 'hitl: false', 'risk: low', '---', '', `# ${title}`, '', 'Create the file named in the ticket.',
  ].join('\n'), 'utf8')
}
const { spawnSync } = await import('node:child_process')
const git = (...args) => spawnSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@local', ...args], { cwd: task.path, encoding: 'utf8' })
assert(git('add', '-A').status === 0, 'git add failed')
assert(git('commit', '-q', '-m', 'plan: two tickets').status === 0, 'git commit failed')
console.log('· project created and two tickets planned')

const start = await call('bmad_loop_start', { taskId })
assert(start.includes('subagent('), 'start did not return a delegation')
console.log('· loop started with a delegation for ticket 1')

await writeFile(join(task.path, 'a.txt'), 'first\n', 'utf8')
const plan1 = await findTicket(task.path, join(pluginRoot, 'skills'), '1.1')
assert(plan1.ok === true, 'find 1.1 failed: ' + JSON.stringify(plan1))
await writeFile(plan1.plan, '---\nticket: 1\nstatus: draft\n---\n\n# plan\n', 'utf8')
const draftGate = await call('bmad_loop_checkpoint', { taskId, summary: 'add a.txt' })
assert(draftGate.includes('未通过校验'), `draft plan was accepted: ${draftGate}`)
assert(/plan 状态是 draft/.test(draftGate), `draft gate message missing: ${draftGate}`)
console.log('· draft plan rejected')
await writeFile(plan1.plan, '---\nticket: 1\nstatus: built\n---\n\n# plan\n', 'utf8')
const gate = await call('bmad_loop_checkpoint', { taskId, summary: 'add a.txt' })
assert(gate.includes('review=required'), `review gate did not fire: ${gate}`)
console.log('· review gate refused a checkpoint without an artifact')

await mkdir(join(task.path, 'docs', 'reviews'), { recursive: true })
await writeFile(join(task.path, 'docs', 'reviews', '1.1-review.md'), [
  '---', 'verdict: pass', 'reviewer: independent', '---', '',
  'Ticket 1.1 review. The change adds a.txt only; no unrelated edits, no secret material, evidence matches the ticket. '.repeat(3),
].join('\n'), 'utf8')
const done1 = await call('bmad_loop_checkpoint', { taskId, summary: 'add a.txt', reviewFile: 'docs/reviews/1.1-review.md' })
assert(done1.includes('已完成并通过校验'), `checkpoint 1 failed: ${done1}`)
assert(done1.includes('subagent('), 'checkpoint did not hand out ticket 2')
console.log('· ticket 1 committed with a review artifact, ticket 2 delegated')

const rejected = await call('bmad_loop_checkpoint', { taskId, summary: 'nothing' })
assert(rejected.includes('未通过校验'), `no-work checkpoint was not rejected: ${rejected}`)
console.log('· no-work checkpoint rejected')

await writeFile(join(task.path, 'b.txt'), 'second\n', 'utf8')
const plan2 = await findTicket(task.path, join(pluginRoot, 'skills'), '1.2')
assert(plan2.ok === true, 'find 1.2 failed: ' + JSON.stringify(plan2))
await writeFile(plan2.plan, '---\nticket: 2\nstatus: built\n---\n\n# plan\n', 'utf8')
const gate2 = await call('bmad_loop_checkpoint', { taskId, summary: 'add b.txt' })
assert(gate2.includes('review=required'), `review gate did not fire for ticket 2: ${gate2}`)
await writeFile(join(task.path, 'docs', 'reviews', '1.2-review.md'), [
  '---', 'verdict: pass', 'reviewer: independent', '---', '',
  'Ticket 1.2 review. Only b.txt was added; the diff is small, tests were not required, and no generated files leaked. '.repeat(3),
].join('\n'), 'utf8')
const done2 = await call('bmad_loop_checkpoint', { taskId, summary: 'add b.txt', reviewFile: 'docs/reviews/1.2-review.md' })
assert(done2.includes('已完成并通过校验'), `checkpoint 2 failed: ${done2}`)
assert(done2.includes('done') || done2.includes('没有可开工'), 'run did not close')

const run = readRun(task.path)
assert(run.status === 'done', `run not done: ${run.status}`)
assert(run.completed.length === 2, `expected 2 completed, got ${run.completed.length}`)
assert(Array.isArray(run.completed[0].verify) && run.completed[0].verify[0].includes('npm test'), 'auto-verify command was not recorded')
assert(typeof run.completed[0].commit === 'string' && run.completed[0].commit.length > 0, 'commit sha was not recorded')
assert(run.attempts['1.2'] === 2, `expected no-work plus review-miss attempts, got ${JSON.stringify(run.attempts)}`)
const log = git('log', '--oneline').stdout
assert((log.match(/ticket 1\./g) ?? []).length === 2, 'expected two ticket commits')
const bodies = git('log', '--format=%B').stdout
assert(bodies.includes('Bmad-Ticket: 1.1'), 'ticket commit trailer missing')
assert(/^Bmad-Plan: _bmad-output[\\/]/m.test(bodies), `Bmad-Plan trailer missing or not project-relative:\n${bodies}`)
assert(git('status', '--porcelain').stdout.trim() === '', 'worktree left dirty after the run')
console.log('· ticket 2 committed, run done, two ticket commits, attempts recorded, worktree clean')
console.log('\nE2E LOOP PASSED')



