/**
 * End-to-end recovery acceptance: real project, real BMAD setup, real tool handlers.
 *
 * Run with `node scripts/e2e-recovery.mjs`. Each block is one project over a
 * one- or two-epic ticket tree:
 *  - a ticket deferred after its retries leaves no files behind for the next commit;
 *  - a worker that rewrites the project's test script cannot turn a failure into a pass;
 *  - an exhausted ticket without defer pauses on disk, and `bmad_loop_start` resumes it
 *    with a fresh round of attempts over a committed tree and a re-armed plan;
 *  - a plan the build skill itself blocked pauses for a person instead of retrying;
 *  - commits the build skill made land as one ticket commit with trailers;
 *  - a host subagent depth below 2 refuses a subagent loop;
 *  - follow-up reviews stop at maxReviewCycles and land with a warning;
 *  - switching active_initiative mid-run pauses instead of moving trees;
 *  - a bmad-mode project is not run unattended until the user agrees, once: without a card the
 *    loop refuses and changes nothing, `approveLoop` or the card turns the project to loop mode,
 *    and a card that agrees carries on to the next gate in the same call;
 *  - a new project ignores a BMAD workspace above it (7.1 `core.standalone`); a repository that
 *    inherits its output folder from one is refused before a run is created;
 *  - an unrefined plan_checkpoint ticket is planned first and waits for approval;
 *  - the first ready ticket decides: a refined plan_checkpoint ticket holds the run, a hitl
 *    ticket is skipped with a note and waited on once it is the only one left;
 *  - a done_checkpoint ticket waits for a person after it lands;
 *  - approving a done checkpoint on its card carries on to the next ticket's plan card,
 *    and approving that dispatches the build, all in one call;
 *  - a card answered so late that the call has under a minute left leaves the next gate as text;
 *  - `review: required` is read as `always`; `review: off` lands a plan without lenses;
 *  - a planning leg that builds past its halt pauses, uncommitted and uncharged;
 *  - a run that could not resolve its ticket is reported, not retried;
 *  - a review that did not converge is handed to an attended bmad-build;
 *  - an epic waits for its retrospective, which is committed; a rejected verdict is
 *    shown, the run waits for the user to close the epic, and no card is asked;
 *  - a done_checkpoint on an epic's last ticket is checked before the epic boundary;
 *  - an epic the user dropped releases the run without a retrospective;
 *  - a project missing the bmad-build-auto override gets one, committed on its own;
 *  - a standalone epic (the container is the epic itself, as Sofia plans a small project)
 *    stops at its boundary too, even when the run's ticket limit is reached on its last ticket;
 *  - a session that stopped mid-ticket is taken over by another: the half-done work is
 *    judged without spending an attempt, and the stopped session cannot drive it again.
 */
