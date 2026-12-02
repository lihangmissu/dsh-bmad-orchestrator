# dsh-bmad-orchestrator

DeepSeek Harness（DSH）插件：每个任务一个独立的 git 项目，项目里装好 **BMAD v7**
（随插件自带，不用另装 skill），在侧栏看板里看所有项目的进度。

- **一个任务一个项目。** 文件夹自带 git 历史、`TASK.md`（要做什么）和 `_bmad/`（BMAD 框架）。
- **按 BMAD 的方式做事。** Sofia（`bmad-agent-po`）把需求拆成 epic 和 ticket；
  `bmad-build` / `bmad-build-auto` 逐张实现，自己评审、自己提交。
- **可以放手让它跑。** loop 模式下插件一张接一张派 subagent 去做，每张验收后才标完成；
  需要你拍板时弹审批卡，点批准就继续。
- **执行者就是 DSH 自己。** 不需要 Claude Code / Codex，不需要终端复用器，不用再登录别的东西。

## 安装前准备

- DSH 桌面版或网页版，版本 `>=0.2.2-rc.5 <0.3.0`。
- Node.js 20.3 及以上；`uv`（提供 Python）和 `git`。
- 插件会在 `projectsRoot` 下建项目并在项目里提交，运行状态存在 `<DSH_HOME>/orchestrator/`，
  并在本机开一个只读的看板接口。

## 安装

让 agent 安装（市场名或本地路径都行）：

```js
plugin_manager({ action: "install_bundle", target: "dsh-bmad-orchestrator" })
```

或者 **设置 → 插件 → 添加插件**，填插件目录。装完重启 DSH。

要用 loop 模式，再做一步：**设置 → 插件 → 子智能体 → 运行限制 → 最大递归深度** 改成 **2**。
做 ticket 的 subagent 还要再开一层 subagent 去评审，层数是 1 时 loop 不会启动。

## 开始用

直接说你想做什么，比如：

> 我想用 BMAD 做个命令行记账小工具，能记账、列出来、按月汇总导出 CSV。

agent 会建项目，请 Sofia 规划出 epic 和 ticket。之后有两种做法，每个项目可以自己选：

| 用法 | 谁在推 | 怎么走 |
|---|---|---|
| `bmad`（默认） | 你 | 你在对话里带着 agent，用 `bmad-build` 一张张做。`bmad-build-auto` 不提问直接做，BMAD 把它定位成给编排器用的无人值守 worker，有人在场时建议用 `bmad-build` |
| `loop` | 插件 | 说「跑起来」：插件挑下一张 ticket → 新的 subagent 用 `bmad-build-auto` 做完 → 验收、合成一个提交、标完成 → 下一张 |

`bmad` 模式下每一步都等你：ticket 拆好后 agent 讲给你听，然后停下；你说开始，它在当前对话里做一张——
先把 plan 给你看，你批准了才写代码，做完讲结果，再等你说下一张。写代码和评审仍然由 `bmad-build` 派的 subagent 完成，
但整张 ticket 不会交给 subagent 去做（subagent 问不到你，那就成了无人值守）。

模式是你定的，agent 不能自己换：

- 一开始就说「用 loop 模式做」，项目就是 `loop`，规划完直接开跑。
- 没说，项目就是 `bmad`。这时 agent 想启动 loop，会先弹一张确认卡，列出要做的 ticket；
  你点「同意，无人值守地跑」才开跑，项目转成 `loop`，以后不再问。点「先停在这里」就保持 `bmad`，
  也可以直接在卡片上写想怎么做。

loop 开跑前，项目要有一个当前 initiative 和 ticket 树；缺了工具会直接告诉你，不会去猜。

### 在已有项目上接着做

新开一个会话，直接说项目名就行，比如「记账小工具再加个预算提醒」或「继续跑记账小工具」。
agent 会用 `bmad_task_list` 找到这个项目，不会再建一个：

