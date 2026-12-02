/**
 * BMAD task orchestrator — one local project per remote task.
 *
 * Tools let an agent turn an incoming request into a scaffolded project
 * (`_bmad/` installed), then drive it with the BMAD skills or with bmad-loop.
 */
import { randomUUID } from 'node:crypto'
import { basename, dirname, join, isAbsolute, normalize, relative } from 'node:path'
import { homedir } from 'node:os'
import { existsSync, readFileSync } from 'node:fs'
import { defineTool, ToolArgsError } from '@deepseek-ai/dsh-tools'
import { getTask, listTasks, patchTask, putTask } from './lib/store.js'
import { adoptProject, isInside, repositoryProblem, samePath, scaffoldProject, slugify, projectEntries, commitBaseline, workspaceProblem, writeBuildAutoOverride } from './lib/scaffold.js'
import { updateTaskFile } from './lib/taskfile.js'
import { environment } from './lib/loop.js'
import { firstLine, projectProgress } from './lib/progress.js'
import {
  acquireProject, activeInitiative, amendTicketCommit, bmadVersion, commitBoardChange, commitPath, commitRetrospective, commitTicket, commitWip, epicNeedsClosure, epicRows, epicStatus, onlyPlanningOutput, escalationAdvice, pathDirty, needsPlanningLeg, openTickets, planStatusOf, retargetCommits, unresolvedRunResult, preserveAndRollback, findTicket, harvestDeferred, initiativeProblem, lensesProblem, planStatusProblem, readPlanFields, reviewDecision, skillBlockedReason, statusTickets, evidenceProblems, gitState, isEnvFault, markTicket, approvalKind, nextTickets, resumeEmptyAction, nextTicketState, pickOutcome, readRun,
  renderDelegation, resumeTicketProblem, reviewDepthProblem, reviewMode, runStateProblem, runVerify, startBlockedBy, startDecision, startDirtyProblem, writeRun,
} from './lib/dshloop.js'
import { registerOverview } from './lib/server.js'
import { anySubagentRunning, claimDecision, ownerLiveness, runOwner } from './lib/lease.js'
import { handBackReport } from './lib/handback.js'
import { approvedMessage, expiredMessage, gateContext, gateDecision, gateQuestion, heldMessage, BMAD_MODE_RULES, loopConsentMessage, loopConsentQuestion, retrospectivePath, retrospectiveVerdict } from './lib/gate.js'
import { detectVerifyCommands, verifyCommandLines, verifySnapshot, verifyTampered } from './lib/verify.js'
import { resolveSkillsRoot } from './lib/paths.js'
import { BUNDLED_SKILLS_DIR, registerBundledSkills } from './lib/bundled-skills.js'

export const name = 'bmad-orchestrator'
export const inject = ['tools']

const MODES = ['bmad', 'loop']

/** An approval card closes this long before its tool times out, so the tool can still return the text gate. */
const GATE_TIMEOUT_MARGIN_MS = 60_000
const GATE_MIN_WAIT_MS = 60_000

const finishHint = (task) => [
  '下一步：用 bmad_task_finish 收尾，summary 写交付了什么、怎么验证的、还剩什么（含回顾里的遗留项）；',
  task.adopted === true ? '工具会把它记进任务记录（接入的仓库里不写 TASK.md）。' : '工具会写进 TASK.md 并单独提交。',
].join('')
// A refined plan_checkpoint ticket is approved on its story file before dispatch.
const storyWait = (ref) => `下一张 ticket ${ref} 设了 plan_checkpoint，开工前要用户批准它的 story 文件，run 已暂停。用户批准后用 bmad_loop_start({ approvePlan: true }) 继续。`
// BMAD's unattended guide: a hitl row is skipped and said, never passed over silently.
const skippedRefs = (picked) => (Array.isArray(picked?.skipped) ? picked.skipped.map((ticket) => ticket.ref) : [])
const skippedNote = (picked) => (skippedRefs(picked).length > 0
  ? [`已跳过 HITL ticket ${skippedRefs(picked).join('、')}：它要人来做，loop 不派发，先做后面的。请告诉用户这张还在等人处理。`]
  : [])
const skippedEvent = (picked) => (skippedRefs(picked).length > 0 ? { skippedHitl: skippedRefs(picked) } : {})

/** Guardrail, not a mandate: BMAD is opt-in equipment, and most messages do not need it. */
const INTAKE_POLICY = [
  '[BMAD is optional]',
  'By default, finish the request in the conversation: questions, research, small edits and bug fixes never get a new project.',
  'Use BMAD (bmad_task_init) only when the user explicitly asks for it (e.g. "用 BMAD", "建个项目", "走流程") or the request is clearly a multi-step standalone deliverable (a new app or tool, work spanning several conversations).',
  'When the user refers to a project that already exists (by name, or "继续做 X", "给 X 加个…"), find it with bmad_task_list, read it with bmad_task_get and continue there; never create a second project for it. New work for it goes to bmad-agent-po, which adds it to that project\'s ticket tree.',
  'A repository the user already has that is not in bmad_task_list is brought under BMAD in place with bmad_task_adopt when the user asks for BMAD on it (e.g. "把 D:\\code\\shop 接进 BMAD"); never copy it into a new project. Without such a request, work in it as usual.',
  'When unsure, ask once in the user\'s language whether to create a standalone BMAD project; do not keep pushing.',
  'Inside a project: bmad-agent-po splits the work into tickets. A project has a mode. In bmad mode (the default) the user is present and decides each step: tell them the tickets and stop until they say to start; then run bmad-build in this session, one ticket at a time, so the user approves its plan and sees its result. Never hand a whole ticket to a subagent in bmad mode: a subagent cannot ask the user, which makes the build unattended (bmad-build launching its own implementation and review subagents is fine). In loop mode the user asked for an unattended run: bmad_loop_start + bmad_loop_checkpoint build every ticket, each in a subagent, and the parent session keeps only summaries. bmad_loop_start on a bmad-mode project asks the user first; never answer for them.',
].join('\n')