import { cp, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { spawnSync } from 'node:child_process'

const pluginRoot = dirname(dirname(fileURLToPath(import.meta.url)))
const sandbox = await mkdtemp(join(tmpdir(), 'bmad-recovery-'))
const home = await mkdtemp(join(tmpdir(), 'bmad-recovery-home-'))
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
const { readJournal } = await load('lib/server.js')
const assert = (condition, message) => { if (!condition) throw new Error(message) }

/**
 * A fresh plugin instance with its own config, and a planned two-ticket project.
 * `secondEpic` puts ticket Two in its own epic; `questions` stands in for DSH's card service.
 */
async function plannedProject(title, config, { subagents, agents, oneEntry = [], oneLeaf = [], twoEntry = [], twoLeaf = [], secondEpic = false, standalone = false, questions, mode = 'loop' } = {}) {
  const tools = new Map()
  const ctx = {
    get: (service) => (service === 'subagents' ? subagents : undefined),
    tools: { register: (definition) => tools.set(definition.name, definition) },
    logger: { info() {}, warn() {} },
    inject: (names, callback) => {
      if (names.includes('systemPrompt')) return callback({ systemPrompt: { section: () => () => {} } })
      if (names.includes('userQuestions') && questions !== undefined) return callback({ userQuestions: questions })
      if (names.includes('agents') && agents !== undefined) return callback({ agents: { get: (id) => (id in agents ? { status: agents[id] } : undefined) } })
      return undefined
    },
  }
  apply(ctx, { projectsRoot: join(sandbox, 'projects'), bmadSkillPath: join(pluginRoot, 'skills', 'bmad'), epicGate: false, maxAttempts: 2, ...config })
  const exec = { agent: { id: 'session-recovery' }, signal: { throwIfAborted() {} } }
  const call = (name, args) => tools.get(name).execute(args, exec)
  const callAs = (session, name, args) => tools.get(name).execute(args, { ...exec, agent: { id: session } })

  const init = await call('bmad_task_init', { title, brief: title, mode })
  const taskId = /t-[a-z0-9-]+/.exec(init)?.[0]
  if (taskId === undefined) throw new Error(`bmad_task_init failed: ${init}`)
  // The reply names the project's mode and what it asks of the session, and only that mode's.
  const attended = init.includes('等用户说开始') && init.includes('不要把整张 ticket 交给 subagent')
  if (attended !== (mode === 'bmad')) throw new Error(`bmad_task_init described the wrong mode for a ${mode} project: ${init}`)
  const dir = JSON.parse(await readFile(join(home, 'orchestrator', 'tasks.json'), 'utf8')).tasks[taskId].path
  const git = (...args) => spawnSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@local', ...args], { cwd: dir, encoding: 'utf8' })
  const planWriter = (ticketOf) => async (ref, status, extra = []) => {
    const found = await findTicket(dir, join(pluginRoot, 'skills'), ref)
    assert(found.ok === true, `find ${ref} failed: ${JSON.stringify(found)}`)
    const finished = status === 'built' || status === 'done'
    const fields = finished ? ['review: quick', 'lenses_ran: [adversarial]', ...extra] : extra
    await writeFile(found.plan, ['---', `ticket: ${ticketOf(ref)}`, `status: ${status}`, ...fields, '---', '', '# plan', ''].join('\n'), 'utf8')
    return found.plan
  }
  if (standalone) {
    // The tree Sofia writes for a small project: the active container is one epic, its entries are the tickets.
    const out = join(dir, '_bmad-output', 'epic-solo')
    await mkdir(join(out, 'tickets'), { recursive: true })
    await writeFile(join(dir, '_bmad', 'custom', 'config.user.toml'), '[core]\nactive_initiative = "epic-solo"\n', 'utf8')
    await writeFile(join(out, 'epic-solo.md'), '---\ntype: epic\ntitle: Solo\nrefined: true\nrisk: low\n---\n\n# Solo\n\n## Requirements\n\n- R1: two tickets.\n', 'utf8')
    await writeFile(join(out, 'tickets', 'tickets.toml'), [
      '[[entry]]', 'id = 1', 'type = "story"', 'title = "One"', 'description = "x"', 'verify = "x"', 'risk = "low"', '',
      '[[entry]]', 'id = 2', 'type = "story"', 'title = "Two"', 'description = "y"', 'verify = "y"', 'risk = "low"', 'after = [1]', '',
    ].join('\n'), 'utf8')
    for (const [id, name] of [[1, 'One'], [2, 'Two']]) {
      await writeFile(join(out, 'tickets', `story-${name.toLowerCase()}.md`), ['---', `id: ${id}`, 'type: story', `title: ${name}`, 'refined: true', 'hitl: false', 'risk: low', '---', '', `# ${name}`, ''].join('\n'), 'utf8')
    }
    return { call, callAs, taskId, dir, out, git, setPlan: planWriter((ref) => ref) }
  }
  const out = join(dir, '_bmad-output', 'initiative-r')
  const epic = join(out, 'tickets', 'epic-r')
  await mkdir(join(epic, 'tickets'), { recursive: true })
  await writeFile(join(dir, '_bmad', 'custom', 'config.user.toml'), '[core]\nactive_initiative = "initiative-r"\n', 'utf8')
  await writeFile(join(out, 'initiative-r.md'), '---\ntype: initiative\ntitle: R\nrefined: true\nrisk: low\n---\n\n# R\n\n## Requirements\n\n- R1: two tickets.\n', 'utf8')
  const epics = secondEpic ? [['epic-r', 1, 'R'], ['epic-s', 2, 'S']] : [['epic-r', 1, 'R']]
  await writeFile(join(out, 'tickets', 'tickets.toml'), epics.map(([slug, id, name]) =>
    `[[epic]]\nid = ${id}\nslug = "${slug}"\ntitle = "${name}"\ndescription = "tickets"\ncovers = ["R1"]\n`).join('\n'), 'utf8')
  const two = ['[[entry]]', `id = ${secondEpic ? 1 : 2}`, 'type = "story"', 'title = "Two"', 'description = "y"', 'verify = "y"', 'risk = "low"', ...twoEntry, '']
  const one = ['[[entry]]', 'id = 1', 'type = "story"', 'title = "One"', 'description = "x"', 'verify = "x"', 'risk = "low"', ...oneEntry, '']
  for (const [slug, , name] of epics) {
    const folder = join(out, 'tickets', slug)
    await mkdir(join(folder, 'tickets'), { recursive: true })
    await writeFile(join(folder, `${slug}.md`), `---\ntype: epic\ntitle: ${name}\nrefined: true\nrisk: low\n---\n\n# ${name}\n\n## Requirements\n\n- R1: two tickets.\n`, 'utf8')
    const entries = slug === 'epic-r' ? (secondEpic ? one : [...one, ...two]) : two
    await writeFile(join(folder, 'tickets', 'tickets.toml'), entries.join('\n'), 'utf8')
  }
  const leaves = [['epic-r', 'story-one.md', 'One', oneLeaf], [secondEpic ? 'epic-s' : 'epic-r', 'story-two.md', 'Two', twoLeaf]]
  for (const [slug, file, name, extra] of leaves) {
    const fields = extra.length > 0 ? extra : ['refined: true']
    await writeFile(join(out, 'tickets', slug, 'tickets', file), ['---', ...fields, 'hitl: false', 'risk: low', '---', '', `# ${name}`, ''].join('\n'), 'utf8')
  }
  return { call, callAs, taskId, dir, out, git, setPlan: planWriter((ref) => ref.split('.')[1]) }
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Defer rollback', { autoVerify: false })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'half-broken.txt'), 'failed attempt of 1.1\n', 'utf8')
  await setPlan('1.1', 'draft')
  await call('bmad_loop_checkpoint', { taskId })
  const deferred = await call('bmad_loop_checkpoint', { taskId })
  assert(deferred.includes('已标记 blocked 并跳过'), `1.1 was not deferred: ${deferred}`)
  assert(deferred.includes('attempt-preserve'), `deferral did not name the preserved ref: ${deferred}`)
  assert(git('status', '--porcelain').stdout.trim() === '', 'tree not clean after the deferral')
  const preserved = git('for-each-ref', '--format=%(refname)', 'refs/heads/attempt-preserve/', 'refs/attempt-preserve-dirty/').stdout.trim().split('\n')
  assert(preserved.some((ref) => git('show', `${ref}:half-broken.txt`).stdout === 'failed attempt of 1.1\n'), `failed attempt was not preserved: ${preserved}`)
  assert(!existsSync(join(dir, 'half-broken.txt')), 'the failed attempt was left in the tree')
  console.log('· deferred ticket preserved on a ref, tree rolled back')

  await writeFile(join(dir, 'b.txt'), 'ticket 2\n', 'utf8')
  await setPlan('1.2', 'built')
  const done = await call('bmad_loop_checkpoint', { taskId, summary: 'b' })
  assert(done.includes('已完成并通过校验'), `1.2 failed: ${done}`)
  const files = git('log', '-1', '--name-only', '--format=').stdout
  assert(files.includes('b.txt') && !files.includes('half-broken.txt'), `1.2 commit swallowed the failed attempt:\n${files}`)
  console.log('· next ticket commit carries only its own work')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Verify pinning', { autoVerify: true })
  await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node -e "process.exit(1)"' } }), 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'plan + failing test')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'b.txt'), 'x\n', 'utf8')
  await setPlan('1.1', 'built')
  await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'echo ok' } }), 'utf8')
  const gamed = await call('bmad_loop_checkpoint', { taskId })
  assert(gamed.includes('未通过校验') && gamed.includes('scripts.test'), `rewritten test script was accepted: ${gamed}`)
  assert(readRun(dir).completed.length === 0, 'a ticket was completed with a rewritten test script')
  console.log('· rewritten test script rejected')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Pause persists', { autoVerify: false, deferOnExhausted: false })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'x.txt'), 'x\n', 'utf8')
  await setPlan('1.1', 'draft')
  await call('bmad_loop_checkpoint', { taskId })
  await call('bmad_loop_checkpoint', { taskId })
  assert(readRun(dir).status === 'paused', `exhausted run not paused on disk: ${readRun(dir).status}`)
  await setPlan('1.1', 'built')
  const resumed = await call('bmad_loop_start', { taskId })
  assert(resumed.includes('继续 run'), `paused run did not resume: ${resumed}`)
  assert(resumed.includes('WIP 提交') && resumed.includes('plan 已从 built 改回 in-progress'), `resume did not prepare a fresh attempt: ${resumed}`)
  assert(git('status', '--porcelain').stdout.trim() === '', 'resume left the failed attempt uncommitted')
  const again = await call('bmad_loop_checkpoint', { taskId })
  assert(again.includes('第 1/2 次'), `resume did not grant a fresh round of attempts: ${again}`)
  await setPlan('1.1', 'built')
  const done = await call('bmad_loop_checkpoint', { taskId })
  assert(done.includes('已完成并通过校验'), `resumed ticket failed: ${done}`)
  console.log('· exhausted run paused on disk, resumed with a fresh round of attempts')
}

