# dsh-bmad-orchestrator

A DeepSeek Harness plugin that gives every task its **own git-backed project on
disk**, runs **BMAD v7** inside it (bundled — nothing extra to install), and shows
every project's progress in the sidebar.

## In one minute

- **Project** = a folder with its own git history, `TASK.md` (what to build) and
  `_bmad/` (the BMAD v7 framework). `bmad_task_init` creates it.
- **Two ways to work**, chosen per project:
  - `bmad` — you stay in the conversation: a planning agent (Sofia) breaks the
    work into **tickets**, then you build them with `bmad-build` (ticket by
    ticket) or `bmad-build-auto` (no questions).
  - `loop` — you start a run and walk away: the plugin picks the next ticket, a
    fresh subagent builds it, the checkpoint verifies the work, commits it, and
    marks it done. Failing tickets are set aside instead of blocking the run.
- **Ticket** = one small, verifiable item on the project's BMAD board
  (`backlog → in-progress → review → done`), normally one story.
- **The panel** shows each project, its tickets, the loop run and how to jump
  back to the DSH session that drove it.
- **The executor is DSH itself** — no Claude Code/Codex, no terminal multiplexer,
  no second login.

## 中文速览

- 每个任务 = 一个独立 git 项目，里面装好 BMAD v7，不需要你另外装 skill。
- 两种用法：`bmad` 模式你自己带着 agent 走规划/实现；`loop` 模式无人值守逐张票做。
- 每张票由子 agent 实现；checkpoint 用「git 工作树变化 + verify 命令 + 评审产物」验收，再提交、标 done。
- 卡住的票会标记 blocked 并跳过；达到上限才暂停。
- 侧栏看板看项目、票据、运行状态，并可跳回对应会话。

## Two modes, one project

| Mode | Who drives | What happens |
|---|---|---|
| `bmad` | You | Sofia plans epics/stories; you call `bmad-build` / `bmad-build-auto`; the panel follows `tickets.py` |
| `loop` | The plugin | `bmad_loop_start` → fresh subagent builds one ticket → `bmad_loop_checkpoint` verifies, commits, marks done → next ticket |

Optional gates: `review: required` demands a review artifact for every ticket;
`approvePlan: true` releases a `plan_checkpoint` ticket only; `hitl` tickets must be completed by a person.

## What "verified" means in the loop

For the current ticket, `bmad_loop_checkpoint` checks, in order:

1. **The worktree actually changed** — HEAD or `git status --porcelain` differs
   from the snapshot taken when the ticket started (no free pass, even on untracked files).
2. **Your verify commands pass** — `verifyCommands` in the config.
3. **A fresh-context review artifact is valid** when `review: required` —
   `docs/reviews/<ref>-review.md`, inside the project, newer than the ticket,
   ≥200 chars, names the ticket, with `verdict: pass|changes`.
4. **The board write succeeds** — `tickets.py mark <ref> done`; only then does
   the run advance.

Failures count as attempts (`maxAttempts`, default 2). After that the ticket is
marked blocked and deferred (`maxDeferred`, default 5) so a large run does not
stop; a blocked-only or unrefined-only tree pauses instead of pretending the
project is done. Environment faults (126/127/75) pause without spending an
attempt. Before your first loop the project needs an **active initiative** with
a ticket tree — the tool says so rather than guessing.

## What is verified, and what is not

- **Automated:** 122 unit/contract/tool tests (`node --test`), a real BMAD
  integration (`npm run test:integration`), and an end-to-end loop run
  (`npm run test:e2e`) that creates a project, plans two tickets, and drives
  start → review refusal → review artifact → no-work rejection → done.
- **Not verified:** the panel in a real browser (clicking 打开会话), Feishu
  send/receive, host restart mid-run, macOS/Linux.

## Before you install

- DSH desktop or web, `>=0.2.2-rc.5 <0.3.0`, with the plugin loader and skill registry.
- Node.js 20 or newer; `uv` (provides Python) and `git` for projects and loop commits.
- It writes under `projectsRoot`, commits in each project, keeps run state in
  `<DSH_HOME>/orchestrator/`, and serves a read-only API on localhost.
- License: MIT. Bundled BMAD skills: MIT, © BMad Code, LLC — see `THIRD-PARTY-NOTICES.md`.

## Install

Ask the agent to install it (marketplace name or a local path):

```js
plugin_manager({ action: "install_bundle", target: "dsh-bmad-orchestrator" })
```

Or **Settings → Plugins → Add plugin** with the directory path. Restart DSH after either.

## Configure

Set keys in the profile patch under the `bmad-orchestrator` row. The three a buyer
usually changes:

| Key | Default | Meaning |
|---|---|---|
| `projectsRoot` | `~/dsh-projects` | Where projects are created (a profile patch may override it; this machine uses `D:\workspace\dsh-projects`) |
| `defaultMode` | `bmad` | `bmad` or `loop` |
| `epicGate` | `true` | Pause at an epic boundary until its retrospective exists |
| `requirePlanStatus` | `true` | Refuse a checkpoint whose plan is not `built`/`done` |
| `autoVerify` | `true` | Run the detected test command when `verifyCommands` is empty |
| `review` | `off` | `required` demands the review artifact described above |

Full table (all 16 keys): [docs/DETAIL.md](docs/DETAIL.md#configuration).

## Docs

Scope and non-goals: [docs/SCOPE.md](docs/SCOPE.md).

| Page | Question it answers |
|---|---|
| [docs/DETAIL.md](docs/DETAIL.md) | How the tools, loop and panel work; every config key |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | What has actually been run, and what has not |
| [docs/USAGE.md](docs/USAGE.md) | 中文：什么时候值得单独建项目 |
| [docs/PARITY.md](docs/PARITY.md) | 中文：和 bmad-loop 的设计差异与取舍 |

## Layout

```
index.js            host tools, config, route registration
client.js           sidebar panel
lib/                registry, scaffold, loop, panel server, sessions, bundled skills
skills/             26 bundled BMAD v7 skills (MIT)
docs/               detail, verification, usage, parity
scripts/            integration and end-to-end runs (repository only)
```










