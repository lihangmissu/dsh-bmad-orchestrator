import test from 'node:test'
import assert from 'node:assert/strict'
import { handBackReport } from '../lib/handback.js'

const run = {
  completed: [
    { ref: '1.1', title: 'Word count', commit: 'e0bd105aa1', review: { route: 'quick' }, deferredHarvested: 0 },
    { ref: '1.2', title: 'Top words', commit: '3781d17bb2', review: { route: 'thorough' }, deferredHarvested: 2, warnings: ['oversized'] },
  ],
}

test('the hand-back lists each landed ticket with its commit, review depth, deferred items and warnings', () => {
  const text = handBackReport(run, { tickets: [], epics: [] })
  assert.match(text, /^交接：/)
  assert.match(text, /- 完成：1\.1 Word count · 提交 e0bd105 · 评审 quick$/m)
  assert.match(text, /- 完成：1\.2 Top words · 提交 3781d17 · 评审 thorough · 遗留 2 条 · 提醒 oversized$/m)
})

test('the hand-back names what is still open and why, and epics waiting to be closed', () => {
  const text = handBackReport(run, {
    tickets: [
      { ref: '1.1', epic: 'epic-a', state: 'done' },
      { ref: '1.2', epic: 'epic-a', state: 'done' },
      { ref: '2.1', epic: 'epic-b', title: 'Import', state: 'blocked', blocked_reason: 'spec says CSV and JSON' },
      { ref: '2.2', epic: 'epic-b', title: 'Sync', state: 'blocked', waiting_on: ['2.1'] },
      { ref: '2.3', epic: 'epic-b', title: 'Sign-off', state: 'ready', hitl: true },
    ],
    epics: [{ slug: 'epic-a', status: 'in-progress' }, { slug: 'epic-b', status: 'in-progress' }],
  })
  assert.match(text, /- 未完成：2\.1 Import（卡住：spec says CSV and JSON）/)
  assert.match(text, /- 未完成：2\.2 Sync（等 2\.1）/)
  assert.match(text, /- 未完成：2\.3 Sign-off（要人亲手做）/)
  assert.match(text, /- epic epic-a 的 ticket 都做完了，等用户用 bmad-agent-po 确认关闭/)
  assert.doesNotMatch(text, /epic epic-b 的 ticket 都做完了/)
})

test('a ticket set aside after its retries names where the failed attempt was saved', () => {
  const text = handBackReport({ completed: [], setAside: [{ ref: '2.1', preserved: ['attempt-preserve/2.1-a'] }] }, {
    tickets: [{ ref: '2.1', title: 'Import', state: 'blocked', blocked_reason: 'verify failed' }],
    epics: [],
  })
  assert.match(text, /- 未完成：2\.1 Import（卡住：verify failed；失败的尝试保存在 attempt-preserve\/2\.1-a）/)
})

test('a closed epic and an unreadable tree are reported plainly', () => {
  const closed = handBackReport({ completed: [] }, { tickets: [{ ref: '1.1', epic: 'epic-a', state: 'done' }], epics: [{ slug: 'epic-a', status: 'done' }] })
  assert.equal(closed, '交接：\n- 本轮没有落地的 ticket')
  assert.match(handBackReport(run, undefined), /读不到工单树/)
})

test('a standalone epic left open is handed back for the user to close', () => {
  const tickets = [{ ref: '1', epic: 'epic-solo', state: 'done' }]
  const open = handBackReport({ completed: [] }, { container_type: 'epic', folder: 'epic-solo', container_status: '', tickets })
  assert.match(open, /epic epic-solo 的 ticket 都做完了，等用户用 bmad-agent-po 确认关闭/)
  const closed = handBackReport({ completed: [] }, { container_type: 'epic', folder: 'epic-solo', container_status: 'done', tickets })
  assert.doesNotMatch(closed, /确认关闭/)
})

test('a ticket the orchestrator ran no test command for says so', () => {
  const text = handBackReport({ completed: [{ ref: '1', title: 'One', commit: 'abcdef123', verify: [], untested: true }, { ref: '2', title: 'Two', commit: '1234567aa', verify: ['npm test --silent → ok'] }] }, { tickets: [], epics: [] })
  assert.match(text, /1 One · 提交 abcdef1 · 编排器未独立跑测试/)
  assert.doesNotMatch(text.split('\n').find((line) => line.includes('2 Two')), /未独立跑测试/)
})
