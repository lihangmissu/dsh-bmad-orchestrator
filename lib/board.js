/**
 * Board aggregation for the panel: epics with their tickets, plus the gaps a
 * reader should act on. Pure — the host feeds it `tickets.py status` output.
 */

/** @returns a board grouped by epic, with gaps and the next startable tickets. */
export function buildBoard({ tickets = [], epics = [], folder = null, containerType = null, readyEntries = [] } = {}) {
  const groups = new Map()
  for (const epic of epics) {
    groups.set(epic.slug, {
      slug: epic.slug,
      id: epic.id ?? null,
      status: epic.status || null,
      refined: epic.refined !== false,
      tickets: [],
    })
  }
  for (const ticket of tickets) {
    const key = ticket.epic ?? 'unknown'
    if (!groups.has(key)) groups.set(key, { slug: key, id: null, refined: true, tickets: [] })
    groups.get(key).tickets.push(ticket)
  }
  const board = [...groups.values()].map((epic) => {
    const done = epic.tickets.filter((ticket) => ticket.state === 'done').length
    const blocked = epic.tickets.filter((ticket) => ticket.status === 'blocked' || ticket.blockedReason).length
    const unrefined = epic.tickets.filter((ticket) => ticket.refined === false).length
    const closed = epic.status === 'done' || epic.status === 'dropped'
    // Finishing every ticket does not close an epic; the user does, through bmad-agent-po.
    const finished = epic.tickets.length > 0 && epic.tickets.every((ticket) => ticket.state === 'done' || ticket.state === 'dropped')
    return { ...epic, closed, awaitingClosure: finished && !closed, counts: { total: epic.tickets.length, done, blocked, unrefined } }
  })
  const byStatus = {}
  for (const ticket of tickets) {
    const key = ticket.status || ticket.state || 'backlog'
    byStatus[key] = (byStatus[key] ?? 0) + 1
  }
  const readySet = new Set(readyEntries)
  return {
    initiative: folder === null ? null : { folder, type: containerType },
    epics: board,
    gaps: {
      blocked: tickets.filter((ticket) => ticket.status === 'blocked' || ticket.blockedReason),
      unrefined: tickets.filter((ticket) => ticket.refined === false),
      emptyEpics: board.filter((epic) => epic.tickets.length === 0),
      unrefinedEpics: board.filter((epic) => epic.refined === false),
    },
    ready: tickets.filter((ticket) => readySet.has(ticket.ref)),
    counts: byStatus,
    totals: {
      tickets: tickets.length,
      epics: board.length,
      done: tickets.filter((ticket) => ticket.state === 'done').length,
      blocked: tickets.filter((ticket) => ticket.status === 'blocked' || ticket.blockedReason).length,
    },
  }
}
