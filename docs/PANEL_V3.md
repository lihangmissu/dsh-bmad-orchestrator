# BMAD 工作台 v3 — 分析与设计

> 定位：BMAD 看板不是「状态查看器」，是项目的**工作台**——开规划会、盯运行、开演示会、做决定都在这里。
> 状态：P1 已实现（见文末「实现状态」），P2、P3 未做。v2（[PANEL_V2.md](PANEL_V2.md)）的 master–detail 结构保留，内容和位置重做。

## 一、为什么现在鸡肋（用 2026-11-30 真实运行的数据看）

项目 `Release check 1.1` 跑完两张 ticket、停在 epic 边界等回顾。面板显示的是：

| 面板上看到的 | 问题 |
|---|---|
| `运行：awaiting-operator` | 原始状态码。看不出「在等我做什么、为什么、做完会怎样」 |
| 进行中 0 · 待评审 0 · 待办 0 · 已阻塞 0 | 跑完后四个 0，没有信息量 |
| `12:16:39 awaiting-epic 1.2` | 原始事件码。journal 里其实有摘要、提交号、验证结果，没显示 |
| 文件 tab：路径、创建时间、更新时间 | 什么都打不开 |
| ticket 行：标题 + 状态 | 看不到意图、验收、评审结论、改了什么 |

根因有三条：

1. **只能看，不能做。** 面板上发现问题后，还得自己去会话里打字。
2. **位置不对。** 它是一个独立的全局页面，人在会话里聊的时候看不到它；在它里面又看不到会话。
3. **展示的是计数，不是证据。** BMAD 已经产出了开会需要的全部材料（需求、plan 的 Intent/Verification/评审记录、提交、回顾），面板一样没用上。

## 二、成熟做法：借什么

| 来源 | 模式 | 借用 |
|---|---|---|
| Scrum 规划会 | 先定目标，再选要做的条目，确认每条都「准备好了」 | 规划视图：需求覆盖、开跑前体检、本次会停在哪 |
| Scrum 评审会（Sprint Review） | 演示做完的增量，没做完的说清原因，反馈回到 backlog | 演示视图：每张 ticket 一张证据卡，反馈一键变成新 ticket |
| Linear 的 Inbox、项目 health | 「需要我处理的」单独一列；项目标 on track / at risk | 待我处理列表；项目按健康度排序 |
| GitHub Copilot coding agent、Devin 一类后台 agent | 交付物是「改动 + 验证 + 日志」，人审证据而不是看过程；需要人时明确提出 | 证据优先；gate 用原生审批卡，而不是一句文字 |

共同点：**工作台回答三个问题——要我做什么、做到哪了、做得对不对。** 不回答这三个问题的东西都是装饰。

## 三、DSH 里能用的能力（已在本机 DSH 包里核实）

| 能力 | 包 / API | 用在哪 |
|---|---|---|
| 会话右侧标签页 | `ctx.sidebarRightTabs.register` + slot `sidebar.right.pane.tab` | 在项目会话旁边挂 BMAD 工作台，边聊边看 |
| 在右侧打开文件预览（Markdown、自动刷新） | `ctx.sidebarRight.openResource(fileAddress)` | 点 ticket 直接看 story / plan / 回顾原文 |
| 打开会话，也能打开 subagent 会话 | `ctx.uiWorkspace.openSession(sessionId 或 subagent 地址)` | 「看这个 subagent 在干嘛」 |
| 新开会话并预填草稿（不自动发送） | `ctx.uiWorkspace.startSession(workspaceId, { prompt })` | 「开规划会」「把反馈拆成 ticket」 |
| 工具自己向用户提问并阻塞等待 | 宿主 `ctx.userQuestions.ask({ intent: 'plan-review' \| 'approval', ... })` | gate 审批：弹原生审批卡，侧栏自动显示「待批准」 |
| 按工具名定制对话里的工具行 | slot `tool.call.toolview`，key 为工具名 | `bmad_loop_checkpoint` 显示成进度卡 |

不用的：action cards（绑在实验性的个性化推荐上）；`uiWorkspace.prepareDraft`（未公开）；绕过 `/api` 鉴权的任何写法。

## 四、设计原则

1. **面板只读，所有改动走会话里的工具。** 批准、开跑、改 ticket 都由 agent 调工具完成：有记录、可审计、模型知道上下文。面板负责把「该做的那一步」摆到你面前，一步可达。
2. **证据优先。** 每张完成的 ticket 展示「为什么做 → 改了什么 → 怎么验证的 → 谁审的、结论是什么」，全部来自磁盘上的文件和 git，不展示模型的自述。
3. **不重复 DSH 原生能力。** 会话「待批准」橙点、subagent 目录、文件预览都用原生的，不自己画一套。
4. **人不在也能跑，人回来一眼知道要做什么。** 「待我处理」永远在最上面。

