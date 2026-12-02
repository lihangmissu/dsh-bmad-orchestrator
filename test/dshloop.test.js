import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  acquireProject, activeInitiative, approvalKind, blockedReasonOf, bmadVersion, frontmatterOf, frontmatterStatus, classifyTicketList, commitBoardChange, commitRetrospective, commitTicket, commitWip, epicNeedsClosure, epicStatus, escalationAdvice, evidenceProblems, pathDirty, gitState, harvestDeferred, initiativeProblem, isEnvFault, lensesProblem, needsApproval, needsPlanningLeg, planStatusProblem, preserveAndRollback, readPlanFields, reviewDecision, reviewMode, skillBlockedReason, resumeEmptyAction, nextTicketState, pickOutcome, readRun, renderDelegation, retargetCommits, unresolvedRunResult,
  renderTicketPrompt, renderWorkerPrompt, resumeTicketProblem, reviewDepthProblem, runStateProblem, runVerify, startBlockedBy, startDecision,
  startDirtyProblem, stateDir, workChanged, writeRun, dirtyPaths, onlyPlanningOutput, epicRows, openTickets,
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

test('the first ready ticket decides: only hitl rows are skipped, and they are reported', () => {
  const pick = (ready) => pickOutcome({ ok: true, ready, inProgress: [], blocked: [] })
  const free = { ref: '1.2', refined: true }

  // BMAD's unattended guide honors a plan_checkpoint where it stands: no building past it.
  const story = pick([{ ref: '1.1', plan_checkpoint: true, refined: true }, free])
  assert.equal(story.ticket.ref, '1.1')
  assert.equal(approvalKind(story.ticket), 'plan')
  assert.equal(story.skipped, undefined)

  // An unrefined plan_checkpoint ticket is dispatched for its planning leg, in order.
  const planning = pick([{ ref: '1.1', plan_checkpoint: true, refined: false }, free])
  assert.equal(planning.ticket.ref, '1.1')
  assert.equal(approvalKind(planning.ticket), null)

  // A hitl row is skipped and named, including one flagged only on the entry.
  const skipped = pick([{ ref: '1.1', hitl: true }, { ref: '1.2', drift: { hitl: { entry: true } } }, { ref: '1.3', refined: true }, free])
  assert.equal(skipped.ticket.ref, '1.3')
  assert.deepEqual(skipped.skipped.map((ticket) => ticket.ref), ['1.1', '1.2'])

  // Behind a skipped hitl row, a plan_checkpoint row still holds the run.
  const behind = pick([{ ref: '1.1', hitl: true }, { ref: '1.2', plan_checkpoint: true, refined: true }, free])
  assert.equal(behind.ticket.ref, '1.2')
  assert.deepEqual(behind.skipped.map((ticket) => ticket.ref), ['1.1'])

  // Only hitl rows left: the run waits on the first one.
  const waiting = pick([{ ref: '1.1', hitl: true }, { ref: '1.4', hitl: true }])
  assert.equal(waiting.ticket.ref, '1.1')
  assert.equal(approvalKind(waiting.ticket), 'hitl')
  assert.equal(waiting.skipped, undefined)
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
  assert.equal(approvalKind({ plan_checkpoint: true, refined: true }), 'plan')
  assert.equal(approvalKind({}), null)
})

test('an unrefined plan-checkpoint ticket gets a planning leg instead of an up-front hold', () => {
  const row = { ref: '1.3', title: 'T', plan_checkpoint: true, refined: false }
  assert.equal(needsPlanningLeg(row), true)
  assert.equal(approvalKind(row), null)
  assert.equal(needsPlanningLeg({ plan_checkpoint: true, refined: true }), false)
  assert.equal(needsPlanningLeg({ refined: false }), false)
  const prompt = renderWorkerPrompt({ path: 'X' }, { id: 'run-1' }, row, { skillsDir: 'S', planOnly: true })
  assert.match(prompt, /ticket 1\.3 Halt after planning\./)
  assert.match(prompt, /ready-for-dev/)
  assert.doesNotMatch(prompt, /Finalize/)
  assert.match(renderDelegation({ path: 'X' }, { id: 'run-1' }, row, { planOnly: true }), /"plan ticket 1\.3"/)
})

