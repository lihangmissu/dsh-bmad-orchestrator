/**
 * HTTP surface for the BMAD Hub panel: read-only views plus three safe local
 * panel actions (archive, unarchive, stop_loop). Never edits BMAD ticket files.
 *
 * Expensive lookups (`tickets.py status`, git log, CLI probes) are cached
 * briefly so polling never fans out into a process storm across many projects,
 * while `?refresh=1` bypasses the cache on demand.
 */
import { existsSync } from 'node:fs'
import { readdir, readFile, stat } from 'node:fs/promises'
import { join, basename, relative } from 'node:path'
import { listTasks, getTask, patchTask } from './store.js'
import { projectProgress, friendlyReason, summarize } from './progress.js'
import { environment, runCollect } from './loop.js'
import {
  acquireProject, activeInitiative, epicRows, readRun, stateDir, statusTickets, writeRun,
} from './dshloop.js'
import { currentBranch } from './git.js'
import { findSessionForProject, sessionCandidatesForProject } from './sessions.js'
import { buildBoard } from './board.js'
import { retrospectivePath, retrospectiveVerdict } from './gate.js'
import { projectInbox, projectSubagents, sortInbox } from './inbox.js'
import { anySubagentRunning, ownerLiveness, runOwner } from './lease.js'

const PROGRESS_TTL_MS = 60_000
const DETAIL_TTL_MS = 15_000
const TICKETS_TTL_MS = 10_000
const ARTIFACTS_TTL_MS = 15_000
const ENV_TTL_MS = 60_000
const MAX_ACTION_BYTES = 8_192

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

async function cached(key, ttl, load, { bypass = false } = {}) {
  if (!bypass) {
    const hit = cache.get(key)
    if (hit !== undefined && Date.now() - hit.at < ttl) return hit.value
    const pending = inflight.get(key)
    if (pending !== undefined) return pending
  }
  const run = load()
    .then((value) => {
      cache.set(key, { at: Date.now(), value })
      if (cache.size > 300) {
        for (const [oldKey, entry] of cache) {
          if (Date.now() - entry.at > PROGRESS_TTL_MS * 2) cache.delete(oldKey)
        }
      }
      return value
    })
    .finally(() => inflight.delete(key))
  if (!bypass) inflight.set(key, run)
  return run
}

function invalidateProjectCache(task) {
  if (!task) return
  cache.delete(`progress:${task.path}`)
  cache.delete(`tickets:${task.path}`)
  cache.delete(`artifacts:${task.path}`)
  for (const key of [...cache.keys()]) {
    if (key.startsWith(`detail:${task.id}:`)) cache.delete(key)
  }
}

function clearCaches() {
  cache.clear()
}

function isLoopbackHost(raw) {
  const host = String(raw ?? '')
  if (host.length === 0) return true
  const name = host.startsWith('[')
    ? host.slice(0, host.indexOf(']') + 1).toLowerCase()
    : host.split(':')[0].toLowerCase()
  return name === '127.0.0.1' || name === 'localhost' || name === '[::1]'
}

/** Route guard: loopback hosts only (DNS-rebinding hardening). */
function loopbackRequest(req) {
  const remote = req?.socket?.remoteAddress
  if (typeof remote === 'string' && remote.length > 0
    && !['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1'].includes(remote)) return false
  return isLoopbackHost(req?.headers?.host)
}

/** Extra CSRF guard for state-changing POST actions: custom header + loopback Origin. */
function allowedActionOrigin(req) {
  const headers = req?.headers ?? {}
  if (String(headers['x-dsh-bmad-action'] ?? '') !== '1') return false
  const origin = headers.origin
  if (typeof origin === 'string' && origin.length > 0) {
    try {
      const parsed = new URL(origin)
      if (!isLoopbackHost(parsed.host)) return false
    } catch {
      return false
    }
  }
  return true
}

function sendJson(res, code, payload, extraHeaders = {}) {
  const body = JSON.stringify(payload)
  res.writeHead(code, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(body),
    'cache-control': 'no-store',
    ...extraHeaders,
  })
  res.end(body)
}

function denyNonLoopback(res) {
  sendJson(res, 403, { error: 'loopback access only' })
}

