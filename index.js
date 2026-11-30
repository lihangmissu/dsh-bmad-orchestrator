/**
 * BMAD task orchestrator — one local project per remote task.
 *
 * Tools let an agent turn an incoming request into a scaffolded project
 * (`_bmad/` installed), then drive it with the BMAD skills or with bmad-loop.
 */
import { randomUUID } from 'node:crypto'
import { dirname, join, isAbsolute, normalize, relative } from 'node:path'
import { homedir } from 'node:os'
import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { getTask, listTasks, patchTask, putTask } from './lib/store.js'
import { scaffoldProject, slugify, projectEntries, commitBaseline } from './lib/scaffold.js'
import { updateTaskFile } from './lib/taskfile.js'
import { environment } from './lib/loop.js'
import { projectProgress } from './lib/progress.js'
import {
  acquireProject, amendTicketCommit, bmadVersion, commitTicket, epicNeedsClosure, findTicket, planStatusProblem, statusTickets, evidenceProblems, gitState, isEnvFault, markTicket, approvalKind, nextTickets, resumeEmptyAction, reviewOnlyChange, nextTicketState, pickOutcome, readRun,
  renderDelegation, resumeTicketProblem, runStateProblem, runVerify, startBlockedBy, startDecision, startDirtyProblem, writeRun,
} from './lib/dshloop.js'
import { registerOverview } from './lib/server.js'
import { detectVerifyCommands } from './lib/verify.js'
import { resolveSkillsRoot } from './lib/paths.js'
import { resolveReviewPath, reviewProblems } from './lib/review.js'
import { BUNDLED_SKILLS_DIR, registerBundledSkills } from './lib/bundled-skills.js'

export const name = 'bmad-orchestrator'
export const inject = ['tools']

const MODES = ['bmad', 'loop']

/** Guardrail, not a mandate: BMAD is opt-in equipment, and most messages do not need it. */
const INTAKE_POLICY = [
  '[BMAD 是可选能力]',
  '默认直接在对话里把事情做完：问答、查资料、小改动、修个 bug，都不要建项目。',
  '只有这两种情况用 BMAD（bmad_task_init）：用户明确说"用 BMAD / 建个项目 / 走流程"，或者任务明显是一个多步骤的独立交付物（新应用、新工具、要跨多次对话推进）。',
  '拿不准时问一句"这个要建独立项目走 BMAD 吗？"，问一次即可，不要反复劝。',
  '建成项目后：进项目目录 → bmad-agent-po 拆票 → bmad-build / bmad-build-auto 实现；无人值守用 bmad_loop_start + bmad_loop_checkpoint（每张票交给 subagent，父会话只留摘要）。',
].join('\n')

function resolveConfig(config) {
  const rawRoot = typeof config?.projectsRoot === 'string' ? config.projectsRoot.trim() : ''
  const projectsRoot = rawRoot.length > 0
    ? (isAbsolute(rawRoot) ? normalize(rawRoot) : normalize(join(homedir(), rawRoot)))
    : join(homedir(), 'dsh-projects')
  const defaultMode = MODES.includes(config?.defaultMode) ? config.defaultMode : 'bmad'
  const verifyCommands = Array.isArray(config?.verifyCommands)
    ? config.verifyCommands.filter((item) => typeof item === 'string' && item.trim().length > 0)
    : []
  const positive = (value, fallback) => (Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback)
  const bundledBmad = join(BUNDLED_SKILLS_DIR, 'bmad')
  const configuredBmad = typeof config?.bmadSkillPath === 'string' && config.bmadSkillPath.trim().length > 0
    ? normalize(config.bmadSkillPath.trim())
    : undefined
  return {
    projectsRoot,
    defaultMode,
    bmadSkillPath: configuredBmad ?? (existsSync(bundledBmad) ? bundledBmad : join(homedir(), '.agents', 'skills', 'bmad')),
    verifyCommands,
    maxTickets: positive(config?.maxTickets, 5),
    maxAttempts: positive(config?.maxAttempts, 2),
    maxDeferred: positive(config?.maxDeferred, 5),
    maxEnvPauses: positive(config?.maxEnvPauses, 3),
    requirePlanStatus: config?.requirePlanStatus !== false,
    epicGate: config?.epicGate !== false,
    worker: config?.worker === 'self' ? 'self' : 'subagent',
    review: config?.review === 'required' ? 'required' : 'off',
    deferOnExhausted: config?.deferOnExhausted !== false,
    envFaultRc: Number.isFinite(config?.envFaultRc) ? config.envFaultRc : 75,
    autoVerify: config?.autoVerify !== false,
    allowDirtyBaseline: config?.allowDirtyBaseline === true,
    allowEmptyChange: config?.allowEmptyChange === true,
  }
}

function text(value) {
  return [{ type: 'text', text: value }]
}

function maxTicketsFor(args, config) {
    const requested = Number(args.maxTickets)
    return Number.isFinite(requested) && requested > 0 ? Math.floor(requested) : config.maxTickets
  }

  function taskId() {
  return `t-${Date.now().toString(36)}-${randomUUID().slice(0, 4)}`
}

function describeTask(task) {
  return [
    `task: ${task.id}`,
    `title: ${task.title}`,
    `status: ${task.status}`,
    `mode: ${task.mode}`,
    `path: ${task.path}`,
    `created: ${task.createdAt}`,
    ...(task.loop?.pid ? [`loop pid: ${task.loop.pid}`] : []),
    ...(task.loop?.logPath ? [`loop log: ${task.loop.logPath}`] : []),
    ...(task.summary ? [`summary: ${task.summary}`] : []),
  ].join('\n')
}

