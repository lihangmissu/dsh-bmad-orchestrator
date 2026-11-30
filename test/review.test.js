import test from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'

import { resolveReviewPath, reviewProblems } from '../lib/review.js'

const project = 'C:\\work\\demo'
const good = [
  '---',
  'verdict: pass',
  'reviewer: independent',
  '---',
  'Ticket 1.2 review. '.repeat(20),
].join('\n')

test('a review artifact must be long, name the ticket and carry a passing verdict', () => {
  assert.deepEqual(reviewProblems(good, { ref: '1.2', startedAt: '2026-01-01T00:00:00Z', mtime: Date.parse('2026-01-01T01:00:00Z') }), [])
  assert.ok(reviewProblems('short', { ref: '1.2' }).length > 0)
  assert.ok(reviewProblems(good, { ref: '9.9' }).length > 0)
  assert.ok(reviewProblems('x'.repeat(300), { ref: '1.2' }).length > 0)
  assert.ok(reviewProblems(good.replace('reviewer: independent', ''), { ref: '1.2' }).length > 0)
  assert.ok(reviewProblems(good.replace('verdict: pass',
  'reviewer: independent', 'verdict: changes'), { ref: '1.2' }).length > 0)
  assert.ok(reviewProblems(good.replace('verdict: pass',
  'reviewer: independent', 'verdict: fail'), { ref: '1.2' }).length > 0)
})

test('a review older than the ticket is rejected', () => {
  const problems = reviewProblems(good, {
    ref: '1.2', startedAt: '2026-01-01T02:00:00Z', mtime: Date.parse('2026-01-01T01:00:00Z'),
  })
  assert.ok(problems.some((item) => item.includes('早于')))
})

test('review paths cannot escape the project', () => {
  assert.equal(resolveReviewPath(project, '..\\outside.md'), undefined)
  assert.equal(resolveReviewPath(project, 'docs/reviews/1.2.md'), join(project, 'docs', 'reviews', '1.2.md'))
})