async function readJsonBody(req) {
  if (req?.body !== undefined && typeof req.body === 'object') return req.body
  if (typeof req?.body === 'string') return JSON.parse(req.body)
  return new Promise((resolve, reject) => {
    const chunks = []
    let bytes = 0
    req.on('data', (chunk) => {
      bytes += chunk.length
      if (bytes > MAX_ACTION_BYTES) {
        reject(Object.assign(new Error('request body too large'), { status: 413 }))
        return
      }
      chunks.push(chunk)
    })
    req.on('end', () => {
      try {
        const text = Buffer.concat(chunks).toString('utf8').trim()
        resolve(text.length > 0 ? JSON.parse(text) : {})
      } catch {
        reject(Object.assign(new Error('invalid JSON body'), { status: 400 }))
      }
    })
    req.on('error', reject)
  })
}

function summarizeCompleted(item) {
  return {
    ref: item.ref ?? null,
    title: item.title ?? null,
    epic: item.epic ?? null,
    at: item.at ?? null,
    summary: item.summary ?? null,
    commit: item.commit ?? null,
    verify: Array.isArray(item.verify) ? item.verify : [],
    untested: item.untested === true,
    review: item.review && typeof item.review === 'object'
      ? {
        route: item.review.route ?? null,
        lenses: Array.isArray(item.review.lenses) ? item.review.lenses : [],
        followupCycles: Number(item.review.followupCycles) || 0,
      }
      : null,
    deferredHarvested: Number(item.deferredHarvested) || 0,
    warnings: Array.isArray(item.warnings) ? item.warnings : [],
  }
}

function summarizeLoop(dir) {
  const run = readRun(dir)
  if (run === null || typeof run !== 'object') {
    return { ok: true, count: 0, status: null, current: null, last: null, completed: [], setAside: [] }
  }
  const completed = Array.isArray(run.completed) ? run.completed.map(summarizeCompleted) : []
  const last = completed.length > 0 ? completed[completed.length - 1] : null
  const setAside = Array.isArray(run.setAside)
    ? run.setAside.map((item) => ({
      ref: item.ref ?? null,
      reason: item.reason ?? null,
      preserved: Array.isArray(item.preserved) ? item.preserved : [],
    }))
    : []
  return {
    ok: true,
    id: run.id ?? null,
    count: completed.length,
    status: run.status,
    max: run.maxTickets,
    startedAt: run.startedAt ?? null,
    finishedAt: run.finishedAt ?? null,
    owner: run.owner ?? null,
    awaitingKind: run.awaitingKind ?? null,
    epicPending: run.epicPending ?? null,
    current: run.current?.ref ?? null,
    currentTitle: run.current?.title ?? null,
    attempts: run.attempts ?? {},
    failed: run.failed ?? null,
    deferred: Array.isArray(run.deferred) ? run.deferred.length : 0,
    deferredRefs: Array.isArray(run.deferred) ? run.deferred.map((item) => item.ref) : [],
    completed,
    setAside,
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

/** Normalize a `tickets.py status` answer for the panel, including standalone epics and progress. */
export function normalizeTicketAnswer(answer) {
  if (answer?.ok !== true) {
    const error = friendlyReason(answer?.error ?? 'unknown error')
    return { ok: false, error, tickets: [], progress: { planned: false, reason: error } }
  }
  // tickets.py reports a domain failure as JSON on stdout with a non-zero exit.
  if (typeof answer.data?.error === 'string') {
    const reason = friendlyReason(answer.data.error)
    return { ok: false, error: reason, tickets: [], progress: { planned: false, reason } }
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
    epics: epicRows(answer.data),
    folder: answer.data?.folder ?? null,
    containerType: answer.data?.container_type ?? null,
    readyEntries: Array.isArray(answer.data?.ready_entries) ? answer.data.ready_entries : [],
    unrefinedEpics: Array.isArray(answer.data?.unrefined_epics) ? answer.data.unrefined_epics : [],
    progress: summarize(answer.data),
  }
}

/** Normalize `tickets.py status` rows for the panel (standalone epics read their epic file status too). */
export async function readTickets(dir, skillsRoot) {
  if (!existsSync(join(dir, '_bmad'))) {
    return { ok: false, error: '尚未安装 _bmad', tickets: [], progress: { planned: false, reason: '尚未安装 _bmad' } }
  }
  return normalizeTicketAnswer(await statusTickets(dir, skillsRoot))
}

/** A directory-derived project label, e.g. `20261129-bmad-skill-check` → `bmad-skill-check`. */
function defaultName(path) {
  const base = basename(String(path ?? ''))
  return base.replace(/^\d{8}-/, '') || base
}

async function readTextCapped(path, maxChars) {
  try {
    const text = await readFile(path, 'utf8')
    return {
      content: text.length > maxChars ? text.slice(0, maxChars) : text,
      truncated: text.length > maxChars,
    }
  } catch {
    return undefined
  }
}

async function findRetrospectives(rootDir, outputDir, maxDepth = 4) {
  const found = []
  async function walk(dir, depth) {
    if (depth > maxDepth || !existsSync(dir)) return
    let entries
    try { entries = await readdir(dir, { withFileTypes: true }) } catch { return }
    for (const entry of entries) {
      const full = join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name.startsWith('.')) continue
        await walk(full, depth + 1)
      } else if (entry.isFile() && entry.name.endsWith('-retrospective.md')) {
        try {
          const info = await stat(full)
          found.push({ full, mtimeMs: info.mtimeMs, epic: entry.name.slice(0, -'-retrospective.md'.length) })
        } catch { /* ignore disappearing file */ }
      }
    }
  }
  await walk(outputDir, 0)
  found.sort((left, right) => right.mtimeMs - left.mtimeMs)
  const items = []
  for (const entry of found.slice(0, 6)) {
    const read = await readTextCapped(entry.full, 16_000)
    if (read === undefined) continue
    items.push({
      epic: entry.epic,
      path: relative(rootDir, entry.full).replace(/\\/g, '/'),
      verdict: retrospectiveVerdict(read.content) ?? null,
      content: read.content,
      truncated: read.truncated,
    })
  }
  return items
}

