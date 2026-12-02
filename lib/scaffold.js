/**
 * Project scaffolding: one task, one directory, one `_bmad/` install.
 */
import { createHash, randomUUID } from 'node:crypto'
import { mkdir, writeFile, readdir, rm } from 'node:fs/promises'
import { existsSync, realpathSync } from 'node:fs'
import { dirname, join, normalize } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { resolveSkillsRoot } from './paths.js'
import { failureReason, runCollect } from './loop.js'
import { commitIdentity, commitPath, currentBranch, inProgressOperation } from './git.js'
import { parseJsonish } from './progress.js'
import { BMAD_MODE_RULES } from './gate.js'

const DEFAULT_SKILLS_ROOT = join(homedir(), '.agents', 'skills')

function localDate() {
  const now = new Date()
  const pad = (n) => String(n).padStart(2, '0')
  return `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`
}

/** Turn a title into a filesystem- and URL-safe slug.
 *
 * A title with non-ASCII text, or one whose ASCII part is too short to identify
 * it, also gets a short content hash: `记账 App` must not compete with every
 * other "App" project for the same directory name.
 */
export function slugify(title) {
  const source = String(title || '')
  const ascii = source
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
  const needsTag = /[^\x00-\x7F]/.test(source) || ascii.length < 4
  const tag = needsTag ? `-${createHash('sha1').update(source).digest('hex').slice(0, 4)}` : ''
  return `${ascii.length > 0 ? ascii : 'task'}${tag}`.slice(0, 40)
}

async function ensureUniqueDir(root, base) {
  await mkdir(root, { recursive: true })
  for (let n = 1; n < 1000; n += 1) {
    const candidate = join(root, n === 1 ? base : `${base}-${n}`)
    try {
      await mkdir(candidate)
      return candidate
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
    }
  }
  throw new Error(`cannot reserve a directory name for ${base}`)
}

/** The plugin's answers where it has a preference; any other pending question takes BMAD's default. */
const PREFERRED_ANSWERS = { 'core-tools': { design_system: '' }, method: { repo_topology: 'monorepo' } }

/** BMAD's answers file for exactly the questions setup says are pending. */
function answersToml(pending) {
  const byModule = new Map()
  for (const question of pending) {
    const value = PREFERRED_ANSWERS[question.module]?.[question.key] ?? question.default ?? ''
    const lines = byModule.get(question.module) ?? []
    lines.push(`${question.key.split('.').map((part) => JSON.stringify(part)).join('.')} = ${JSON.stringify(String(value))}`)
    byModule.set(question.module, lines)
  }
  return [...byModule].flatMap(([module, lines]) => [`[modules.${JSON.stringify(module)}]`, ...lines]).join('\n') + '\n'
}

/**
 * Create the project directory, seed its documents, and install `_bmad/`.
 * Never throws for a failed sub-step: the caller receives a report so the agent
 * can decide whether to continue.
 */
