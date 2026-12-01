/**
 * The panel's "needs you" list: what a person must decide or unblock, in words.
 *
 * Each item says what is waiting, why, and the one step that moves it, so the
 * panel can put that step in front of the person instead of a status code.
 */
export const STALL_AFTER_MS = 15 * 60_000
const SEVERITY_ORDER = { decision: 0, attention: 1, stalled: 2 }

function clip(text, max = 280) {
  const value = String(text ?? '').trim()
  return value.length > max ? `${value.slice(0, max)}…` : value
}

/**
 * Inbox items for one project.
 * @param project - `{ id, name, sessionId }` as the panel shows it.
 * @param run - the raw run.json, or null.
 * @param facts - `{ retro: { exists, verdict }, liveness, lastEventAt, now }`; `liveness` is the run owner's, from lib/lease.js.
 */
export function projectInbox(project, run, facts = {}) {
  if (run === null || typeof run !== 'object') return []
  const base = { projectId: project.id, project: project.name ?? project.title ?? project.id, sessionId: project.sessionId ?? null }
  const at = facts.lastEventAt ?? null
  const item = (fields) => [{ ...base, at, ...fields }]

  if (run.status === 'awaiting-operator') {
    const ref = run.current?.ref
    const named = run.current?.title ? `ticket ${ref ?? '?'}「${run.current.title}」` : `ticket ${ref ?? '?'} `
    switch (run.awaitingKind) {
      case 'plan':
        return item({
          kind: 'plan', severity: 'decision', ref: ref ?? null,
          title: `${named}等你批准开工`,
          advice: '打开会话，在审批卡上批准或留言；卡片关掉了就在会话里说「继续跑」，会重新弹出。',
        })
      case 'hitl':
        return item({
          kind: 'hitl', severity: 'decision', ref: ref ?? null,
          title: `${named}需要你亲手完成`,
          advice: 'loop 不会派 agent 做这张。完成或跳过后，在会话里说「继续跑」。',
        })
      case 'epic': {
        const epic = run.epicPending ?? '?'
        if (facts.retro?.exists === true) {
          return item({
            kind: 'epic', severity: 'decision', ref: epic,
            title: `epic ${epic} 等你确认完成（回顾结论：${facts.retro.verdict ?? '没有写明'}）`,
            advice: '在会话里说「继续跑」：Sofia 会对照 epic 的完成标准讲回顾结论和遗留项，你确认关闭（或放弃）后 loop 接着做。',
          })
        }
        return item({
          kind: 'epic', severity: 'attention', ref: epic,
          title: `epic ${epic} 的 ticket 全部完成，等回顾`,
          advice: '在会话里说「继续跑」：agent 先跑 bmad-retrospective，然后请你确认关闭这个 epic。',
        })
      }
      case 'done': {
        const doneRef = run.doneCheckpointRef ?? '?'
        return item({
          kind: 'done', severity: 'decision', ref: doneRef,
          title: `ticket ${doneRef} 已落地，等你检查`,
          advice: '看一下它的提交，再在审批卡上确认；卡片关掉了就在会话里说「继续跑」。',
        })
      }
      default:
        return item({ kind: 'awaiting', severity: 'decision', ref: ref ?? null, title: '运行在等你决定', advice: '打开会话查看原因。' })
    }
  }

  if (run.status === 'paused') {
    return item({
      kind: 'paused', severity: 'attention', ref: run.current?.ref ?? null,
      title: run.current?.ref ? `运行暂停在 ticket ${run.current.ref}` : '运行已暂停',
      detail: run.failed ? clip(run.failed) : null,
      advice: '打开会话看原因和处理办法；处理完说「继续跑」。',
    })
  }

  if (run.status === 'running') {
    const now = facts.now ?? Date.now()
    const last = Date.parse(facts.lastEventAt ?? '')
    // Same rule as a takeover: only an owner DSH reports stopped. The quiet period just keeps a pause between turns off the list.
    if (facts.liveness === 'stopped' && Number.isFinite(last) && now - last > STALL_AFTER_MS) {
      return item({
        kind: 'stalled', severity: 'stalled', ref: run.current?.ref ?? null,
        title: `运行中断：${Math.round((now - last) / 60_000)} 分钟没有进展，会话也没有在跑`,
        advice: '通常是 DSH 重启或会话被停止。打开会话说「继续跑」，loop 会从当前 ticket 接着做。',
      })
    }
  }
  return []
}

/** Decisions first, then things to look at, then stalls; newest first within each. */
export function sortInbox(items) {
  return [...items].sort((left, right) =>
    (SEVERITY_ORDER[left.severity] ?? 9) - (SEVERITY_ORDER[right.severity] ?? 9)
    || String(right.at ?? '').localeCompare(String(left.at ?? '')))
}

/** Subagents of a project session, newest last, the current ticket's marked. */
export function projectSubagents(entries, currentRef) {
  if (!Array.isArray(entries)) return []
  const pattern = typeof currentRef === 'string' && currentRef.length > 0
    ? new RegExp(`\\bticket ${currentRef.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\w.])`, 'i')
    : null
  return entries
    .filter((entry) => entry?.kind === 'child' && typeof entry.id === 'string')
    .slice(-40)
    .map((entry) => ({
      id: entry.id,
      parentId: entry.parentId ?? null,
      depth: entry.depth ?? 1,
      mode: entry.mode ?? 'unknown',
      label: entry.label ?? entry.name ?? entry.id,
      running: entry.activity === 'running',
      current: pattern !== null && pattern.test(String(entry.label ?? '')),
    }))
}
