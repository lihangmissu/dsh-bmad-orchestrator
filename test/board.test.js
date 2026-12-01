import test from 'node:test'
import assert from 'node:assert/strict'

import { buildBoard } from '../lib/board.js'

const tickets = [
  { ref: '1.1', title: 'a', state: 'done', status: 'done', epic: 'epic-a', refined: true },
  { ref: '1.2', title: 'b', state: 'in-progress', status: 'blocked', blockedReason: 'waiting', epic: 'epic-a', refined: true },
  { ref: '2.1', title: 'c', state: 'backlog', status: '', epic: 'epic-b', refined: false },
]
const epics = [
  { slug: 'epic-a', id: 1, refined: true },
  { slug: 'epic-b', id: 2, refined: false },
  { slug: 'epic-empty', id: 3, refined: true },
]

test('the board groups tickets under their epic with counts', () => {
  const board = buildBoard({ tickets, epics })
  assert.deepEqual(board.epics.map((epic) => epic.slug), ['epic-a', 'epic-b', 'epic-empty'])
  assert.deepEqual(board.epics[0].counts, { total: 2, done: 1, blocked: 1, unrefined: 0 })
  assert.equal(board.epics[2].counts.total, 0)
})

test('gaps name blocked, unrefined and empty work', () => {
  const board = buildBoard({ tickets, epics })
  assert.deepEqual(board.gaps.blocked.map((ticket) => ticket.ref), ['1.2'])
  assert.deepEqual(board.gaps.unrefined.map((ticket) => ticket.ref), ['2.1'])
  assert.deepEqual(board.gaps.emptyEpics.map((epic) => epic.slug), ['epic-empty'])
  assert.deepEqual(board.gaps.unrefinedEpics.map((epic) => epic.slug), ['epic-b'])
})

test('an epic whose tickets are all finished waits for the user to close it', () => {
  const finished = [{ ref: '1.1', epic: 'epic-a', state: 'done' }, { ref: '1.2', epic: 'epic-a', state: 'dropped' }]
  const open = buildBoard({ tickets: finished, epics: [{ slug: 'epic-a', status: 'in-progress' }] }).epics[0]
  assert.equal(open.awaitingClosure, true)
  assert.equal(open.closed, false)
  const closed = buildBoard({ tickets: finished, epics: [{ slug: 'epic-a', status: 'done' }] }).epics[0]
  assert.equal(closed.awaitingClosure, false)
  assert.equal(closed.closed, true)
  assert.equal(buildBoard({ tickets, epics }).epics[0].awaitingClosure, false)
})

test('totals count tickets and epics', () => {
  const board = buildBoard({ tickets, epics })
  assert.deepEqual(board.totals, { tickets: 3, epics: 3, done: 1, blocked: 1 })
})

test('a ticket whose epic is missing still gets a group', () => {
  const board = buildBoard({ tickets: [{ ref: '9.1', epic: 'ghost', state: 'backlog' }], epics: [] })
  assert.equal(board.epics[0].slug, 'ghost')
  assert.equal(board.totals.tickets, 1)
})

test('an empty answer is an empty board, not a crash', () => {
  const board = buildBoard({})
  assert.deepEqual(board.epics, [])
  assert.equal(board.totals.tickets, 0)
})

test('initiative metadata, ready tickets and status counts come through', () => {
  const board = buildBoard({
    tickets,
    epics,
    folder: 'initiative-demo',
    containerType: 'initiative',
    readyEntries: ['2.1'],
  })
  assert.deepEqual(board.initiative, { folder: 'initiative-demo', type: 'initiative' })
  assert.deepEqual(board.ready.map((ticket) => ticket.ref), ['2.1'])
  assert.equal(board.counts.blocked, 1)
  assert.equal(board.counts.done, 1)
})
