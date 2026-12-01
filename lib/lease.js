/**
 * Who may drive a project's run.
 *
 * A run has one owner: the session that last drove it, recorded as `run.owner`
 * and changed only inside the project lock. Another session may drive the run
 * only once the owner has stopped. Whether it has stopped is read from DSH,
 * never guessed from elapsed time:
 *
 * - working: the owner session is running (a turn, a tool call, an approval card
 *   it is waiting on), or any subagent under it is;
 * - stopped: the owner is idle with no subagent running, or DSH no longer has it
 *   (closed, or not loaded since a restart);
 * - unknown: DSH cannot say (no agents or subagents service). The run is left to
 *   its owner unless the person says that session has stopped, like a state lock
 *   that only an explicit force-unlock releases.
 */

/** Liveness of the owner session from DSH's facts. `subagentRunning` is undefined when DSH cannot list them. */
export function ownerLiveness({ status, subagentRunning }) {
  if (status === 'running' || subagentRunning === true) return 'working'
  if (subagentRunning === undefined) return 'unknown'
  if (status === 'idle' || status === 'gone') return 'stopped'
  return 'unknown'
}

/** Whether any subagent in a DSH descendants listing is running; undefined when there is no listing. */
export function anySubagentRunning(entries) {
  if (!Array.isArray(entries)) return undefined
  return entries.some((entry) => entry?.kind === 'child' && entry.activity === 'running')
}

/** The run's owner session; runs written before owners were recorded fall back to the task's session. */
export function runOwner(run, task) {
  if (typeof run?.owner === 'string' && run.owner.length > 0) return run.owner
  return typeof task?.sessionId === 'string' && task.sessionId.length > 0 ? task.sessionId : undefined
}

/**
 * What a call from `caller` may do with a run owned by `owner`.
 * @returns `{ action: 'own' }` | `{ action: 'takeover' }` | `{ action: 'refuse', liveness }`
 */
export function claimDecision({ owner, caller, liveness, force = false }) {
  if (typeof caller !== 'string' || owner === undefined || owner === caller) return { action: 'own' }
  if (liveness === 'stopped') return { action: 'takeover' }
  if (liveness === 'unknown' && force === true) return { action: 'takeover' }
  return { action: 'refuse', liveness }
}
