# dsh-bmad-orchestrator

A DeepSeek Harness plugin that turns a task into its own local project, drives it with **BMAD v7** (built into this plugin — no separate skill install), and shows every project's progress in the sidebar.

## What it does

- **One task → one project.** `bmad_task_init` creates `<projectsRoot>/<date>-<slug>/`, initialises git, writes `TASK.md` / `AGENTS.md` / `README.md`, and installs `_bmad/`.
- **BMAD is bundled.** 26 BMAD v7 skills live in `skills/` (MIT, from `bmad-code-org/BMAD-METHOD`) and are registered on the host skill registry as `bmad-bundled`. Users need nothing in `~/.agents/skills`; project setup reads the bundled `bmad` skill.
- **Closing writes back.** `bmad_task_finish` records the summary and rewrites `TASK.md` (状态 → `done`, 结果 ← summary) so the project's own record matches the registry.
- **DSH-native loop.** `bmad_loop_start` picks the next ready ticket from the project's ticket tree; the agent builds it with `bmad-build-auto`; `bmad_loop_checkpoint` verifies the work and marks the ticket done through `tickets.py mark`, then hands out the next ticket.
- **Progress you can trust.** Both the sidebar panel and `bmad_project_overview` read `tickets.py status`, the same source BMAD's own tooling uses.
- **Feishu-ready.** The Feishu bridge plugin turns chat into sessions; this plugin supplies the project/loop layer and a digest tool for status questions.

No external coding CLI, no terminal multiplexer, no duplicate credentials: the executor is the DSH agent itself.

## Two modes, one project

- **bmad** — normal BMAD v7 development: Sofia plans, `bmad-build` / `bmad-build-auto` implement, the panel follows tickets. Nothing forces the loop.
- **loop** — unattended: the loop picks the next ready ticket, a fresh subagent builds it, the checkpoint verifies and commits, and stuck tickets are deferred. `review: required` adds a review gate, `approvePlan` releases HITL tickets.

Pick per project with `bmad_task_init({ mode })`; both share the registry, panel and `tickets.py`.

## Before you install

- DSH desktop or web with the plugin loader and skill registry (`0.2.2-rc.5` or newer).
- Node ≥ 20. `uv` (which provides Python) and `git` are needed for project setup and loop commits.
- Tested on Windows 11; macOS/Linux are untested.
- It writes under `projectsRoot`, makes git commits in each project, keeps state in `<DSH_HOME>/orchestrator/`, and exposes a read-only loopback API at `/bmad-hub/api/*`.
- License: MIT. Bundled BMAD skills: MIT, © BMad Code, LLC — see `THIRD-PARTY-NOTICES.md`.

## Install

```bash
# through the agent tool, from a marketplace entry:
plugin_manager({ action: "install_bundle", target: "dsh-bmad-orchestrator" })
# or from a local directory:
plugin_manager({ action: "install_bundle", target: "<absolute path>" })
```

Or **Settings → Plugins → Add plugin** with the directory path, then restart DSH.

## Configure

In the profile patch (`cordis.patch.yml` of this bundle), under the `bmad-orchestrator` row:

| Key | Default | Meaning |
|---|---|---|
| `projectsRoot` | `D:/workspace/dsh-projects` (set in the patch) | Where task projects are created |
| `defaultMode` | `bmad` | `bmad` or `loop` |
| `bmadSkillPath` | the bundled `skills/bmad` | BMAD skill used for `_bmad/` and `tickets.py`; set it to override |
| `verifyCommands` | `[]` | Commands run at every checkpoint |
| `maxTickets` | `5` | Tickets per loop run |
| `maxAttempts` | `2` | Failed checkpoints before a ticket is paused or deferred |
| `deferOnExhausted` | `true` | Mark the exhausted ticket blocked and continue with the next one |
| `maxDeferred` | `5` | Consecutive deferrals before the run pauses (systemic failure) |
| `review` | `off` | `required` makes checkpoint demand a `bmad-code-review` conclusion |

## Verify (from the repository)

```bash
node --test                     # 108 unit, contract and tool-layer tests (no uv needed)
npm run test:integration        # real BMAD project + ticket tree, ~1 min
npm run test:e2e                # real project, two tickets, review gate, ~1 min
```

The package ships the runtime only; `test/` and `scripts/` are not in the tarball.

See [docs/VERIFICATION.md](docs/VERIFICATION.md) for what is and is not covered.

## Layout

```
index.js            host plugin: tools, route registration, config
client.js           sidebar panel (lazy-CJS factory, React from the host)
lib/store.js        task registry (atomic, serialized)
lib/scaffold.js     project scaffold + baseline commit
lib/dshloop.js      loop state, ticket selection, board writes, project lock
lib/progress.js     tickets.py status → progress numbers
lib/server.js       GET /bmad-hub/api/overview
docs/               DETAIL, VERIFICATION
```



