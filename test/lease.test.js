import test from 'node:test'
import assert from 'node:assert/strict'
import { anySubagentRunning, claimDecision, ownerLiveness, runOwner } from '../lib/lease.js'

test('the owner is working while it or any subagent under it runs', () => {
  assert.equal(ownerLiveness({ status: 'running', subagentRunning: false }), 'working')
  assert.equal(ownerLiveness({ status: 'running', subagentRunning: undefined }), 'working')
  assert.equal(ownerLiveness({ status: 'idle', subagentRunning: true }), 'working')
  assert.equal(ownerLiveness({ status: 'gone', subagentRunning: true }), 'working')
})

test('the owner has stopped only when DSH says so: idle or gone, with no subagent running', () => {
  assert.equal(ownerLiveness({ status: 'idle', subagentRunning: false }), 'stopped')
  assert.equal(ownerLiveness({ status: 'gone', subagentRunning: false }), 'stopped')
})

test('what DSH cannot see is unknown, never stopped', () => {
  assert.equal(ownerLiveness({ status: 'unknown', subagentRunning: false }), 'unknown')
  assert.equal(ownerLiveness({ status: 'idle', subagentRunning: undefined }), 'unknown')
  assert.equal(ownerLiveness({ status: 'something-new', subagentRunning: false }), 'unknown')
})

test('every running subagent counts, not just the recent ones; no listing is no answer', () => {
  const many = Array.from({ length: 60 }, (_, index) => ({ kind: 'child', id: `s${index}`, activity: index === 0 ? 'running' : 'idle' }))
  assert.equal(anySubagentRunning(many), true)
  assert.equal(anySubagentRunning([{ kind: 'diagnostic', activity: 'running' }]), false)
  assert.equal(anySubagentRunning(undefined), undefined)
})

test('a takeover needs a stopped owner, or the person\'s word when DSH cannot tell', () => {
  assert.deepEqual(claimDecision({ owner: 'a', caller: 'a', liveness: undefined }), { action: 'own' })
  assert.deepEqual(claimDecision({ owner: undefined, caller: 'b' }), { action: 'own' })
  assert.deepEqual(claimDecision({ owner: 'a', caller: 'b', liveness: 'stopped' }), { action: 'takeover' })
  assert.deepEqual(claimDecision({ owner: 'a', caller: 'b', liveness: 'working' }), { action: 'refuse', liveness: 'working' })
  assert.deepEqual(claimDecision({ owner: 'a', caller: 'b', liveness: 'working', force: true }), { action: 'refuse', liveness: 'working' })
  assert.deepEqual(claimDecision({ owner: 'a', caller: 'b', liveness: 'unknown' }), { action: 'refuse', liveness: 'unknown' })
  assert.deepEqual(claimDecision({ owner: 'a', caller: 'b', liveness: 'unknown', force: true }), { action: 'takeover' })
})

test('the run records its owner; older runs fall back to the task\'s session', () => {
  assert.equal(runOwner({ owner: 'b' }, { sessionId: 'a' }), 'b')
  assert.equal(runOwner({}, { sessionId: 'a' }), 'a')
  assert.equal(runOwner(undefined, {}), undefined)
})