test('a follow-up review re-runs the same ticket invocation in a fresh session', () => {
  const row = { ref: '1.2', title: 'T' }
  const out = renderDelegation({ path: 'X' }, { id: 'run-1' }, row, { skillsDir: 'S', followup: { plan: 'X/p.md', cycle: 2 } })
  assert.match(out, /"review ticket 1\.2"/)
  assert.match(out, /新的/)
  assert.match(out, /调用输入（invocation）是：ticket 1\.2$/m)
  assert.match(out, /第 2 轮/)
})

test('retry feedback reaches the worker verbatim', () => {
  const prompt = renderWorkerPrompt({ path: 'X' }, { id: 'run-1' }, { ref: '1.1', title: 'T' }, { feedback: 'verify 失败：npm test' })
  assert.match(prompt, /verify 失败：npm test/)
})

test('retry feedback only claims the tree changes the orchestrator actually made', () => {
  const render = (feedback) => renderWorkerPrompt({ path: 'X' }, { id: 'run-1' }, { ref: '1.1', title: 'T' }, { feedback })
  const bare = render({ text: 'plan 状态是 draft', wip: false, rearmed: false })
  assert.doesNotMatch(bare, /WIP|改回 in-progress/)
  assert.match(bare, /针对上面的原因修复/)
  assert.match(render({ text: 'x', wip: true, rearmed: false }), /已由编排器提交为 WIP 提交。针对/)
  assert.match(render({ text: 'x', wip: true, rearmed: true }), /WIP 提交；plan 已从 built 改回 in-progress/)
})

test('plan frontmatter is read only from the frontmatter, with or without a trailing comment', () => {
  assert.equal(frontmatterStatus(frontmatterOf('---\nticket: 1\nstatus: built # set by Finalize\n---\n')), 'built')
  assert.equal(frontmatterStatus(frontmatterOf('---\nticket: 1\nstatus: "in-review"\n---\n')), 'in-review')
  assert.equal(frontmatterStatus(frontmatterOf('---\nticket: 1\n---\n\nstatus: built\n')), undefined)
  assert.equal(frontmatterOf('# no frontmatter\nstatus: built\n'), '')
  assert.equal(blockedReasonOf('status: blocked\nblocked_reason: |\n  which currency?\n  EUR or USD\nreview: quick'), 'which currency? EUR or USD')
  assert.equal(blockedReasonOf("blocked_reason: 'intent gap' # from step 2"), 'intent gap')
  assert.equal(blockedReasonOf('status: blocked'), '')
})

test('the review setting keeps the pre-1.1 spelling and defaults to the skill recommendation', () => {
  assert.equal(reviewMode('always'), 'always')
  assert.equal(reviewMode('required'), 'always')
  assert.equal(reviewMode('off'), 'off')
  assert.equal(reviewMode('auto'), 'auto')
  assert.equal(reviewMode(undefined), 'auto')
  assert.equal(reviewMode('thorough'), 'auto')
})

test('review decisions follow the skill recommendation and the cycle cap', () => {
  assert.deepEqual(reviewDecision({ review: 'off', recommended: true }), { action: 'land' })
  assert.deepEqual(reviewDecision({ recommended: false }), { action: 'land' })
  assert.deepEqual(reviewDecision({ recommended: true }), { action: 'review', cycle: 1 })
  assert.deepEqual(reviewDecision({ review: 'always', cycles: 0 }), { action: 'review', cycle: 1 })
  assert.deepEqual(reviewDecision({ review: 'always', cycles: 1 }), { action: 'land' })
  const capped = reviewDecision({ recommended: true, cycles: 2, maxReviewCycles: 2 })
  assert.equal(capped.action, 'land')
  assert.match(capped.warning, /2 轮/)
})

test('a finished plan with a review route must show the lenses it ran', () => {
  assert.match(lensesProblem({ status: 'built', review: 'quick', lenses_ran: [] }), /自审/)
  assert.match(lensesProblem({ status: 'done', lenses_ran: [] }), /缺失/)
  assert.equal(lensesProblem({ status: 'built', review: 'quick', lenses_ran: ['adversarial'] }), undefined)
  assert.equal(lensesProblem({ status: 'built', review: 'none', lenses_ran: [] }), undefined)
  assert.equal(lensesProblem({ status: 'in-review', review: 'quick', lenses_ran: [] }), undefined)
})

