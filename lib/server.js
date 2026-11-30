/**
 * Read-only HTTP surface for the BMAD Hub panel.
 *
 * The panel polls one endpoint; every expensive lookup (tickets.py, bmad-loop
 * list, CLI probes) is cached briefly so a 15 s refresh never fans out into a
 * process storm across many projects.
 */
import { readFile } from 'node:fs/promises'
import { join, basename } from 'node:path'
import { listTasks, getTask } from './store.js'
import { projectProgress, friendlyReason } from './progress.js'
import { environment } from './loop.js'
import { readRun, stateDir, tickets } from './dshloop.js'
import { findSessionForProject, sessionCandidatesForProject } from './sessions.js'
import { buildBoard } from './board.js'

const PROGRESS_TTL_MS = 60_000
const DETAIL_TTL_MS = 15_000
const TICKETS_TTL_MS = 10_000
const ENV_TTL_MS = 60_000

// Environment probes are warmed in the background: the first panel open must
// not wait for three child processes.
let envState = { at: 0, value: undefined, pending: null }

function currentEnv() {
  if (envState.value !== undefined && Date.now() - envState.at < ENV_TTL_MS) return envState.value
  if (envState.pending === null) {
    envState.pending = environment()
      .then((value) => { envState.value = value; envState.at = Date.now() })
      .catch(() => {})
      .finally(() => { envState.pending = null })
  }
  return envState.value
}

/** Run `fn` over `items` with at most `limit` in flight. */
async function mapLimit(items, limit, fn) {
  const results = new Array(items.length)
  let next = 0
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    for (;;) {
      const index = next
      next += 1
      if (index >= items.length) return
      results[index] = await fn(items[index], index)
    }
  })
  await Promise.all(workers)
  return results
}

const cache = new Map()
const inflight = new Map()

async function cached(key, ttl, load) {
  const hit = cache.get(key)
  if (hit !== undefined && Date.now() - hit.at < ttl) return hit.value
  const pending = inflight.get(key)
  if (pending !== undefined) return pending
  const run = load()
    .then((value) => {
      cache.set(key, { at: Date.now(), value })
      if (cache.size > 200) {
        for (const [oldKey, hit] of cache) {
          if (Date.now() - hit.at > PROGRESS_TTL_MS * 2) cache.delete(oldKey)
        }
      }
      return value
    })
    .finally(() => inflight.delete(key))
  inflight.set(key, run)
  return run
}

/** Read-only route guard: loopback hosts only (DNS-rebinding hardening). */
function loopbackRequest(req) {
  const remote = req?.socket?.remoteAddress
  if (typeof remote === 'string' && remote.length > 0
    && !['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1'].includes(remote)) return false
  const host = String(req?.headers?.host ?? '')
  if (host.length === 0) return true
  const name = host.startsWith('[')
    ? host.slice(0, host.indexOf(']') + 1).toLowerCase()
    : host.split(':')[0].toLowerCase()
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]'
}

function denyNonLoopback(res) {
  const body = JSON.stringify({ error: 'loopback access only' })
  res.writeHead(403, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
  })
  res.end(body)
}

function summarizeLoop(dir) {
  const run = readRun(dir)
  if (run === null || typeof run !== 'object') return { ok: true, count: 0, status: null, current: null, last: null }
  const completed = Array.isArray(run.completed) ? run.completed : []
  const last = completed.length > 0 ? completed[completed.length - 1] : null
  return {
    ok: true,
    count: completed.length,
    status: run.status,
    max: run.maxTickets,
    current: run.current?.ref ?? null,
    attempts: run.attempts ?? {},
    failed: run.failed ?? null,
    deferred: Array.isArray(run.deferred) ? run.deferred.length : 0,
    deferredRefs: Array.isArray(run.deferred) ? run.deferred.map((item) => item.ref) : [],
    last: last === null ? null : { ref: last.ref, title: last.title ?? null, at: last.at ?? null },
  }
}

/** Last N journal entries for the run of one project. */
export async function readJournal(dir, limit = 20) {
  try {
    const text = await readFile(join(stateDir(dir), 'journal.jsonl'), 'utf8')
    return text.trim().split('\n').slice(-limit).map((line) => {
      try { return JSON.parse(line) } catch { return { event: 'unparsed', raw: line.slice(0, 200) } }
    })
  } catch {
    return []
  }
}

/** Normalize a `tickets.py status` answer for the panel. */
export function normalizeTicketAnswer(answer) {
  if (answer?.ok !== true) return { ok: false, error: answer?.error ?? 'unknown error', tickets: [] }
  // tickets.py reports a domain failure as JSON on stdout with a non-zero exit.
  if (typeof answer.data?.error === 'string') {
    return { ok: false, error: friendlyReason(answer.data.error), tickets: [] }
  }
  const rows = Array.isArray(answer.data?.tickets) ? answer.data.tickets : []
  const tickets = rows.map((row) => ({
    ref: row.ref,
    title: row.title,
    state: row.state,
    status: row.status,
    risk: row.risk,
    epic: row.epic,
    hitl: row.hitl === true,
    estimate: row.estimate ?? null,
    covers: Array.isArray(row.covers) ? row.covers : [],
    blocks: Array.isArray(row.blocks) ? row.blocks : [],
    after: Array.isArray(row.after) ? row.after : [],
    blockedReason: row.blocked_reason || null,
    refined: row.refined === true,
  }))
  return {
    ok: true,
    tickets,
    epics: Array.isArray(answer.data?.epics) ? answer.data.epics : [],
    folder: answer.data?.folder ?? null,
    containerType: answer.data?.container_type ?? null,
    readyEntries: Array.isArray(answer.data?.ready_entries) ? answer.data.ready_entries : [],
    unrefinedEpics: Array.isArray(answer.data?.unrefined_epics) ? answer.data.unrefined_epics : [],
  }
}

