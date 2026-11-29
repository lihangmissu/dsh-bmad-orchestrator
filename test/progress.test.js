import test from 'node:test'
import assert from 'node:assert/strict'
import { friendlyReason, parseJsonish, summarize } from '../lib/progress.js'

test('summarize computes progress from board counts', () => {
  const result = summarize({
    counts: { total: 10, done: 4, 'in-progress': 2, review: 1, backlog: 3, dropped: 0 },
    epics: [{}, {}],
  })
  assert.equal(result.planned, true)
  assert.equal(result.percent, 40)
  assert.equal(result.inProgress, 2)
  assert.equal(result.review, 1)
  assert.equal(result.epics, 2)
})

test('dropped tickets do not count against the deliverable', () => {
  const result = summarize({ counts: { total: 3, done: 1, dropped: 2 } })
  assert.equal(result.percent, 100)
})

test('a project with zero tickets is unplanned, not 100%', () => {
  const result = summarize({ counts: { total: 0, dropped: 0 } })
  assert.equal(result.planned, false)
  assert.match(result.reason, /还没有 ticket/)
})

test('a tree without counts is reported as unplanned, not as zero', () => {
  assert.equal(summarize({ folder: 'epic-a' }).planned, false)
  assert.equal(summarize({}).planned, false)
})

test('parseJsonish ignores progress noise and takes the last JSON line', () => {
  const text = 'Installed 1 package in 9ms\n{"error": "no active initiative"}\r\n'
  assert.deepEqual(parseJsonish(text), { error: 'no active initiative' })
})

test('parseJsonish returns undefined when no line is JSON', () => {
  assert.equal(parseJsonish('Traceback (most recent call last):\n  File "x"'), undefined)
})

test('a missing active initiative becomes an actionable Chinese reason', () => {
  assert.match(
    friendlyReason('no active initiative: set core.active_initiative in _bmad/custom/config.user.toml, or pass a folder'),
    /还没有 active initiative/,
  )
})

test('an incomplete _bmad is reported as a setup problem', () => {
  assert.match(friendlyReason('frontmatter.py is missing. Run bmad setup for this project.'), /重新运行 bmad setup/)
})

test('an unknown failure keeps its first line, bounded', () => {
  const reason = friendlyReason(`some unexpected failure ${'x'.repeat(500)}`)
  assert.ok(reason.length <= 240)
  assert.match(reason, /^some unexpected failure/)
})
