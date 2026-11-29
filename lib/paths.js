/**
 * Locate the BMAD skills root from the configured `bmad` skill directory.
 *
 * The config points at `<skills>/bmad`, but modules live beside it
 * (`<skills>/bmod-method`). Resolve by evidence rather than by counting `..`:
 * a custom skills folder layout must still find `tickets.py`.
 */
import { existsSync } from 'node:fs'
import { dirname, join } from 'node:path'

/** Return the directory that actually holds `bmod-method/scripts/tickets.py`. */
export function resolveSkillsRoot(bmadSkillPath) {
  const candidates = [dirname(bmadSkillPath), dirname(dirname(bmadSkillPath))]
  for (const candidate of candidates) {
    if (existsSync(join(candidate, 'bmod-method', 'scripts', 'tickets.py'))) return candidate
  }
  return dirname(bmadSkillPath)
}