function resolveConfig(config) {
  const rawRoot = typeof config?.projectsRoot === 'string' ? config.projectsRoot.trim() : ''
  const projectsRoot = rawRoot.length > 0
    ? (isAbsolute(rawRoot) ? normalize(rawRoot) : normalize(join(homedir(), rawRoot)))
    : join(homedir(), 'dsh-projects')
  const defaultMode = MODES.includes(config?.defaultMode) ? config.defaultMode : 'bmad'
  const verifyCommands = verifyCommandLines(config?.verifyCommands)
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
    review: reviewMode(config?.review),
    maxReviewCycles: positive(config?.maxReviewCycles, 2),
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
    ...(task.adopted === true ? ['source: adopted repository (no TASK.md)'] : []),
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
  const delegate = (task, run, row, extra = {}) => renderDelegation(task, run, row, {
    worker: config.worker,
    skillsDir,
    planOnly: run.current?.planningLeg === true,
    ...extra,
  })

  /**
   * Leave the tree the way bmad-build-auto needs it before a retry: a finished
   * plan back at `in-progress` (so the skill resumes implementing instead of
   * starting a review pass) and no uncommitted leftovers (it HALTs on a dirty tree).
   */
  async function prepareRetry(task, ref, found, attempt) {
    let rearmed = false
    if (found?.ok === true && typeof found.plan === 'string' && existsSync(found.plan) && planStatusProblem(found) === undefined) {
      const marked = await markTicket(task.path, skillsRoot, ref, 'in-progress')
      if (!marked.ok) return { ok: false, error: `plan 改回 in-progress 失败：${marked.error ?? JSON.stringify(marked.data)}` }
      rearmed = true
    }
    const wip = await commitWip(task.path, ref, `attempt ${attempt}`)
    if (!wip.ok) return { ok: false, error: wip.error }
    return { ok: true, rearmed, wip: wip.committed === true }
  }
  registerBundledSkills(ctx)
  ctx.logger?.info?.(`bmad-orchestrator: projects root ${config.projectsRoot}`)

  // Optional browser surface: the CLI profile has no web server and must keep working.
  let agentStatusOf = () => 'unknown'
  ctx.inject(['agents'], (sub) => {
    agentStatusOf = (id) => {
      try {
        const agent = sub.agents.get(id)
        return agent === undefined || agent === null ? 'gone' : (agent.status ?? 'unknown')
      } catch {
        return 'unknown'
      }
    }
    return () => { agentStatusOf = () => 'unknown' }
  })

  /** Subagents under a session as DSH lists them; undefined when DSH cannot list them. */
  async function listSubagentsOf(sessionId) {
    const service = ctx.get?.('subagents')
    if (typeof service?.listDescendants !== 'function') return undefined
    try {
      return await service.listDescendants(sessionId)
    } catch {
      return undefined
    }
  }

  async function livenessOf(sessionId) {
    return ownerLiveness({ status: agentStatusOf(sessionId), subagentRunning: anySubagentRunning(await listSubagentsOf(sessionId)) })
  }

  /**
   * Claim the run for the calling session (see lib/lease.js). Call it holding
   * the project lock, on the run just read inside that lock. A takeover is
   * written at once; staying the owner is written with the caller's next change.
   * @returns `{ ok: true, takenOver?: string }` or `{ ok: false, message }`
   */
  async function claimRun(task, run, exec, { force = false } = {}) {
    const caller = exec.agent?.id
    const owner = runOwner(run, task)
    const liveness = typeof caller === 'string' && owner !== undefined && owner !== caller ? await livenessOf(owner) : undefined
    const decision = claimDecision({ owner, caller, liveness, force })
    if (decision.action === 'refuse') return { ok: false, message: elsewhereMessage(run, decision.liveness) }
    if (typeof caller !== 'string') return { ok: true }
    run.owner = caller
    if (decision.action === 'own') return { ok: true }
    if (run.status === 'running' && run.current !== undefined) run.current.takenOver = true
    writeRun(task.path, run, { event: 'takeover', from: owner, to: caller, ticket: run.current?.ref ?? null })
    await patchTask(task.id, { sessionId: caller })
    return { ok: true, takenOver: owner }
  }

  /** A run that is still somebody's to drive: anything but finished. */
  function runIsLive(run) {
    return run?.status === 'running' || run?.status === 'paused' || run?.status === 'awaiting-operator'
  }

  /** Liveness of the run's owner when it is another session that has not stopped, else undefined. */
  async function foreignDriver(task, run, exec) {
    const caller = exec.agent?.id
    const owner = runOwner(run, task)
    if (typeof caller !== 'string' || owner === undefined || owner === caller) return undefined
    const liveness = await livenessOf(owner)
    return liveness === 'stopped' ? undefined : liveness
  }

  function elsewhereMessage(run, liveness) {
    const what = run.current?.ref ? `ticket ${run.current.ref}（run ${run.id}）` : `run ${run.id}`
    if (liveness === 'unknown') {
      return `${what} 是另一个会话在驱动，这个 DSH 看不出那个会话是否还在运行。两个会话同时驱动会同时改同一个工作区，所以默认不接手。请用户确认：那个会话已经停了，就带 takeover: true 再 bmad_loop_start 接手；否则回到那个会话继续。`
    }
    return `${what} 正在另一个会话里做，那个会话（或它的 subagent）还在运行。不要在这里开始、批准或收尾，两个 agent 会同时改同一个工作区；去侧栏 BMAD 看板点「打开会话」回到那个会话，或等它停下再在这里继续。`
  }
  ctx.inject(['webServer'], (web) => {
    const stop = registerOverview(web.webServer, {
      projectsRoot: config.projectsRoot,
      skillsRoot,
      getAgentStatus: (id) => agentStatusOf(id),
      listSubagents: listSubagentsOf,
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
      mode: { type: 'string', enum: MODES, description: 'Who builds: bmad (default) = the user is present and tickets are built one at a time with bmad-build; loop = the user asked for an unattended run ("用 loop 模式", "无人值守", "跑完再叫我"). Pick loop only when the user said so.' },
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
        '下一步：用 working_directory 进入该目录，先读 TASK.md；需要拆解时调用 bmad-agent-po。',
        ...(mode === 'loop'
          ? [`这个项目是 loop 模式（用户要无人值守）：ticket 拆好后调用 bmad_loop_start({ taskId: "${id}" })。`]
          : [
            '这个项目是 bmad 模式：用户在场，每一步由用户决定。',
            ...BMAD_MODE_RULES.map((rule) => `- ${rule}`),
            `- 用户想无人值守地跑完时调用 bmad_loop_start({ taskId: "${id}" })：它会先请用户确认，同意后项目转为 loop 模式。`,
          ]),
      ].join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_task_adopt',
    description: 'Bring a git repository the user already has under BMAD, in place: install `_bmad/` there with BMAD\'s own setup (an existing one is repaired or left as it is) and register it as a task project, so the panel, tickets and loop work on it. Copies, moves and rewrites none of the user\'s files. Only when the user asks to use BMAD on that repository.',
    parameters: {
      path: { type: 'string', required: true, description: 'Absolute path of the repository root (the folder that holds .git).' },
      name: { type: 'string', description: 'Project name shown in the panel; defaults to the folder name.' },
      brief: { type: 'string', description: 'What the user wants to do in this repository, verbatim, when they said it.' },
      mode: { type: 'string', enum: MODES, description: 'bmad (interactive, default) or loop (unattended).' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    timeoutMs: 300_000,
    async execute(args, exec) {
      const raw = String(args.path ?? '').trim()
      if (raw.length === 0 || !isAbsolute(raw)) throw new ToolArgsError(['path 要写仓库根目录的绝对路径。'])
      const dir = normalize(raw).replace(/(?<=[^\\/:])[\\/]+$/, '')
      const env = await environment()
      if (!env.uv) throw new ToolArgsError(['未找到 uv：BMAD 的 setup 需要 uv（带 Python）。先安装 uv 再重试。'])
      if (!env.git) throw new ToolArgsError(['未找到 git。'])
      // One adoption per repository at a time, so two sessions cannot register it twice.
      const release = acquireProject(dir)
      if (release === undefined) return '这个仓库正在被接入，请稍后再试。'
      try {
        return await adoptOnce(dir, args, exec)
      } finally {
        release()
      }
    },
  }))

  async function adoptOnce(dir, args, exec) {
      const tasks = await listTasks()
      const known = tasks.find((task) => samePath(task.path, dir))
      if (known !== undefined) {
        return [
          `这个仓库已经接入过：任务 ${known.id}「${known.name ?? known.title}」，状态 ${known.status}。没有再登记一次。`,
          known.status === 'archived' ? '它已归档：要继续用就先 bmad_task_unarchive。' : `接着做：bmad_task_get({ taskId: "${known.id}" })。`,
        ].join('\n')
      }
      if (samePath(dir, config.projectsRoot)) return `${dir} 是放 BMAD 项目的根目录，不是一个项目；请指定具体的仓库。`
      const nested = tasks.find((task) => isInside(dir, task.path) || isInside(task.path, dir))
      if (nested !== undefined) {
        return `${dir} 和已有项目「${nested.name ?? nested.title}」（${nested.path}）是嵌套关系；两个项目共用一个工作区会互相干扰，没有接入。`
      }
      exec.signal?.throwIfAborted?.()
      const problem = await repositoryProblem(dir)
      if (problem !== undefined) return problem
      const adopted = await adoptProject({ dir, bmadSkillPath: config.bmadSkillPath })
      if (!adopted.ok) return `没有接入：${adopted.error}`

      const name = String(args.name ?? '').trim() || basename(dir)
      const brief = String(args.brief ?? '').trim()
      const createdAt = new Date().toISOString()
      const mode = MODES.includes(args.mode) ? args.mode : config.defaultMode
      const record = {
        id: taskId(),
        title: name,
        name,
        brief,
        slug: basename(dir),
        path: dir,
        mode,
        status: 'created',
        adopted: true,
        createdAt,
        updatedAt: createdAt,
        sessionId: exec.agent?.id ?? null,
        warnings: [],
        bmadInstalled: existsSync(join(dir, '_bmad')),
      }
      await putTask(record)

      const { committed } = adopted
      const install = {
        created: '已用 BMAD 自己的 setup 装好 `_bmad/`',
        repaired: '仓库里原有的 `_bmad/` 不完整或不是最新，已用 BMAD 的 setup 补齐（`custom/` 里的定制没动）',
        current: '仓库里已经有完整的 `_bmad/`，沿用',
      }[adopted.status] ?? '已用 BMAD 自己的 setup 装好 `_bmad/`'
      let commitLine
      if (committed.committed) commitLine = `${install}，单独提交为 ${committed.commit ?? '一个新 commit'}（只含 \`_bmad/\`，你自己的改动没动）。`
      else if (committed.ignored) commitLine = `${install}；git 的忽略规则把它排除了（${committed.ignored === true ? '忽略规则' : committed.ignored}），所以没有提交。BMAD 希望 \`_bmad/\` 进仓库，团队成员才能用同一套配置。`
      else commitLine = `${install}。`
      const git = await gitState(dir)
      const ownAgents = existsSync(join(dir, 'AGENTS.md')) && readFileSync(join(dir, 'AGENTS.md'), 'utf8').includes('<!-- bmad:context -->')
      return [
        `已接入「${name}」（任务 ${record.id}），仓库原地使用，没有复制或移动文件。`,
        `项目目录：${dir}`,
        commitLine,
        ...(adopted.overrideWritten ? ['另外加了 `_bmad/custom/bmad-build-auto.toml`（review = "auto"），按改动大小决定评审深度。'] : []),
        ...(git?.dirty ? ['工作区里还有未提交的改动：bmad 模式不受影响；loop 开跑前要先提交或 `git stash` 收起来（loop 从干净的工作区开始，跑的时候这个分支归它用）。'] : []),
        '',
        '下一步：用 working_directory 进入该目录，然后：',
        ...(ownAgents ? [] : ['- 建议先用 `bmad-project-context`，让 agent 读懂这个仓库的约定（构建、测试、目录规矩）；它会先给用户看，确认后才写 `AGENTS.md`。']),
        '- 要做的事交给 `bmad-agent-po`（Sofia）拆成 ticket，她会先读相关代码再拆；只是一处符合现有写法的小改，直接 `bmad-build`。',
        mode === 'loop'
          ? `- 这个项目是 loop 模式（用户要无人值守）：有了 ticket 树就 bmad_loop_start({ taskId: "${record.id}" })。`
          : [
            '- 这个项目是 bmad 模式：用户在场，每一步由用户决定。',
            ...BMAD_MODE_RULES.map((rule) => `  - ${rule}`),
            `  - 用户想无人值守地跑完时调用 bmad_loop_start({ taskId: "${record.id}" })，它会先请用户确认。`,
          ].join('\n'),
      ].join('\n')
  }

  ctx.tools.register(defineTool({
    name: 'bmad_task_list',
    description: 'List the BMAD task projects, newest first, with their panel name, status and path. Use it to find an existing project the user names before working on it.',
    parameters: {
      status: { type: 'string', description: 'Optional status filter: created, running, done, archived.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args) {
      const tasks = await listTasks()
      const filtered = args.status === undefined ? tasks : tasks.filter((task) => task.status === args.status)
      if (filtered.length === 0) return '没有符合条件的任务。'
      return filtered.map((task) => {
        const name = task.name ?? task.title
        const subtitle = name === task.title ? '' : `（${task.title}）`
        return `- ${task.id} [${task.status}/${task.mode}] ${name}${subtitle}${task.adopted === true ? ' · 接入的仓库' : ''}\n  ${task.path}`
      }).join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_task_get',
    description: 'Read one task project: its record, contents, ticket progress, loop state, and how to continue it from this session.',
    parameters: { taskId: { type: 'string', required: true, description: 'Task id from bmad_task_init, or found by project name with bmad_task_list.' } },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      const entries = await projectEntries(task.path)
      const env = await environment()
      const progress = await projectProgress(task.path, { skillsRoot })
      const run = readRun(task.path)
      const live = runIsLive(run)
      let next
      let driver
      if (task.status === 'archived') next = '- 项目已归档：先 bmad_task_unarchive。'
      else if (live && (driver = await foreignDriver(task, run, exec)) !== undefined) next = `- ${elsewhereMessage(run, driver)}`
      else if (live) next = '- 有一个没结束的 run：bmad_loop_start 会接着跑，并说明它在等什么。'
      else if (task.mode === 'loop') next = '- 新需求交给 bmad-agent-po 加进这个项目的 ticket 树；这个项目是 loop 模式，可开工的 ticket 用 bmad_loop_start 让 loop 做。'
      else {
        next = [
          '- 新需求交给 bmad-agent-po 加进这个项目的 ticket 树。',
          '- 这个项目是 bmad 模式：用户在场，每一步由用户决定。',
          ...BMAD_MODE_RULES.map((rule) => `  - ${rule}`),
          '  - 用户想无人值守地跑完时调用 bmad_loop_start，它会先请用户确认。',
        ].join('\n')
      }
      return [
        describeTask(task),
        '',
        `项目内容：${entries.length > 0 ? entries.join(', ') : '（空）'}`,
        `BMAD 技能版本：${bmadVersion(skillsRoot) ?? '未知'}；项目里 ${existsSync(join(task.path, '_bmad')) ? '已有' : '没有'} _bmad/`,
        `环境：${Object.entries(env).map(([key, ok]) => `${key}=${ok ? 'ok' : 'missing'}`).join(' ')}`,
        progress.planned
          ? `进度：已完成 ${progress.done}/${progress.total} 张 ticket · 进行中 ${progress.inProgress} · 待评审 ${progress.review} · 待办 ${progress.backlog + progress.ready}`
          : `进度：${progress.reason}`,
        run === undefined ? 'loop：未启动' : `loop：${run.status}${run.current ? ` · 当前 ticket ${run.current.ref}` : ''}`,
        '',
        task.adopted === true
          ? '在这个会话里接着做：用 working_directory 进入仓库目录，先读 AGENTS.md（有的话）和 README。'
          : '在这个会话里接着做：用 working_directory 进入项目目录，先读 TASK.md 和 AGENTS.md。',
        next,
      ].join('\n')
    },
  }))

  ctx.tools.register(defineTool({
    name: 'bmad_task_rename',
    description: 'Rename the project shown in the panel. The original brief-derived title stays as the subtitle.',
    parameters: {
      taskId: { type: 'string', required: true, description: 'Task id from bmad_task_init, or found by project name with bmad_task_list.' },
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

  function ticketState(task, git, ticket) {
    const state = nextTicketState(git, ticket.ref, ticket.title, ticket.epic, ticket.risk)
    if (config.verifyCommands.length === 0 && config.autoVerify) state.verify = verifySnapshot(task.path)
    if (needsPlanningLeg(ticket)) state.planningLeg = true
    if (ticket.done_checkpoint === true) state.doneCheckpoint = true
    return state
  }

  function archivedProblem(task) {
    return task.status === 'archived' ? '任务已归档，取消归档后再操作。' : undefined
  }

  async function pickTicket(task) {
    const listing = await nextTickets(task.path, skillsRoot)
    const outcome = pickOutcome(listing)
    if (outcome.kind === 'conflict') {
      const refs = outcome.tickets.map((ticket) => ticket.ref).join('、')
      return { failed: true, error: `另有 ticket 处于 in-progress/review：${refs}。先确认归属（bmad_loop_state），不要直接接管。` }
    }
    if (outcome.kind === 'ticket') return { ticket: outcome.ticket, ...(outcome.skipped !== undefined ? { skipped: outcome.skipped } : {}) }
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
      `进度：已完成 ${done} 张 ticket（本轮上限 ${total}）`,
      ...(run.current ? [`当前：${run.current.ref}${run.current.title ? ` — ${run.current.title}` : ''}`] : []),
      ...(run.failed ? [`失败：${run.failed}`] : []),
      ...(Array.isArray(run.deferred) && run.deferred.length > 0 ? [`已跳过（deferred）：${run.deferred.map((item) => item.ref).join(', ')}`] : []),
      ...(run.status === 'paused' || run.status === 'awaiting-operator'
        ? ['下一步由用户决定：把上面的原因和处理办法原样告诉用户。不要自己改 plan 状态、改 ticket、代为批准，或换办法绕过。']
        : []),
    ].join('\n')
  }

  async function handBack(task, run) {
    const status = await statusTickets(task.path, skillsRoot)
    return handBackReport(run, status.ok === true ? status.data : undefined)
  }

  // Gates ask through DSH's question service when it is loaded: an approval card
  // on the desktop, a card in Feishu. Without it the text gate stands.
  let userQuestions
  ctx.inject(['userQuestions'], (sub) => {
    userQuestions = sub.userQuestions
    return () => { userQuestions = undefined }
  })

  async function askGate(taskId, exec, deadline) {
    if (userQuestions === undefined || exec?.agent === undefined) return undefined
    const task = await getTask(taskId)
    if (task === undefined) return undefined
    const run = readRun(task.path)
    if (run?.status !== 'awaiting-operator') return undefined
    // The card is the owner's to ask: a session refused the run must not put a second one up.
    const owner = runOwner(run, task)
    if (owner !== undefined && owner !== exec.agent.id) return undefined
    const ref = run.awaitingKind === 'plan' ? run.current?.ref : undefined
    const found = typeof ref === 'string' ? await findTicket(task.path, skillsRoot, ref) : undefined
    const gate = gateQuestion(run, gateContext(run, {
      planPath: found?.ok === true ? found.plan : undefined,
      storyPath: found?.ok === true ? found.story_file ?? undefined : undefined,
    }))
    if (gate === null) return undefined
    return askCard(gate, exec, deadline)
  }

  /**
   * Put one card up and wait for the person, at most until `deadline`.
   * Returns the decision, `{ expired }` when nobody answered in time, or
   * undefined when no card could be shown (no question service, no answerer,
   * too little time left), in which case the caller's text gate stands.
   */
  async function askCard(gate, exec, deadline) {
    if (userQuestions === undefined || exec?.agent === undefined) return undefined
    const wait = deadline - Date.now()
    if (!(wait >= GATE_MIN_WAIT_MS)) return undefined
    const expiry = new AbortController()
    const timer = setTimeout(() => expiry.abort(), wait)
    const signal = exec.signal instanceof AbortSignal ? AbortSignal.any([exec.signal, expiry.signal]) : expiry.signal
    try {
      const answer = await userQuestions.ask({ agent: exec.agent, signal, questions: [gate.question] })
      return { gate, decision: gateDecision(answer, gate) }
    } catch (error) {
      if (expiry.signal.aborted && exec.signal?.aborted !== true) return { gate, expired: Math.round(wait / 60_000) }
      ctx.logger?.info?.(`bmad-orchestrator: gate card unavailable (${error?.code ?? error?.message ?? error})`)
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  // An epic boundary as bmad-loop runs it: the retrospective runs headless and
  // is committed, then the run waits until the user closes the epic through
  // bmad-agent-po. Only the epic file's own status releases it, so an epic that
  // later tickets name in `after` is really closed before they start.
  async function epicBoundary(task, run, exec) {
    const epic = run.epicPending
    const status = await statusTickets(task.path, skillsRoot)
    if (status.ok !== true) return { wait: `读不到工单树，没法确认 epic ${epic ?? '?'} 的状态：${status.error}` }
    const closed = epicStatus(status.data, epic)
    if (closed === undefined) {
      return { wait: `工单树里找不到 epic ${epic ?? '?'}（epic 文件被删了或改了名？）。修好工单树后再 bmad_loop_start；确定不要这个 epic 了就 bmad_loop_stop。` }
    }
    const retrospective = run.epicRetrospective ?? (typeof status.data.folder === 'string' ? retrospectivePath(task.path, status.data.folder, epic) : undefined)
    if (retrospective === undefined) return { wait: `定位不到 epic ${epic} 的目录，没法找回顾文件。检查 active_initiative 后再 bmad_loop_start。` }
    const open = closed !== 'done' && closed !== 'dropped'
    if (open && !existsSync(retrospective)) {
      return {
        wait: [
          `epic ${epic} 的 ticket 都做完了，还差回顾。`,
          `派一个 subagent 跑 bmad-retrospective -H ${retrospectiveTarget(task, status.data, epic, retrospective)}（无人值守模式，只写 ${relative(task.path, retrospective)}，不改任何状态），跑完再 bmad_loop_start。`,
        ].join('\n'),
      }
    }
    if (existsSync(retrospective)) {
      const retroCommit = await commitRetrospective(task.path, epic, retrospective)
      if (!retroCommit.ok) return { wait: `epic ${epic} 的回顾没能提交：${retroCommit.error}。修好后再 bmad_loop_start。` }
      if (retroCommit.committed) writeRun(task.path, run, { event: 'retrospective-committed', epic })
    }
    if (open) {
      const verdict = existsSync(retrospective) ? retrospectiveVerdict(readFileSync(retrospective, 'utf8')) : undefined
      await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
      return {
        wait: [
          `epic ${epic} 的回顾已提交，结论：${verdict ?? '没有写明'}。按 BMAD，epic 要用户确认才算完成，run 停在这里。`,
          `用 bmad-agent-po（Sofia）关闭 epic ${epic}：她会对照 epic 的 Requirements 和 Done when 做完成检查，把回顾结论和遗留项讲给用户，用户确认后标为 done（或决定放弃，标为 dropped）并提交。`,
          verdict === 'rejected' ? '回顾结论是 rejected：先和用户商量是补 ticket 再做，还是放弃这个 epic，不要直接标 done。' : undefined,
          '不要自己改 epic 状态，也不要替用户确认。关闭后再 bmad_loop_start，loop 会接着做下一张。',
        ].filter(Boolean).join('\n'),
      }
    }
    const epicDirty = await pathDirty(task.path, dirname(retrospective))
    if (epicDirty !== false) {
      const folder = relative(task.path, dirname(retrospective))
      return {
        wait: epicDirty === true
          ? `epic ${epic} 已标为 ${closed}，但改动还没提交。先把 ${folder} 的改动提交，再 bmad_loop_start。`
          : `epic ${epic} 已标为 ${closed}，但 git 读不出 ${folder} 是否已提交。检查仓库状态后再 bmad_loop_start。`,
      }
    }
    delete run.awaitingKind
    delete run.epicPending
    delete run.epicRetrospective
    delete run.current
    run.status = 'paused'
    writeRun(task.path, run, { event: 'epic-closed', epic, status: closed })
    return { note: `epic ${epic} 已${closed === 'done' ? '关闭（done）' : '放弃（dropped）'}，继续下一张。` }
  }

  /**
   * What to hand `bmad-retrospective -H`: an epic of an initiative by its slug;
   * a standalone epic by its folder, since the skill resolves a slug through the
   * initiative's epic list, which a standalone epic does not have.
   */
  function retrospectiveTarget(task, statusData, epic, retrospective) {
    const standalone = epicRows(statusData).find((row) => row.slug === epic)?.standalone === true
    return standalone && typeof retrospective === 'string' ? relative(task.path, dirname(retrospective)).replace(/\\/g, '/') : epic
  }

  /** The ticket tree, when `epic` has every ticket finished but is still open. */
  async function epicToClose(task, epic) {
    if (config.epicGate === false || typeof epic !== 'string' || epic.length === 0) return undefined
    const status = await statusTickets(task.path, skillsRoot)
    return status.ok === true && epicNeedsClosure(status.data, epic) ? status.data : undefined
  }

  // The retrospective lives in the epic's folder, named after it, as bmad-retrospective writes it.
  async function awaitEpic(task, run, epic, ref, statusData, exec) {
    const found = typeof ref === 'string' ? await findTicket(task.path, skillsRoot, ref) : undefined
    const epicFile = found?.ok === true ? found.epic_file : undefined
    if (typeof epicFile === 'string' && epicFile.length > 0) {
      run.epicRetrospective = join(dirname(epicFile), `${basename(dirname(epicFile))}-retrospective.md`)
    }
    const retrospective = run.epicRetrospective
      ?? (typeof statusData?.folder === 'string' ? retrospectivePath(task.path, statusData.folder, epic) : undefined)
    run.status = 'awaiting-operator'
    run.awaitingKind = 'epic'
    run.epicPending = epic
    writeRun(task.path, run, { event: 'awaiting-epic', ticket: ref ?? null, epic })
    await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
    return [
      `下一步：派一个 subagent 跑 bmad-retrospective -H ${retrospectiveTarget(task, statusData, epic, retrospective)}（无人值守模式，只写${retrospective ? ` ${relative(task.path, retrospective)}` : ' epic 目录里的回顾文件'}，不改任何状态），跑完再 bmad_loop_start。`,
      '之后 epic 要用户通过 bmad-agent-po（Sofia）确认关闭，loop 才会继续。',
    ]
  }

  /**
   * A project's mode says who decided how it is built. `loop` was the user's
   * choice. `bmad` means a person is present and tickets are built one at a
   * time, so running them unattended needs the user's word, given once:
   * consent turns the project to loop mode and is never asked again.
   *
   * Returns the text gate when the loop may not start, else undefined. A run
   * that is already live was released before; a board with nothing left to
   * build is left to the start itself, which says why. Asked outside the
   * project lock: a card may wait many minutes.
   */
  async function loopConsent(task, args, exec, deadline) {
    if (task.mode === 'loop' || runIsLive(readRun(task.path))) return undefined
    const board = await statusTickets(task.path, skillsRoot)
    const open = board.ok === true ? openTickets(board.data) : []
    if (open.length === 0) return undefined
    const gate = loopConsentQuestion(task, open)
    // Where a card can be shown the person answers it, whatever the caller passed:
    // `approveLoop` only stands in for the card where there is none.
    const outcome = await askCard(gate, exec, deadline)
    let via
    if (outcome?.decision?.approved === true) via = 'card'
    else if (outcome === undefined && args.approveLoop === true) via = 'parameter'
    if (via === undefined) return loopConsentMessage(gate, open, task.id, outcome)
    await patchTask(task.id, { mode: 'loop', loopConsent: { at: new Date().toISOString(), via } })
    return undefined
  }

  // A loop tool that ends at a gate asks the person before returning. Approval
  // takes the same path as the approve* parameter, so the run log is identical
  // whichever way the person answered.
  // Every card in one call shares the call's deadline, so a chain of gates
  // (done checkpoint, then the next ticket's plan) never outlives the tool.
  function gated(definition) {
    const execute = definition.execute
    return {
      ...definition,
      async execute(args, exec) {
        const deadline = Date.now() + definition.timeoutMs - GATE_TIMEOUT_MARGIN_MS
        const settle = async (result) => {
          const asked = await askGate(args.taskId, exec, deadline)
          if (asked === undefined) return result
          if (asked.expired !== undefined) return [result, '', expiredMessage(asked.gate, asked.expired)].join('\n')
          if (!asked.decision.approved) return [result, '', heldMessage(asked.gate, asked.decision)].join('\n')
          let next = await startOnce({ taskId: args.taskId, [asked.gate.flag]: true }, exec)
          const task = await getTask(args.taskId)
          // Approving a done checkpoint only clears the gate; pick the next ticket now.
          if (asked.gate.kind !== 'plan' && task !== undefined && readRun(task.path)?.status === 'paused') {
            next = await startOnce({ taskId: args.taskId }, exec)
          }
          return [result, '', approvedMessage(asked.gate, typeof next === 'string' ? await settle(next) : next)].join('\n')
        }
        const result = await execute.call(this, args, exec, deadline)
        return typeof result === 'string' ? settle(result) : result
      },
    }
  }

  // Projects set up before the plugin wrote this override still need it: without
  // it bmad-build-auto falls back to its own review default.
  async function ensureBuildAutoOverride(task) {
    if (task === undefined || task.status === 'archived' || !existsSync(join(task.path, '_bmad'))) return undefined
    if (!(await writeBuildAutoOverride(task.path))) return undefined
    const file = join(task.path, '_bmad', 'custom', 'bmad-build-auto.toml')
    const written = '这个项目缺少 `_bmad/custom/bmad-build-auto.toml`，已补上（review = "auto"：小改动快审，完整改动细审）'
    if (await pathDirty(task.path, file) !== true) return `${written}。要换评审深度就改这个文件。`
    const committed = await commitPath(task.path, file, 'chore(bmad): add bmad-build-auto review override')
    return committed.ok
      ? `${written}并单独提交。要换评审深度就改这个文件。`
      : `${written}，但提交失败：${committed.error}。先手动提交这个文件，否则工作区不干净，loop 开不了工。`
  }

  const loopStartTool = {
    name: 'bmad_loop_start',
    description: 'Start or resume a DSH-native BMAD loop ("run / continue / finish project X"): pick the next ready ticket and return the instruction that builds it with the BMAD build skill. Then follow each returned instruction — spawn the subagent exactly as given, call bmad_loop_checkpoint when it finishes — until the run is done or paused.',
    parameters: {
      taskId: { type: 'string', required: true, description: 'Task id from bmad_task_init, or found by project name with bmad_task_list.' },
      maxTickets: { type: 'number', description: 'Stop after N tickets (default from plugin config, 5).' },
      approveLoop: { type: 'boolean', description: 'The user agreed to run this bmad-mode project unattended. Only pass it after a previous call said the project needs the user\'s consent and the user gave it; never on your own. Where DSH can show the user a card, the card decides and this is ignored.' },
      approvePlan: { type: 'boolean', description: 'The user approved the plan of the waiting plan-checkpoint ticket. Only pass it after the user says so; never on your own.' },
      approveDone: { type: 'boolean', description: 'The user checked the landed done_checkpoint ticket. Only pass it after the user says so; never on your own.' },
      takeover: { type: 'boolean', description: 'The user confirmed that the session that drove this run has stopped. Only pass it after a previous call said that session\'s state cannot be read and the user says it has stopped; never on your own.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    timeoutMs: 900_000,
    async execute(args, exec, deadline) {
      return startOnce(args, exec, deadline)
    },
  }

  async function startOnce(args, exec, deadline) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      if (!existsSync(task.path)) throw new ToolArgsError([`项目目录不存在：${task.path}`])
      const archived = archivedProblem(task)
      if (archived !== undefined) return archived
      const depthProblem = reviewDepthProblem(config.worker, ctx.get?.('subagents'))
      if (depthProblem !== undefined) return depthProblem
      exec.signal.throwIfAborted()
      // BMAD 7.1: a workspace above the repository would move the ticket tree out of it.
      // Asked before the user is, and before the run is claimed, so a refusal changes nothing.
      const shared = await workspaceProblem(task.path)
      if (shared !== undefined) return shared
      const consent = await loopConsent(task, args, exec, deadline)
      if (consent !== undefined) return consent
      const release = acquireProject(task.path)
      if (release === undefined) return '该项目已有一次 loop 切换在进行，请稍后再试。'
      try {
        const existing = readRun(task.path)
        const claim = runIsLive(existing) ? await claimRun(task, existing, exec, { force: args.takeover === true }) : { ok: true }
        if (!claim.ok) return claim.message
        // A file committed while a ticket is in progress would be folded into that ticket's commit.
        const override = existing?.status === 'running' ? undefined : await ensureBuildAutoOverride(task)
        const planned = runIsLive(existing) ? undefined : await savePlanningOutput(task)
        const result = await startClaimed(task, existing, claim, args, exec)
        const notes = [
          claim.takenOver !== undefined && existing.status !== 'running' ? `已接手 run ${existing.id}：驱动它的那个会话已经停了。` : undefined,
          override,
          planned,
        ].filter((note) => note !== undefined)
        return notes.length > 0 && typeof result === 'string' ? [...notes, '', result].join('\n') : result
      } finally { release() }
  }

  /**
   * Before a new run: commit planning output nobody committed. bmad-agent-po
   * leaves the ticket tree uncommitted, and a run starts from a clean tree, so
   * without this every planned project is refused at its first start. Only
   * `_bmad-output/` is touched, and only when nothing else is uncommitted.
   */
  async function savePlanningOutput(task) {
    const git = await gitState(task.path)
    if (git === undefined || !onlyPlanningOutput(git.status)) return undefined
    const saved = await commitPath(task.path, '_bmad-output', 'docs(bmad): planning output')
    if (!saved.ok) return `规划产物（_bmad-output/）没能自动提交：${saved.error}`
    return saved.committed ? `规划产物（_bmad-output/）还没提交，已替你提交（${saved.commit ?? 'ok'}），run 从干净的工作树开始。` : undefined
  }

  /** bmad_loop_start once the calling session owns the run, or there is no live run. */
  async function startClaimed(task, existing, claim, args, exec) {
      let decision = startDecision(existing)
      if (decision.action === 'blocked') return startBlockedBy(existing, { orphaned: claim.takenOver !== undefined })
      if (decision.action === 'inconsistent') {
        return '该 run 处于不一致状态（running 但没有当前 ticket，通常是上次崩溃留下的）。先 bmad_loop_stop 清理，再重新开始。'
      }
      if (decision.run !== undefined) {
        const pinned = initiativeProblem(decision.run, task.path)
        if (pinned !== undefined) return pinned
        decision.run.initiative ??= activeInitiative(task.path)
      }
      let epicNote
      if (decision.action === 'awaiting' && decision.run.awaitingKind === 'epic') {
        const boundary = await epicBoundary(task, decision.run, exec)
        if (boundary.wait !== undefined) return boundary.wait
        epicNote = boundary.note
        decision = startDecision(decision.run)
      }
      const afterEpic = (text) => (epicNote === undefined ? text : [epicNote, '', text].join('\n'))
      if (decision.action === 'awaiting') {
        if (decision.run.awaitingKind === 'hitl') {
          const run = decision.run
          const ref = run.current?.ref
          const listing = await nextTickets(task.path, skillsRoot)
          const active = listing.ok === true
            && [...listing.ready, ...listing.inProgress, ...listing.blocked, ...listing.refine].some((ticket) => ticket.ref === ref)
          if (active) {
            return `ticket ${ref ?? '?'} 是 HITL（需要人工完成），loop 不会派发给 subagent；请人工完成或跳过这张 ticket。`
          }
          delete run.awaitingKind
          run.status = 'paused'
          delete run.current
          writeRun(task.path, run, { event: 'hitl-cleared', ticket: ref ?? null })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return `HITL ticket ${ref ?? '?'} 已离开队列，run 恢复为 paused；再次 bmad_loop_start 继续下一张。`
        }
        if (decision.run.awaitingKind === 'done') {
          const run = decision.run
          const ref = run.doneCheckpointRef
          if (args.approveDone !== true) {
            return `ticket ${ref ?? '?'} 设了 done_checkpoint，已落地，等人检查。确认没问题后传 approveDone: true 再 bmad_loop_start。`
          }
          delete run.awaitingKind
          delete run.doneCheckpointRef
          run.status = 'paused'
          writeRun(task.path, run, { event: 'done-checkpoint-cleared', ticket: ref ?? null })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return `已确认 ticket ${ref ?? '?'}；再次 bmad_loop_start 继续下一张 ticket。`
        }
        if (args.approvePlan !== true) {
          return `ticket ${decision.run.current?.ref ?? '?'} 在等用户批准（细化过的看 story 文件，刚写完计划的看 plan）。用户批准后传 approvePlan: true 再启动。`
        }
        const run = decision.run
        // Commits made while the plan waited are the person's, not the ticket's; they must not be squashed into it.
        const git = await gitState(task.path)
        if (git !== undefined && git.head !== run.current.baseline) {
          if (git.dirty) return `等批准期间仓库有了新提交，工作区还有未提交的改动。先把改动提交或清理掉，再批准 ticket ${run.current.ref}。`
          const fresh = nextTicketState(git, run.current.ref, run.current.title, run.current.epic)
          Object.assign(run.current, { startedAt: fresh.startedAt, baseline: fresh.baseline, baselineStatus: fresh.baselineStatus, baselineDirty: fresh.baselineDirty })
          if (run.current.verify !== undefined) run.current.verify = verifySnapshot(task.path)
        }
        delete run.awaitingKind
        const listing = await nextTickets(task.path, skillsRoot)
        const resumeProblem = resumeTicketProblem(listing, run.current.ref)
        if (resumeProblem !== undefined) return resumeProblem
        run.status = 'running'
        delete run.finishedAt
        writeRun(task.path, run, { event: 'plan-approved', ticket: run.current.ref })
        await patchTask(task.id, { status: 'running', sessionId: exec.agent?.id ?? task.sessionId ?? null, loop: { runId: run.id, startedAt: run.startedAt } })
        return [
          `plan 已确认，继续 run ${run.id} 的 ticket ${run.current.ref}（本轮已完成 ${run.completed.length} 张）。`,
          '',
          delegate(task, run, { ref: run.current.ref, title: run.current.title, risk: run.current.risk }),
          '',
          '---',
          runSummary(run),
        ].join('\n')
      }
      if (decision.action === 'resume-empty') {
        const run = decision.run
        const lastDone = run.completed.at(-1)
        const closingEpic = await epicToClose(task, lastDone?.epic)
        if (closingEpic !== undefined) {
          const next = await awaitEpic(task, run, lastDone.epic, lastDone.ref, closingEpic, exec)
          return afterEpic([`epic ${lastDone.epic} 的 ticket 全部结束，已暂停在 epic 边界。`, ...next, runSummary(run)].join('\n'))
        }
        const picked = await pickTicket(task)
        if (picked.failed === true) return afterEpic(picked.error)
        const emptyAction = resumeEmptyAction(picked)
        if (emptyAction === 'paused') {
          run.status = 'paused'
          run.failed = picked.reason
          writeRun(task.path, run, { event: 'paused', reason: picked.reason })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return afterEpic([picked.reason, '已保留原 run 记录；处理后再 bmad_loop_start。', runSummary(run)].join('\n'))
        }
        if (emptyAction === 'done') {
          run.status = 'done'
          run.finishedAt = new Date().toISOString()
          writeRun(task.path, run, { event: 'run-done', reason: 'resume-empty' })
          await patchTask(task.id, { status: 'done', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return afterEpic(['没有剩余 ticket，run 收尾。', runSummary(run), await handBack(task, run), finishHint(task)].join('\n'))
        }
        const git = await gitState(task.path)
        const dirtyProblem = startDirtyProblem(git, { allowDirtyBaseline: config.allowDirtyBaseline, adopted: task.adopted === true })
        if (dirtyProblem !== undefined) return afterEpic(dirtyProblem)
        const kind = approvalKind(picked.ticket)
        if (kind === 'hitl' || (kind === 'plan' && args.approvePlan !== true)) {
          run.current = ticketState(task, git, picked.ticket)
          run.status = 'awaiting-operator'
          run.awaitingKind = kind
          writeRun(task.path, run, { event: kind === 'hitl' ? 'awaiting-hitl' : 'awaiting-plan', ticket: picked.ticket.ref, ...skippedEvent(picked) })
          await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return afterEpic(kind === 'hitl'
            ? `下一张 ticket ${picked.ticket.ref} 是 HITL，必须由人完成，loop 不会派发。`
            : [...skippedNote(picked), storyWait(picked.ticket.ref)].join('\n'))
        }
        run.status = 'running'
        delete run.failed
        delete run.finishedAt
        run.current = ticketState(task, git, picked.ticket)
        writeRun(task.path, run, { event: 'resume-empty', ticket: picked.ticket.ref, ...skippedEvent(picked) })
        await patchTask(task.id, { status: 'running', sessionId: exec.agent?.id ?? task.sessionId ?? null, loop: { runId: run.id, startedAt: run.startedAt } })
        return afterEpic([
          `继续 run ${run.id} 的 ticket ${picked.ticket.ref}。`,
          ...skippedNote(picked),
          '',
          delegate(task, run, picked.ticket),
          '',
          '---',
          runSummary(run),
        ].join('\n'))
      }
      if (decision.action === 'resume') {
        const run = decision.run
        const listing = await nextTickets(task.path, skillsRoot)
        const resumeProblem = resumeTicketProblem(listing, run.current.ref)
        if (resumeProblem !== undefined) return resumeProblem
        let retried
        const spent = run.attempts?.[run.current.ref] ?? 0
        if (spent >= config.maxAttempts) {
          // A fresh round of attempts starts from a clean tree and a re-armed plan, like any retry.
          const retry = await prepareRetry(task, run.current.ref, await findTicket(task.path, skillsRoot, run.current.ref), spent)
          if (!retry.ok) return `重试前整理工作区失败：${retry.error}。处理后再 bmad_loop_start。`
          delete run.attempts[run.current.ref]
          retried = { text: run.failed ?? '上一轮尝试用尽，没有通过编排器验收。', wip: retry.wip, rearmed: retry.rearmed }
        }
        run.status = 'running'
        delete run.finishedAt
        delete run.failed
        writeRun(task.path, run, { event: 'resume', ticket: run.current.ref })
        await patchTask(task.id, { status: 'running', sessionId: exec.agent?.id ?? task.sessionId ?? null, loop: { runId: run.id, startedAt: run.startedAt } })
        return [
          `继续 run ${run.id} 的 ticket ${run.current.ref}（本轮已完成 ${run.completed.length} 张）。`,
          '',
          delegate(task, run, { ref: run.current.ref, title: run.current.title, risk: run.current.risk }, retried === undefined ? {} : { feedback: retried }),
          '',
          '---',
          runSummary(run),
        ].join('\n')
      }
      const picked = await pickTicket(task)
      if (picked.failed === true) return picked.error
      if (picked.empty === true) return picked.reason
      const git = await gitState(task.path)
      const dirtyProblem = startDirtyProblem(git, { allowDirtyBaseline: config.allowDirtyBaseline, adopted: task.adopted === true })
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
          current: ticketState(task, git, picked.ticket),
          initiative: activeInitiative(task.path),
          owner: exec.agent?.id,
        }
        writeRun(task.path, waiting, { event: kind === 'hitl' ? 'awaiting-hitl' : 'awaiting-plan', ticket: picked.ticket.ref, ...skippedEvent(picked) })
        await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return kind === 'hitl'
          ? [`ticket ${picked.ticket.ref} 是 HITL，必须由人完成，loop 不会派发。`, '人工完成或跳过这张 ticket 后，bmad_loop_start 继续。'].join('\n')
          : [...skippedNote(picked), storyWait(picked.ticket.ref)].join('\n')
      }
      const run = {
        id: `run-${Date.now().toString(36)}`,
        startedAt: at,
        maxTickets: maxTicketsFor(args, config),
        status: 'running',
        completed: [],
        attempts: {},
        current: ticketState(task, git, picked.ticket),
        initiative: activeInitiative(task.path),
        owner: exec.agent?.id,
      }
      writeRun(task.path, run, { event: 'start', ticket: picked.ticket.ref, ...skippedEvent(picked) })
      await patchTask(task.id, { status: 'running', sessionId: exec.agent?.id ?? task.sessionId ?? null, loop: { runId: run.id, startedAt: at } })
      return [
        ...skippedNote(picked),
        delegate(task, run, picked.ticket),
        '',
        '---',
        runSummary(run),
      ].join('\n')
  }
  ctx.tools.register(defineTool(gated(loopStartTool)))

  ctx.tools.register(defineTool(gated({
    name: 'bmad_loop_checkpoint',
    description: 'Close the current loop ticket: verify the working tree, the verify commands and the plan the build skill left (status, review lenses), run a follow-up review pass when the skill recommends one, then commit, mark done and return the next ticket or the run summary.',
    parameters: {
      taskId: { type: 'string', required: true, description: 'Task id from bmad_task_init, or found by project name with bmad_task_list.' },
      summary: { type: 'string', description: 'One line describing what changed and how it was verified.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    timeoutMs: 900_000,
    async execute(args, exec) {
      const task = await getTask(args.taskId)
      if (task === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      const archived = archivedProblem(task)
      if (archived !== undefined) return archived
      exec.signal.throwIfAborted()
      const release = acquireProject(task.path)
      if (release === undefined) return '该项目已有一次 loop 切换在进行，请稍后再试。'
      try {
      const run = readRun(task.path)
      const stateProblem = runStateProblem(run)
      if (stateProblem !== undefined) return stateProblem
      const claim = await claimRun(task, run, exec)
      if (!claim.ok) return claim.message
      // The first check after a takeover judges what the stopped session left; a failure there is not this ticket's.
      const inherited = run.current.takenOver === true
      delete run.current.takenOver
      const ref = run.current.ref
      const initiativeMoved = initiativeProblem(run, task.path)
      if (initiativeMoved !== undefined) {
        run.status = 'paused'
        run.failed = initiativeMoved
        writeRun(task.path, run, { event: 'initiative-changed', ticket: ref, reason: initiativeMoved })
        await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [initiativeMoved, '已暂停。', runSummary(run)].join('\n')
      }
      run.initiative ??= activeInitiative(task.path)
      const found = await findTicket(task.path, skillsRoot, ref)
      const planPath = found.ok === true ? found.plan : undefined
      const skillBlocked = skillBlockedReason(found)
      if (skillBlocked !== undefined) {
        run.status = 'paused'
        run.failed = `bmad-build-auto 把 ticket ${ref} 标成了 blocked：${skillBlocked}`
        writeRun(task.path, run, { event: 'escalation', ticket: ref, reason: skillBlocked })
        await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          run.failed,
          '这是实现技能判断「需要人来决定」的情况，loop 已暂停，不重试、不回滚，plan 和工作区原样保留。',
          ...escalationAdvice(ref, skillBlocked, planPath),
          `plan：${planPath}`,
          '',
          runSummary(run),
        ].join('\n')
      }
      const planStatus = planStatusOf(found)
      const unresolved = planStatus === undefined ? unresolvedRunResult(task.path, run.initiative, run.current.startedAt) : undefined
      if (unresolved !== undefined) {
        run.status = 'paused'
        run.failed = `bmad-build-auto 没能解析 ticket ${ref}，原因写在 ${unresolved}`
        writeRun(task.path, run, { event: 'ticket-unresolved', ticket: ref, result: unresolved })
        await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          run.failed,
          '技能连 ticket 都没认出来，重派也是同样结果，所以 loop 已暂停，不重试。',
          '处理：读这个结果文件，修好 ticket 树或 ticket 本身（常见是 active_initiative 不对、ticket 号写错、ticket 文件缺失），再 bmad_loop_start。',
          '',
          runSummary(run),
        ].join('\n')
      }
      if (run.current.planningLeg === true) {
        if (planStatus === 'ready-for-dev') {
          delete run.current.planningLeg
          run.status = 'awaiting-operator'
          run.awaitingKind = 'plan'
          writeRun(task.path, run, { event: 'plan-ready', ticket: ref, plan: planPath ?? null })
          await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [
            `ticket ${ref} 的 plan 写好了，停在 ready-for-dev：${planPath}`,
            '请人检查 plan。同意就用 bmad_loop_start({ approvePlan: true }) 派实现；不同意就直接改 plan，或用 bmad-agent-po 修订这张 ticket 后再批准。',
            '',
            runSummary(run),
          ].join('\n')
        }
        if (['in-progress', 'in-review', 'built', 'done'].includes(planStatus)) {
          delete run.current.planningLeg
          run.status = 'paused'
          run.failed = `规划这一步本该停在 ready-for-dev，技能却走到了 ${planStatus}。编排器没有合并提交，也没有落板；技能可能已按自己的步骤提交了改动，工作区原样保留。`
          writeRun(task.path, run, { event: 'planning-overran', ticket: ref, status: planStatus })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [
            run.failed,
            '请人检查 plan 和改动：认可就 bmad_loop_start 继续（技能会按 plan 当前状态接着做并提交）；不认可就回滚改动、tickets.py mark 回 draft 再继续。',
            '',
            runSummary(run),
          ].join('\n')
        }
        const attempts = (run.attempts[ref] ?? 0) + (inherited ? 0 : 1)
        run.attempts[ref] = attempts
        const problem = `plan 没有写到 ready-for-dev（当前：${planStatus ?? '没有 plan 文件'}）。`
        if (attempts >= config.maxAttempts) {
          run.status = 'paused'
          run.failed = `ticket ${ref} 规划 ${attempts} 次都没成功：${problem}`
          writeRun(task.path, run, { event: 'paused', ticket: ref, reason: run.failed })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [run.failed, '检查 ticket 内容后 bmad_loop_start 继续。', '', runSummary(run)].join('\n')
        }
        writeRun(task.path, run, { event: 'retry', ticket: ref, attempt: attempts, reason: problem, ...(inherited ? { inherited } : {}) })
        return [
          inherited
            ? `ticket ${ref} 规划没完成：${problem}这是停下的会话留下的半成品，不计入尝试。`
            : `ticket ${ref} 规划没完成（第 ${attempts}/${config.maxAttempts} 次）：${problem}`,
          '',
          delegate(task, run, { ref, title: run.current.title, risk: run.current.risk }, { feedback: problem }),
          '',
          '---',
          runSummary(run),
        ].join('\n')
      }
      const work = await gitState(task.path)
      const problems = [...evidenceProblems(run, work, { allowEmptyChange: config.allowEmptyChange })]
      const verifyOutputs = []
      let envFault
      const pinned = run.current.verify
      const autoVerifying = config.verifyCommands.length === 0 && config.autoVerify
      if (autoVerifying) {
        const tampered = verifyTampered(pinned, task.path)
        if (tampered !== undefined) problems.push(tampered)
      }
      const verifyCommands = config.verifyCommands.length > 0
        ? config.verifyCommands
        : (autoVerifying ? (pinned?.commands?.length > 0 ? pinned.commands : detectVerifyCommands(task.path)) : [])
      // Detection was on and found nothing to run: said at landing and in the hand-back, not passed over.
      const untested = autoVerifying && verifyCommands.length === 0
      for (const command of verifyCommands) {
        const result = await runVerify(command, task.path)
        verifyOutputs.push(`${command} → ${result.ok ? 'ok' : `失败（${result.code ?? 'error'}）`}`)
        if (!result.ok) {
          if (result.missingCommand === true || isEnvFault(result.code, config.envFaultRc)) {
            envFault = result.missingCommand === true
              ? `verify 命令「${command}」里有命令找不到（${firstLine(result.stderr)}），属于环境故障而不是代码问题。`
              : `verify 命令「${command}」退出码 ${result.code}，属于环境故障而不是代码问题。`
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

      let fields
      if (config.requirePlanStatus) {
        const planProblem = planStatusProblem(found)
        if (planProblem !== undefined) problems.push(planProblem)
      }
      if (problems.length === 0 && planPath !== undefined) {
        const read = await readPlanFields(planPath)
        if (read.ok) fields = read.fields
        else if (config.requirePlanStatus || config.review !== 'off') problems.push(`读不出 plan 的 frontmatter：${read.error}`)
        if (fields !== undefined && config.review !== 'off') {
          const lenses = lensesProblem(fields)
          if (lenses !== undefined) problems.push(lenses)
        }
      }

      if (problems.length > 0) {
        const attempts = (run.attempts[ref] ?? 0) + (inherited ? 0 : 1)
        run.attempts[ref] = attempts
        const exhausted = attempts >= config.maxAttempts
        run.failed = problems.join(' ')
        writeRun(task.path, run, { event: 'checkpoint-failed', ticket: ref, attempts, problems, ...(inherited ? { inherited } : {}) })
        if (exhausted && config.deferOnExhausted) {
          // bmad-loop plateaus a story instead of stopping the whole run.
          if ((run.deferred?.length ?? 0) >= config.maxDeferred) {
            run.status = 'paused'
            run.failed = `已连续跳过 ${config.maxDeferred} 张 ticket，疑似系统性失败（verify/环境），先排查再继续。`
            writeRun(task.path, run, { event: 'paused', reason: run.failed })
            await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
            return [run.failed, runSummary(run)].join('\n')
          }
          const rollback = await preserveAndRollback(task.path, run.current, ref)
          if (!rollback.ok) {
            run.status = 'paused'
            run.failed = `ticket ${ref} 用尽重试，但失败尝试没能安全移出工作树：${rollback.error}`
            writeRun(task.path, run, { event: 'rollback-failed', ticket: ref, reason: run.failed, preserved: rollback.preserved ?? [] })
            await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
            return [
              run.failed,
              ...((rollback.preserved ?? []).length > 0 ? [`已保存的尝试：${rollback.preserved.join('、')}`] : []),
              '已暂停；清理工作树后再 bmad_loop_start。',
              runSummary(run),
            ].join('\n')
          }
          if (rollback.rolledBack) writeRun(task.path, run, { event: 'attempt-preserved', ticket: ref, preserved: rollback.preserved })
          const marked = await markTicket(task.path, skillsRoot, ref, 'blocked', { blocked: run.failed })
          const boarded = marked.ok ? await commitBoardChange(task.path, ref, 'deferred') : undefined
          if (!marked.ok || !boarded.ok) {
            run.status = 'paused'
            run.failed = marked.ok
              ? `blocked 标记已写入，但提交失败：${boarded.error}`
              : `tickets.py mark blocked 失败：${marked.error ?? JSON.stringify(marked.data)}`
            writeRun(task.path, run, { event: 'defer-failed', ticket: ref, reason: run.failed })
            await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
            return [run.failed, '已暂停；修复 board 后再 bmad_loop_start。', runSummary(run)].join('\n')
          }
          {
            delete run.attempts[ref]
            const setAside = { ref, title: run.current?.title ?? null, at: new Date().toISOString(), reason: run.failed, preserved: rollback.preserved }
            run.deferred = [...(run.deferred ?? []), setAside]
            run.setAside = [...(run.setAside ?? []), setAside]
            run.status = 'running'
            delete run.current
            delete run.failed
            writeRun(task.path, run, { event: 'deferred', ticket: ref, reason: problems.join(' ') })
            const next = await pickTicket(task)
            if (next.ticket) {
              run.current = ticketState(task, await gitState(task.path), next.ticket)
              const nextKind = approvalKind(next.ticket)
              if (nextKind !== null) {
                run.status = 'awaiting-operator'
                run.awaitingKind = nextKind
                writeRun(task.path, run, { event: nextKind === 'hitl' ? 'awaiting-hitl' : 'awaiting-plan', ticket: next.ticket.ref, ...skippedEvent(next) })
                await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
                return [
                  `ticket ${ref} 已跳过；下一张 ${next.ticket.ref} 需要人工处理。`,
                  ...skippedNote(next),
                  nextKind === 'hitl'
                    ? '它是 HITL，必须由人完成，loop 不会派发。'
                    : '它设了 plan_checkpoint，开工前要用户批准它的 story 文件；批准后用 bmad_loop_start({ approvePlan: true }) 继续。',
                  runSummary(run),
                ].join('\n')
              }
              writeRun(task.path, run, { event: 'ticket-start', ticket: next.ticket.ref, ...skippedEvent(next) })
              await patchTask(task.id, { status: 'running', sessionId: exec.agent?.id ?? task.sessionId ?? null })
              return [
                `ticket ${ref} 连续失败 ${attempts} 次，已标记 blocked 并跳过（deferred）。`,
                ...problems.map((item) => `- ${item}`),
                ...(rollback.rolledBack ? [`失败尝试已保存到 ${rollback.preserved.join('、')}，工作树已回滚到开工时的状态。`] : []),
                ...skippedNote(next),
                '',
                delegate(task, run, next.ticket),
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
        const report = [
          inherited
            ? `ticket ${ref} 未通过校验。这是停下的会话留下的半成品，不计入尝试（已用 ${attempts}/${config.maxAttempts} 次）。`
            : `ticket ${ref} 未通过校验（第 ${attempts}/${config.maxAttempts} 次）。`,
          ...problems.map((item) => `- ${item}`),
          ...(verifyOutputs.length > 0 ? ['', 'verify：', ...verifyOutputs.map((line) => `- ${line}`)] : []),
        ]
        if (exhausted) {
          run.status = 'paused'
          writeRun(task.path, run, { event: 'paused', ticket: ref, reason: run.failed })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [...report, '', '已暂停：连续失败达到上限。修好后用 bmad_loop_start 继续这个 run，或先手工排查。'].join('\n')
        }
        const retry = await prepareRetry(task, ref, found, inherited ? 'left by a stopped session' : attempts)
        if (!retry.ok) {
          run.status = 'paused'
          run.failed = `重试前整理工作区失败：${retry.error}`
          writeRun(task.path, run, { event: 'retry-prepare-failed', ticket: ref, reason: run.failed })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [...report, '', run.failed, '已暂停；处理后 bmad_loop_start 会继续这张 ticket。'].join('\n')
        }
        writeRun(task.path, run, { event: 'retry', ticket: ref, attempts, rearmed: retry.rearmed, wip: retry.wip })
        return [
          ...report,
          '',
          `带着失败原因重派这张 ticket（剩 ${config.maxAttempts - attempts} 次机会）${retry.wip ? '；上次的改动已提交为 WIP' : ''}${retry.rearmed ? '；plan 已改回 in-progress' : ''}：`,
          '',
          delegate(task, run, { ref, title: run.current.title, risk: run.current.risk }, { feedback: { text: problems.join('\n'), wip: retry.wip, rearmed: retry.rearmed } }),
          '',
          '---',
          runSummary(run),
        ].join('\n')
      }

      const decision = reviewDecision({
        review: config.review,
        maxReviewCycles: config.maxReviewCycles,
        cycles: run.current.reviewCycles ?? 0,
        recommended: fields?.followup_review_recommended === true,
      })
      if (decision.action === 'review') {
        const wip = await commitWip(task.path, ref, `before review ${decision.cycle}`)
        if (!wip.ok) {
          run.status = 'paused'
          run.failed = `复审前整理工作区失败：${wip.error}`
          writeRun(task.path, run, { event: 'review-prepare-failed', ticket: ref, reason: run.failed })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [run.failed, '已暂停；处理后 bmad_loop_start 会继续这张 ticket。', runSummary(run)].join('\n')
        }
        run.current.reviewCycles = decision.cycle
        delete run.failed
        writeRun(task.path, run, { event: 'followup-review', ticket: ref, cycle: decision.cycle, recommended: fields?.followup_review_recommended === true })
        return [
          `ticket ${ref} 通过验收，${fields?.followup_review_recommended === true ? '但技能建议再审一轮' : '按 review: always 至少复审一轮'}；先做第 ${decision.cycle}/${config.maxReviewCycles} 轮复审，通过后再落地。`,
          '',
          delegate(task, run, { ref, title: run.current.title, risk: run.current.risk }, { followup: { plan: planPath, cycle: decision.cycle } }),
          '',
          '---',
          runSummary(run),
        ].join('\n')
      }
      if (decision.warning !== undefined) writeRun(task.path, run, { event: 'review-cycles-exhausted', ticket: ref, reason: decision.warning })
      const reviewRecord = fields === undefined ? null : {
        route: fields.review ?? null,
        lenses: Array.isArray(fields.lenses_ran) ? fields.lenses_ran : [],
        followupCycles: run.current.reviewCycles ?? 0,
        ...(decision.warning !== undefined ? { warning: decision.warning } : {}),
      }

      const harvest = fields !== undefined && planPath !== undefined
        ? harvestDeferred(task.path, run.initiative ?? activeInitiative(task.path), planPath, fields.deferred)
        : { ok: true, added: 0 }
      if (!harvest.ok) writeRun(task.path, run, { event: 'deferred-harvest-failed', ticket: ref, reason: harvest.error })

      // Like bmad-loop: the skill commits in Finalize, the orchestrator lands one commit per ticket.
      const committed = await commitTicket(task.path, ref, run.current.title, {
        plan: planPath ? relative(task.path, planPath) : undefined,
        baseline: run.current.baseline,
      })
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
      const doneCheckpoint = run.current.doneCheckpoint === true
      const summary = retargetCommits(args.summary ?? null, committed.replaced, committed.sha)
      const warnings = Array.isArray(fields?.warnings) ? fields.warnings.map(String) : []
      run.completed.push({ ref, title: run.current.title, epic: currentEpic ?? null, at: new Date().toISOString(), summary, verify: verifyOutputs, ...(untested ? { untested: true } : {}), commit: committed.sha ?? null, review: reviewRecord, deferredHarvested: harvest.added ?? 0, ...(warnings.length > 0 ? { warnings } : {}) })
      delete run.failed
      run.deferred = []
      delete run.envPauses
      run.current = undefined
      writeRun(task.path, run, { event: 'ticket-done', ticket: ref, summary, review: reviewRecord, deferredHarvested: harvest.added ?? 0, commit: committed.sha ?? null, verify: verifyOutputs })
      const landedLines = [
        `ticket ${ref} 已完成并通过校验。`,
        ...(untested ? ['注意：没检测到可运行的测试命令，编排器这次没有独立跑测试，校验的是改动证据、plan 状态和评审记录。要让它每张 ticket 都跑测试，在插件配置里写 verifyCommands。'] : []),
        ...(committed.kept === true ? ['这张 ticket 开工后的提交里有已经推送的，loop 没有合并改写它们，只在上面加了一个 ticket 提交。'] : []),
        ...(decision.warning !== undefined ? [`注意：${decision.warning}`] : []),
        ...(harvest.added > 0 ? [`技能留下的 ${harvest.added} 条遗留问题已记入 ${relative(task.path, harvest.ledger)}。`] : []),
        ...(harvest.ok ? [] : [`遗留问题没能记入台账：${harvest.error}`]),
      ]

      const doneGate = async (after) => {
        run.status = 'awaiting-operator'
        run.awaitingKind = 'done'
        run.doneCheckpointRef = ref
        writeRun(task.path, run, { event: 'awaiting-done-checkpoint', ticket: ref })
        await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          ...landedLines,
          `这张 ticket 设了 done_checkpoint：已暂停，等人检查它的提交${committed.sha ? `（${committed.sha.slice(0, 12)}）` : ''}。`,
          `确认没问题后用 bmad_loop_start({ approveDone: true }) ${after}。`,
          runSummary(run),
        ].join('\n')
      }

      const closingEpic = await epicToClose(task, currentEpic)
      if (closingEpic !== undefined) {
        // The person checks the ticket before the epic's retrospective, not after.
        if (doneCheckpoint) return doneGate(`继续；epic ${currentEpic} 的 ticket 已全部结束，接着会停在 epic 边界做回顾`)
        const next = await awaitEpic(task, run, currentEpic, ref, closingEpic, exec)
        return [
          `ticket ${ref} 已完成；epic ${currentEpic} 的 ticket 全部结束，已暂停在 epic 边界。`,
          ...landedLines.slice(1),
          ...next,
          runSummary(run),
        ].join('\n')
      }

      if (run.completed.length >= run.maxTickets) {
        const left = await pickTicket(task)
        if (left.empty === true && left.blocked !== true && left.refine !== true) {
          run.status = 'done'
          run.finishedAt = new Date().toISOString()
          writeRun(task.path, run, { event: 'run-done', reason: 'max-tickets' })
          await patchTask(task.id, { status: 'done', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [`本轮达到 ticket 上限（${run.maxTickets}），没有剩余 ticket，已收尾。`, runSummary(run), await handBack(task, run), finishHint(task)].join('\n')
        }
        run.status = 'paused'
        run.failed = left.empty ? left.reason : `本轮达到上限（${run.maxTickets}），还有可开工的 ticket，下次继续。`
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
          ...landedLines,
          `但读取下一张 ticket 失败：${picked.error}`,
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
            ...landedLines,
            picked.reason,
            '已暂停（还有被阻塞的 ticket，不把项目标成完成）。',
            runSummary(run),
          ].join('\n')
        }
        if (picked.refine === true) {
          run.status = 'paused'
          run.failed = picked.reason
          writeRun(task.path, run, { event: 'waiting-refine', ticket: ref, reason: picked.reason })
          await patchTask(task.id, { status: 'blocked', sessionId: exec.agent?.id ?? task.sessionId ?? null })
          return [
            ...landedLines,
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
          ...landedLines,
          picked.reason,
          runSummary(run),
          await handBack(task, run),
          finishHint(task),
        ].join('\n')
      }
      if (doneCheckpoint) return doneGate('继续下一张')
      run.current = ticketState(task, await gitState(task.path), picked.ticket)
      const nextKind = approvalKind(picked.ticket)
      if (nextKind !== null) {
        run.status = 'awaiting-operator'
        run.awaitingKind = nextKind
        writeRun(task.path, run, { event: nextKind === 'hitl' ? 'awaiting-hitl' : 'awaiting-plan', ticket: picked.ticket.ref, ...skippedEvent(picked) })
        await patchTask(task.id, { status: 'awaiting', sessionId: exec.agent?.id ?? task.sessionId ?? null })
        return [
          ...landedLines,
          ...skippedNote(picked),
          nextKind === 'hitl'
            ? `下一张 ${picked.ticket.ref} 是 HITL，必须由人完成，loop 不会派发。`
            : storyWait(picked.ticket.ref),
          runSummary(run),
        ].join('\n')
      }
      writeRun(task.path, run, { event: 'ticket-start', ticket: picked.ticket.ref, ...skippedEvent(picked) })
      return [
        ...landedLines,
        ...skippedNote(picked),
        '',
        delegate(task, run, picked.ticket),
        '',
        '---',
        runSummary(run),
      ].join('\n')
      } finally { release() }
    },
  })))

  ctx.tools.register(defineTool({
    name: 'bmad_loop_state',
    description: 'Read the DSH loop run for one project: status, completed tickets, current ticket, attempts.',
    parameters: { taskId: { type: 'string', required: true, description: 'Task id from bmad_task_init, or found by project name with bmad_task_list.' } },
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
      taskId: { type: 'string', required: true, description: 'Task id from bmad_task_init, or found by project name with bmad_task_list.' },
      reason: { type: 'string', description: 'Why the run is stopped.' },
    },
    output: { schema: { type: 'string' }, render: (_args, value) => text(value) },
    async execute(args, exec) {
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
        // Stopping is the person's explicit call, so an owner DSH cannot see does not block it; one visibly at work does.
        const claim = await claimRun(task, run, exec, { force: true })
        if (!claim.ok) return claim.message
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
          lines.push(`- ${task.title} [${task.status}] ${bar}${run ? ` · loop 本轮完成 ${run.completed.length} 张` : ''}`)
          continue
        }
        lines.push(
          `## ${task.title}`,
          `- 任务：${task.id} · ${task.status} · ${task.mode} 模式`,
          `- 项目：${task.path}`,
          progress.planned
            ? `- 进度：${progress.done}/${progress.total}（${progress.percent}%）· 进行中 ${progress.inProgress} · 待评审 ${progress.review} · 待办 ${progress.backlog + progress.ready}`
            : `- 进度：${progress.reason}`,
          run ? `- loop：${run.status} · 本轮完成 ${run.completed.length} 张${run.current ? ` · 当前 ${run.current.ref}` : ''}` : '- loop：未启动',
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
    parameters: { taskId: { type: 'string', required: true, description: 'Task id from bmad_task_init, or found by project name with bmad_task_list.' } },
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
    parameters: { taskId: { type: 'string', required: true, description: 'Task id from bmad_task_init, or found by project name with bmad_task_list.' } },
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
      taskId: { type: 'string', required: true, description: 'Task id from bmad_task_init, or found by project name with bmad_task_list.' },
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
        throw new ToolArgsError([`${left.reason} 先处理这些 ticket，或显式说明后再收尾。`])
      }
      const updated = await patchTask(args.taskId, { status: 'done', summary: args.summary })
      if (updated === undefined) throw new ToolArgsError([`unknown task: ${args.taskId}`])
      if (updated.adopted === true) {
        return `任务 ${updated.id} 已标记完成。\n接入的仓库里不写 TASK.md，结论记在任务记录里；仓库文件没有改动。\n${describeTask(updated)}`
      }
      const notes = []
      let wrote = false
      try {
        wrote = await updateTaskFile(updated.path, { status: 'done', summary: args.summary })
        if (wrote === false) notes.push('未找到 TASK.md，只更新了任务记录。')
        else if (wrote.keptResult) notes.push('TASK.md 已标记完成；「结果」里已有写好的内容，保留原样，摘要只记在任务记录里。')
        else notes.push('TASK.md 已同步状态与结果。')
      } catch (error) {
        notes.push(`TASK.md 同步失败（任务记录已更新）：${error.message}`)
      }
      if (wrote !== false && existsSync(join(updated.path, '.git'))) {
        const committed = await commitPath(updated.path, join(updated.path, 'TASK.md'), `task: done\n\nBmad-Task: ${updated.id}`,
          { role: 'Orchestrator' })
        if (!committed.ok) notes.push(`TASK.md 没有提交：${committed.error}`)
        else if (committed.committed) notes.push('TASK.md 已单独提交，不用再提交。')
      }
      return `任务 ${updated.id} 已标记完成。\n${notes.join('\n')}\n${describeTask(updated)}`
    },
  }))
}