{
  const { call, taskId, dir, git } = await plannedProject('Skill escalation', { autoVerify: false })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  const found = await findTicket(dir, join(pluginRoot, 'skills'), '1.1')
  await writeFile(found.plan, '---\nticket: 1\nstatus: blocked\nblocked_reason: "intent gap: which currency?"\n---\n\n# plan\n', 'utf8')
  const escalated = await call('bmad_loop_checkpoint', { taskId })
  assert(escalated.includes('intent gap: which currency?') && readRun(dir).status === 'paused', `skill HALT was not an escalation: ${escalated}`)
  assert(readRun(dir).attempts?.['1.1'] === undefined, 'skill HALT was charged as a failed attempt')
  assert((await readFile(found.plan, 'utf8')).includes('which currency?'), 'the question for the person was erased')
  const rearm = spawnSync('uv', ['run', '--no-cache', join(dir, '_bmad', 'method', 'scripts', 'tickets.py'), '--project-root', dir, 'mark', '1.1', 'ready-for-dev'], { cwd: dir, encoding: 'utf8' })
  assert(rearm.status === 0, `re-arm failed: ${rearm.stderr}`)
  const resumed = await call('bmad_loop_start', { taskId })
  assert(resumed.includes('继续 run'), `escalated run did not resume after re-arm: ${resumed}`)
  console.log('· skill HALT paused for a person, kept its question, resumed after re-arm')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Skill commits', { autoVerify: false })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  const baseline = git('rev-parse', 'HEAD').stdout.trim()
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'feat: ticket one')
  await writeFile(join(dir, 'b.txt'), 'b\n', 'utf8')
  await setPlan('1.1', 'built')
  git('add', '-A'); git('commit', '-q', '-m', 'fix: review patch')
  const done = await call('bmad_loop_checkpoint', { taskId, summary: 'a' })
  assert(done.includes('已完成并通过校验'), `skill-committed ticket failed: ${done}`)
  assert(git('rev-parse', 'HEAD~1').stdout.trim() === baseline, 'the skill commits were not folded into one ticket commit')
  const message = git('log', '-1', '--format=%B').stdout
  assert(message.includes('- feat: ticket one') && message.includes('Bmad-Ticket: 1.1') && message.includes('Bmad-Plan:'), `ticket commit lost its trailers:\n${message}`)
  assert(git('status', '--porcelain').stdout.trim() === '', 'tree not clean after the ticket commit')
  console.log('· skill commits folded into one ticket commit with trailers')
}

{
  const { call, taskId } = await plannedProject('Depth preflight', { autoVerify: false }, { subagents: { resolveMaxDepth: () => 1 } })
  const refused = await call('bmad_loop_start', { taskId })
  assert(refused.includes('层数上限是 1'), `depth 1 did not refuse the loop: ${refused}`)
  console.log('· host depth 1 refuses a subagent loop before any work')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Review cap', { autoVerify: false, maxReviewCycles: 1 })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1.1', 'built', ['followup_review_recommended: true'])
  const first = await call('bmad_loop_checkpoint', { taskId })
  assert(first.includes('"review ticket 1.1"'), `first follow-up review not dispatched: ${first}`)
  const capped = await call('bmad_loop_checkpoint', { taskId })
  assert(capped.includes('已完成并通过校验') && capped.includes('复审已跑满 1 轮'), `review cap did not land with a warning: ${capped}`)
  assert(readRun(dir).completed[0].review.warning !== undefined, 'cap warning not recorded on the ticket')
  console.log('· follow-up reviews capped at maxReviewCycles, ticket landed with a warning')
}

{
  const { call, taskId, dir, git } = await plannedProject('Initiative pin', { autoVerify: false })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  assert(readRun(dir).initiative === 'initiative-r', `run did not pin its initiative: ${readRun(dir).initiative}`)
  await writeFile(join(dir, '_bmad', 'custom', 'config.user.toml'), '[core]\nactive_initiative = "somewhere-else"\n', 'utf8')
  const moved = await call('bmad_loop_checkpoint', { taskId })
  assert(moved.includes('somewhere-else') && readRun(dir).status === 'paused', `initiative switch did not pause: ${moved}`)
  const refused = await call('bmad_loop_start', { taskId })
  assert(refused.includes('initiative-r'), `start resumed on another initiative: ${refused}`)
  console.log('· active_initiative switch mid-run paused and refused to resume elsewhere')
}

const taskRecord = async (taskId) => JSON.parse(await readFile(join(home, 'orchestrator', 'tasks.json'), 'utf8')).tasks[taskId]

{
  // A project's mode says who decided how it is built. In bmad mode the user is present, so the
  // loop does not start on the model's own call: it says so, lists the tickets and changes nothing.
  const { call, taskId, dir, git } = await plannedProject('Mode consent', { autoVerify: false }, { mode: 'bmad' })
  const asked = await call('bmad_loop_start', { taskId })
  assert(asked.includes('是 bmad 模式') && asked.includes('- 1.1 One') && asked.includes('- 1.2 Two') && asked.includes('approveLoop: true') && !asked.includes('subagent('),
    `a bmad-mode project was run unattended without the user's consent: ${asked}`)
  assert(readRun(dir) === undefined, 'a run was created before the user agreed')
  assert((await taskRecord(taskId)).mode === 'bmad', 'the project left bmad mode without consent')
  assert(git('log', '-1', '--format=%s').stdout.trim() === 'chore: scaffold project' && git('status', '--porcelain').stdout.includes('_bmad-output/'),
    'the refused start committed something')
  const agreed = await call('bmad_loop_start', { taskId, approveLoop: true })
  assert(agreed.includes('subagent(') && readRun(dir).current?.ref === '1.1', `the user's consent did not start the loop: ${agreed}`)
  const record = await taskRecord(taskId)
  assert(record.mode === 'loop' && record.loopConsent?.via === 'parameter', `consent was not recorded on the project: ${JSON.stringify(record.loopConsent)}`)
  await call('bmad_loop_stop', { taskId })
  const again = await call('bmad_loop_start', { taskId })
  assert(again.includes('subagent(') && !again.includes('是 bmad 模式'), `a project already in loop mode was asked again: ${again}`)
  console.log('· a bmad-mode project refused an unasked loop and changed nothing; the user\'s consent started it, once')
}