- **加新需求**：交给 Sofia 加进这个项目的 ticket 树，再照常做（自己做或跑 loop）。
- **接着跑 loop**：暂停或等审批的 run 原地继续，看板上的「打开会话」改为指向新会话。
- **原来的会话还在跑**：新会话不会插手，会让你回到那个会话，免得两个 agent 同时改同一个项目。
- **原来的会话断了**：新会话接手，先验收它留下的工作，做完了就落地，没做完带着原因重新做（这一次不扣尝试次数）。原来的会话还在跑时不会被抢。

### 把已有的代码仓库接进来

> 把 D:\code\shop 接进 BMAD，我想加个导出功能。

仓库原地使用，不复制、不移动：

- 用 BMAD 自己的 setup 装好 `_bmad/`，**只提交 `_bmad/`** 这一个 commit（BMAD 设计上就是让它进仓库）；
  仓库里已经有 `_bmad/` 就交给 BMAD 补齐或确认是最新的，`custom/` 里的定制不动。你的文件、`.gitignore`、未提交的改动都不碰，也不往仓库里写 `TASK.md`、`README.md`、`AGENTS.md`。
- loop 不改写已经推送的提交；开跑前工作区要干净（`git stash` 就行）。
- 要求是 git 仓库的根目录，并且至少有一次提交。不满足时什么都不改，直接告诉你差什么
  （插件不替你 `git init` 再做第一次提交，免得把 `.env` 之类的文件提交进去）。
- 仓库要用自己的 BMAD 配置。BMAD 7.1 起，仓库可以继承上层目录里的共享 `_bmad/`（多仓库工作区）；
  这样 ticket 会写到仓库外面，loop 管不了。遇到这种仓库会直接告诉你，在它的 `_bmad/custom/config.toml` 的
  `[core]` 里写 `standalone = true` 就能接。新建的项目自带这一行。
- 接好之后照 BMAD 的方式来：先用 `bmad-project-context` 让 agent 读懂仓库约定（它会先给你看，确认后才写 `AGENTS.md`），
  再请 Sofia 拆 ticket，她会先读相关代码；一处符合现有写法的小改，直接 `bmad-build`。
- 不想用了：在看板里归档它；要从仓库里拿掉 BMAD，revert 那个 `chore(bmad): install BMAD v7` 提交即可。

## loop 什么时候停下来等你

- **审批卡。** ticket 上标了 `plan_checkpoint` 的，开工前给你看方案（细化过的看 story 文件，
  没细化的先只写 plan）；标了 `done_checkpoint` 的，做完给你确认。DSH 里是原生审批卡，
  飞书里是飞书卡片（通过飞书插件），点批准就继续跑。卡片大约 14 分钟没人回就收起，改成文字提示，
  你说「继续跑」会再弹。排在最前面的 ticket 在等你批准时，loop 就停在这里，不会绕过它先做后面的。
- **HITL ticket。** 标了 `hitl` 的 ticket 要人来做，loop 不派发：后面还有能做的就跳过它并告诉你，
  只剩它时停下等你。
- **epic 收尾。** 一个 epic 的 ticket 全做完后，先跑回顾（`bmad-retrospective`）并提交，
  再等你通过 Sofia 关闭这个 epic：她对照 epic 的完成标准把结论讲给你，你确认后她把 epic
  标成完成并提交，loop 接着做下一个 epic。插件自己不关 epic，也不替你确认。
- **技能自己喊停。** `bmad-build-auto` 把 plan 标成 blocked（需求有缺口、评审一直不收敛等）时，
  loop 暂停，按原因告诉你下一步，不重试、不回滚。
- **中途换了 initiative。** 一次运行固定在开跑时的 initiative 上，被切换就暂停。

做不下去的 ticket 会标成 blocked 并跳过，攒到上限（`maxDeferred`，默认 5）才暂停，
大的运行不会被一张卡死。跑完会给你一份交接：每张 ticket 的提交、评审深度、遗留问题和提醒，
还没做完的 ticket 及原因，等你关闭的 epic。

## 一张 ticket 怎样才算做完

`bmad_loop_checkpoint` 按顺序检查：

