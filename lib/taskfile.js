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
const PLACEHOLDER = /^_[^\n]*_$/

/** The 结果 body, or undefined when the file has no 结果 section. */
function resultBody(text) {
  const index = text.indexOf('## 结果')
  if (index === -1) return undefined
  const start = index + '## 结果'.length
  const following = text.indexOf('\n## ', start)
  return text.slice(start, following === -1 ? undefined : following).trim()
}

/**
 * True when 结果 already holds a real write-up rather than the scaffold's
 * placeholder. Agents usually write a fuller account than the finish summary,
 * and it is what a person reads.
 */
export function resultWritten(text) {
  const body = resultBody(String(text ?? ''))
  return body !== undefined && body.length > 0 && !PLACEHOLDER.test(body)
}

/**
 * Rewrite TASK.md text with a new status line and/or 结果 body. The summary
 * fills 结果 only while it is empty or the placeholder.
 */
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

  if (summary !== undefined && !resultWritten(next)) {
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
 * TASK.md (it may be an externally created directory), otherwise whether an
 * existing 结果 was kept. Read/write errors surface so the caller can report them.
 */
export async function updateTaskFile(dir, changes = {}) {
  const file = join(dir, 'TASK.md')
  if (!existsSync(file)) return false
  const text = await readFile(file, 'utf8')
  await writeFile(file, renderTaskFile(text, changes), 'utf8')
  return { keptResult: changes.summary !== undefined && resultWritten(text) }
}