## 五、四个场景

### 1. 待我处理（全局页顶部，跨项目）

只列需要人决定的事，每条写清**是什么、为什么、建议怎么办**，配一个动作：

| 来源 | 显示 | 动作 |
|---|---|---|
| gate：plan 待批准 / hitl / epic 等关闭 / done checkpoint | 「1.3 的 plan 写好了，等你批准才开始实现」 | 打开会话（审批卡就在输入框旁；epic 由 Sofia 在会话里问） |
| run 暂停（失败、不收敛、ticket 无法解决） | 原因 + 插件给出的处理办法（已有 `escalationAdvice`） | 打开会话 / 预览 plan |
| epic 等你确认完成 | 回顾的结论和行动项 | 打开回顾 |
| blocked ticket | `blocked_reason` | 打开 ticket |

排序：等人 > 失败 > 有风险 > 正常。没有待办时显示一行「没有需要你处理的事」，不占地方。

### 2. 规划会（开跑前、每个 epic 之间）

回答「这次要做什么、准备好了没、会停在哪」：

- **需求覆盖矩阵**：initiative 的 R1…Rn × 覆盖它的 ticket（`covers`）。没有 ticket 覆盖的需求标红：拆漏了。
- **开跑前体检**：epic / ticket 未细化（`refined: false`）、缺 verify 命令、高风险却没开 plan checkpoint、依赖成环。每条附修法（例如「让 bmad-agent-po 细化 epic-2」）。
- **本次运行预演**：按 `tickets.py next` 的顺序和当前配置，列出 loop 会依次做哪些 ticket、**会在哪里停下等你**（hitl、plan checkpoint、epic 边界、`max` 上限）。这就是本次的「冲刺范围」，开跑前心里有数。
- **动作**：「开规划会」→ 新开会话，预填「和 bmad-agent-po 一起审一下 <项目> 的拆分」；「开跑」→ 打开项目会话，预填「继续跑 <项目>」。都只是草稿，你按回车才生效。

### 3. 跑的时候（运行中）

- **当前在做**：哪张 ticket、哪一步（规划 / 实现 / 评审）、已用时、第几次尝试。
- **看 subagent**：按钮直接打开该 ticket 的 subagent 会话（服务端按父会话 + 标签 `ticket <ref>` 找到子会话）。这正好解决「主会话里看不到 subagent 进度」。
- **时间线，用人话**：`12:09 开始 1.2 → 12:16 1.2 完成：提交 5d1eaaf，12 个测试通过，quick 评审 0 条问题`。数据已在 journal 里。
- **对话里的进度卡**：`bmad_loop_checkpoint` 的工具行显示成一张小卡（ticket、结果、提交、验证），不再是一大段文本。

### 4. 演示会（epic 完成、或 run 停在 epic 边界）

回答「做出了什么、怎么证明、还差什么」：

- **每张 ticket 一张证据卡**：
  - 为什么做：plan 的 `## Intent`
  - 改了什么：提交号 + 文件改动统计（`git show --stat`），点开看 diff
  - 怎么验证的：verify 命令和结果；plan 的 `## Verification`
  - 评审：route、lenses、发现数、处理记录（`## Review Triage Log`），是否做了 follow-up 评审
  - 留下的尾巴：`deferred`，已收进 `deferred-work.md`
  - 代价：用时、尝试次数
- **需求 → 证据**：每条 R 由哪张 ticket、哪个提交交付；没交付的列出来。
- **回顾**：retrospective 的 verdict 和行动项。
- **没做完的**：dropped / blocked / 被跳过的，各自原因。
- **动作**：「接受这个 epic」→ 新开会话，预填「请 Sofia 关闭这个 epic」（epic 由用户通过 `bmad-agent-po` 关闭，不弹插件自己的卡）；「这里有问题」→ 新开会话，预填「把这条反馈拆成 ticket：…」；「复制演示纪要」→ 生成一段 Markdown，可以直接贴进飞书或周报。

## 六、放在 DSH 的哪里

| 位置 | 内容 | 什么时候用 |
|---|---|---|
| 全局页（侧栏「BMAD」，已有） | 待我处理 + 项目组合（按健康度排序）+ 单项目的规划 / 运行 / 演示三个视图 | 早上看全局、开会投屏 |
| 项目会话的右侧标签页（新增） | 当前会话所属项目的同一套视图，紧凑版；点 ticket 在旁边的标签页打开原文 | 边聊边看：和 PO 讨论拆分时，右边实时看到 ticket 变化 |
| 对话里的工具行（新增） | `bmad_loop_start` / `bmad_loop_checkpoint` / `bmad_task_init` 的定制卡片 | 在会话里看进度 |
| 原生审批卡（loop 改动） | gate 由工具调用 `userQuestions.ask` 弹出；不可用时（例如从飞书发起）回退为现在的文字暂停 | 做决定 |

