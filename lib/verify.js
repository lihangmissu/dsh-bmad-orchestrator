/**
 * Pick a verify command when the profile has none configured.
 *
 * A loop that accepts a ticket on "the worktree changed" alone is trusting the
 * worker's own claim that tests pass. Detecting the project's test command makes
 * the checkpoint run it and record the result.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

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
    const top = readdirSync(dir)
    if (top.some((name) => /^test_.*\.py$/.test(name)) || top.some((name) => /_test\.py$/.test(name))) {
      return ['python -m unittest']
    }
  } catch {
    return []
  }
  return []
}
