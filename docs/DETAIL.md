# BMAD Hub

One local project per task, driven by the BMAD method — with a DSH-native loop that builds the ticket tree ticket by ticket, and a sidebar panel that shows every project's progress.

## Why the loop runs in DSH

`bmad-loop` hands each story to an external coding CLI (Claude Code, Codex, Gemini…). That is the wrong executor when DSH itself is the agent. This plugin keeps bmad-loop's **deterministic control loop** — pick ticket → build → verify → mark → next — but the build step is performed by the current DSH agent with the BMAD build skill. No second CLI, no terminal multiplexer, no duplicate credentials.

The orchestrator still owns every judgement: which ticket is next, whether the working tree actually changed, whether verify commands pass, and when a ticket becomes `done`. The model only does the creative work.

## Tools

| Tool | Result |
|---|---|
| `bmad_task_init` | Creates `<projectsRoot>/<YYYYMMDD>-<slug>/`, `git init`, an initial commit, `TASK.md` / `AGENTS.md` / `README.md`, and `_bmad/` via `bmad setup`. Returns a task id. |
| `bmad_task_list` / `bmad_task_get` / `bmad_task_finish` | Task registry, project contents, and closing summary. `finish` also rewrites `TASK.md` (状态 → `done`, 结果 ← summary) and refuses while the loop runs or ready/blocked/refined tickets remain. |
| `bmad_task_rename` / `bmad_task_archive` / `bmad_task_unarchive` | Panel name; archive hides the project but keeps its files and records `previousStatus`; unarchive restores it. |
| `bmad_loop_start` | Picks the next ready ticket (`tickets.py next`), records a git baseline, and returns the worker prompt plus the `subagent` call that runs it. |
| `bmad_loop_checkpoint` | Verifies the work (git diff since baseline, configured `verifyCommands`), requires a built plan and a passing review artifact when `review: required`, marks the ticket `done` through `tickets.py mark`, then returns the next ticket or the run summary. Tickets flagged `hitl` / `plan_checkpoint` park as `awaiting-operator`; release them with `bmad_loop_start({ approvePlan: true })`. |
| `bmad_loop_state` | Run status, completed tickets, current ticket, remaining queue. |
| `bmad_loop_stop` | Stops the run without marking the current ticket. |
| `bmad_project_overview` | Text digest of every project (progress + loop), ready for Feishu. |

## The loop, step by step

```
bmad_loop_start
  → tickets.py next        (ready_to_start / in_progress, blockers respected)
  → git rev-parse HEAD     (baseline)
  → returns: a worker prompt + the subagent call to run it
  → a paused run resumes in place (completed/attempts kept)

subagent({ cwd: <project>, prompt: <worker prompt> })
  → fresh context; runs bmad-build-auto for exactly this ticket
  → returns a short summary when done

bmad_loop_checkpoint
  → git: HEAD moved or worktree dirty?           no → attempt fails, ask again
  → verifyCommands (config, optional)            fail → attempt fails
                                                 126/127/envFaultRc → environment pause, no attempt charged
  → maxAttempts reached?                         yes → run paused, task blocked
  → git commit (the orchestrator owns the commit)
  → tickets.py mark X done
  → next ticket?                                  yes → return its worker prompt
                                                  read failed → pause (not done)
                                                  queue empty → run done
```

**Context isolation.** Each ticket runs in its own child session, so the orchestrator's conversation only accumulates ticket prompts, worker summaries and checkpoint results — not build transcripts, test logs or file contents. Set `worker = "self"` to run the build in the orchestrator session itself (fine for one small ticket, bad for a long run).

State lives under `<DSH_HOME>/orchestrator/loops/<hash-of-project>/` (`run.json` + append-only `journal.jsonl`), **never inside the project**: writing it there would dirty the very worktree the checkpoint uses as evidence. A run survives a DSH restart and can be inspected or resumed.

At each checkpoint the orchestrator compares the git HEAD **and** the porcelain status against the snapshot taken when the ticket started. A ticket with no new commit and no worktree change is rejected — pre-existing dirty files cannot be mistaken for work.