{
  // With DSH's card service the person is asked directly. Holding keeps bmad mode and passes the note on;
  // agreeing starts the loop, and the first ticket's plan card is asked in the same call.
  const questions = {
    asked: [],
    answers: [],
    async ask({ questions: [question] }) {
      this.asked.push(question)
      return { answers: [{ id: question.id, ...this.answers.shift()(question) }] }
    },
  }
  const hold = () => ({ selected: [], custom: '先做第一张给我看' })
  const approve = (question) => ({ selected: [question.options[0].label] })
  const { call, taskId, dir, git } = await plannedProject('Mode card', { autoVerify: false }, {
    mode: 'bmad',
    oneEntry: ['plan_checkpoint = true'],
    oneLeaf: ['type: story', 'id: 1', 'title: One', 'refined: true'],
    questions,
  })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  questions.answers.push(hold)
  // The card is the person's answer: a caller passing approveLoop does not get past it.
  const held = await call('bmad_loop_start', { taskId, approveLoop: true })
  assert(questions.asked.length === 1 && questions.asked[0].header === 'BMAD 无人值守' && questions.asked[0].detail.includes('- 1.1 One（开工前要你批准）'),
    `the consent card was not asked or did not list the tickets: ${JSON.stringify(questions.asked)}`)
  assert(held.includes('留言：「先做第一张给我看」') && held.includes('bmad-build') && !held.includes('approveLoop') && readRun(dir) === undefined,
    `holding on the consent card did not keep the project in bmad mode: ${held}`)
  assert((await taskRecord(taskId)).mode === 'bmad', 'holding on the card changed the mode')
  questions.answers.push(approve, approve)
  const started = await call('bmad_loop_start', { taskId })
  assert(questions.asked.length === 3 && questions.asked[2].header === 'BMAD plan 审批', `the plan card did not follow the consent card: ${questions.asked.map((question) => question.header)}`)
  assert(started.includes('subagent(') && readRun(dir).status === 'running' && readRun(dir).current?.ref === '1.1', `agreeing on both cards did not dispatch 1.1: ${started}`)
  const record = await taskRecord(taskId)
  assert(record.mode === 'loop' && record.loopConsent?.via === 'card', `the card's consent was not recorded: ${JSON.stringify(record.loopConsent)}`)
  console.log('· the consent card held with a note, then agreed: the loop started and the plan card followed in the same call')
}

{
  // BMAD 7.1: a repository can inherit config from a workspace `_bmad/` (here linked with
  // `git config bmad.workspace`). A new project opts out with `core.standalone`; without it the
  // output folder would resolve outside the repository, so the loop refuses before creating a run.
  const { call, taskId, dir, git } = await plannedProject('Shared workspace', { autoVerify: false })
  const flag = join(dir, '_bmad', 'custom', 'config.toml')
  const team = join(dir, '_bmad', 'config.toml')
  const [flagText, teamText] = [await readFile(flag, 'utf8'), await readFile(team, 'utf8')]
  assert(/^standalone = true$/m.test(flagText), `a new project was not created standalone: ${flagText}`)
  assert(/^output_folder = /m.test(teamText), `a new project has no output folder of its own: ${teamText}`)
  const workspace = join(sandbox, 'workspace')
  await mkdir(join(workspace, '_bmad'), { recursive: true })
  await writeFile(join(workspace, '_bmad', 'config.toml'), '[core]\nproject_name = "workspace"\noutput_folder = "{project-root}/_bmad-output"\n', 'utf8')
  git('config', 'bmad.workspace', workspace.replace(/\\/g, '/'))
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  const own = await call('bmad_loop_start', { taskId })
  assert(own.includes('subagent(') && readRun(dir).current?.ref === '1.1', `a standalone project was held up by a linked workspace: ${own}`)
  await call('bmad_loop_stop', { taskId })

  await rm(flag)
  await writeFile(team, teamText.replace(/^output_folder = .*\r?\n/m, ''), 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'inherit the workspace')
  const before = JSON.stringify(readRun(dir))
  const shared = await call('bmad_loop_start', { taskId })
  assert(shared.includes('共享工作区') && shared.includes('core.output_folder') && shared.includes('standalone = true') && !shared.includes('subagent('),
    `a repository inheriting its output folder from a workspace was not refused: ${shared}`)
  assert(JSON.stringify(readRun(dir)) === before, 'the refused start changed the run')
  console.log('· a new project is standalone; one that inherits a workspace output folder is refused with the way out')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Planning leg', { autoVerify: false }, {
    oneEntry: ['plan_checkpoint = true'],
    oneLeaf: ['refined: false'],
  })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  const started = await call('bmad_loop_start', { taskId })
  assert(started.includes('ticket 1.1 Halt after planning.') && started.includes('"plan ticket 1.1"'), `unrefined plan_checkpoint was not sent to a planning leg: ${started}`)
  await setPlan('1.1', 'ready-for-dev')
  const planned = await call('bmad_loop_checkpoint', { taskId })
  assert(planned.includes('停在 ready-for-dev') && readRun(dir).status === 'awaiting-operator', `planning leg did not wait for approval: ${planned}`)
  assert(git('log', '-1', '--format=%s').stdout.trim() === 'plan', 'the planning leg committed something')
  const waiting = await call('bmad_loop_start', { taskId })
  assert(waiting.includes('approvePlan'), `start without approval went ahead: ${waiting}`)
  const approved = await call('bmad_loop_start', { taskId, approvePlan: true })
  assert(approved.includes('plan 已确认') && approved.includes('调用输入（invocation）是：ticket 1.1\n'), `approved plan did not dispatch the build leg: ${approved}`)
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1.1', 'built')
  const done = await call('bmad_loop_checkpoint', { taskId })
  assert(done.includes('已完成并通过校验'), `build leg after approval failed: ${done}`)
  console.log('· unrefined plan_checkpoint ticket planned first, waited for approval, then built')
}

