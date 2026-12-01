import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtemp, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { commitIdentity, hasPublished } from '../lib/git.js'
import { commitTicket, gitState, nextTicketState, preserveAndRollback, startDirtyProblem } from '../lib/dshloop.js'

/** A repository with one commit and a bare remote it tracks, as a cloned repo has. */
async function clonedRepo() {
  const root = await mkdtemp(join(tmpdir(), 'bmad-git-'))
  const remote = join(root, 'remote.git')
  const dir = join(root, 'work')
  spawnSync('git', ['init', '-q', '--bare', remote])
  spawnSync('git', ['init', '-q', dir])
  const git = (...args) => spawnSync('git', args, { cwd: dir, encoding: 'utf8' })
  git('config', 'user.name', 'Ada'); git('config', 'user.email', 'ada@example.com')
  await writeFile(join(dir, 'app.txt'), 'v1\n', 'utf8')
  git('add', '-A'); git('commit', '-q', '-m', 'base')
  git('remote', 'add', 'origin', remote)
  git('push', '-q', '-u', 'origin', 'HEAD:main')
  const head = () => git('rev-parse', 'HEAD').stdout.trim()
  return { dir, git, head }
}

test('commits only local since the baseline are folded into one ticket commit', async () => {
  const { dir, git, head } = await clonedRepo()
  const baseline = head()
  await writeFile(join(dir, 'app.txt'), 'v2\n', 'utf8')
  git('commit', '-q', '-am', 'feat: worker change')
  assert.equal(await hasPublished(dir, baseline), false)
  const committed = await commitTicket(dir, '1.1', 'One', { baseline })
  assert.equal(committed.ok, true, committed.error)
  assert.equal(committed.kept, false)
  assert.equal(git('rev-parse', 'HEAD~1').stdout.trim(), baseline, 'the local commit was not folded')
})

test('a pushed commit since the baseline is never rewritten: the ticket commit goes on top', async () => {
  const { dir, git, head } = await clonedRepo()
  const baseline = head()
  await writeFile(join(dir, 'app.txt'), 'v2\n', 'utf8')
  git('commit', '-q', '-am', 'feat: pushed mid-ticket')
  const pushed = head()
  git('push', '-q', 'origin', 'HEAD:main')
  await writeFile(join(dir, 'tail.txt'), 'tail\n', 'utf8')
  assert.equal(await hasPublished(dir, baseline), true)

  const committed = await commitTicket(dir, '1.1', 'One', { baseline })
  assert.equal(committed.ok, true, committed.error)
  assert.equal(committed.kept, true)
  assert.deepEqual(committed.replaced, [])
  assert.equal(git('rev-parse', 'HEAD~1').stdout.trim(), pushed, 'the pushed commit is no longer on the branch as it was')
  assert.match(git('log', '-1', '--format=%B').stdout, /Bmad-Ticket: 1\.1/)
  assert.equal(git('status', '--porcelain').stdout.trim(), '')
})

test('a pushed commit with nothing left to commit still gets the ticket\'s trailers', async () => {
  const { dir, git, head } = await clonedRepo()
  const baseline = head()
  await writeFile(join(dir, 'app.txt'), 'v2\n', 'utf8')
  git('commit', '-q', '-am', 'feat: all of it, pushed')
  const pushed = head()
  git('push', '-q', 'origin', 'HEAD:main')
  const committed = await commitTicket(dir, '1.1', 'One', { baseline })
  assert.equal(committed.ok, true, committed.error)
  assert.equal(committed.committed, true)
  assert.equal(git('rev-parse', 'HEAD~1').stdout.trim(), pushed)
  assert.match(git('log', '-1', '--format=%B').stdout, /already pushed[\s\S]*- feat: all of it, pushed[\s\S]*Bmad-Ticket: 1\.1/)
})

test('a failed attempt with a pushed commit is not rolled back', async () => {
  const { dir, git, head } = await clonedRepo()
  const start = nextTicketState(await gitState(dir), '1.1', 'One', null)
  await writeFile(join(dir, 'app.txt'), 'v2\n', 'utf8')
  git('commit', '-q', '-am', 'feat: pushed attempt')
  const pushed = head()
  git('push', '-q', 'origin', 'HEAD:main')
  const result = await preserveAndRollback(dir, start, '1.1')
  assert.equal(result.ok, false)
  assert.match(result.error, /已经推送/)
  assert.equal(head(), pushed, 'the branch was reset under a pushed commit')
})

test('when git cannot say whether commits were pushed, they count as pushed', async () => {
  const { dir } = await clonedRepo()
  assert.equal(await hasPublished(dir, 'not-a-revision'), true)
})

test('an adopted repository needs a clean tree whatever allowDirtyBaseline says', () => {
  assert.equal(startDirtyProblem({ dirty: true }, { allowDirtyBaseline: true }), undefined)
  assert.match(startDirtyProblem({ dirty: true }, { allowDirtyBaseline: true, adopted: true }), /git stash/)
  assert.equal(startDirtyProblem({ dirty: false }, { adopted: true }), undefined)
})

test('plugin commits carry the repository\'s identity, marked as BMAD; without one, BMAD\'s own', async (t) => {
  const { dir, git } = await clonedRepo()
  assert.deepEqual(await commitIdentity(dir), ['-c', 'user.name=Ada (BMAD)', '-c', 'user.email=ada@example.com'])
  git('config', '--unset', 'user.name'); git('config', '--unset', 'user.email')
  const empty = join(dir, '..', 'empty-gitconfig')
  await writeFile(empty, '', 'utf8')
  const saved = { global: process.env.GIT_CONFIG_GLOBAL, nosystem: process.env.GIT_CONFIG_NOSYSTEM }
  t.after(() => {
    for (const [key, value] of [['GIT_CONFIG_GLOBAL', saved.global], ['GIT_CONFIG_NOSYSTEM', saved.nosystem]]) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
  })
  process.env.GIT_CONFIG_GLOBAL = empty
  process.env.GIT_CONFIG_NOSYSTEM = '1'
  assert.deepEqual(await commitIdentity(dir, 'Orchestrator'), ['-c', 'user.name=BMAD Orchestrator', '-c', 'user.email=bmad-orchestrator@local'])
})
