# 范围

插件的范围在这里定下来。下面「不做」的每一项都是想清楚后不做，不是待办。

## 做什么

- 一个任务对应一个 git 项目，自带 BMAD v7；也可以把用户已有的 git 仓库原地接入（`bmad_task_adopt`）。
- 自带的 BMAD 是 7.1.0。新建的项目不继承上层目录的 BMAD 共享工作区（`core.standalone`）；接入的仓库继承了就先说明，不替用户改。
- 换个会话接着做已有项目；同一个 run 不会被两个会话同时推进。
- 两种用法：交互式的 `bmad`，无人值守的 `loop`。
- 确定性的 checkpoint：工作区有变化、验证命令通过（配置的或自动识别的）、plan 状态是
  `built` / `done`、评审镜头确实跑过、技能建议时再做一轮复审；每张 ticket 合成一个提交，
  带 `Bmad-Ticket` / `Bmad-Plan`。
- 重试预算（WIP 提交 + 重新打开 plan）、尝试次数用完就跳过、暂停与恢复、技能自己喊停、
  HITL 停靠、plan 审批（没细化的先走规划腿）、`done_checkpoint`、epic 收尾（先回顾，
  再由用户通过 `bmad-agent-po` 关闭）、固定 initiative、跑完的交接报告。
- plan 里的 `deferred:` 记进 initiative 的 `deferred-work.md`。
- 跨进程的项目锁、只监听本机的看板接口、看板里的项目 / ticket / run 详情、关联历史会话。
- 260 个单元 / 契约 / 工具测试、对真实 BMAD 的集成测试和端到端 loop 测试
  （`npm run test:all`）。

## 不做（已决定，不是待办）

| 不做 | 原因 |
|---|---|
| 每次 run 一个独立 worktree / 分支 | 一个任务本来就是一个仓库；同一个仓库里并行开工不在产品模型里。 |
| token / 会话预算 | DSH 不向插件提供每个会话的用量；假的预算比没有更糟。 |
| deferred-work 的 `sweep` | 账本已经在写（1.1.0）；把它整理成 ticket 是 Sofia（`bmad-agent-po`）的事，不是 loop 的事。 |
| 存储布局 T2–T6（外部或不进版本库的存储仓库） | 插件建的是仓库内存储的项目（T1）；其他布局适合已经有工单系统的团队。 |
| 由插件代码直接启动 subagent | checkpoint 返回一个现成的 `subagent(...)` 调用（构建或复审），由主持的 agent 去启动。插件自己调不了 `subagent` 工具。 |
| 图形界面截图 / 浏览器端到端测试 | 界面在开发时通过看板接口和无头渲染验证；不附带 Playwright 测试。 |

## 升级注意事项

从 1.0.x 升到 1.1.0：

- **subagent 深度要到 2。** `worker: subagent`（默认）时，宿主的 subagent 深度是 1 就不再启动
  loop，因为构建技能的评审镜头要再往下开一层。把它调高（设置 → 插件 → 子智能体 → 运行限制 →
  最大递归深度），或者设 `worker: self`。
- **`review` 默认值改成 `auto`**（原来是 `off`）。写完的 plan 如果 `lenses_ran` 为空就不通过，
  除非它的评审路线是 `none`；想保持 1.0 的行为就设 `review: off`。`required` 按 `always` 处理。
- **删掉了：** `approveEpic`，以及 checkpoint 的 `reviewFile` 参数。项目里已有的
  `docs/reviews/*.md` 不再读取，删掉或留着都行。
- **停在 epic gate 的 1.0 run**，下一次 `bmad_loop_start` 时由新的 epic 收尾流程接手：
  还没有回顾就先要回顾，提交它，然后等用户通过 `bmad-agent-po` 关闭 epic，不再用 `approveEpic`。
- **已有项目会补上 `_bmad/custom/bmad-build-auto.toml`**（`review = "auto"`）：
  文件不存在时，下一次 `bmad_loop_start` 补上。

更早版本的变化：

- `requirePlanStatus` 默认开启；构建技能不写 `status: built` 的项目，要么把它设成 `false`，
  要么修好 plan。
- `epicGate` 默认开启：每个做完的 epic 先跑回顾，再等用户通过 `bmad-agent-po` 关闭，
  和 bmad-loop 每个 epic 的 gate 一样。只有一个 epic、完全不想要回顾的演示项目，传 `epicGate: false`。
- 合并 / 集成路径：插件先读项目自己的 `_bmad/method/scripts/tickets.py`，再读当前生效的 skills 目录。
