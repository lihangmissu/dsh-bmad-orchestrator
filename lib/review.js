/**
 * Mechanical review-artifact check.\n *
 * `review: required` must not accept a self-attested sentence: the worker writes
 * a review note under the project, and the checkpoint validates location, age,
 * length and that it names the ticket. This module is pure so the rules are
 * testable without a host.
 */
import { resolve, sep } from 'node:path'

/** Resolve a relative review path inside the project, or undefined on traversal. */
export function resolveReviewPath(projectDir, relative) {
  if (typeof relative !== 'string' || relative.trim().length === 0) return undefined
  const root = resolve(projectDir)
  const file = resolve(root, relative)
  if (file !== root && !file.startsWith(`${root}${sep}`)) return undefined
  return file
}

/**
 * @returns problems with a review artifact; an empty array means it is usable.
 */
export function reviewProblems(content, { ref, startedAt, mtime } = {}) {
  const problems = []
  if (typeof content !== 'string' || content.trim().length < 200) problems.push('评审文件太短（<200 字符）')
  if (typeof ref === 'string' && ref.length > 0 && !String(content).includes(ref)) problems.push(`评审没有提到 ticket ${ref}`)
  const verdict = /^\s*verdict\s*[:：]\s*(\w+)/im.exec(String(content))
  if (verdict === null) problems.push('评审缺少 verdict: pass/changes 行')
  else if (verdict[1].toLowerCase() !== 'pass') problems.push(`评审结论不是 pass（${verdict[1]}）`)
  if (!/reviewer\s*[:：]/i.test(String(content))) problems.push('评审缺少 reviewer 标记')
  const began = Date.parse(startedAt ?? '')
  if (Number.isFinite(began) && Number.isFinite(mtime) && mtime < began - 1000) problems.push('评审文件早于本票开始时间')
  return problems
}

