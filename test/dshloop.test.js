import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acquireProject, approvalKind, bmadVersion, classifyTicketList, epicNeedsClosure, evidenceProblems, isEnvFault, needsApproval, planStatusProblem, reviewOnlyChange, resumeEmptyAction, nextTicketState, pickOutcome, readRun, renderDelegation,
  renderTicketPrompt, renderWorkerPrompt, resumeTicketProblem, runStateProblem, runVerify, startBlockedBy, startDecision,
  startDirtyProblem, stateDir, workChanged, writeRun,
} from '../lib/dshloop.js'

process.env.DSH_HOME = await mkdtemp(join(tmpdir(), 'bmad-hub-loop-home-'))

async function project() {
  return mkdtemp(join(tmpdir(), 'bmad-hub-loop-'))
}

const baseRun = (overrides = {}) => ({
  id: 'run-test',
  startedAt: '2026-01-01T00:00:00.000Z',
  maxTickets: 3,
  status: 'running',
  completed: [],
  attempts: {},
  current: { ref: '1.1', title: 'first', startedAt: '2026-01-01T00:00:00.000Z', baseline: 'abc' },
  ...overrides,
})

test('run state lives outside the project so it never dirties the worktree', async () => {
  const dir = await project()
  assert.equal(stateDir(dir).startsWith(dir), false)
  writeRun(dir, baseRun())
  assert.equal(readRun(dir).id, 'run-test')
})

test('readRun returns undefined before any run exists', async () => {
  assert.equal(readRun(await project()), undefined)
})

test('each write appends one journal line', async () => {
  const dir = await project()
  writeRun(dir, baseRun(), { event: 'start', ticket: '1.1' })
  writeRun(dir, baseRun({ current: undefined }), { event: 'ticket-done', ticket: '1.1' })
  const journal = await readFile(join(stateDir(dir), 'journal.jsonl'), 'utf8')
  const lines = journal.trim().split('\n').map((line) => JSON.parse(line))
  assert.equal(lines.length, 2)
  assert.equal(lines[0].event, 'start')
  assert.equal(lines[1].ticket, '1.1')
  assert.ok(lines[1].at)
})

test('a corrupt run file reads as no run instead of throwing', async () => {
  const dir = await project()
  await mkdir(stateDir(dir), { recursive: true })
  await writeFile(join(stateDir(dir), 'run.json'), '{oops', 'utf8')
  assert.equal(readRun(dir), undefined)
})

test('the project lock admits one transition and releases after it', async () => {
  const release = acquireProject('D:/projects/demo')
  assert.equal(typeof release, 'function')
  assert.equal(acquireProject('D:/projects/demo'), undefined)
  release()
  const again = acquireProject('D:/projects/demo')
  assert.equal(typeof again, 'function')
  again()
})

test('the lock is per project, not global', async () => {
  const releaseA = acquireProject('D:/projects/a')
  const releaseB = acquireProject('D:/projects/b')
  assert.equal(typeof releaseA, 'function')
  assert.equal(typeof releaseB, 'function')
  releaseA()
  releaseB()
})

test('a moved HEAD proves the ticket produced work', () => {
  assert.equal(workChanged({ baseline: 'aaa', baselineStatus: '' }, { head: 'bbb', status: '', dirty: false }), true)
})

test('an unchanged HEAD and unchanged status proves nothing', () => {
  assert.equal(workChanged({ baseline: 'aaa', baselineStatus: ' M a.txt' }, { head: 'aaa', status: ' M a.txt', dirty: true }), false)
})

test('an unchanged HEAD but a new worktree change proves work', () => {
  assert.equal(workChanged({ baseline: 'aaa', baselineStatus: '' }, { head: 'aaa', status: ' M b.txt', dirty: true }), true)
})

test('a run without a baseline status falls back to the dirty bit', () => {
  assert.equal(workChanged({ baseline: 'aaa' }, { head: 'aaa', status: '', dirty: false }), false)
  assert.equal(workChanged({ baseline: 'aaa' }, { head: 'aaa', status: ' M c.txt', dirty: true }), true)
})

test('missing git state is treated as changed so a broken repo never blocks marking', () => {
  assert.equal(workChanged({ baseline: 'aaa' }, undefined), true)
})