test('a run stays pinned to the initiative it started on', async () => {
  const dir = await project()
  assert.equal(activeInitiative(dir), undefined)
  await mkdir(join(dir, '_bmad', 'custom'), { recursive: true })
  const config = join(dir, '_bmad', 'custom', 'config.user.toml')
  await writeFile(config, '[bmm]\nactive_initiative = "alpha"\n', 'utf8')
  assert.equal(activeInitiative(dir), 'alpha')
  assert.equal(initiativeProblem({ initiative: 'alpha' }, dir), undefined)
  assert.equal(initiativeProblem({}, dir), undefined)
  await writeFile(config, '[bmm]\nactive_initiative = "beta"\n', 'utf8')
  assert.match(initiativeProblem({ initiative: 'alpha' }, dir), /beta[\s\S]*alpha/)
})

test('deferred findings land in the initiative ledger once, in bmad-build shape', async () => {
  const dir = await project()
  const plan = join(dir, '_bmad-output', 'alpha', 'tickets', 'e1', 'story-1-plan.md')
  assert.equal(harvestDeferred(dir, 'alpha', plan, []).added, 0)
  assert.equal(harvestDeferred(dir, 'alpha', plan, [{ summary: 's' }]).ok, false)
  await mkdir(join(dir, '_bmad-output', 'alpha'), { recursive: true })
  const items = [{ summary: 'N+1 query\nin list', evidence: 'list.js:40', severity: 'medium' }, { evidence: 'no summary' }]
  const first = harvestDeferred(dir, 'alpha', plan, items)
  assert.equal(first.ok, true)
  assert.equal(first.added, 1)
  const ledger = await readFile(first.ledger, 'utf8')
  assert.equal(ledger, [
    '# Deferred work',
    '',
    '- source_plan: `_bmad-output/alpha/tickets/e1/story-1-plan.md`',
    '  summary: N+1 query in list',
    '  evidence: list.js:40',
    '  severity: medium',
    '',
  ].join('\n'))
  assert.equal(harvestDeferred(dir, 'alpha', plan, items).added, 0)
})

test('the same finding twice in one plan is recorded once', async () => {
  const dir = await project()
  await mkdir(join(dir, '_bmad-output', 'alpha'), { recursive: true })
  const plan = join(dir, '_bmad-output', 'alpha', 'story-1-plan.md')
  const twice = harvestDeferred(dir, 'alpha', plan, [{ summary: 'slow list' }, { summary: 'slow list', evidence: 'again' }])
  assert.equal(twice.added, 1)
})

test('a ledger that cannot be written is reported, not thrown', async () => {
  const dir = await project()
  await mkdir(join(dir, '_bmad-output', 'alpha', 'deferred-work.md'), { recursive: true })
  const plan = join(dir, '_bmad-output', 'alpha', 'story-1-plan.md')
  const failed = harvestDeferred(dir, 'alpha', plan, [{ summary: 'slow list' }])
  assert.equal(failed.ok, false)
  assert.equal(failed.added, 0)
  assert.match(failed.error, /写不进/)
})

test('plan fields are read with a real YAML parser, Chinese text intact', { timeout: 240_000 }, async () => {
  const dir = await project()
  const plan = join(dir, 'story-plan.md')
  await writeFile(plan, [
    '---',
    'status: built',
    'review: quick',
    'lenses_ran: [adversarial, edge-cases]',
    'followup_review_recommended: true',
    'deferred:',
    '  - summary: >-',
    '      缓存键没有带上',
    '      语言区域 locale',
    '    evidence: |',
    '      cache.js:12',
    '---',
    '# Plan',
  ].join('\n'), 'utf8')
  const read = await readPlanFields(plan)
  assert.equal(read.ok, true, read.error)
  assert.equal(read.fields.status, 'built')
  assert.equal(read.fields.review, 'quick')
  assert.deepEqual(read.fields.lenses_ran, ['adversarial', 'edge-cases'])
  assert.equal(read.fields.followup_review_recommended, true)
  assert.equal(read.fields.deferred[0].summary, '缓存键没有带上 语言区域 locale')
  assert.equal((await readPlanFields(join(dir, 'missing.md'))).ok, false)
})

