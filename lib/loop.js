/**
 * Small process helpers shared by the orchestrator modules.
 *
 * There is deliberately no external coding-CLI runner here: the build step runs
 * in the current DSH agent with the BMAD skill, not in Claude Code or Codex.
 *
 * Two kinds of children, two encoding rules:
 * - the plugin's own tools (git, uv, BMAD's Python scripts) run under a UTF-8
 *   contract, and output that breaks it is flagged, never stored;
 * - the user's own commands (verify) run in the user's environment untouched,
 *   and their output is decoded the way it was written.
 */
import { spawn } from 'node:child_process'

/** Windows resolves `npx` to an `npx.cmd` shim that Node can only run through a shell. */
function exec(command) {
  return { file: command, shell: process.platform === 'win32' && command === 'npx' }
}

/**
 * The encoding contract for the plugin's own tools: UTF-8 in and out, whatever
 * the Windows code page is. A piped Python on a Chinese Windows otherwise
 * writes GBK, which arrives here as U+FFFD and ends up in committed files.
 * `PYTHONUTF8` is Python's UTF-8 mode (PEP 540), the same choice BMAD's own
 * scripts make with `sys.stdout.reconfigure(encoding="utf-8")`. git writes
 * paths unescaped and log text in UTF-8, whatever the user's git config says.
 */
const GIT_CONTRACT = [['core.quotepath', 'false'], ['i18n.logOutputEncoding', 'utf-8']]

export function childEnv(base = process.env) {
  // GIT_CONFIG_COUNT entries are appended, so config the user already passes this way is kept.
  const first = /^\d+$/.test(base.GIT_CONFIG_COUNT ?? '') ? Number(base.GIT_CONFIG_COUNT) : 0
  const env = { ...base, PYTHONUTF8: '1', PYTHONIOENCODING: 'utf-8', GIT_CONFIG_COUNT: String(first + GIT_CONTRACT.length) }
  GIT_CONTRACT.forEach(([key, value], offset) => {
    env[`GIT_CONFIG_KEY_${first + offset}`] = key
    env[`GIT_CONFIG_VALUE_${first + offset}`] = value
  })
  return env
}

/** Bytes to text; `malformed` when they were not valid UTF-8 (then decoded lossily). */
export function decodeStrict(bytes) {
  try {
    return { text: new TextDecoder('utf-8', { fatal: true }).decode(bytes), malformed: false }
  } catch {
    return { text: new TextDecoder('utf-8').decode(bytes), malformed: true }
  }
}

/** A decoder for a Windows code page, or undefined when it is UTF-8 or unknown. */
export function codePageDecoder(codePage) {
  const labels = { 932: 'shift_jis', 936: 'gbk', 949: 'euc-kr', 950: 'big5', 54936: 'gb18030' }
  if (!Number.isInteger(codePage) || codePage === 65001) return undefined
  try {
    return new TextDecoder(labels[codePage] ?? `windows-${codePage}`)
  } catch {
    return undefined
  }
}

/**
 * Output from programs that do not share one encoding (a `dir` in GBK next to
 * node in UTF-8, in the same stream): each line is read as UTF-8 when it is
 * valid UTF-8, otherwise in the system code page, as Python's
 * `subprocess(text=True)` would read it.
 */
export function decodeMixed(bytes, legacy) {
  const whole = decodeStrict(bytes)
  if (!whole.malformed || legacy === undefined) return whole.text
  const lines = []
  let start = 0
  // No legacy CJK code page uses 0x0a or 0x0d as a trail byte, so splitting on them is safe.
  for (let i = 0; i <= bytes.length; i += 1) {
    if (i === bytes.length || bytes[i] === 0x0a || bytes[i] === 0x0d) {
      const line = bytes.subarray(start, Math.min(i + 1, bytes.length))
      const strict = decodeStrict(line)
      lines.push(strict.malformed ? legacy.decode(line) : strict.text)
      start = i + 1
    }
  }
  return lines.join('')
}