export async function scaffoldProject({ projectsRoot, title, brief, mode, slug, bmadSkillPath }) {
  const bmadSkill = bmadSkillPath || join(DEFAULT_SKILLS_ROOT, 'bmad')
  const skillsRoot = bmadSkillPath ? resolveSkillsRoot(bmadSkillPath) : DEFAULT_SKILLS_ROOT
  const dir = await ensureUniqueDir(projectsRoot, `${localDate()}-${slug}`)
  const createdAt = new Date().toISOString()
  const warnings = []

  await writeFile(join(dir, 'TASK.md'), [
    `# ${title}`,
    '',
    `- 创建时间：${createdAt}`,
    `- 执行模式：${mode}`,
    `- 状态：created`,
    '',
    '## 原始需求',
    '',
    brief,
    '',
    '## 结果',
    '',
    '_（完成后由执行者补充：交付物、验证方式、遗留问题）_',
    '',
  ].join('\n'), 'utf8')

  await writeFile(join(dir, 'AGENTS.md'), [
    `# ${title} — 工作约定`,
    '',
    '本项目由 BMAD v7 驱动，`_bmad/` 已就绪，任务是 `TASK.md` 中的需求。',
    '',
    '## 执行顺序',
    '1. 先读 `TASK.md` 与 `_bmad/config.toml`。',
    '2. 需要拆解时用 `bmad-agent-po`（Sofia）建 ticket 树；需求没想清先找 `bmad-agent-pm`，架构要定先找 `bmad-agent-architect`。一次性小改可直接进实现。',
    '3. 怎么实现看项目的模式（`bmad_task_get` 会说现在是哪个）。两种做法都自带评审，做完不要再跑一遍 `bmad-code-review`。',
    '   - bmad 模式（用户在场，每一步由用户决定）：',
    ...BMAD_MODE_RULES.map((rule) => `     - ${rule}`),
    '   - loop 模式（用户要无人值守）：`bmad_loop_start` 一张张派 subagent 用 `bmad-build-auto` 做，`bmad_loop_checkpoint` 验收。',
    '4. 一个 epic 的 ticket 全部完成后，用 `bmad-retrospective` 做回顾，再由 `bmad-agent-po` 请用户确认关闭这个 epic。',
    '5. 收尾时把交付物、验证方式、遗留问题写进 `TASK.md` 的「结果」。',
    '',
    '## 边界',
    '- 不要修改 `_bmad/` 下自动生成的脚本与渲染文件。',
    '- 不要把密钥、令牌写进仓库。',
    '- 提交前确认 `git status` 只包含本任务相关改动。',
    '',
  ].join('\n'), 'utf8')

  await writeFile(join(dir, 'README.md'), `# ${title}\n\n${brief.split('\n')[0]}\n`, 'utf8')
  await writeFile(join(dir, '.gitignore'), [
    'node_modules/',
    '.env',
    '.env.*',
    'dist/',
    'build/',
    '.venv/',
    '__pycache__/',
    '*.pyc',
    '.pytest_cache/',
    '.mypy_cache/',
    'coverage/',
    '*.egg-info/',
    '*.log',
    '.DS_Store',
    '',
  ].join('\n'), 'utf8')

  const git = await runCollect('git', ['init', '-q'], { cwd: dir, timeoutMs: 30_000 })
  if (!git.ok) warnings.push(`git init 失败：${failureReason(git)}`)

  const setup = await installBmad(dir, bmadSkill, skillsRoot, { standalone: true })
  if (!setup.ok) warnings.push(setup.error)

  return { dir, createdAt, warnings, bmadInstalled: setup.ok }
}

/**
 * Since BMAD 7.1 a repository inherits config from a workspace `_bmad/` above
 * it (any parent folder, or `git config bmad.workspace`). A project this plugin
 * creates is one task in one repository, so it opts out with BMAD's own switch,
 * `core.standalone`. Written before setup runs: setup then stamps the project's
 * own `output_folder` instead of leaving it to the workspace.
 */
async function writeStandalone(dir) {
  const file = join(dir, '_bmad', 'custom', 'config.toml')
  if (existsSync(file)) return
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, [
    '# One task, one repository: do not inherit a BMAD workspace from a parent folder.',
    '[core]',
    'standalone = true',
    '',
  ].join('\n'), 'utf8')
}

const INHERITABLE = ['core.output_folder', 'core.active_initiative']

/**
 * Why BMAD's config for `dir` is not the repository's own, or undefined.
 *
 * The loop and the panel read `<dir>/_bmad-output/` and the repository's own
 * `active_initiative`. When a workspace above supplies either one, BMAD's
 * skills work on a tree outside the repository that the loop cannot verify or
 * commit. BMAD is asked twice, with and without the workspace, rather than
 * re-implementing its lookup here. An install from before 7.1 has no
 * `--no-workspace` and no inheritance either, so a failed read is no problem.
 */
export async function workspaceProblem(dir) {
  const bin = join(dir, '_bmad', 'scripts', 'resolve_config.py')
  if (!existsSync(bin)) return undefined
  const read = async (extra) => {
    const out = await runCollect('uv', [
      'run', bin, '--project-root', dir, ...INHERITABLE.flatMap((key) => ['--key', key]), ...extra,
    ], { cwd: dir, timeoutMs: 60_000 })
    if (!out.ok) return undefined
    // resolve_config.py pretty-prints one JSON object on stdout.
    try {
      const parsed = JSON.parse(out.stdout.slice(out.stdout.indexOf('{')))
      return parsed !== null && typeof parsed === 'object' ? parsed : undefined
    } catch {
      return undefined
    }
  }
  const [merged, own] = await Promise.all([read([]), read(['--no-workspace'])])
  if (merged === undefined || own === undefined) return undefined
  const inherited = INHERITABLE.filter((key) => JSON.stringify(merged[key] ?? null) !== JSON.stringify(own[key] ?? null))
  if (inherited.length === 0) return undefined
  return [
    `这个仓库的 BMAD 配置有一部分来自上层的共享工作区：${inherited.map((key) => `${key} = ${JSON.stringify(merged[key] ?? null)}`).join('，')}。`,
    'BMAD 7.1 起，上层目录里的 `_bmad/`（或 `git config bmad.workspace` 指向的目录）会被仓库继承；这样 ticket 和计划会写到仓库外面，loop 没法校验和提交，看板也读不到。',
    `要在这个仓库上用，请在 ${join(dir, '_bmad', 'custom', 'config.toml')} 的 [core] 里写 standalone = true（BMAD 自己的开关：这个仓库不继承上层工作区；文件没有就新建），再重试。`,
  ].join('\n')
}