1. **工作区真的变了**：HEAD 或 `git status` 和开工时的快照不一样。
2. **验证命令通过**：配置里的 `verifyCommands`，或开工时自动识别并固定下来的测试命令。
   worker 改了测试脚本也骗不过去。
3. **plan 写完了**：状态是 `built` / `done`。
4. **评审真的跑了**：plan 里 `lenses_ran` 为空说明是自己评审自己，不算数
   （plan 的评审路线是 `none`，或插件的 `review` 设成 `off` 时除外）。
5. **建议的复审做了**：plan 写了 `followup_review_recommended: true`，就派一个新的 subagent
   再审一轮，最多 `maxReviewCycles` 轮（默认 2），超过就带着提醒落地。
6. **看板写成功**：`tickets.py mark <ref> done` 成功，并从磁盘上的 plan 读回确认。

全过了才把这张 ticket 的提交合成一个（带 `Bmad-Ticket` / `Bmad-Plan` trailer），
plan 里的遗留问题（`deferred:`）记进 initiative 的 `deferred-work.md`，一起提交。
没过算一次尝试（`maxAttempts`，默认 2）：残留改动先存成 WIP 提交，把失败原因交给下一次尝试。
环境问题（命令找不到等）直接暂停，不消耗尝试次数。

## 侧栏看板

最上面是「**待我处理**」：等你批准的、等你关闭的 epic、暂停的、中断的，每条写清原因和下一步，
带「打开会话」按钮。下面是各项目的 ticket、运行状态和正在跑的 subagent，都能直接打开。

## 常用配置

在 profile patch 的 `bmad-orchestrator` 一节里设置。常改的几项：

| 配置 | 默认值 | 作用 |
|---|---|---|
| `projectsRoot` | `~/dsh-projects` | 项目建在哪 |
| `defaultMode` | `bmad` | 新项目默认用 `bmad` 还是 `loop` |
| `epicGate` | `true` | epic 做完先跑回顾，再等你通过 Sofia 关闭 |
| `review` | `auto` | `auto`：检查评审真的跑了，技能建议时复审；`always`：至少复审一轮；`off`：都不管 |
| `maxReviewCycles` | `2` | 每张 ticket 最多复审几轮 |
| `requirePlanStatus` | `true` | plan 不是 `built` / `done` 就不验收 |
| `autoVerify` | `true` | 没配 `verifyCommands` 时自动跑识别到的测试命令（npm / node / pytest / unittest）；识别不到会明说没跑 |

全部 18 项见 [docs/DETAIL.md](docs/DETAIL.md#configuration)。

## 验证情况

发布前跑 `npm run test:all`：单元测试、对真实 BMAD 的集成测试，以及在临时项目里对真实
`tickets.py` 的端到端测试。真实 DSH 窗口里已经验证过审批卡、批准后继续跑、回顾提交；
还有哪些没验证，见 [docs/VERIFICATION.md](docs/VERIFICATION.md)。

## 文档

| 文档 | 讲什么 |
|---|---|
| [docs/USAGE.md](docs/USAGE.md) | 什么时候值得单独建项目 |
| [docs/PARITY.md](docs/PARITY.md) | 和 bmad-loop 的设计差异与取舍 |
| [docs/DETAIL.md](docs/DETAIL.md) | 工具、loop、看板怎么工作，全部配置项，已知限制 |
| [docs/SCOPE.md](docs/SCOPE.md) | 做什么、不做什么，升级注意事项 |
| [docs/VERIFICATION.md](docs/VERIFICATION.md) | 实际跑过什么，还没跑过什么 |
| [CHANGELOG.md](CHANGELOG.md) | 版本变化 |

## 目录

```
index.js            DSH 工具、配置、路由注册
client.js           侧栏看板
lib/                项目登记、脚手架、loop、看板服务、会话、自带 skill
skills/             自带的 26 个 BMAD skill（7.1.0，MIT）
docs/               文档
scripts/            集成和端到端测试（只在仓库里）
```

## 许可

MIT。自带的 BMAD skill 同为 MIT，© BMad Code, LLC，见 `THIRD-PARTY-NOTICES.md`。
