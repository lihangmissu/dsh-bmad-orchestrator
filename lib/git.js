/**
 * Git rules every commit and every repository check in the plugin follows,
 * kept in one place so a project created by the plugin and a repository the
 * user brought in are treated alike.
 */
import { existsSync } from 'node:fs'
import { relative, resolve } from 'node:path'
import { failureReason, runCollect } from './loop.js'

/**
 * Who a plugin commit is attributed to. As Aider does: the repository's own
 * identity, marked as tool-made (`Ada (BMAD)` with Ada's email), so the commit
 * passes the email rules a company or GitHub remote enforces. A repository
 * with no identity configured gets BMAD's own.
 */
export async function commitIdentity(dir, role = 'Loop') {
  const read = async (key) => {
    const value = await runCollect('git', ['config', '--get', key], { cwd: dir, timeoutMs: 15_000 })
    return value.ok ? value.stdout.trim() : ''
  }
  const [name, email] = await Promise.all([read('user.name'), read('user.email')])
  const who = name.length > 0 && email.length > 0
    ? { name: `${name} (BMAD)`, email }
    : { name: `BMAD ${role}`, email: `bmad-${role.toLowerCase()}@local` }
  return ['-c', `user.name=${who.name}`, '-c', `user.email=${who.email}`]
}

const OPERATIONS = [
  ['MERGE_HEAD', 'merge'],
  ['rebase-merge', 'rebase'],
  ['rebase-apply', 'rebase 或 am'],
  ['CHERRY_PICK_HEAD', 'cherry-pick'],
  ['REVERT_HEAD', 'revert'],
  ['BISECT_LOG', 'bisect'],
]

/** The git operation left half-done in this work tree (a merge, a rebase…), or undefined. */
export async function inProgressOperation(dir) {
  const paths = await runCollect('git', ['rev-parse', ...OPERATIONS.flatMap(([name]) => ['--git-path', name])], { cwd: dir, timeoutMs: 15_000 })
  if (!paths.ok) return undefined
  const found = paths.stdout.split(/\r?\n/).findIndex((path) => path.trim().length > 0 && existsSync(resolve(dir, path.trim())))
  return found >= 0 ? OPERATIONS[found][1] : undefined
}

/** The checked-out branch, or undefined on a detached HEAD. */
export async function currentBranch(dir) {
  const branch = await runCollect('git', ['symbolic-ref', '-q', '--short', 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
  return branch.ok ? branch.stdout.trim() : undefined
}

/**
 * Commit one path and nothing else; what the user staged or edited elsewhere
 * stays as it was. All or nothing: a commit refused by a hook or by signing
 * unstages the path again, so the user's next commit does not carry it.
 * `ignored` names the rule that keeps the path out of git (`.gitignore:3:_bmad/`).
 */
export async function commitPath(dir, path, message, { role = 'Loop' } = {}) {
  const target = relative(dir, resolve(dir, path)).replace(/\\/g, '/') || '.'
  const ignored = await runCollect('git', ['check-ignore', '-v', '--', target], { cwd: dir, timeoutMs: 15_000 })
  if (ignored.ok) return { ok: true, committed: false, ignored: ignored.stdout.trim().split('\t')[0] || true }
  const add = await runCollect('git', ['add', '--', target], { cwd: dir, timeoutMs: 60_000 })
  if (!add.ok) return { ok: false, error: `git add 失败：${failureReason(add)}` }
  const staged = await runCollect('git', ['diff', '--cached', '--quiet', '--', target], { cwd: dir, timeoutMs: 15_000 })
  if (staged.ok) return { ok: true, committed: false }
  const commit = await runCollect('git', [...await commitIdentity(dir, role), 'commit', '-q', '-m', message, '--', target], { cwd: dir, timeoutMs: 120_000 })
  if (!commit.ok) {
    await runCollect('git', ['reset', '-q', '--', target], { cwd: dir, timeoutMs: 15_000 })
    return { ok: false, error: `git commit 失败：${failureReason(commit)}` }
  }
  const sha = await runCollect('git', ['rev-parse', '--short', 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
  return { ok: true, committed: true, commit: sha.ok ? sha.stdout.trim() : undefined }
}

/**
 * Whether any commit in `since..HEAD` (or HEAD itself, without `since`) is on a
 * remote-tracking branch. Those are published: squashing, amending or resetting
 * them rewrites history someone else may have pulled. When git cannot answer,
 * the commits count as published, so nothing is rewritten on a guess.
 */
export async function hasPublished(dir, since) {
  const range = since === undefined ? ['-1', 'HEAD'] : [`${since}..HEAD`]
  const all = await runCollect('git', ['rev-list', '--count', ...range], { cwd: dir, timeoutMs: 15_000 })
  const local = await runCollect('git', ['rev-list', '--count', ...range, '--not', '--remotes'], { cwd: dir, timeoutMs: 15_000 })
  const total = Number(all.stdout.trim())
  const unpublished = Number(local.stdout.trim())
  if (!all.ok || !local.ok || !Number.isInteger(total) || !Number.isInteger(unpublished)) return true
  return total > unpublished
}
