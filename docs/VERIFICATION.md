# 验证记录

实际执行了什么，以及它证明了什么。

## 自动化测试

| 命令 | 覆盖范围 | 结果 |
|---|---|---|
| `npm run test:all` | 发布 gate：先跑 `npm run check`（检查每个模块），再跑下面三行和两套 e2e 测试（[端到端 loop](#end-to-end-loop-110)） | **passed (2026-12-02)** |
| `node --test` | 260 个 unit/contract/tool 测试（1.3.0，自带 BMAD 7.1.0）。1.1.0 新增：通过真实 PyYAML 解析的 plan 字段、frontmatter 解析、lens/评审决策与 `review` 设置、initiative 固定、deferred 台账、WIP squash、升级建议、未解决的结果、规划段 prompt、审批卡片（`test/gate.test.js`，以及 `test/tools.test.js` 中的卡片处理）、待我处理（`test/inbox.test.js`，带 subagent 的服务端收件箱）、交回报告（`test/handback.test.js`）、测试脚本篡改（`test/verify.test.js`）、`bmad-build-auto` 覆盖（`test/scaffold.test.js`）、TASK.md 结果 处理（`test/taskfile.test.js`），通过工具触发的深度拒绝、跨会话接手与防重复推进（`test/lease.test.js` 的驱动者规则真值表，`test/tools.test.js` 的空闲/已不在/判断不了三种接手、锁内按盘上 run 判断、停止、不重复弹卡）、不改写已推送的提交与提交身份（`test/git.test.js`，带裸远端仓库），以及接入已有仓库的检查与复用（`test/scaffold.test.js`、`test/tools.test.js`）、子进程编码（`test/loop.test.js`：GBK 输出被拒、跨块的 UTF-8、中文路径和引号、用户环境不被改动、没有 stdin、超时后进程树（包括工具起的子进程）先退出再返回、输出上限、用户配置了别的 git 日志编码时仍是 UTF-8、找不到命令算环境故障；多行 verify 命令拆成多条在 `test/verify.test.js`）。`test/review.test.js` 已随插件自带的 review 文件一起删除。原有的 0.x 覆盖：任务注册表、skills 根目录解析、进度汇总器、run 持久化、worktree 证据、状态守卫、resume 固定、干净启动、环境故障、verify 引号处理、委派 prompt、TASK.md 同步、面板客户端契约、**看板聚合**、**内置 skill 的 frontmatter/目录/provider**、**历史会话匹配**，以及**通过桩化的 `dsh-tools` 驱动的工具处理器** | **253 passed / 0 failed** |
| `node scripts/integration.mjs` | 针对一个**真实的** BMAD v7 项目跑完整的确定性核心：`bmad setup` → 初始提交 → ticket 树 → `tickets.py next` → “没有工作则失败 / 未跟踪的工作则通过”证据检查 → 提交 → `tickets.py mark done` → **拒绝未知 ref** → 进度汇总 → run/journal → **面板概览 + 项目详情路由** | **all checks passed** |

集成测试会打印每一步；预期的结尾输出如下：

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

## 集成测试实际证明了什么

1. `bmad_task_init` 的脚手架能在自带的 BMAD 7.1.0 上工作（不是 mock）。
2. 写入 `_bmad-output/…/tickets/` 的 v7 ticket 树能被识别：`next` 返回 `1.1`。
3. loop 的 git 基线能检测到真实工作（模拟提交后 HEAD 发生移动）。
4. `tickets.py mark done` 被接受，看板汇总为 `1/1 (100%)`。
5. `run.json` + `journal.jsonl` 能持久化并读回。
6. 面板的 HTTP 处理器返回 `200`，其中的进度和 loop 计数与 UI 渲染的一致。

## 真实模型 run（2026-11-30）

桌面宿主中的一个 DeepSeek 模型通过 loop 跑完了 “Clean loop check”：
两张 ticket，每张由一个新的 subagent 运行 `bmad-build-auto` 构建（已渲染的路线，
plan 写为 `built`），由自动检测到的 `python -m unittest` verify
（先 8 个、后 14 个测试），由 orchestrator 提交（`482c31e`、`50ccd76`），然后是
epic gate 和回顾。这个 run **没有**经过 BMAD 的独立评审：两份 plan 都记录了
`lenses_ran: []`，因为宿主的 subagent 深度是默认的 1，而 1.0 的 worker prompt
让 worker 自我评审，而不是停下来。1.1.0 会拒绝深度低于 2 的 subagent loop，
并把评审、HALT 和提交交给 skill。

## 真实 DSH 窗口（2026-12-01）

桌面宿主加载 1.1.0 后，一个模型驱动了一个 run：它展示了 plan 审批卡片和
done 审批卡片，卡片被批准后继续了 run，提交了 epic 回顾，并把
`review = "auto"` 交给 build skill。1.1.0 的其余部分由 e2e 测试套件覆盖：其中
`tickets.py` 和插件是真实的，但 worker、回顾和 Sofia 的收尾由脚本直接写入对应文件
来模拟；下表列出的就是因此仍未覆盖的部分。

## 真实 DSH 窗口，第二轮（2026-12-01）

项目 `bookmark-cli`：一个 epic、6 张 ticket，loop 模式，subagent 深度 2，真实模型运行 `bmad-build-auto`。看到的是：

- 4 张 ticket 落地，每张由自动识别的 `python -m unittest discover -s tests -t .` 验证通过，提交作者是仓库身份加 `(BMAD)`。
- plan 记录了 4 个评审镜头；其中两张 ticket 的 plan 写了 `followup_review_recommended: true`，各派了一轮新的复审后落地。
- plan 的 `deferred:` 写进了 `deferred-work.md`，中文没有乱码。
- 换会话：原会话的 subagent 还在写文件时，新会话被拒绝（带 `takeover: true` 也拒绝）；原会话停下后新会话接手，
  做到一半的 ticket 第一次验收没有扣尝试次数，残留改动存成了 WIP 提交。

这一轮没有覆盖：`plan_checkpoint` / `hitl` ticket（1.1.1 改的挑选顺序只有 e2e 覆盖）、epic 收尾、第二个 epic。

## 尚未验证

| 项目 | 原因 | 如何补上 |
|---|---|---|
| 真实模型跑完一个包含两个 epic 的项目 | 真实运行（见上面两节）都只有一个 epic；后续评审和 `deferred:` 台账已在真实运行里见过，跨 epic 的 `after` 放行还没有 | 在 DSH 窗口中端到端跑一个包含两个 epic 的项目 |
| 通过 Sofia 关闭 epic 边界 | 收尾是通过编辑 epic 文件模拟的 | 在 epic 边界处让 `bmad-agent-po` 关闭该 epic，检查 run 是否继续 |
| 细化后的 `plan_checkpoint` story 卡片，以及 1.1.1 的挑选顺序 | 窗口中只见过规划段的 plan 卡片；「排在最前面的 `plan_checkpoint` 让 run 停下、`hitl` 被跳过并写明」只有 e2e 覆盖 | 给排在最前面的一张细化后的 ticket 设置 `plan_checkpoint = true`（或 `hitl = true`），后面留一张普通 ticket，然后启动 loop |
| BMAD 7.1.0 下关闭 epic | 7.1.0 上的真实 run（`unitconv-cli`，2026-12-01 至 12-02）跑完了一个 epic 的 3 张 ticket：每张一个提交；做第 3 张时会话断了，新会话接手，半成品不计尝试；到 epic 边界后回顾写好并提交（`accepted-with-open-items`），run 停下等用户。用户在这里停了，没有走到 Sofia 关闭 epic | 在那个会话里说「继续跑」，让 Sofia 关闭 epic，检查 run 是否收尾 |
| 共享工作区的拦截提示 | `bmad_task_adopt` 和 `bmad_loop_start` 的拒绝只有单元和 e2e 覆盖，没在窗口里看过模型怎么转述 | 在一个带 `_bmad/` 的目录下放一个仓库，说「把它接进 BMAD」 |
| 无人值守确认卡（1.3.0） | 只有单元和 e2e 覆盖（卡片用桩服务回答），没在真实窗口里见过卡片、也没见过模型拿到「没同意」之后怎么做 | 重启 DSH，新建一个项目但不说 loop；规划完看是否弹出「BMAD 无人值守」卡片，分别试「先停在这里」和「同意」 |
| `bmad` 模式下 agent 一直等用户（1.3.0） | 靠提示词约束，自动测试只能测提示词里有这三条。真实窗口里见过一次（`guess-number-cli`，2026-12-02，DeepSeek-V4.1-Flash）：拆完 2 张 ticket 停下等用户说开始；`bmad-build` 在主对话里跑，plan 给出三个选项后停下；用户批准后才派实现 subagent。改之前的一次运行里，agent 拆完没等用户，就把整张 ticket 交给了一个 subagent，subagent 以「委托方已授权」为由跳过了 plan 审批。还没见过的：做完一张后停下等用户说下一张；别的模型；新会话接手一个做到一半的 `bmad` 模式项目时会不会先问（见过一次没问就接着做） | 把一个 `bmad` 模式的项目做完两张 ticket，看每张之间是否等你 |
| 在窗口中过期的卡片 | 只用模拟计时器覆盖过 | 让一张卡片 15 分钟无人回答 |
| 面板的 打开会话 / subagent 按钮 | 需要宿主的导航服务 | 在面板中打开一个正在运行的项目，点击这些按钮 |
| 接入已有仓库 | 真实 `bmad setup` 已在 e2e 里装进临时仓库；模型能否从一句话走到 `bmad_task_adopt`、再到 `bmad-project-context` 和 Sofia 还没看过 | 在 DSH 里说「把 D:\code\某个仓库 接进 BMAD」，跟着走一遍 |
| **真实宿主中的**侧边栏面板 | 客户端契约已由一个桩模块测试覆盖（注册 id、标签、首次渲染），但样式和交互需要浏览器；正在运行的 DSH 进程仍持有上一代模块 | 重启 DSH，在侧边栏打开 **BMAD** |
| 飞书收发、卡片、审批 | 没有飞书应用凭据 | 在侧边栏配置应用，然后私信机器人 |
| 宿主重启后恢复 loop | 需要一个已持久化的 run 并重启 | 启动一个 run，重启 DSH，调用 `bmad_loop_state` |
| 非 Windows 平台 | 这里只在 Windows 11 + Node 22.17 上跑过 | 在 macOS/Linux 上运行 `node --test` 和集成脚本 |

## 实机宿主检查（2026-11-29，DSH 重启后）

针对运行在端口 23626 上的宿主执行，使用 0.3.0 构建：

| 步骤 | 结果 |
|---|---|
| `GET /bmad-hub/api/overview` | 200 + 项目列表 —— 路由已注册 |
| 0.3.0 工具集存在 | `bmad_loop_start/checkpoint/state/stop` 可见 —— 宿主的新一代模块已加载 |
| `bmad_task_init` | 创建了 `D:\workspace\dsh-projects\20261129-loop-live-check`，其中包含 `_bmad/` |
| ticket 树 | 已写入并校验：`tickets.py next` → `ready_to_start: ["1.1"]` |
| `bmad_loop_start` | 选中 `1.1`，记录了基线 |
| 工作 + 提交 | `greeting.txt`，提交 `0da1cc7` |
| `bmad_loop_checkpoint` | ticket 标记为 done，run 结束，进度 1/1 (100 %) |
| `bmad_loop_state` / 面板 API | 显示 `done`、`1/5`，最后一张 ticket 为 `1.1` |

**这次实机运行发现了两个 bug：**

1. **Skills 根目录** —— 面板报告 `找不到 tickets.py`；插件在 `<skills>/../..` 下查找。已在 `lib/paths.js` 中修复，插件和脚手架都使用它。
2. **checkpoint 误判通过** —— 第二张*完全没有工作*的 ticket 被接受了。根因：run 状态写在项目内部（`.bmad-hub/loop`），这会立即弄脏 worktree，所以“有没有变化？”的检查总是通过。修复方式：把 run 状态移到 `<DSH_HOME>/orchestrator/loops/`，并把 HEAD 和 porcelain 状态都与启动时的快照比较。

两个修复都已进入源码并带有测试；运行中的宿主仍持有 0.3.0 那一代模块，所以需要重启才能重跑实机反例（checkpoint 必须拒绝“没有工作”）。

为绕过 bug 1 完成这次实机运行，曾临时使用一个目录联接（`~/.agents/bmod-method` → `~/.agents/skills/bmod-method`），现已删除。

## 实机宿主检查，第二轮（已加载 0.3.1）

| 步骤 | 结果 |
|---|---|
| 对 ticket `1.3` 执行 `bmad_loop_start` | 选中 `1.3`，记录了基线 |
| **没有工作**时执行 `bmad_loop_checkpoint` | **被拒绝**："工作树没有变化（无新提交、无未提交改动），无法证明 ticket 真的做了。第 1/2 次" |
| 创建并提交 `third.txt` | 提交 `cc25eee` |
| 再次执行 `bmad_loop_checkpoint` | 被接受，ticket 标记为 done，run 结束 |
| 面板 API | `3/3 (100%)`、`loop 1/5 · done`，最后一张为 `1.3` |
| run 状态位置 | `<DSH_HOME>/orchestrator/loops/a0013cd7bff5/` —— 在项目之外 |

侧边栏面板的截图确认客户端部分能正常渲染（标题、卡片、进度条、状态标签、环境行）。截图中可见的两个外观缺陷已在同一轮中修复：原先直接显示的英文字符串 `no active initiative` 改为一条可操作的中文原因；环境行不再列出 `bmad-loop`/`pwsh`/`claude`，DSH 原生 loop 并不使用它们。

## 已接受的风险（有意不修）

| 风险 | 接受理由 |
|---|---|
| `/bmad-hub/api/overview` 没有认证 | 仅限回环地址的路由，与本地 shell 处于同一信任域；DSH 自己的页面也只走回环地址。 |
| 项目锁只在进程内有效 | 支持的部署方式是单个 DSH 实例；两个宿主操作同一个项目属于明确不支持的场景，而不是静默出错。 |
| `spawnSync` 环境探测 | 三个短探测，缓存 60 s；开销有上限，且面板需要它们。 |
| verify 命令忽略中止 | 命令预期在工具预算内完成；杀掉进程树的工作推迟到与 worktree 隔离一起做。 |
| 脚手架的回答硬编码为 BMAD 当前的两个问题 | 对 BMAD 7.1.0 是正确的（待答的仍是这两个问题）；等某个 BMAD 版本改变 `--list-config-questions` 时再重新审视。 |
| 在这个 profile 的补丁中，`projectsRoot` 默认为 `D:\...` | 这是这台机器选定的根目录，不是随发布提供的默认值。 |
| loop 运行时会改写任务的 `mode` | 已在 1.3.0 中被取代：mode 有约束力，只在建项目 / 接入时和用户同意无人值守时写入；`bmad` 模式的项目启动 loop 前要用户同意。 |
| 工具层没有自动化测试 | 已在 0.6.5 中被取代：`test/tools.test.js` 把插件复制到一个桩化的 `@deepseek-ai/dsh-tools` 旁边，驱动真实的处理器。 |

## 由评审驱动的测试（0.6.4 / 0.6.5）

面板评审指出了一些没有测试验证的说法。现已覆盖：

- `test/server.test.js` —— ticket 领域错误、行规范化、会话探测（有会话和无会话两种情况）、对 `constructor` 返回 404、详情缓存合并、journal 的 20 条上限、内容为 JSON `null` 的 run 文件。
- `test/tools.test.js` —— 用桩化的 `dsh-tools` 在假上下文上调用 `apply()`：工具注册、list、stop（paused 和 finished 两种）、archive、finish（包括 `TASK.md` 回写）。
- `test/client-contract.test.js` —— `uiWorkspace` 注入、服务缺失，以及 blocked/refined/unknown ticket 的分组。

未覆盖：真实浏览器渲染（点击 打开会话）、Desktop 中 `uiWorkspace` 的实际可用性，以及完整跑一次 `bmad-code-review`。

## 实机验收（0.5.3，2026-11-29）

在重启后的宿主上通过真实工具运行，项目 `20261129-loop-acceptance`，两张 ticket：

| 步骤 | 结果 |
|---|---|
| `bmad_task_init` + 两张 ticket 的树 | ✅ |
| `bmad_loop_start` | ✅ 返回了 `1.1` 的 `subagent({cwd})` 委派 |
| 没有工作时执行 `bmad_loop_checkpoint` | ✅ 被拒绝（`1/2 次`） |
| 工作 + checkpoint | ✅ orchestrator 提交 `ticket 1.1: Write greeting`，ticket `1.1` done，返回下一张 `1.2` |
| **没有工作**时对 `1.2` 执行 `bmad_loop_checkpoint` | ❌ **被接受** —— 误判通过 |

**根因：**只有第一张 ticket 记录了 `baselineStatus`；后面的 ticket 只存了 head。`tickets.py mark` 会留下一个未跟踪的 `*-plan.md`，所以 `1.2` 开始时 worktree 已经是脏的，而这些脏改动被算作了证据。已在 0.5.4 修复：`nextTicketState` 为每张 ticket 记录 head + porcelain 状态 + dirty，并用一个单元测试锁定“同样的脏改动不算新工作”。

恢复和环境故障两个步骤没有跑到；需要再重启一次才能重跑。

## 实机验收重跑（0.5.4，通过）

项目 `20261129-loop-acceptance-2`，两张 ticket，通过真实工具运行：

| 步骤 | 结果 |
|---|---|
| `bmad_loop_start` | ✅ `1.1` 的委派 |
| 没有工作时执行 checkpoint | ✅ 被拒绝（1/2） |
| 工作 + checkpoint | ✅ orchestrator 提交 `bd332e1 ticket 1.1: Write greeting`，`1.1` done，下一张 `1.2` |
| **没有工作**时对 `1.2` 执行 checkpoint | ✅ **被拒绝**（0.5.3 的回归已修复） |
| 第二次没有工作的 checkpoint | ✅ 在 `2/2` 处暂停，任务被阻塞 |
| 暂停后执行 `bmad_loop_start` | ✅ 恢复了同一个 run（保留 `1/5`，当前为 `1.2`） |
| 工作 + checkpoint | ✅ orchestrator 提交 `bac2e37 ticket 1.2: Write second`，run done |
| `bmad_loop_state` | ✅ `2/5`，两张 ticket 都已列出 |
| 对已结束的 run 执行 `bmad_loop_stop` | ✅ "该 run 已 done，无需停止" |
| 面板 API | ✅ `2/2 (100%)`，loop `2/5 · done` |

`git log` 显示恰好两个 ticket 提交；`run.json` 记录了 `attempts: {1.1: 1, 1.2: 2}`。一个小的外观问题：恢复后的 ticket 的 worker prompt 显示 `风险：未标注`，因为恢复路径只携带 ref/title。

## BMAD skill 验证（2026-11-29，通过）

一个单独的项目（`20261129-bmad-skill-check`）测试了 BMAD skill 本身，而不只是 loop：

| 步骤 | 结果 |
|---|---|
| 对 `bmad-agent-po` 执行 `render_skill.py`（`--require-version 2`） | ✅ 渲染出 Sofia 的分派入口 |
| 按 PO 模板编写的 ticket 树（initiative → epic → story） | ✅ `tickets.py status` 能解析；`next` 返回 `1.1` |
| 对 `bmad-build-auto` 执行 `render_skill.py` | ✅ 渲染出工作流 |
| plan + 实现（`sum.py`、`test_sum.py`） | ✅ `python sum.py 2 3` → `5`；`python -m unittest` → 3 个测试 OK |
| 看板状态流转 | ✅ `tickets.py mark 1.1 built` → 状态 `review`；`mark 1.1 done` → `done`；提交已记录 |
| 对 `bmad-code-review` 执行 `render_skill.py` | ✅ 能渲染（未完整跑评审者） |
| 用同样方式规划第二个 story，然后通过 loop 构建 | ✅ `bmad_loop_start` 选中 `1.2`，`bmad_loop_checkpoint` 提交了 `ticket 1.2: Document the sum CLI`，run done |
| 面板 | ✅ 60 s 进度缓存过期后：`2/2 (100%)` |

未测试：Sofia 的交互式引导（树是按其模板直接编写的，而不是通过对话产生的），以及完整跑一次 `bmad-code-review`（它会派生评审者 subagent）。

## 复现

```bash
cd plugins/dsh-bmad-orchestrator
node --test                     # fast unit suite (no uv)
node scripts/integration.mjs    # ~1 min, needs uv + BMAD skills installed
```

## 2026-11-29 BMAD 评审带来的修复

| 发现 | 修复 | 测试 |
|---|---|---|
| `tickets.py mark` 的拒绝被解析为成功 | JSON 中有 `error` 时，`markTicket` 返回 `ok:false` | 集成测试断言未知 ref 会被拒绝 |
| 带引号的 verify 命令报告退出码 0 | Windows 上 verify 走 `cmd /d /s /c "…"` 原样传参（1.1.0 前是临时 `.cmd` 文件），并继承真实退出码 | 单元测试：`node -e "process.exit(3)"` → `ok:false, code:3` |
| 零 ticket 项目显示为 100 % | `summarize` 把 `total === 0` 视为未规划 | 进度单元测试 |
| git 不可用时 checkpoint 仍然通过 | 没有仓库时 `evidenceProblems` 拒绝，与 `allowEmptyChange` 无关 | 针对无 git / 未变化 / 已变化的单元测试 |
| 先 `stop` 再 `checkpoint` 会推进看板 | `runStateProblem` 以 `status === 'running'` 作为 gate；stop 会清空 `current`，且不会把已 done 的任务重新阻塞 | 针对 stopped/done/running 和启动阻塞的单元测试 |
| 第二次 `start` 覆盖了活跃的 run | 存在运行中的 ticket 时，`startBlockedBy` 拒绝 | 单元测试 |
| 集成脚本让单元测试套件停顿 / 文档中的数量过期 | 移到 `scripts/integration.mjs`，数量已更新 | `node --test` 不再运行它 |
| orchestrator 不负责提交 | `commitTicket` 每张 ticket 提交一个单元；worker 被告知不要提交 | 集成测试断言由 orchestrator 提交 |
| 暂停的 run 被 `start` 覆盖 | `startDecision` 原地恢复它 | 单元测试 |
| 看板读取失败时 run 被当作 done 关闭 | `pickOutcome` 把读取失败（暂停）和队列为空（done）区分开；只剩 refine 的情况也会暂停 | 单元测试 |
| 环境故障被计为一次尝试 | `isEnvFault`（126/127/`envFaultRc`）暂停但不计尝试次数 | 单元测试 |




<a id="end-to-end-loop-110"></a>
## 端到端 loop（1.1.0）

`npm run test:e2e` 把插件复制到 `@deepseek-ai/dsh-tools` 的桩旁边，
通过 `bmad_task_init` 创建一个真实项目（uv + 内置 BMAD），规划两张
ticket，并用真实的 `tickets.py` 驱动真实的处理器：

- `scripts/e2e-loop.mjs`：`bmad_loop_start` → draft plan（被拒绝，原因交给
  重试）→ 带 `lenses_ran: []` 的 built plan（作为自我评审被拒绝；
  `tickets.py mark` 把它重新置为 `in-progress`，残留改动保留为 WIP，工作树干净）
  → 带 `followup_review_recommended: true` 的 built plan（派出一个新的 `review ticket 1.1`
  subagent）→ 评审后的 plan 落地；它的 `deferred:` 条目写进了 ticket 提交中的
  `deferred-work.md`，plan 显示为 `done` → ticket 2 上没有工作的
  checkpoint（被拒绝）→ ticket 2 落地 → run done。脚本断言：恰好
  两个 ticket 提交且没有残留的 WIP 提交标题、trailer、评审记录，
  以及干净的工作树。结果：**E2E LOOP PASSED**。
- `scripts/e2e-recovery.mjs`：推迟时的回滚（尝试保留在
  `attempt-preserve/…` 上）、下一个提交只携带它自己的工作、被改写的
  测试脚本、暂停 → 恢复、skill 升级时保留其问题、skill 的提交
  被 squash 并带上 trailer、深度 1 被拒绝、评审次数达到上限时带警告落地、
  initiative 切换导致暂停、规划段（`Halt after planning.` →
  `ready-for-dev` → `approvePlan` → 构建）、`done_checkpoint` → `approveDone`、
  未解决的 ticket 被报告且不计尝试次数，以及不收敛时交给
  `bmad-build` 并点名 `.patch` 文件；然后是在一次调用中同时回答 done 卡片和 plan 卡片、
  迟到的卡片让下一个 gate 以文本形式出现、`review: required` 被读作
  `always`、`review: off` 时 plan 不经 lens 就落地、规划段越过 halt
  继续构建、在 epic 边界之前检查 `done_checkpoint`、回顾被拒绝的
  epic 边界、被放弃的 epic，以及 `bmad-build-auto` 覆盖被回填并单独提交，一个停下的会话被另一个会话接手（半成品验收不计入尝试，原会话回来也不能再驱动），单个 epic 就是容器的项目（开工时自动提交规划产物、没有测试命令时写明未跑测试、在 ticket 上限处仍然先做 epic 收尾），把一个已有仓库原地接入（只提交 `_bmad/`，用户的改动、忽略规则和 `TASK.md` 不动，不重复登记），以及 1.1.1 加的两个：排在最前面的细化过的 `plan_checkpoint` ticket 让 run 停下而不是被绕过，排在最前面的 `hitl` ticket 被跳过并写明、只剩它时 run 等人；还有 1.2.0 加的一个：新项目自带 `core.standalone`、不受 `git config bmad.workspace` 指向的工作区影响，而产出目录继承自工作区的仓库在建 run 之前就被拒绝 —— 共 27 个场景。
  结果：**E2E RECOVERY PASSED**。

`npm run test:all` 会运行语法检查、单元测试、集成测试和两套 e2e 测试。

同一构建也加载到了真实的 DSH 0.2.2-rc.5 运行时中（使用它的 cordis、
`dsh-subagent` 和 `dsh-tools`）：深度 1 时拒绝 loop，深度 2 时派发
worker prompt，深度 1 时允许 `worker: self`，没有
subagent 服务的宿主会跳过该检查。


