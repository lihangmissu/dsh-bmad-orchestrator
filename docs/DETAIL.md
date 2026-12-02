# BMAD 任务编排：工作原理

一个任务一个本地项目，用 BMAD 方法推进：loop 跑在 DSH 里，按 ticket 树一张张做；侧栏看板显示每个项目的进度。

## 为什么 loop 跑在 DSH 里

官方的 `bmad-loop` 做两件事。它自己决定下一张 ticket、怎么验收、什么时候标完成；写代码那一步则另外启动一个编码 CLI（Claude Code、Codex、Gemini），放在终端复用器里跑。

这个插件只借用前一半。写代码由 DSH 自己做：loop 派一个 subagent，用 BMAD 的构建技能完成这一张 ticket。DSH 本来就是 agent，不必再在旁边启动第二个 CLI，也不用终端复用器和另一套登录。

下一张是哪张、工作区是不是真的变了、验证命令过没过、什么时候把 ticket 标成 `done`，这些仍由插件代码判断。模型只负责写代码和方案。

## 工具

| 工具 | 作用 |
|---|---|
| `bmad_task_init` | 建 `<projectsRoot>/<YYYYMMDD>-<slug>/`，`git init`，写 `TASK.md` / `AGENTS.md` / `README.md`，用 `bmad setup` 装好 `_bmad/`，连同 `_bmad/` 做初始提交（BMAD 让 `_bmad/` 进仓库，它自己的 `.gitignore` 挡住个人配置 `*.user.toml` 和渲染缓存）。返回任务 id。 |
| `bmad_task_adopt` | 把用户已有的 git 仓库原地接入（见[接入已有仓库](#adopt)）。返回任务 id；同一个仓库再调一次返回已有的那个。 |
| `bmad_task_list` / `bmad_task_get` / `bmad_task_finish` | 任务登记（列出看板上的项目名，用户按名字说的项目靠它找到）、项目内容（另含 ticket 进度、run 状态，以及在当前会话里怎么接着做）、收尾总结。`finish` 还会改写 `TASK.md`（状态 → `done`；结果 ← 总结，但只在结果还是占位文字时才写，agent 自己写好的不会被覆盖），并单独提交这个文件；loop 还在跑，或还有 ready / blocked / refined 的 ticket 时拒绝收尾。 |
| `bmad_task_rename` / `bmad_task_archive` / `bmad_task_unarchive` | 看板里显示的名字；归档只是隐藏项目，文件都在，并记下 `previousStatus`；取消归档恢复原状态。 |
| `bmad_loop_start` | `bmad` 模式的项目先请用户同意无人值守（确认卡；弹不了卡片时是文字说明加 `approveLoop`），同意后项目转 `loop` 模式，只问一次。然后挑下一张可以开工的 ticket（`tickets.py next`），记下 git 基线，返回 worker 提示词和运行它的 `subagent` 调用。 |
| `bmad_loop_checkpoint` | 验收工作（基线以来的 git 变化、验证命令），要求 plan 是 `built` / `done` 且评审镜头跑过；技能建议复审时派一个新的复审；把 `deferred:` 收进 `deferred-work.md`；把这张 ticket 合成一个提交；通过 `tickets.py mark` 标 `done`（并读回确认）；然后返回下一张 ticket 或运行总结。gate：`hitl` 停靠；`plan_checkpoint` ticket 等 `bmad_loop_start({ approvePlan: true })`（细化过的看 story 文件，没细化的在规划腿之后看 plan）；`done_checkpoint` ticket 落地后等 `approveDone: true`；epic 的最后一张进入 [epic 收尾](#epic-boundary)。plan 和 done gate 还会弹审批卡（见[审批卡](#approval-cards)）。跑完给出交接报告。 |
| `bmad_loop_state` | run 状态、已完成的 ticket、当前 ticket、剩余队列。 |
| `bmad_loop_stop` | 停止 run，不给当前 ticket 打标记。 |
| `bmad_project_overview` | 所有项目的文字摘要（进度 + loop），可以直接发飞书。 |

## loop 一步一步

```
bmad_loop_start
  → 项目是 bmad 模式、还有没做完的 ticket、没有在跑的 run？
      能弹卡片   → 确认卡列出这些 ticket；同意 → 项目转 loop 模式，往下走
                   没同意 / 没人回答 → 不启动，什么都不改，项目保持 bmad 模式
      弹不了卡片 → 返回文字说明，等用户同意后带 approveLoop 再调
  → tickets.py next        （ready_to_start / in_progress，遵守阻塞关系）
  → 取 ready_to_start 的第一张（BMAD 无人值守指南）：
      hitl                      → 跳过并说明，取下一张；只剩 hitl 时 run 等人
      细化过的 plan_checkpoint  → run 停在这张，等 approvePlan，不先做后面的
      没细化的 plan_checkpoint  → 先派规划腿（Halt after planning.）
  → git rev-parse HEAD     （基线）
  → 返回：worker 提示词 + 运行它的 subagent 调用
  → 暂停过的 run 原地恢复（已完成和尝试次数都保留）

subagent({ cwd: <项目>, prompt: <worker 提示词> })
  → 全新上下文；只为这一张 ticket 跑 bmad-build-auto
  → 做完返回一段简短总结

bmad_loop_checkpoint
  → active_initiative 还是固定的那个？          否 → run 暂停
  → plan 被构建技能标成 blocked？              是 → 按原因升级给人，run 暂停，不算尝试，不回滚
  → 没有 plan，留下了 bmad-build-auto-result-*.md？  是 → 报告，run 暂停，不重试
  → 规划腿（没细化的 plan_checkpoint）？        ready-for-dev → 等 approvePlan；做过头了 → 暂停
  → git：HEAD 动了或工作区有改动？              否 → 本次尝试失败
  → 验证命令（配置的或固定下来的自动识别命令）  失败 → 本次尝试失败
                                                126/127/envFaultRc → 环境问题暂停，不算尝试
  → plan 是 built/done，lenses_ran 不为空？     否 → 本次尝试失败（plan 的评审路线是 none，
                                                     或配置 review 为 off 时跳过这项）
  → 尝试失败，还有预算？                        WIP 提交，built plan → in-progress，带着原因重新派发
  → 到了 maxAttempts？                          跳过（保存现场 + 回滚）或暂停
  → followup_review_recommended？               是 → 同一个 `ticket <ref>` 交给新的 subagent（≤ maxReviewCycles）
  → deferred: → <initiative>/deferred-work.md
  → 合成一个 ticket 提交：基线以来技能的提交加上剩余改动，带 trailer
  → tickets.py mark X done，从磁盘读回确认
  → epic 做完（epicGate）且是 done_checkpoint？ 是 → 等 approveDone；下一次
                                                     bmad_loop_start 进入 epic 收尾
  → epic 做完（epicGate）？                     是 → epic 收尾（见下）
  → 到了 maxTickets？                           是 → 还有 ticket 就暂停，没有就收尾
  → done_checkpoint 且后面还有 ticket？         是 → 等 approveDone（run 的最后一张、
                                                     到达 maxTickets 时不停，和 bmad-loop 一样）
  → 有下一张？                                   是 → 按上面「取第一张」的规则挑，返回它的 worker 提示词
                                                 读取失败 → 暂停（不算做完）
                                                 队列空了 → run 完成 + 交接报告
```

<a id="epic-boundary"></a>
### epic 收尾

按 bmad-loop 的 ticket 树模式来跑，`bmad-retrospective` 和 `bmad-agent-po` 各管各的：

```
epic X 的最后一张 ticket 落地
  → run 等待（awaitingKind: epic）；回复：在 subagent 里跑 `bmad-retrospective -H X`
bmad_loop_start
  → ticket 树里找不到 epic X？                   是 → 说明情况，run 等待
  → 还没有回顾，epic 也还开着？                  是 → 再提醒一次（关掉的 epic 不需要回顾）
  → 单独提交回顾                                 chore(retro): X retrospective
  → epic 还开着？                                是 → 交给 bmad-agent-po：Sofia 对照
                                                      Requirements / Done when 做关闭检查，
                                                      用户确认后她标成 done（或 dropped）并提交
  → epic 文件夹已提交（git 能确认）？            否 → 说明情况
  → epic-closed，同一次调用接着挑下一张 ticket
```

只有一个 epic 的小项目里，这个 epic 本身就是容器（`_bmad-output/epic-x/`），`tickets.py status` 不列 `epics`。流程一样，只有三处不同：epic 的状态从它的 epic 文件读，回顾写在 `_bmad-output/epic-x/epic-x-retrospective.md`，`-H` 传的是这个文件夹的路径。

回顾的结论只展示，不据此行动：BMAD 的回顾只负责写文档，关闭 epic 是用户的事，通过 Sofia 来做。插件从不改 epic 文件。tickets.py 只有在 epic X 的文件写着 `done` 时，才认为 `after: [epic-X]` 满足了，所以这样关闭 epic，后面的 epic 才能开工。放弃（dropped）的 epic 不需要回顾。

**上下文隔离。** 每张 ticket 在自己的子会话里跑，编排器的对话里只累积 ticket 提示词、worker 总结和 checkpoint 结果，不会有构建过程、测试日志或文件内容。设 `worker = "self"` 就在编排器会话里直接构建（一张小 ticket 没问题，长时间运行不合适）。

状态存在 `<DSH_HOME>/orchestrator/loops/<项目路径的哈希>/` 下（`run.json` + 只追加的 `journal.jsonl`），**从不放进项目里**：放进去会弄脏 checkpoint 拿来当证据的工作区。run 能扛过 DSH 重启，可以查看，也可以恢复。

**换个会话接着做。** 项目不属于某个会话：所有工具都按 `taskId` 找项目，system prompt 要求用户提到已有项目时先用 `bmad_task_list` 找到它，不再新建。新需求交给 `bmad-agent-po` 加进这个项目的 ticket 树。

<a id="run-owner"></a>
**谁来驱动 run。** 一个没结束的 run（`running`、`paused`、`awaiting-operator`）只有一个驱动者：最后推进它的会话，记在 `run.json` 的 `owner` 里（1.1 之前的 run 没有这一项，用任务记录的 `sessionId`）。规则在 `lib/lease.js`，所有入口共用：

- **在哪判断**：`bmad_loop_start`、`bmad_loop_checkpoint`、`bmad_loop_stop` 都先拿项目锁，再读 `run.json`，再判断，判断通过才改 run。不会出现两个会话各拿着旧记录都通过检查的情况。
- **驱动者是否还在**，只看 DSH 给的事实，不按时间猜：
  - 在干活：它的状态是 `running`（正在一轮对话里、在调工具、或在等它弹出的审批卡），或它底下任何一个 subagent 在跑（全部 subagent 都算，不只是最近 40 个）；
  - 已停：状态是 `idle` 且底下没有 subagent 在跑，或 DSH 里已经没有这个会话（关掉了，或重启后还没加载）；
  - 不知道：没有 agents 或 subagents 服务（旧版 DSH）。
- **别的会话调用时**：驱动者在干活 → 拒绝，提示回到那个会话；已停 → 接手，`owner` 改成新会话，journal 记一条 `takeover`，任务记录和看板的「打开会话」跟过去；不知道 → 默认拒绝，用户确认那个会话已经停了，再带 `takeover: true` 调 `bmad_loop_start` 接手（同 Terraform 的状态锁：判断不了就不自动解锁，由人明确解）。
- **接手一张做到一半的 ticket**：提示先 `bmad_loop_checkpoint` 验收它留下的工作。做完了照常落地；没做完的这一次**不计入尝试**（是前一个会话中断留下的），带着原因重新派发，之后的失败照常计数。
- **停止**是用户的明确操作：驱动者在干活时拒绝；不知道时允许（停止只改 run 状态，不动工作区）。
- **审批卡**只由驱动者弹：被拒绝的会话不会再弹一张同样的卡。
- 看板「待我处理」里的「运行中断」用同一条规则：驱动者已停，且 15 分钟没有新的 journal 事件（这 15 分钟只是不在两轮对话之间误报）。

run 在跑时 `bmad_loop_start` 不补写 `bmad-build-auto` 的 override 文件，否则它会被并进正在做的 ticket 的提交。

<a id="adopt"></a>
### 接入已有仓库

`bmad_task_adopt({ path, name?, brief?, mode? })` 按 BMAD 装进已有项目的方式来：BMAD 的 `bmad setup` 本来就是往一个现成仓库里装 `_bmad/`，规划时 Sofia 也会先读代码再拆 story。

```
bmad_task_adopt
  → path 不是绝对路径？                         报参数错误
  → 缺 uv 或 git？                              拒绝，什么都不写
  → 拿项目锁（同一个目录同时接入两次，后一个等前一个）
  → 已登记过同一个目录？                       返回那个任务，不再登记
  → 是 projectsRoot 本身，或和已有项目嵌套？   拒绝
  → 不是 git 仓库 / 不是仓库根目录 / 没有提交？ 拒绝，说明差什么；什么都不写
  → 正在 merge / rebase / cherry-pick / revert / bisect，或 HEAD 游离？  拒绝
  → 已有 _bmad/，但配置继承自上层共享工作区？   拒绝，说明怎么设 standalone；什么都不写
  → bmad setup（不管有没有 _bmad/ 都跑）        BMAD 自己判断：created 新装 / repaired 补齐 / current 已是最新
                                                custom/ 里的定制不动
                                                失败 → 原来没有 _bmad/ 就删掉装了一半的，不登记
  → 新装的 _bmad/ 继承了上层共享工作区？        拒绝，删掉刚装的 _bmad/，仓库保持原样
  → 只提交 _bmad/                               chore(bmad): install BMAD v7 或 update BMAD v7 setup
                                                没变化就不提交；被忽略时说出是哪条规则（文件:行:模式）
                                                提交失败 → 撤销暂存，_bmad/ 不留在用户的暂存区里
  → 登记任务（adopted: true），说明下一步
```

`bmad setup` 按 BMAD 的协议调用：先 `--list-config-questions` 问还有哪些配置问题没答，只回答这些（插件有偏好的用插件的，其余用 BMAD 给的默认值），答案文件放在系统临时目录，用完删掉。已经答过的问题再传答案，BMAD 会拒绝整个 setup。

和新建项目的区别：

- 不写 `TASK.md`、`README.md`、`AGENTS.md`、`.gitignore`。`bmad_task_finish` 只更新任务记录，仓库里已有的 `TASK.md` 不会被改写；worker 提示词改为读仓库的 `AGENTS.md`。
- 提交只用路径限定的 `git commit -- _bmad`：用户已暂存或未暂存的改动都留在原处。仓库的提交钩子照常运行；钩子拒绝时如实报告，不绕过。
- 提交落在仓库当前所在的分支上，结果里给出 commit id。
- 提交作者用仓库自己的身份，标上 `(BMAD)`（如 `Ada (BMAD) <ada@example.com>`），和 Aider 的做法一样，公司或 GitHub 的邮箱规则照样通过；仓库没配身份时用 `BMAD Orchestrator <bmad-orchestrator@local>`。
- 工作区本来就有未提交的改动时，结果里会提醒：bmad 模式不受影响，loop 开跑前要先提交或 `git stash`。接入的仓库不看 `allowDirtyBaseline`：ticket 提交会带上整个工作区，用户自己的改动不能被卷进去。
- run 在跑时 loop 管着当前分支：开工后在这个分支上的提交算这张 ticket 的。

每次 checkpoint，编排器把 git HEAD **和** porcelain 状态跟这张 ticket 开工时的快照比较。既没有新提交、工作区也没变化的 ticket 会被拒绝，开工前就脏着的文件不会被当成工作成果。

<a id="approval-cards"></a>
## 审批卡

`bmad_loop_start` 和 `bmad_loop_checkpoint` 外面包了一层（`index.js` 里的 `gated()`，卡片在 `lib/gate.js`）。工具自己的结果让 run 停在 `awaiting-operator` 时，这一层先通过宿主的 `userQuestions.ask({ agent, signal, questions })` 问人，再返回：

| gate | 卡片 | 内容 |
|---|---|---|
| plan | `plan-review` 意图，批准按钮是「批准，开始实现」 | 细化过的 ticket 给 story 文件（派发前）；没细化的给规划腿之后的 plan |
| done | `done_checkpoint` ticket 落地后 | 提交、总结、验证、评审路线、deferred 项、plan 的提醒 |
| hitl | 不弹，这张 ticket 要人来做 | — |
| epic | 不弹，由 `bmad-agent-po` 请用户关闭 epic | — |

- **批准** 带对应的 `approve*` 参数调用 `bmad_loop_start`，所以 journal 记下的事件和打字批准一样。done gate 批准后还会接着挑下一张 ticket；打字传 `approveDone: true` 只清掉 gate，要下一次 `bmad_loop_start` 才挑 ticket。结果里先是原来的文字，然后是「用户已在审批卡上批准…」和下一步指示。如果下一步又停在 gate 上（done 卡之后是下一张 ticket 的 plan 卡），下一张卡在同一次调用里弹出，共用同一个截止时间；剩下不到一分钟就保留文字 gate。
- **先停一下**（按钮「先停在这里」）或打字留言，run 继续等；留言交给模型，并告诉它只能和用户一起处理。
- **不弹卡**：没有 `userQuestions` 服务、没有回答方（`NO_PROVIDER`）、调用被中止、宿主重启。工具原样返回文字 gate。
- **卡片没人回**：卡片在工具 `timeoutMs`（两个工具都是 15 分钟）到期前一分钟收起，工具返回文字 gate，并附一句让模型等「继续跑」，不要换个方式再问。gate 存在磁盘上，之后说继续会再弹卡。
- **显示在哪**：桌面端显示在输入框旁边，会话列表里那一行标「待批准」；飞书会话里由飞书插件先接下请求（`prepend`），发一张飞书卡片，飞书卡片自己超时后同样落到文字 gate。

## 侧栏看板

左侧栏的 **BMAD** 打开一个左右分栏的看板（每 15 秒拉一次 `/bmad-hub/api/overview`，选中项目的详情每 5 秒拉一次，也支持手动「刷新」绕过缓存）：

- **待我处理** 在左栏最上面：所有项目里等待中的 gate、暂停的 run、中断的 run（标着 `running`，[驱动者已停](#run-owner)，15 分钟没有新的 journal 事件），要你决定的排在前面。每条写清在等什么、为什么、怎么推进，带 **打开会话**。epic 在回顾写出来之前算「需要关注」，之后变成待决定（「等你确认完成」，附回顾结论），直到用户关闭它。由 `lib/inbox.js` 生成。
- **项目** 在下面：支持按「全部 / 进行中 / 已完成 / 已归档」筛选和关键词搜索；每行展示状态、模式（`loop` / `bmad` / `单次构建`）、是否「已有仓库」、ticket 进度、loop 状态、当前 ticket、相对更新时间与第一件在等的事。
- **右侧**：选中的项目，头部带 **打开会话**、**刷新**、**复制路径**、**归档 / 取消归档**，下面四个标签页：
  - **概览**：它的待处理项、正在做当前 ticket 的 subagent、进度条、5 格统计（进行中 / 评审中 / 待办 / 已完成 / 阻塞，阻塞不再重复计入进行中）、run 状态与「停止 loop」按钮、最近 5 条本机时区中文事件；
  - **看板**：initiative / 独立 epic 抬头、总进度、状态标签、「下一张可开工」快捷跳转，支持**「按 Epic」**（可折叠 epic 卡片）与**「按状态分列（Kanban）」**两种视图切换，以及「仅未完成」筛选。展开 ticket 可看风险、HITL、覆盖需求（`covers`）、前置/阻塞依赖、阻塞原因，以及已落地 ticket 的 commit、评审与测试证据；
  - **运行**：run 状态与「停止 loop」控制（会话仍在跑时提示确认强制停止）、重试计数、失败原因、**本轮已落地 ticket 证据卡片**（commit、评审深度与 lens、复审轮数、verify 结果或「未独立跑测试」提醒、plan warnings）、已搁置现场、subagent 列表（支持 **打开**）、最近 20 条本机时区运行日志；
  - **交付与文件**：分支与工作区状态、路径与时间、**最近 12 条 git 提交**（点击短 hash 复制），以及 `TASK.md`、`deferred-work.md`（遗留台账）和 epic 回顾报告（含结论）的只读预览。
- **打开会话** 调用 `uiWorkspace.openSession(sessionId)`（优先取最新详情里的 run `owner`）；subagent 按它的地址 `{ parentSessionId, childSessionId, mode }` 打开。没有导航服务时复制 id。会话状态来自实时的 agent 注册表（界面显示为运行中 / 空闲 / 已关闭 / 状态未知）；subagent 来自宿主的 `subagents.listDescendants(sessionId)`。

面板接口全部限本机回环访问：
- `GET /bmad-hub/api/overview`（支持 `?includeArchived=1&refresh=1`）
- `GET /bmad-hub/api/project?id=`（单次 `tickets.py status` 同时驱动看板和进度缓存，独立 epic 一并读取 epic 文件状态；支持 `&refresh=1`）
- `GET /bmad-hub/api/artifacts?id=`（按需读取 `TASK.md`、`deferred-work.md`、回顾文件与 git 提交；支持 `&refresh=1`）
- `POST /bmad-hub/api/action`（需带同源自定义头 `x-dsh-bmad-action: 1`，仅开放 `archive` / `unarchive` / `stop_loop` 三个不碰 BMAD 工单文件的本地管理动作）

进度来自 `tickets.py status`，也就是 BMAD 自己的工具用的同一个来源，所以看板、`bmad-plugin-bmad-sprint-board` 和 `bmad-loop` 的数字永远一致。

<a id="configuration"></a>
## 配置

| 配置 | 默认值 | 作用 |
|---|---|---|
| `projectsRoot` | `~/dsh-projects` | 任务项目建在哪。 |
| `defaultMode` | `bmad` | `bmad`（交互）或 `loop`（默认启动 loop）。 |
| `bmadSkillPath` | 有自带的 `skills/bmad` 就用它，否则 `~/.agents/skills/bmad` | 用来安装 `_bmad/` 和定位 `tickets.py` 的 BMAD 技能。 |
| `verifyCommands` | `[]` | 每次 checkpoint 都跑的命令；为空时自动识别测试命令。 |
| `epicGate` | `true` | 执行 [epic 收尾](#epic-boundary)：先回顾，再等用户通过 `bmad-agent-po` 关闭 epic。`false` 两样都跳过，相当于 bmad-loop 的 `[gates] mode = "none"`；依赖某个 epic 的其他 epic 会一直等，直到有人把那个 epic 关掉。 |
| `requirePlanStatus` | `true` | 读 plan，`draft` / `ready-for-dev` / 没有 plan 都拒绝。 |
| `autoVerify` | `true` | 没配命令时识别并运行 `npm test` / `node --test`；Python 测试（根目录、`tests/` 或 `test/` 下的 `test_*.py` / `*_test.py`）按文件 import 的是 pytest 还是 unittest 选 `python -m pytest -q` 或 `python -m unittest discover`。识别不到就不跑，落地回复和交回报告里写明「编排器未独立跑测试」。 |
| `maxTickets` | `5` | 调用方没传 `maxTickets` 时，一次 run 最多做几张。 |
| `maxAttempts` | `2` | 一张 ticket 失败几次 checkpoint 后暂停或跳过。 |
| `deferOnExhausted` | `true` | 尝试用完的 ticket 标成 blocked，接着做下一张。 |
| `maxEnvPauses` | `3` | 连续几次环境问题后暂停 run。 |
| `maxDeferred` | `5` | 连续跳过几张后暂停 run（说明是系统性问题）。 |
| `review` | `auto` | `auto`：写完的 plan `lenses_ran` 为空就拒绝（评审路线是 `none` 除外），技能建议时做一轮复审；`always`：另外强制至少一轮复审；`off`：都不管。旧值 `required` 等同 `always`。 |
| `maxReviewCycles` | `2` | 每张 ticket 最多复审几轮；技能还建议再审时，带着提醒落地。 |
| `worker` | `subagent` | `subagent`：每张 ticket 在新的子会话里做；`self`：在编排器会话里做。 |
| `envFaultRc` | `75` | 验证命令以 126、127 或这个退出码结束，算环境问题（暂停，不算尝试）。 |
| `allowDirtyBaseline` | `false` | 工作区不干净也开跑（ticket 的提交会把这些改动一起带上）。接入的仓库不看这一项。未提交的只有 `_bmad-output/`（规划产物，`bmad-agent-po` 不提交）时不算不干净：开工前由插件提交为 `docs(bmad): planning output`。 |
| `allowEmptyChange` | `false` | git 没有变化也通过 checkpoint（不建议）。 |

## 文字用什么语言

改任何模型或用户会读到的文字时，按这张表：

| 文字 | 语言 | 原因 |
|---|---|---|
| 工具名、工具和参数说明、system prompt 里的段落 | 英文 | 它们和 DSH 自己的工具、段落放在一起，那些都是英文。引用的用户原话（`"进度怎么样"`、`"建个项目"`）照原样保留。 |
| 工具结果（checkpoint / start 的消息、暂停原因、运行总结）和 worker 提示词 | 中文 | 模型会把暂停原因原样转给用户；团队用中文工作。 |
| 中文里的 BMAD / DSH 名词 | 英文，每个只用一种写法：`ticket`、`plan`、`epic`、`initiative`、`run`、`loop`、`subagent` | 它们是磁盘上和命令里的词（`tickets.py`、`*-plan.md`、`bmad_loop_*`）。不要换成 票 / 计划 / 子 agent。中英文之间留一个空格。 |
| 状态值、frontmatter 字段、文件名、命令、技能名 | 原样，放在反引号里 | 模型必须一字不差地匹配（`ready-for-dev`、`lenses_ran`、`tickets.py mark`、`bmad-build-auto`）。 |
| 说明文档（`README.md`、`docs/`、`CHANGELOG.md`） | 中文 | 用户主要在国内。名词和格式规则同上。`THIRD-PARTY-NOTICES.md` 是许可证声明，保留英文。 |
| BMAD 技能文本（`skills/`） | 上游英文，不改 | 自带的 MIT 副本，保持 BMAD 原样；技能说话用什么语言由 `communication_language` 决定。 |

<a id="encoding"></a>
## 子进程与编码

插件启动的每个子进程都经过 `lib/loop.js` 里同一个入口，按两类处理。

**所有子进程都一样的约定：**

- 输出先按字节收齐，最后一次性解码，跨块截断的多字节字符不会坏。
- 不给 stdin：要输入的命令（`pause`、`set /p`、交互式提示）立刻读到结束，不会一直挂到超时。
- 超时结束整棵进程树（Windows 用 `taskkill /t`，POSIX 结束整个进程组），等它真的退出（最多 5 秒）才返回，免得回滚工作树时还有进程在写文件。`uv` 起的 Python、`cmd` 起的测试进程都会一起结束。
- 输出有上限：工具输出超过 64 MB 视为失败并结束；用户命令只保留最后 1 MB（失败原因在末尾），并注明截断过。

**两类子进程的区别：**

| 子进程 | 环境 | 输出怎么读 |
|---|---|---|
| 插件自己的工具：`git`、`uv`、BMAD 的 Python 脚本（`tickets.py`、`setup.py`）、`lib/plan_fields.py`（`runCollect`） | 加上 UTF-8 约定：`PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`；git 通过 `GIT_CONFIG_COUNT` 追加 `core.quotepath=false` 和 `i18n.logOutputEncoding=utf-8`，追加在用户已有的同类配置之后，不覆盖 | 严格按 UTF-8 解码，不合法就标记 `malformed`。会被写进文件的输出（plan 字段进台账和报告，`git log` 的标题进 ticket 提交说明，看板和进度数据）遇到 `malformed` 一律报错，不会把 `�` 写进去 |
| 用户自己的命令：`verify`（`runShell`） | 原样继承用户环境，不加任何变量，免得改变用户测试的行为 | 逐行解码：这一行是合法 UTF-8 就按 UTF-8，否则按系统 ANSI 代码页（中文 Windows 是 936/GBK），和 Python `subprocess(text=True)` 的规则一致；同一段输出里混着 GBK 和 UTF-8 也能读对 |

用户命令在 Windows 上和 Node 的 `shell: true` 一样走 `cmd.exe /d /s /c "<命令>"`，参数原样传递：命令行以 UTF-16 交给 cmd，中文路径和命令自带的引号都不会被改写。其他约定：

- 每条命令是一行 shell 命令，和在终端里敲的一样。配置里一条写了多行的，每一行算一条单独的检查，都要通过。`%VAR%` 照常展开，但批处理文件专有的写法（`%%`、`%~dp0`、`%1`）不再生效（1.1.0 前命令是写进临时 `.cmd` 文件运行的）。
- Windows 上 cmd 找不到命令时退出码是 1 而不是 9009，插件按 cmd 的提示（英文或中文）认出来，按环境故障处理：run 暂停，不消耗尝试次数。POSIX 上 shell 本来就返回 127。

`lib/plan_fields.py` 自己也像 BMAD 的脚本一样，在入口把 stdout/stderr 设成 UTF-8，单独运行也不依赖插件的环境变量。

尚未处理：输出 UTF-16 的 Windows 工具（少见）按乱码处理；西文 Windows 上 cmd 自己的提示用 OEM 代码页，和用来解码的 ANSI 代码页不同（中日韩 Windows 上两者相同）；POSIX 上宿主崩溃时，正在跑的 verify 进程组不会跟着结束。

## 已知限制

- ticket 由编排器在验收后标成 `done`；`bmad-build-auto` 自己只做到 `built`。这符合 BMAD v7 的规定：只有人或编排器能关闭 ticket。
- 新项目会得到 `_bmad/custom/bmad-build-auto.toml`，里面是 `review = "auto"`（BMAD 自己的默认是 `quick`）：技能给 `oneshot` 改动跑 quick 镜头，给 `full` 改动跑 thorough 镜头。没有这个文件的项目，下一次 `bmad_loop_start` 时补上，git 跟踪它的话单独提交。这个文件属于 BMAD 的定制层；已有的文件插件从不改写。
- 项目要用自己的 BMAD 配置。BMAD 7.1 起，上层目录里的 `_bmad/`、或 `git config bmad.workspace` 指向的工作区，会被仓库继承（多仓库共用一套配置和产出目录）。新建的项目带着 `_bmad/custom/config.toml`（`[core] standalone = true`，BMAD 自己的开关），不受影响。接入的仓库要不要共用工作区是用户的事，插件不替他改：`core.output_folder` 或 `core.active_initiative` 来自上层时，`bmad_task_adopt` 和 `bmad_loop_start` 拒绝并说明原因——ticket 树在仓库外面，loop 没法校验和提交，看板也读不到。判断方法是问 BMAD 两次（`resolve_config.py` 带和不带 `--no-workspace`），不在插件里重写它的查找规则。1.2.0 之前建的项目没有这一行，上层真的出现 `_bmad/` 时才会被拦下，按提示加上即可。
- `approvePlan` / `approveDone` 只能由用户决定，这一点靠提示词约束，不是强制：工具分辨不出是谁决定传这个参数的。只有审批卡这条路径能保证是人在回答。
- `bmad` 模式的「用户在场」靠提示词约束，不是强制。有人在场的构建走的是 BMAD 自己的 `bmad-build`，不经过插件的工具，插件也拦不住宿主的 `subagent`。插件能做的是在每个提到模式的地方用同一段话（`lib/gate.js` 的 `BMAD_MODE_RULES`）写明三条：拆完 ticket 停下等用户说开始；在当前会话里用 `bmad-build` 一张张做，plan 给用户批准后再实现；不要把整张 ticket 交给 subagent（它问不到用户，会跳过 `bmad-build` 的 plan 审批）。这段话出现在系统提示词、`bmad_task_init` / `bmad_task_adopt` / `bmad_task_get` 的回复、新项目的 `AGENTS.md` 和确认卡被拒后的回复里。1.3.0 之前建的项目，`AGENTS.md` 里还是旧的说法。
- 项目的模式（`bmad` / `loop`）记在任务登记里，只在两处写入：建项目 / 接入时，和用户同意无人值守时（同时记下 `loopConsent`：时间，以及是卡片还是参数）。`bmad` 模式的项目第一次 `bmad_loop_start` 要用户同意；能弹卡片时只认卡片，传了 `approveLoop` 也照样弹，所以在 DSH 窗口里一定是人点的。弹不了卡片的环境（没有提问服务）才认 `approveLoop`，那里和 `approvePlan` 一样靠提示词约束。同意在项目锁之外问（卡片可能等十几分钟），拿到同意之前不认领 run、不提交任何东西。已经有 run 在跑、或者看板上没有没做完的 ticket 时不问。`TASK.md` 里的「执行模式」是建项目时写的，之后不跟着改，以 `bmad_task_get` 和看板为准。
- ticket 落地会改写**本地**历史：基线以来技能的提交和 WIP 提交合成一个提交，原来的 commit id 都会变（ticket 总结里引用的 id 会改写成新的那个）。作者是仓库身份加 `(BMAD)`，没配身份时是 `BMAD Loop <bmad-loop@local>`。**已推送的提交从不改写**：基线以来有任何一个提交在远端分支上，就不合并、不 amend，原样保留，在上面加一个带 `Bmad-Ticket` 的 ticket 提交；失败尝试要回滚时也不 reset，run 暂停等人处理。git 答不上来时按「已推送」处理。
- 深度预检相信宿主：没有 subagent 服务，或 `resolveMaxDepth()` 没返回值、抛异常时，跳过检查；subagent 工具自己配置里显式写的 `maxDepth` 优先于宿主设置。如果深度实际是 1，`bmad-build-auto` 开不了评审 subagent 就会 HALT，worker 报告这个 HALT，而不是交回一张做完的 ticket。
- 读 plan 的 frontmatter 需要 `uv`（用 PyYAML 运行 `lib/plan_fields.py`）；项目本来就要 `uv` 才能跑 `tickets.py`。
- loop 在**一个项目内**是串行的：一次一张 ticket，因为 ticket 共用一个工作区、一个看板和 `after` 依赖。不同项目互不影响（各自的目录、run 状态和锁），两个会话可以同时推进。
- `worker = "self"` 时，编排器的上下文随每次构建增长；默认的 `subagent` 模式才能让长时间运行保持便宜。
- agent 在 ticket 做到一半需要人来决定时，必须在调用 `bmad_loop_checkpoint` 之前提出来（飞书插件会把 `ask_user_question` 变成卡片）。
- 第一次 `bmad_loop_start` 之前，项目要有一个当前 initiative；没有时工具会直接说，不会去猜。
