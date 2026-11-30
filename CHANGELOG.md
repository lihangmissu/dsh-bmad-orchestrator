# Changelog

## 1.0.1 — resume-empty closes instead of pausing

- A paused run with no current ticket and no remaining tickets/blockers/refinements now marks the run `done` on `bmad_loop_start` (previously it paused with "没有可开工的 ticket", which is why the clean 1.0 run ended paused after its epic gate).
- `resumeEmptyAction()` covers done/paused/ticket; 122 tests pass; e2e passes.

## 1.0.0 — scope frozen

- Feature work stops here. `docs/SCOPE.md` lists what is shipped and what is a
  deliberate non-goal (worktree, token budget, deferred ledger, T2–T6 store
  layouts, auto-spawned reviewer).
- Recent capabilities included: independent-review gate (`reviewer: independent`),
  epic boundary + retrospective requirement, project-level `tickets.py`, plan
  status gate, HITL park/unwedge, auto-verify, `Bmad-Ticket`/`Bmad-Plan` trailers.

## 0.18.0 — independent review gate and epic boundary

- **Review is now independent**: the worker is told *not* to write the review note. When `review: required` and no artifact exists, the checkpoint returns a ready `subagent(...)` call for a fresh-context reviewer; the artifact must carry `verdict: pass`, `reviewer: independent` and the ticket ref. The worker can no longer satisfy the gate by attesting to its own work.
- **Epic boundary**: after a ticket completes, if its epic's tickets are all `done`/`dropped` and the epic is still open, the run parks as `awaiting-operator` (`awaitingKind: epic`). `bmad_loop_start({ approveEpic: true })` releases it only after `<epic>-retrospective.md` exists; otherwise it tells you to run `bmad-retrospective`. `epicGate: false` disables it (the e2e uses that to run one epic end to end).
- Unit tests for `epicNeedsClosure`; 121 tests pass, e2e passes.

## 0.17.0 — review fixes

- **Project `tickets.py` first**: the loop now runs `<project>/_bmad/method/scripts/tickets.py` when present, falling back to the active skills tree, so a project pinned to another BMAD release reads/writes its own board. A `python` fallback covers hosts without a usable `uv`.
- **HITL is sticky**: `hitl` is also read from `drift.hitl.entry` (entry-only flags); the ready list skips gated tickets when a free ticket exists (no head-of-line blocking); after a person completes a parked HITL ticket, `bmad_loop_start` clears the park instead of dead-ending forever.
- **Recorded commit is the amended one**: after folding the plan into the ticket commit, the run records the new SHA, not the dangling pre-amend one.
- **Plan gate is tested end to end**: the e2e writes a `status: draft` plan first and asserts the checkpoint refuses it, then builds it and continues; `Bmad-Plan` must be project-relative.
- **Auto-verify**: a top-level `*.test.js` with a `package.json` but no test script now selects `node --test`; Windows 9009 counts as an environment fault.
- Docs: HITL contract corrected, config keys/counts refreshed, duplicate changelog headings collapsed.
- Tests: 120 pass; e2e passes.
# Changelog

## 0.16.0 — plan-status gate and Bmad-Plan trailer

- **A checkpoint now refuses a ticket whose plan is not `built`/`done`.** It runs `tickets.py find <ref>`, reads the plan frontmatter and, unless `requirePlanStatus: false`, treats `draft`/`ready-for-dev`/missing plans as a failed attempt. This closes the gap where the loop accepted "code changed" while `bmad-build-auto` had not finished its plan.
- **Ticket commits carry `Bmad-Plan: <path>`** alongside `Bmad-Ticket: <ref>`.
- The e2e now simulates a real build result (writes `ticket: N`, `status: built` before checkpoint) and still passes; a unit test covers draft/built/done/missing.
- The worker prompt's fallback path also requires writing the plan as `ticket: <id>`, `status: built`.
- Tests: 118 pass; integration and e2e pass.
## 0.15.0 — DSH equivalent of `bmad-build-auto ticket <ref>`

