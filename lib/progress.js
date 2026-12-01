/**
 * BMAD progress for one project directory.
 *
 * The ticket tree is the source of truth: `tickets.py status` already merges the
 * layered config, finds the active initiative, and rolls counts up from the
 * board, so this module formats that answer instead of re-parsing markdown.
 */
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { malformedProblem, runCollect } from './loop.js'

const SETTLED = new Set(['done', 'dropped'])

export function firstLine(value) {
  const line = String(value || '').trim().split('\n').find((item) => item.trim().length > 0)
  return line === undefined ? 'unknown error' : line.trim().slice(0, 240)
}

/** uv may hand a child's stdout back through stderr, so accept JSON from either stream. */
export function parseJsonish(text) {
  for (const line of String(text || '').split(/\r?\n/).reverse()) {
    const trimmed = line.trim()
    if (!trimmed.startsWith('{')) continue
    try {
      return JSON.parse(trimmed)
    } catch {
      // keep looking: uv prints its own progress lines too
    }
  }
  return undefined
}

async function readStatus(dir, script) {
  // `--project-root` is a global option: it precedes the subcommand.
  const viaUv = await runCollect('uv', ['run', script, '--project-root', dir, 'status'], { cwd: dir, timeoutMs: 90_000 })
  // A non-zero exit still carries a JSON answer (for example "no active initiative").
  if (viaUv.ok || /\{/.test(`${viaUv.stdout}${viaUv.stderr}`)) return viaUv
  // BMAD scripts only need the standard library; a broken uv cache must not hide progress.
  return runCollect('python', [script, '--project-root', dir, 'status'], { cwd: dir, timeoutMs: 90_000 })
}

/** Turn a raw tickets.py/config complaint into something a person can act on. */
export function friendlyReason(text) {
  const raw = String(text || '').trim()
  if (/no active initiative/i.test(raw)) return '还没有 active initiative（先用 bmad-agent-po 规划）'
  if (/no active container/i.test(raw)) return '还没有可用的 initiative（先规划）'
  if (/sprint status file not found/i.test(raw)) return '还没有 sprint 状态文件（先规划）'
  if (/tickets\.py is missing|frontmatter\.py is missing/i.test(raw)) return '项目的 _bmad 不完整（重新运行 bmad setup）'
  return firstLine(raw)
}

/** Turn `tickets.py status` output into the numbers the panel shows. */
export function summarize(view) {
  const counts = view?.counts
  if (counts === undefined || typeof counts.total !== 'number') {
    return { planned: false, reason: view?.folder ? '还没有可统计的 ticket' : '还没有 active initiative' }
  }
  if (counts.total === 0) {
    return { planned: false, reason: '还没有 ticket（先让 bmad-agent-po 拆票）' }
  }
  const settled = [...SETTLED].reduce((sum, state) => sum + (counts[state] ?? 0), 0)
  const deliverable = Math.max(counts.total - (counts.dropped ?? 0), 0)
  return {
    planned: true,
    folder: view.folder,
    store: view.store,
    total: counts.total,
    done: counts.done ?? 0,
    dropped: counts.dropped ?? 0,
    inProgress: counts['in-progress'] ?? 0,
    review: counts.review ?? 0,
    backlog: counts.backlog ?? 0,
    ready: counts.ready ?? 0,
    settled,
    percent: deliverable === 0 ? 100 : Math.round(((counts.done ?? 0) / deliverable) * 100),
    epics: Array.isArray(view.epics) ? view.epics.length : (view.container_type === 'epic' ? 1 : 0),
    problems: Array.isArray(view.problems) ? view.problems.length : 0,
  }
}

/** Summarize the ticket tree, or say why there is nothing to summarize yet. */
export async function projectProgress(dir, { skillsRoot } = {}) {
  if (!existsSync(join(dir, '_bmad'))) return { planned: false, reason: '尚未安装 _bmad' }
  const script = join(skillsRoot ?? '', 'bmod-method', 'scripts', 'tickets.py')
  if (!existsSync(script)) return { planned: false, reason: '找不到 tickets.py' }

  const out = await readStatus(dir, script)
  const garbled = malformedProblem(out, 'tickets.py')
  if (garbled !== undefined) return { planned: false, reason: garbled }
  const parsed = parseJsonish(out.stdout) ?? parseJsonish(out.stderr)
  // tickets.py reports "no active initiative" as JSON with a non-zero exit.
  if (parsed !== undefined && typeof parsed.error === 'string') {
    return { planned: false, reason: friendlyReason(parsed.error) }
  }
  if (!out.ok) return { planned: false, reason: friendlyReason(out.stderr || out.stdout) }
  if (parsed === undefined) return { planned: false, reason: 'tickets.py 输出不是 JSON' }
  return summarize(parsed)
}

