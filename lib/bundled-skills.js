/**
 * The BMAD v7 skills shipped inside this plugin.
 *
 * DSH lets a plugin contribute skills without touching `~/.agents/skills`:
 * a provider reports catalog entries and loads bodies on demand. The skills are
 * copied from `bmad-code-org/BMAD-METHOD` (MIT) into `<plugin>/skills/`; refresh
 * them by re-copying that tree. Their `SKILL.md` files reference a `{skill-root}`
 * directory, so each candidate carries its own directory as `resourceBase`.
 */
import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const PACKAGE_ROOT = dirname(dirname(fileURLToPath(import.meta.url)))

/** Absolute path of the bundled skill tree. */
export const BUNDLED_SKILLS_DIR = join(PACKAGE_ROOT, 'skills')

const PROVIDER_NAME = 'bmad-bundled'
const RANK = 600

function unquote(value) {
  const text = String(value ?? '').trim()
  if (text.length >= 2 && text.startsWith("'") && text.endsWith("'")) return text.slice(1, -1).replaceAll("''", "'")
  if (text.length >= 2 && text.startsWith('"') && text.endsWith('"')) return text.slice(1, -1).replaceAll('\\"', '"')
  return text
}

/** Split a `SKILL.md` into its YAML-ish frontmatter fields and the body. */
export function parseSkillFile(text) {
  const source = String(text ?? '')
  if (!source.startsWith('---')) return { fields: {}, body: source }
  const end = source.indexOf('\n---', 3)
  if (end === -1) return { fields: {}, body: source }
  const header = source.slice(3, end)
  const body = source.slice(end + 4).replace(/^\r?\n/, '')
  const fields = {}
  const lines = header.split(/\r?\n/)
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[index])
    if (match === null) continue
    let value = match[2].trim()
    // YAML block scalars (`>-`, `|`, ...) continue on the indented lines below.
    if (/^[|>][-+]?$/.test(value)) {
      const folded = value.startsWith('>')
      const block = []
      let cursor = index + 1
      while (cursor < lines.length && (lines[cursor].trim() === '' || /^\s+/.test(lines[cursor]))) {
        block.push(lines[cursor].replace(/^\s+/, ''))
        cursor += 1
      }
      index = cursor - 1
      value = folded ? block.join(' ').replace(/\s+/g, ' ').trim() : block.join('\n').trim()
    } else {
      value = unquote(value)
    }
    fields[match[1]] = value
  }
  return { fields, body }
}

function booleanValue(value, fallback) {
  if (value === undefined) return fallback
  const text = String(value).trim().toLowerCase()
  if (['true', 'yes', 'on', '1'].includes(text)) return true
  if (['false', 'no', 'off', '0'].includes(text)) return false
  return fallback
}

/** Read one skill directory into a catalog record; `undefined` when unusable. */
export async function readSkill(dir) {
  const file = join(dir, 'SKILL.md')
  if (!existsSync(file)) return undefined
  try {
    const text = await readFile(file, 'utf8')
    const { fields, body } = parseSkillFile(text)
    const name = fields.name
    const description = fields.description
    if (typeof name !== 'string' || name.length === 0) return undefined
    if (typeof description !== 'string' || description.length === 0) return undefined
    return {
      dir,
      file,
      name,
      description,
      whenToUse: fields.whenToUse || undefined,
      body,
      invocation: {
        modelInvocable: booleanValue(fields['disable-model-invocation'], false) === true ? false : true,
        userInvocable: booleanValue(fields['user-invocable'], true) !== false,
      },
    }
  } catch {
    return undefined
  }
}

/** All bundled skills, sorted by name. */
export async function scanBundledSkills(root = BUNDLED_SKILLS_DIR) {
  if (!existsSync(root)) return []
  const skills = []
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const skill = await readSkill(join(root, entry.name))
    if (skill !== undefined) skills.push(skill)
  }
  return skills.sort((left, right) => left.name.localeCompare(right.name))
}

/**
 * A DSH skill provider over the bundled tree.
 * @returns an object accepted by `ctx.skills.registerProvider`.
 */
export function createBundledSkillProvider({ root = BUNDLED_SKILLS_DIR, provider = PROVIDER_NAME } = {}) {
  return {
    name: provider,
    async list() {
      return (await scanBundledSkills(root)).map((skill) => ({
        name: skill.name,
        description: skill.description,
        whenToUse: skill.whenToUse,
        invocation: skill.invocation,
        source: 'bundled',
        provider,
        path: skill.file,
        resourceBase: { kind: 'directory', path: skill.dir },
        rank: RANK,
        locator: { file: skill.file, dir: skill.dir },
      }))
    },
    async get(candidate) {
      const text = await readFile(candidate.locator.file, 'utf8')
      const { body } = parseSkillFile(text)
      return {
        name: candidate.name,
        description: candidate.description,
        whenToUse: candidate.whenToUse,
        invocation: candidate.invocation,
        source: 'bundled',
        provider,
        path: candidate.path,
        resourceBase: candidate.resourceBase,
        content: body,
      }
    },
  }
}

/** Register the bundled skills on the host skill registry; no-op without it. */
export function registerBundledSkills(ctx) {
  ctx.inject(['skills'], (sub) => {
    try {
      const dispose = sub.skills.registerProvider(() => createBundledSkillProvider())
      return () => dispose?.()
    } catch (error) {
      ctx.logger?.warn?.(`bmad-orchestrator: bundled skills not registered: ${error?.message ?? error}`)
    }
  })
}
