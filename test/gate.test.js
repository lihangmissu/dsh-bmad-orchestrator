import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  APPROVE, BMAD_MODE_RULES, GATE_QUESTION_ID, HOLD, approvedMessage, gateContext, gateDecision, gateQuestion, heldMessage,
  expiredMessage, loopConsentMessage, loopConsentQuestion, retrospectivePath, retrospectiveVerdict,
} from '../lib/gate.js'

test('an expired card says to wait for 继续跑, not to ask another way', () => {
  const text = expiredMessage({ subject: 'ticket 1.2 的落地检查' }, 14)
  assert.match(text, /审批卡等了约 14 分钟没人回答，已收起；ticket 1\.2 的落地检查仍在等用户确认/)
  assert.match(text, /说「继续跑」会重新弹出审批卡/)
})

const awaiting = (fields) => ({ status: 'awaiting-operator', completed: [], ...fields })

test('a plan gate after the planning leg shows the plan', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-gate-'))
  await writeFile(join(dir, 'plan.md'), '## Intent\nexport csv', 'utf8')
  await writeFile(join(dir, 'story.md'), '# Export story', 'utf8')
  const run = awaiting({ awaitingKind: 'plan', current: { ref: '1.3', title: 'Export' } })
  const gate = gateQuestion(run, gateContext(run, { planPath: join(dir, 'plan.md'), storyPath: join(dir, 'story.md') }))
  assert.equal(gate.flag, 'approvePlan')
  assert.equal(gate.question.id, GATE_QUESTION_ID)
  assert.match(gate.question.question, /ticket 1\.3「Export」的 plan 写好了/)
  assert.equal(gate.question.detail, '## Intent\nexport csv')
  assert.deepEqual(gate.question.intent, { kind: 'plan-review', approve: APPROVE.plan })
  assert.deepEqual(gate.question.options.map((option) => option.label), [APPROVE.plan, HOLD])
})

test('a refined plan_checkpoint ticket is approved on its story file before dispatch', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-gate-'))
  await writeFile(join(dir, 'story.md'), '# Export story\n\n## Done when', 'utf8')
  const run = awaiting({ awaitingKind: 'plan', current: { ref: '1.3', title: 'Export' } })
  const gate = gateQuestion(run, gateContext(run, { planPath: join(dir, 'missing-plan.md'), storyPath: join(dir, 'story.md') }))
  assert.equal(gate.subject, 'ticket 1.3 的 story')
  assert.match(gate.question.question, /ticket 1\.3「Export」的 story 在下面，这张 ticket 要你开工前先批准/)
  assert.equal(gate.question.detail, '# Export story\n\n## Done when')
})

test('a plan gate with nothing readable still names where it looked', () => {
  const run = awaiting({ awaitingKind: 'plan', current: { ref: '1.3' } })
  const gate = gateQuestion(run, gateContext(run, { storyPath: '/p/story.md' }))
  assert.match(gate.question.detail, /没有读到 story 文件：\/p\/story\.md/)
})

test('an epic boundary gets no card: closing an epic is bmad-agent-po\'s, with the user', () => {
  const run = awaiting({ awaitingKind: 'epic', epicPending: 'epic-textkit' })
  assert.equal(gateQuestion(run, gateContext(run)), null)
  assert.equal(APPROVE.epic, undefined)
})

test('a done gate shows the landed commit, verify and review', () => {
  const landed = { ref: '1.2', commit: '5d1eaaff378f1b41', summary: 'top words', verify: ['python -m unittest → ok'], review: { route: 'quick', lenses: ['quick'] }, deferredHarvested: 2, warnings: ['oversized'] }
  const run = awaiting({ awaitingKind: 'done', doneCheckpointRef: '1.2', completed: [landed] })
  const gate = gateQuestion(run, gateContext(run))
  assert.match(gate.question.detail, /遗留：2 条/)
  assert.match(gate.question.detail, /提醒：oversized/)
  assert.equal(gate.flag, 'approveDone')
  assert.match(gate.question.detail, /提交：5d1eaaff378f/)
  assert.match(gate.question.detail, /验证：python -m unittest → ok/)
  assert.match(gate.question.detail, /评审：quick（quick）/)
})

test('HITL and non-awaiting runs get no card', () => {
  assert.equal(gateQuestion(awaiting({ awaitingKind: 'hitl', current: { ref: '2.1' } })), null)
  assert.equal(gateQuestion({ status: 'paused', awaitingKind: 'plan', current: { ref: '1.1' } }), null)
  assert.equal(gateQuestion(undefined), null)
})

test('only the approve option approves; typed text is a note', () => {
  const gate = { kind: 'plan', approve: APPROVE.plan, subject: 'ticket 1.3 的 plan' }
  assert.deepEqual(gateDecision({ answers: [{ id: GATE_QUESTION_ID, selected: [APPROVE.plan] }] }, gate), { approved: true })
  assert.deepEqual(gateDecision({ answers: [{ id: GATE_QUESTION_ID, selected: [HOLD] }] }, gate), { approved: false })
  assert.deepEqual(gateDecision({ answers: [{ id: GATE_QUESTION_ID, selected: [], custom: ' 先把导出改成 UTF-8 ' }] }, gate),
    { approved: false, note: '先把导出改成 UTF-8' })
  assert.deepEqual(gateDecision({ answers: [] }, gate), { approved: false })
})

