import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { resolveSkillsRoot } from '../lib/paths.js'

async function skillsFixture({ withTickets }) {
  const root = await mkdtemp(join(tmpdir(), 'bmad-skills-'))
  await mkdir(join(root, 'bmad'), { recursive: true })
  if (withTickets) {
    await mkdir(join(root, 'bmod-method', 'scripts'), { recursive: true })
    await writeFile(join(root, 'bmod-method', 'scripts', 'tickets.py'), '# fixture\n', 'utf8')
  }
  return root
}

test('resolves the directory that holds bmod-method beside bmad', async () => {
  const root = await skillsFixture({ withTickets: true })
  assert.equal(resolveSkillsRoot(join(root, 'bmad')), root)
})

test('falls back to the parent when no module is present yet', async () => {
  const root = await skillsFixture({ withTickets: false })
  assert.equal(resolveSkillsRoot(join(root, 'bmad')), root)
})

test('does not climb past the skills directory when a sibling copy exists higher up', async () => {
  const outer = await mkdtemp(join(tmpdir(), 'bmad-skills-outer-'))
  await mkdir(join(outer, 'bmod-method', 'scripts'), { recursive: true })
  await writeFile(join(outer, 'bmod-method', 'scripts', 'tickets.py'), '# outer\n', 'utf8')
  const inner = await skillsFixture({ withTickets: true })
  // The inner skills root wins even though the outer one also has a copy.
  assert.equal(resolveSkillsRoot(join(inner, 'bmad')), inner)
})