{
  // BMAD's unattended guide: the first ready row decides. A refined plan_checkpoint ticket holds the
  // run where it stands, even though ticket 1.2 behind it needs no approval.
  const { call, taskId, dir, git } = await plannedProject('Plan first in line', { autoVerify: false }, {
    oneEntry: ['plan_checkpoint = true'],
    oneLeaf: ['type: story', 'id: 1', 'title: One', 'refined: true'],
  })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  const held = await call('bmad_loop_start', { taskId })
  assert(readRun(dir).awaitingKind === 'plan' && readRun(dir).current?.ref === '1.1' && !held.includes('subagent('),
    `a refined plan_checkpoint ticket first in line did not hold the run: ${held}`)
  const approved = await call('bmad_loop_start', { taskId, approvePlan: true })
  assert(approved.includes('plan 已确认') && approved.includes('调用输入（invocation）是：ticket 1.1\n'), `the approved story did not dispatch 1.1: ${approved}`)
  console.log('· a refined plan_checkpoint ticket first in line held the run instead of being passed over')
}

{
  // The same guide skips a hitl row and says so; when only that row is left, the run waits for the person.
  const { call, taskId, dir, git, setPlan } = await plannedProject('Hitl first in line', { autoVerify: false }, {
    oneEntry: ['hitl = true'],
  })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  const started = await call('bmad_loop_start', { taskId })
  assert(readRun(dir).current?.ref === '1.2' && started.includes('subagent(') && started.includes('已跳过 HITL ticket 1.1'),
    `a hitl ticket first in line was not skipped with a note: ${started}`)
  assert((await readJournal(dir)).some((entry) => entry.event === 'start' && entry.skippedHitl?.includes('1.1')), 'the skipped hitl ticket was not journalled')
  await writeFile(join(dir, 'b.txt'), 'b\n', 'utf8')
  await setPlan('1.2', 'built')
  const landed = await call('bmad_loop_checkpoint', { taskId })
  assert(readRun(dir).awaitingKind === 'hitl' && readRun(dir).current?.ref === '1.1' && !landed.includes('subagent('),
    `with only the hitl ticket left the run did not wait for a person: ${landed}`)
  console.log('· a hitl ticket first in line was skipped with a note, then waited for a person once it was the only one left')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Done checkpoint', { autoVerify: false }, {
    oneEntry: ['done_checkpoint = true'],
  })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1.1', 'built')
  const landed = await call('bmad_loop_checkpoint', { taskId })
  assert(landed.includes('done_checkpoint') && !landed.includes('subagent('), `done_checkpoint did not hold the next ticket: ${landed}`)
  assert(readRun(dir).awaitingKind === 'done', 'run is not waiting on the done checkpoint')
  const held = await call('bmad_loop_start', { taskId })
  assert(held.includes('approveDone'), `start without approveDone went ahead: ${held}`)
  await call('bmad_loop_start', { taskId, approveDone: true })
  const next = await call('bmad_loop_start', { taskId })
  assert(next.includes('ticket 1.2') && next.includes('subagent('), `run did not continue after approveDone: ${next}`)
  console.log('· done_checkpoint ticket waited for a person, then the run continued')
}

{
  const questions = {
    asked: [],
    async ask({ questions: [question] }) {
      this.asked.push(question.header)
      return { answers: [{ id: question.id, selected: [question.options[0].label] }] }
    },
  }
  const { call, taskId, dir, git, setPlan } = await plannedProject('Card chain', { autoVerify: false }, {
    oneEntry: ['done_checkpoint = true'],
    twoEntry: ['plan_checkpoint = true'],
    twoLeaf: ['type: story', 'id: 2', 'title: Two', 'refined: true'],
    questions,
  })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1.1', 'built')
  const chained = await call('bmad_loop_checkpoint', { taskId })
  assert(questions.asked.length === 2, `expected a done card then a plan card, got: ${JSON.stringify(questions.asked)}\n${chained}`)
  assert(readRun(dir).status === 'running' && readRun(dir).current?.ref === '1.2', `the run did not carry on to 1.2: ${readRun(dir).status}`)
  assert(chained.includes('"ticket 1.2"') && chained.split('用户已在审批卡上批准').length === 3, `approving both cards did not dispatch 1.2: ${chained}`)
  console.log('· a done card then a plan card were answered in one call, and the next ticket was dispatched')
}

{
  // The first card is answered so late that the call has under a minute left: the next card must not open.
  const realNow = Date.now
  let skew = 0
  Date.now = () => realNow() + skew
  const questions = {
    asked: [],
    async ask({ questions: [question] }) {
      this.asked.push(question.header)
      skew = 810_000
      return { answers: [{ id: question.id, selected: [question.options[0].label] }] }
    },
  }
  try {
    const { call, taskId, dir, git, setPlan } = await plannedProject('Card deadline', { autoVerify: false }, {
      oneEntry: ['done_checkpoint = true'],
      twoEntry: ['plan_checkpoint = true'],
      twoLeaf: ['type: story', 'id: 2', 'title: Two', 'refined: true'],
      questions,
    })
    git('add', '-A'); git('commit', '-q', '-m', 'plan')
    await call('bmad_loop_start', { taskId })
    await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
    await setPlan('1.1', 'built')
    const late = await call('bmad_loop_checkpoint', { taskId })
    assert(questions.asked.length === 1, `a second card opened after the call's time ran out: ${JSON.stringify(questions.asked)}`)
    assert(readRun(dir).awaitingKind === 'plan' && late.includes('approvePlan'), `the plan gate did not fall back to text: ${late}`)
  } finally {
    Date.now = realNow
  }
  console.log('· a card answered late left the next gate as text instead of opening a card past the deadline')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Review required', { autoVerify: false, review: 'required' })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1.1', 'built')
  const forced = await call('bmad_loop_checkpoint', { taskId })
  assert(forced.includes('"review ticket 1.1"') && forced.includes('按 review: always'), `review: required did not force a review round: ${forced}`)
  const landed = await call('bmad_loop_checkpoint', { taskId })
  assert(landed.includes('已完成并通过校验'), `the reviewed ticket did not land: ${landed}`)
  console.log('· review: required is read as always and forces one follow-up review')
}