test('checkpoint refuses a run that is not running', () => {
  assert.match(runStateProblem(undefined), /没有进行中的 loop/)
  assert.match(runStateProblem(baseRun({ status: 'stopped' })), /已 stopped/)
  assert.match(runStateProblem(baseRun({ status: 'done' })), /已 done/)
  assert.equal(runStateProblem(baseRun({ status: 'running' })), undefined)
})

test('a second start is blocked only by a running ticket', () => {
  assert.match(startBlockedBy(baseRun({ status: 'running' })), /已有进行中的 ticket/)
  assert.equal(startBlockedBy(baseRun({ status: 'done' })), undefined)
  assert.equal(startBlockedBy(baseRun({ status: 'paused' })), undefined)
  assert.equal(startBlockedBy(undefined), undefined)
})

test('a checkpoint without git is refused instead of passed', () => {
  const problems = evidenceProblems(baseRun(), undefined)
  assert.equal(problems.length, 1)
  assert.match(problems[0], /无法验证工作树/)
})

test('an unchanged tree is refused, and allowEmptyChange opts out', () => {
  const run = baseRun()
  const clean = { head: 'abc', status: '', dirty: false }
  assert.equal(evidenceProblems(run, clean).length, 1)
  assert.equal(evidenceProblems(run, clean, { allowEmptyChange: true }).length, 0)
  assert.equal(evidenceProblems(run, { head: 'def', status: '', dirty: false }).length, 0)
})

test('a paused run resumes instead of being overwritten', () => {
  assert.equal(startDecision(baseRun({ status: 'running' })).action, 'blocked')
  assert.equal(startDecision({ status: 'running' }).action, 'inconsistent')
  const resumed = startDecision(baseRun({ status: 'paused' }))
  assert.equal(resumed.action, 'resume')
  assert.equal(resumed.run.completed.length, 0)
  assert.equal(startDecision(baseRun({ status: 'done' })).action, 'fresh')
  assert.equal(startDecision(undefined).action, 'fresh')
  assert.equal(startDecision({ status: 'paused', completed: [] }).action, 'resume-empty')
  assert.equal(startDecision({ status: 'awaiting-operator', current: { ref: '1.1' } }).action, 'awaiting')
})

test('a ticket read separates "nothing to do" from "could not read"', () => {
  assert.equal(pickOutcome({ ok: false, error: 'boom' }).kind, 'failed')
  assert.equal(pickOutcome({ ok: true, ready: [], inProgress: [] }).kind, 'empty')
  assert.equal(pickOutcome({ ok: true, ready: [{ ref: '1.1' }], inProgress: [] }).kind, 'ticket')
  assert.equal(pickOutcome({ ok: true, ready: [], inProgress: [{ ref: '1.2' }] }).kind, 'conflict')
  assert.equal(pickOutcome({ ok: true, ready: [], inProgress: [{ ref: '1.2' }] }, '1.2').kind, 'ticket')
  assert.equal(pickOutcome({ ok: true, ready: [{ ref: '1.1' }], inProgress: [{ ref: '1.2' }] }).kind, 'ticket')
  assert.equal(pickOutcome({ ok: true, ready: [], inProgress: [], blocked: [{ ref: '1.3' }] }).kind, 'blocked')
})

test('a container root is an actionable error, not an empty tree', () => {
  const root = classifyTicketList({ initiatives: [{ slug: 'initiative-a' }] })
  assert.equal(root.ok, false)
  assert.match(root.error, /容器根/)
  assert.match(root.error, /initiative-a/)
  const leaf = classifyTicketList({ ready_to_start: [], in_progress: [], ready_to_refine: [], blocked: [] })
  assert.equal(leaf.ok, true)
  assert.equal(pickOutcome(leaf).kind, 'empty')
})

test('HITL and plan-checkpoint tickets need approval', () => {
  assert.equal(needsApproval({ hitl: true }), true)
  assert.equal(needsApproval({ plan_checkpoint: true }), true)
  assert.equal(needsApproval({ hitl: false }), false)
  assert.equal(needsApproval(undefined), false)
  assert.equal(approvalKind({ hitl: true }), 'hitl')
  assert.equal(approvalKind({ plan_checkpoint: true }), 'plan')
  assert.equal(approvalKind({}), null)
})

