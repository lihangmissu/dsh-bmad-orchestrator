import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scaffoldProject, writeBuildAutoOverride } from '../lib/scaffold.js'
import { readFile } from 'node:fs/promises'

test('a fresh project ignores caches and secrets but leaves _bmad/ to BMAD\'s own ignores', async () => {
  const projectsRoot = await mkdtemp(join(tmpdir(), 'bmad-scaffold-'))
  const result = await scaffoldProject({
    projectsRoot,
    title: 'Ignore check',
    brief: 'verify the seeded .gitignore',
    mode: 'bmad',
    slug: 'ignore-check',
    bmadSkillPath: join(projectsRoot, 'missing-bmad-skill'),
  })
  assert.equal(result.bmadInstalled, false)
  const ignore = await readFile(join(result.dir, '.gitignore'), 'utf8')
  for (const line of ['node_modules/', '.env', '*.pyc', '.pytest_cache/', '__pycache__/', '.DS_Store']) {
    assert.ok(ignore.split('\n').includes(line), `missing ${line}`)
  }
  assert.ok(!ignore.split('\n').some((line) => line.startsWith('_bmad')), 'the scaffold hides _bmad/ from git')
})

test('bmad-build-auto review follows the route, and an existing override is left alone', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-scaffold-'))
  const file = join(dir, '_bmad', 'custom', 'bmad-build-auto.toml')
  assert.equal(await writeBuildAutoOverride(dir), true)
  assert.match(await readFile(file, 'utf8'), /^\[workflow\]\nreview = "auto"$/m)

  await writeFile(file, '[workflow]\nreview = "thorough"\n', 'utf8')
  assert.equal(await writeBuildAutoOverride(dir), false)
  assert.equal(await readFile(file, 'utf8'), '[workflow]\nreview = "thorough"\n')
})

