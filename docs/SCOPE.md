# Scope — 1.0

The plugin's scope is frozen here. "Not shipped" below means a deliberate
non-goal, not a pending task.

## In scope

- One task → one git-backed project with bundled BMAD v7.
- Two modes: interactive `bmad`, unattended `loop`.
- Deterministic checkpoint: worktree evidence, configured or auto-detected verify
  commands, plan-status gate (`built`/`done`), optional independent review
  artifact, one commit per ticket with `Bmad-Ticket`/`Bmad-Plan`.
- Retry budget, plateau defer, pause/resume, HITL park, plan-checkpoint approval,
  epic boundary with retrospective requirement.
- Cross-process project lock, loopback-only panel API, panel with project/ticket/
  run detail, historical session linking.
- 121 unit/contract/tool tests, a real BMAD integration, and an end-to-end loop.

## Non-goals (decided, not pending)

| Not shipped | Why |
|---|---|
| Worktree isolation / branch per run | One task already has one repository; parallel work in the same repository is out of the product's model. |
| Token/session budgets | DSH does not expose per-session usage to the plugin; a fake budget is worse than none. |
| Deferred-work ledger + `sweep` | BMAD plans already carry `deferred:`; the run records `run.deferred` and the journal. A triage/sweep product is separate. |
| Store layouts T2–T6 (external/unversioned store repos) | The plugin creates a repo-store project (T1); other layouts are for teams with an existing tracker. |
| Auto-spawning the independent reviewer | The checkpoint returns a ready `subagent(...)` call; the orchestrating agent spawns it. The plugin cannot call the `subagent` tool itself. |
| GUI screenshot/browser E2E | UI is verified through the panel API and headless rendering during development; no Playwright harness ships. |

## Upgrade notes

- `requirePlanStatus` defaults on; a project whose build skill does not write
  `status: built` must set it `false` or fix the plan.
- `epicGate` defaults on; pass `epicGate: false` for a single-epic demo/project
  that does not want the retrospective pause.
- Merge/integration paths: the plugin reads the project's own
  `_bmad/method/scripts/tickets.py` first, then the active skills tree.