async function findDeferredDoc(projectPath) {
  const run = readRun(projectPath)
  const initiative = run?.initiative ?? activeInitiative(projectPath)
  if (typeof initiative === 'string' && initiative.length > 0) {
    const direct = join(projectPath, '_bmad-output', initiative, 'deferred-work.md')
    if (existsSync(direct)) {
      const read = await readTextCapped(direct, 24_000)
      if (read !== undefined) return { path: relative(projectPath, direct).replace(/\\/g, '/'), ...read }
    }
  }
  const outputDir = join(projectPath, '_bmad-output')
  if (!existsSync(outputDir)) return null
  try {
    for (const entry of await readdir(outputDir, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      const candidate = join(outputDir, entry.name, 'deferred-work.md')
      if (!existsSync(candidate)) continue
      const read = await readTextCapped(candidate, 24_000)
      if (read !== undefined) return { path: relative(projectPath, candidate).replace(/\\/g, '/'), ...read }
    }
  } catch { /* unreadable output dir */ }
  return null
}

async function readGitSummary(projectPath) {
  if (!existsSync(projectPath)) return { branch: null, dirtyCount: 0, commits: [] }
  const [branch, status, log] = await Promise.all([
    currentBranch(projectPath),
    runCollect('git', ['status', '--porcelain'], { cwd: projectPath, timeoutMs: 10_000 }),
    runCollect('git', ['log', '-n', '12', '--format=%H%x1f%h%x1f%aI%x1f%an%x1f%s'], { cwd: projectPath, timeoutMs: 10_000 }),
  ])
  const dirtyCount = status.ok
    ? status.stdout.split(/\r?\n/).filter((line) => line.trim().length > 0).length
    : 0
  const commits = log.ok
    ? log.stdout.split(/\r?\n/).filter((line) => line.length > 0).map((line) => {
      const [sha, short, at, author, ...rest] = line.split('\x1f')
      return { sha, short, at, author, subject: rest.join('\x1f') }
    })
    : []
  return { branch: branch ?? null, dirtyCount, commits }
}

/** Read-only deliverables and git history for the "交付与文件" tab. */
export async function projectArtifacts(task) {
  const taskPath = join(task.path, 'TASK.md')
  const [taskRead, deferredDoc, retrospectives, git] = await Promise.all([
    existsSync(taskPath) ? readTextCapped(taskPath, 24_000) : Promise.resolve(undefined),
    findDeferredDoc(task.path),
    findRetrospectives(task.path, join(task.path, '_bmad-output')),
    readGitSummary(task.path),
  ])
  return {
    id: task.id,
    taskDoc: taskRead === undefined ? null : { path: 'TASK.md', ...taskRead },
    deferredDoc,
    retrospectives,
    git,
  }
}

/** What in one project needs a person, read from its run, journal and retrospective. */
export async function projectInboxFor(task, getAgentStatus, listSubagents) {
  if (task?.status === 'archived') return []
  const run = readRun(task.path)
  if (run === null || typeof run !== 'object') return []
  const [last] = await readJournal(task.path, 1)
  let retro
  if (run.awaitingKind === 'epic' && typeof run.epicPending === 'string') {
    const folder = run.initiative ?? activeInitiative(task.path)
    const path = typeof run.epicRetrospective === 'string'
      ? run.epicRetrospective
      : (typeof folder === 'string' ? retrospectivePath(task.path, folder, run.epicPending) : undefined)
    const text = path !== undefined && existsSync(path) ? await readFile(path, 'utf8').catch(() => undefined) : undefined
    retro = { exists: text !== undefined, verdict: retrospectiveVerdict(text) ?? null }
  }
  const owner = runOwner(run, task)
  let liveness
  if (owner !== undefined && run.status === 'running') {
    let entries
    try {
      entries = typeof listSubagents === 'function' ? await listSubagents(owner) : undefined
    } catch {
      entries = undefined
    }
    liveness = ownerLiveness({ status: getAgentStatus?.(owner) ?? 'unknown', subagentRunning: anySubagentRunning(entries) })
  }
  return projectInbox({ id: task.id, name: task.name ?? defaultName(task.path), sessionId: owner ?? null }, run, {
    retro, liveness, lastEventAt: last?.at ?? null,
  })
}

/** Subagents under the project session; an unavailable catalog is an empty list. */
async function subagentsFor(sessionId, listSubagents, currentRef) {
  if (typeof sessionId !== 'string' || typeof listSubagents !== 'function') return []
  try {
    return projectSubagents(await listSubagents(sessionId), currentRef)
  } catch {
    return []
  }
}

/** One project's runtime detail: tickets, run, journal, session, what needs a person, subagents. */
export async function projectDetail(task, skillsRoot, getAgentStatus, listSubagents, { bypassCache = false } = {}) {
  const ticketList = await cached(`tickets:${task.path}`, TICKETS_TTL_MS, () => readTickets(task.path, skillsRoot), { bypass: bypassCache })
  const progress = ticketList.progress ?? { planned: false, reason: ticketList.error ?? '尚未规划' }
  // Keep overview's progress cache aligned with the fresh ticket snapshot we just read.
  cache.set(`progress:${task.path}`, { at: Date.now(), value: progress })

  const journal = await readJournal(task.path)
  const runRaw = readRun(task.path)
  // The run's owner drives it; pre-0.6 projects have no recorded session and are re-linked by working directory.
  const owner = runOwner(runRaw, task)
  const matched = owner ? undefined : await findSessionForProject(task.path)
  const sessionId = owner ?? matched?.id ?? null
  const sessionStatus = sessionId ? (getAgentStatus?.(sessionId) ?? 'unknown') : 'unknown'
  const candidates = sessionId === null ? await sessionCandidatesForProject(task.path) : []
  return {
    id: task.id,
    title: task.title,
    name: task.name ?? defaultName(task.path),
    status: task.status,
    mode: task.mode,
    adopted: task.adopted === true,
    path: task.path,
    createdAt: task.createdAt,
    updatedAt: task.updatedAt,
    summary: task.summary ?? null,
    sessionId,
    sessionStatus,
    sessionTitle: matched?.title ?? null,
    sessionSource: owner ? 'recorded' : matched ? 'matched' : null,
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
    inbox: await projectInboxFor(task, getAgentStatus, listSubagents),
    subagents: await subagentsFor(sessionId, listSubagents, runRaw?.current?.ref),
  }
}

function restoredStatusFor(task, run) {
  if (run?.status === 'done') return 'done'
  if (run?.status === 'stopped') return 'stopped'
  if (run?.status === 'paused') return 'blocked'
  if (run?.status === 'awaiting-operator') return 'awaiting'
  if (typeof task.summary === 'string' && task.summary.trim().length > 0) return 'done'
  return 'created'
}

/**
 * Execute one narrow panel action (`archive`, `unarchive`, `stop_loop`).
 * Never edits BMAD ticket/plan files.
 */
export async function handleAction(body, { getAgentStatus, listSubagents } = {}) {
  const action = body?.action
  const id = body?.id
  if (typeof action !== 'string' || typeof id !== 'string' || id.length === 0) {
    return { status: 400, payload: { error: 'missing action or project id' } }
  }
  const task = await getTask(id)
  if (task === undefined) return { status: 404, payload: { error: 'unknown project' } }

  if (action === 'archive') {
    if (task.status === 'archived') return { status: 200, payload: { ok: true, id: task.id, status: 'archived', message: '该项目已经归档。' } }
    const run = readRun(task.path)
    if (run?.status === 'running') {
      return { status: 409, payload: { error: 'loop 还在运行，请先停止 loop 再归档。' } }
    }
    await patchTask(task.id, { status: 'archived' })
    invalidateProjectCache(task)
    return { status: 200, payload: { ok: true, id: task.id, status: 'archived', message: '项目已归档。' } }
  }

  if (action === 'unarchive') {
    if (task.status !== 'archived') return { status: 409, payload: { error: '该项目未处于归档状态。' } }
    const nextStatus = restoredStatusFor(task, readRun(task.path))
    await patchTask(task.id, { status: nextStatus })
    invalidateProjectCache(task)
    return { status: 200, payload: { ok: true, id: task.id, status: nextStatus, message: '项目已取消归档。' } }
  }

  if (action === 'stop_loop') {
    if (task.status === 'archived') return { status: 409, payload: { error: '任务已归档，取消归档后再操作。' } }
    const release = acquireProject(task.path)
    if (release === undefined) return { status: 409, payload: { error: '该项目已有一次 loop 切换在进行，请稍后再试。' } }
    try {
      const run = readRun(task.path)
      if (run === null || typeof run !== 'object') return { status: 409, payload: { error: '没有可停止的 loop。' } }
      if (run.status === 'done' || run.status === 'stopped') {
        return { status: 409, payload: { error: `该 run 已 ${run.status}，无需停止。` } }
      }
      const owner = runOwner(run, task)
      if (owner !== undefined && run.status === 'running' && body?.force !== true) {
        let entries
        try { entries = typeof listSubagents === 'function' ? await listSubagents(owner) : undefined } catch { entries = undefined }
        const liveness = ownerLiveness({ status: getAgentStatus?.(owner) ?? 'unknown', subagentRunning: anySubagentRunning(entries) })
        if (liveness === 'working') {
          return {
            status: 409,
            payload: {
              error: '驱动这个 run 的会话或 subagent 仍在运行。建议先去原会话停止；确认要强制终止 loop 编排状态，请点「强制停止」。',
              needsForce: true,
            },
          }
        }
      }
      const stoppedRef = run.current?.ref ?? null
      const reason = typeof body?.reason === 'string' && body.reason.trim().length > 0 ? body.reason.trim().slice(0, 200) : '面板手动停止'
      run.status = 'stopped'
      run.finishedAt = new Date().toISOString()
      run.current = undefined
      writeRun(task.path, run, { event: 'stopped', ticket: stoppedRef, reason })
      if (task.status !== 'done') await patchTask(task.id, { status: 'stopped' })
      invalidateProjectCache(task)
      return {
        status: 200,
        payload: { ok: true, id: task.id, status: task.status === 'done' ? 'done' : 'stopped', message: `已停止 loop${stoppedRef ? `（ticket ${stoppedRef} 未标记）` : ''}。` },
      }
    } finally {
      release()
    }
  }

  return { status: 400, payload: { error: `unknown action: ${action}` } }
}

/**
 * Register GET /bmad-hub/api/{overview,project,artifacts} and POST /bmad-hub/api/action.
 * @param webServer - the webserver service (route registry).
 * @param options - configured projects root, BMAD skills root, and session probes.
 * @returns route disposers.
 */
export function registerOverview(webServer, { projectsRoot, skillsRoot, getAgentStatus, listSubagents }) {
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
        const params = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
        const includeArchived = params.get('includeArchived') === '1'
        const refresh = params.get('refresh') === '1'
        if (refresh) clearCaches()

        const every = await listTasks()
        const archivedCount = every.filter((task) => task.status === 'archived').length
        const visible = includeArchived ? every : every.filter((task) => task.status !== 'archived')
        const tasks = visible.slice(0, 60)
        const projects = await mapLimit(tasks, 4, async (task) => {
          const progress = await cached(`progress:${task.path}`, PROGRESS_TTL_MS,
            () => projectProgress(task.path, { skillsRoot }), { bypass: refresh })
          const runRaw = readRun(task.path)
          const loop = summarizeLoop(task.path)
          const inbox = task.status === 'archived' ? [] : await projectInboxFor(task, getAgentStatus, listSubagents)
          return {
            id: task.id,
            title: task.title,
            name: task.name ?? defaultName(task.path),
            status: task.status,
            mode: task.mode,
            adopted: task.adopted === true,
            path: task.path,
            createdAt: task.createdAt,
            updatedAt: task.updatedAt,
            summary: task.summary ?? null,
            sessionId: runOwner(runRaw, task) ?? task.sessionId ?? null,
            currentTicket: loop.current,
            progress,
            loop,
            inbox,
          }
        })
        const env = currentEnv()
        sendJson(res, 200, {
          updatedAt: new Date().toISOString(),
          projectsRoot,
          total: visible.length,
          archivedCount,
          env,
          inbox: sortInbox(projects.flatMap((project) => project.inbox)),
          projects,
        })
      } catch (error) {
        if (res.headersSent || res.writableEnded) return
        sendJson(res, 500, { error: String(error?.message ?? error) })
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
        const params = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
        const id = params.get('id')
        const refresh = params.get('refresh') === '1'
        const task = id === null ? undefined : await getTask(id)
        if (task === undefined) { sendJson(res, 404, { error: 'unknown project' }); return }
        if (refresh) invalidateProjectCache(task)
        const payload = await cached(`detail:${task.id}:${task.updatedAt}`, DETAIL_TTL_MS,
          () => projectDetail(task, skillsRoot, getAgentStatus, listSubagents, { bypassCache: refresh }), { bypass: refresh })
        sendJson(res, 200, payload)
      } catch (error) {
        if (res.headersSent || res.writableEnded) return
        sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  })

  const stopArtifacts = webServer.register({
    kind: 'exact',
    path: '/bmad-hub/api/artifacts',
    handler: async (req, res) => {
      if (!loopbackRequest(req)) { denyNonLoopback(res); return }
      if (req.method !== 'GET') {
        res.writeHead(405, { allow: 'GET', 'content-length': '0', 'cache-control': 'no-store' })
        res.end()
        return
      }
      try {
        const params = new URL(req.url ?? '/', 'http://127.0.0.1').searchParams
        const id = params.get('id')
        const refresh = params.get('refresh') === '1'
        const task = id === null ? undefined : await getTask(id)
        if (task === undefined) { sendJson(res, 404, { error: 'unknown project' }); return }
        const payload = await cached(`artifacts:${task.path}`, ARTIFACTS_TTL_MS, () => projectArtifacts(task), { bypass: refresh })
        sendJson(res, 200, payload)
      } catch (error) {
        if (res.headersSent || res.writableEnded) return
        sendJson(res, 500, { error: String(error?.message ?? error) })
      }
    },
  })

  const stopAction = webServer.register({
    kind: 'exact',
    path: '/bmad-hub/api/action',
    handler: async (req, res) => {
      if (!loopbackRequest(req)) { denyNonLoopback(res); return }
      if (req.method !== 'POST') {
        res.writeHead(405, { allow: 'POST', 'content-length': '0', 'cache-control': 'no-store' })
        res.end()
        return
      }
      if (!allowedActionOrigin(req)) {
        sendJson(res, 403, { error: 'action requires same-origin DSH panel header' })
        return
      }
      try {
        const body = await readJsonBody(req)
        const outcome = await handleAction(body, { getAgentStatus, listSubagents })
        sendJson(res, outcome.status, outcome.payload)
      } catch (error) {
        if (res.headersSent || res.writableEnded) return
        sendJson(res, error?.status ?? 500, { error: String(error?.message ?? error) })
      }
    },
  })

  return () => { stopAction?.(); stopArtifacts?.(); stopProject?.(); stopOverview?.() }
}