import { mkdir } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import { dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { adoptProject, commitBaseline, isInside, repositoryProblem, samePath, workspaceProblem } from '../lib/scaffold.js'

const gitIn = (dir) => (...args) => spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', ...args], { cwd: dir, encoding: 'utf8' })

test('paths compare the way the filesystem does', () => {
  assert.ok(samePath('/a/b/', '/a/b'))
  assert.ok(isInside('/a/b/c', '/a/b'))
  assert.ok(!isInside('/a/bc', '/a/b'), 'a sibling with a longer name is not inside')
  assert.ok(!isInside('/a/b', '/a/b'), 'a folder is not inside itself')
  if (process.platform === 'win32') {
    assert.ok(samePath('C:\\Code\\Shop', 'c:/code/shop'))
  }
})

test('only a git work tree root with a commit can be adopted', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bmad-adopt-check-'))
  assert.match(await repositoryProblem(join(root, 'missing')), /目录不存在/)
  assert.match(await repositoryProblem(root), /不是 git 仓库/)
  const git = gitIn(root)
  git('init', '-q')
  assert.match(await repositoryProblem(root), /还没有任何提交/)
  await writeFile(join(root, 'a.txt'), 'a\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'one')
  await mkdir(join(root, 'sub'))
  assert.match(await repositoryProblem(join(root, 'sub')), /子目录/)
  assert.equal(await repositoryProblem(root), undefined)
})

test('a failed BMAD install leaves nothing behind in the repository', async () => {
  const root = await mkdtemp(join(tmpdir(), 'bmad-adopt-fail-'))
  const result = await adoptProject({ dir: root, bmadSkillPath: join(root, 'missing-bmad-skill') })
  assert.equal(result.ok, false)
  assert.match(result.error, /未找到 BMAD 技能目录/)
  assert.ok(!existsSync(join(root, '_bmad')))
})

const BMAD_SKILL = join(dirname(dirname(fileURLToPath(import.meta.url))), 'skills', 'bmad')

/** A repository with one commit, an identity, and no global ignore rules leaking in. */
async function userRepo(prefix) {
  const root = await mkdtemp(join(tmpdir(), prefix))
  const git = gitIn(root)
  git('init', '-q')
  await writeFile(join(root, 'no-excludes'), '', 'utf8')
  git('config', 'core.excludesFile', join(root, 'no-excludes'))
  git('config', 'user.name', 'Ada')
  git('config', 'user.email', 'ada@example.com')
  await writeFile(join(root, 'app.txt'), 'v1\n', 'utf8')
  git('add', 'app.txt'); git('commit', '-q', '-m', 'theirs')
  return { root, git }
}

test('a scaffolded project commits _bmad/ like BMAD intends, and the tree is clean after the baseline', { timeout: 240_000 }, async () => {
  const projectsRoot = await mkdtemp(join(tmpdir(), 'bmad-scaffold-real-'))
  const result = await scaffoldProject({ projectsRoot, title: 'Tracked', brief: 'b', mode: 'bmad', slug: 'tracked', bmadSkillPath: BMAD_SKILL })
  assert.equal(result.bmadInstalled, true, result.warnings?.join('; '))
  const git = gitIn(result.dir)
  await writeFile(join(projectsRoot, 'no-excludes'), '', 'utf8')
  git('config', 'core.excludesFile', join(projectsRoot, 'no-excludes'))
  assert.equal((await commitBaseline(result.dir)).ok, true)
  const tracked = git('ls-files').stdout.split('\n')
  assert.ok(tracked.includes('_bmad/config.toml'), 'the team config is not committed')
  assert.ok(tracked.includes('_bmad/custom/bmad-build-auto.toml'), 'the review override is not committed')
  assert.ok(tracked.includes('_bmad/custom/config.toml'), 'the standalone switch is not committed')
  const agents = await readFile(join(result.dir, 'AGENTS.md'), 'utf8')
  assert.match(agents, /bmad 模式（用户在场，每一步由用户决定）/)
  assert.match(agents, /然后停下，等用户说开始；不要自己开工/)
  assert.match(agents, /不要把整张 ticket 交给 subagent/)
  assert.match(agents, /loop 模式（用户要无人值守）：`bmad_loop_start`/)
  assert.ok(!tracked.some((path) => path.endsWith('.user.toml') || path.startsWith('_bmad/render/') && !path.endsWith('.gitignore')), 'personal or rendered files were committed')
  assert.ok(!existsSync(join(result.dir, '.bmad-answers.toml')), 'the setup answers file was left in the project')
  assert.equal(git('status', '--porcelain').stdout.trim(), '')
})

test('adopting installs BMAD with its own setup and commits only _bmad/, as the user', { timeout: 240_000 }, async () => {
  const { root, git } = await userRepo('bmad-adopt-fresh-')
  await writeFile(join(root, 'app.txt'), 'v2\n', 'utf8')
  git('add', 'app.txt')
  const result = await adoptProject({ dir: root, bmadSkillPath: BMAD_SKILL })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.status, 'created')
  assert.equal(result.committed.committed, true)
  assert.ok(git('show', '--name-only', '--format=', 'HEAD').stdout.trim().split('\n').every((path) => path.startsWith('_bmad/')))
  assert.equal(git('log', '-1', '--format=%an <%ae>|%s').stdout.trim(), 'Ada (BMAD) <ada@example.com>|chore(bmad): install BMAD v7')
  assert.match(git('status', '--porcelain').stdout, /^M  app\.txt$/m, 'the staged edit of the user stays staged and uncommitted')
  const again = await adoptProject({ dir: root, bmadSkillPath: BMAD_SKILL })
  assert.equal(again.status, 'current')
  assert.equal(again.committed.committed, false)
})