test('blocked advice follows the reason the skill gave', async () => {
  const converge = escalationAdvice('1.1', 'review repair loop exceeded 5 iterations').join('\n')
  assert.match(converge, /bmad-build/)
  const intent = escalationAdvice('1.1', 'intent gap: which currency?').join('\n')
  assert.match(intent, /bmad-agent-po/)
  assert.match(intent, /tickets\.py mark 1\.1 <status>/)
  const dir = await project()
  const plan = join(dir, 'story-plan.md')
  await writeFile(plan, 'x', 'utf8')
  await writeFile(join(dir, 'story-plan.patch'), 'diff', 'utf8')
  assert.match(escalationAdvice('1.1', 'intent gap', plan).join('\n'), /story-plan\.patch/)
})

test('an unresolved-ticket result file is found only when it is new', async () => {
  const dir = await project()
  assert.equal(unresolvedRunResult(dir, 'alpha', new Date().toISOString()), undefined)
  const folder = join(dir, '_bmad-output', 'alpha')
  await mkdir(folder, { recursive: true })
  const before = new Date(Date.now() - 60_000).toISOString()
  await writeFile(join(folder, 'bmad-build-auto-result-20261130.md'), 'could not resolve ticket 9.9', 'utf8')
  assert.match(unresolvedRunResult(dir, 'alpha', before), /bmad-build-auto-result-20261130\.md$/)
  assert.equal(unresolvedRunResult(dir, 'alpha', new Date(Date.now() + 60_000).toISOString()), undefined)
  assert.equal(unresolvedRunResult(dir, undefined, before), undefined)
})

test('a worker prompt leaves review, HALT and commit to the build skill', () => {
  const prompt = renderWorkerPrompt({ path: 'X' }, { id: 'run-1' }, { ref: '1.1', title: 'T' })
  assert.match(prompt, /独立评审/)
  assert.match(prompt, /HALT/)
  assert.match(prompt, /Finalize/)
  assert.doesNotMatch(prompt, /自审|不要 git commit|status: built|docs\/reviews/)
})

test('the worker prompt carries the DSH equivalent of the ticket route', () => {
  const prompt = renderWorkerPrompt({ path: 'D:\\proj' }, { id: 'run-1' }, { ref: '1.2', title: 'T' }, { skillsDir: 'D:\\skills' })
  assert.match(prompt, /render_skill\.py/)
  assert.match(prompt, /bmad-build-auto/)
  assert.match(prompt, /调用输入（invocation）是：ticket 1\.2$/m)
  assert.match(prompt, /输出里所有 \{ticket_args\} 替换为 1\.2/)
  assert.match(prompt, /不要脱离技能自己实现/)
  assert.doesNotMatch(prompt, /status: built/)
})

