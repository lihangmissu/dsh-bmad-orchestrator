/**
 * What a finished run hands back, as BMAD's orchestrator contract lists it:
 * each landed ticket with its commit, review depth, deferred items and
 * warnings; every ticket still open and why; and each epic whose tickets are
 * all finished but which the user has not yet closed.
 */

import { epicRows } from './dshloop.js'

const CLOSED = new Set(['done', 'dropped'])

function landedLine(item) {
  const parts = [`${item.ref}${item.title ? ` ${item.title}` : ''}`]
  if (item.commit) parts.push(`提交 ${String(item.commit).slice(0, 7)}`)
  if (item.review?.route) parts.push(`评审 ${item.review.route}`)
  if (item.deferredHarvested > 0) parts.push(`遗留 ${item.deferredHarvested} 条`)
  if (Array.isArray(item.warnings) && item.warnings.length > 0) parts.push(`提醒 ${item.warnings.join(', ')}`)
  if (item.untested === true) parts.push('编排器未独立跑测试')
  return `- 完成：${parts.join(' · ')}`
}

function openReason(row) {
  if (typeof row.blocked_reason === 'string' && row.blocked_reason.length > 0) return `卡住：${row.blocked_reason}`
  if (Array.isArray(row.waiting_on) && row.waiting_on.length > 0) return `等 ${row.waiting_on.join(', ')}`
  if (row.hitl === true) return '要人亲手做'
  return row.status ?? row.state ?? '未开始'
}

/**
 * @param run - the run that just ended.
 * @param statusData - `tickets.py status` output, or undefined when it could not be read.
 */
export function handBackReport(run, statusData) {
  const completed = Array.isArray(run?.completed) ? run.completed : []
  const lines = ['交接：', ...(completed.length > 0 ? completed.map(landedLine) : ['- 本轮没有落地的 ticket'])]
  if (statusData === undefined) return [...lines, '- 读不到工单树，剩余 ticket 没有列出'].join('\n')
  const tickets = Array.isArray(statusData.tickets) ? statusData.tickets : []
  const saved = new Map((Array.isArray(run?.setAside) ? run.setAside : [])
    .filter((item) => Array.isArray(item?.preserved) && item.preserved.length > 0)
    .map((item) => [item.ref, item.preserved]))
  for (const row of tickets.filter((ticket) => !CLOSED.has(ticket.state))) {
    const kept = saved.get(row.ref)
    lines.push(`- 未完成：${row.ref}${row.title ? ` ${row.title}` : ''}（${openReason(row)}${kept ? `；失败的尝试保存在 ${kept.join('、')}` : ''}）`)
  }
  for (const epic of epicRows(statusData)) {
    if (CLOSED.has(epic.status)) continue
    const own = tickets.filter((ticket) => ticket.epic === epic.slug)
    if (own.length > 0 && own.every((ticket) => CLOSED.has(ticket.state))) {
      lines.push(`- epic ${epic.slug} 的 ticket 都做完了，等用户用 bmad-agent-po 确认关闭`)
    }
  }
  return lines.join('\n')
}