DSH's skill tool cannot pass an argument, so the worker could not invoke the official ticket route and fell back to "read the leaf and implement". The worker prompt now carries the exact route:

```
uv run --no-cache _bmad/scripts/render_skill.py --project-root . --skill <skills>/bmad-build-auto --require-version 2
```

and instructs the worker to replace every `{ticket_args}` in the rendered workflow (and in the step files it reads) with the ticket ref, then follow it. If rendering fails, it falls back explicitly and records why. A unit test pins the prompt.

## 0.14.1 — upstream-alignment fixes

- **HITL is never dispatched**: `hitl` tickets park and cannot be released with `approvePlan`; `plan_checkpoint` is the only ticket that `approvePlan` releases. The awaiting run records `awaitingKind`.
- **Ticket commits carry `Bmad-Ticket: <ref>`**, matching bmad-loop's trailer convention; the e2e asserts it.
- Upstream review record: `docs/reviews/2026-11-30-upstream-alignment.md` (context, BMAD usage, git, what still differs).

## 0.14.0 — the loop now verifies what it claims

The dogfood runs showed the checkpoint accepting tickets with `verifyCommands: []`: it compared git state, read the worker's summary, and never ran a test. Fixed:

- **Auto-verify**: when no `verifyCommands` are configured, the checkpoint detects the project's test command (`npm test`, `node --test`, `python -m unittest`) and runs it; a failure spends an attempt. `autoVerify: false` disables it.
- **Evidence is recorded**: each completed ticket now stores `commit` (SHA) and `verify` (command → result) in `run.json` and the journal, so the run record answers "what did this ticket commit and which checks passed".
- E2E now seeds a `package.json` test script, asserts the auto-verify entry and commit SHA are recorded.
- Tests: 116 pass; integration and e2e pass.

## 0.13.3 — dogfood findings