## Sidebar panel

The **BMAD** entry in the left sidebar opens a master–detail panel (polls `/bmad-hub/api/overview` every 15 s, the selected project's detail every 5 s):

- **Left**: one row per project — status, ticket progress, loop state, current ticket.
- **Right**: the selected project with four tabs:
  - **概览** — progress bar, in-progress/review/backlog counts, run status, last five journal events;
  - **看板** — the initiative header (container type + folder), overall progress, status chips, a "下一张可开工" strip, then one card per epic with its progress bar and tickets. Ticket pills use BMAD's `status` vocabulary; expanded rows show risk, HITL, dependencies, blocked reason and refinement state;
  - **运行** — run status, attempts, failure reason, last 20 journal entries;
  - **文件** — path, timestamps, delivery summary.
- **打开会话** calls `uiWorkspace.openSession(sessionId)`; without a recorded session it copies the id. Session status (`running`/`idle`/`offline`) comes from the live agent registry.

The detail route is `GET /bmad-hub/api/project?id=`; tickets come from `tickets.py status`, the run from `run.json`, and the journal tail from `journal.jsonl`. Design notes live in `docs/PANEL_V2.md`.

Progress comes from `tickets.py status` — the same source BMAD's own tooling uses — so the panel, `bmad-plugin-bmad-sprint-board`, and `bmad-loop` never disagree.

## Configuration

| Key | Default | Meaning |
|---|---|---|
| `projectsRoot` | `~/dsh-projects` | Where task projects are created. |
| `defaultMode` | `bmad` | `bmad` (interactive) or `loop` (start the loop by default). |
| `bmadSkillPath` | the bundled `skills/bmad` when present, otherwise `~/.agents/skills/bmad` | BMAD skill used to install `_bmad/` and locate `tickets.py`. |
| `verifyCommands` | `[]` | Commands run at every checkpoint; when empty, the test command is auto-detected. |
| `epicGate` | `true` | Park at an epic boundary until `<epic>-retrospective.md` exists. |
| `requirePlanStatus` | `true` | Read the plan and refuse `draft`/`ready-for-dev`/missing plans. |
| `autoVerify` | `true` | Detect and run `npm test` / `node --test` / `python -m unittest` when no commands are configured. |
| `maxTickets` | `5` | Tickets per run when the caller does not pass `maxTickets`. |
| `maxAttempts` | `2` | Failed checkpoints for one ticket before it is paused or deferred. |
| `deferOnExhausted` | `true` | Mark the exhausted ticket blocked and continue with the next one. |
| `maxEnvPauses` | `3` | Consecutive environment faults before the run pauses. |
| `maxDeferred` | `5` | Consecutive deferrals before the run pauses (systemic failure). |
| `review` | `off` | `required` demands `docs/reviews/<ref>-review.md` with `verdict:`; validated by the checkpoint. |
| `worker` | `subagent` | `subagent` runs each ticket in a fresh child session; `self` builds in the orchestrator session. |
| `envFaultRc` | `75` | A verify command exiting 126, 127 or this code is an environment fault (pauses, no attempt charged). |
| `allowDirtyBaseline` | `false` | Start a run on a dirty worktree (the ticket commit would then include those edits). |
| `allowEmptyChange` | `false` | Accept a checkpoint with no git change (not recommended). |

## Limitations

- A ticket is marked `done` by the orchestrator after verification; `bmad-build-auto` itself stops at `built`. This matches BMAD v7's rule that only a person or an orchestrator closes a ticket.
- The loop is sequential **within a project**: one ticket at a time, because tickets share a worktree, a board and `after` dependencies. Different projects are independent (own directory, own run state, own lock) and two sessions can drive them at the same time.
- With `worker = "self"` the orchestrator's context grows with every build; the default `subagent` mode is what keeps long runs cheap.
- If the agent needs a human decision mid-ticket, it must surface it (the Feishu plugin turns `ask_user_question` into a card) before calling `bmad_loop_checkpoint`.
- A project needs an active initiative before the first `bmad_loop_start`; the tool says so instead of guessing.




