/**
 * Project scaffolding: one task, one directory, one `_bmad/` install.
 */
import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, writeFile, readdir, rm } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { homedir } from 'node:os'
import { resolveSkillsRoot } from './paths.js'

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

function run(command, args, options = {}) {
  return new Promise((resolve) => {
    const child = spawn(command, args, {
      cwd: options.cwd,
      windowsHide: true,
      env: process.env,
      shell: false,
    })
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish({ ok: false, code: null, stdout, stderr: `${stderr}\n[timeout after ${options.timeoutMs} ms]` })
    }, options.timeoutMs ?? 120_000)
    child.stdout?.on('data', (chunk) => { stdout += chunk })
    child.stderr?.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => finish({ ok: false, code: null, stdout, stderr: String(error) }))
    child.on('close', (code) => finish({ ok: code === 0, code, stdout, stderr }))
  })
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

function answersToml() {
  return [
    '[modules."core-tools"]',
    '"design_system" = ""',
    '[modules."method"]',
    '"repo_topology" = "monorepo"',
    '',
  ].join('\n')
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
    '2. 需要拆解时用 `bmad-agent-po`（Sofia）建 ticket 树；一次性小任务可直接进实现。',
    '3. 实现用 `bmad-build`（有人在场）或 `bmad-build-auto`（无人值守）。',
    '4. 交付前用 `bmad-code-review` 跑评审，把结论写回 `TASK.md` 的「结果」。',
    '',
    '## 边界',
    '- 不要修改 `_bmad/` 下自动生成的脚本与渲染文件。',
    '- 不要把密钥、令牌写进仓库。',
    '- 提交前确认 `git status` 只包含本任务相关改动。',
    '',
  ].join('\n'), 'utf8')

  await writeFile(join(dir, 'README.md'), `# ${title}\n\n${brief.split('\n')[0]}\n`, 'utf8')
  await writeFile(join(dir, '.gitignore'), [
    '_bmad/',
    '.bmad-answers.toml',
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

  const git = await run('git', ['init', '-q'], { cwd: dir, timeoutMs: 30_000 })
  if (!git.ok) warnings.push(`git init 失败：${git.stderr.trim().split('\n')[0] || 'unknown error'}`)

  if (existsSync(bmadSkill)) {
    const answers = join(dir, '.bmad-answers.toml')
    await writeFile(answers, answersToml(), 'utf8')
    const setup = await run('uv', [
      'run', '--no-cache', join(bmadSkill, 'scripts', 'setup.py'),
      '--project-root', dir,
      '--skill', bmadSkill,
      '--root', skillsRoot,
      '--module-answers', answers,
    ], { cwd: dir, timeoutMs: 240_000 })
    await rm(answers, { force: true })
    if (!setup.ok) {
      warnings.push(`bmad setup 失败：${(setup.stderr || setup.stdout).trim().split('\n').slice(-3).join(' ')}`)
    }
  } else {
    warnings.push(`未找到 BMAD 技能目录：${bmadSkill}`)
  }

  return { dir, createdAt, warnings, bmadInstalled: existsSync(join(dir, '_bmad')) }
}

/** Commit the scaffold so every loop run has a baseline to diff against. */
export async function commitBaseline(dir) {
  const add = await run('git', ['add', '-A'], { cwd: dir, timeoutMs: 60_000 })
  if (!add.ok) return { ok: false, error: add.stderr.trim().split('\n')[0] }
  const commit = await run('git', [
    '-c', 'user.name=BMAD Orchestrator',
    '-c', 'user.email=bmad-orchestrator@local',
    'commit', '-q', '--allow-empty', '-m', 'chore: scaffold project',
  ], { cwd: dir, timeoutMs: 60_000 })
  return commit.ok ? { ok: true } : { ok: false, error: commit.stderr.trim().split('\n')[0] }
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
