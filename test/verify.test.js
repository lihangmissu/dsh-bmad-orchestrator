import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { detectVerifyCommands } from '../lib/verify.js'

test('a package.json test script is the first choice', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }), 'utf8')
  assert.deepEqual(detectVerifyCommands(dir), ['npm test --silent'])
})

test('a test directory or *.test.js falls back to node --test', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  await mkdir(join(dir, 'test'))
  await writeFile(join(dir, 'test', 'a.test.js'), '', 'utf8')
  assert.deepEqual(detectVerifyCommands(dir), ['node --test'])
})

test('top-level *.test.js with package.json but no test script uses node --test', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x' }), 'utf8')
  await writeFile(join(dir, 'a.test.js'), '', 'utf8')
  assert.deepEqual(detectVerifyCommands(dir), ['node --test'])
})

test('package.json without scripts or test files means no commands', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x' }), 'utf8')
  assert.deepEqual(detectVerifyCommands(dir), [])
})

test('python test files select unittest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  await writeFile(join(dir, 'test_toc.py'), '', 'utf8')
  assert.deepEqual(detectVerifyCommands(dir), ['python -m unittest'])
})

test('nothing detectable means no commands', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  assert.deepEqual(detectVerifyCommands(dir), [])
})