export function apply(ctx, rawConfig) {
  const config = resolveConfig(rawConfig)
  const skillsRoot = resolveSkillsRoot(config.bmadSkillPath)
  const skillsDir = dirname(config.bmadSkillPath)
  registerBundledSkills(ctx)
  ctx.logger?.info?.(`bmad-orchestrator: projects root ${config.projectsRoot}`)

  // Optional browser surface: the CLI profile has no web server and must keep working.
  let agentStatusOf = () => 'unknown'
  ctx.inject(['agents'], (sub) => {
    agentStatusOf = (id) => {
      try { return sub.agents.get(id)?.status ?? 'unknown' } catch { return 'offline' }
    }
    return () => { agentStatusOf = () => 'unknown' }
  })
  ctx.inject(['webServer'], (web) => {
    const stop = registerOverview(web.webServer, {
      projectsRoot: config.projectsRoot, skillsRoot, getAgentStatus: (id) => agentStatusOf(id),
    })
    return () => stop?.()
  })

  // Every session (Feishu included) gets the intake contract, so a task does not
  // depend on the model happening to load the skill.
  ctx.inject(['systemPrompt'], (sp) => {
    const stop = sp.systemPrompt.section({ name: 'bmad-orchestrator:intake', order: 500, text: INTAKE_POLICY })
    return () => stop?.()
  })

  ctx.tools.register(defineTool({
    name: 'bmad_task_init',
    description: 'Create a standalone project for a deliverable that deserves its own repo and tracked progress (a new app, tool, or multi-session effort). Not for questions or small edits in the current workspace.',
    parameters: {
      title: { type: 'string', required: true, description: 'Short human-readable task title.' },
      brief: { type: 'string', required: true, description: 'The full original request, verbatim, including constraints and links.' },
      mode: { type: 'string', enum: MODES, description: 'Execution engine: bmad (interactive, default) or loop (unattended bmad-loop).' },
      slug: { type: 'string', description: 'Optional ASCII directory slug; derived from the title when omitted.' },
      name: { type: 'string', description: 'Optional project name shown in the panel; defaults to the title. Use the real deliverable name, not the chat topic.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const title = String(args.title ?? '').trim()
      const brief = String(args.brief ?? '').trim()
      if (title.length === 0) throw new ToolArgsError(['title must not be empty'])
      if (brief.length === 0) throw new ToolArgsError(['brief must not be empty'])
      const mode = args.mode ?? config.defaultMode
      if (!MODES.includes(mode)) throw new ToolArgsError([`mode must be one of ${MODES.join(', ')}`])
      const slug = (args.slug ?? '').trim().length > 0 ? slugify(args.slug) : slugify(title)

      const env = await environment()
      if (!env.uv) throw new ToolArgsError(['未找到 uv：BMAD 安装需要 uv（带 Python）。先安装 uv 再重试。'])
      if (!env.git) throw new ToolArgsError(['未找到 git：项目初始化与 loop 提交需要 git。'])

      exec.signal.throwIfAborted()
      const scaffold = await scaffoldProject({
        projectsRoot: config.projectsRoot,
        title,
        brief,
        mode,
        slug,
        bmadSkillPath: config.bmadSkillPath,
      })
      if (scaffold.bmadInstalled) {
        const baseline = await commitBaseline(scaffold.dir)
        if (!baseline.ok) scaffold.warnings.push(`初始提交失败（loop 校验会退化为只看工作树）：${baseline.error}`)
      }
      const id = taskId()
      const name = String(args.name ?? '').trim()
      const record = {
        id,
        title,
        name: name.length > 0 ? name : title,
        brief,
        slug,
        path: scaffold.dir,
        mode,
        status: 'created',
        createdAt: scaffold.createdAt,
        updatedAt: scaffold.createdAt,
        sessionId: exec.agent?.id ?? null,
        warnings: scaffold.warnings,
        bmadInstalled: scaffold.bmadInstalled,
      }
      await putTask(record)

      return [
        `已创建任务 ${id}`,
        `项目目录：${scaffold.dir}`,
        `BMAD：${scaffold.bmadInstalled ? '_bmad/ 已安装' : '未安装（见告警）'}`,
        ...(scaffold.warnings.length > 0 ? ['', '告警：', ...scaffold.warnings.map((w) => `- ${w}`)] : []),
        '',
        '下一步：用 working_directory 进入该目录，然后按 mode 执行：',
        `- bmad 模式：先读 TASK.md；需要拆解时调用 bmad-agent-po，随后 bmad-build 或 bmad-build-auto。`,
        `- loop 模式：调用 bmad_loop_start({ taskId: "${id}" })。`,
      ].join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_task_list',
    description: 'List locally created BMAD task projects, newest first, with their status and path.',
    parameters: {
      status: { type: 'string', description: 'Optional status filter: created, running, done, archived.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const tasks = await listTasks()
      const filtered = args.status === undefined ? tasks : tasks.filter((task) => task.status === args.status)
      if (filtered.length === 0) return '没有符合条件的任务。'
      return filtered.map((task) => `- ${task.id} [${task.status}/${task.mode}] ${task.title}\n  ${task.path}`).join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_task_get',
    description: 'Read one task record, its project contents, and the loop preflight state.',
    parameters: { taskId: { type: 'string', required: true, description: 'Task id returned by bmad_task_init.' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      const entries = await projectEntries(task.path)
      const env = await environment()
      return [
        describeTask(task),
        '',
        `项目内容：${entries.length > 0 ? entries.join(', ') : '（空）'}`,
        `BMAD：${bmadVersion(skillsRoot) ?? '未安装'}`,
        `环境：${Object.entries(env).map(([key, ok]) => `${key}=${ok ? 'ok' : 'missing'}`).join(' ')}`,
      ].join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_task_rename',
    description: 'Rename the project shown in the panel. The original brief-derived title stays as the subtitle.',
    parameters: {
      taskId: { type: 'string', required: true, description: 'Task id returned by bmad_task_init.' },
      name: { type: 'string', required: true, description: 'The project name to display.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const name = String(args.name ?? '').trim()
      if (name.length === 0) throw new ToolArgsError(['name must not be empty'])
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      await patchTask(task.id, { name })
      return `已把 ${task.id} 重命名为「${name}」。`
    },
  }))

  function archivedProblem(task) {
    return task.status === 'archived' ? '任务已归档，取消归档后再操作。' : undefined
  }

  async function pickTicket(task) {
    const listing = await nextTickets(task.path, skillsRoot)
    const outcome = pickOutcome(listing)
    if (outcome.kind === 'conflict') {
      const refs = outcome.tickets.map((ticket) => ticket.ref).join('、')
      return { failed: true, error: `另有票处于 in-progress/review：${refs}。先确认归属（bmad_loop_state），不要直接接管。` }
    }
    if (outcome.kind === 'ticket') return { ticket: outcome.ticket }
    if (outcome.kind === 'failed') return { failed: true, error: `无法读取 ticket 树：${outcome.error}` }
    if (outcome.kind === 'blocked') {
      const refs = outcome.tickets.map((ticket) => ticket.ref).join('、')
      return { empty: true, refine: false, blocked: true, reason: `剩余 ticket 全部被阻塞：${refs}。解除依赖后再 bmad_loop_start。` }
    }
    if (listing.refine.length > 0) {
      return { empty: true, refine: true, reason: '有 ticket 还没写清验收标准（ready_to_refine）。先用 bmad-agent-po（Sofia）把它们细化，再启动 loop。' }
    }
    return { empty: true, refine: false, reason: '没有可开工的 ticket。先用 bmad-agent-po（Sofia）把需求拆成 ticket，或检查 ticket 的 after 依赖。' }
  }

  function runSummary(run) {
    const completed = Array.isArray(run.completed) ? run.completed : []
    const done = completed.length
    const total = run.maxTickets
    return [
      `运行：${run.id} · ${run.status}`,
      `进度：${done}/${total} 个 ticket 完成`,
      ...(run.current ? [`当前：${run.current.ref}${run.current.title ? ` — ${run.current.title}` : ''}`] : []),
      ...(run.failed ? [`失败：${run.failed}`] : []),
      ...(Array.isArray(run.deferred) && run.deferred.length > 0 ? [`已跳过（deferred）：${run.deferred.map((item) => item.ref).join(', ')}`] : []),
    ].join('\n')
  }

  ctx.tools.register(defineTool({
    name: 'bmad_loop_start',
    description: 'Start a DSH-native BMAD loop: pick the next ready ticket from the ticket tree and return the instruction that builds it with the BMAD build skill. No external coding CLI is involved.',
    parameters: {
      taskId: { type: 'string', required: true, description: 'Task id returned by bmad_task_init.' },
      maxTickets: { type: 'number', description: 'Stop after N tickets (default from plugin config, 5).' },
      approvePlan: { type: 'boolean', description: 'Approve a plan-checkpoint ticket.' },
      approveEpic: { type: 'boolean', description: 'Confirm an epic boundary after its retrospective.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    timeoutMs: 120_000,
    async execute(args, exec) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      if (!existsSync(task.path)) throw new ToolArgsError([`项目目录不存在：${task.path}`])
      const archived = archivedProblem(task)
      if (archived !== undefined) return archived
      exec.signal.throwIfAborted()
      const release = acquireProject(task.path)
      if (release === undefined) return '该项目已有一次 loop 切换在进行，请稍后再试。'
      try {
      const existing = readRun(task.path)
      const decision = startDecision(existing)
      if (decision.action === 'blocked') return startBlockedBy(existing)
      if (decision.action === 'inconsistent') {
        return '该 run 处于不一致状态（running 但没有当前 ticket，通常是上次崩溃留下的）。先 bmad_loop_stop 清理，再重新开始。'
      }
      if (decision.action === 'awaiting') {
        if (decision.run.awaitingKind === 'hitl') {
          const run = decision.run
          const ref = run.current?.ref
          const listing = await nextTickets(task.path, skillsRoot)
          const active = listing.ok === true
            && [...listing.ready, ...listing.inProgress, ...listing.blocked, ...listing.refine].some((ticket) => ticket.ref === ref)
          if (active) {
            return `ticket ${ref ?? '?'} 是 HITL（需要人工完成），loop 不会派发给子 agent；请人工完成或跳过这张票。`
          }
          delete run.awaitingKind
          run.status = 'paused'
          delete run.current
          writeRun(task.path, run, { event: 'hitl-cleared', ticket: ref ?? null })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return `HITL ticket ${ref ?? '?'} 已离开队列，run 恢复为 paused；再次 bmad_loop_start 继续下一张。`
        }
        if (decision.run.awaitingKind === 'epic') {
          const run = decision.run
          const epic = run.epicPending
          if (args.approveEpic !== true) {
            return `epic ${epic ?? '?'} 等待回顾。先跑 bmad-retrospective，再传 approveEpic: true。`
          }
          const status = await statusTickets(task.path, skillsRoot)
          const folder = status.ok === true ? status.data.folder : undefined
          const retrospective = typeof folder === 'string'
            ? join(task.path, '_bmad-output', folder, 'tickets', epic, `${epic}-retrospective.md`)
            : undefined
          if (retrospective === undefined || !existsSync(retrospective)) {
            return `还没有找到 ${epic} 的 retrospective 文件；先跑 bmad-retrospective 再 approveEpic。`
          }
          delete run.awaitingKind
          delete run.epicPending
          run.status = 'paused'
          writeRun(task.path, run, { event: 'epic-closed', epic })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return `epic ${epic} 的回顾已确认；再次 bmad_loop_start 继续下一张票。`
        }
        if (args.approvePlan !== true) {
          return `ticket ${decision.run.current?.ref ?? '?'} 需要计划确认。检查 plan 后传 approvePlan: true 再启动。`
        }
        const run = decision.run
        delete run.awaitingKind
        const listing = await nextTickets(task.path, skillsRoot)
        const resumeProblem = resumeTicketProblem(listing, run.current.ref)
        if (resumeProblem !== undefined) return resumeProblem
        run.status = 'running'
        delete run.finishedAt
        writeRun(task.path, run, { event: 'plan-approved', ticket: run.current.ref })
        await patchTask(task.id, { status: 'running', mode: 'loop', sessionId: exec.agent?.id ?? task.sessionId ?? null, loop: { runId: run.id, startedAt: run.startedAt } })
        return [
          `计划已确认，继续 run ${run.id} 的 ticket ${run.current.ref}（已完成 ${run.completed.length}/${run.maxTickets}）。`,
          '',
          renderDelegation(task, run, { ref: run.current.ref, title: run.current.title }, { worker: config.worker, review: config.review, skillsDir }),
          ...(config.review === 'required' ? ['', '实现后先跑 bmad-code-review（quick），把结论写到 docs/reviews/<ref>-review.md，checkpoint 传 reviewFile。'] : []),
          '',
          '---',
          runSummary(run),
        ].join('\n')
      }
      if (decision.action === 'resume-empty') {
        const run = decision.run
        const picked = await pickTicket(task)
        if (picked.failed === true) return picked.error
        const emptyAction = resumeEmptyAction(picked)
        if (emptyAction === 'paused') {
          run.status = 'paused'
          run.failed = picked.reason
          writeRun(task.path, run, { event: 'paused', reason: picked.reason })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [picked.reason, '已保留原 run 记录；处理后再 bmad_loop_start。', runSummary(run)].join('\n')
        }
        if (emptyAction === 'done') {
          run.status = 'done'
          run.finishedAt = new Date().toISOString()
          writeRun(task.path, run, { event: 'run-done', reason: 'resume-empty' })
          await patchTask(task.id, { status: 'done', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return ['没有剩余 ticket，run 收尾。', runSummary(run)].join('\n')
        }
        const git = await gitState(task.path)
        const dirtyProblem = startDirtyProblem(git, config)
        if (dirtyProblem !== undefined) return dirtyProblem
        const kind = approvalKind(picked.ticket)
        if (kind === 'hitl' || (kind === 'plan' && args.approvePlan !== true)) {
          run.current = nextTicketState(git, picked.ticket.ref, picked.ticket.title, picked.ticket.epic)
          run.status = 'awaiting-operator'
          run.awaitingKind = kind
          writeRun(task.path, run, { event: kind === 'hitl' ? 'awaiting-hitl' : 'awaiting-plan', ticket: picked.ticket.ref })
          await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [
            kind === 'hitl'
              ? `待续的 ticket ${picked.ticket.ref} 是 HITL，必须由人完成，loop 不会派发。`
              : `待续的 ticket ${picked.ticket.ref} 需要计划确认。检查 plan 后，用 bmad_loop_start({ approvePlan: true }) 继续。`,
          ].join('\n')
        }
        run.status = 'running'
        delete run.failed
        delete run.finishedAt
        run.current = nextTicketState(git, picked.ticket.ref, picked.ticket.title, picked.ticket.epic)
        writeRun(task.path, run, { event: 'resume-empty', ticket: picked.ticket.ref })
        await patchTask(task.id, { status: 'running', mode: 'loop', sessionId: exec.agent?.id ?? task.sessionId ?? null, loop: { runId: run.id, startedAt: run.startedAt } })
        return [
          `继续 run ${run.id}（已完成 ${run.completed.length}/${run.maxTickets}）的 ticket ${picked.ticket.ref}。`,
          '',
          renderDelegation(task, run, picked.ticket, { worker: config.worker, review: config.review, skillsDir }),
          ...(config.review === 'required' ? ['', '实现后先跑 bmad-code-review（quick），把结论写到 docs/reviews/<ref>-review.md，checkpoint 传 reviewFile。'] : []),
          '',
          '---',
          runSummary(run),
        ].join('\n')
      }
      if (decision.action === 'resume') {
        const run = decision.run
        const listing = await nextTickets(task.path, skillsRoot)
        const resumeProblem = resumeTicketProblem(listing, run.current.ref)
        if (resumeProblem !== undefined) return resumeProblem
        run.status = 'running'
        delete run.finishedAt
        delete run.failed
        writeRun(task.path, run, { event: 'resume', ticket: run.current.ref })
        await patchTask(task.id, { status: 'running', mode: 'loop', sessionId: exec.agent?.id ?? task.sessionId ?? null, loop: { runId: run.id, startedAt: run.startedAt } })
        return [
          `继续 run ${run.id} 的 ticket ${run.current.ref}（已完成 ${run.completed.length}/${run.maxTickets}）。`,
          '',
          renderDelegation(task, run, { ref: run.current.ref, title: run.current.title }, { worker: config.worker, review: config.review, skillsDir }),
          ...(config.review === 'required' ? ['', '实现后先跑 bmad-code-review（quick），把结论写到 docs/reviews/<ref>-review.md，checkpoint 传 reviewFile。'] : []),
          '',
          '---',
          runSummary(run),
        ].join('\n')
      }
      const picked = await pickTicket(task)
      if (picked.failed === true) return picked.error
      if (picked.empty === true) return picked.reason
      const git = await gitState(task.path)
      const dirtyProblem = startDirtyProblem(git, config)
      if (dirtyProblem !== undefined) return dirtyProblem
      const at = new Date().toISOString()
      const kind = approvalKind(picked.ticket)
      if (kind === 'hitl' || (kind === 'plan' && args.approvePlan !== true)) {
        const waiting = {
          id: `run-${Date.now().toString(36)}`,
          startedAt: at,
          maxTickets: maxTicketsFor(args, config),
          status: 'awaiting-operator',
          awaitingKind: kind,
          completed: [],
          attempts: {},
          current: nextTicketState(git, picked.ticket.ref, picked.ticket.title, picked.ticket.epic),
        }
        writeRun(task.path, waiting, { event: kind === 'hitl' ? 'awaiting-hitl' : 'awaiting-plan', ticket: picked.ticket.ref })
        await patchTask(task.id, { status: 'awaiting', mode: 'loop', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return kind === 'hitl'
          ? [`ticket ${picked.ticket.ref} 是 HITL，必须由人完成，loop 不会派发。`, '人工完成或跳过这张票后，bmad_loop_start 继续。'].join('\n')
          : [
            `ticket ${picked.ticket.ref} 需要计划确认，已暂停等待。`,
            '检查这个 ticket 的 plan 后，传 approvePlan: true 再 bmad_loop_start。',
          ].join('\n')
      }
      const run = {
        id: `run-${Date.now().toString(36)}`,
        startedAt: at,
        maxTickets: maxTicketsFor(args, config),
        status: 'running',
        completed: [],
        attempts: {},
        current: nextTicketState(git, picked.ticket.ref, picked.ticket.title, picked.ticket.epic),
      }
      writeRun(task.path, run, { event: 'start', ticket: picked.ticket.ref })
      await patchTask(task.id, { status: 'running', mode: 'loop', sessionId: exec.agent?.id ?? task.sessionId ?? null, loop: { runId: run.id, startedAt: at } })
      return [
        renderDelegation(task, run, picked.ticket, { worker: config.worker, review: config.review, skillsDir }),
        ...(config.review === 'required' ? ['', '实现后先跑 bmad-code-review（quick），把结论写到 docs/reviews/<ref>-review.md，checkpoint 传 reviewFile。'] : []),
        '',
        '---',
        runSummary(run),
      ].join('\n')
      } finally { release() }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_loop_checkpoint',
    description: 'Close the current loop ticket: verify the working tree (and configured verify commands), mark the ticket done, and return the next ticket or the run summary.',
    parameters: {
      taskId: { type: 'string', required: true, description: 'Task id returned by bmad_task_init.' },
      summary: { type: 'string', description: 'One line describing what changed and how it was verified.' },
      reviewFile: { type: 'string', description: 'Path to the review note (required when review=required).' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    timeoutMs: 900_000,
    async execute(args, exec) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      const archived = archivedProblem(task)
      if (archived !== undefined) return archived
      const run = readRun(task.path)
      const stateProblem = runStateProblem(run)
      if (stateProblem !== undefined) return stateProblem
      exec.signal.throwIfAborted()
      const release = acquireProject(task.path)
      if (release === undefined) return '该项目已有一次 loop 切换在进行，请稍后再试。'
      try {
      const ref = run.current.ref
      const work = await gitState(task.path)
      const problems = [...evidenceProblems(run, work, { allowEmptyChange: config.allowEmptyChange })]
      if (reviewOnlyChange(work.status)) problems.push('只有 docs/reviews 下的评审文件，没有实现工作')

      const verifyOutputs = []
      let envFault
      const verifyCommands = config.verifyCommands.length > 0
        ? config.verifyCommands
        : (config.autoVerify ? detectVerifyCommands(task.path) : [])
      for (const command of verifyCommands) {
        const result = await runVerify(command, task.path)
        verifyOutputs.push(`${command} → ${result.ok ? 'ok' : `失败（${result.code ?? 'error'}）`}`)
        if (!result.ok) {
          if (isEnvFault(result.code, config.envFaultRc)) {
            envFault = `verify 命令「${command}」退出码 ${result.code}，属于环境故障而不是代码问题。`
          } else {
            problems.push(`verify 失败：${command}\n${(result.stderr || result.stdout).trim().split('\n').slice(-8).join('\n')}`)
          }
          break
        }
      }

      if (envFault !== undefined) {
        run.envPauses = { ...(run.envPauses ?? {}) }
        const pauses = (run.envPauses[ref] ?? 0) + 1
        run.envPauses[ref] = pauses
        if (pauses >= config.maxEnvPauses) {
          run.status = 'paused'
          run.failed = `环境故障连续 ${pauses} 次：${envFault} 检查 verifyCommands/环境后 restart 或手工排查。`
          writeRun(task.path, run, { event: 'environment-fault-exhausted', ticket: ref, reason: run.failed })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [run.failed, runSummary(run)].join('\n')
        }
        run.status = 'paused'
        run.failed = envFault
        writeRun(task.path, run, { event: 'environment-fault', ticket: ref, reason: envFault, pauses })
        await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          `环境故障（第 ${pauses}/${config.maxEnvPauses} 次，本次**不计入尝试**）：${envFault}`,
          '修好环境（依赖、服务、路径）后再次 `bmad_loop_start`，会从这个 ticket 继续。',
          '',
          runSummary(run),
        ].join('\n')
      }

      const found = await findTicket(task.path, skillsRoot, ref)
      const planPath = found.ok === true ? found.plan : undefined
      if (config.requirePlanStatus) {
        const planProblem = planStatusProblem(found)
        if (planProblem !== undefined) problems.push(planProblem)
      }

      if (problems.length > 0) {
        const attempts = (run.attempts[ref] ?? 0) + 1
        run.attempts[ref] = attempts
        const exhausted = attempts >= config.maxAttempts
        run.failed = problems.join(' ')
        writeRun(task.path, run, { event: 'checkpoint-failed', ticket: ref, attempts, problems })
        if (exhausted && config.deferOnExhausted) {
          // bmad-loop plateaus a story instead of stopping the whole run.
          if ((run.deferred?.length ?? 0) >= config.maxDeferred) {
            run.status = 'paused'
            run.failed = `已连续跳过 ${config.maxDeferred} 张票，疑似系统性失败（verify/环境），先排查再继续。`
            writeRun(task.path, run, { event: 'paused', reason: run.failed })
            await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
            return [run.failed, runSummary(run)].join('\n')
          }
          const marked = await markTicket(task.path, skillsRoot, ref, 'blocked', { blocked: run.failed })
          if (!marked.ok) {
            run.status = 'paused'
            run.failed = `tickets.py mark blocked 失败：${marked.error ?? JSON.stringify(marked.data)}`
            writeRun(task.path, run, { event: 'defer-failed', ticket: ref, reason: run.failed })
            await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
            return [run.failed, '已暂停；修复 board 后再 bmad_loop_start。', runSummary(run)].join('\n')
          }
          {
            delete run.attempts[ref]
            run.deferred = [...(run.deferred ?? []), {
              ref, title: run.current?.title ?? null, at: new Date().toISOString(), reason: run.failed,
            }]
            run.status = 'running'
            delete run.current
            delete run.failed
            writeRun(task.path, run, { event: 'deferred', ticket: ref, reason: problems.join(' ') })
            const next = await pickTicket(task)
            if (next.ticket) {
              run.current = nextTicketState(await gitState(task.path), next.ticket.ref, next.ticket.title, next.ticket.epic)
              const nextKind = approvalKind(next.ticket)
              if (nextKind !== null) {
                run.status = 'awaiting-operator'
                run.awaitingKind = nextKind
                writeRun(task.path, run, { event: nextKind === 'hitl' ? 'awaiting-hitl' : 'awaiting-plan', ticket: next.ticket.ref })
                await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
                return [
                  `ticket ${ref} 已跳过；下一张 ${next.ticket.ref} 需要人工处理。`,
                  nextKind === 'hitl'
                    ? '它是 HITL，必须由人完成，loop 不会派发。'
                    : '检查 plan 后，用 bmad_loop_start({ approvePlan: true }) 继续。',
                  runSummary(run),
                ].join('\n')
              }
              writeRun(task.path, run, { event: 'ticket-start', ticket: next.ticket.ref })
              await patchTask(task.id, { status: 'running', sessionId: exec.agent?.id ?? task.sessionId ?? null })
              return [
                `ticket ${ref} 连续失败 ${attempts} 次，已标记 blocked 并跳过（deferred）。`,
                ...problems.map((item) => `- ${item}`),
                '',
                renderDelegation(task, run, next.ticket, { worker: config.worker, review: config.review, skillsDir }),
                ...(config.review === 'required' ? ['', '实现后先跑 bmad-code-review（quick），把结论写到 docs/reviews/<ref>-review.md，checkpoint 传 reviewFile。'] : []),
                '',
                '---',
                runSummary(run),
              ].join('\n')
            }
            run.status = 'paused'
            run.failed = next.error ?? next.reason ?? '没有可继续的 ticket'
            writeRun(task.path, run, { event: 'paused', reason: run.failed })
            await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
            return [
              `ticket ${ref} 已 deferred（标记 blocked）。`,
              run.failed,
              '已暂停；处理后再 bmad_loop_start。',
              runSummary(run),
            ].join('\n')
          }
        }
        run.status = exhausted ? 'paused' : 'running'
        if (exhausted) await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          `ticket ${ref} 未通过校验（第 ${attempts}/${config.maxAttempts} 次）。`,
          ...problems.map((item) => `- ${item}`),
          ...(verifyOutputs.length > 0 ? ['', 'verify：', ...verifyOutputs.map((line) => `- ${line}`)] : []),
          '',
          exhausted
            ? '已暂停：连续失败达到上限。修好后用 bmad_loop_start 继续这个 run，或先手工排查。'
            : '修复后再次调用 bmad_loop_checkpoint。',
        ].join('\n')
      }

      const reviewFile = typeof args.reviewFile === 'string' ? args.reviewFile.trim() : ''
      let reviewEvidence = null
      if (config.review === 'required') {
        const problems = []
        if (reviewFile.length === 0) {
          problems.push('缺少 reviewFile 参数')
        } else {
          const absolute = resolveReviewPath(task.path, reviewFile)
          if (absolute === undefined) problems.push('评审文件必须位于项目目录内')
          else {
            try {
              const info = await stat(absolute)
              const content = await readFile(absolute, 'utf8')
              problems.push(...reviewProblems(content, {
                ref, startedAt: run.current.startedAt, mtime: info.mtimeMs,
              }))
              if (problems.length === 0) reviewEvidence = reviewFile
            } catch {
              problems.push('评审文件不存在或不可读')
            }
          }
        }
        if (reviewEvidence === null) {
          delete run.failed
          const attempts = (run.attempts[ref] ?? 0) + 1
          run.attempts[ref] = attempts
          if (attempts >= config.maxAttempts) {
            run.status = 'paused'
            run.failed = 'review=required，但没有可用的评审产物。'
            writeRun(task.path, run, { event: 'review-missing', ticket: ref, attempts, problems })
            await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
            return [run.failed, ...problems.map((item) => `- ${item}`), '先完成评审，再 bmad_loop_start 继续。', runSummary(run)].join('\n')
          }
          writeRun(task.path, run, { event: 'review-pending', ticket: ref, attempts, problems })
          const target = `docs/reviews/${ref}-review.md`
          return [
            `ticket ${ref} 的工作已通过机械校验，但 review=required（第 ${attempts}/${config.maxAttempts} 次提醒）。`,
            ...problems.map((item) => `- ${item}`),
            '',
            '把这次评审交给一个**独立** subagent（fresh context，adversarial lens）：',
            `subagent({ description: "review ticket ${ref}", cwd: ${JSON.stringify(task.path)}, prompt: "用 bmad-review 的 adversarial 镜头审 git diff；把结论写到 ${target}，frontmatter 含 verdict: pass|changes、reviewer: independent、ticket: ${ref}，正文提到 ${ref} 且 ≥200 字符。" })`,
            `1. 在项目根目录看 \`git status --short\` 与 \`git diff\`；`,
            `2. 用 bmad-review 的 adversarial 镜头审本次改动；`,
            `3. 把结论写到 \`${target}\`，frontmatter 含 \`verdict: pass\` 或 \`verdict: changes\`、\`reviewer: independent\`、\`ticket: ${ref}\`，正文必须提到 ${ref}，至少 200 字符；`,
            `4. 完成后再次调用 \`bmad_loop_checkpoint\`，传 \`reviewFile: "${target}"\`。`,
          ].join('\n')
        }
      }

      // The orchestrator owns the commit, like bmad-loop: one commit per ticket.
      const committed = await commitTicket(task.path, ref, run.current.title, { plan: planPath ? relative(task.path, planPath) : undefined })
      if (!committed.ok) {
        run.status = 'paused'
        run.failed = committed.error
        writeRun(task.path, run, { event: 'commit-failed', ticket: ref, reason: committed.error })
        await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          `校验通过，但提交失败：${committed.error}`,
          '已暂停；修好仓库（如 user.email、权限）后 bmad_loop_start 会继续。',
          runSummary(run),
        ].join('\n')
      }

      const marked = await markTicket(task.path, skillsRoot, ref, 'done')
      if (!marked.ok) {
        const attempts = (run.attempts[ref] ?? 0) + 1
        run.attempts[ref] = attempts
        const paused = attempts >= config.maxAttempts
        run.status = paused ? 'paused' : 'running'
        run.failed = `tickets.py mark 失败：${marked.error ?? JSON.stringify(marked.data)}`
        writeRun(task.path, run, { event: 'mark-failed', ticket: ref, attempts, reason: run.failed })
        if (paused) {
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        }
        return [
          `工作已校验通过并已归档提交，但 tickets.py mark 失败（第 ${attempts}/${config.maxAttempts} 次）：${marked.error ?? JSON.stringify(marked.data)}`,
          paused ? '已暂停：修好工单树后 bmad_loop_start 会继续这个 run。' : '修好后再次 bmad_loop_checkpoint。',
        ].join('\n')
      }
      if (committed.committed === true) {
        const amended = await amendTicketCommit(task.path)
        if (!amended.ok) writeRun(task.path, run, { event: 'amend-failed', ticket: ref, reason: amended.error })
        else if (typeof amended.sha === 'string' && amended.sha.length > 0) committed.sha = amended.sha
      }
      const currentEpic = run.current.epic
      run.completed.push({ ref, title: run.current.title, at: new Date().toISOString(), summary: args.summary ?? null, verify: verifyOutputs, commit: committed.sha ?? null, review: reviewEvidence })
      delete run.failed
      run.deferred = []
      delete run.envPauses
      run.current = undefined
      writeRun(task.path, run, { event: 'ticket-done', ticket: ref, summary: args.summary ?? null, review: reviewEvidence, commit: committed.sha ?? null, verify: verifyOutputs })

      if (config.epicGate !== false && typeof currentEpic === 'string' && currentEpic.length > 0) {
        const status = await statusTickets(task.path, skillsRoot)
        if (status.ok === true && epicNeedsClosure(status.data, currentEpic)) {
          const folder = status.data.folder
          const retrospective = join(task.path, '_bmad-output', folder, 'tickets', currentEpic, `${currentEpic}-retrospective.md`)
          run.status = 'awaiting-operator'
          run.awaitingKind = 'epic'
          run.epicPending = currentEpic
          writeRun(task.path, run, { event: 'awaiting-epic', ticket: ref, epic: currentEpic })
          await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [
            `ticket ${ref} 已完成；epic ${currentEpic} 的票全部结束，已暂停在 epic 边界。`,
            `先跑 bmad-retrospective，产出 ${relative(task.path, retrospective)}；`,
            '然后用 bmad_loop_start({ approveEpic: true }) 继续。',
            runSummary(run),
          ].join('\n')
        }
      }

      if (run.completed.length >= run.maxTickets) {
        const left = await pickTicket(task)
        if (left.empty === true && left.blocked !== true && left.refine !== true) {
          run.status = 'done'
          run.finishedAt = new Date().toISOString()
          writeRun(task.path, run, { event: 'run-done', reason: 'max-tickets' })
          await patchTask(task.id, { status: 'done', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [`本轮达到 ticket 上限（${run.maxTickets}），没有剩余票，已收尾。`, runSummary(run)].join('\n')
        }
        run.status = 'paused'
        run.failed = left.empty ? left.reason : `本轮达到上限（${run.maxTickets}），还有可开工的票，下次继续。`
        writeRun(task.path, run, { event: 'paused', reason: run.failed })
        await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          `本轮达到 ticket 上限（${run.maxTickets}），已暂停。`,
          run.failed,
          runSummary(run),
        ].join('\n')
      }

      const picked = await pickTicket(task)
      if (picked.failed === true) {
        run.status = 'paused'
        run.failed = picked.error
        writeRun(task.path, run, { event: 'pick-failed', ticket: ref, reason: picked.error })
        await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          `ticket ${ref} 已完成并通过校验。`,
          `但读取下一张票失败：${picked.error}`,
          '已暂停（不结束本轮，也不标项目完成）。修复后 bmad_loop_start 会继续这个 run。',
          runSummary(run),
        ].join('\n')
      }
      if (picked.empty === true) {
        if (picked.blocked === true) {
          run.status = 'paused'
          run.failed = picked.reason
          writeRun(task.path, run, { event: 'blocked', ticket: ref, reason: picked.reason })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [
            `ticket ${ref} 已完成并通过校验。`,
            picked.reason,
            '已暂停（还有被阻塞的票，不把项目标成完成）。',
            runSummary(run),
          ].join('\n')
        }
        if (picked.refine === true) {
          run.status = 'paused'
          run.failed = picked.reason
          writeRun(task.path, run, { event: 'waiting-refine', ticket: ref, reason: picked.reason })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [
            `ticket ${ref} 已完成并通过校验。`,
            picked.reason,
            '已暂停；细化后 bmad_loop_start 会继续这个 run。',
            runSummary(run),
          ].join('\n')
        }
        run.status = 'done'
        run.finishedAt = new Date().toISOString()
        writeRun(task.path, run, { event: 'run-done', reason: 'no-next-ticket' })
        await patchTask(task.id, { status: 'done', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          `ticket ${ref} 已完成并通过校验。`,
          picked.reason,
          runSummary(run),
        ].join('\n')
      }
      run.current = nextTicketState(await gitState(task.path), picked.ticket.ref, picked.ticket.title, picked.ticket.epic)
      const nextKind = approvalKind(picked.ticket)
      if (nextKind !== null) {
        run.status = 'awaiting-operator'
        run.awaitingKind = nextKind
        writeRun(task.path, run, { event: nextKind === 'hitl' ? 'awaiting-hitl' : 'awaiting-plan', ticket: picked.ticket.ref })
        await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          `ticket ${ref} 已完成并通过校验。`,
          nextKind === 'hitl'
            ? `下一张 ${picked.ticket.ref} 是 HITL，必须由人完成，loop 不会派发。`
            : `下一张 ${picked.ticket.ref} 需要计划确认，已暂停。检查 plan 后用 bmad_loop_start({ approvePlan: true }) 继续。`,
          runSummary(run),
        ].join('\n')
      }
      writeRun(task.path, run, { event: 'ticket-start', ticket: picked.ticket.ref })
      return [
        `ticket ${ref} 已完成并通过校验。`,
        '',
        renderDelegation(task, run, picked.ticket, { worker: config.worker, review: config.review, skillsDir }),
        ...(config.review === 'required' ? ['', '实现后先跑 bmad-code-review（quick），把结论写到 docs/reviews/<ref>-review.md，checkpoint 传 reviewFile。'] : []),
        '',
        '---',
        runSummary(run),
      ].join('\n')
      } finally { release() }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_loop_state',
    description: 'Read the DSH loop run for one project: status, completed tickets, current ticket, attempts.',
    parameters: { taskId: { type: 'string', required: true, description: 'Task id returned by bmad_task_init.' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      const run = readRun(task.path)
      if (run === undefined) return '该项目还没有 DSH loop 运行记录。'
      const listing = await nextTickets(task.path, skillsRoot)
      return [
        runSummary(run),
        ...(listing.ok
          ? [`可开工：${listing.ready.length} · 进行中：${listing.inProgress.length} · 待细化：${listing.refine.length} · 阻塞：${listing.blocked.length}`]
          : [`ticket 树读取失败：${listing.error}`]),
        ...(run.completed.length > 0 ? ['', '已完成：', ...run.completed.map((item) => `- ${item.ref}${item.title ? ` — ${item.title}` : ''}`)] : []),
      ].join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_loop_stop',
    description: 'Stop the DSH loop run for a project without marking the current ticket.',
    parameters: {
      taskId: { type: 'string', required: true, description: 'Task id returned by bmad_task_init.' },
      reason: { type: 'string', description: 'Why the run is stopped.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      const archived = archivedProblem(task)
      if (archived !== undefined) return archived
      const release = acquireProject(task.path)
      if (release === undefined) return '该项目已有一次 loop 切换在进行，请稍后再试。'
      try {
        const run = readRun(task.path)
        if (run === undefined) return '没有可停止的 loop。'
        if (run.status === 'done' || run.status === 'stopped') return `该 run 已 ${run.status}，无需停止。`
        const stoppedRef = run.current?.ref ?? null
        run.status = 'stopped'
        run.finishedAt = new Date().toISOString()
        run.current = undefined
        writeRun(task.path, run, { event: 'stopped', ticket: stoppedRef, reason: args.reason ?? null })
        if (task.status !== 'done') await patchTask(task.id, { status: 'stopped' })
        return `已停止${stoppedRef ? `（ticket ${stoppedRef} 未标记）` : ''}。\n${runSummary(run)}`
      } finally { release() }
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_project_overview',
    description: 'Summarize every task project with its BMAD ticket progress and bmad-loop state. Use it for a daily digest or when the user asks "进度怎么样".',
    parameters: {
      taskId: { type: 'string', description: 'Optional single task id; omit for every active project.' },
      limited: { type: 'boolean', description: 'When true, print one line per project instead of a detail block.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const all = await listTasks()
      const selected = args.taskId === undefined
        ? all.filter((task) => task.status !== 'archived').slice(0, 20)
        : all.filter((task) => task.id === args.taskId)
      if (selected.length === 0) return '还没有任务项目。'
      const lines = []
      for (const task of selected) {
        const progress = await projectProgress(task.path, { skillsRoot })
        const run = readRun(task.path)
        if (args.limited === true) {
          const bar = progress.planned ? `${progress.done}/${progress.total} (${progress.percent}%)` : '未规划'
          lines.push(`- ${task.title} [${task.status}] ${bar}${run ? ` · loop ${run.completed.length}/${run.maxTickets}` : ''}`)
          continue
        }
        lines.push(
          `## ${task.title}`,
          `- 任务：${task.id} · ${task.status} · ${task.mode} 模式`,
          `- 项目：${task.path}`,
          progress.planned
            ? `- 进度：${progress.done}/${progress.total}（${progress.percent}%）· 进行中 ${progress.inProgress} · 待评审 ${progress.review} · 待办 ${progress.backlog + progress.ready}`
            : `- 进度：${progress.reason}`,
          run ? `- loop：${run.status} · ${run.completed.length}/${run.maxTickets}${run.current ? ` · 当前 ${run.current.ref}` : ''}` : '- loop：未启动',
          task.summary ? `- 结论：${task.summary}` : '',
          '',
        )
      }
      return lines.filter((line, index) => line !== '' || index === lines.length - 1).join('\n').trim()
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_task_archive',
    description: 'Hide a task from the BMAD panel without deleting its files (cleanup for test or abandoned projects).',
    parameters: { taskId: { type: 'string', required: true, description: 'Task id returned by bmad_task_init.' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      const run = readRun(task.path)
      if (run?.status === 'running') throw new ToolArgsError(['loop 还在运行，先 bmad_loop_stop 再归档。'])
      const updated = await patchTask(args.taskId, { status: 'archived', previousStatus: task.status })
      if (updated === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      return `任务 ${updated.id} 已归档，面板不再显示；项目文件仍在 ${updated.path}。`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_task_unarchive',
    description: 'Restore an archived task to the status it had before archiving.',
    parameters: { taskId: { type: 'string', required: true, description: 'Task id returned by bmad_task_init.' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      if (task.status !== 'archived') return '该任务没有归档。'
      const restored = await patchTask(task.id, { status: task.previousStatus ?? 'created' })
      return `任务 ${restored.id} 已恢复为 ${restored.status}。`
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_task_finish',
    description: 'Close a task: record the delivery summary and mark the project done.',
    parameters: {
      taskId: { type: 'string', required: true, description: 'Task id returned by bmad_task_init.' },
      summary: { type: 'string', required: true, description: 'What was delivered, how it was verified, and what remains.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const current = await getTask(args.taskId)
      if (current === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      const archived = archivedProblem(current)
      if (archived !== undefined) return archived
      const run = readRun(current.path)
      if (run?.status === 'running') throw new ToolArgsError(['loop 还在运行，先 bmad_loop_stop 再标记完成。'])
      const left = await pickTicket(current)
      if (left.ticket !== undefined) throw new ToolArgsError([`还有可开工的 ticket ${left.ticket.ref}，先用 loop 做完或明确说明后再收尾。`])
      if (left.empty === true && (left.blocked === true || left.refine === true)) {
        throw new ToolArgsError([`${left.reason} 先处理这些票，或显式说明后再收尾。`])
      }
      const updated = await patchTask(args.taskId, { status: 'done', summary: args.summary })
      if (updated === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      let note
      try {
        const wrote = await updateTaskFile(updated.path, { status: 'done', summary: args.summary })
        note = wrote ? 'TASK.md 已同步状态与结果。' : '未找到 TASK.md，只更新了任务记录。'
      } catch (error) {
        note = `TASK.md 同步失败（任务记录已更新）：${error.message}`
      }
      return `任务 ${updated.id} 已标记完成。\n${note}\n${describeTask(updated)}`
    },
  }))
}














