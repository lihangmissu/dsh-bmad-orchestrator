# bmad-loop 设计对照（哪些保留、哪些改写、哪些放弃）

> 原则：bmad-loop 的**控制循环和验收哲学**值得保留；它的**执行器**（外部 CLI + 终端复用器）由 DSH 替代。丢掉的是实现依赖，不是设计。

## 保留（直接对应）

| bmad-loop 能力 | DSH 里的落地 | 状态 |
|---|---|---|
| 确定性控制循环，无 LLM 参与决策 | 插件代码选 ticket、校验、提交、落板 | ✅ 0.3 |
| Trust-nothing：不信任模型自述 | git HEAD + porcelain 快照、`verifyCommands` | ✅ 0.3 / 0.3.1 |
| 编排器负责提交，一张 ticket 一个提交 | 技能按 Finalize 自己提交；`commitTicket` 校验通过后把本 ticket 自基线以来的提交和未提交尾巴合并成一个，带 `Bmad-Ticket`/`Bmad-Plan` | ✅ 0.5 / 1.1.0 |
| build-auto 的评审镜头（v7 必选，跑不了就 HALT） | worker 提示词不再让它「自审」；subagent 层数 < 2 时 `bmad_loop_start` 拒绝启动（`worker: self` 只需 1 层） | ✅ 1.1.0 |
| Escalation：plan 被技能标 blocked 就停下等人 | checkpoint 读到 `status: blocked` 即暂停，按 `blocked_reason` 给出官方处理办法（意图缺口找 Sofia、评审不收敛交给 `bmad-build`、点名 `.patch`、用 `tickets.py mark` 重试），不计尝试、不回滚 | ✅ 1.0.2 / 1.1.0 |
| ticket 解析失败（`bmad-build-auto-result-*.md`）要报告、不要重跑 | 没有 plan 且留下了结果文件 → 暂停并点名文件，不计尝试 | ✅ 1.1.0 |
| Run 固定在开工时的 initiative | `run.initiative` 记录开工时的 `active_initiative`；中途被切换 → 暂停，start 也拒绝续跑 | ✅ 1.1.0 |
| 板子写入后回读 | `tickets.py mark` 之后从磁盘读回 plan 状态，不一致就报错 | ✅ 1.1.0 |
| 重试从技能能接着做的状态开始 | 重派前把残留改动提交为 WIP（技能遇脏树会 HALT），built 的 plan 改回 in-progress，并把失败原因写进 worker 提示词；WIP 提交在落地时被合并掉 | ✅ 1.1.0 |
| 板子只有一个写者，不倒退 | 只有 checkpoint 成功后才 `tickets.py mark done` | ✅ 0.3 |
| 失败预算 + 暂停而不是死循环 | `maxAttempts`，到上限暂停并标 blocked | ✅ 0.3 |
| 环境故障不算代码失败 | verify 退出码 126/127/自定义 `envFaultRc` → 暂停且不扣尝试 | ✅ 0.5 |
| 暂停后可恢复，不丢历史 | paused run 由 `bmad_loop_start` 原地续跑（保留 completed/attempts），并重新确认 ticket 仍在可开工队列 | ✅ 0.5.1 |
| 开工前工作树干净 | `startDirtyProblem`：脏树拒绝开工（可用 `allowDirtyBaseline` 显式放开） | ✅ 0.5.1 |
| 每张 ticket 干净上下文 | subagent（`subagent({cwd})`）执行，父会话只收摘要 | ✅ 0.4 |
| 运行状态落盘、可观察 | `run.json` + `journal.jsonl`，面板与 `bmad_loop_state` 读取 | ✅ 0.3 |
| 策略可配置 | 插件 config（verifyCommands/maxTickets/maxAttempts/worker/envFaultRc） | ✅ |

## 每个停顿点和检查的出处

run 里会停下来等人、或会拒绝落地的地方，全部来自 BMAD 或 bmad-loop；插件自己不加审批节点。