- **Worker prompt handles depth-0 subagents**: if the worker cannot spawn its own reviewers, it is told to implement and self-review rather than stop; with `review: required` it also gets the exact `docs/reviews/<ref>-review.md` contract (verdict, length, ref) in the prompt, not only in the orchestrator's note.
- **The ticket commit absorbs board-generated files**: after `tickets.py mark`, `git commit --amend` folds `*-plan.md` and similar files into the ticket commit, so a finished run leaves a clean worktree (asserted by the e2e; the dogfood project's leftover plan was folded in).
- Tests: 112 pass; integration and e2e pass.

## 0.13.2 — correctness fixes from the full review

- **Lock ownership**: a random token identifies the holder; release only unlinks its own lock; a dead owner pid or a lock older than 6 h is taken over by renaming it aside first, so two contenders cannot both win.
- **Run state is validated**: `run.json` that parses to `null`/a primitive, or does not parse, is backed up (`*.corrupt-*`) and ignored; temp writes use `run.json.<pid>.<uuid>.tmp`.
- **Deferral/human gate**: `defer` and `resume-empty` now park `hitl`/`plan_checkpoint` tickets as `awaiting-operator` instead of dispatching them.
- **Environment faults are capped**: `maxEnvPauses` (default 3) stops a run whose verify command fails for environmental reasons forever.
- **No ticket stealing**: `pickOutcome` prefers `ready_to_start`; an `inProgress`/`review` ticket not owned by the current run is reported as a conflict.
- **Deferred list resets after a success**, so a healthy long run cannot hit `maxDeferred` from sporadic failures.
- **Scaffold reserves its directory atomically**; the panel reports `shown / total` when more than 40 projects exist; the detail cache is pruned.
- Tests: 111 pass; integration and e2e pass.

## 0.13.1 — full review fixes

- **Review artifacts are not work**: a worktree whose only change is `docs/reviews/**` no longer passes the evidence check.
- **The verdict must be `pass`**: `verdict: changes`/`fail`/anything else is a failed checkpoint, not an acceptance.
- **Only `bmad_loop_start` releases a human gate**: checkpoint no longer accepts `approvePlan`, and its message points at the working entry point.
- **`maxTickets` is numeric-safe**: a non-numeric argument falls back to the configured cap instead of persisting `NaN`.
- **Finish refuses a project with ready tickets**, not only blocked/refined ones.
- **The panel keeps its list on a failed poll** instead of showing "no projects".
- **Host guard checks the socket address** as well as `Host` (IPv6 literals included).
- Tests: 109 pass; integration and e2e pass.

## 0.13.0 — a real review gate and a real end-to-end run

- **The review gate is mechanical now**: `review: required` no longer accepts a sentence. The worker writes `docs/reviews/<ref>-review.md` with `verdict: pass|changes`; checkpoint validates the path is inside the project, the file is newer than the ticket started, is at least 200 characters and names the ticket, then records it. Missing/invalid artifacts spend an attempt and pause at `maxAttempts`.
- **End-to-end loop test**: `scripts/e2e-loop.mjs` (`npm run test:e2e`) creates a real project through `bmad_task_init` (uv + bundled BMAD), plans two tickets, and drives `start → review-refused checkpoint → review-file checkpoint → no-work rejection → second ticket → run done`. It asserts the two ticket commits, `run.completed` and attempts. It passes.
- A program/container root now names the available initiatives instead of only refusing.
- `peerDependencies` for `@deepseek-ai/dsh-tools` (optional) and a `test:e2e` script.
- Tests: 108 pass; integration and e2e pass.

## 0.12.0 — production hardening

- **Two modes, explicit**: `bmad` (interactive, normal BMAD v7 planning/build) and `loop` (unattended) share the same project, panel and registry; README now states which to choose.
- **Container roots are not empty**: `program`/multi-initiative parent answers from `tickets.py next` are refused with an actionable message instead of closing the project as done.
- **Human gate**: tickets flagged `hitl` or `plan_checkpoint` pause the run as `awaiting-operator`; `bmad_loop_start`/`bmad_loop_checkpoint` accept `approvePlan: true` to proceed. The panel shows 等待确认.
- **Cross-process lock**: `acquireProject` now also takes a lock file under the run state (pid + timestamp, 6 h stale recovery), so two DSH processes cannot commit the same project simultaneously.
- **Loopback-only API**: both panel routes reject non-loopback `Host` headers (403), hardening the read-only HTTP surface.
- Tests: 105 pass; integration passes.

## 0.11.0 — scale features from bmad-loop

- **Plateau defer (`deferOnExhausted`, default on)**: after `maxAttempts`, the ticket is marked `blocked` through `tickets.py`, recorded in `run.deferred`, its attempt counter reset, and the run continues with the next ticket. `maxDeferred` (default 5) pauses when many tickets fail in a row (systemic failure). The panel shows `跳过 N`.
- **Review gate (`review: required`)**: checkpoint refuses to commit without a `review` argument, spends an attempt on each miss, and pauses after `maxAttempts` instead of looping forever.
- **Paused runs keep their history**: a paused run without `current` (blocked-only, refine-only) is resumed by picking the next ticket, not overwritten by a fresh run.
- **The ticket cap inspects the remainder**: reaching `maxTickets` pauses when blocked/refine/more-ready work remains; only an actually empty tree closes the project as done.
- **Stop takes the project lock**; finish refuses archived/blocked/refined projects; archive records `previousStatus` and `bmad_task_unarchive` restores it.
- **Init preflights `uv` and `git`** before creating anything; scaffold writes a real `.gitignore` (`_bmad/`, env files, caches).
- Tests: 101 pass; integration passes; new tests cover deferred reporting, finish/archive guards, the seeded `.gitignore` and the publishable manifest.

## 0.10.1 — marketplace review fixes

- **Package is publishable**: removed `"private": true`; added `license`, `engines`, and `skills/` to `files` (without it the bundled tree would not ship).
- **Licensing**: added `LICENSE` (MIT) and `THIRD-PARTY-NOTICES.md` with the upstream BMAD-METHOD MIT text and trademark note.
- **No personal path in the bundle**: `cordis.patch.yml` no longer hardcodes `D:\workspace\dsh-projects`; this profile keeps that root through its own patch.
- **Block-scalar frontmatter**: `description: >-` is folded correctly (kept even though the two non-upstream skills were removed below).
- **Only upstream skills ship**: `bmad-drama` (needed the unbundled short-drama set and a hardcoded workbench path) and `bmad-remote-task` (DSH-local guide) were removed; 26 upstream BMAD skills, each with a `bmod.toml`.
- **Blocked work is not "done"**: when only blocked tickets remain, the run pauses with the blocked refs instead of closing the project as completed.
- **A failed `tickets.py mark` spends the failure budget** and pauses, instead of retrying forever.
- **Stop, finish and archive no longer lie**: a stopped run records status `stopped` (not `blocked`); finish/archive refuse while the loop is running.
- **`TASK.md` keeps sections after `## 结果`** when finish rewrites the summary.
- **打开会话 reports the host's result** (`false` triggers the copy fallback).
- Tests: 95 pass; new assertions for blocked picking, block scalars, exact bundled count and per-skill `resourceBase`.

## 0.10.0 — BMAD v7 is inside the plugin

- **26 BMAD v7 skills ship in `skills/`** (2.4 MB, MIT, copied from `bmad-code-org/BMAD-METHOD`). They are contributed through the DSH skill registry (`ctx.skills.registerProvider`) as `bmad-bundled` at bundled rank 600, each with its own `resourceBase`, so `{skill-root}` references and `scripts/` work.
- **No `~/.agents/skills` install is required.** `bmadSkillPath` defaults to the bundled `skills/bmad`; verified by scaffolding a project from it — `_bmad/` installs and `_bmad/method/scripts/tickets.py` exists.
- Frontmatter parser (quoted values, `disable-model-invocation`, `user-invocable`) and provider catalog/load tests; total 95 tests.
- If the user also has copies in `~/.agents/skills`, the filesystem provider (rank 500) wins duplicates; remove them to rely only on the bundle.

## 0.9.0 — project names and a BMAD-shaped board

- **Projects show their own name.** `bmad_task_init` accepts `name`; existing tasks fall back to the directory name without the `YYYYMMDD-` prefix (`20261129-bmad-skill-check` → `bmad-skill-check`), with the original brief-derived title as a subtitle. New `bmad_task_rename` tool renames a project. The old behaviour derived the panel title from the chat brief, which is why it read like a session title.
- **Board follows BMAD v7 vocabulary.** A ticket pill now reflects `status` (`draft`, `ready-for-dev`, `in-progress`, `in-review`, `built`, `done`, `blocked`, `dropped`), not the coarser `state`; `HITL` tickets are marked; the expanded row keeps dependencies and the blocked reason.
- **The board leads with the initiative**: container type + folder, overall progress bar, counts for in-progress/review/done/blocked/refine/empty epics, then a "下一张可开工（ready_to_start）" strip taken from `tickets.py status.ready_entries`.
- **Epic cards** carry their own progress bar, refine and blocked badges.
- Host detail now returns container metadata, ready entries, unrefined epics, and per-ticket `hitl`/`estimate`/`covers`/`blocks`.
- Tests 90; integration asserts the board's initiative metadata.

## 0.8.0 — one BMAD plugin

- **Board tab, built in.** The panel now groups tickets by epic (`1 epic-sum-cli · 2/3`), shows each epic's refine/blocked state, and summarises the gaps: blocked tickets, unrefined tickets/epics, empty epics. This replaces the third-party sprint board for day-to-day use.
- Detail returns `board` (epics with tickets/counts, gaps, totals); the pure `buildBoard()` lives in `lib/board.js` with 5 tests.
- Integration asserts the board shape against a real BMAD project.
- Total: 88 tests.

## 0.7.1 — panel open is fast

- **`uv run --no-cache` removed from the read paths** (`tickets.py status` and the progress probe). uv's cache was being thrown away on every panel poll; the same call now costs ~0.3 s instead of ~2 s.
- **Environment probes no longer block the host.** `spawnSync` ×3 (up to 15 s each, on the event loop) replaced with parallel async probes (2 s cap), warmed in the background when the plugin applies. Measured 62 ms; the first panel response no longer waits for them.
- **Projects are summarized with 4-way concurrency** instead of one at a time. Six projects: 761 ms cold (was ~5.5 s).
- Integration still passes; tests 83.

## 0.7.0 — historical sessions

- **Old projects can open their session again.** Tasks created before 0.6 have no `sessionId`; the detail route now matches them against DSH's session projection cache (`<DSH_HOME>/storages/session_projcache/sessions/<id>.json`) by `workingDirectory`, preferring the newest non-archived session. The panel marks it `会话 … · 历史`.
- **No match? Pick one.** The detail returns up to 8 candidate sessions from the project directory and its workspace root; the panel renders a "选择历史会话" dropdown instead of a dead button.
- Subagent sessions are excluded; archived sessions are only used as a fallback and are labelled.
- 6 new tests (`test/sessions.test.js`): index filtering, newest-match, archived-only fallback, directory mismatch, candidate ordering. Total 83.

## 0.6.5 — tests the review asked for

- **Server tests** (`test/server.test.js`, 8): ticket-domain errors surface instead of an empty board; row normalization; no-session / live-session probing; 404 for unknown and `constructor`; two polls inside the TTL share one read; journal capped at 20; a JSON `null` run file does not break the detail.
- **Tool-layer tests** (`test/tools.test.js`, 6): the plugin is copied beside a stub of `@deepseek-ai/dsh-tools`, `apply()` is driven with a fake context, and the handlers are called for real — registration, list, stop (paused and finished), archive, and finish writing `TASK.md`.
- Client tests (3): `uiWorkspace` injection, missing service, ticket grouping with blocked/refined/unknown states.
- Total: 77 unit/contract tests; integration still passes.

## 0.6.4 — BMAD review of panel v2

Three lenses (adversarial / edge-case / verification-gap) reviewed the panel. Fixed:

- **Cache maths**: the detail TTL (4 s) was shorter than the 5 s poll, so every poll missed. Detail is cached 15 s, tickets 10 s, and the key includes `updatedAt` so a status change invalidates it.
- **Domain errors became empty boards**: `readTickets` ignored `tickets.py`'s JSON `error`; it now reports it (localized) instead of "还没有 ticket".
- **A failed poll blanked the panel**: overview/detail errors keep the last good data and show a banner; a detail 404 stops the poll and says the project is gone.
- **Wrong project's detail on switch**: the pane is keyed by project id, stale/mismatched payloads are discarded, and each poll aborts its predecessor (sequence guard).
- **打开会话 reported success it did not have**: it now requires `openSession === true`, otherwise copies the session id and says so; the clipboard result is awaited and honest.
- **Blocked/refine tickets were invisible**: `tickets.py` maps status `blocked` to state `in-progress`; grouping now splits blocked and unrefined tickets, and the KPI counts `status === 'blocked'`.
- **`?id=constructor` returned 500**: `getTask`/`patchTask` use `Object.hasOwn`.
- **`summarizeLoop` threw on a JSON `null` run file**.
- **Session link went stale after the first checkpoint**: every checkpoint transition now records `sessionId`.
- 63 unit/contract tests (3 new: uiWorkspace injection, its absence, ticket grouping).

## 0.6.3 — panel review fixes

- **"打开会话" was silently doing nothing.** The client read `ctx.uiWorkspace` directly, which the client context rejects without an injection; it now captures the service through `ctx.inject(['uiWorkspace'])` and falls back to copying the session id.
- **Detail polling could show the wrong project.** Switched to an aborted per-selection effect, so a slow response for project A cannot overwrite project B.
- **The detail route spawned two `uv` reads per 5 s poll.** Progress and tickets are cached and fetched in parallel, and the whole detail response is cached for 4 s.
- **"已阻塞" was always 0.** It read a non-existent `progress.problem`; it now counts tickets in the `blocked` state.
- A failed detail load now offers a retry button.

## 0.6.2

- The session-status probe is injected through `ctx.inject(['agents'])` instead of reading `ctx.agents` from the route handler, which Cordis rejects without an injection. Projects without a recorded session stay `unknown`.

## 0.6.1

- Session status now resolves through the host agent registry (`ctx.agents` or `ctx.get('agents')`) and stays `unknown` instead of `offline` when the registry is unavailable.
- Tickets with a state the panel does not know (for example `planned`) fall into an "其他" group instead of disappearing.

## 0.6.0 — panel v2

- **Master–detail panel.** The left column lists every project with health at a glance; the right side shows the selected project's overview, grouped tickets (click a row to expand), the loop run and its journal, and file metadata.
- **Session linkage.** `bmad_task_init` / `bmad_loop_start` record the calling `sessionId`; the panel shows the session status and an **打开会话** button that calls `uiWorkspace.openSession`. Without a session it copies the id instead.
- **New host route** `GET /bmad-hub/api/project?id=`: tickets from `tickets.py status`, run summary with attempts/failure, last 20 journal entries, session status.
- Overview now carries `sessionId` and `currentTicket`.
- Integration test covers both panel routes.

Design notes: `docs/PANEL_V2.md`.

## 0.5.4 — live acceptance found a false pass

- **The second and later tickets of a run could pass with no work.** Their snapshot recorded only the git head, not the porcelain status or dirty bit, so any pre-existing dirt — notably the `*-plan.md` file that `tickets.py mark` leaves untracked — counted as evidence. `nextTicketState` now records head + status + dirty together, and both the first and later tickets use it.
- Added a unit test that pins "the same pre-existing dirt is not new work".

## 0.5.3 — selective hardening

Only the cheap fixes that delete a real failure mode; the rest are documented as accepted.

- Child output is decoded incrementally (`setEncoding`), so a large Chinese payload no longer gets U+FFFD at pipe boundaries.
- The panel cache lives 60 s and coalesces concurrent loads, so a 15 s poll no longer spawns a `uv run` sweep per project per tick.
- A corrupt `tasks.json` is copied to `tasks.json.corrupt-<ts>` before the registry resets.
- Removed the `epic` argument from `bmad_loop_start`: it was accepted and ignored.

## 0.5.2 — review leftovers (cheap ones)

- Archived tasks are refused by start/checkpoint/stop instead of reappearing in the panel mid-run.
- A structurally inconsistent run (`running` with no current ticket, e.g. after a crash) is reported instead of being silently overwritten by a fresh run.
- The panel summary and run summary tolerate a hand-edited `run.json` missing `completed`, instead of returning 500 for every project.

## 0.5.1 — review pass

- **A fresh run requires a clean worktree** (like bmad-loop's preflight), so the orchestrator's single `git add -A` commit cannot sweep unrelated edits into a ticket. Opt out with `allowDirtyBaseline`.
- **A resumed run re-checks that its ticket is still dispatchable**; if the ticket moved, was blocked or already finished, the run stays paused with the reason.
- Resume clears a stale `run.failed`, so the panel no longer shows a failure beside a running ticket.
- The "continue a paused run" message no longer tells the user to restart it from scratch.

## 0.5.0 — bmad-loop parity pass

Keeps bmad-loop's control philosophy while the executor stays DSH (see `docs/PARITY.md`).

- **Orchestrator owns the commit.** After verify passes, the plugin commits the ticket as one unit (`ticket <ref>: <title>`); the worker is told not to commit.
- **Paused runs resume in place.** `bmad_loop_start` on a paused run keeps `completed`/`attempts` and re-renders the current ticket instead of overwriting the run.
- **Environment faults do not charge an attempt.** A verify command exiting 126/127 or `envFaultRc` (default 75) pauses the run with an environment reason.
- **"Could not read the board" no longer closes the run.** A failed `tickets.py next` pauses; only a genuinely empty queue finishes the run. A `ready_to_refine`-only tree also pauses.
- `startDecision` / `pickOutcome` / `isEnvFault` / `commitTicket` are pure or testable seams; 3 new unit tests and the integration script now exercises the orchestrator commit.
- `docs/PARITY.md` records what was kept, adapted and deliberately dropped.

## 0.4.0

- **Each ticket now runs in a fresh child session.** `bmad_loop_start` / `bmad_loop_checkpoint` return a self-contained worker prompt plus the `subagent({ cwd })` call to run it; the orchestrator's context only keeps ticket prompts, worker summaries and checkpoint results instead of every build transcript. Set `worker = "self"` to build in the orchestrator session (debugging, one small ticket).
- `lib/dshloop.js` gains `renderWorkerPrompt` / `renderDelegation`; 3 tests pin the self-contained brief, the subagent hand-off and the `self` mode.
- Docs, the `bmad-remote-task` skill and the intake note describe the delegation.

## 0.3.2

Fixes from the BMAD review of 2026-11-29:

- **`tickets.py mark` refusals are failures.** A JSON `error` used to be read as success, so a checkpoint could report "done" while the board never changed.
- **Quoted verify commands keep their exit code.** Windows now runs each `verifyCommands` entry from a temporary `.cmd` file instead of letting `cmd /c` re-parse quotes.
- **A project with zero tickets is "not planned", not 100 %.** The sidebar no longer shows a full green bar for an empty tree.
- **Checkpoint refuses when git cannot prove anything** (no repo, no HEAD) instead of skipping the evidence check.
- **The run state machine is enforced:** `stop` then `checkpoint` no longer advances; a second `start` cannot overwrite a running ticket; stopping never re-blocks a done task.
- **`bmad_task_finish` now writes `TASK.md` back.** The status line becomes `done` and the 结果 section is replaced with the delivery summary (previously TASK.md stayed at `created`). A missing TASK.md is reported, not an error. Adds `lib/taskfile.js`.
- The integration script moved to `scripts/` so `node --test` stays a fast, uv-free unit suite; test counts in the docs were corrected (50 unit tests).

## 0.3.1

- **Fixed a false pass in the loop checkpoint.** Run state used to be written inside the project (`.bmad-hub/loop`), so the first status write made the worktree dirty and `bmad_loop_checkpoint` accepted a ticket with no work. State now lives under `<DSH_HOME>/orchestrator/loops/<hash>/`, and the checkpoint compares the git HEAD *and* the porcelain status against the start-of-ticket snapshot.
- **Fixed skills-root resolution.** The plugin looked for `tickets.py` at `<skills>/../..`; `lib/paths.js` now picks the directory that actually contains `bmod-method/scripts/tickets.py`.
- Added 12 tests (36 unit + contract tests total; integration now also asserts "no work fails, untracked work passes").
- Unplanned projects show an actionable Chinese reason instead of the raw `no active initiative` error, and the environment line drops `bmad-loop`/`pwsh`/`claude` (not used by the DSH-native loop).

## 0.3.0

- **DSH-native loop.** `bmad_loop_start` / `bmad_loop_checkpoint` / `bmad_loop_state` / `bmad_loop_stop` replace the external `bmad-loop` runner: the build step runs in the current DSH agent with the BMAD build skill.
- Deterministic checkpoint: git baseline, optional `verifyCommands`, attempt budget, `tickets.py mark done`, then the next ready ticket.
- Per-project transition lock; run state in `.bmad-hub/loop/run.json` + append-only journal, schema-tagged.
- Sidebar panel (host route `/bmad-hub/api/overview` + client module) listing every project with ticket progress and loop counters.
- `bmad_project_overview` digest tool for Feishu.
- Initial commit at scaffold time so the first checkpoint has a baseline.
- Slug generation tags non-ASCII titles with a content hash to avoid directory collisions.

## 0.2.0

- Sidebar panel and overview API; progress read through `tickets.py status`.
- `dsh-plugin-bmad-sprint-board` recommended as the in-session deep view.

## 0.1.0

- `bmad_task_init` project scaffolding (`_bmad`, git, TASK/AGENTS/README).
- Task registry in `~/.dsh/orchestrator/tasks.json`.













