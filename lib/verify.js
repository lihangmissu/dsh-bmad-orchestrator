/**
 * Pick a verify command when the profile has none configured.
 *
 * A loop that accepts a ticket on "the worktree changed" alone is trusting the
 * worker's own claim that tests pass. Detecting the project's test command makes
 * the checkpoint run it and record the result.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

/**
 * The configured verify commands, one shell line each. A shell runs one line
 * per command, so each line of a multi-line entry becomes its own check.
 */
export function verifyCommandLines(list) {
  if (!Array.isArray(list)) return []
  return list
    .filter((item) => typeof item === 'string')
    .flatMap((item) => item.split(/\r?\n/))
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
}

const PYTHON_TEST = /^(test_.*|.*_test)\.py$/

function pythonTests(dir) {
  try {
    return readdirSync(dir).filter((name) => PYTHON_TEST.test(name)).map((name) => join(dir, name))
  } catch {
    return []
  }
}

/** Which runner the test files themselves ask for, by what they import. */
function pythonRunner(files) {
  let unittest = false
  for (const file of files.slice(0, 200)) {
    let text
    try {
      text = readFileSync(file, 'utf8')
    } catch {
      continue
    }
    if (/^\s*(import|from)\s+pytest\b/m.test(text)) return 'pytest'
    if (/^\s*(import|from)\s+unittest\b/m.test(text)) unittest = true
  }
  return unittest ? 'unittest' : undefined
}

/**
 * Python tests at the repository root or in `tests/` / `test/`, run the way
 * the files are written: pytest when they import it, unittest discovery when
 * they import unittest, nothing when neither says how they are meant to run.
 */
function pythonVerify(dir) {
  for (const folder of ['', 'tests', 'test']) {
    const files = pythonTests(folder === '' ? dir : join(dir, folder))
    if (files.length === 0) continue
    const runner = pythonRunner(files)
    if (runner === 'pytest') return ['python -m pytest -q']
    if (runner !== 'unittest') return []
    if (folder === '') return ['python -m unittest']
    // A package is discovered from the project root so its relative imports resolve.
    return [existsSync(join(dir, folder, '__init__.py')) ? `python -m unittest discover -s ${folder} -t .` : `python -m unittest discover -s ${folder}`]
  }
  return []
}

/** @returns commands to run for this project; empty when nothing is detectable. */
export function detectVerifyCommands(dir) {
  try {
    const manifest = join(dir, 'package.json')
    if (existsSync(manifest)) {
      const parsed = JSON.parse(readFileSync(manifest, 'utf8'))
      const test = parsed?.scripts?.test
      if (typeof test === 'string' && test.trim().length > 0) return ['npm test --silent']
      if (existsSync(join(dir, 'test')) || readdirSync(dir).some((name) => name.endsWith('.test.js'))) {
        return ['node --test']
      }
    }
    if (existsSync(join(dir, 'test')) && readdirSync(join(dir, 'test')).some((name) => name.endsWith('.js'))) {
      return ['node --test']
    }
    return pythonVerify(dir)
  } catch {
    return []
  }
  return []
}

function testScript(dir) {
  try {
    const test = JSON.parse(readFileSync(join(dir, 'package.json'), 'utf8'))?.scripts?.test
    return typeof test === 'string' ? test : null
  } catch {
    return null
  }
}

/**
 * The auto-detected verify contract at ticket start.
 *
 * The worker edits the same project the checkpoint reads its test command from;
 * pinning it at start keeps `"test": "echo ok"` from turning a failure into a pass.
 */
export function verifySnapshot(dir) {
  const script = testScript(dir)
  // `npm init` writes a placeholder that a first ticket is expected to replace.
  const placeholder = typeof script === 'string' && /no test specified/i.test(script)
  return { commands: detectVerifyCommands(dir), testScript: placeholder ? null : script }
}

/** @returns a problem when the ticket rewrote a test script that existed at start. */
export function verifyTampered(snapshot, dir) {
  if (typeof snapshot?.testScript !== 'string') return undefined
  const now = testScript(dir)
  if (now === snapshot.testScript) return undefined
  return `package.json 的 scripts.test 在本票中被改动（「${snapshot.testScript}」→「${now ?? '（已删除）'}」）。验证命令在开工时固定，不能由实现方修改；如果这张票本来就要改测试命令，请在插件配置里写明 verifyCommands。`
}
