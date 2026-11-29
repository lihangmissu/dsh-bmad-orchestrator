# Marketplace review — 2026-11-30

BMAD review (adversarial, edge-case, verification-gap, editorial-structure) of
`dsh-bmad-orchestrator` before a marketplace release.

## Verdict

**Not publishable before 0.10.1; publishable after it with the caveats below.**
The review found real blockers, not style issues: the package could not be
published (`private: true`), the bundled skills were excluded from `files`, 2.4 MB
of MIT content shipped without a license, and a personal Windows path was baked
into the bundle patch. Those are fixed in 0.10.1.

## Fixed in 0.10.1

| Finding | Fix |
|---|---|
| `private: true`; no `license`/`engines`; `skills/` missing from `files` | Removed `private`; added MIT license and Node ≥20; `skills/` is packed |
| MIT content without notice | `LICENSE` + `THIRD-PARTY-NOTICES.md` (upstream copyright and trademark note) |
| Bundle patch hardcoded `D:\workspace\dsh-projects` | Removed; the desktop profile keeps its root through a profile patch |
| Block scalar `description: >-` parsed as `>-` | Folded/`|` block scalars are parsed |
| Non-upstream and dependent skills shipped | `bmad-drama` (needed unbundled short-drama) and `bmad-remote-task` removed; 26 upstream skills, each with `bmod.toml` |
| Run closed as "done" when only blocked tickets remain | `pickOutcome` returns `blocked`; the run pauses with the refs |
| Failed `tickets.py mark` retried forever | Counts an attempt, journals `mark-failed`, pauses at `maxAttempts` |
| Stop marked the project `blocked` | New `stopped` status |
| Finish/archive allowed during a running loop | Both refuse and point at `bmad_loop_stop` |
| `TASK.md` lost sections after `## 结果` | Only that section is replaced |
| 打开会话 ignored the host's refusal | Returns the host's result; `false` triggers the copy fallback |

## Still open (accepted for this release)

- No `repository`/`author`/`homepage`; the marketplace needs a real repo URL.
- `locale/` and `icon.svg` are exported but not consumed by the host manifest.
- The loopback API is read-only but unauthenticated (documented risk).
- Client hooks (polling, abort, 404 stop) have no browser-level test.
- `bmad_task_init` does not preflight `uv`/`git`; it can create a project whose
  `_bmad/` install failed.
- Scaffold writes no `.gitignore`; a checkpoint commits the whole tree.
- Verify commands on Windows go through a temp `.cmd`; the per-request timeout
  budget does not shrink across commands.
- `tasks.json`/`run.json` carry schema versions that are never migrated.
- User-installed skills (rank 500) still shadow the bundled tree (rank 600).
- Project lists truncate at 20 (tool) and 40 (panel) without saying so.

## Large-work answer

The loop is verified on **short, single-purpose tickets** (2-ticket live acceptance,
pause/resume, no-work rejection, environment faults). It has **no large-project
run**. Structurally it can chain many small tickets: BMAD's tree picks the next
ticket, a fresh subagent builds it, the checkpoint verifies the worktree and
verify commands, commits one ticket, and marks it done. It is sequential, capped
at `maxTickets` per run (default 5), and has no code-review gate.

For a large delivery this works only when the work is cut into small, verifiable
tickets; see [VERIFICATION.md](../VERIFICATION.md) for what is actually proven.
