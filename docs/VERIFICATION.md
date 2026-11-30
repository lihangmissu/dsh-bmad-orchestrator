# Verification

What was actually executed, and what it proves.

## Automated

| Command | Covers | Result |
|---|---|---|
| `node --test` | 120 unit/contract/tool tests: task registry, skills-root resolution, progress summarizer, run persistence, worktree evidence, state guards, resume pinning, clean start, environment faults, verify quoting, delegation prompts, TASK.md sync, panel client contract, **board aggregation**, **bundled skill frontmatter/catalog/provider**, **historical session matching** and **tool handlers driven through a stubbed `dsh-tools`** | **120 passed / 0 failed** |
| `node scripts/integration.mjs` | Full deterministic core against a **real** BMAD v7 project: `bmad setup` → initial commit → ticket tree → `tickets.py next` → "no work fails / untracked work passes" evidence check → commit → `tickets.py mark done` → **unknown ref refused** → progress rollup → run/journal → **panel overview + project detail routes** | **all checks passed** |

The integration run prints its steps; expected tail:

```
· project ready: …\20261129-integration-demo
· ticket tree written
· next ticket: 1.1
· run started
· ticket marked done
· progress: 1/1 (100%)
· panel overview API ok

ALL INTEGRATION CHECKS PASSED
```

## What the integration run actually proves

1. `bmad_task_init`'s scaffold works against the installed BMAD 7.0.0 (not a mock).
2. A v7 ticket tree written to `_bmad-output/…/tickets/` is recognized: `next` returns `1.1`.
3. The loop's git baseline detects real work (HEAD moves after the simulated commit).
4. `tickets.py mark done` is accepted and the board rolls up to `1/1 (100%)`.
5. `run.json` + `journal.jsonl` persist and read back.
6. The panel's HTTP handler returns `200` with the same progress and loop counters the UI renders.

## Not yet verified

| Item | Why | How to close |
|---|---|---|
| Sidebar panel **in the real host** | The client contract is covered by a stubbed-module test (registration ids, label, first render), but styling and interaction need a browser; the running DSH process still holds the previous module generation | Restart DSH, open **BMAD** in the sidebar |
| Real agent executing `bmad-build-auto` inside the loop | Requires a model turn | Restart, then run one real ticket end to end |
| Feishu send/receive, cards, approvals | No Feishu app credentials | Configure the app in the sidebar, then DM the bot |
| Loop resume after a host restart | Needs a persisted run + restart | Start a run, restart DSH, call `bmad_loop_state` |
| Non-Windows platforms | Only Windows 11 + Node 22.17 exercised here | Run `node --test` and the integration script on macOS/Linux |

## Live host check (2026-11-29, after DSH restart)

Executed against the running host on port 23626 with the 0.3.0 build:

| Step | Result |
|---|---|
| `GET /bmad-hub/api/overview` | 200 + project list — route registered |
| 0.3.0 tool set present | `bmad_loop_start/checkpoint/state/stop` visible — new host generation loaded |
| `bmad_task_init` | created `D:\workspace\dsh-projects\20261129-loop-live-check` with `_bmad/` |
| Ticket tree | written and validated: `tickets.py next` → `ready_to_start: ["1.1"]` |
| `bmad_loop_start` | picked `1.1`, recorded the baseline |
| work + commit | `greeting.txt`, commit `0da1cc7` |
| `bmad_loop_checkpoint` | ticket marked done, run finished, progress 1/1 (100 %) |
| `bmad_loop_state` / panel API | showed `done`, `1/5`, last ticket `1.1` |

**Two bugs found by this live run:**

1. **Skills root** — the panel reported `找不到 tickets.py`; the plugin looked under `<skills>/../..`. Fixed in `lib/paths.js`, used by the plugin and the scaffold.
2. **False pass in the checkpoint** — a second ticket with *no work at all* was accepted. Root cause: the run state was written inside the project (`.bmad-hub/loop`), which dirtied the worktree immediately, so the "did anything change?" check always passed. Fixed by moving run state to `<DSH_HOME>/orchestrator/loops/` and comparing both HEAD and porcelain status against the start snapshot.

Both fixes are in source with tests; the running host still holds the 0.3.0 module generation, so a restart is required to re-run the live negative case (checkpoint must reject "no work").

A temporary directory junction (`~/.agents/bmod-method` → `~/.agents/skills/bmod-method`) was used to finish the live run around bug 1 and has been removed.

## Live host check, second pass (0.3.1 loaded)