test('a worktree whose only change is the review artifact is not work', () => {
  assert.equal(reviewOnlyChange('?? docs/reviews/1.1-review.md'), true)
  assert.equal(reviewOnlyChange(' M a.txt\n?? docs/reviews/1.1-review.md'), false)
  assert.equal(reviewOnlyChange(''), false)
})

test('a worker prompt tells a depth-0 subagent what to do about review', () => {
  const prompt = renderWorkerPrompt({ path: 'X' }, { id: 'run-1' }, { ref: '1.1', title: 'T' }, { review: 'required' })
  assert.match(prompt, /委派层级为 0/)
  assert.match(prompt, /不要自己写评审文件/)
})

test('the worker prompt carries the DSH equivalent of the ticket route', () => {
  const prompt = renderWorkerPrompt({ path: 'D:\\proj' }, { id: 'run-1' }, { ref: '1.2', title: 'T' }, { skillsDir: 'D:\\skills' })
  assert.match(prompt, /render_skill\.py/)
  assert.match(prompt, /bmad-build-auto/)
  assert.match(prompt, /把输出里所有 \{ticket_args\} 替换为 1\.2/)
})

test('a ticket is only accepted when its plan is built or done', async () => {
  const dir = await project()
  const plan = join(dir, 'story-1-plan.md')
  const found = { ok: true, plan }
  assert.match(planStatusProblem(found), /不存在/)
  await writeFile(plan, '---\nticket: 1\nstatus: draft\n---\n', 'utf8')
  assert.match(planStatusProblem(found), /draft/)
  await writeFile(plan, '---\nticket: 1\nstatus: built\n---\n', 'utf8')
  assert.equal(planStatusProblem(found), undefined)
  await writeFile(plan, '---\nticket: 1\nstatus: done\n---\n', 'utf8')
  assert.equal(planStatusProblem(found), undefined)
  assert.match(planStatusProblem({ ok: false, error: 'boom' }), /boom/)
})

test('an epic closes only when every ticket is done or dropped', () => {
  const board = {
    epics: [{ slug: 'epic-a', status: '' }],
    tickets: [
      { epic: 'epic-a', state: 'done' },
      { epic: 'epic-a', state: 'dropped' },
    ],
  }
  assert.equal(epicNeedsClosure(board, 'epic-a'), true)
  board.tickets.push({ epic: 'epic-a', state: 'backlog' })
  assert.equal(epicNeedsClosure(board, 'epic-a'), false)
  assert.equal(epicNeedsClosure({ epics: [{ slug: 'epic-a', status: 'done' }], tickets: [] }, 'epic-a'), false)
  assert.equal(epicNeedsClosure(board, 'epic-missing'), false)
})

test('a paused run with nothing left closes as done', () => {
  assert.equal(resumeEmptyAction({ empty: true, blocked: false, refine: false }), 'done')
  assert.equal(resumeEmptyAction({ empty: true, blocked: true }), 'paused')
  assert.equal(resumeEmptyAction({ empty: true, refine: true }), 'paused')
  assert.equal(resumeEmptyAction({ ticket: { ref: '1.1' } }), 'ticket')
})

test('a corrupt or null run file is backed up and ignored', async () => {  const dir = await project()
  await mkdir(stateDir(dir), { recursive: true })
  await writeFile(join(stateDir(dir), 'run.json'), 'null', 'utf8')
  assert.equal(readRun(dir), undefined)
  await writeFile(join(stateDir(dir), 'run.json'), '{not json', 'utf8')
  assert.equal(readRun(dir), undefined)
  const { readdir } = await import('node:fs/promises')
  const backups = (await readdir(stateDir(dir))).filter((name) => name.includes('.corrupt-'))
  assert.ok(backups.length >= 1, 'no corrupt backup written')
})

test('the project lock is exclusive and released', async () => {
  const dir = await project()
  const release = acquireProject(dir)
  assert.equal(typeof release, 'function')
  assert.equal(acquireProject(dir), undefined)
  release()
  const again = acquireProject(dir)
  assert.equal(typeof again, 'function')
  again()
})