test('a subagent worker needs a host depth of two for the review lenses', () => {
  const at = (depth) => ({ resolveMaxDepth: () => depth })
  assert.match(reviewDepthProblem('subagent', at(1)), /层数上限是 1/)
  assert.match(reviewDepthProblem('subagent', at(0)), /worker/)
  assert.equal(reviewDepthProblem('subagent', at(2)), undefined)
  assert.equal(reviewDepthProblem('subagent', at(undefined)), undefined)
  assert.equal(reviewDepthProblem('self', at(1)), undefined)
  assert.equal(reviewDepthProblem('subagent', undefined), undefined)
  assert.equal(reviewDepthProblem('subagent', { resolveMaxDepth: () => { throw new Error('x') } }), undefined)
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

test('a plan the build skill blocked is an escalation that keeps its reason', async () => {
  const dir = await project()
  const plan = join(dir, 'story-1-plan.md')
  const found = { ok: true, plan }
  assert.equal(skillBlockedReason(found), undefined)
  await writeFile(plan, '---\nticket: 1\nstatus: in-progress\n---\n', 'utf8')
  assert.equal(skillBlockedReason(found), undefined)
  await writeFile(plan, '---\nticket: 1\nstatus: blocked\nblocked_reason: "intent gap: which currency?"\n---\n', 'utf8')
  assert.equal(skillBlockedReason(found), 'intent gap: which currency?')
  await writeFile(plan, '---\nticket: 1\nstatus: blocked\n---\n', 'utf8')
  assert.match(skillBlockedReason(found), /没有写原因/)
  assert.equal(skillBlockedReason({ ok: false, error: 'boom' }), undefined)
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

test('uncommitted paths are read from git status, trimmed or not', () => {
  assert.deepEqual(dirtyPaths(' M src/a.js\n?? notes.txt\nR  old.md -> new.md\n M "docs/a b.md"'), ['src/a.js', 'notes.txt', 'old.md', 'new.md', 'docs/a b.md'])
  assert.deepEqual(dirtyPaths('M M.txt\nMM b.js'), ['M.txt', 'b.js'])
  assert.deepEqual(dirtyPaths(''), [])
})

test('planning output is recognised only when nothing else is uncommitted', () => {
  assert.equal(onlyPlanningOutput('?? _bmad-output/'), true)
  assert.equal(onlyPlanningOutput('M _bmad-output/epic-a/epic-a.md\n?? _bmad-output/epic-a/tickets/'), true)
  assert.equal(onlyPlanningOutput('?? _bmad-output/\n M src/a.js'), false)
  assert.equal(onlyPlanningOutput('?? _bmad-output-old/x.md'), false)
  assert.equal(onlyPlanningOutput('R  _bmad-output/a.md -> docs/a.md'), false)
  assert.equal(onlyPlanningOutput(''), false)
})

test('a fresh run starts from a clean worktree unless opted out', () => {
  assert.match(startDirtyProblem({ dirty: true }), /未提交改动/)
  assert.match(startDirtyProblem({ dirty: true, status: ' M src/a.js\n?? notes.txt' }), /未提交的：src\/a\.js、notes\.txt/)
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
  assert.match(prompt, /不要把 ticket 标成 done/)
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

async function repo() {
  const { spawnSync } = await import('node:child_process')
  const dir = await project()
  const git = (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', ...args], { cwd: dir, encoding: 'utf8' })
  git('init', '-q')
  await writeFile(join(dir, 'kept.txt'), 'base\n', 'utf8')
  git('add', '-A')
  git('commit', '-q', '-m', 'base')
  return { dir, git }
}

test('an epic boundary commits only its retrospective, and pathDirty sees the epic folder', async () => {
  const { dir, git } = await repo()
  const folder = join(dir, '_bmad-output', 'initiative-x', 'tickets', 'epic-a')
  await mkdir(folder, { recursive: true })
  const retro = join(folder, 'epic-a-retrospective.md')
  await writeFile(retro, '---\nverdict: accepted\n---\n', 'utf8')
  await writeFile(join(dir, 'kept.txt'), 'edited by a person\n', 'utf8')
  const committed = await commitRetrospective(dir, 'epic-a', retro)
  assert.equal(committed.ok, true)
  assert.equal(committed.committed, true)
  assert.match(committed.commit, /^[0-9a-f]{7,}$/)
  assert.match(git('log', '-1', '--format=%B').stdout, /^chore\(retro\): epic-a retrospective\n\nBmad-Epic: epic-a/)
  assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n'),
    ['_bmad-output/initiative-x/tickets/epic-a/epic-a-retrospective.md'])
  assert.equal(git('status', '--porcelain').stdout.trim(), 'M kept.txt')
  assert.deepEqual(await commitRetrospective(dir, 'epic-a', retro), { ok: true, committed: false })
  assert.equal(await pathDirty(dir, folder), false)
  await writeFile(join(folder, 'epic-a.md'), '---\nstatus: done\n---\n', 'utf8')
  assert.equal(await pathDirty(dir, folder), true)
})

test('an epic\'s status is the one its file states', () => {
  const data = { epics: [{ slug: 'epic-a', status: 'done' }, { slug: 'epic-b', status: 'in-progress' }] }
  assert.equal(epicStatus(data, 'epic-a'), 'done')
  assert.equal(epicStatus(data, 'epic-b'), 'in-progress')
  assert.equal(epicStatus(data, 'epic-c'), undefined)
})

test('the skill commits and an uncommitted tail land as one ticket commit with trailers', async () => {
  const { dir, git } = await repo()
  const baseline = git('rev-parse', 'HEAD').stdout.trim()
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'feat: part one')
  await writeFile(join(dir, 'b.txt'), 'b\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'fix: review patch')
  await writeFile(join(dir, 'c.txt'), 'c\n', 'utf8')
  const committed = await commitTicket(dir, '1.1', 'One', { plan: 'p/story-1-plan.md', baseline })
  assert.equal(committed.ok, true)
  assert.equal(committed.squashed, 2)
  assert.equal(git('rev-parse', 'HEAD~1').stdout.trim(), baseline)
  const message = git('log', '-1', '--format=%B').stdout
  assert.match(message, /- feat: part one\n- fix: review patch/)
  assert.match(message, /Bmad-Ticket: 1\.1\nBmad-Plan: p\/story-1-plan\.md/)
  assert.deepEqual(git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n').sort(), ['a.txt', 'b.txt', 'c.txt'])
  assert.equal(git('status', '--porcelain').stdout, '')
})

test('commit ids the worker quoted are pointed at the ticket commit', async () => {
  const { dir, git } = await repo()
  const baseline = git('rev-parse', 'HEAD').stdout.trim()
  await writeFile(join(dir, 'a.txt'), 'a\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'feat: a')
  const worker = git('rev-parse', 'HEAD').stdout.trim()
  const committed = await commitTicket(dir, '1.1', 'One', { baseline })
  assert.deepEqual(committed.replaced, [worker])
  const summary = `added a, committed ${worker.slice(0, 7)}; baseline ${baseline.slice(0, 7)}; tests 5/5 OK`
  assert.equal(retargetCommits(summary, committed.replaced, committed.sha),
    `added a, committed ${committed.sha.slice(0, 7)}; baseline ${baseline.slice(0, 7)}; tests 5/5 OK`)
  assert.equal(retargetCommits(null, committed.replaced, committed.sha), null)
  assert.equal(retargetCommits(summary, [], committed.sha), summary)
})

test('retry WIP commits are folded into the ticket commit without their subjects', async () => {
  const { dir, git } = await repo()
  const baseline = git('rev-parse', 'HEAD').stdout.trim()
  assert.deepEqual(await commitWip(dir, '1.1', 'attempt 1'), { ok: true, committed: false })
  await writeFile(join(dir, 'a.txt'), 'half\n', 'utf8')
  assert.deepEqual(await commitWip(dir, '1.1', 'attempt 1'), { ok: true, committed: true })
  assert.equal(git('log', '-1', '--format=%s').stdout.trim(), 'wip: ticket 1.1 attempt 1')
  await writeFile(join(dir, 'a.txt'), 'done\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'feat: finish a')
  const committed = await commitTicket(dir, '1.1', 'One', { baseline })
  assert.equal(committed.ok, true)
  assert.equal(git('rev-parse', 'HEAD~1').stdout.trim(), baseline)
  const message = git('log', '-1', '--format=%B').stdout
  assert.match(message, /- feat: finish a/)
  assert.doesNotMatch(message, /wip:/)
})

test('a ticket commit refuses a HEAD that no longer descends from the baseline', async () => {
  const { dir, git } = await repo()
  const baseline = git('rev-parse', 'HEAD').stdout.trim()
  git('checkout', '-q', '--orphan', 'elsewhere')
  git('commit', '-q', '-m', 'unrelated')
  const head = git('rev-parse', 'HEAD').stdout.trim()
  const committed = await commitTicket(dir, '1.1', 'One', { baseline })
  assert.equal(committed.ok, false)
  assert.match(committed.error, /基线/)
  assert.equal(git('rev-parse', 'HEAD').stdout.trim(), head)
})

test('a failed attempt is preserved on a ref and the tree returns to its baseline', async () => {
  const { dir, git } = await repo()
  const start = nextTicketState(await gitState(dir), '1.1', 'one', 'e')
  await writeFile(join(dir, 'kept.txt'), 'edited by the attempt\n', 'utf8')
  await writeFile(join(dir, 'leftover.txt'), 'half done\n', 'utf8')
  const result = await preserveAndRollback(dir, start, '1.1')
  assert.equal(result.ok, true)
  assert.equal(result.rolledBack, true)
  assert.equal(result.preserved.length, 1)
  assert.match(result.preserved[0], /^refs\/attempt-preserve-dirty\/1\.1-/)
  assert.equal(git('status', '--porcelain').stdout.trim(), '')
  assert.equal(await readFile(join(dir, 'kept.txt'), 'utf8'), 'base\n')
  assert.equal(git('show', `${result.preserved[0]}:leftover.txt`).stdout, 'half done\n')
  assert.equal(git('show', `${result.preserved[0]}:kept.txt`).stdout, 'edited by the attempt\n')
})

test('commits the worker made are kept on a branch before the reset', async () => {
  const { dir, git } = await repo()
  const start = nextTicketState(await gitState(dir), '1.2', 'two', 'e')
  await writeFile(join(dir, 'committed.txt'), 'x\n', 'utf8')
  git('add', '-A')
  git('commit', '-q', '-m', 'worker commit')
  const result = await preserveAndRollback(dir, start, '1.2')
  assert.equal(result.ok, true)
  assert.match(result.preserved[0], /^attempt-preserve\/1\.2-/)
  assert.equal(git('rev-parse', 'HEAD').stdout.trim(), start.baseline)
  assert.equal(git('show', `${result.preserved[0]}:committed.txt`).stdout, 'x\n')
})

test('a dirty baseline is never reset', async () => {
  const { dir, git } = await repo()
  await writeFile(join(dir, 'kept.txt'), 'user edit before the ticket\n', 'utf8')
  const start = nextTicketState(await gitState(dir), '1.3', 'three', 'e')
  await writeFile(join(dir, 'attempt.txt'), 'x\n', 'utf8')
  const result = await preserveAndRollback(dir, start, '1.3')
  assert.equal(result.ok, false)
  assert.equal(await readFile(join(dir, 'kept.txt'), 'utf8'), 'user edit before the ticket\n')
  assert.match(git('status', '--porcelain').stdout, /attempt\.txt/)
})

test('an attempt that changed nothing needs no rollback', async () => {
  const { dir } = await repo()
  const start = nextTicketState(await gitState(dir), '1.4', 'four', 'e')
  assert.deepEqual(await preserveAndRollback(dir, start, '1.4'), { ok: true, rolledBack: false, preserved: [] })
})

test('a board write is committed on its own so the next ticket starts clean', async () => {
  const { dir, git } = await repo()
  await writeFile(join(dir, 'plan.md'), 'status: blocked\n', 'utf8')
  assert.deepEqual(await commitBoardChange(dir, '1.5', 'deferred'), { ok: true, committed: true })
  assert.equal(git('status', '--porcelain').stdout.trim(), '')
  assert.match(git('log', '-1', '--format=%B').stdout, /Bmad-Ticket: 1\.5/)
  assert.deepEqual(await commitBoardChange(dir, '1.5', 'deferred'), { ok: true, committed: false })
})

test('a standalone epic is its own container: closure is read from the container status', () => {
  const tickets = [{ ref: '1', epic: 'epic-solo', state: 'done' }, { ref: '2', epic: 'epic-solo', state: 'done' }]
  const open = { container_type: 'epic', folder: 'epic-solo', container_status: '', tickets }
  assert.deepEqual(epicRows(open), [{ slug: 'epic-solo', folder: 'epic-solo', status: '', standalone: true }])
  assert.equal(epicNeedsClosure(open, 'epic-solo'), true)
  assert.equal(epicStatus(open, 'epic-solo'), '')
  const closed = { ...open, container_status: 'done' }
  assert.equal(epicNeedsClosure(closed, 'epic-solo'), false)
  assert.equal(epicStatus(closed, 'epic-solo'), 'done')
  const unfinished = { ...open, tickets: [tickets[0], { ref: '2', epic: 'epic-solo', state: 'ready' }] }
  assert.equal(epicNeedsClosure(unfinished, 'epic-solo'), false)
  // An initiative lists its epics; its own folder is not an epic.
  assert.deepEqual(epicRows({ container_type: 'initiative', folder: 'initiative-x', tickets }), [])
  assert.equal(epicNeedsClosure({ container_type: 'initiative', folder: 'epic-solo', tickets }, 'epic-solo'), false)
})

test('nextTicketState keeps ticket risk so retry and follow-up prompts do not lose it', () => {
  const withRisk = nextTicketState({ head: 'abc', status: '', dirty: false }, '1.1', 'Core', 'epic-a', 'medium')
  assert.equal(withRisk.risk, 'medium')
  const withoutRisk = nextTicketState({ head: 'abc', status: '', dirty: false }, '1.2', 'Sub', 'epic-a')
  assert.equal('risk' in withoutRisk, false)
})

test('open tickets are the ones a run would still build: everything not done or dropped', () => {
  const board = { tickets: [
    { ref: '1.1', state: 'done' }, { ref: '1.2', state: 'review' }, { ref: '1.3', state: 'backlog' },
    { ref: '1.4', state: 'dropped' }, { ref: '1.5', state: 'blocked' }, { state: 'backlog' },
  ] }
  assert.deepEqual(openTickets(board).map((ticket) => ticket.ref), ['1.2', '1.3', '1.5'])
  assert.deepEqual(openTickets({ tickets: 'nope' }), [])
  assert.deepEqual(openTickets(undefined), [])
})
