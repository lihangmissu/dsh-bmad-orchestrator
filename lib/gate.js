/**
 * Approval cards for loop gates.
 *
 * A gate is a decision only a person may make. Asking through DSH's
 * `userQuestions` service puts that decision where the person already looks:
 * the desktop shows an approval card beside the composer and marks the session
 * row, and the Feishu plugin turns the same request into a Feishu card. The run
 * state on disk stays the source of truth, so a card that cannot be shown (no
 * answerer, aborted, host restarted) loses nothing: the text gate still holds.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

export const GATE_QUESTION_ID = 'bmad-gate'
export const HOLD = '先停在这里'
export const APPROVE = {
  plan: '批准，开始实现',
  done: '没问题，继续',
}
const FLAGS = { plan: 'approvePlan', done: 'approveDone' }
const DETAIL_MAX = 12_000

function clip(text) {
  return text.length > DETAIL_MAX ? `${text.slice(0, DETAIL_MAX)}\n\n…（已截断，完整内容见文件）` : text
}

function readText(path) {
  if (typeof path !== 'string' || !existsSync(path)) return undefined
  try { return readFileSync(path, 'utf8') } catch { return undefined }
}

/**
 * Where bmad-retrospective writes the epic's retrospective: in the epic's
 * folder, named after it. A standalone epic is the container folder itself.
 */
export function retrospectivePath(dir, folder, epic) {
  if (folder === epic) return join(dir, '_bmad-output', epic, `${epic}-retrospective.md`)
  return join(dir, '_bmad-output', folder, 'tickets', epic, `${epic}-retrospective.md`)
}

