import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, writeFile, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const { renderTaskFile, updateTaskFile } = await import('../lib/taskfile.js')

const scaffolded = [
  '# Demo task',
  '',
  '- 创建时间：2026-11-29T13:15:14.712Z',
  '- 执行模式：loop',
  '- 状态：created',
  '',
  '## 原始需求',
  '',
  'build it',
  '',
  '## 结果',
  '',
  '_（完成后由执行者补充：交付物、验证方式、遗留问题）_',
  '',
].join('\n')

test('renderTaskFile replaces the status line and the 结果 body', () => {
  const out = renderTaskFile(scaffolded, { status: 'done', summary: '- 交付：done' })
  assert.match(out, /^- 状态：done$/m)
  assert.match(out, /## 结果\n\n- 交付：done\n$/)
  assert.doesNotMatch(out, /_（完成后由执行者补充/)
  assert.match(out, /## 原始需求\n\nbuild it/)
})

test('renderTaskFile keeps a multi-line summary intact', () => {
  const summary = '- 交付：CLI\n- 验证：20/20\n- 遗留：无'
  const out = renderTaskFile(scaffolded, { status: 'done', summary })
  assert.ok(out.endsWith(`## 结果\n\n${summary}\n`))
})

test('renderTaskFile inserts a status line when the file has none', () => {
  const out = renderTaskFile('# Task\n\n- 执行模式：bmad\n', { status: 'done' })
  assert.match(out, /- 执行模式：bmad\n- 状态：done/)
})

test('renderTaskFile appends a 结果 section when the file has none', () => {
  const out = renderTaskFile('# Task\n\nbrief\n', { summary: 'shipped' })
  assert.ok(out.endsWith('## 结果\n\nshipped\n'))
})

test('updateTaskFile returns false when TASK.md is absent', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-taskfile-'))
  assert.equal(await updateTaskFile(dir, { status: 'done', summary: 'x' }), false)
})

test('updateTaskFile writes the finished record in place', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-taskfile-'))
  await writeFile(join(dir, 'TASK.md'), scaffolded, 'utf8')
  assert.equal(await updateTaskFile(dir, { status: 'done', summary: 'shipped' }), true)
  const text = await readFile(join(dir, 'TASK.md'), 'utf8')
  assert.match(text, /^- 状态：done$/m)
  assert.match(text, /## 结果\n\nshipped\n$/)
})