test('a partial _bmad is repaired by BMAD setup, keeping its custom layer', { timeout: 240_000 }, async () => {
  const { root, git } = await userRepo('bmad-adopt-partial-')
  await mkdir(join(root, '_bmad', 'custom'), { recursive: true })
  await writeFile(join(root, '_bmad', 'custom', 'bmad-build.toml'), '# theirs\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'half a bmad')
  const result = await adoptProject({ dir: root, bmadSkillPath: BMAD_SKILL })
  assert.equal(result.ok, true, result.error)
  assert.equal(result.status, 'repaired')
  assert.ok(existsSync(join(root, '_bmad', 'config.toml')))
  assert.equal(await readFile(join(root, '_bmad', 'custom', 'bmad-build.toml'), 'utf8'), '# theirs\n')
  assert.equal(git('log', '-1', '--format=%s').stdout.trim(), 'chore(bmad): update BMAD v7 setup')
})

test('an ignored _bmad is not forced into a commit, and the rule is named', { timeout: 240_000 }, async () => {
  const { root, git } = await userRepo('bmad-adopt-ignored-')
  await writeFile(join(root, '.gitignore'), '_bmad/\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'ignore bmad')
  const result = await adoptProject({ dir: root, bmadSkillPath: BMAD_SKILL })
  assert.equal(result.ok, true, result.error)
  assert.match(String(result.committed.ignored), /\.gitignore:1:_bmad\//)
  assert.equal(git('log', '-1', '--format=%s').stdout.trim(), 'ignore bmad')
})

test('a commit refused by a hook leaves the repository as it was', { timeout: 240_000 }, async () => {
  const { root, git } = await userRepo('bmad-adopt-hook-')
  await writeFile(join(root, '.git', 'hooks', 'pre-commit'), '#!/bin/sh\necho "blocked by team policy" >&2\nexit 1\n', { encoding: 'utf8', mode: 0o755 })
  const result = await adoptProject({ dir: root, bmadSkillPath: BMAD_SKILL })
  assert.equal(result.ok, false)
  assert.match(result.error, /blocked by team policy/)
  assert.ok(!existsSync(join(root, '_bmad')), 'the fresh install is removed again')
  assert.equal(git('status', '--porcelain', '--untracked-files=no').stdout.trim(), '', 'nothing is left staged')
  assert.equal(git('log', '--format=%s').stdout.trim(), 'theirs')
})

test('under a BMAD workspace: a new project keeps to itself, an adopted repository must opt out first', { timeout: 480_000 }, async () => {
  // BMAD 7.1 lets a repository inherit config from a `_bmad/` in any parent folder.
  const root = await mkdtemp(join(tmpdir(), 'bmad-workspace-'))
  const workspace = await scaffoldProject({ projectsRoot: root, title: 'Workspace', brief: 'b', mode: 'bmad', slug: 'workspace', bmadSkillPath: BMAD_SKILL })
  assert.equal(workspace.bmadInstalled, true, workspace.warnings?.join('; '))

  const created = await scaffoldProject({ projectsRoot: workspace.dir, title: 'Inside', brief: 'b', mode: 'bmad', slug: 'inside', bmadSkillPath: BMAD_SKILL })
  assert.equal(created.bmadInstalled, true, created.warnings?.join('; '))
  assert.match(await readFile(join(created.dir, '_bmad', 'custom', 'config.toml'), 'utf8'), /^standalone = true$/m)
  assert.match(await readFile(join(created.dir, '_bmad', 'config.toml'), 'utf8'), /^output_folder = /m, 'setup left the output folder to the workspace')
  assert.equal(await workspaceProblem(created.dir), undefined)

  const repo = join(workspace.dir, 'theirs')
  await mkdir(repo)
  const git = gitIn(repo)
  git('init', '-q')
  git('config', 'user.name', 'Ada'); git('config', 'user.email', 'ada@example.com')
  await writeFile(join(repo, 'app.txt'), 'v1\n', 'utf8')
  git('add', 'app.txt'); git('commit', '-q', '-m', 'theirs')
  const refused = await adoptProject({ dir: repo, bmadSkillPath: BMAD_SKILL })
  assert.equal(refused.ok, false)
  assert.match(refused.error, /共享工作区/)
  assert.match(refused.error, /core\.output_folder/)
  assert.match(refused.error, /standalone = true/)
  assert.ok(!existsSync(join(repo, '_bmad')), 'the fresh install is removed again')
  assert.equal(git('log', '--format=%s').stdout.trim(), 'theirs')

  await mkdir(join(repo, '_bmad', 'custom'), { recursive: true })
  await writeFile(join(repo, '_bmad', 'custom', 'config.toml'), '[core]\nstandalone = true\n', 'utf8')
  const adopted = await adoptProject({ dir: repo, bmadSkillPath: BMAD_SKILL })
  assert.equal(adopted.ok, true, adopted.error)
  assert.equal(await workspaceProblem(repo), undefined)
})

test('a folder without a BMAD install has no workspace problem', async () => {
  assert.equal(await workspaceProblem(await mkdtemp(join(tmpdir(), 'bmad-no-install-'))), undefined)
})

test('a repository mid-merge or on a detached HEAD is not adopted', async () => {
  const { root, git } = await userRepo('bmad-adopt-state-')
  git('checkout', '-q', '-b', 'side')
  await writeFile(join(root, 'app.txt'), 'side\n', 'utf8')
  git('commit', '-qam', 'side')
  git('checkout', '-q', '-')
  await writeFile(join(root, 'app.txt'), 'main\n', 'utf8')
  git('commit', '-qam', 'main')
  git('merge', '-q', 'side')
  assert.match(await repositoryProblem(root), /没做完的 merge/)
  git('merge', '--abort')
  git('checkout', '-q', '--detach')
  assert.match(await repositoryProblem(root), /detached HEAD/)
})

