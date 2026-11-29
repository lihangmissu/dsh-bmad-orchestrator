/**
 * Keep the human-readable `TASK.md` in step with the task registry.
 *
 * `TASK.md` is what a person opens first: its status line and 结果 section must
 * not keep saying "created" after the task is closed.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'

const STATUS_LINE = /^- 状态[：:].*$/m
const MODE_LINE = /^- 执行模式[：:].*$/m

/** Rewrite TASK.md text with a new status line and/or 结果 body. */
export function renderTaskFile(text, { status, summary } = {}) {
  let next = String(text ?? '')

  if (status !== undefined) {
    const line = `- 状态：${status}`
    if (STATUS_LINE.test(next)) {
      next = next.replace(STATUS_LINE, line)
    } else if (MODE_LINE.test(next)) {
      next = next.replace(MODE_LINE, (match) => `${match}\n${line}`)
    } else {
      next = `${next.replace(/\s*$/, '')}\n${line}\n`
    }
  }

  if (summary !== undefined) {
    const body = String(summary).trim()
    const section = `## 结果\n\n${body}\n`
    const index = next.indexOf('## 结果')
    if (index === -1) {
      next = `${next.replace(/\s*$/, '')}\n\n${section}`
    } else {
      // Replace only this section; keep any later `##` sections the user or an agent added.
      const following = next.indexOf('\n## ', index + 1)
      const tail = following === -1 ? '' : next.slice(following + 1)
      next = next.slice(0, index) + section + (tail.length > 0 ? `\n${tail}` : '')
    }
  }

  return next
}

/**
 * Update `<dir>/TASK.md` in place. Returns false when the project has no
 * TASK.md (it may be an externally created directory), and lets read/write
 * errors surface so the caller can report them.
 */
export async function updateTaskFile(dir, changes = {}) {
  const file = join(dir, 'TASK.md')
  if (!existsSync(file)) return false
  const text = await readFile(file, 'utf8')
  await writeFile(file, renderTaskFile(text, changes), 'utf8')
  return true
}