{
  const { call, taskId, dir, git } = await plannedProject('Review off', { autoVerify: false, review: 'off' })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  const found = await findTicket(dir, join(pluginRoot, 'skills'), '1.1')
  await writeFile(found.plan, '---\nticket: 1\nstatus: built\nreview: quick\nlenses_ran: []\n---\n\n# plan\n', 'utf8')
  const landed = await call('bmad_loop_checkpoint', { taskId })
  assert(landed.includes('已完成并通过校验'), `review: off still demanded review lenses: ${landed}`)
  console.log('· review: off lands a built plan without lenses')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Planning overran', { autoVerify: false }, { oneEntry: ['plan_checkpoint = true'] })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1.1', 'built')
  git('add', '-A'); git('commit', '-q', '-m', 'feat: built past the halt')
  const overran = await call('bmad_loop_checkpoint', { taskId })
  assert(readRun(dir).status === 'paused' && overran.includes('走到了 built'), `a planning leg that built anyway was not paused: ${overran}`)
  assert(git('log', '-1', '--format=%s').stdout.trim() === 'feat: built past the halt', 'the orchestrator committed over an overrun planning leg')
  assert(readRun(dir).attempts?.['1.1'] === undefined, 'an overrun planning leg was charged as a failed attempt')
  assert((await readJournal(dir)).some((entry) => entry.event === 'planning-overran'), 'the overrun was not journalled')
  console.log('· a planning leg that built past its halt paused for a person, uncommitted and uncharged')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Done before epic', { autoVerify: false, epicGate: true }, {
    secondEpic: true,
    oneEntry: ['done_checkpoint = true'],
  })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1.1', 'built')
  const landed = await call('bmad_loop_checkpoint', { taskId })
  assert(readRun(dir).awaitingKind === 'done' && landed.includes('epic 边界'), `the done checkpoint was skipped at the epic boundary: ${landed}`)
  await call('bmad_loop_start', { taskId, approveDone: true })
  const boundary = await call('bmad_loop_start', { taskId })
  assert(readRun(dir).awaitingKind === 'epic' && boundary.includes('bmad-retrospective -H epic-r') && !boundary.includes('subagent('),
    `after the done checkpoint the run skipped the epic boundary: ${boundary}`)
  console.log('· a done_checkpoint on the epic\'s last ticket was checked first, then the epic boundary held')
}

{
  const { call, taskId, dir, git } = await plannedProject('Override backfill', { autoVerify: false })
  const override = join(dir, '_bmad', 'custom', 'bmad-build-auto.toml')
  await rm(override, { force: true })
  await writeFile(join(home, 'no-excludes'), '', 'utf8')
  git('config', 'core.excludesFile', join(home, 'no-excludes'))
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  const started = await call('bmad_loop_start', { taskId })
  assert(started.includes('已补上') && existsSync(override) && started.includes('subagent('), `the missing override was not backfilled: ${started}`)
  assert(git('log', '-1', '--format=%s', '--', '_bmad/custom/bmad-build-auto.toml').stdout.trim() === 'chore(bmad): add bmad-build-auto review override',
    `the backfilled override was not committed on its own: ${started.split('\n')[0]}`)
  assert(git('status', '--porcelain').stdout.trim() === '', 'the backfill left the tree dirty')
  console.log('· a project missing the bmad-build-auto override got one, committed on its own')
}

{
  const { call, taskId, dir, out, git } = await plannedProject('Unresolved ticket', { autoVerify: false })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(out, 'bmad-build-auto-result-20261130-120000.md'), '# Result\n\nCould not resolve ticket 1.1.\n', 'utf8')
  const reported = await call('bmad_loop_checkpoint', { taskId })
  assert(reported.includes('bmad-build-auto-result-20261130-120000.md') && readRun(dir).status === 'paused', `unresolved ticket was not reported: ${reported}`)
  assert(readRun(dir).attempts?.['1.1'] === undefined, 'an unresolved ticket was charged as a failed attempt')
  console.log('· a run that could not resolve its ticket was reported, not retried')
}

{
  const { call, taskId, dir, git, setPlan } = await plannedProject('Non-convergence', { autoVerify: false })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  const plan = await setPlan('1.1', 'blocked', ['blocked_reason: "review repair loop exceeded 5 iterations"'])
  await writeFile(plan.replace(/\.md$/, '.patch'), 'diff --git a/x b/x\n', 'utf8')
  const escalated = await call('bmad_loop_checkpoint', { taskId })
  assert(escalated.includes('bmad-build') && escalated.includes('.patch') && readRun(dir).status === 'paused', `non-convergence advice missing: ${escalated}`)
  console.log('· a review that did not converge was handed to an attended bmad-build, patch named')
}

