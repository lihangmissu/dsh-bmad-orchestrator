import test from 'node:test'
import assert from 'node:assert/strict'
import { STALL_AFTER_MS, projectInbox, projectSubagents, sortInbox } from '../lib/inbox.js'

const project = { id: 't-1', name: 'Release check', sessionId: 's-root' }
const awaiting = (fields) => ({ status: 'awaiting-operator', completed: [], ...fields })

test('each gate becomes one decision with the step that moves it', () => {
  const [plan] = projectInbox(project, awaiting({ awaitingKind: 'plan', current: { ref: '1.3', title: 'Export' } }))
  assert.equal(plan.severity, 'decision')
  assert.equal(plan.title, 'ticket 1.3「Export」等你批准开工')
  assert.match(plan.advice, /审批卡/)
  assert.equal(plan.sessionId, 's-root')

  const [hitl] = projectInbox(project, awaiting({ awaitingKind: 'hitl', current: { ref: '2.1' } }))
  assert.equal(hitl.title, 'ticket 2.1 需要你亲手完成')

  const [done] = projectInbox(project, awaiting({ awaitingKind: 'done', doneCheckpointRef: '1.2' }))
  assert.equal(done.title, 'ticket 1.2 已落地，等你检查')
})

test('an epic waits on its retrospective, then on the user closing it, whatever the verdict', () => {
  const run = awaiting({ awaitingKind: 'epic', epicPending: 'epic-textkit' })
  const [waiting] = projectInbox(project, run, { retro: { exists: false } })
  assert.equal(waiting.severity, 'attention')
  assert.match(waiting.advice, /bmad-retrospective/)
  for (const verdict of ['accepted', 'rejected']) {
    const [closing] = projectInbox(project, run, { retro: { exists: true, verdict } })
    assert.equal(closing.severity, 'decision')
    assert.equal(closing.title, `epic epic-textkit 等你确认完成（回顾结论：${verdict}）`)
    assert.match(closing.advice, /Sofia/)
  }
})

test('a paused run carries its reason', () => {
  const [item] = projectInbox(project, { status: 'paused', failed: 'x'.repeat(400), current: { ref: '1.1' } })
  assert.equal(item.kind, 'paused')
  assert.equal(item.title, '运行暂停在 ticket 1.1')
  assert.equal(item.detail.length, 281)
})

test('a running run is stalled only when its owner has stopped and nothing happened for a while', () => {
  const now = Date.parse('2026-11-30T13:00:00Z')
  const old = new Date(now - STALL_AFTER_MS - 60_000).toISOString()
  const fresh = new Date(now - 60_000).toISOString()
  const run = { status: 'running', current: { ref: '1.2' } }
  assert.equal(projectInbox(project, run, { liveness: 'working', lastEventAt: old, now }).length, 0)
  assert.equal(projectInbox(project, run, { liveness: 'stopped', lastEventAt: fresh, now }).length, 0)
  const [stalled] = projectInbox(project, run, { liveness: 'stopped', lastEventAt: old, now })
  assert.equal(stalled.kind, 'stalled')
  assert.match(stalled.title, /16 分钟没有进展/)
})

test('an owner nobody can see is not called a stall', () => {
  const now = Date.parse('2026-11-30T13:00:00Z')
  const old = new Date(now - STALL_AFTER_MS - 60_000).toISOString()
  const run = { status: 'running', current: { ref: '1.2' } }
  assert.equal(projectInbox(project, run, { liveness: 'unknown', lastEventAt: old, now }).length, 0)
  assert.equal(projectInbox(project, run, { lastEventAt: old, now }).length, 0)
})

test('finished or missing runs need nobody', () => {
  assert.deepEqual(projectInbox(project, null), [])
  assert.deepEqual(projectInbox(project, { status: 'done' }), [])
})

test('the inbox puts decisions first, newest first', () => {
  const sorted = sortInbox([
    { severity: 'stalled', at: '2026-11-30T12:00:00Z', title: 's' },
    { severity: 'decision', at: '2026-11-30T10:00:00Z', title: 'd-old' },
    { severity: 'attention', at: '2026-11-30T11:00:00Z', title: 'a' },
    { severity: 'decision', at: '2026-11-30T11:30:00Z', title: 'd-new' },
  ])
  assert.deepEqual(sorted.map((item) => item.title), ['d-new', 'd-old', 'a', 's'])
})

test('subagents keep catalog children and mark the current ticket', () => {
  const rows = projectSubagents([
    { kind: 'child', id: 'c1', parentId: 's-root', depth: 1, mode: 'continuable', label: 'ticket 1.1', activity: 'inactive' },
    { kind: 'child', id: 'c2', parentId: 'c1', depth: 2, mode: 'continuable', label: 'Review word_count change', activity: 'inactive' },
    { kind: 'child', id: 'c3', parentId: 's-root', depth: 1, mode: 'continuable', label: 'ticket 1.12', activity: 'running' },
    { kind: 'child', id: 'c4', parentId: 's-root', depth: 1, mode: 'continuable', label: 'review ticket 1.1', activity: 'running' },
    { kind: 'diagnostic', id: 'bad', reason: 'corrupt' },
  ], '1.1')
  assert.deepEqual(rows.map((row) => row.id), ['c1', 'c2', 'c3', 'c4'])
  assert.deepEqual(rows.filter((row) => row.current).map((row) => row.id), ['c1', 'c4'])
  assert.equal(rows[2].running, true)
  assert.deepEqual(projectSubagents(undefined, '1.1'), [])
})