/**
 * Run BMAD's own `bmad setup` in `dir`, following its protocol: ask which
 * config questions are pending (`--list-config-questions`), answer exactly
 * those, then set up. Setup is idempotent: it installs a missing `_bmad/`,
 * repairs a partial or stale one and reports a current one as it is, never
 * touching the `custom/` layer. `status` is its answer: created | repaired | current.
 */
async function installBmad(dir, bmadSkill, skillsRoot, { standalone = false } = {}) {
  if (!existsSync(bmadSkill)) return { ok: false, error: `未找到 BMAD 技能目录：${bmadSkill}` }
  if (standalone) await writeStandalone(dir)
  const setup = (extra) => runCollect('uv', [
    'run', '--no-cache', join(bmadSkill, 'scripts', 'setup.py'),
    '--project-root', dir,
    '--skill', bmadSkill,
    '--root', skillsRoot,
    ...extra,
  ], { cwd: dir, timeoutMs: 240_000 })

  const listed = await setup(['--list-config-questions'])
  const pending = listed.ok ? jsonArray(listed.stdout) : undefined
  if (pending === undefined) return { ok: false, error: `bmad setup 列不出待答的配置问题：${failureReason(listed)}` }
  let result
  if (pending.length === 0) {
    result = await setup([])
  } else {
    const answers = join(tmpdir(), `bmad-answers-${randomUUID()}.toml`)
    await writeFile(answers, answersToml(pending), 'utf8')
    try {
      result = await setup(['--module-answers', answers])
    } finally {
      await rm(answers, { force: true })
    }
  }
  if (!result.ok) return { ok: false, error: `bmad setup 失败：${failureReason(result)}` }
  const status = parseJsonish(result.stdout)?.status
  const overrideWritten = await writeBuildAutoOverride(dir)
  return { ok: true, status: ['created', 'repaired', 'current'].includes(status) ? status : 'created', overrideWritten }
}

/** The JSON array a script printed as its last line, or undefined. */
function jsonArray(text) {
  const line = String(text).trim().split(/\r?\n/).reverse().find((item) => item.trim().startsWith('['))
  try {
    const value = JSON.parse(line ?? '')
    return Array.isArray(value) ? value : undefined
  } catch {
    return undefined
  }
}

const comparable = (path) => {
  const flat = normalize(String(path)).replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? flat.toLowerCase() : flat
}

/** The same directory, spelled however git or the user spelled it. */
export function samePath(a, b) {
  return comparable(a) === comparable(b)
}

/** `inner` sits somewhere below `outer`. */
export function isInside(inner, outer) {
  return comparable(inner).startsWith(`${comparable(outer)}/`)
}

/** The directory as the file system resolves it (junctions, symlinks, 8.3 names). */
function realPath(path) {
  try {
    return realpathSync.native(path)
  } catch {
    return path
  }
}

/**
 * Why `dir` cannot be adopted as it is, or undefined. Nothing is written: the
 * repository must be a git work tree root, on a branch, with at least one
 * commit and no merge or rebase left half-done, because the loop measures
 * every ticket against git and commits it there.
 */
export async function repositoryProblem(dir) {
  if (!existsSync(dir)) return `目录不存在：${dir}`
  const top = await runCollect('git', ['rev-parse', '--show-toplevel'], { cwd: dir, timeoutMs: 15_000 })
  if (!top.ok) {
    return [
      `${dir} 不是 git 仓库。`,
      'BMAD 的 loop 靠 git 判断每张 ticket 有没有真的做、并把它提交成一个 commit，所以要先有仓库。',
      '请用户自己 git init、配好 .gitignore、做第一次提交后再接入；插件不替用户做第一次提交，免得把 .env 之类不该进仓库的文件提交进去。',
    ].join('\n')
  }
  const root = top.stdout.trim()
  if (!samePath(realPath(root), realPath(dir))) return `${dir} 是仓库 ${normalize(root)} 里的子目录。BMAD 装在仓库根目录，请用 ${normalize(root)} 接入。`
  const head = await runCollect('git', ['rev-parse', '--verify', '-q', 'HEAD'], { cwd: dir, timeoutMs: 15_000 })
  if (!head.ok) return `${dir} 还没有任何提交。请用户先做第一次提交，再接入。`
  const operation = await inProgressOperation(dir)
  if (operation !== undefined) return `仓库里有一次没做完的 ${operation}。请用户先完成它或 git ${operation.split(' ')[0]} --abort，再接入；否则 BMAD 的文件会被并进这次 ${operation}。`
  if (await currentBranch(dir) === undefined) return '仓库的 HEAD 不在任何分支上（detached HEAD）。loop 的提交要落在分支上，请用户先 git switch 到要用的分支，再接入。'
  return undefined
}

