/**
 * Small process helpers shared by the orchestrator modules.
 *
 * There is deliberately no external coding-CLI runner here: the build step runs
 * in the current DSH agent with the BMAD skill, not in Claude Code or Codex.
 */
import { spawn } from 'node:child_process'

/** Windows resolves `npx` to an `npx.cmd` shim that Node can only run through a shell. */
function exec(command) {
  return { file: command, shell: process.platform === 'win32' && command === 'npx' }
}

/** Run one command, capturing output; never throws. */
export function runCollect(command, args, { cwd, timeoutMs = 180_000 } = {}) {
  return new Promise((resolve) => {
    const { file, shell } = exec(command)
    const child = spawn(file, args, { cwd, windowsHide: true, env: process.env, shell })
    // Decode incrementally: concatenating raw chunks splits multi-byte UTF-8.
    child.stdout?.setEncoding('utf8')
    child.stderr?.setEncoding('utf8')
    let stdout = ''
    let stderr = ''
    let settled = false
    const finish = (result) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      resolve(result)
    }
    const timer = setTimeout(() => {
      child.kill()
      finish({ ok: false, code: null, stdout, stderr: `${stderr}\n[timeout after ${timeoutMs} ms]` })
    }, timeoutMs)
    child.stdout?.on('data', (chunk) => { stdout += chunk })
    child.stderr?.on('data', (chunk) => { stderr += chunk })
    child.on('error', (error) => finish({ ok: false, code: null, stdout, stderr: String(error) }))
    child.on('close', (code) => finish({ ok: code === 0, code, stdout, stderr }))
  })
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
