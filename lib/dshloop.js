/**
 * DSH loop: the deterministic part of a BMAD build cycle, executed by DSH.
 *
 * bmad-loop hands each story to an external coding CLI; this loop hands it to
 * the current DSH agent, which runs the BMAD build skill. The orchestrator still
 * owns selection, verification and the board write, so progress never depends on
 * what a model says about itself.
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, openSync, closeSync, writeSync, statSync, copyFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { dirname, join, relative } from 'node:path'
import { fileURLToPath } from 'node:url'
import { failureReason, malformedProblem, runCollect, runShell } from './loop.js'
import { commitIdentity, commitPath, hasPublished } from './git.js'
export { commitPath } from './git.js'
import { parseJsonish } from './progress.js'

const RUN_FILE = 'run.json'
const JOURNAL = 'journal.jsonl'
const PLAN_FIELDS_SCRIPT = join(dirname(fileURLToPath(import.meta.url)), 'plan_fields.py')

/** In-process guard: one loop transition at a time per project. */
const busy = new Set()
const LOCK_STALE_MS = 6 * 60 * 60 * 1000

function pidAlive(pid) {
  if (!Number.isFinite(pid)) return false
  try { process.kill(pid, 0); return true } catch { return false }
}

/** Take the project lock, or return undefined when a transition is already running. */
export function acquireProject(dir) {
  const key = dir.toLowerCase()
  if (busy.has(key)) return undefined
  const lockFile = join(stateDir(dir), 'lock')
  mkdirSync(stateDir(dir), { recursive: true })
  const token = randomUUID()
  let fd
  try {
    fd = openSync(lockFile, 'wx')
  } catch (error) {
    if (error?.code !== 'EEXIST') throw error
    let stale = false
    try {
      const info = JSON.parse(readFileSync(lockFile, 'utf8'))
      stale = Date.now() - Number(info?.at) > LOCK_STALE_MS || !pidAlive(Number(info?.pid))
    } catch {
      try { stale = Date.now() - statSync(lockFile).mtimeMs > LOCK_STALE_MS } catch { stale = false }
    }
    if (stale) {
      // Move the stale lock aside first so only one contender can take it.
      const aside = `${lockFile}.stale-${token}`
      try {
        renameSync(lockFile, aside)
        unlinkSync(aside)
        fd = openSync(lockFile, 'wx')
      } catch { /* someone else took it over */ }
    }
    if (fd === undefined) return undefined
  }
  busy.add(key)
  try {
    writeSync(fd, JSON.stringify({ pid: process.pid, at: Date.now(), token }))
  } finally {
    closeSync(fd)
  }
  return () => {
    busy.delete(key)
    try {
      const info = JSON.parse(readFileSync(lockFile, 'utf8'))
      if (info?.token === token) unlinkSync(lockFile)
    } catch { /* already released or taken over */ }
  }
}

/**
 * Run state lives under DSH_HOME, never inside the project: writing it there
 * would dirty the very worktree the checkpoint uses as evidence.
 */
export function stateDir(dir) {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  const key = createHash('sha1').update(dir.toLowerCase()).digest('hex').slice(0, 12)
  return join(home, 'orchestrator', 'loops', key)
}

function paths(dir) {
  const base = stateDir(dir)
  return { base, run: join(base, RUN_FILE), journal: join(base, JOURNAL) }
}

/**
 * Prefer the project's own installed `tickets.py` (its `_bmad` version), and
 * fall back to the active skills tree when a project was installed without it.
 */
function script(dir, skillsRoot) {
  const local = join(dir, '_bmad', 'method', 'scripts', 'tickets.py')
  if (existsSync(local)) return local
  return join(skillsRoot, 'bmod-method', 'scripts', 'tickets.py')
}

/** Run one tickets.py subcommand and return its JSON answer (from stdout or uv's stderr). */
export async function tickets(dir, skillsRoot, args) {
  const bin = script(dir, skillsRoot)
  if (!existsSync(bin)) return { ok: false, error: `找不到 tickets.py：${bin}` }
  const viaUv = await runCollect('uv', ['run', bin, '--project-root', dir, ...args], { cwd: dir, timeoutMs: 60_000 })
  const garbled = malformedProblem(viaUv, 'tickets.py')
  if (garbled !== undefined) return { ok: false, error: garbled }
  const parsed = parseJsonish(viaUv.stdout) ?? parseJsonish(viaUv.stderr)
  if (parsed !== undefined) return { ok: true, data: parsed }
  if (viaUv.code === null) {
    const viaPython = await runCollect('python', [bin, '--project-root', dir, ...args], { cwd: dir, timeoutMs: 60_000 })
    const pythonGarbled = malformedProblem(viaPython, 'tickets.py')
    if (pythonGarbled !== undefined) return { ok: false, error: pythonGarbled }
    const pythonParsed = parseJsonish(viaPython.stdout) ?? parseJsonish(viaPython.stderr)
    if (pythonParsed !== undefined) return { ok: true, data: pythonParsed }
    return { ok: false, code: viaPython.code, error: failureReason(viaPython) || 'tickets.py failed' }
  }
  return { ok: false, error: failureReason(viaUv) }
}

