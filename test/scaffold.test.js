import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { scaffoldProject } from '../lib/scaffold.js'
import { readFile } from 'node:fs/promises'

test('a fresh project gets a gitignore that keeps generated BMAD out of commits', async () => {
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
  for (const line of ['_bmad/', '.bmad-answers.toml', 'node_modules/', '.env', '*.pyc', '.pytest_cache/', '__pycache__/', '.DS_Store']) {
    assert.ok(ignore.split('\n').includes(line), `missing ${line}`)
  }
})
