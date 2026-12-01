import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { detectVerifyCommands, verifyCommandLines, verifySnapshot, verifyTampered } from '../lib/verify.js'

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
  await writeFile(join(dir, 'test_toc.py'), 'import unittest\n', 'utf8')
  assert.deepEqual(detectVerifyCommands(dir), ['python -m unittest'])
})

test('python tests in tests/ are discovered there; a package is discovered from the root', async () => {
  const plain = await mkdtemp(join(tmpdir(), 'verify-'))
  await mkdir(join(plain, 'tests'))
  await writeFile(join(plain, 'tests', 'test_cli.py'), 'import os\nfrom unittest import mock\n', 'utf8')
  assert.deepEqual(detectVerifyCommands(plain), ['python -m unittest discover -s tests'])
  const packaged = await mkdtemp(join(tmpdir(), 'verify-'))
  await mkdir(join(packaged, 'tests'))
  await writeFile(join(packaged, 'tests', '__init__.py'), '', 'utf8')
  await writeFile(join(packaged, 'tests', 'cli_test.py'), 'import unittest\n', 'utf8')
  assert.deepEqual(detectVerifyCommands(packaged), ['python -m unittest discover -s tests -t .'])
})

test('python tests that import pytest run under pytest', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  await mkdir(join(dir, 'tests'))
  await writeFile(join(dir, 'tests', 'test_a.py'), 'import unittest\n', 'utf8')
  await writeFile(join(dir, 'tests', 'test_b.py'), 'import pytest\n', 'utf8')
  assert.deepEqual(detectVerifyCommands(dir), ['python -m pytest -q'])
})

test('python test files that name no runner are not guessed at', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  await mkdir(join(dir, 'tests'))
  await writeFile(join(dir, 'tests', 'test_a.py'), 'def test_a():\n    assert True\n', 'utf8')
  await writeFile(join(dir, 'tests', 'helpers.py'), 'import unittest\n', 'utf8')
  assert.deepEqual(detectVerifyCommands(dir), [])
})

test('nothing detectable means no commands', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  assert.deepEqual(detectVerifyCommands(dir), [])
})

test('a test script rewritten during the ticket is reported', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }), 'utf8')
  const snapshot = verifySnapshot(dir)
  assert.deepEqual(snapshot, { commands: ['npm test --silent'], testScript: 'node --test' })
  assert.equal(verifyTampered(snapshot, dir), undefined)
  await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'echo ok' } }), 'utf8')
  assert.match(verifyTampered(snapshot, dir), /scripts\.test/)
})

test('a deleted test script counts as tampering', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  await writeFile(join(dir, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }), 'utf8')
  const snapshot = verifySnapshot(dir)
  await writeFile(join(dir, 'package.json'), JSON.stringify({ name: 'x' }), 'utf8')
  assert.match(verifyTampered(snapshot, dir), /已删除/)
})

test('a missing or npm-init placeholder script may be set by the ticket', async () => {
  const empty = await mkdtemp(join(tmpdir(), 'verify-'))
  const fresh = verifySnapshot(empty)
  await writeFile(join(empty, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }), 'utf8')
  assert.equal(verifyTampered(fresh, empty), undefined)

  const init = await mkdtemp(join(tmpdir(), 'verify-'))
  await writeFile(join(init, 'package.json'), JSON.stringify({ scripts: { test: 'echo "Error: no test specified" && exit 1' } }), 'utf8')
  const placeholder = verifySnapshot(init)
  await writeFile(join(init, 'package.json'), JSON.stringify({ scripts: { test: 'node --test' } }), 'utf8')
  assert.equal(verifyTampered(placeholder, init), undefined)
})

test('a run recorded before snapshots existed is never flagged', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'verify-'))
  assert.equal(verifyTampered(undefined, dir), undefined)
})

test('each line of a multi-line verify command is its own check', () => {
  assert.deepEqual(verifyCommandLines(['npm run lint\r\nnpm test\n', '  ', 7, 'pytest -q']), ['npm run lint', 'npm test', 'pytest -q'])
  assert.deepEqual(verifyCommandLines(undefined), [])
})