/** The `verdict:` a retrospective declared in its frontmatter, if any. */
export function retrospectiveVerdict(text) {
  return /^verdict:\s*['"]?([\w-]+)/m.exec(String(text ?? ''))?.[1]
}

/**
 * Everything a gate card shows, read from disk.
 *
 * BMAD's plan checkpoint approves the story file of a refined ticket before
 * dispatch, and the plan an unrefined ticket's planning leg wrote; whichever
 * exists is what the person reads.
 * @param run - the awaiting run.
 * @param where - the ticket's plan and story file paths (plan gate only).
 */
export function gateContext(run, { planPath, storyPath } = {}) {
  if (run?.awaitingKind === 'plan') {
    const planText = readText(planPath)
    if (planText !== undefined) return { reading: 'plan', path: planPath, text: planText }
    return { reading: 'story', path: storyPath, text: readText(storyPath) }
  }
  if (run?.awaitingKind === 'done') {
    const completed = Array.isArray(run.completed) ? run.completed : []
    return { landed: completed.findLast((item) => item.ref === run.doneCheckpointRef) }
  }
  return {}
}

function landedDetail(landed) {
  if (landed === undefined) return '没有找到这张 ticket 的落地记录。'
  const review = landed.review
  return [
    ...(landed.commit ? [`提交：${String(landed.commit).slice(0, 12)}`] : []),
    ...(landed.summary ? [`摘要：${landed.summary}`] : []),
    ...(Array.isArray(landed.verify) && landed.verify.length > 0 ? [`验证：${landed.verify.join('；')}`] : []),
    ...(review ? [`评审：${review.route ?? '?'}${Array.isArray(review.lenses) && review.lenses.length > 0 ? `（${review.lenses.join(', ')}）` : ''}`] : []),
    ...(landed.deferredHarvested > 0 ? [`遗留：${landed.deferredHarvested} 条，已记入 deferred-work.md`] : []),
    ...(Array.isArray(landed.warnings) && landed.warnings.length > 0 ? [`提醒：${landed.warnings.join(', ')}`] : []),
  ].join('\n') || '这张 ticket 没有留下提交、验证或评审记录。'
}

/**
 * The approval card for an awaiting run, or null when the gate needs work
 * rather than a yes/no: a HITL ticket waits for a person to do it, and an epic
 * boundary waits for its retrospective and for the user to close the epic
 * with bmad-agent-po, which asks its own questions.
 */
export function gateQuestion(run, context = {}) {
  if (run?.status !== 'awaiting-operator') return null
  const kind = run.awaitingKind
  if (kind === 'plan') {
    const ref = run.current?.ref
    if (typeof ref !== 'string') return null
    const reading = context.reading === 'plan' ? 'plan' : 'story'
    const named = `ticket ${ref}${run.current.title ? `「${run.current.title}」` : ' '}的 ${reading}`
    return {
      kind,
      flag: FLAGS.plan,
      approve: APPROVE.plan,
      subject: `ticket ${ref} 的 ${reading}`,
      question: {
        id: GATE_QUESTION_ID,
        header: 'BMAD plan 审批',
        question: reading === 'plan'
          ? `${named} 写好了，这张 ticket 要你先批准 plan。批准后 loop 开始实现。`
          : `${named} 在下面，这张 ticket 要你开工前先批准。批准后 loop 开始做。`,
        detail: clip(context.text ?? `没有读到 ${reading} 文件${context.path ? `：${context.path}` : ''}。`),
        options: [
          { label: APPROVE.plan },
          { label: HOLD, description: 'run 保持暂停；可以直接写下要改什么。' },
        ],
        intent: { kind: 'plan-review', approve: APPROVE.plan },
      },
    }
  }
  if (kind === 'done') {
    const ref = run.doneCheckpointRef
    if (typeof ref !== 'string') return null
    return {
      kind,
      flag: FLAGS.done,
      approve: APPROVE.done,
      subject: `ticket ${ref} 的落地检查`,
      question: {
        id: GATE_QUESTION_ID,
        header: 'BMAD 落地检查',
        question: `ticket ${ref} 设了 done checkpoint，已经落地。检查没问题就继续下一张。`,
        detail: landedDetail(context.landed),
        options: [
          { label: APPROVE.done },
          { label: HOLD, description: 'run 保持暂停；可以直接写下发现的问题。' },
        ],
      },
    }
  }
  return null
}

/** What the person decided on the card; a typed answer is a note, never an approval. */
export function gateDecision(answer, gate) {
  const item = Array.isArray(answer?.answers) ? answer.answers.find((entry) => entry.id === GATE_QUESTION_ID) : undefined
  const selected = Array.isArray(item?.selected) ? item.selected : []
  const note = typeof item?.custom === 'string' && item.custom.trim().length > 0 ? item.custom.trim() : undefined
  return { approved: selected.includes(gate.approve), ...(note === undefined ? {} : { note }) }
}

/** The tool result after the person approved; `next` is what the loop does now. */
export function approvedMessage(gate, next) {
  return [`---`, `用户已在审批卡上批准 ${gate.subject}，上面的暂停已解除。继续后的指令：`, '', next].join('\n')
}

/** The card went unanswered until the tool's own time ran out. */
export function expiredMessage(gate, minutes) {
  return [
    `---`,
    `审批卡等了约 ${minutes} 分钟没人回答，已收起；${gate.subject}${/[A-Za-z0-9]$/.test(gate.subject) ? ' ' : ''}仍在等用户确认，run 保持暂停。`,
    '告诉用户：回来后说「继续跑」会重新弹出审批卡。不要代为批准，也不要换别的方式另问一遍。',
  ].join('\n')
}

/** The tool result line after the person declined or left a note. */
export function heldMessage(gate, decision) {
  return [
    `---`,
    `用户在审批卡上没有批准 ${gate.subject}${decision.note ? `，留言：「${decision.note}」` : '，选择先停在这里'}。`,
    decision.note
      ? 'run 保持暂停。按留言处理；需要改 ticket 或 plan 时先和用户确认做法，改完后再 bmad_loop_start，工具会重新请用户批准。'
      : 'run 保持暂停。告诉用户可以随时说「继续跑」重新打开审批卡；不要自己继续。',
  ].join('\n')
}