| 节点 | 出处 | 插件做什么 |
|---|---|---|
| 挑哪一张 | BMAD `bmad-agent-dev` 无人值守指南：取 `ready_to_start` 的第一张 | 第一张决定：只有 `hitl` 会被跳过；`plan_checkpoint` 在它排到的位置停下，不绕过去先做后面的 |
| `hitl` ticket 不派发 | BMAD `bmad-agent-dev` 无人值守指南：跳过 hitl ticket 并说明（bmad-loop 是直接停下） | 后面还有能做的：跳过，在回复和 journal 里写明；只剩它：停下，等人做完或跳过 |
| `plan_checkpoint` | BMAD Orchestrator Contract | 细化过的：开工前请人批准 story 文件；没细化的：先派「Halt after planning.」，停在 `ready-for-dev` 请人批准 plan |
| `done_checkpoint` | BMAD Orchestrator Contract；本轮最后一张、到达 `maxTickets` 时不停来自 bmad-loop | 落地后请人检查，再继续 |
| plan `blocked` | BMAD Orchestrator Contract：blocked 是升级信号，不是崩溃 | 暂停，按 `blocked_reason` 给出处理办法，不重试 |
| epic 边界 | bmad-loop ticket-tree 模式；`bmad-retrospective`（只写回顾，不改状态）；`bmad-agent-po` 的 board_closure（epic 由用户确认后才关闭） | 请求 `bmad-retrospective -H`，提交回顾，等用户通过 Sofia 关闭 epic；epic 文件变成 done/dropped 并提交后继续。插件不改 epic 文件、不弹自己的卡 |
| 校验命令、重试预算、plateau defer、复审上限、一张 ticket 一个提交、遗留台账 | bmad-loop | 见上表 |
| `lenses_ran` 为空就拒收 | BMAD build-auto：评审镜头必跑（跑不了就 HALT） | 1.0 真实运行里技能被提示词改成自审，这条用来拦住同样的情况 |
| 跑完的交接报告 | BMAD `bmad-agent-dev` 无人值守指南：交回每张 ticket 的状态、提交、遗留项、blocked 原因 | 逐张列出提交、评审深度、遗留项、`warnings`，以及没做完的 ticket 和等关闭的 epic |

审批卡只是把上面需要人回答「是/否」的节点（plan、done）放到 DSH 原生卡片上，不增加节点。

## 插件自己加的保护（不是 BMAD 的节点）

下面这些不在 BMAD 或 bmad-loop 里，是 DSH 这种执行方式带来的风险所需要的。它们都不新增「等人批准」的环节；会让 run 停下的，停下时都会说明原因和处理办法。

| 保护 | 为什么要有 | 会不会让 run 停下 | 怎么关 |
|---|---|---|---|
| subagent 层数预检 | build-auto 的评审镜头要在再下一层 subagent 里跑；层数只有 1 时技能会 HALT，或者被迫自审（1.0 真实运行就是这样） | 开工前拒绝启动 | `worker: self`（只需 1 层） |
| 新项目写 `bmad-build-auto.toml`（`review = "auto"`），老项目开跑时补写 | BMAD 默认 `quick`，大改动也只跑一个镜头；`auto` 按改动大小选深度，仍是技能自己的设置项 | 不会 | 改这个文件（`quick` / `thorough` / `none`） |
| 重试前提交 WIP、把 built 的 plan 改回 in-progress | build-auto 遇到脏树会 HALT；不这样做，重试一开始就停 | 不会 | — |
| 每张 ticket 合并成一个提交 | bmad-loop 一张 story 一个提交；技能 Finalize 可能提交多次 | 不会（HEAD 不再从基线往下长时拒绝落地） | — |
| run 固定在开工时的 initiative | 中途切换 `active_initiative` 后，`tickets.py` 会去改另一棵树 | 暂停 | 切回原 initiative |
| `review: always` | 给想每张都复审一轮的团队；默认 `auto` 只听技能的建议 | 不会 | 默认就是关 |
| 「待我处理」里的「运行中断」 | 会话空闲、没有 subagent 在跑、15 分钟没进展时，提醒人去看 | 不会，只是提醒 | — |
| verify 命令和测试脚本防篡改 | bmad-loop 的 trust-nothing：不信模型说「测试过了」 | 计一次失败尝试 | `autoVerify: false` 或配置 `verifyCommands` |

## 改写（换实现，保语义）

| bmad-loop | DSH 改写 | 差异 |
|---|---|---|
| 每条 story 新开 CLI 会话 | 每张 ticket 一个 subagent | 完成信号从 hook/进程退出变成"subagent 返回摘要"；更强依赖编排器校验 |
| 并发 | bmad-loop 的 `[scm] max_parallel` **在 0.13.2 里只是被解析、实际仍一次一个 unit**（roadmap: parallel unit execution） | 我们：**多项目天然并发**（各自目录、run state、锁）；同一个项目内顺序（共享工作树、board、`after` 依赖） |
| Sprint board / tickets.py 双写者规则 | 只通过 `tickets.py mark` | 保持"只有编排器落板" |
| `policy.toml` 每机配置 | 插件 config + profile patch | 少一个配置文件，但改配置要重启 |
| TUI 仪表盘 | DSH 侧栏 BMAD 面板 + 会话内 Sprint board | 不需要额外终端 |
| `validate` 预检 | 面板环境行 + 工具内错误提示 | 还没有独立 `doctor` 命令 |

## 设计决策：刻意不做的