let ansiCodePage
/** The Windows ANSI code page (936 on Chinese Windows), read once from the registry. */
export function systemCodePage() {
  if (process.platform !== 'win32') return Promise.resolve(undefined)
  ansiCodePage ??= collect('reg', ['query', 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Nls\\CodePage', '/v', 'ACP'], { timeoutMs: 5_000 })
    .then(({ out }) => {
      const found = /\bACP\s+REG_SZ\s+(\d+)/.exec(out.toString('latin1'))
      return found ? Number(found[1]) : undefined
    })
  return ansiCodePage
}

/** Stop a child and everything it started; a shell's grandchildren otherwise outlive the timeout. */
function stopTree(child) {
  if (child.pid === undefined) return Promise.resolve()
  if (process.platform === 'win32') {
    return new Promise((resolve) => {
      const killer = spawn('taskkill', ['/pid', String(child.pid), '/t', '/f'], { windowsHide: true, stdio: 'ignore' })
      killer.on('error', () => { child.kill(); resolve() })
      killer.on('exit', () => resolve())
    })
  }
  try {
    process.kill(-child.pid, 'SIGKILL')
  } catch {
    child.kill('SIGKILL')
  }
  return Promise.resolve()
}

const KILL_GRACE_MS = 5_000
const TOOL_OUTPUT_LIMIT = 64 * 1024 * 1024
const SHELL_OUTPUT_LIMIT = 1024 * 1024

/**
 * One output stream, bounded. `fail`: past the limit the answer is unusable
 * (a tool's JSON), so the child is stopped. `tail`: only the end matters (a
 * test run's failure), so the oldest bytes are dropped.
 */
function sink(limit, overflow, onOverflow) {
  const chunks = []
  let size = 0
  let dropped = false
  return {
    push(chunk) {
      if (overflow === 'fail' && size > limit) return
      chunks.push(chunk)
      size += chunk.length
      if (size <= limit) return
      if (overflow === 'fail') { onOverflow(); return }
      dropped = true
      while (size - chunks[0].length >= limit) size -= chunks.shift().length
    },
    bytes() {
      const all = Buffer.concat(chunks)
      if (!dropped) return all
      const cut = all.length > limit ? all.subarray(all.length - limit) : all
      const lineStart = cut.indexOf(0x0a)
      return lineStart >= 0 ? cut.subarray(lineStart + 1) : cut
    },
    get dropped() { return dropped },
  }
}

/**
 * Spawn and collect raw bytes; never throws. The contract every caller gets:
 * - bytes are decoded by the caller, once, so a character split across chunks survives;
 * - no stdin: nothing here can answer a prompt, so one fails instead of waiting;
 * - a timeout stops the whole process tree (uv's Python, a shell's test runner)
 *   and resolves only once it is gone, or after a grace period, so the caller
 *   never rolls back a worktree a dying process is still writing to;
 * - output is bounded (see `sink`).
 */
function collect(file, args, { timeoutMs, maxBytes = TOOL_OUTPUT_LIMIT, overflow = 'fail', ...options }) {
  return new Promise((resolve) => {
    const child = spawn(file, args, {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
      detached: process.platform !== 'win32',
    })
    let settled = false
    let stopping = false
    const closed = new Promise((done) => { child.on('close', done); child.on('error', done) })
    const finish = (code, note) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      const notes = [note, out.dropped || err.dropped ? `[输出超过 ${maxBytes} 字节，只保留了最后一部分]` : undefined].filter(Boolean)
      resolve({ code, out: out.bytes(), err: err.bytes(), note: notes.length > 0 ? notes.join('\n') : undefined })
    }
    const stop = async (note) => {
      if (stopping) return
      stopping = true
      await stopTree(child)
      await Promise.race([closed, new Promise((done) => setTimeout(done, KILL_GRACE_MS))])
      finish(null, note)
    }
    const tooMuch = () => stop(`[输出超过 ${maxBytes} 字节，已停止]`)
    const out = sink(maxBytes, overflow, tooMuch)
    const err = sink(maxBytes, overflow, tooMuch)
    const timer = setTimeout(() => stop(`[timeout after ${timeoutMs} ms]`), timeoutMs)
    child.stdout?.on('data', (chunk) => out.push(chunk))
    child.stderr?.on('data', (chunk) => err.push(chunk))
    child.on('error', (error) => { if (!stopping) finish(null, String(error)) })
    child.on('close', (code) => { if (!stopping) finish(code) })
  })
}

function withNote(text, note) {
  return note === undefined ? text : `${text}${text ? '\n' : ''}${note}`
}

/**
 * Run one of the plugin's own tools under the UTF-8 contract; never throws.
 * `malformed` is set when the tool broke the contract anyway.
 */
export async function runCollect(command, args, { cwd, timeoutMs = 180_000, env } = {}) {
  const { file, shell } = exec(command)
  const raw = await collect(file, args, { cwd, timeoutMs, shell, env: { ...childEnv(), ...env } })
  const stdout = decodeStrict(raw.out)
  const stderr = decodeStrict(raw.err)
  return {
    ok: raw.code === 0,
    code: raw.code,
    stdout: stdout.text,
    stderr: withNote(stderr.text, raw.note),
    malformed: stdout.malformed || stderr.malformed,
  }
}

/**
 * Run a command line the user wrote, through the platform shell, in the
 * user's environment; never throws. On Windows this is what Node's own
 * `shell: true` does: `cmd /d /s /c "<line>"` passed verbatim, so the line
 * reaches cmd as UTF-16 (non-ASCII paths intact) and keeps its own quotes.
 * Only the last megabyte of output is kept.
 */
export async function runShell(line, { cwd, timeoutMs = 600_000 } = {}) {
  const raw = process.platform === 'win32'
    ? await collect(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${line}"`], { cwd, timeoutMs, maxBytes: SHELL_OUTPUT_LIMIT, overflow: 'tail', windowsVerbatimArguments: true })
    : await collect('sh', ['-lc', line], { cwd, timeoutMs, maxBytes: SHELL_OUTPUT_LIMIT, overflow: 'tail' })
  const legacy = codePageDecoder(await systemCodePage())
  const stderr = decodeMixed(raw.err, legacy)
  return {
    ok: raw.code === 0,
    code: raw.code,
    stdout: decodeMixed(raw.out, legacy),
    stderr: withNote(stderr, raw.note),
    // cmd exits 1, not 9009, when a command inside `/c "<line>"` is missing; only its message
    // tells. POSIX shells already say so with exit code 127.
    missingCommand: process.platform === 'win32' && raw.code !== 0 && /is not recognized as an internal or external command|不是内部或外部命令/.test(stderr),
  }
}

/**
 * Why a command failed, in a line a person can act on. git and uv print
 * `warning:` / `hint:` lines first (CRLF conversion, advice); the reason is
 * the `fatal:` / `error:` line, or the last lines a hook printed.
 */
export function failureReason(result) {
  const lines = `${result?.stderr ?? ''}\n${result?.stdout ?? ''}`
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !/^(warning|hint):/i.test(line))
  const fatal = lines.filter((line) => /^(fatal|error):/i.test(line))
  const picked = fatal.length > 0 ? fatal : lines.slice(-3)
  return picked.join(' / ').slice(0, 400) || (result?.code === null ? '没有启动或超时' : `退出码 ${result?.code}`)
}

/**
 * Why a tool's answer must not be trusted as text, or undefined. Structured
 * answers (JSON that ends up in plans, ledgers and reports) are refused rather
 * than stored with replacement characters.
 */
export function malformedProblem(result, what) {
  return result?.malformed === true
    ? `${what} 的输出不是有效的 UTF-8（多半是子进程按系统代码页输出了中文），已拒绝使用，以免把乱码写进文件。`
    : undefined
}

/**
 * Which local tools the orchestrator actually depends on.
 *
 * Probes run asynchronously in parallel: the old spawnSync version blocked the
 * whole host event loop for up to 45 s when a probe hung.
 */
export async function environment() {
  const [uv, git, node] = await Promise.all([
    runCollect('uv', ['--version'], { timeoutMs: 2_000 }),
    runCollect('git', ['--version'], { timeoutMs: 2_000 }),
    runCollect('node', ['-v'], { timeoutMs: 2_000 }),
  ])
  return { uv: uv.ok, git: git.ok, node: node.ok }
}