| Step | Result |
|---|---|
| `bmad_loop_start` on ticket `1.3` | picked `1.3`, baseline recorded |
| `bmad_loop_checkpoint` with **no work** | **rejected**: "工作树没有变化（无新提交、无未提交改动），无法证明 ticket 真的做了。第 1/2 次" |
| create + commit `third.txt` | commit `cc25eee` |
| `bmad_loop_checkpoint` again | accepted, ticket marked done, run finished |
| panel API | `3/3 (100%)`, `loop 1/5 · done`, last `1.3` |
| run state location | `<DSH_HOME>/orchestrator/loops/a0013cd7bff5/` — outside the project |

The screenshot of the sidebar panel confirmed the client half renders (title, cards, progress bars, status pills, environment line). Two cosmetic defects visible there were fixed in the same pass: a raw English `no active initiative` string is now an actionable Chinese reason, and the environment line no longer advertises `bmad-loop`/`pwsh`/`claude`, which the DSH-native loop does not use.

## Accepted risks (deliberately not fixed)

| Risk | Why accepted |
|---|---|
| `/bmad-hub/api/overview` has no authentication | Loopback-only route in the same trust domain as a local shell; DSH's own pages are loopback too. |
| Project lock is process-local | The supported deployment is one DSH instance; two hosts on one project is unsupported, not silent. |
| `spawnSync` environment probes | Three short probes, cached for 60 s; the cost is bounded and the panel needs them. |
| Verify commands ignore abort | Commands are expected to finish within the tool budget; killing the process tree is deferred with worktree isolation. |
| Scaffold answers are hardcoded to the two current BMAD questions | Correct for BMAD 7.0.0; revisit when a BMAD release changes `--list-config-questions`. |
| `projectsRoot` defaults to `D:\...` in this profile's patch | It is this machine's chosen root, not a shipped default. |
| Task `mode` is rewritten when a loop runs | The panel shows the engine that last ran; the declared mode is informational only. |
| Tool layer has no automated tests | Superseded in 0.6.5: `test/tools.test.js` copies the plugin beside a stubbed `@deepseek-ai/dsh-tools` and drives the real handlers. |

## Review-driven tests (0.6.4 / 0.6.5)

The panel review named claims no test checked. Now covered:

- `test/server.test.js` — ticket-domain errors, row normalization, session probing (with and without a session), 404 for `constructor`, detail-cache coalescing, the 20-entry journal cap, a JSON `null` run file.
- `test/tools.test.js` — `apply()` against a fake context with a stubbed `dsh-tools`: tool registration, list, stop (paused and finished), archive, finish (including `TASK.md` write-back).
- `test/client-contract.test.js` — `uiWorkspace` injection, missing service, and blocked/refined/unknown ticket grouping.

Not covered: real browser rendering (clicking 打开会话), live `uiWorkspace` availability in Desktop, and a full `bmad-code-review` run.

## Live acceptance (0.5.3, 2026-11-29)

Ran through the real tools on the restarted host, project `20261129-loop-acceptance`, two tickets:

| Step | Result |
|---|---|
| `bmad_task_init` + two-ticket tree | ✅ |
| `bmad_loop_start` | ✅ returned the `subagent({cwd})` delegation for `1.1` |
| `bmad_loop_checkpoint` with no work | ✅ rejected (`1/2 次`) |
| work + checkpoint | ✅ orchestrator commit `ticket 1.1: Write greeting`, ticket `1.1` done, next `1.2` returned |
| `bmad_loop_checkpoint` on `1.2` with **no work** | ❌ **accepted** — false pass |

**Root cause:** only the first ticket recorded `baselineStatus`; later tickets stored just the head. `tickets.py mark` leaves an untracked `*-plan.md`, so the worktree was already dirty when `1.2` started and that dirt counted as evidence. Fixed in 0.5.4: `nextTicketState` records head + porcelain status + dirty for every ticket, with a unit test pinning "same dirt is not new work".

Resume and environment-fault steps were not reached; they need one more restart to re-run.

## Live acceptance re-run (0.5.4, passed)

Project `20261129-loop-acceptance-2`, two tickets, through the real tools:

