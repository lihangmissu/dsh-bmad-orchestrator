import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  BUNDLED_SKILLS_DIR, createBundledSkillProvider, parseSkillFile, readSkill, registerBundledSkills, scanBundledSkills,
} from '../lib/bundled-skills.js'

test('skill frontmatter is parsed with quoted values and booleans', () => {
  const parsed = parseSkillFile([
    '---',
    "name: demo-skill",
    "description: 'A demo with ''quotes'''",
    'disable-model-invocation: yes',
    'user-invocable: off',
    '---',
    '# Body',
  ].join('\n'))
  assert.equal(parsed.fields.name, 'demo-skill')
  assert.equal(parsed.fields.description, "A demo with 'quotes'")
  assert.match(parsed.body, /# Body/)
})

test('the plugin ships the BMAD v7 skills', async () => {
  const skills = await scanBundledSkills()
  assert.equal(skills.length, 26)
  const names = new Set(skills.map((skill) => skill.name))
  for (const name of ['bmad', 'bmad-build', 'bmad-build-auto', 'bmad-review', 'bmod-method', 'bmod-core-tools']) {
    assert.ok(names.has(name), `${name} missing`)
  }
  assert.equal(names.size, skills.length, 'duplicate skill names')
  for (const skill of skills) assert.ok(skill.body.trim().length > 0, `${skill.name} has no body`)
})

test('a bundled skill can be read from a directory', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-skill-'))
  await mkdir(join(dir, 'demo'), { recursive: true })
  await writeFile(join(dir, 'demo', 'SKILL.md'), '---\nname: demo\ndescription: demo skill\n---\nbody\n', 'utf8')
  const skill = await readSkill(join(dir, 'demo'))
  assert.equal(skill.name, 'demo')
  assert.equal(skill.invocation.modelInvocable, true)
  assert.equal(skill.invocation.userInvocable, true)
})

test('the provider lists catalog entries and loads bodies', async () => {
  assert.ok(BUNDLED_SKILLS_DIR.endsWith('skills'))
  const provider = createBundledSkillProvider()
  const candidates = await provider.list()
  assert.ok(candidates.length >= 25)
  const bmad = candidates.find((candidate) => candidate.name === 'bmad')
  assert.ok(bmad)
  assert.equal(bmad.rank, 600)
  assert.equal(bmad.source, 'bundled')
  assert.equal(bmad.resourceBase.kind, 'directory')
  assert.equal(bmad.resourceBase.path, join(BUNDLED_SKILLS_DIR, 'bmad'))
  const definition = await provider.get(bmad)
  assert.equal(definition.name, 'bmad')
  assert.match(definition.content, /BMad Agent/)
})

test('registerBundledSkills registers the provider on the skill service', () => {
  let created
  registerBundledSkills({
    inject: (names, callback) => {
      assert.deepEqual(names, ['skills'])
      callback({ skills: { registerProvider: (factory) => { created = factory(); return () => {} } } })
    },
  })
  assert.equal(created.name, 'bmad-bundled')
})

