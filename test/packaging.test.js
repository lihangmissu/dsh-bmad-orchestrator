import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile, access } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = join(fileURLToPath(import.meta.url), '..', '..')

test('the published manifest can be packed and carries the bundled skills', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  assert.equal(manifest.private, undefined)
  assert.equal(manifest.license, 'MIT')
  assert.ok(Array.isArray(manifest.files) && manifest.files.includes('skills'))
  assert.ok(manifest.files.includes('LICENSE'))
  assert.ok(manifest.files.includes('THIRD-PARTY-NOTICES.md'))
  for (const file of ['LICENSE', 'THIRD-PARTY-NOTICES.md', join('skills', 'bmad', 'SKILL.md')]) {
    await access(join(root, file))
  }
})

test('the shipped patch no longer contains a personal path', async () => {
  const patch = await readFile(join(root, 'cordis.patch.yml'), 'utf8')
  assert.doesNotMatch(patch, /[A-Za-z]:\\/)
  assert.match(patch, /bmad-orchestrator/)
})