| Step | Result |
|---|---|
| `bmad_loop_start` | ✅ delegation for `1.1` |
| checkpoint with no work | ✅ rejected (1/2) |
| work + checkpoint | ✅ orchestrator commit `bd332e1 ticket 1.1: Write greeting`, `1.1` done, next `1.2` |
| checkpoint on `1.2` with **no work** | ✅ **rejected** (the 0.5.3 regression is fixed) |
| second no-work checkpoint | ✅ paused at `2/2`, task blocked |
| `bmad_loop_start` after pause | ✅ resumed the same run (`1/5` kept, current `1.2`) |
| work + checkpoint | ✅ orchestrator commit `bac2e37 ticket 1.2: Write second`, run done |
| `bmad_loop_state` | ✅ `2/5`, both tickets listed |
| `bmad_loop_stop` on a finished run | ✅ "该 run 已 done，无需停止" |
| panel API | ✅ `2/2 (100%)`, loop `2/5 · done` |

`git log` shows exactly two ticket commits; `run.json` records `attempts: {1.1: 1, 1.2: 2}`. Minor cosmetic: a resumed ticket's worker prompt says `风险：未标注` because the resume path carries only ref/title.

## BMAD skill verification (2026-11-29, passed)

A separate project (`20261129-bmad-skill-check`) exercised the BMAD skills themselves, not just the loop:

| Step | Result |
|---|---|
| `render_skill.py` for `bmad-agent-po` (`--require-version 2`) | ✅ rendered Sofia's dispatch |
| Ticket tree authored to the PO template (initiative → epic → story) | ✅ `tickets.py status` parses it; `next` returns `1.1` |
| `render_skill.py` for `bmad-build-auto` | ✅ rendered the workflow |
| Plan + implementation (`sum.py`, `test_sum.py`) | ✅ `python sum.py 2 3` → `5`; `python -m unittest` → 3 tests OK |
| Board transitions | ✅ `tickets.py mark 1.1 built` → state `review`; `mark 1.1 done` → `done`; commit recorded |
| `render_skill.py` for `bmad-code-review` | ✅ renders (full reviewer run not executed) |
| A second story planned the same way, then built through the loop | ✅ `bmad_loop_start` picked `1.2`, `bmad_loop_checkpoint` committed `ticket 1.2: Document the sum CLI`, run done |
| Panel | ✅ after the 60 s progress cache expired: `2/2 (100%)` |

Not exercised: Sofia's interactive coaching (the tree was authored to its template rather than through the dialogue), and a full `bmad-code-review` run (it spawns reviewer subagents).

## Reproduce

```bash
cd plugins/dsh-bmad-orchestrator
node --test                     # fast unit suite (no uv)
node scripts/integration.mjs    # ~1 min, needs uv + BMAD skills installed
```

## Fixes from the 2026-11-29 BMAD review

| Finding | Fix | Test |
|---|---|---|
| `tickets.py mark` refusal parsed as success | `markTicket` returns `ok:false` on a JSON `error` | integration asserts an unknown ref is refused |
| Quoted verify commands reported exit 0 | Windows verify runs from a temp `.cmd` file and inherits the real exit code | unit test: `node -e "process.exit(3)"` → `ok:false, code:3` |
| Zero-ticket project shown as 100 % | `summarize` treats `total === 0` as unplanned | progress unit test |
| Checkpoint passed when git was unusable | `evidenceProblems` refuses without a repository, independent of `allowEmptyChange` | unit tests for no-git / unchanged / changed |
| `stop` then `checkpoint` advanced the board | `runStateProblem` gates on `status === 'running'`; stop clears `current` and never re-blocks a done task | unit tests for stopped/done/running and start blocking |
| Second `start` overwrote an active run | `startBlockedBy` refuses while a running ticket exists | unit test |
| Integration script paused the unit suite / docs counts stale | moved to `scripts/integration.mjs`, counts refreshed | `node --test` no longer runs it |
| Orchestrator did not own the commit | `commitTicket` commits one unit per ticket; worker is told not to commit | integration asserts the orchestrator commit |
| A paused run was overwritten by `start` | `startDecision` resumes it in place | unit test |
| A failed board read closed the run as done | `pickOutcome` separates read failure (pause) from empty queue (done); refine-only also pauses | unit test |
| Environment faults charged an attempt | `isEnvFault` (126/127/`envFaultRc`) pauses without charging | unit test |





## End-to-end loop (0.13.0)

`npm run test:e2e` copies the plugin beside a stub of `@deepseek-ai/dsh-tools`,
creates a real project through `bmad_task_init` (uv + bundled BMAD), plans two
tickets, and drives the real handlers: `bmad_loop_start` → checkpoint without a
review artifact (refused) → checkpoint with `docs/reviews/1.1-review.md` →
no-work checkpoint on ticket 2 (rejected) → checkpoint with `1.2-review.md` →
run done. It asserts two ticket commits, `run.completed.length === 2` and the
recorded attempts. Result: **E2E LOOP PASSED**.