/**
 * Bring BMAD into an existing repository in place, all or nothing: BMAD's own
 * setup installs or repairs `_bmad/`, and only `_bmad/` is committed (BMAD
 * intends it to be tracked). If that commit is refused (a hook, signing), a
 * fresh install is removed again and the repository is as it was. The user's
 * files, ignore rules and other edits are never touched.
 *
 * Whether the repository shares a BMAD workspace is the user's choice, so it
 * is never made standalone here: one that inherits from a workspace is refused
 * with the reason. An existing install is asked before setup touches it, a
 * fresh one right after setup, and then removed again.
 */
export async function adoptProject({ dir, bmadSkillPath }) {
  const bmadSkill = bmadSkillPath || join(DEFAULT_SKILLS_ROOT, 'bmad')
  const skillsRoot = bmadSkillPath ? resolveSkillsRoot(bmadSkillPath) : DEFAULT_SKILLS_ROOT
  const bmadDir = join(dir, '_bmad')
  const existed = existsSync(bmadDir)
  const undo = async () => { if (!existed) await rm(bmadDir, { recursive: true, force: true }) }
  if (existed) {
    const shared = await workspaceProblem(dir)
    if (shared !== undefined) return { ok: false, error: shared }
  }
  const setup = await installBmad(dir, bmadSkill, skillsRoot)
  if (!setup.ok) {
    await undo()
    return { ok: false, error: setup.error }
  }
  if (!existed) {
    const shared = await workspaceProblem(dir)
    if (shared !== undefined) {
      await undo()
      return { ok: false, error: `${shared}\n刚装的 _bmad/ 已删掉，仓库保持原样。` }
    }
  }
  const message = existed ? 'chore(bmad): update BMAD v7 setup' : 'chore(bmad): install BMAD v7'
  const committed = await commitPath(dir, '_bmad', message, { role: 'Orchestrator' })
  if (!committed.ok) {
    await undo()
    return {
      ok: false,
      error: existed
        ? `BMAD setup 更新了 _bmad/，但提交被拒绝：${committed.error}。改动留在工作区，请用户处理后自己提交，再重新接入。`
        : `_bmad/ 的提交被拒绝：${committed.error}。已删掉刚装的 _bmad/，仓库保持原样。`,
    }
  }
  return { ok: true, installed: !existed, status: setup.status, overrideWritten: setup.overrideWritten, committed }
}

/**
 * BMAD ships `bmad-build-auto` with `review = "quick"`: every ticket gets one
 * quick lens however large it is. `auto` follows the route the skill picks, so
 * a large (`full`) change gets the thorough lenses. Written as BMAD's project
 * customization layer, never over a file a person already wrote.
 */
export async function writeBuildAutoOverride(dir) {
  const file = join(dir, '_bmad', 'custom', 'bmad-build-auto.toml')
  if (existsSync(file)) return false
  await mkdir(dirname(file), { recursive: true })
  await writeFile(file, [
    '# bmad-build-auto overrides for this project (BMAD customization layer).',
    '# review: none | quick | thorough | auto. auto = quick for a oneshot change, thorough for a full one.',
    '[workflow]',
    'review = "auto"',
    '',
  ].join('\n'), 'utf8')
  return true
}

/** Commit the scaffold so every loop run has a baseline to diff against. */
export async function commitBaseline(dir) {
  const add = await runCollect('git', ['add', '-A'], { cwd: dir, timeoutMs: 60_000 })
  if (!add.ok) return { ok: false, error: failureReason(add) }
  const commit = await runCollect('git', [
    ...await commitIdentity(dir, 'Orchestrator'),
    'commit', '-q', '--allow-empty', '-m', 'chore: scaffold project',
  ], { cwd: dir, timeoutMs: 60_000 })
  return commit.ok ? { ok: true } : { ok: false, error: failureReason(commit) }
}

/** List project entries, used by the task view to show what exists on disk. */
export async function projectEntries(dir) {
  try {
    const entries = await readdir(dir, { withFileTypes: true })
    return entries.map((entry) => (entry.isDirectory() ? `${entry.name}/` : entry.name))
  } catch {
    return []
  }
}