test('the result text says what the person decided', () => {
  const gate = { kind: 'plan', approve: APPROVE.plan, subject: 'ticket 1.3 的 plan' }
  assert.match(approvedMessage(gate, 'NEXT'), /用户已在审批卡上批准 ticket 1\.3 的 plan[\s\S]*NEXT$/)
  assert.match(heldMessage(gate, { approved: false }), /选择先停在这里[\s\S]*不要自己继续/)
  assert.match(heldMessage(gate, { approved: false, note: '改成 UTF-8' }), /留言：「改成 UTF-8」[\s\S]*按留言处理/)
})

const OPEN = [
  { ref: '1.1', title: 'One', plan_checkpoint: true },
  { ref: '1.2', title: 'Two', hitl: true },
  { ref: '1.3', title: 'Three' },
]

test('the loop consent card names the project, lists what a run would build, and only its first option agrees', () => {
  const gate = loopConsentQuestion({ id: 't-1', title: 'chat topic', name: 'UnitConv CLI' }, OPEN)
  assert.equal(gate.flag, 'approveLoop')
  assert.equal(gate.question.id, GATE_QUESTION_ID)
  assert.match(gate.question.question, /「UnitConv CLI」是 bmad 模式.*3 张 ticket/)
  assert.equal(gate.question.detail, '- 1.1 One（开工前要你批准）\n- 1.2 Two（要人来做）\n- 1.3 Three')
  assert.deepEqual(gate.question.options.map((option) => option.label), [APPROVE.loop, HOLD])
  assert.equal(gateDecision({ answers: [{ id: GATE_QUESTION_ID, selected: [APPROVE.loop] }] }, gate).approved, true)
  assert.deepEqual(gateDecision({ answers: [{ id: GATE_QUESTION_ID, selected: [], custom: '跑吧' }] }, gate), { approved: false, note: '跑吧' })
  assert.equal(loopConsentQuestion({ id: 't-1', title: 'Only title' }, OPEN).subject, '「Only title」无人值守地跑')
})

test('a long board is cut on the card and says how many more there are', () => {
  const many = Array.from({ length: 34 }, (_, index) => ({ ref: `1.${index + 1}`, title: `T${index + 1}` }))
  const lines = loopConsentQuestion({ id: 't-1', title: 'Big' }, many).question.detail.split('\n')
  assert.equal(lines.length, 31)
  assert.equal(lines.at(-1), '- …还有 4 张')
})

test('without consent the result says nothing started and how the user can agree, and never invites the model to agree', () => {
  const gate = loopConsentQuestion({ id: 't-1', title: 'Demo' }, OPEN)
  const asked = loopConsentMessage(gate, OPEN, 't-1', undefined)
  assert.match(asked, /是 bmad 模式/)
  assert.match(asked, /没有启动，也没有改动任何东西/)
  assert.match(asked, /- 1\.3 Three/)
  assert.match(asked, /bmad_loop_start\(\{ taskId: "t-1", approveLoop: true \}\)/)
  assert.match(asked, /不要代为同意/)
  const held = loopConsentMessage(gate, OPEN, 't-1', { decision: { approved: false, note: '先做第一张给我看' } })
  assert.match(held, /留言：「先做第一张给我看」/)
  assert.match(held, /在当前会话里用 bmad-build 做 ticket 1\.1/)
  assert.match(held, /plan 给他看，他批准后再实现/)
  assert.match(held, /不要把整张 ticket 交给 subagent/)
  assert.match(asked, /在当前会话里用 bmad-build 做 ticket 1\.1.*不要把整张 ticket 交给 subagent/)
  assert.doesNotMatch(held, /approveLoop/, 'a person who said no is not asked again through the parameter')
  assert.match(loopConsentMessage(gate, OPEN, 't-1', { decision: { approved: false } }), /选择先停在这里/)
  const expired = loopConsentMessage(gate, OPEN, 't-1', { expired: 14 })
  assert.match(expired, /等了约 14 分钟没人回答/)
  assert.match(expired, /不要代为同意，也不要自己传 approveLoop/)
})

test('bmad mode keeps the user in charge: wait for their word, build in this session, never hand a ticket to a subagent', () => {
  const rules = BMAD_MODE_RULES.join('\n')
  assert.match(rules, /讲给用户，然后停下，等用户说开始；不要自己开工/)
  assert.match(rules, /在当前会话里用 bmad-build 做一张：plan 给用户看，用户批准后再实现/)
  assert.match(rules, /不要把整张 ticket 交给 subagent：它问不到用户，等于无人值守/)
})

test('the retrospective path and verdict match what bmad-retrospective writes', () => {
  assert.equal(retrospectivePath('/p', 'initiative-x', 'epic-a').replace(/\\/g, '/'), '/p/_bmad-output/initiative-x/tickets/epic-a/epic-a-retrospective.md')
  assert.equal(retrospectivePath('/p', 'epic-solo', 'epic-solo').replace(/\\/g, '/'), '/p/_bmad-output/epic-solo/epic-solo-retrospective.md')
  assert.equal(retrospectiveVerdict('---\nverdict: accepted-with-open-items\n---\n'), 'accepted-with-open-items')
  assert.equal(retrospectiveVerdict('# no frontmatter'), undefined)
})
