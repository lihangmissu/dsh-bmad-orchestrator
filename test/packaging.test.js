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

test('the declared DSH range is the one the README states, written so prereleases resolve the same everywhere', async () => {
  const manifest = JSON.parse(await readFile(join(root, 'package.json'), 'utf8'))
  const stated = /版本 `>=(\S+) <(\S+)`/.exec(await readFile(join(root, 'README.md'), 'utf8'))
  assert.ok(stated, 'the README no longer states the supported DSH versions')
  // The floor is the prerelease itself and the ceiling ends in `-0`: DSH and pnpm compare with
  // prereleases included (where `<0.3.0` admits 0.3.0-rc.1), npm compares without them (where a
  // floor on another patch version shuts 0.2.2-rc.5 out). Written this way both agree.
  assert.equal(manifest.peerDependencies['@deepseek-ai/dsh-tools'], `>=${stated[1]} <${stated[2]}-0`)
  assert.match(stated[1], /^\d+\.\d+\.\d+(-[\w.]+)?$/)
  assert.equal(manifest.peerDependenciesMeta['@deepseek-ai/dsh-tools'].optional, true)
  assert.equal(manifest.dependencies, undefined, 'host packages belong in peerDependencies')
})

test('the shipped patch no longer contains a personal path', async () => {
  const patch = await readFile(join(root, 'cordis.patch.yml'), 'utf8')
  assert.doesNotMatch(patch, /[A-Za-z]:\\/)
  assert.match(patch, /bmad-orchestrator/)
})
