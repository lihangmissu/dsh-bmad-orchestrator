# bmad-loop 设计对照（哪些保留、哪些改写、哪些放弃）

> 原则：bmad-loop 的**控制循环和验收哲学**值得保留；它的**执行器**（外部 CLI + 终端复用器）由 DSH 替代。丢掉的是实现依赖，不是设计。

## 保留（直接对应）

| bmad-loop 能力 | DSH 里的落地 | 状态 |
|---|---|---|
| 确定性控制循环，无 LLM 参与决策 | 插件代码选票、校验、提交、落板 | ✅ 0.3 |
| Trust-nothing：不信任模型自述 | git HEAD + porcelain 快照、`verifyCommands` | ✅ 0.3 / 0.3.1 |
| 编排器负责提交，一票一提交 | `commitTicket`：校验通过后统一 `git add -A && commit` | ✅ 0.5 |
| 板子只有一个写者，不倒退 | 只有 checkpoint 成功后才 `tickets.py mark done` | ✅ 0.3 |
| 失败预算 + 暂停而不是死循环 | `maxAttempts`，到上限暂停并标 blocked | ✅ 0.3 |
| 环境故障不算代码失败 | verify 退出码 126/127/自定义 `envFaultRc` → 暂停且不扣尝试 | ✅ 0.5 |
| 暂停后可恢复，不丢历史 | paused run 由 `bmad_loop_start` 原地续跑（保留 completed/attempts），并重新确认票仍在可开工队列 | ✅ 0.5.1 |
| 开工前工作树干净 | `startDirtyProblem`：脏树拒绝开工（可用 `allowDirtyBaseline` 显式放开） | ✅ 0.5.1 |
| 每张票干净上下文 | 子 agent（`subagent({cwd})`）执行，父会话只收摘要 | ✅ 0.4 |
| 运行状态落盘、可观察 | `run.json` + `journal.jsonl`，面板与 `bmad_loop_state` 读取 | ✅ 0.3 |
| 策略可配置 | 插件 config（verifyCommands/maxTickets/maxAttempts/worker/envFaultRc） | ✅ |

## 改写（换实现，保语义）

| bmad-loop | DSH 改写 | 差异 |
|---|---|---|
| 每条 story 新开 CLI 会话 | 每张票一个 subagent | 完成信号从 hook/进程退出变成"子 agent 返回摘要"；更强依赖编排器校验 |
| 并发 | bmad-loop 的 `[scm] max_parallel` **在 0.13.2 里只是被解析、实际仍一次一个 unit**（roadmap: parallel unit execution） | 我们：**多项目天然并发**（各自目录、run state、锁）；同一个项目内顺序（共享工作树、board、`after` 依赖） |
| Sprint board / tickets.py 双写者规则 | 只通过 `tickets.py mark` | 保持"只有编排器落板" |
| `policy.toml` 每机配置 | 插件 config + profile patch | 少一个配置文件，但改配置要重启 |
| TUI 仪表盘 | DSH 侧栏 BMAD 面板 + 会话内 Sprint board | 不需要额外终端 |
| `validate` 预检 | 面板环境行 + 工具内错误提示 | 还没有独立 `doctor` 命令 |

## 暂未实现（有意识欠账）

| bmad-loop 能力 | 为什么还没做 | 计划 |
|---|---|---|
| Fresh-context review 阶段（有界重审） | 已实现 `review: required` 门禁：checkpoint 必须有评审结论，缺失计一次尝试；但评审本身由编排会话调用 `bmad-code-review`，不是插件拉起独立会话 | 可扩展为真子 agent |
| Plateau-defer（用尽预算的票搁置、继续下一张） | 已实现（0.11.0）：标记 blocked、记录 deferred、重置尝试、继续下一张；`maxDeferred` 防系统性失败 | 完成 |
| Attempt preservation（失败尝试存 ref） | 需要 `git stash create` + refs 策略 | 0.6 |
| Human-only actions（awaiting-operator + confirm） | 已实现 halt：`hitl` / `plan_checkpoint` 票暂停为 `awaiting-operator`，`approvePlan: true` 放行 | 完成 |
| Deferred-work ledger + sweep | 只有 `run.deferred` 列表，没有可 triage 的台账 | 0.7 |
| Gate（per-epic / plan approval） | ticket 的 `plan_checkpoint` 已读入提示，但未真正暂停 | 0.6 |
| Token 预算（按成本加权） | DSH 插件侧未暴露每次请求的用量 | 观察 |
| Worktree 隔离 | 我们的模型是"一任务一仓库"，隔离已经在项目级；顺序执行也没有并行合并需求。worktree 会带来分支生命周期、合并冲突、清理和子 agent cwd 绑定，收益低于成本 | 只有在"同一仓库并行跑多张票"或"循环运行时用户还要在主检出上干活"时才重新评估 |
| 终端复用器 / CLI 适配器 | **设计上就不要**：执行器是 DSH | 不做 |

## 兼容性实测（2026-11-29）

| 组合 | 结果 |
|---|---|
| 本插件 + BMAD **7.0.0** + DSH 0.2.2-rc.5 | ✅ `tickets.py next/status/mark` 全跑通（单元 + 集成 + 真实项目） |
| `bmad-loop` 0.13.2 + BMAD **7.0.0** 项目 | ⚠️ `validate` 识别出 `BMAD v7 config OK: initiative initiative-live`；但 bmad-loop 仓库最后提交是 2026-11-17，早于 v7.0.0 发布（2026-11-29），**没有针对 final 的版本**，完整 run 未验证；Windows 原生还需 psmux |
| 本插件是否需要 bmad-loop | ❌ 不依赖。只依赖 `_bmad` 与 `bmod-method/scripts/tickets.py` |

结论：**用本插件时，BMAD v7.0.0 兼容性已被验证**；bmad-loop 仅作为"设计参考 + 可选外部引擎"，启用前必须单独做 `init` + `run --dry-run` 验证。

## 判断依据

1. **保留判断权**：一切"能不能算完成"由代码决定，模型只做创造性工作。
2. **保留失败语义**：可重试、可暂停、可恢复，而不是一崩就重来。
3. **换掉执行器**：DSH 本身是 agent，不需要第二个 CLI；上下文隔离用子 agent 实现。
4. **不为了对齐而保留负担**：tmux、psmux、hook relay、CLI 登录这些是 bmad-loop 的**实现成本**，不是它的价值。