/** Current git head, the porcelain status, and whether the tree is dirty. */
export async function gitState(dir) {
  const head = await runCollect('git', ['rev-parse', 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
  if (!head.ok) return undefined
  const status = await runCollect('git', ['status', '--porcelain'], { cwd: dir, timeoutMs: 15_000 })
  const porcelain = status.stdout.trim()
  return { head: head.stdout.trim(), status: porcelain, dirty: porcelain.length > 0 }
}

/**
 * Whether the ticket produced evidence.
 *
 * A new commit counts, and so does a worktree diff that differs from the
 * starting snapshot — otherwise unrelated dirty files at start would keep
 * passing every checkpoint. Runs from before `baselineStatus` existed fall
 * back to the plain dirty bit.
 */
export function workChanged(baseline, current) {
  if (current === undefined) return true
  const headMoved = typeof baseline.baseline === 'string' && baseline.baseline.length > 0
    && current.head !== baseline.baseline
  if (headMoved) return true
  if (typeof baseline.baselineStatus === 'string') return current.status !== baseline.baselineStatus
  return current.dirty
}

/** Ask the ticket tree what can start now. */
/**
 * Classify a `tickets.py next` payload.
 *
 * A program or multi-initiative container answers with `initiatives`/`ready`
 * instead of the executable lists; treating that as "empty" would close a large
 * tree as done without building anything.
 */
export function classifyTicketList(data) {
  if (data === null || typeof data !== 'object') return { ok: false, error: 'ticket 树返回了非对象结果' }
  if (typeof data.error === 'string') return { ok: false, error: data.error }
  if (!Array.isArray(data.ready_to_start) && (Array.isArray(data.initiatives) || Array.isArray(data.ready))) {
    const names = (data.initiatives ?? []).map((item) => item.slug ?? item.title ?? item.id).filter(Boolean)
    const suffix = names.length > 0 ? ` 可用 initiative：${names.join(', ')}。` : ''
    return { ok: false, error: `这是 program/initiative 容器根，不是可执行叶子树；先在 BMAD 里选中一个 epic/initiative 再启动 loop。${suffix}` }
  }
  return {
    ok: true,
    ready: Array.isArray(data.ready_to_start) ? data.ready_to_start : [],
    inProgress: Array.isArray(data.in_progress) ? data.in_progress : [],
    refine: Array.isArray(data.ready_to_refine) ? data.ready_to_refine : [],
    blocked: Array.isArray(data.blocked) ? data.blocked : [],
  }
}

/** What a paused run with no current ticket should do after re-picking. */
export function resumeEmptyAction(picked) {
  if (picked?.empty === true) {
    if (picked.blocked === true || picked.refine === true) return 'paused'
    return 'done'
  }
  return 'ticket'
}

/** Whether a ticket must wait for a human decision before a worker touches it. */
export function needsApproval(ticket) {
  return ticket?.hitl === true || ticket?.plan_checkpoint === true
}

/**
 * Which gate holds the ticket before any worker touches it: `hitl` must be
 * built by a person; `plan` is a refined `plan_checkpoint` ticket whose story
 * file a person approves first. An unrefined `plan_checkpoint` ticket is not
 * held here — it gets a planning leg first (see `needsPlanningLeg`).
 */
export function approvalKind(ticket) {
  if (ticket?.hitl === true || ticket?.drift?.hitl?.entry === true) return 'hitl'
  if (ticket?.plan_checkpoint === true && !needsPlanningLeg(ticket)) return 'plan'
  return null
}

/**
 * BMAD's unattended guide: a `plan_checkpoint` ticket Sofia did not refine is
 * started with `Halt after planning.`, stops at `ready-for-dev`, and waits for
 * a person to approve the plan before the build leg.
 */
export function needsPlanningLeg(ticket) {
  return ticket?.plan_checkpoint === true && ticket?.refined === false
}

/**
 * What a person does with a ticket bmad-build-auto marked `blocked`, following
 * BMAD's unattended guide: intent questions go back to the ticket author,
 * a review that would not converge goes to an attended `bmad-build`, and the
 * retry is a `tickets.py mark` to the status the next run should start from.
 */
export function escalationAdvice(ref, reason, planPath) {
  const text = String(reason ?? '')
  const lines = []
  if (/review repair loop|non-?convergen|exceeded \d+ iterations/i.test(text)) {
    lines.push('评审修复循环没有收敛：这张 ticket 请人用 `bmad-build`（有人值守）接手完成，不要让 loop 再自动重试。')
  } else if (/intent|unclear|ambigu|意图|不清楚/i.test(text)) {
    lines.push('需求意图有缺口：回答 plan 里的问题，再用 `bmad-agent-po`（Sofia）把答案写进这张 ticket。')
  } else {
    lines.push('读 plan 里写的原因，解决阻塞（缺依赖、缺权限、环境问题等）。')
  }
  if (typeof planPath === 'string') {
    try {
      const folder = dirname(planPath)
      const patches = readdirSync(folder).filter((name) => name.endsWith('.patch')).map((name) => join(folder, name))
      if (patches.length > 0) lines.push(`已做的改动保存在：${patches.join('、')}（重来前可以参考或 git apply）。`)
    } catch {}
  }
  lines.push(
    `要重试时，把 ticket 改到下一次该开始的状态：tickets.py mark ${ref} <status>——draft 重新规划，ready-for-dev 或 in-progress 重新实现，in-review 只做评审；然后 bmad_loop_start。`,
  )
  return lines
}

/** The plan's `status` as written on disk, or undefined. */
export function planStatusOf(found) {
  if (found?.ok !== true || typeof found.plan !== 'string') return undefined
  return planStatusOnDisk(found.plan)
}

/**
 * A run that could not resolve its ticket writes no plan; it leaves its reason
 * in `bmad-build-auto-result-*.md` in the initiative folder while the tree
 * still shows the ticket as ready. BMAD says to report it, not start it again.
 */
export function unresolvedRunResult(dir, initiative, sinceIso) {
  if (typeof initiative !== 'string' || initiative.length === 0) return undefined
  const folder = join(dir, '_bmad-output', initiative)
  const since = Date.parse(sinceIso ?? '')
  let names = []
  try { names = readdirSync(folder) } catch { return undefined }
  const fresh = names
    .filter((name) => /^bmad-build-auto-result-.*\.md$/.test(name))
    .map((name) => join(folder, name))
    .filter((file) => {
      try { return !Number.isFinite(since) || statSync(file).mtimeMs >= since } catch { return false }
    })
  return fresh.length > 0 ? fresh.sort().at(-1) : undefined
}

export async function nextTickets(dir, skillsRoot) {
  const answer = await tickets(dir, skillsRoot, ['next'])
  if (!answer.ok) return answer
  return classifyTicketList(answer.data)
}

/** Read the persisted run, if any. */
export function readRun(dir) {
  const { run } = paths(dir)
  if (!existsSync(run)) return undefined
  const backup = () => {
    try { copyFileSync(run, `${run}.corrupt-${Date.now()}`) } catch { /* best effort */ }
  }
  try {
    const parsed = JSON.parse(readFileSync(run, 'utf8'))
    if (parsed === null || typeof parsed !== 'object') { backup(); return undefined }
    return parsed
  } catch {
    backup()
    return undefined
  }
}

/** Persist the run atomically and append one journal line. */
export function writeRun(dir, value, event) {
  const p = paths(dir)
  mkdirSync(p.base, { recursive: true })
  const stored = { schema: 1, ...value }
  const temp = `${p.run}.${process.pid}.${randomUUID()}.tmp`
  writeFileSync(temp, JSON.stringify(stored, null, 2), 'utf8')
  renameSync(temp, p.run)
  if (event !== undefined) {
    writeFileSync(p.journal, `${JSON.stringify({ at: new Date().toISOString(), ...event })}\n`, { flag: 'a' })
  }
}

/** Mark a ticket through the board's own writer; a JSON error is a failure. */
export async function markTicket(dir, skillsRoot, ref, status, { blocked } = {}) {
  const args = ['mark', ref, status]
  if (typeof blocked === 'string' && blocked.length > 0) args.push('--blocked', blocked)
  const answer = await tickets(dir, skillsRoot, args)
  if (!answer.ok) return answer
  const error = answer.data?.error
  if (typeof error === 'string') return { ok: false, error }
  const plan = answer.data?.plan
  if (typeof plan === 'string' && plan.length > 0) {
    const onDisk = planStatusOnDisk(plan)
    if (onDisk !== status) return { ok: false, error: `tickets.py mark ${status} 之后，plan 磁盘上的状态是 ${onDisk ?? '（读不到）'}` }
  }
  return answer
}

/** The text between a file's opening `---` and the next `---`; '' when it has none. */
export function frontmatterOf(text) {
  const body = String(text ?? '').replace(/^\uFEFF/, '')
  if (!body.startsWith('---')) return ''
  const end = body.indexOf('\n---', 3)
  return end < 0 ? '' : body.slice(3, end)
}

/** A plan's `status:`, as the template writes it (quoted or not, with a trailing `# comment` or not). */
export function frontmatterStatus(front) {
  return /^status:\s*['"]?([A-Za-z-]+)['"]?\s*(?:#.*)?$/m.exec(front)?.[1]
}

function planStatusOnDisk(plan) {
  try {
    return frontmatterStatus(frontmatterOf(readFileSync(plan, 'utf8')))
  } catch {
    return undefined
  }
}

const FINISHED = new Set(['done', 'dropped'])

/**
 * Read the board (`tickets.py status`) for epic-boundary decisions.
 *
 * An initiative's answer lists its epics with their status. A standalone epic
 * (the active container is the epic itself, the shape Sofia gives a small
 * project) has no such list and `status` does not report the container's own
 * status, so once all its tickets are finished it is read from the epic file
 * BMAD names (`find` → `epic_file`) and returned as `container_status`.
 */
export async function statusTickets(dir, skillsRoot) {
  const answer = await tickets(dir, skillsRoot, ['status'])
  if (!answer.ok) return { ok: false, error: answer.error }
  if (typeof answer.data?.error === 'string') return { ok: false, error: answer.data.error }
  const data = answer.data
  const rows = Array.isArray(data?.tickets) ? data.tickets : []
  if (data?.container_type === 'epic' && !Array.isArray(data.epics) && rows.length > 0 && rows.every((row) => FINISHED.has(row.state))) {
    const found = await findTicket(dir, skillsRoot, rows[0].ref)
    if (found.ok !== true || typeof found.epic_file !== 'string') {
      return { ok: false, error: `找不到 epic ${data.folder} 的文件：${found.error ?? 'tickets.py find 没有给出 epic_file'}` }
    }
    let text
    try {
      text = readFileSync(found.epic_file, 'utf8')
    } catch (error) {
      return { ok: false, error: `读不了 epic 文件 ${found.epic_file}：${error.message}` }
    }
    data.container_status = frontmatterStatus(frontmatterOf(text)) ?? ''
    data.container_file = found.epic_file
  }
  return { ok: true, data }
}

/** The tickets on the board a run would still work on: every one not done or dropped. */
export function openTickets(statusData) {
  const rows = Array.isArray(statusData?.tickets) ? statusData.tickets : []
  return rows.filter((row) => typeof row?.ref === 'string' && !FINISHED.has(row.state))
}

/**
 * The epics a board answer covers: the ones an initiative lists, or the
 * standalone epic the container itself is (`standalone: true`).
 */
export function epicRows(statusData) {
  if (Array.isArray(statusData?.epics)) return statusData.epics
  if (statusData?.container_type === 'epic' && typeof statusData.folder === 'string') {
    return [{ slug: statusData.folder, folder: statusData.folder, status: statusData.container_status ?? '', standalone: true }]
  }
  return []
}

/**
 * The epic's own status as its file states it. Finishing every ticket does not
 * close an epic; the user confirms closure through bmad-agent-po, which sets it.
 */
export function epicStatus(statusData, epicSlug) {
  return epicRows(statusData).find((item) => item.slug === epicSlug)?.status
}

/** True when every ticket in the epic is done/dropped and the epic is still open. */
export function epicNeedsClosure(statusData, epicSlug) {
  if (typeof epicSlug !== 'string' || epicSlug.length === 0) return false
  const epic = epicRows(statusData).find((item) => item.slug === epicSlug)
  if (epic === undefined) return false
  if (epic.status === 'done' || epic.status === 'dropped') return false
  const tickets = (statusData?.tickets ?? []).filter((ticket) => ticket.epic === epicSlug)
  if (tickets.length === 0) return false
  return tickets.every((ticket) => ticket.state === 'done' || ticket.state === 'dropped')
}

/** Read one ticket via `tickets.py find`. */
export async function findTicket(dir, skillsRoot, ref) {
  const answer = await tickets(dir, skillsRoot, ['find', ref])
  if (!answer.ok) return { ok: false, error: answer.error }
  if (typeof answer.data?.error === 'string') return { ok: false, error: answer.data.error }
  return { ok: true, ...answer.data }
}

/**
 * The build skill must leave the plan at `built` (or `done`); a checkpoint that
 * accepts `draft`/`ready-for-dev` is trusting an unfinished build.
 */
export function planStatusProblem(found) {
  if (found?.ok !== true) return `无法读取 ticket 的 plan：${found?.error ?? 'unknown error'}`
  if (typeof found.plan !== 'string' || found.plan.length === 0) return 'ticket 没有 plan 文件'
  if (!existsSync(found.plan)) return `plan 文件不存在：${found.plan}`
  try {
    const status = frontmatterStatus(frontmatterOf(readFileSync(found.plan, 'utf8'))) ?? ''
    if (status === 'built' || status === 'done') return undefined
    return `plan 状态是 ${status || '（缺失）'}，期望 built/done（bmad-build-auto 尚未完成）`
  } catch {
    return 'plan 文件不可读'
  }
}

/**
 * The build skill's own HALT: a `blocked` plan and the reason it wrote.
 *
 * bmad-build-auto marks its plan blocked when a person must decide (an intent
 * gap, an unresolvable plan). That is an escalation, not a failed attempt:
 * retrying or rolling back would erase the questions it left for the person.
 */
/** `blocked_reason:` as one line, whether written inline or as a `|` / `>` block scalar. */
export function blockedReasonOf(front) {
  const lines = String(front ?? '').split('\n')
  const at = lines.findIndex((line) => /^blocked_reason:/.test(line))
  if (at < 0) return ''
  const inline = lines[at].replace(/^blocked_reason:\s*/, '').replace(/\s+#.*$/, '').trim()
  if (!/^[|>][-+]?$/.test(inline)) return inline.replace(/^(['"])(.*)\1$/, '$2').trim()
  const block = []
  for (const line of lines.slice(at + 1)) {
    if (line.trim().length > 0 && !/^\s/.test(line)) break
    block.push(line.trim())
  }
  return block.filter((line) => line.length > 0).join(' ')
}

export function skillBlockedReason(found) {
  if (found?.ok !== true || typeof found.plan !== 'string' || !existsSync(found.plan)) return undefined
  try {
    const front = frontmatterOf(readFileSync(found.plan, 'utf8'))
    if (frontmatterStatus(front) !== 'blocked') return undefined
    const reason = blockedReasonOf(front)
    return reason.length > 0 ? reason : '（技能没有写原因）'
  } catch {
    return undefined
  }
}

/**
 * The orchestration fields of a plan's frontmatter, parsed as real YAML.
 *
 * `deferred:` items are YAML block scalars; a regex reader would mangle them.
 * The helper runs under uv with the same pyyaml tickets.py already requires.
 */
export async function readPlanFields(plan) {
  if (typeof plan !== 'string' || !existsSync(plan)) return { ok: false, error: `plan 文件不存在：${plan}` }
  const answer = await runCollect('uv', ['run', '--quiet', '--script', PLAN_FIELDS_SCRIPT, plan], { cwd: dirname(plan), timeoutMs: 180_000 })
  const garbled = malformedProblem(answer, 'plan_fields.py')
  if (garbled !== undefined) return { ok: false, error: garbled }
  const parsed = parseJsonish(answer.stdout)
  if (parsed?.ok === true && parsed.fields !== null && typeof parsed.fields === 'object') return { ok: true, fields: parsed.fields }
  return { ok: false, error: parsed?.error ?? (failureReason(answer) || 'plan_fields.py 失败') }
}

/**
 * bmad-build-auto runs its review lenses unless the project pinned `review: none`.
 * A finished plan with a review route but no lens launched was self-reviewed,
 * which v7 forbids — the exact failure of a host whose subagent depth ran out.
 */
export function lensesProblem(fields) {
  if (fields?.status !== 'built' && fields?.status !== 'done') return undefined
  const route = typeof fields.review === 'string' ? fields.review.trim() : ''
  if (route === 'none') return undefined
  const ran = Array.isArray(fields.lenses_ran) ? fields.lenses_ran.filter((lens) => typeof lens === 'string' && lens.length > 0) : []
  if (ran.length > 0) return undefined
  return `plan 的 review 是「${route || '（缺失）'}」，但 lenses_ran 为空：评审镜头一个都没跑，等于自审。检查 subagent 层数，或让技能按步骤重跑评审。`
}

/** `auto` follows the build skill's recommendation; `required` is the pre-1.1 spelling of `always`. */
export function reviewMode(value) {
  if (value === 'always' || value === 'required') return 'always'
  if (value === 'off') return 'off'
  return 'auto'
}

/**
 * Whether the finished ticket needs a fresh follow-up review pass first.
 *
 * Like bmad-loop: the skill's `followup_review_recommended` re-dispatches
 * bmad-build-auto on the built plan in a fresh session, bounded by
 * `maxReviewCycles`. `always` forces one pass even without the recommendation;
 * `off` never re-dispatches. Hitting the cap lands the ticket with a warning.
 */
export function reviewDecision({ review = 'auto', maxReviewCycles = 2, cycles = 0, recommended = false } = {}) {
  if (review === 'off') return { action: 'land' }
  const wanted = recommended === true || (review === 'always' && cycles === 0)
  if (!wanted) return { action: 'land' }
  if (cycles >= maxReviewCycles) {
    return { action: 'land', warning: `复审已跑满 ${maxReviewCycles} 轮，技能仍建议再审；按上限落地，请人工过目这张 ticket。` }
  }
  return { action: 'review', cycle: cycles + 1 }
}

/** The `active_initiative` the project's own BMAD config names, or undefined. */
export function activeInitiative(dir) {
  try {
    const text = readFileSync(join(dir, '_bmad', 'custom', 'config.user.toml'), 'utf8')
    const value = /^\s*active_initiative\s*=\s*["']([^"']*)["']/m.exec(text)?.[1]?.trim()
    return value && value.length > 0 ? value : undefined
  } catch {
    return undefined
  }
}

/**
 * A run is pinned to the initiative it started on, like bmad-loop: switching
 * `active_initiative` mid-run would silently move the loop to another tree.
 */
export function initiativeProblem(run, dir) {
  if (typeof run?.initiative !== 'string' || run.initiative.length === 0) return undefined
  const current = activeInitiative(dir)
  if (current === run.initiative) return undefined
  return `active_initiative 已变成「${current ?? '（未设置）'}」，但这个 run 固定在「${run.initiative}」。把 _bmad/custom/config.user.toml 改回去再继续，或先 bmad_loop_stop 结束这个 run。`
}

function blockScalar(value) {
  return String(value ?? '').trim().replace(/\r?\n/g, ' ').replace(/\s+/g, ' ')
}

/**
 * Carry a landed plan's `deferred:` findings into the initiative's
 * `deferred-work.md`, in the entry shape bmad-build writes. An entry already
 * carried for the same plan and summary is skipped, so a retried checkpoint
 * never duplicates the ledger.
 */
export function harvestDeferred(dir, initiative, planPath, deferred) {
  const items = Array.isArray(deferred) ? deferred.filter((item) => item !== null && typeof item === 'object' && blockScalar(item.summary).length > 0) : []
  if (items.length === 0) return { ok: true, added: 0 }
  if (typeof initiative !== 'string' || initiative.length === 0) return { ok: false, added: 0, error: '没有 active_initiative，无法定位 deferred-work.md' }
  const folder = join(dir, '_bmad-output', initiative)
  if (!existsSync(folder)) return { ok: false, added: 0, error: `initiative 目录不存在：${folder}` }
  const ledger = join(folder, 'deferred-work.md')
  const source = relative(dir, planPath).replace(/\\/g, '/')
  let existing = ''
  try { existing = readFileSync(ledger, 'utf8') } catch { existing = '' }
  const entries = []
  const seen = new Set()
  for (const item of items) {
    const summary = blockScalar(item.summary)
    if (seen.has(summary) || existing.includes(`- source_plan: \`${source}\`\n  summary: ${summary}\n`)) continue
    seen.add(summary)
    const lines = [`- source_plan: \`${source}\``, `  summary: ${summary}`, `  evidence: ${blockScalar(item.evidence) || '（未写）'}`]
    if (blockScalar(item.location).length > 0) lines.push(`  location: ${blockScalar(item.location)}`)
    if (blockScalar(item.severity).length > 0) lines.push(`  severity: ${blockScalar(item.severity)}`)
    entries.push(lines.join('\n'))
  }
  if (entries.length === 0) return { ok: true, added: 0, ledger }
  const head = existing.length === 0 ? '# Deferred work\n\n' : (existing.endsWith('\n') ? '' : '\n')
  try {
    writeFileSync(ledger, `${existing}${head}${entries.join('\n')}\n`, 'utf8')
  } catch (error) {
    return { ok: false, added: 0, ledger, error: `写不进 ${ledger}：${error instanceof Error ? error.message : String(error)}` }
  }
  return { ok: true, added: entries.length, ledger }
}

/**
 * Commit a failed attempt's leftovers before re-dispatch.
 *
 * bmad-build-auto HALTs on a dirty tree at start, so a retry over the previous
 * attempt's uncommitted work would stop before doing anything. The WIP commit
 * sits after the ticket's baseline and is folded into the ticket commit.
 */
export async function commitWip(dir, ref, label) {
  const status = await runCollect('git', ['status', '--porcelain'], { cwd: dir, timeoutMs: 15_000 })
  if (!status.ok) return { ok: false, error: `git status 失败：${failureReason(status)}` }
  if (status.stdout.trim().length === 0) return { ok: true, committed: false }
  const add = await runCollect('git', ['add', '-A'], { cwd: dir, timeoutMs: 60_000 })
  if (!add.ok) return { ok: false, error: `git add 失败：${failureReason(add)}` }
  const commit = await runCollect('git', [
    ...await commitIdentity(dir),
    'commit', '-q', '-m', `wip: ticket ${ref} ${label}`,
  ], { cwd: dir, timeoutMs: 60_000 })
  if (!commit.ok) return { ok: false, error: `git commit 失败：${failureReason(commit)}` }
  return { ok: true, committed: true }
}

/**
 * The `current` block for one ticket.
 *
 * Every field that the next checkpoint compares must be captured here — head,
 * status and dirty bit. Recording only `head` made the second ticket pass on
 * any pre-existing dirt (the plan file `tickets.py mark` leaves behind).
 */
export function nextTicketState(git, ref, title, epic, risk) {
  return {
    ref,
    title: title ?? null,
    epic: epic ?? null,
    ...(typeof risk === 'string' && risk.length > 0 ? { risk } : {}),
    startedAt: new Date().toISOString(),
    baseline: git?.head ?? null,
    baselineStatus: git?.status ?? null,
    baselineDirty: git?.dirty ?? false,
  }
}

/** Version of the installed BMAD method module, when its record is present. */
export function bmadVersion(skillsRoot) {
  const file = join(skillsRoot, 'bmod-method', 'bmod.toml')
  if (!existsSync(file)) return undefined
  const match = /^version\s*=\s*"([^"]+)"/m.exec(readFileSync(file, 'utf8'))
  return match?.[1]
}

/**
 * A fresh run starts from a clean tree, like bmad-loop's preflight. Ticket
 * commits take the whole tree, so a dirty start lands the person's edits in
 * them; `allowDirtyBaseline` accepts that, except in an adopted repository,
 * where those edits are the person's own work.
 */
export function startDirtyProblem(git, { allowDirtyBaseline = false, adopted = false } = {}) {
  if (allowDirtyBaseline && !adopted) return undefined
  if (git === undefined) return '无法确认工作树状态：git 不可用。'
  if (!git.dirty) return undefined
  const paths = dirtyPaths(git.status)
  const listed = paths.length > 0 ? `\n未提交的：${paths.slice(0, 8).join('、')}${paths.length > 8 ? ` 等 ${paths.length} 处` : ''}` : ''
  return (adopted
    ? '仓库里有未提交的改动。loop 的 ticket 提交会带上整个工作区，所以接入的仓库必须先干净：把这些改动提交或 git stash 起来，再开 loop（这里不看 allowDirtyBaseline）。'
    : '工作树有未提交改动。先提交或 stash，或设置 allowDirtyBaseline 后再开 loop。') + listed
}

/**
 * The paths `git status --porcelain` reports, both sides of a rename. The
 * status may have been trimmed, which costs the first line its leading blank.
 */
export function dirtyPaths(porcelain) {
  return String(porcelain ?? '').split(/\r?\n/)
    .map((line) => line.replace(/^[ MADRCUT?!]{1,2} /, ''))
    .filter((line) => line.length > 0)
    .flatMap((line) => line.split(' -> '))
    .map((path) => path.replace(/^"|"$/g, ''))
}

/**
 * True when everything uncommitted is BMAD's planning output. bmad-agent-po
 * writes the ticket tree and commits nothing, so a freshly planned project is
 * always in this state at its first start.
 */
export function onlyPlanningOutput(porcelain) {
  const paths = dirtyPaths(porcelain)
  return paths.length > 0 && paths.every((path) => path === '_bmad-output' || path.startsWith('_bmad-output/'))
}

/** A resumed run only continues if its ticket is still dispatchable. */
export function resumeTicketProblem(listing, ref) {
  if (listing?.ok !== true) return `无法读取 ticket 树：${listing?.error ?? 'unknown error'}`
  const present = [...listing.inProgress, ...listing.ready].some((ticket) => ticket.ref === ref)
  return present ? undefined : `ticket ${ref} 已不在可开工队列（可能被移动、阻塞或已完成），run 保持暂停。`
}

/**
 * Why this run cannot take a checkpoint, or undefined when it can.
 * A stopped/finished run must never advance the board.
 */
export function runStateProblem(run) {
  if (run === undefined || run.current === undefined) return '没有进行中的 loop。先用 bmad_loop_start 开始。'
  if (run.status !== 'running') {
    return `该 run 已 ${run.status}，不能继续 checkpoint。需要继续就用 bmad_loop_start 续跑。`
  }
  return undefined
}

/** Why a new run must not start on top of the existing one, or undefined. */
export function startBlockedBy(existing, { orphaned = false } = {}) {
  if (existing?.status === 'running' && existing.current) {
    if (orphaned) {
      return `ticket ${existing.current.ref}（run ${existing.id}）是另一个会话开的，那个会话已经停了，这张 ticket 没有收尾。在这里接手：先 bmad_loop_checkpoint 验收它留下的工作，做完了就落地；没做完就带着原因重新派发，这一次不计入失败次数。`
    }
    return `已有进行中的 ticket ${existing.current.ref}（run ${existing.id}）。先 bmad_loop_checkpoint，或 bmad_loop_stop 放弃后再开。`
  }
  return undefined
}

/**
 * What `bmad_loop_start` should do with whatever run already exists.
 *
 * A paused run resumes in place (budgets and completed tickets are kept), the
 * way bmad-loop re-arms a paused run instead of starting over.
 */
export function startDecision(existing) {
  if (existing?.status === 'running' && existing.current) return { action: 'blocked' }
  if (existing?.status === 'running' && !existing.current) return { action: 'inconsistent' }
  if (existing?.status === 'paused' && existing.current) return { action: 'resume', run: existing }
  if (existing?.status === 'paused' && !existing.current) return { action: 'resume-empty', run: existing }
  if (existing?.status === 'awaiting-operator') return { action: 'awaiting', run: existing }
  return { action: 'fresh' }
}

/**
 * Classify one ticket-list read for the checkpoint's close-vs-pause decision.
 *
 * BMAD's unattended guide: take the first `ready_to_start` row, skip a `hitl`
 * row and say so, and honor the row's `plan_checkpoint`. So only `hitl` rows
 * are passed over (reported as `skipped`); a `plan_checkpoint` row is taken
 * where it stands and holds the run, even when a later row needs no approval.
 * When every ready row is `hitl`, the first one is returned so the run waits
 * for the person.
 */
export function pickOutcome(listing, currentRef) {
  if (listing?.ok !== true) return { kind: 'failed', error: listing?.error ?? 'unknown error' }
  const ready = Array.isArray(listing.ready) ? listing.ready : []
  if (ready.length > 0) {
    const first = ready.findIndex((ticket) => approvalKind(ticket) !== 'hitl')
    if (first <= 0) return { kind: 'ticket', ticket: ready[0] }
    return { kind: 'ticket', ticket: ready[first], skipped: ready.slice(0, first) }
  }
  if (Array.isArray(listing.inProgress) && listing.inProgress.length > 0) {
    if (typeof currentRef === 'string' && listing.inProgress[0].ref === currentRef) {
      return { kind: 'ticket', ticket: listing.inProgress[0] }
    }
    return { kind: 'conflict', tickets: listing.inProgress }
  }
  if (Array.isArray(listing.blocked) && listing.blocked.length > 0) return { kind: 'blocked', tickets: listing.blocked }
  return { kind: 'empty' }
}

/**
 * Environment faults (126/127, or the configured code) are not the ticket's
 * fault: the run pauses without spending an attempt.
 */
export function isEnvFault(code, envFaultRc = 75) {
  return code === 126 || code === 127 || code === 9009 || (envFaultRc > 0 && code === envFaultRc)
}

/**
 * Commit the ticket's work as one unit carrying its trailers.
 *
 * bmad-build-auto commits its own work in Finalize. Everything since the
 * ticket's baseline — those commits plus any uncommitted tail — is folded into
 * one commit, so each ticket lands as a single `Bmad-Ticket` commit whose body
 * keeps the skill's commit subjects. A HEAD that no longer descends from the
 * baseline (rewritten history, another branch) is refused, never squashed.
 * Pushed commits are never rewritten: when any commit since the baseline is on a
 * remote, they stay as they are and the ticket commit goes on top (`kept`).
 */
export async function commitTicket(dir, ref, title, { plan, baseline } = {}) {
  const before = await runCollect('git', ['rev-parse', 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
  if (!before.ok) return { ok: false, error: `git rev-parse 失败：${failureReason(before)}` }
  const head = before.stdout.trim()
  const moved = typeof baseline === 'string' && baseline.length > 0 && head !== baseline
  let subjects = []
  let replaced = []
  let kept = false
  if (moved) {
    const ancestor = await runCollect('git', ['merge-base', '--is-ancestor', baseline, 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
    if (!ancestor.ok) {
      return { ok: false, error: `HEAD 已不在 ticket 开工时的基线 ${baseline.slice(0, 8)} 之后（历史被改写或切换了分支），不能合并这张 ticket 的提交，请人工检查。` }
    }
    const log = await runCollect('git', ['log', '--reverse', '--format=%s', `${baseline}..HEAD`], { cwd: dir, timeoutMs: 15_000 })
    const garbled = malformedProblem(log, 'git log')
    if (garbled !== undefined) return { ok: false, error: garbled }
    subjects = log.ok
      ? log.stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0 && !line.startsWith(`wip: ticket ${ref} `))
      : []
    kept = await hasPublished(dir, baseline)
    if (!kept) {
      const shas = await runCollect('git', ['log', '--format=%H', `${baseline}..HEAD`], { cwd: dir, timeoutMs: 15_000 })
      replaced = shas.ok ? shas.stdout.split('\n').map((line) => line.trim()).filter((line) => line.length > 0) : []
      const reset = await runCollect('git', ['reset', '-q', '--soft', baseline], { cwd: dir, timeoutMs: 15_000 })
      if (!reset.ok) return { ok: false, error: `git reset --soft 失败：${failureReason(reset)}` }
    }
  }
  const squashing = moved && !kept
  const restore = async () => { if (squashing) await runCollect('git', ['reset', '-q', '--soft', head], { cwd: dir, timeoutMs: 15_000 }) }

  const status = await runCollect('git', ['status', '--porcelain'], { cwd: dir, timeoutMs: 15_000 })
  if (!status.ok) { await restore(); return { ok: false, error: `git status 失败：${failureReason(status)}` } }
  // Kept commits still need the ticket's trailers, so a clean tail lands as an empty ticket commit.
  if (status.stdout.trim().length === 0 && !kept) { await restore(); return { ok: true, committed: false } }

  const add = await runCollect('git', ['add', '-A'], { cwd: dir, timeoutMs: 60_000 })
  if (!add.ok) { await restore(); return { ok: false, error: `git add 失败：${failureReason(add)}` } }
  const planLine = typeof plan === 'string' && plan.length > 0 ? `\nBmad-Plan: ${plan.replaceAll('\\', '/')}` : ''
  const listed = subjects.length > 0 ? `${subjects.map((subject) => `- ${subject}`).join('\n')}\n\n` : ''
  const body = kept ? `Commits since ${baseline.slice(0, 12)} are already pushed and stay as they are:\n${listed}` : listed
  const message = `ticket ${ref}${title ? `: ${title}` : ''}\n\n${body}Bmad-Ticket: ${ref}${planLine}`
  const commit = await runCollect('git', [
    ...await commitIdentity(dir),
    'commit', '-q', ...(kept ? ['--allow-empty'] : []), '-m', message,
  ], { cwd: dir, timeoutMs: 60_000 })
  if (!commit.ok) { await restore(); return { ok: false, error: `git commit 失败：${failureReason(commit)}` } }
  const after = await runCollect('git', ['rev-parse', 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
  return { ok: true, committed: true, sha: after.stdout.trim(), message, squashed: kept ? 0 : subjects.length, replaced, kept }
}

/**
 * Point commit ids in a worker's summary at the ticket commit. The worker
 * quotes the commits it made; `commitTicket` folds them into one, so those
 * ids are no longer on the branch.
 */
export function retargetCommits(text, replaced, sha) {
  if (typeof text !== 'string' || typeof sha !== 'string' || sha.length === 0 || !Array.isArray(replaced) || replaced.length === 0) return text
  return text.replace(/\b[0-9a-f]{7,40}\b/g, (token) => (replaced.some((full) => full.startsWith(token)) ? sha.slice(0, token.length) : token))
}

/**
 * bmad-build-auto runs its review lenses in fresh subagents and HALTs without
 * them. A subagent worker already sits at depth 1, so its lenses need a host
 * depth cap of at least 2.
 */
export function reviewDepthProblem(worker, subagents) {
  if (worker !== 'subagent' || typeof subagents?.resolveMaxDepth !== 'function') return undefined
  let depth
  try {
    depth = subagents.resolveMaxDepth()
  } catch {
    return undefined
  }
  if (typeof depth !== 'number' || depth >= 2) return undefined
  return [
    `DSH subagent 层数上限是 ${depth}，BMAD 的独立评审需要至少 2 层：编排会话派实现 subagent（第 1 层），实现 subagent 再派评审 subagent（第 2 层）。`,
    '层数不够时 bmad-build-auto 会按规矩停下，而不是跳过评审，所以 loop 不会启动。',
    '处理（二选一）：',
    '- 在 DSH「设置 → 插件 → 子智能体 → 限制」把最大层数改成 2 或以上，再 `bmad_loop_start`；',
    '- 或把插件配置 `worker` 改成 `self`：实现在编排会话里进行，只需 1 层，但编排会话的上下文会变大。',
  ].join('\n')
}

/** Fold files the board write just created (e.g. `*-plan.md`) into the ticket commit, unless that commit was pushed meanwhile. */
export async function amendTicketCommit(dir) {
  const status = await runCollect('git', ['status', '--porcelain'], { cwd: dir, timeoutMs: 15_000 })
  if (!status.ok) return { ok: false, error: `git status 失败：${failureReason(status)}` }
  if (status.stdout.trim().length === 0) return { ok: true, amended: false }
  if (await hasPublished(dir)) return { ok: false, error: 'ticket 提交已经推送，不能再 amend；看板改动留在工作区，请单独提交。' }
  const add = await runCollect('git', ['add', '-A'], { cwd: dir, timeoutMs: 60_000 })
  if (!add.ok) return { ok: false, error: `git add 失败：${failureReason(add)}` }
  const commit = await runCollect('git', [
    ...await commitIdentity(dir),
    'commit', '--amend', '--no-edit',
  ], { cwd: dir, timeoutMs: 60_000 })
  if (!commit.ok) return { ok: false, error: `git commit --amend 失败：${failureReason(commit)}` }
  const head = await runCollect('git', ['rev-parse', 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
  return { ok: true, amended: true, sha: head.ok ? head.stdout.trim() : undefined }
}

/**
 * Park a failed attempt on git refs, then return the tree to the ticket's baseline.
 *
 * A deferred ticket must not leave its files behind: the next ticket's commit
 * takes `git add -A` and would swallow them. Commits the worker made go to an
 * `attempt-preserve/<stamp>` branch, uncommitted work (untracked included) to
 * `refs/attempt-preserve-dirty/<stamp>`, and only then is the tree reset.
 * A baseline that was already dirty holds edits older than the ticket, so it is
 * never reset; the caller pauses for a person instead.
 */
export async function preserveAndRollback(dir, current, ref) {
  const git = await gitState(dir)
  if (git === undefined) return { ok: false, error: '无法读取 git 状态，未回滚失败的尝试。' }
  if (!workChanged(current, git)) return { ok: true, rolledBack: false, preserved: [] }
  if (typeof current?.baseline !== 'string' || current.baseline.length === 0 || (current.baselineStatus ?? '') !== '') {
    return { ok: false, error: `ticket ${ref} 开工时工作树不干净（或没有基线），不能自动回滚；请人工清理失败尝试的改动。` }
  }
  if (git.head !== current.baseline && await hasPublished(dir, current.baseline)) {
    return { ok: false, error: `ticket ${ref} 开工后的提交里有已经推送到远端的，回滚会改写别人可能已拉取的历史，所以没有回滚；请人决定怎么处理这些提交。` }
  }
  const stamp = `${String(ref).replace(/[^A-Za-z0-9._-]/g, '-')}-${Date.now().toString(36)}`
  const identity = await commitIdentity(dir)
  const preserved = []
  if (git.head !== current.baseline) {
    const branch = `attempt-preserve/${stamp}`
    const made = await runCollect('git', ['branch', branch, git.head], { cwd: dir, timeoutMs: 15_000 })
    if (!made.ok) return { ok: false, error: `保存失败尝试的提交失败：${failureReason(made)}` }
    preserved.push(branch)
  }
  if (git.dirty) {
    const index = join(tmpdir(), `bmad-preserve-${randomUUID()}.index`)
    const env = { GIT_INDEX_FILE: index }
    try {
      const steps = [['read-tree', 'HEAD'], ['add', '-A']]
      for (const args of steps) {
        const step = await runCollect('git', args, { cwd: dir, timeoutMs: 60_000, env })
        if (!step.ok) return { ok: false, error: `保存未提交改动失败（git ${args[0]}）：${failureReason(step)}` }
      }
      const tree = await runCollect('git', ['write-tree'], { cwd: dir, timeoutMs: 60_000, env })
      if (!tree.ok) return { ok: false, error: `保存未提交改动失败（git write-tree）：${failureReason(tree)}` }
      const commit = await runCollect('git', [...identity, 'commit-tree', tree.stdout.trim(), '-p', git.head, '-m', `attempt ${ref} (uncommitted work)`], { cwd: dir, timeoutMs: 60_000 })
      if (!commit.ok) return { ok: false, error: `保存未提交改动失败（git commit-tree）：${failureReason(commit)}` }
      const name = `refs/attempt-preserve-dirty/${stamp}`
      const update = await runCollect('git', ['update-ref', name, commit.stdout.trim()], { cwd: dir, timeoutMs: 15_000 })
      if (!update.ok) return { ok: false, error: `保存未提交改动失败（git update-ref）：${failureReason(update)}` }
      preserved.push(name)
    } finally {
      try { unlinkSync(index) } catch { /* never created */ }
    }
  }
  const reset = await runCollect('git', ['reset', '-q', '--hard', current.baseline], { cwd: dir, timeoutMs: 60_000 })
  if (!reset.ok) return { ok: false, preserved, error: `回滚失败（git reset）：${failureReason(reset)}` }
  const clean = await runCollect('git', ['clean', '-fdq'], { cwd: dir, timeoutMs: 60_000 })
  if (!clean.ok) return { ok: false, preserved, error: `回滚失败（git clean）：${failureReason(clean)}` }
  return { ok: true, rolledBack: true, preserved }
}

/** Commit what a board write left in the tree, so the next ticket starts clean. */
export async function commitBoardChange(dir, ref, note) {
  const status = await runCollect('git', ['status', '--porcelain'], { cwd: dir, timeoutMs: 15_000 })
  if (!status.ok) return { ok: false, error: `git status 失败：${failureReason(status)}` }
  if (status.stdout.trim().length === 0) return { ok: true, committed: false }
  const add = await runCollect('git', ['add', '-A'], { cwd: dir, timeoutMs: 60_000 })
  if (!add.ok) return { ok: false, error: `git add 失败：${failureReason(add)}` }
  const commit = await runCollect('git', [
    ...await commitIdentity(dir),
    'commit', '-q', '-m', `ticket ${ref}: ${note}\n\nBmad-Ticket: ${ref}`,
  ], { cwd: dir, timeoutMs: 60_000 })
  if (!commit.ok) return { ok: false, error: `git commit 失败：${failureReason(commit)}` }
  return { ok: true, committed: true }
}

/**
 * Commit an epic's retrospective, as bmad-loop does at an epic boundary.
 *
 * bmad-retrospective leaves its file uncommitted when it runs headless, and the
 * next ticket refuses to start on a dirty tree. Only the retrospective is
 * staged, so unrelated edits stay where the person left them.
 */
export async function commitRetrospective(dir, epic, path) {
  return commitPath(dir, path, `chore(retro): ${epic} retrospective\n\nBmad-Epic: ${epic}`)
}

/** True when git reports uncommitted changes under `path`; undefined when git cannot tell. */
export async function pathDirty(dir, path) {
  const relativePath = relative(dir, path).replace(/\\/g, '/')
  const status = await runCollect('git', ['status', '--porcelain', '--', relativePath], { cwd: dir, timeoutMs: 15_000 })
  return status.ok ? status.stdout.trim().length > 0 : undefined
}


/**
 * The evidence a checkpoint needs: a usable repository and a change against
 * the start-of-ticket snapshot. Returns human-readable problems.
 */
export function evidenceProblems(run, git, { allowEmptyChange = false } = {}) {
  if (allowEmptyChange) return []
  if (git === undefined) {
    return ['无法验证工作树：git 不可用、目录不是仓库，或还没有初始提交。先修好仓库再 checkpoint。']
  }
  return workChanged(run.current, git)
    ? []
    : ['工作树没有变化（无新提交、无未提交改动），无法证明 ticket 真的做了。']
}

/** Run one configured verify command through the platform shell, as the user would. */
export function runVerify(command, cwd) {
  return runShell(command, { cwd, timeoutMs: 600_000 })
}

/**
 * What the build skill is invoked with, per BMAD's unattended guide: always
 * `ticket <ref>` (a bare ref is read as a loose description). A follow-up review
 * is the same invocation — the skill routes a `built`/`done` plan straight to a
 * fresh review pass — and a planning leg adds `Halt after planning.`.
 */
function invocationOf(row, planOnly) {
  return planOnly ? `ticket ${row.ref} Halt after planning.` : `ticket ${row.ref}`
}

/** `feedback` is the reason text, or `{ text, wip, rearmed }` when the retry also changed the tree. */
function feedbackLines(feedback) {
  const text = typeof feedback === 'string' ? feedback : feedback?.text
  if (typeof text !== 'string' || text.trim().length === 0) return []
  const done = []
  if (feedback?.wip === true) done.push('上次留下的改动已由编排器提交为 WIP 提交')
  if (feedback?.rearmed === true) done.push('plan 已从 built 改回 in-progress，技能会从实现步骤接着做')
  return [
    '',
    '上一次尝试没有通过编排器验收，原因：',
    ...text.trim().split('\n').map((line) => `> ${line}`),
    `${done.length > 0 ? `${done.join('；')}。` : ''}针对上面的原因修复，不要从头重做。`,
  ]
}

function taskLine(row, followup, planOnly) {
  if (followup) {
    return `1. 这是对已完成 ticket 的第 ${followup.cycle ?? 1} 轮复审：再跑一次 \`bmad-build-auto\`，输入仍是 \`ticket ${row.ref}\`。它的 plan${followup.plan ? `（\`${followup.plan}\`）` : ''}已是 built/done，技能会直接进入 follow-up review：在新的评审 subagent 里重跑评审镜头，修该修的，按 Finalize 提交。`
  }
  if (planOnly) {
    return `1. 这张 ticket 要先确认 plan：用 \`bmad-build-auto\`，输入 \`ticket ${row.ref} Halt after planning.\`。技能写好 plan、停在 ready-for-dev 就结束，不要实现，不要提交；编排器会等人批准 plan 后再派实现。`
  }
  return '1. 用 `bmad-build-auto` 完成这一张 ticket，严格按技能自己的步骤走完：实现、独立评审、提交。不跳步，也不替技能做决定。'
}

function headline(run, row, followup, planOnly, worker) {
  if (followup) return `[BMAD loop ${run.id}] ${worker ? '你负责复审' : '复审'} ticket ${row.ref}：${row.title ?? row.ref}（第 ${followup.cycle ?? 1} 轮）`
  if (planOnly) return `[BMAD loop ${run.id}] ${worker ? '你负责' : ''}为 ticket ${row.ref} 写 plan：${row.title ?? row.ref}`
  return `[BMAD loop ${run.id}] ${worker ? '你负责' : '执行'} ticket ${row.ref}：${row.title ?? row.ref}`
}

/** Turn one ticket row into the instruction the DSH agent executes. */
export function renderTicketPrompt(task, run, row, { feedback, followup, planOnly = false } = {}) {
  return [
    headline(run, row, followup, planOnly, false),
    `项目：${task.path}`,
    `标题：${row.title ?? row.ref}`,
    `风险：${row.risk ?? '未标注'}${row.plan_checkpoint ? ' · plan 需确认' : ''}`,
    ...feedbackLines(feedback),
    '',
    '要求：',
    taskLine(row, followup, planOnly),
    '2. 只做这个 ticket，不要顺手改别的 ticket；技能要求停下（HALT）就停下并说明原因。',
    '3. 不要手工改 plan 的 status，不要把 ticket 标成 done，也不要改 `_bmad/` 下的生成文件。',
    '4. 用一句话说明改了什么、怎么验证的，然后调用 `bmad_loop_checkpoint` 交回编排器。',
  ].join('\n')
}

/**
 * The self-contained brief for the worker that owns one ticket.
 *
 * A worker gets a fresh context, so everything it needs — project path, ticket,
 * boundaries, reporting shape — must be in this text. Nothing is inherited from
 * the orchestrator's conversation.
 */
export function renderWorkerPrompt(task, run, row, { skillsDir, feedback, followup, planOnly = false } = {}) {
  const invocation = invocationOf(row, planOnly)
  const route = typeof skillsDir === 'string' && skillsDir.length > 0
    ? [
      '6. 官方 ticket 路由（DSH 等价）：运行',
      `   uv run --no-cache "${task.path}/_bmad/scripts/render_skill.py" --project-root "${task.path}" --skill "${skillsDir}/bmad-build-auto" --require-version 2`,
      `   把渲染输出当作技能正文按步骤执行，调用输入（invocation）是：${invocation}`,
      `   输出里所有 {ticket_args} 替换为 ${row.ref}；后续 step 文件里的 {ticket_args} 也视为 ${row.ref}。`,
      '   如果渲染失败，停下并在总结里给出错误输出；不要脱离技能自己实现。',
    ]
    : [`6. 调用 \`bmad-build-auto\` 技能，输入：${invocation}。`]
  return [
    headline(run, row, followup, planOnly, true),
    `项目目录：${task.path}`,
    `风险：${row.risk ?? '未标注'}${row.plan_checkpoint ? ' · plan 需确认' : ''}`,
    ...feedbackLines(feedback),
    '',
    '执行要求：',
    taskLine(row, followup, planOnly),
    task.adopted === true
      ? '2. 先读这张 ticket 的 plan/leaf 文件，以及仓库的 `AGENTS.md`（有的话）；只做这张 ticket，不动其它 ticket，不改 `_bmad/` 下的生成文件。'
      : '2. 先读 `TASK.md` 和这张 ticket 的 plan/leaf 文件；只做这张 ticket，不动其它 ticket，不改 `_bmad/` 下的生成文件。',
    '3. plan 的 status 只由技能按步骤写：不要手工改 status，也不要把 ticket 标成 done —— 编排器负责验收和落板。',
    '4. 技能要求停下（HALT）就停下，例如需求有缺口、派不出评审 subagent、工作区不干净；把原因写进总结交回，不要自己绕过。',
    planOnly
      ? '5. 这一步只写 plan：plan 停在 ready-for-dev 就交回，不实现、不提交。'
      : '5. 提交按技能的 Finalize 步骤做；编排器验收后会把这张 ticket 的提交合并成一个，并加上 `Bmad-Ticket` 标记。',
    ...route,
    '7. 最后用不超过三行返回：改了什么、怎么验证、遗留了什么。',
  ].join('\n')
}

/**
 * What the orchestrator should do with the ticket next.
 *
 * `subagent` (default) hands the work to a fresh child session so the
 * orchestrator's context only accumulates summaries, not build transcripts.
 * `self` keeps everything in the current session (debugging, tiny tickets).
 * A follow-up review always gets a fresh session of its own, like bmad-loop.
 */
export function renderDelegation(task, run, row, { worker = 'subagent', skillsDir, feedback, followup, planOnly = false } = {}) {
  if (worker === 'self') return renderTicketPrompt(task, run, row, { feedback, followup, planOnly })
  const label = followup ? `review ticket ${row.ref}` : planOnly ? `plan ticket ${row.ref}` : `ticket ${row.ref}`
  return [
    followup
      ? '把这轮复审交给一个**新的** subagent（干净上下文，不复用实现它的那个）：'
      : '把这张 ticket 交给一个 subagent 去做，**不要在编排会话里自己写代码**（否则上下文会被构建过程撑爆）：',
    `subagent({ description: ${JSON.stringify(label)}, cwd: ${JSON.stringify(task.path)}, prompt: <下面整段> })`,
    '',
    'subagent 完成通知到达后，调用 `bmad_loop_checkpoint` 交回编排器；本轮结束即可。',
    '--- worker prompt ---',
    renderWorkerPrompt(task, run, row, { skillsDir, feedback, followup, planOnly }),
  ].join('\n')
}











