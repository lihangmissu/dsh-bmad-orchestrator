import test from 'node:test'
import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { childEnv, codePageDecoder, decodeMixed, malformedProblem, runCollect, runShell } from '../lib/loop.js'

test('children are asked for UTF-8, and git for unescaped paths and UTF-8 log text', () => {
  const env = childEnv({ PATH: 'p' })
  assert.equal(env.PATH, 'p')
  assert.equal(env.PYTHONUTF8, '1')
  assert.equal(env.PYTHONIOENCODING, 'utf-8')
  assert.equal(env.GIT_CONFIG_COUNT, '2')
  assert.equal(env.GIT_CONFIG_KEY_0, 'core.quotepath')
  assert.equal(env.GIT_CONFIG_VALUE_0, 'false')
  assert.equal(env.GIT_CONFIG_KEY_1, 'i18n.logOutputEncoding')
  assert.equal(env.GIT_CONFIG_VALUE_1, 'utf-8')
})

test('git config the user passes through the environment is kept', () => {
  const env = childEnv({ GIT_CONFIG_COUNT: '1', GIT_CONFIG_KEY_0: 'safe.directory', GIT_CONFIG_VALUE_0: '*' })
  assert.equal(env.GIT_CONFIG_COUNT, '3')
  assert.equal(env.GIT_CONFIG_KEY_0, 'safe.directory')
  assert.equal(env.GIT_CONFIG_KEY_1, 'core.quotepath')
})

test('UTF-8 split across output chunks is decoded intact', async () => {
  const script = "const b=Buffer.from('缓存键没有带上 locale');process.stdout.write(b.subarray(0,1));setTimeout(()=>process.stdout.write(b.subarray(1)),20)"
  const result = await runCollect(process.execPath, ['-e', script])
  assert.equal(result.ok, true)
  assert.equal(result.stdout, '缓存键没有带上 locale')
  assert.equal(result.malformed, false)
  assert.equal(malformedProblem(result, 'x'), undefined)
})

test('output in a legacy code page is flagged instead of passed on as text', async () => {
  // "中文" in GBK, the bytes a Chinese-Windows Python writes to a pipe by default.
  const result = await runCollect(process.execPath, ['-e', 'process.stdout.write(Buffer.from([0xd6,0xd0,0xce,0xc4]))'])
  assert.equal(result.malformed, true)
  assert.match(malformedProblem(result, 'tickets.py'), /tickets\.py[\s\S]*UTF-8/)
})

test('a piped Python writes UTF-8 whatever the console code page is', { timeout: 120_000 }, async () => {
  const code = 'import json,sys;print(sys.stdout.encoding);print(json.dumps({"s":"中文"},ensure_ascii=False))'
  const result = await runCollect('uv', ['run', '--no-project', '--quiet', 'python', '-c', code], { timeoutMs: 110_000 })
  assert.equal(result.ok, true, result.stderr)
  assert.equal(result.malformed, false)
  assert.match(result.stdout, /^utf-8\r?\n\{"s": "中文"\}/)
})

test('mixed output is read line by line, UTF-8 first, then the system code page', () => {
  const gbk = codePageDecoder(936)
  const bytes = Buffer.concat([Buffer.from([0xd6, 0xd0, 0xce, 0xc4, 0x0d, 0x0a]), Buffer.from('来自 node 的中文\n', 'utf8')])
  assert.equal(decodeMixed(bytes, gbk), '中文\r\n来自 node 的中文\n')
  assert.equal(decodeMixed(Buffer.from('纯 UTF-8', 'utf8'), gbk), '纯 UTF-8')
  assert.equal(codePageDecoder(65001), undefined)
  assert.equal(codePageDecoder(undefined), undefined)
  assert.equal(codePageDecoder(1252).encoding, 'windows-1252')
})

test('a user command keeps non-ASCII paths, spaces and its own quotes', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-shell-'))
  await mkdir(join(dir, '中文 目录'))
  await writeFile(join(dir, '中文 目录', '文件.txt'), 'x', 'utf8')
  const list = process.platform === 'win32' ? 'dir /b "中文 目录"' : 'ls "中文 目录"'
  const result = await runShell(`${list} && node -e "console.log('a \\"quoted\\" 中文')"`, { cwd: dir })
  assert.equal(result.ok, true, result.stderr)
  assert.match(result.stdout, /文件\.txt\r?\na "quoted" 中文/)
})

test('a user command keeps its own environment', async () => {
  const result = await runShell('node -e "console.log(process.env.PYTHONUTF8 ?? \'unset\')"', {})
  assert.equal(result.stdout.trim(), process.env.PYTHONUTF8 ?? 'unset')
})

test('a user command that hangs is stopped with everything it started', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-hang-'))
  const result = await runShell('node -e "setTimeout(()=>require(\'fs\').writeFileSync(\'survived\',\'\'),2000)"', { cwd: dir, timeoutMs: 500 })
  assert.equal(result.ok, false)
  assert.match(result.stderr, /timeout after 500 ms/)
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  assert.equal(existsSync(join(dir, 'survived')), false)
})

