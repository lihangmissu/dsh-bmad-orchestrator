/**
 * DSH loop: the deterministic part of a BMAD build cycle, executed by DSH.
 *
 * bmad-loop hands each story to an external coding CLI; this loop hands it to
 * the current DSH agent, which runs the BMAD build skill. The orchestrator still
 * owns selection, verification and the board write, so progress never depends on
 * what a model says about itself.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync, renameSync, unlinkSync, openSync, closeSync, writeSync, statSync, copyFileSync } from 'node:fs'
import { createHash, randomUUID } from 'node:crypto'
import { homedir, tmpdir } from 'node:os'
import { join } from 'node:path'
import { runCollect } from './loop.js'
import { firstLine, parseJsonish } from './progress.js'

const RUN_FILE = 'run.json'
const JOURNAL = 'journal.jsonl'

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
  const parsed = parseJsonish(viaUv.stdout) ?? parseJsonish(viaUv.stderr)
  if (parsed !== undefined) return { ok: true, data: parsed }
  if (viaUv.code === null) {
    const viaPython = await runCollect('python', [bin, '--project-root', dir, ...args], { cwd: dir, timeoutMs: 60_000 })
    const pythonParsed = parseJsonish(viaPython.stdout) ?? parseJsonish(viaPython.stderr)
    if (pythonParsed !== undefined) return { ok: true, data: pythonParsed }
    return { ok: false, code: viaPython.code, error: firstLine(viaPython.stderr) || 'tickets.py failed' }
  }
  return { ok: false, error: firstLine(viaUv.stderr || viaUv.stdout) }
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

/** True when the only uncommitted change is the review artifact (no real work). */
export function reviewOnlyChange(status) {
  const lines = String(status ?? '').split('\n').filter((line) => line.trim().length > 0)
  if (lines.length === 0) return false
  return lines.every((line) => {
    const path = line.slice(3).trim().replace(/^"|"$/g, '')
    return path.startsWith('docs/reviews/')
  })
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

/** Which gate the ticket needs: `hitl` must be built by a person; `plan` needs plan approval. */
export function approvalKind(ticket) {
  if (ticket?.hitl === true || ticket?.drift?.hitl?.entry === true) return 'hitl'
  if (ticket?.plan_checkpoint === true) return 'plan'
  return null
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
  return answer
}

/** Read the board (`tickets.py status`) for epic-boundary decisions. */
export async function statusTickets(dir, skillsRoot) {
  const answer = await tickets(dir, skillsRoot, ['status'])
  if (!answer.ok) return { ok: false, error: answer.error }
  if (typeof answer.data?.error === 'string') return { ok: false, error: answer.data.error }
  return { ok: true, data: answer.data }
}

/** True when every ticket in the epic is done/dropped and the epic is still open. */
export function epicNeedsClosure(statusData, epicSlug) {
  if (typeof epicSlug !== 'string' || epicSlug.length === 0) return false
  const epic = (statusData?.epics ?? []).find((item) => item.slug === epicSlug)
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
  if (found?.ok !== true) return `无法读取 ticket 计划：${found?.error ?? 'unknown error'}`
  if (typeof found.plan !== 'string' || found.plan.length === 0) return 'ticket 没有 plan 文件'
  if (!existsSync(found.plan)) return `plan 文件不存在：${found.plan}`
  try {
    const head = readFileSync(found.plan, 'utf8').slice(0, 2000)
    const match = /^status:\s*['"]?([A-Za-z-]+)['"]?\s*$/m.exec(head)
    const status = match?.[1] ?? ''
    if (status === 'built' || status === 'done') return undefined
    return `plan 状态是 ${status || '（缺失）'}，期望 built/done（bmad-build-auto 尚未完成）`
  } catch {
    return 'plan 文件不可读'
  }
}

/**
 * The `current` block for one ticket.
 *
 * Every field that the next checkpoint compares must be captured here — head,
 * status and dirty bit. Recording only `head` made the second ticket pass on
 * any pre-existing dirt (the plan file `tickets.py mark` leaves behind).
 */
export function nextTicketState(git, ref, title, epic) {
  return {
    ref,
    title: title ?? null,
    epic: epic ?? null,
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

/** A fresh run starts from a clean tree, like bmad-loop's preflight. */
export function startDirtyProblem(git, { allowDirtyBaseline = false } = {}) {
  if (allowDirtyBaseline) return undefined
  if (git === undefined) return '无法确认工作树状态：git 不可用。'
  if (git.dirty) return '工作树有未提交改动。先提交或 stash，或设置 allowDirtyBaseline 后再开 loop。'
  return undefined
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
export function startBlockedBy(existing) {
  if (existing?.status === 'running' && existing.current) {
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

/** Classify one ticket-list read for the checkpoint's close-vs-pause decision. */
export function pickOutcome(listing, currentRef) {
  if (listing?.ok !== true) return { kind: 'failed', error: listing?.error ?? 'unknown error' }
  const ready = Array.isArray(listing.ready) ? listing.ready : []
  if (ready.length > 0) {
    const free = ready.find((ticket) => approvalKind(ticket) === null)
    return { kind: 'ticket', ticket: free ?? ready[0] }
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

/** Commit the ticket's work as one unit; a clean tree is already committed. */
export async function commitTicket(dir, ref, title, { plan } = {}) {
  const status = await runCollect('git', ['status', '--porcelain'], { cwd: dir, timeoutMs: 15_000 })
  if (!status.ok) return { ok: false, error: `git status 失败：${firstLine(status.stderr)}` }
  if (status.stdout.trim().length === 0) return { ok: true, committed: false }

  const add = await runCollect('git', ['add', '-A'], { cwd: dir, timeoutMs: 60_000 })
  if (!add.ok) return { ok: false, error: `git add 失败：${firstLine(add.stderr)}` }
  const planLine = typeof plan === 'string' && plan.length > 0 ? `\nBmad-Plan: ${plan}` : ''
  const message = `ticket ${ref}${title ? `: ${title}` : ''}\n\nBmad-Ticket: ${ref}${planLine}`
  const commit = await runCollect('git', [
    '-c', 'user.name=BMAD Loop',
    '-c', 'user.email=bmad-loop@local',
    'commit', '-q', '-m', message,
  ], { cwd: dir, timeoutMs: 60_000 })
  if (!commit.ok) return { ok: false, error: `git commit 失败：${firstLine(commit.stderr)}` }
  const head = await runCollect('git', ['rev-parse', 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
  return { ok: true, committed: true, sha: head.stdout.trim(), message }
}

/** Fold files the board write just created (e.g. `*-plan.md`) into the ticket commit. */
export async function amendTicketCommit(dir) {
  const status = await runCollect('git', ['status', '--porcelain'], { cwd: dir, timeoutMs: 15_000 })
  if (!status.ok) return { ok: false, error: `git status 失败：${firstLine(status.stderr)}` }
  if (status.stdout.trim().length === 0) return { ok: true, amended: false }
  const add = await runCollect('git', ['add', '-A'], { cwd: dir, timeoutMs: 60_000 })
  if (!add.ok) return { ok: false, error: `git add 失败：${firstLine(add.stderr)}` }
  const commit = await runCollect('git', [
    '-c', 'user.name=BMAD Loop',
    '-c', 'user.email=bmad-loop@local',
    'commit', '--amend', '--no-edit',
  ], { cwd: dir, timeoutMs: 60_000 })
  if (!commit.ok) return { ok: false, error: `git commit --amend 失败：${firstLine(commit.stderr)}` }
  const head = await runCollect('git', ['rev-parse', 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
  return { ok: true, amended: true, sha: head.ok ? head.stdout.trim() : undefined }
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

/** Run one configured verify command through the platform shell. */
export function runVerify(command, cwd) {
  if (process.platform !== 'win32') {
    return runCollect('sh', ['-lc', command], { cwd, timeoutMs: 600_000 })
  }
  // `cmd /c` re-parses its command line, which mangles a command that carries
  // its own quotes. A temporary .cmd file is passed once and executed verbatim.
  const file = join(tmpdir(), `bmad-verify-${randomUUID()}.cmd`)
  writeFileSync(file, `@echo off\r\n${command}\r\n`, 'utf8')
  return runCollect('cmd', ['/d', '/s', '/c', file], { cwd, timeoutMs: 600_000 })
    .finally(() => { try { unlinkSync(file) } catch { /* best effort */ } })
}

/** Turn one ticket row into the instruction the DSH agent executes. */
export function renderTicketPrompt(task, run, row) {
  return [
    `[BMAD loop ${run.id}] 执行 ticket ${row.ref}`,
    `项目：${task.path}`,
    `标题：${row.title ?? row.ref}`,
    `风险：${row.risk ?? '未标注'}${row.plan_checkpoint ? ' · 需要计划确认' : ''}`,
    '',
    '要求：',
    '1. 用 BMAD 的 build 技能完成这一个 ticket（`bmad-build-auto`；需要人参与时用 `bmad-build`）。',
    '2. 只做这个 ticket，不要顺手改别的 ticket。',
    '3. 完成后**不要**自己把 ticket 标成 done，也不要改 `_bmad/` 下的生成文件。',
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
export function renderWorkerPrompt(task, run, row, { review = 'off', skillsDir } = {}) {
  const route = typeof skillsDir === 'string' && skillsDir.length > 0
    ? [
      '6. 官方 ticket 路由（DSH 等价）：运行',
      `   uv run --no-cache "${task.path}/_bmad/scripts/render_skill.py" --project-root "${task.path}" --skill "${skillsDir}/bmad-build-auto" --require-version 2`,
      `   把输出里所有 {ticket_args} 替换为 ${row.ref} 后按步骤执行；后续 step 文件里的 {ticket_args} 也视为 ${row.ref}。`,
      '   如果渲染失败，再按这张票的文件实现，并在总结里说明原因；无论哪条路径，最终把 plan 的 frontmatter 写成 ticket: <id>、status: built。',
    ]
    : ['6. 如果不能再派子 agent，不要因此停下：自己完成实现并自审。']
  return [
    `[BMAD loop ${run.id}] 你负责 ticket ${row.ref}：${row.title ?? row.ref}`,
    `项目目录：${task.path}`,
    `风险：${row.risk ?? '未标注'}${row.plan_checkpoint ? ' · 计划需确认' : ''}`,
    '',
    '执行要求：',
    '1. 用 BMAD 的 build 技能完成这一个 ticket（`bmad-build-auto`；需要人参与时停下并说明）。',
    '2. 先读 `TASK.md` 和这张票的 plan/leaf 文件；只做这张票，不动其它 ticket，不改 `_bmad/` 下的生成文件。',
    '3. 不要自己把 ticket 标成 done —— 编排器负责验收和落板。',
    '4. 跑与本票相关的测试或验证命令；**不要 git commit**，编排器负责校验后统一提交。',
    '5. 如果你不能再派子 agent（委派层级为 0），不要因此停下：自己完成实现并自审。',
    ...route,
    ...(review === 'required'
      ? ['7. **不要自己写评审文件**：评审由编排器在 checkpoint 后另起一个独立 subagent 完成；你只交付实现和测试。']
      : ['7. 最后用不超过三行返回：改了什么、怎么验证、遗留了什么。']),
  ].join('\n')
}

/**
 * What the orchestrator should do with the ticket next.
 *
 * `subagent` (default) hands the work to a fresh child session so the
 * orchestrator's context only accumulates summaries, not build transcripts.
 * `self` keeps everything in the current session (debugging, tiny tickets).
 */
export function renderDelegation(task, run, row, { worker = 'subagent', review = 'off', skillsDir } = {}) {
  if (worker === 'self') return renderTicketPrompt(task, run, row)
  return [
    '把这张票交给一个子 agent 去做，**不要在编排会话里自己写代码**（否则上下文会被构建过程撑爆）：',
    `subagent({ description: "ticket ${row.ref}", cwd: ${JSON.stringify(task.path)}, prompt: <下面整段> })`,
    '',
    '子 agent 完成通知到达后，调用 `bmad_loop_checkpoint` 交回编排器；本轮结束即可。',
    '--- worker prompt ---',
    renderWorkerPrompt(task, run, row, { review, skillsDir }),
  ].join('\n')
}











