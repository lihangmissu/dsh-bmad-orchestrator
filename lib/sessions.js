/**
 * Best-effort lookup of the DSH session that worked in a project directory.
 *
 * The task registry only learned to record `sessionId` in 0.6.0, so projects
 * created before that have no link. DSH keeps a projection cache per session at
 * `<DSH_HOME>/storages/session_projcache/sessions/<id>.json`; it carries the
 * session's working directory and title, which is enough to re-link old work.
 *
 * This is a read-only convenience: a missing or unreadable cache simply yields
 * no match.
 */
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join, resolve, dirname } from 'node:path'

const TTL_MS = 30_000
let snapshot = { at: 0, sessions: [] }

function dshHome() {
  return process.env.DSH_HOME ?? join(homedir(), '.dsh')
}

function normalize(path) {
  try { return resolve(String(path)).toLowerCase() } catch { return String(path).toLowerCase() }
}

async function readJson(path) {
  try { return JSON.parse(await readFile(path, 'utf8')) } catch { return undefined }
}

async function readArchived() {
  const workspace = await readJson(join(dshHome(), 'storages', 'workspace.json'))
  return new Set(workspace?.global?.archivedSessionIds ?? [])
}

/** All top-level sessions known to the projection cache, newest metadata wins. */
export async function sessionsIndex() {
  if (Date.now() - snapshot.at < TTL_MS && snapshot.sessions.length > 0) return snapshot.sessions
  const dir = join(dshHome(), 'storages', 'session_projcache', 'sessions')
  const sessions = []
  if (existsSync(dir)) {
    const archived = await readArchived()
    for (const file of await readdir(dir)) {
      if (!file.endsWith('.json')) continue
      const parsed = await readJson(join(dir, file))
      const record = parsed?.record
      const rows = record?.rows ?? {}
      // Main sessions carry an empty `subagent.val`; subagent sessions carry an identity.
      if (rows.subagent?.val?.identity !== undefined) continue
      const cwd = rows.workingDirectory?.val ?? record?.identity?.cwd
      if (typeof cwd !== 'string') continue
      const lastPromptAt = rows.sessionListMetadata?.val?.lastPromptAt ?? record?.identity?.createdAt ?? 0
      sessions.push({
        id: file.slice(0, -'.json'.length),
        cwd,
        title: rows.title?.val ?? null,
        lastPromptAt,
        archived: archived.has(file.slice(0, -'.json'.length)),
      })
    }
  }
  snapshot = { at: Date.now(), sessions }
  return sessions
}

/**
 * Find the newest session whose working directory is `projectPath`.
 * Archived sessions are only returned when nothing newer exists.
 * @returns the matching session, or undefined when the project has none.
 */
export async function findSessionForProject(projectPath) {
  if (typeof projectPath !== 'string') return undefined
  const target = normalize(projectPath)
  const matches = (await sessionsIndex())
    .filter((session) => normalize(session.cwd) === target)
    .sort((left, right) => right.lastPromptAt - left.lastPromptAt)
  return matches.find((session) => !session.archived) ?? matches[0]
}

/**
 * Sessions a user may pick from when a project has no direct match: those that
 * ran in the project, then those that ran in its parent workspace directory
 * (where Feishu-driven work usually happens).
 */
export async function sessionCandidatesForProject(projectPath, limit = 8) {
  if (typeof projectPath !== 'string') return []
  const target = normalize(projectPath)
  const root = normalize(dirname(projectPath))
  return (await sessionsIndex())
    .filter((session) => {
      const cwd = normalize(session.cwd)
      return cwd === target || cwd === root
    })
    .sort((left, right) => (Number(left.archived) - Number(right.archived)) || (right.lastPromptAt - left.lastPromptAt))
    .slice(0, limit)
}