| bmad-loop 能力 | 为什么还没做 | 计划 |
|---|---|---|
| Fresh-context review | 1.1.0 起完全交给技能：build-auto 自己在新 subagent 里跑评审镜头；checkpoint 用真 YAML 解析 plan，`lenses_ran` 为空视为自审并拒绝（plan 的评审路线是 `none`，或插件配置 `review: off` 时不查）。旧的 `docs/reviews` 评审文件已删除 | 完成 |
| Plateau-defer（用尽预算的 ticket 搁置、继续下一张） | 已实现（0.11.0）：标记 blocked、记录 deferred、重置尝试、继续下一张；`maxDeferred` 防系统性失败 | 完成 |
| Attempt preservation（失败尝试存 ref） | 已实现（1.0.2）：ticket 被 defer 前，worker 的提交存到 `attempt-preserve/<ref>-<stamp>`，未提交改动存到 `refs/attempt-preserve-dirty/<ref>-<stamp>`，再回滚到开工基线；开工时已脏的树不回滚，改为暂停 | 完成 |
| Follow-up review（`followup_review_recommended` → 新会话再跑一次 build-auto，`max_review_cycles` 封顶） | 已实现（1.1.0）：同一个 `ticket <ref>` 派给**新的** subagent，技能看到 built plan 会直接进入复审；`maxReviewCycles`（默认 2）封顶，到顶带警告落地 | 完成 |
| Human-only actions（awaiting-operator + confirm） | `hitl` ticket 不派发（后面还有能做的就跳过并说明，只剩它时停下）；细化过的 `plan_checkpoint` ticket 等人批准 story 文件（`approvePlan`）；**没细化的先派「Halt after planning.」只写 plan，停在 ready-for-dev 再等 `approvePlan`**；`done_checkpoint` ticket 落地后等 `approveDone`（本轮最后一张、到达 `maxTickets` 时不停） | 完成（1.1.0 补齐规划腿和 done_checkpoint） |
| Deferred-work ledger | 已实现（1.1.0）：落地时把 plan 的 `deferred:` 按 bmad-build 的条目格式追加到 `<initiative>/deferred-work.md`，随本 ticket 提交，重复不追加。`sweep`（批量分诊）仍不做 | 台账完成；sweep 不做 |
| Token 预算（按成本加权） | DSH 插件侧未暴露每次请求的用量 | 观察 |
| Worktree 隔离 | 我们的模型是"一任务一仓库"，隔离已经在项目级；顺序执行也没有并行合并需求。worktree 会带来分支生命周期、合并冲突、清理和 subagent cwd 绑定，收益低于成本 | 只有在"同一仓库并行跑多张 ticket"或"循环运行时用户还要在主检出上干活"时才重新评估 |
| 终端复用器 / CLI 适配器 | **设计上就不要**：执行器是 DSH | 不做 |

## 兼容性实测（2026-11-29）

| 组合 | 结果 |
|---|---|
| 本插件 + BMAD **7.0.0** + DSH 0.2.2-rc.5 | ✅ `tickets.py next/status/mark` 全跑通（单元 + 集成 + 真实项目） |
| 本插件 1.2.0 / 1.3.0 + BMAD **7.1.0**（2026-12-02） | ✅ 单元、集成、端到端测试全部通过，都跑在真实的 7.1.0 `setup.py` / `tickets.py` 上；真实 DSH 窗口里在 7.1.0 上跑完了一个 epic 的 3 张 ticket，到 epic 边界、回顾已提交（关闭 epic 那一步还没走） |
| `bmad-loop` 0.13.2 + BMAD **7.0.0** 项目 | ⚠️ `validate` 识别出 `BMAD v7 config OK: initiative initiative-live`；但 bmad-loop 仓库最后提交是 2026-11-17，早于 v7.0.0 发布（2026-11-29），**没有针对 final 的版本**，完整 run 未验证；Windows 原生还需 psmux |
| 本插件是否需要 bmad-loop | ❌ 不依赖。只依赖 `_bmad` 与 `bmod-method/scripts/tickets.py` |

结论：**用本插件时，BMAD 7.0.0 的兼容性在真实项目里验证过，7.1.0 由全套自动测试验证**；bmad-loop 仅作为"设计参考 + 可选外部引擎"，启用前必须单独做 `init` + `run --dry-run` 验证。

## 判断依据

1. **保留判断权**：一切"能不能算完成"由代码决定，模型只做创造性工作。
2. **保留失败语义**：可重试、可暂停、可恢复，而不是一崩就重来。
3. **换掉执行器**：DSH 本身是 agent，不需要第二个 CLI；上下文隔离用 subagent 实现。
4. **不为了对齐而保留负担**：tmux、psmux、hook relay、CLI 登录这些是 bmad-loop 的**实现成本**，不是它的价值。