/** Normalize `tickets.py status` rows for the panel. */
export async function readTickets(dir, skillsRoot) {
  return normalizeTicketAnswer(await tickets(dir, skillsRoot, ['status']))
}

/** A directory-derived project label, e.g. `20261129-bmad-skill-check` → `bmad-skill-check`. */
function defaultName(path) {
  const base = basename(String(path ?? ''))
  return base.replace(/^\d{8}-/, '') || base
}

/** One project's runtime detail: tickets, run, journal, session. */
export async function projectDetail(task, skillsRoot, getAgentStatus) {
  const [progress, ticketList] = await Promise.all([
    cached(`progress:${task.path}`, PROGRESS_TTL_MS, () => projectProgress(task.path, { skillsRoot })),
    cached(`tickets:${task.path}`, TICKETS_TTL_MS, () => readTickets(task.path, skillsRoot)),
  ])
  const journal = await readJournal(task.path)
  // Pre-0.6 projects have no recorded session; re-link them by working directory.
  const matched = task.sessionId ? undefined : await findSessionForProject(task.path)
  const sessionId = task.sessionId ?? matched?.id ?? null
  const sessionStatus = sessionId ? (getAgentStatus?.(sessionId) ?? 'unknown') : 'unknown'
  const candidates = sessionId === null ? await sessionCandidatesForProject(task.path) : []
  return {
    id: task.id,
    title: task.title,
    name: task.name ?? defaultName(task.path),
    status: task.status,
    mode: task.mode,
    path: task.path,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    summary: task.summary ?? null,
    sessionId,
    sessionStatus,
    sessionTitle: matched?.title ?? null,
    sessionSource: task.sessionId ? 'recorded' : matched ? 'matched' : null,
    sessionCandidates: candidates.map(({ id, title, lastPromptAt, archived }) => ({ id, title, lastPromptAt, archived })),
    progress,
    tickets: ticketList.tickets,
    ticketsError: ticketList.ok ? null : ticketList.error,
    board: ticketList.ok ? buildBoard({
      tickets: ticketList.tickets,
      epics: ticketList.epics,
      folder: ticketList.folder,
      containerType: ticketList.containerType,
      readyEntries: ticketList.readyEntries,
    }) : null,
    run: summarizeLoop(task.path),
    journal,
  }
}

/**
 * Register GET /bmad-hub/api/overview and /bmad-hub/api/project on the host web server.
 * @param webServer - the webserver service (route registry).
 * @param options - configured projects root, BMAD skills root, and a session-status probe.
 * @returns route disposers.
 */
export function registerOverview(webServer, { projectsRoot, skillsRoot, getAgentStatus }) {
  void currentEnv()
  const stopOverview = webServer.register({
    kind: 'exact',
    path: '/bmad-hub/api/overview',
    handler: async (req, res) => {
      if (!loopbackRequest(req)) { denyNonLoopback(res); return }
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET', 'content-length': '0', 'cache-control': 'no-store' })
        res.end()
        return
      }
      try {
        const all = (await listTasks()).filter((task) => task.status !== 'archived')
        const tasks = all.slice(0, 40)
        const projects = await mapLimit(tasks, 4, async (task) => {
          const progress = await cached(`progress:${task.path}`, PROGRESS_TTL_MS,
            () => projectProgress(task.path, { skillsRoot }))
          const loop = summarizeLoop(task.path)
          return {
            id: task.id,
            title: task.title,
            name: task.name ?? defaultName(task.path),
            status: task.status,
            mode: task.mode,
            path: task.path,
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
            summary: task.summary ?? null,
            sessionId: task.sessionId ?? null,
            currentTicket: loop.current,
            progress,
            loop,
          }
        })
        const env = currentEnv()
        const body = JSON.stringify({
          updatedAt: new Date().toISOString(),
          projectsRoot,
          total: all.length,
          env,
          projects,
        })
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(body),
          'cache-control': 'no-store',
        })
        res.end(body)
      } catch (error) {
        if (res.headersSent || res.writableEnded) return
        const body = JSON.stringify({ error: String(error?.message ?? error) })
        res.writeHead(500, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(body),
          'cache-control': 'no-store',
        })
        res.end(body)
      }
    },
  })

  const stopProject = webServer.register({
    kind: 'exact',
    path: '/bmad-hub/api/project',
    handler: async (req, res) => {
      if (!loopbackRequest(req)) { denyNonLoopback(res); return }
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET', 'content-length': '0', 'cache-control': 'no-store' })
        res.end()
        return
      }
      try {
        const id = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams.get('id')
        const task = id === null ? undefined : await getTask(id)
        if (task === undefined) {
          const body = JSON.stringify({ error: 'unknown project' })
          res.writeHead(404, {
            'content-type': 'application/json; charset=utf-8',
            'content-length': Buffer.byteLength(body),
            'cache-control': 'no-store',
          })
          res.end(body)
          return
        }
        const body = JSON.stringify(await cached(`detail:${task.id}:${task.updatedAt}`, DETAIL_TTL_MS,
          () => projectDetail(task, skillsRoot, getAgentStatus)))
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(body),
          'cache-control': 'no-store',
        })
        res.end(body)
      } catch (error) {
        if (res.headersSent || res.writableEnded) return
        const body = JSON.stringify({ error: String(error?.message ?? error) })
        res.writeHead(500, {
          'content-type': 'application/json; charset=utf-8',
          'content-length': Buffer.byteLength(body),
          'cache-control': 'no-store',
        })
        res.end(body)
      }
    },
  })

  return () => { stopProject?.(); stopOverview?.() }
}