test('a user command gets no stdin, so a prompt fails instead of waiting', async () => {
  const started = Date.now()
  const result = await runShell('node -e "process.stdin.on(\'data\',()=>{}).on(\'end\',()=>console.log(\'eof\'))"', { timeoutMs: 20_000 })
  assert.equal(result.stdout.trim(), 'eof')
  assert.ok(Date.now() - started < 15_000)
})

test('a timed-out command is gone before the result comes back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-tick-'))
  const ticker = "setInterval(()=>require('fs').appendFileSync('ticks','x'),20)"
  await runShell(`node -e "${ticker}"`, { cwd: dir, timeoutMs: 800 })
  const at = existsSync(join(dir, 'ticks')) ? (await readFile(join(dir, 'ticks'), 'utf8')).length : 0
  await new Promise((resolve) => setTimeout(resolve, 600))
  const later = existsSync(join(dir, 'ticks')) ? (await readFile(join(dir, 'ticks'), 'utf8')).length : 0
  assert.equal(later, at)
})

test('a missing command is reported as one, not as a failing test', { skip: process.platform !== 'win32' }, async () => {
  const result = await runShell('definitely-not-a-command-bmad --version', {})
  assert.equal(result.ok, false)
  assert.equal(result.missingCommand, true)
  const failing = await runShell('node -e "process.exit(1)"', {})
  assert.equal(failing.missingCommand, false)
})

test('a malformed GIT_CONFIG_COUNT does not shift the git config index', () => {
  assert.equal(childEnv({ GIT_CONFIG_COUNT: '1x' }).GIT_CONFIG_KEY_0, 'core.quotepath')
  assert.equal(childEnv({ GIT_CONFIG_COUNT: '-1' }).GIT_CONFIG_COUNT, '2')
})

test('a progress line ending in a carriage return is decoded on its own', () => {
  const bytes = Buffer.concat([Buffer.from('进度\r', 'utf8'), Buffer.from([0xd6, 0xd0])])
  assert.equal(decodeMixed(bytes, codePageDecoder(936)), '进度\r中')
})

test('git log stays UTF-8 even when the user configured another log encoding', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'bmad-gitlog-'))
  const git = (...args) => runCollect('git', ['-c', 'user.name=t', '-c', 'user.email=t@local', ...args], { cwd: dir })
  await git('init', '-q')
  await git('config', 'i18n.logOutputEncoding', 'gbk')
  await writeFile(join(dir, '文件.txt'), 'x', 'utf8')
  await git('add', '-A')
  await git('commit', '-q', '-m', '记一笔并列出记录')
  const log = await git('log', '--format=%s')
  assert.equal(log.malformed, false)
  assert.equal(log.stdout.trim(), '记一笔并列出记录')
  const status = await runCollect('git', ['show', '--name-only', '--format='], { cwd: dir })
  assert.equal(status.stdout.trim(), '文件.txt')
})

test("a tool's timeout also stops what the tool started", async () => {
  // A shell in the middle: unlike node, it does not take its children down when it is killed.
  const dir = await mkdtemp(join(tmpdir(), 'bmad-tool-hang-'))
  await writeFile(join(dir, 'g.js'), "setTimeout(()=>require('fs').writeFileSync(require('path').join(__dirname,'survived'),''),2000)", 'utf8')
  const [shell, flag] = process.platform === 'win32' ? ['cmd', '/c'] : ['sh', '-c']
  const result = await runCollect(shell, [flag, 'node g.js'], { cwd: dir, timeoutMs: 500 })
  assert.equal(result.ok, false)
  await new Promise((resolve) => setTimeout(resolve, 3_000))
  assert.equal(existsSync(join(dir, 'survived')), false)
})

test('a flood of user-command output keeps only its end', async () => {
  const flood = "for(let i=0;i<40000;i++)console.log('line '+i+' '+'x'.repeat(40))"
  const result = await runShell(`node -e "${flood}"`, {})
  assert.equal(result.ok, true)
  assert.ok(Buffer.byteLength(result.stdout) <= 1024 * 1024)
  assert.match(result.stdout, /^line \d+ x+\r?\n/)
  assert.match(result.stdout, /line 39999 x+\r?\n$/)
  assert.match(result.stderr, /只保留了最后一部分/)
})

test('a timeout and a missing command still come back as results', async () => {
  const slow = await runCollect(process.execPath, ['-e', 'setTimeout(()=>{},5000)'], { timeoutMs: 200 })
  assert.equal(slow.ok, false)
  assert.equal(slow.code, null)
  assert.match(slow.stderr, /timeout after 200 ms/)
  const missing = await runCollect('definitely-not-a-command-bmad', [])
  assert.equal(missing.ok, false)
})