## 七、删掉的

- 四个计数格子（进行中 / 待评审 / 待办 / 已阻塞）：并入健康度和待我处理。
- 原始 journal 列表：换成人话时间线；原始数据放进「诊断」折叠区。
- 「文件」tab：换成可点开的文档列表（initiative、epic、story、plan、回顾）。
- 底部 `env ✓ ×`：只在出错时出现在待我处理里。

## 八、数据（服务端新增，仍然只读、仅本机回环）

| 字段 | 来源 |
|---|---|
| `inbox[]`：类型、项目、ticket、原因、建议、动作目标 | run.json（awaitingKind、failed）、journal、plan `blocked_reason`、回顾 frontmatter |
| `requirements[]` 与 `covers` 矩阵 | initiative / epic 的 `## Requirements`，`tickets.py` 的 `covers` |
| `readiness[]` | `refined`、verify、risk 与 plan_checkpoint、依赖图 |
| `forecast[]`：预计顺序与停点 | `tickets.py next` + 运行配置 |
| `evidence[ref]`：Intent、Verification、Triage Log、提交统计 | plan 文件各节（已有 `lib/plan_fields.py` 可扩展）、`git show --stat` |
| `subagent[ref]`：子会话 id | 宿主的 `subagents.listDescendants(项目会话)`，按标签 `ticket <ref>` 对上 ticket |
| `retro`：verdict、行动项 | `*-retrospective.md` |

文件地址交给 `sidebarRight.openResource`，由 DSH 自己读文件；服务端不返回文件全文。

## 九、分期

| 期 | 内容 | 验收 |
|---|---|---|
| P1 决策闭环 | 待我处理；gate 改为原生审批卡（带回退）；打开 subagent | 真实运行停在 gate 时，侧栏出现「待批准」，在卡片上点批准后 loop 继续；面板顶部列出该项 |
| P2 演示会 | 证据卡、需求 → 证据、回顾、复制演示纪要；对话内进度卡 | 拿本次 `Release check 1.1` 打开演示视图，不看会话就能讲清两张 ticket 做了什么、怎么验证的 |
| P3 规划会 | 覆盖矩阵、开跑前体检、运行预演；会话右侧标签页 | 故意漏掉一个需求、留一个未细化 epic，体检全部指出；预演的停点与实际运行一致 |

## 十、风险和待验证

- `userQuestions.ask` 会让工具调用一直挂着直到回答。已处理：卡片等待时间受工具超时约束（留出余量，剩不到一分钟就退回文字 gate），宿主重启时退回文字 gate。还要在真实窗口验证：长时间挂起是否影响会话归档；飞书渠道收到的是飞书卡片，需要真机确认。
- 右侧标签页需要知道「当前会话属于哪个项目」：用任务登记里的 `sessionId`，以及 subagent 的父会话链。
- subagent 会话的定位依赖标签 `ticket <ref>`，这个标签由插件的委派指令写死，改委派文案时要同步。
- 定位 subagent 用宿主公开的 `subagents.listDescendants`，不读会话文件。

## 十一、实现状态

**P1（已实现，1.1.0）**

- 审批卡：`lib/gate.js` + `index.js` 的 `gated()`。plan / done 两种 gate 在工具返回前请人确认（细化过的 `plan_checkpoint` 卡上是 story 文件，规划腿之后是 plan）；HITL 和 epic 不弹卡。没有回答方、被中止、宿主重启时退回文字 gate。
- epic 边界按 BMAD 和 bmad-loop：先跑回顾并提交，再由用户通过 Sofia（`bmad-agent-po`）确认关闭 epic，epic 文件变成 done/dropped 并提交后 loop 才继续。插件不弹自己的 epic 卡，「待我处理」里显示「等你确认完成」和回顾结论。起因：1.1 的真实运行里，用户在回顾写出来之前就批准了 epic，回顾文件没提交，epic 文件也一直没关。
- 待我处理：`lib/inbox.js`，概览接口返回跨项目的 `inbox`，看板左栏最上面显示。中断的判定：run 标着 running、会话确定空闲或离线、底下没有 subagent 在跑、15 分钟没有新事件。
- subagent：宿主的 `subagents.listDescendants`，「运行」tab 列出全部 subagent，概览列出当前 ticket 的；都可以直接打开。
- 状态码换成中文说法。

**P1 在真实 DSH 窗口验证过的（2026-12-01）**：plan / done 审批卡，批准后 loop 继续。

**还没验证的**：细化 ticket 的 story 卡、卡片过期、Sofia 关闭 epic 后继续、打开会话 / subagent 按钮、飞书里的卡片（完整列表见 `docs/VERIFICATION.md`）。

**P2、P3**：未开始。