test('a foreign lock file blocks, a stale one is taken over', async () => {
  const dir = await project()
  const lockFile = join(stateDir(dir), 'lock')
  await mkdir(stateDir(dir), { recursive: true })
  await writeFile(lockFile, JSON.stringify({ pid: process.pid, at: Date.now() }), 'utf8')
  assert.equal(acquireProject(dir), undefined)
  await writeFile(lockFile, JSON.stringify({ pid: 999999, at: Date.now() - 7 * 60 * 60 * 1000 }), 'utf8')
  const release = acquireProject(dir)
  assert.equal(typeof release, 'function')
  release()
})

test('126/127 and the configured rc are environment faults, not code failures', () => {
  assert.equal(isEnvFault(126), true)
  assert.equal(isEnvFault(127), true)
  assert.equal(isEnvFault(75), true)
  assert.equal(isEnvFault(1), false)
  assert.equal(isEnvFault(75, 0), false)
})

test('a fresh run starts from a clean worktree unless opted out', () => {
  assert.match(startDirtyProblem({ dirty: true }), /未提交改动/)
  assert.equal(startDirtyProblem({ dirty: false }), undefined)
  assert.equal(startDirtyProblem({ dirty: true }, { allowDirtyBaseline: true }), undefined)
  assert.match(startDirtyProblem(undefined), /git 不可用/)
})

test('a resumed run refuses a ticket that left the queue', () => {
  assert.match(resumeTicketProblem({ ok: false, error: 'x' }, '1.1'), /无法读取/)
  assert.match(resumeTicketProblem({ ok: true, ready: [], inProgress: [] }, '1.1'), /已不在可开工队列/)
  assert.equal(resumeTicketProblem({ ok: true, ready: [{ ref: '1.1' }], inProgress: [] }, '1.1'), undefined)
})

test('a ticket snapshot records head, status and dirty bit together', () => {
  const state = nextTicketState({ head: 'abc', status: '?? plan.md', dirty: true }, '1.2', 'Second')
  assert.equal(state.baseline, 'abc')
  assert.equal(state.baselineStatus, '?? plan.md')
  assert.equal(state.baselineDirty, true)
  // The same snapshot must not count the pre-existing dirt as new work.
  assert.equal(workChanged(state, { head: 'abc', status: '?? plan.md', dirty: true }), false)
})

test('verify commands own quotes and report their real exit code', async () => {
  const dir = await project()
  const failed = await runVerify('node -e "process.exit(3)"', dir)
  assert.equal(failed.ok, false)
  assert.equal(failed.code, 3)
  const passed = await runVerify('node -e "process.exit(0)"', dir)
  assert.equal(passed.ok, true)
})

test('the worker prompt is self-contained for a fresh context', () => {
  const prompt = renderWorkerPrompt({ path: 'D:/projects/p' }, { id: 'run-1' }, { ref: '1.2', title: 'Add login' })
  assert.match(prompt, /D:\/projects\/p/)
  assert.match(prompt, /1\.2/)
  assert.match(prompt, /Add login/)
  assert.match(prompt, /TASK\.md/)
  assert.match(prompt, /bmad-build-auto/)
  assert.match(prompt, /不要自己把 ticket 标成 done/)
})

test('delegation hands the ticket to a subagent with the project cwd by default', () => {
  const out = renderDelegation({ path: 'D:/projects/p' }, { id: 'run-1' }, { ref: '1.2', title: 'T' })
  assert.match(out, /subagent\(\{/)
  assert.match(out, /cwd: "D:\/projects\/p"/)
  assert.match(out, /worker prompt/)
  assert.match(out, /bmad_loop_checkpoint/)
})

test('worker: self keeps the build in the current session', () => {
  const out = renderDelegation({ path: 'D:/projects/p' }, { id: 'run-1' }, { ref: '1.2', title: 'T' }, { worker: 'self' })
  assert.doesNotMatch(out, /subagent\(\{/)
  assert.match(out, /bmad_loop_checkpoint/)
})

test('the ticket prompt names the ticket and forbids marking it done', () => {
  const prompt = renderTicketPrompt(
    { path: 'D:/projects/demo' },
    { id: 'run-1' },
    { ref: '2.3', title: 'Add login', risk: 'low' },
  )
  assert.match(prompt, /2\.3/)
  assert.match(prompt, /Add login/)
  assert.match(prompt, /bmad-build-auto/)
  assert.match(prompt, /bmad_loop_checkpoint/)
  assert.doesNotMatch(prompt, /tickets\.py mark/)
})