{
  const questions = { asked: [], async ask(request) { this.asked.push(request); throw new Error('no card expected') } }
  const { call, taskId, dir, out, git, setPlan } = await plannedProject('Epic gate', { autoVerify: false, epicGate: true }, { secondEpic: true, questions })
  const epicR = join(out, 'tickets', 'epic-r', 'epic-r.md')
  const epicS = join(out, 'tickets', 'epic-s', 'epic-s.md')
  await writeFile(epicS, (await readFile(epicS, 'utf8')).replace('risk: low\n', 'risk: low\nafter: [epic-r]\n'), 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1.1', 'built')
  const boundary = await call('bmad_loop_checkpoint', { taskId })
  assert(readRun(dir).awaitingKind === 'epic' && boundary.includes('bmad-retrospective -H epic-r'), `epic boundary did not hold: ${boundary}`)
  const early = await call('bmad_loop_start', { taskId })
  assert(early.includes('还差回顾') && !early.includes('subagent('), `start went ahead without a retrospective: ${early}`)
  assert(readRun(dir).epicRetrospective === join(out, 'tickets', 'epic-r', 'epic-r-retrospective.md'), `retrospective path not taken from the epic folder: ${readRun(dir).epicRetrospective}`)
  await writeFile(join(out, 'tickets', 'epic-r', 'epic-r-retrospective.md'), '---\nepic: epic-r\nverdict: rejected\n---\n\n# Retro\n', 'utf8')
  const waiting = await call('bmad_loop_start', { taskId })
  assert(waiting.includes('bmad-agent-po') && waiting.includes('结论：rejected') && waiting.includes('不要直接标 done') && !waiting.includes('subagent('),
    `a rejected retrospective did not wait for the user to decide on the epic: ${waiting}`)
  assert(readRun(dir).awaitingKind === 'epic', 'the run left the epic boundary before the epic was closed')
  assert(git('log', '-1', '--format=%s', '--', '_bmad-output/initiative-r/tickets/epic-r/epic-r-retrospective.md').stdout.trim() === 'chore(retro): epic-r retrospective',
    'the retrospective was not committed')
  await writeFile(epicR, (await readFile(epicR, 'utf8')).replace('risk: low\n', 'risk: low\nstatus: done\n'), 'utf8')
  const unsaved = await call('bmad_loop_start', { taskId })
  assert(unsaved.includes('还没提交') && readRun(dir).awaitingKind === 'epic', `an uncommitted closure released the run: ${unsaved}`)
  git('add', '-A'); git('commit', '-q', '-m', 'epic-r: done')
  const next = await call('bmad_loop_start', { taskId })
  assert(next.includes('epic epic-r 已关闭（done）') && next.includes('ticket 2.1') && next.includes('subagent('),
    `closing the epic did not start the epic gated on it: ${next}`)
  assert(questions.asked.length === 0, 'the plugin asked its own card at the epic boundary')
  const closed = (await readJournal(dir)).findLast((entry) => entry.event === 'epic-closed')
  assert(closed?.status === 'done', `the journal did not record the closure: ${JSON.stringify(closed)}`)
  console.log('· an epic boundary ran the retrospective, committed it, waited for the user to close the epic, then started the epic gated on it')
}

{
  const { call, taskId, dir, out, git, setPlan } = await plannedProject('Epic dropped', { autoVerify: false, epicGate: true }, { secondEpic: true })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1.1', 'built')
  await call('bmad_loop_checkpoint', { taskId })
  const epicR = join(out, 'tickets', 'epic-r', 'epic-r.md')
  await writeFile(epicR, (await readFile(epicR, 'utf8')).replace('risk: low\n', 'risk: low\nstatus: dropped\n'), 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'epic-r: dropped')
  const next = await call('bmad_loop_start', { taskId })
  assert(next.includes('epic epic-r 已放弃（dropped）') && next.includes('ticket 2.1'), `a dropped epic did not release the run: ${next}`)
  console.log('· an epic the user dropped released the run without a retrospective')
}


{
  const { call, taskId, dir, out, git, setPlan } = await plannedProject('Standalone epic', { autoVerify: true, epicGate: true }, { standalone: true })
  // Sofia commits nothing: the first start saves the ticket tree itself, and nothing but the ticket tree.
  const started = await call('bmad_loop_start', { taskId, maxTickets: 2 })
  assert(started.includes('ticket 1') && started.includes('subagent('), `the standalone epic's first ticket was not dispatched: ${started}`)
  assert(started.includes('已替你提交') && git('log', '-1', '--format=%s').stdout.trim() === 'docs(bmad): planning output', `planning output was not committed at start: ${started.split('\n')[0]}`)
  assert(git('show', '--stat', '--format=', 'HEAD').stdout.split('\n').filter((line) => line.includes('|')).every((line) => line.includes('_bmad-output/')), 'the planning commit took more than _bmad-output/')
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  await setPlan('1', 'built')
  const second = await call('bmad_loop_checkpoint', { taskId })
  assert(second.includes('ticket 2') && second.includes('subagent('), `ticket 2 was not dispatched: ${second.split('\n')[0]}`)
  // Detection is on and the project has no tests: the landing says no test command ran instead of implying one did.
  assert(second.includes('没有独立跑测试') && readRun(dir).completed[0].untested === true, `a ticket landed without tests and did not say so: ${second.split('\n').slice(0, 3).join(' / ')}`)
  await writeFile(join(dir, 'b.txt'), 'b\n', 'utf8')
  await setPlan('2', 'built')
  const boundary = await call('bmad_loop_checkpoint', { taskId })
  assert(readRun(dir).status === 'awaiting-operator' && readRun(dir).awaitingKind === 'epic',
    `the run closed over an open standalone epic: ${boundary.split('\n')[0]} (run ${readRun(dir).status})`)
  assert(boundary.includes('bmad-retrospective -H _bmad-output/epic-solo') && !boundary.includes('已收尾'), `the boundary did not name the epic folder: ${boundary}`)
  const retro = join(out, 'epic-solo-retrospective.md')
  assert(readRun(dir).epicRetrospective === retro, `retrospective path not in the epic folder: ${readRun(dir).epicRetrospective}`)
  await writeFile(retro, '---\nepic: epic-solo\nverdict: accepted\n---\n\n# Retro\n', 'utf8')
  const waiting = await call('bmad_loop_start', { taskId })
  assert(waiting.includes('bmad-agent-po') && waiting.includes('结论：accepted') && readRun(dir).awaitingKind === 'epic', `the run did not wait for the user to close the epic: ${waiting}`)
  assert(git('log', '-1', '--format=%s', '--', '_bmad-output/epic-solo/epic-solo-retrospective.md').stdout.trim() === 'chore(retro): epic-solo retrospective', 'the retrospective was not committed')
  const epicFile = join(out, 'epic-solo.md')
  await writeFile(epicFile, (await readFile(epicFile, 'utf8')).replace('risk: low\n', 'risk: low\nstatus: done\n'), 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'epic-solo: done')
  const finished = await call('bmad_loop_start', { taskId })
  assert(finished.includes('epic epic-solo 已关闭（done）') && readRun(dir).status === 'done', `closing the standalone epic did not finish the run: ${finished}`)
  assert(finished.includes('编排器未独立跑测试'), `the hand-back did not carry the untested mark: ${finished}`)
  console.log('· a standalone epic held its boundary at the ticket limit: retrospective, the user closes it, then the run finished')
}

{
  const agents = { 'session-recovery': 'running' }
  const subagents = { resolveMaxDepth: () => 2, listDescendants: () => [] }
  const { call, callAs, taskId, dir, git, setPlan } = await plannedProject('Takeover', { autoVerify: false }, { agents, subagents })
  git('add', '-A'); git('commit', '-q', '-m', 'plan')
  await call('bmad_loop_start', { taskId })
  await writeFile(join(dir, 'half-done.txt'), 'the stopped session got this far\n', 'utf8')
  await setPlan('1.1', 'draft')

  agents['session-recovery'] = 'idle'
  agents['session-b'] = 'running'
  const first = await callAs('session-b', 'bmad_loop_checkpoint', { taskId })
  assert((readRun(dir).attempts['1.1'] ?? 0) === 0, `the takeover check spent an attempt: ${first.split('\n')[0]}`)
  assert(first.includes('不计入尝试'), `the takeover check did not say it was free: ${first.split('\n')[0]}`)
  assert(readRun(dir).owner === 'session-b' && readRun(dir).status === 'running', 'the run was not handed to the new session')
  const events = (await readJournal(dir, 20)).map((entry) => entry.event)
  assert(events.includes('takeover'), `no takeover in the journal: ${events}`)

  const again = await callAs('session-b', 'bmad_loop_checkpoint', { taskId })
  assert(again.includes('第 1/2 次') && readRun(dir).attempts['1.1'] === 1, `the new session's own failure was not charged: ${again.split('\n')[0]}`)

  agents['session-recovery'] = 'running'
  const before = JSON.stringify(readRun(dir))
  const back = await call('bmad_loop_checkpoint', { taskId })
  assert(back.includes('正在另一个会话里做') && JSON.stringify(readRun(dir)) === before, `the stopped session drove the run again: ${back.split('\n')[0]}`)
  console.log('· a stopped session was taken over: its half-done work was judged free, the new owner kept the run')
}

{
  const tools = new Map()
  apply({
    tools: { register: (definition) => tools.set(definition.name, definition) },
    logger: { info() {}, warn() {} },
    inject: (names, callback) => (names.includes('systemPrompt') ? callback({ systemPrompt: { section: () => () => {} } }) : undefined),
  }, { projectsRoot: join(sandbox, 'projects'), bmadSkillPath: join(pluginRoot, 'skills', 'bmad') })
  const exec = { agent: { id: 'session-adopt' }, signal: { throwIfAborted() {} } }
  const call = (name, args) => tools.get(name).execute(args, exec)
  // Outside the sandbox: the sandbox is a copy of the plugin, .git included.
  const outside = await mkdtemp(join(tmpdir(), 'bmad-adopt-'))
  const repo = join(outside, 'existing-shop')
  await mkdir(join(repo, 'src'), { recursive: true })
  const git = (...args) => spawnSync('git', ['-c', 'user.name=e2e', '-c', 'user.email=e2e@local', ...args], { cwd: repo, encoding: 'utf8' })

  const bare = await call('bmad_task_adopt', { path: repo })
  assert(bare.includes('不是 git 仓库') && !existsSync(join(repo, '_bmad')), `a folder without git was touched: ${bare}`)
  git('init', '-q')
  await writeFile(join(home, 'no-excludes'), '', 'utf8')
  git('config', 'core.excludesFile', join(home, 'no-excludes'))
  const empty = await call('bmad_task_adopt', { path: repo })
  assert(empty.includes('还没有任何提交'), `a repository without commits was adopted: ${empty}`)
  await writeFile(join(repo, '.gitignore'), '.env\n', 'utf8')
  await writeFile(join(repo, '.env'), 'SECRET=1\n', 'utf8')
  await writeFile(join(repo, 'TASK.md'), '# the user\'s own TASK.md\n', 'utf8')
  await writeFile(join(repo, 'src', 'app.py'), 'print("v1")\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'shop v1')
  const sub = await call('bmad_task_adopt', { path: join(repo, 'src') })
  assert(sub.includes('子目录') && !existsSync(join(repo, 'src', '_bmad')), `a subfolder was adopted: ${sub}`)

  await writeFile(join(repo, 'src', 'app.py'), 'print("v2, not committed")\n', 'utf8')
  await writeFile(join(repo, 'notes.txt'), 'untracked notes\n', 'utf8')
  const head = git('rev-parse', 'HEAD').stdout.trim()
  const adopted = await call('bmad_task_adopt', { path: `${repo}${process.platform === 'win32' ? '\\' : '/'}`, brief: '加个导出功能' })
  assert(adopted.includes('已接入「existing-shop」') && adopted.includes('单独提交为'), `the repository was not adopted: ${adopted}`)
  assert(adopted.includes('未提交的改动') && adopted.includes('bmad-project-context'), `the adoption did not say what comes next: ${adopted}`)
  const taskId = /t-[a-z0-9-]+/.exec(adopted)?.[0]
  const installed = git('log', '--format=%s', `${head}..HEAD`).stdout.trim().split('\n')
  assert(installed.length === 1 && installed[0] === 'chore(bmad): install BMAD v7', `adoption made other commits: ${installed}`)
  const files = git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n')
  assert(files.length > 0 && files.every((file) => file.startsWith('_bmad/')), `the install commit carried more than _bmad/: ${files}`)
  assert(files.includes('_bmad/custom/bmad-build-auto.toml'), 'the review override was not part of the install')
  const status = git('status', '--porcelain').stdout
  assert(/^ M src\/app\.py$/m.test(status) && /^\?\? notes\.txt$/m.test(status) && !/^[MA]/m.test(status), `the user's edits were touched:\n${status}`)
  assert(git('ls-files', '.env').stdout.trim() === '', 'the ignored .env was committed')

  const again = await call('bmad_task_adopt', { path: repo })
  assert(again.includes('已经接入过') && again.includes(taskId), `the repository was registered twice: ${again}`)
  const listed = await call('bmad_task_list', {})
  assert(listed.split('\n').filter((line) => line.startsWith('- ') && line.includes('existing-shop')).length === 1, `the list does not show it once: ${listed}`)
  const detail = await call('bmad_task_get', { taskId })
  assert(detail.includes('adopted repository') && detail.includes('AGENTS.md（有的话）'), `bmad_task_get does not treat it as adopted: ${detail}`)
  const finished = await call('bmad_task_finish', { taskId, summary: 'nothing built yet' })
  assert(finished.includes('不写 TASK.md'), `finishing an adopted repository: ${finished}`)
  assert(await readFile(join(repo, 'TASK.md'), 'utf8') === '# the user\'s own TASK.md\n', 'the user\'s TASK.md was rewritten')
  assert(git('log', '-1', '--format=%s').stdout.trim() === 'chore(bmad): install BMAD v7', 'finishing committed in the user\'s repository')
  console.log('· an existing repository was adopted in place: only _bmad/ committed, the user\'s edits, ignores and TASK.md untouched, never registered twice')
  await rm(outside, { recursive: true, force: true })
}

// A failed run keeps its folders for inspection; a passing one removes them.
await rm(sandbox, { recursive: true, force: true })
await rm(home, { recursive: true, force: true })
console.log('\nE2E RECOVERY PASSED')
