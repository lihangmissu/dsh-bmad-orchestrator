# 更新日志

## 1.3.1 — 声明的 DSH 版本范围和 README 一致

准备投稿插件市场时对照收录指南发现的。`package.json` 里声明的范围是 `>=0.2.0-rc.1 <0.3.0`，README 写的是 `>=0.2.2-rc.5 <0.3.0`，两边不一致，而且这种写法在两种比较规则下结果不同：

- DSH 和 pnpm 比较时把预发布版本算进去：旧范围会放行 `0.2.0`–`0.2.1`（没验证过）和 `0.3.0-rc.*`（README 说不支持）。
- npm 比较时不算预发布版本：旧范围反而把 `0.2.2-rc.5` 排除在外——这是唯一实际验证过的 DSH 版本。

现在声明为 `>=0.2.2-rc.5 <0.3.0-0`：下限就是验证过的那个预发布版本，上限带 `-0`，两种规则下都是「`0.2.2-rc.5` 起、`0.3.0` 之前（不含它的预发布）」。

- **行为变化：** 比 `0.2.2-rc.5` 更早的 DSH 现在会被宿主提示版本不满足；此前能装上，但没有验证过能用。
- 新增一个打包测试：`package.json` 的范围必须和 README 写的一致。261 个单元测试。
- 没有运行时代码改动。

## 1.3.0 — 模式说了算：bmad 模式的项目不会自己跑 loop

真实窗口里的一次测试：项目是默认的 `bmad` 模式，Sofia 拆完 ticket，agent 没问就调了 `bmad_loop_start`，三张 ticket 直接无人值守地开跑。原因是模式只是一个标签——`bmad_loop_start` 从不看它，启动后还把它改写成 `loop`。

- **`bmad` 模式的项目启动 loop 前要你同意。** 第一次 `bmad_loop_start` 会弹一张「BMAD 无人值守」确认卡，列出还没做完的 ticket（标出哪些要你批准、哪些要人来做）。点「同意，无人值守地跑」才开跑，项目转成 `loop` 模式，以后不再问；点「先停在这里」项目保持 `bmad` 模式，卡片上写的话会原样交给 agent。卡片没人回答就收起，回来说「跑吧」会重新弹。
- **`bmad` 模式写明「每一步等用户」。** 加上确认卡之后再测，agent 没有启动 loop，但拆完 ticket 没等用户就开工，并把整张 ticket 交给一个 subagent 去跑 `bmad-build`；subagent 问不到用户，以「委托方已授权」为由跳过了 plan 审批——看起来还是无人值守。此前的说法只有一句「讲给用户，再用 `bmad-build` 一张张做」，它照字面做到了。现在每个提到模式的地方都是同一段话：拆完 ticket 停下，等用户说开始；在当前会话里用 `bmad-build` 做，plan 给用户批准后再实现，做完等用户说下一张；不要把整张 ticket 交给 subagent。新项目的 `AGENTS.md` 也按模式写了两种做法。这一条靠提示词约束，不是强制（有人在场的构建不经过插件的工具）。
- **拿到同意之前什么都不动。** 不认领 run，不提交规划产物，不改模式。同意在项目锁之外问，卡片等多久都不挡别的会话。
- **能弹卡片时只认卡片。** 新参数 `approveLoop` 只在弹不了卡片的环境里起作用（没有提问服务）；在 DSH 窗口里就算 agent 自己传了它，卡片照样弹，所以一定是人点的。
- **模式只在两处写入**：建项目 / 接入时，和你同意的时候（任务登记里记下 `loopConsent`：时间，以及是卡片还是参数）。loop 启动不再顺手把模式改成 `loop`。
- **`loop` 模式照旧**：建项目时说了用 loop，规划完直接开跑，不问。已经有 run 在跑的项目、看板上没有没做完 ticket 的项目也不问。
- `bmad_task_init`、`bmad_task_adopt`、`bmad_task_get` 的回复只给出当前模式的下一步：`bmad` 模式是「把 ticket 讲给用户，用 `bmad-build` 一张张做」，不再把 `bmad_loop_start` 当成默认的下一步。
- **行为变化：** 以前没说模式也会直接跑 loop，现在会多一张确认卡（每个项目一次）。不想被问，建项目时就说「用 loop 模式」。1.3.0 之前跑过 loop 的项目已经是 `loop` 模式，不受影响。
- 260 个单元测试（新增五个），`scripts/e2e-recovery.mjs` 29 个场景（新增两个）。去掉这道确认，新场景失败。

## 1.2.0 — 自带的 BMAD 升到 7.1.0

- **`skills/` 换成上游 BMAD-METHOD v7.1.0**（26 个 skill，原样复制，和 7.0.0 时一样没有本地改动）。7.1.0 主要是配置层的变化：`_bmad/` 统一放在项目里（去掉了 `~/.bmad/`）、支持 git worktree、多仓库共享工作区、跨 skill 的规则文件 `_bmad/custom/rules.toml`、模块默认值自动写进 `_bmad/config.toml`。ticket 树、`tickets.py` 的命令和输出、`bmad-build-auto` 的流程、无人值守指南都没变，loop 的行为不用改。
- **新建的项目不继承上层的 BMAD 工作区。** 7.1 起，上层目录里只要有 `_bmad/`（或仓库设了 `git config bmad.workspace`），仓库就会继承它的配置，setup 也不再给仓库写自己的 `output_folder`——ticket 会写到上层目录，在项目的 git 仓库之外。插件建的项目是「一个任务一个仓库」，所以在 setup 之前写好 `_bmad/custom/config.toml`（`[core] standalone = true`，BMAD 自己提供的开关）。
- **继承了工作区的仓库会被明确拦下。** 接入的仓库要不要共用工作区由用户决定，插件不替他改：`core.output_folder` 或 `core.active_initiative` 来自上层时，`bmad_task_adopt` 拒绝接入（刚装的 `_bmad/` 删掉，仓库保持原样），`bmad_loop_start` 在认领 run 之前拒绝，都说明原因和解法。不拦的话，得到的是一句看不懂的「active initiative folder not found」，指向仓库外的目录。
- **已有项目：** 7.0.0 装的 `_bmad/` 配 7.1.0 的 skill 可以直接跑（渲染协议版本没变，实测过）。插件不会自己去重装已有项目的 `_bmad/`；想把里面的脚本也升到 7.1.0，在项目里跑一次 `bmad setup`（`bmad` skill 发现脚本旧了会主动提）。1.2.0 之前建的项目没有 `standalone` 这一行，只有上层目录真的出现 `_bmad/` 时才会被拦下，按提示加上即可。
- `bmad_task_init` 返回的 `bmadInstalled` 现在按 setup 是否成功算，不再看 `_bmad/` 目录在不在。
- 255 个单元测试（新增两个），`scripts/e2e-recovery.mjs` 27 个场景（新增一个）。去掉 `standalone` 或去掉拦截，新测试都会失败。

## 1.1.1 — 开工顺序按 BMAD 的无人值守指南

拿 README 和 `docs/` 逐条对照 BMAD v7 自带的无人值守指南（`bmad-agent-dev`）和 bmad-loop 的 ticket 树指南，找到一处行为不一致和几处文档错误。

- **第一张可开工的 ticket 决定下一步。** BMAD 的规定是取 `ready_to_start` 的第一张，是 `hitl` 就跳过并说明，是 `plan_checkpoint` 就等人批准。此前 loop 会绕过排在最前面、细化过的 `plan_checkpoint` ticket，先做后面不需要批准的（0.x 时为了避免队头阻塞加的）。现在 run 停在这张 ticket 上等 `approvePlan`，不先做后面的。
- **跳过 `hitl` ticket 时会说。** 后面还有能做的 ticket 时仍然跳过它，但回复里写明跳过了哪张、它在等人处理，journal 事件带 `skippedHitl`；此前是不声不响地跳过。只剩 `hitl` ticket 时 run 照旧停下等人。
- **行为变化：** ticket 树里排在前面的 ticket 标了 `plan_checkpoint` 且已细化时，loop 现在会先停下来等你批准，批准后再继续；想让后面的 ticket 先做，就调整 ticket 的顺序。
- **文档更正：** `docs/PARITY.md` 两处出处写成了 `bmad-agent-po`，实际是 `bmad-agent-dev` 的无人值守指南，并补上「挑哪一张」一行；`docs/DETAIL.md` 的流程图补上取第一张的规则和「到达 `maxTickets` 时 `done_checkpoint` 不停」，开头那段不再说「执行者选错了」；`docs/VERIFICATION.md` 的测试数量前后不一致（252 和 236），并补记 2026-12-01 第二轮真实运行里已经看到的内容；README 写明 `bmad-build-auto` 是给编排器用的、有人在场时建议 `bmad-build`，Node 版本写成 20.3；`docs/USAGE.md` 里的「票」统一成 ticket。
- 253 个单元测试，`scripts/e2e-recovery.mjs` 26 个场景（新增两个：`plan_checkpoint` 排在最前面、`hitl` 排在最前面），旧的挑选规则下新场景失败。

## 1.1.0 — 让 BMAD 按自己的规则跑

1.0 的真实 run 提交了两张 ticket，都没有经过 BMAD 的独立评审（`lenses_ran: []`）：宿主的 subagent 深度是 1；worker prompt 让 worker 自己评审、无论结果如何都写 `status: built`、并且不要提交。这几条每一条都推翻了 `bmad-build-auto` 的一条规则。

- **评审深度预检。** 在 `worker: subagent` 下，`bmad_loop_start` 通过 `ctx.get('subagents').resolveMaxDepth()` 读取宿主深度，低于 2 就拒绝启动，并指出要改的设置（或改用 `worker: self`，它只需要深度 1）。没有 subagent 服务时跳过这项检查。
- **worker prompt 以 skill 为准。** 现在它要求 worker 按 `bmad-build-auto` 走完实现、评审 lens 和 Finalize，skill HALT 时就停下，并且永远不改 plan 的 `status`。自评审的兜底、强制写 `status: built` 和「不要提交」都已删除；渲染失败时如实报告，不再绕开 skill 自行构建。
- **每张 ticket 一个提交，由 skill 的提交折叠而成。** `commitTicket` 把 ticket 基线以来的所有提交连同未提交的尾部改动折叠成一个提交，正文保留 skill 的提交标题，并加上 `Bmad-Ticket` / `Bmad-Plan`。HEAD 不再是基线的后代时拒绝提交。此前，worker 遵循 skill 自己提交后，这张 ticket 就没有带 trailer 的提交。
- **checkpoint 用真正的 YAML 解析器读 plan**（`lib/plan_fields.py`，通过 `uv` 使用 PyYAML）：`status`、`review`、`lenses_ran`、`followup_review_recommended`、`deferred`、`blocked_reason`、`warnings`。
- **拒绝自评审。** 一个 `built`/`done` 的 plan，如果评审路径不是 `none` 且 `lenses_ran` 为空，checkpoint 判定失败——这正是 1.0 那次 run 的形态。
- **跟进评审，与 bmad-loop 一致。** plan 写着 `followup_review_recommended: true` 时，checkpoint 把同一条 `ticket <ref>` 派给一个新的 subagent（bmad-build-auto 会把已 built 的 plan 路由到一轮全新的评审），最多 `maxReviewCycles` 次（默认 2），之后带警告落地。`review` 现在取值 `auto`（默认）/ `always` / `off`。
- **延期发现进入台账。** plan 的 `deferred:` 条目按 bmad-build 的格式追加到 `_bmad-output/<initiative>/deferred-work.md`，随 ticket 提交一起提交；重复条目跳过。
- **重试从 skill 能续上的地方开始。** 重新派发前，残留改动先作为 WIP 提交（工作区不干净时 bmad-build-auto 会 HALT），`built` 的 plan 重新置为 `in-progress`，worker prompt 带上失败原因。这些 WIP 提交会折叠进 ticket 提交，且不写进其正文。
- **run 绑定到它的 initiative。** run 中途切换 `active_initiative` 会让 checkpoint 暂停，并且在切回之前禁止恢复。
- **`tickets.py mark` 的结果会从磁盘上的 plan 读回**；不一致即报错。
- **端到端落实 BMAD 的无人值守指南。** 未细化的 `plan_checkpoint` ticket 先跑一段规划（`ticket <ref> Halt after planning.`），停在 `ready-for-dev`，等待 `approvePlan`；如果这一段越过 halt 继续构建，会在任何提交之前暂停。`done_checkpoint` ticket 落地后等待 `approveDone: true`，除非它是本次 run 的最后一张。无法解析出 ticket 的 run（`bmad-build-auto-result-*.md`，没有 plan）会被报告，不重试。`blocked` plan 的提示按原因给出：意图问题交给 `bmad-agent-po`，评审无法收敛的交给有人值守的 `bmad-build`，保存了 `.patch` 的会写明文件名，重试方式是 `tickets.py mark <ref> <status>`。
- **一句「完成项目 X」就够了。** loop 工具会说明如何按名称找到任务，并要求逐条执行返回的指示，直到 run 结束；每份暂停或等待中的 run 摘要都要求模型把原因转告用户，而不是绕过去。文档写明 `approvePlan` / `approveDone` 标志只能由用户给出，模型绝不自行批准。常驻 system prompt 仍只是一段简短的使用时机说明。
- **每类读者一种语言。** system prompt 段落现在和 DSH 自己的段落、工具描述一样用英文；工具结果和 worker prompt 仍用中文，其中的 BMAD 名词一律写 `ticket` / `plan` / `subagent`（不再在 票 / 计划 / 子 agent 之间来回换）。规则写在 `docs/DETAIL.md#prompt-language`。
- **gate 通过卡片询问。** loop 工具停在 plan gate 或 done gate 时，会在返回前通过 DSH 的 `userQuestions` 服务询问用户：桌面端显示一张审批卡片（plan 评审，正文是 story 或 plan），并标记会话行；飞书插件把同一请求转成飞书卡片。批准与传 `approve*` 参数走同一路径，直接继续；暂缓或输入备注会让 run 保持暂停，并把备注交给模型。没有应答方、调用被中止或宿主重启时，仍按原来的文字 gate 处理，说「继续跑」会再问一次。HITL ticket 和 epic 边界不弹卡片：HITL ticket 需要人去做事，关闭 epic 则是和 Sofia 的一次对话。
- **epic 边界按 BMAD 和 bmad-loop 的定义运行。** epic 的最后一张 ticket 落地后，run 要求在 subagent 中执行 `bmad-retrospective -H <epic>`，单独提交 retrospective（`chore(retro): <epic> retrospective`，带 `Bmad-Epic` trailer），然后等待用户通过 `bmad-agent-po` 关闭 epic：Sofia 对照 epic 的 Requirements 和 Done when 做关闭检查，用户确认，她把 epic 文件设为 `done`（或 `dropped`）并提交。只有这个状态能放行 run，同一个 `bmad_loop_start` 调用会直接继续下一张 ticket。无论结论如何，插件都不会自己关闭 epic、不改 epic 文件，也不在这里弹自己的卡片；待我处理显示「等你确认完成」和结论，看板把这样的 epic 标为「等你确认关闭」（已关闭的标为「已关闭」/「已放弃」）。此前 `approveEpic`（以及短暂存在过的「结论为接受」）会清掉 gate，而 epic 文件仍处于打开状态，于是用 `after: [epic-…]` 依赖它的 epic 永远无法开始；1.1 的真实 run 还在 retrospective 生成之前就批准了 epic，并且没有提交 retrospective。`approveEpic` 已移除。
- **已细化的 `plan_checkpoint` ticket 按其 story 文件审批**，这是 BMAD 契约的规定；此前 plan 卡片显示「没有读到 plan 文件」，因为派发前还不存在 plan。未细化的 ticket 跑完规划段后，卡片显示 plan。
- **run 结束时按 BMAD 契约列出的内容交回：** 每张已落地的 ticket 及其提交、评审深度、延期项和 plan `warnings`（`oversized`、`multiple-goals`，现在从 plan 读取），每张仍未完成的 ticket 及原因，以及等待用户关闭的 epic。done-checkpoint 卡片也显示延期项和警告。
- **脚手架生成的 `AGENTS.md` 遵循 BMAD 的流程：** 用 `bmad-agent-po` 规划（需要时先找 PM / 架构师），用 `bmad-build` 或 `bmad-build-auto` 构建（它们会评审自己的产出），每个 epic 先跑回顾，再由 Sofia 关闭。它原来要求每次构建后再跑一轮 `bmad-code-review`，BMAD 的评审指南把这称为重复构建阶段的评审。
- **面板告诉你哪些事需要你。** 面板顶部是一个跨项目的「待我处理」列表：每个等待中的 gate、暂停的 run 或停滞的 run（标记为运行中、已知会话空闲、其下没有 subagent 在跑、15 分钟没有事件）都用文字说明，附上推进它的步骤和一个打开会话按钮。选中的项目在顶部重复自己的条目，列出其会话下的 subagent（来自宿主的 `subagents.listDescendants`），标出当前 ticket 对应的那个，并且任何一个都可以在主区域打开。run 状态用文字显示，不再显示 `awaiting-operator`。设计和剩余阶段：`docs/PANEL_V3.md`。
- **`Bmad-Plan` 在 Windows 上也使用正斜杠。**
- **已移除：** 插件自己的评审产物（`docs/reviews/<ref>-review.md`、checkpoint 参数 `reviewFile`、`lib/review.js`）。v7 的评审记录在 plan 里；这份产物只是它的第二份、更弱的副本。
- **行为变化：** 宿主深度仍为 1 时，loop 不再启动，直到调高深度或设置 `worker: self`；`review` 设置现在默认 `auto`（原为 `off`），因此没有 lens 的 built plan 不再落地，除非其评审路径是 `none` 或设置了 `review: off`；`review: required` 按 `always` 解读。升级 1.0 项目：见 `docs/SCOPE.md` 的「升级注意事项」。
- **`bmad_task_finish` 保留已写好的结果，并提交 `TASK.md`。** 在 1.1 的实际 run 中，它用一行摘要替换了 agent 完整的总结，且没有提交 TASK.md，于是 agent 用一个编造的作者身份多做了两次提交来恢复它。现在摘要只在结果仍是脚手架占位内容时才填入，工具以 BMAD Orchestrator 的身份单独提交 `TASK.md`。
- **ticket 摘要里的提交 id 指向 ticket 提交。** worker 会引用自己做的提交；checkpoint 把它们折叠成一个，所以在两次实际 run 中，记录下来的摘要提到的提交都已不在分支上。`commitTicket` 现在返回它折叠掉的 id，checkpoint 把它们改写为 ticket 提交（要求模型不要引用 id 并不管用）。
- **审批卡片不再比它的工具活得久。** 在 gate 卡片的实际 run 中，`bmad_loop_start`（声明为 `timeoutMs: 120_000`）在卡片等待期间超时，模型又用自己的问题问了一遍。`bmad_loop_start` 现在和 checkpoint 一样有 15 分钟，卡片在工具超时前一分钟关闭；随后工具返回文字 gate，并告诉模型等待「继续跑」，不要换个方式再问。
- **run 结束时会提示关闭任务。** run 把任务标记为完成，但没有任何提示让模型调用 `bmad_task_finish`，于是 TASK.md 停在 `created`，结果为空。现在每条「run 已完成」回复都以这一步结尾。
- **进度显示为「已完成 2 张 ticket（本轮上限 5）」**，不再是「2/5 个 ticket 完成」——模型会把后者理解为总共五张 ticket。
- **新项目按规模评审 ticket。** BMAD 发布的 `bmad-build-auto` 默认 `review = "quick"`，所以在 1.1 的实际 run 中每张 ticket 只得到一个 quick lens，那 13 个问题是 epic 回顾才发现的。新项目现在会得到 `_bmad/custom/bmad-build-auto.toml`，其中 `review = "auto"`：`oneshot` 改动（大约 100 行以内）仍用 quick lens，`full` 改动用四个 thorough lens。已有的覆盖文件不动；要固定为 `quick`、`thorough` 或 `none`，自行编辑它。
- **1.1.0 的 BMAD 代码评审修复：**
  - 同一次调用中先后出现的审批卡片（一张 done 卡片，接着下一张 ticket 的 plan 卡片）共用该调用的截止时间，不再各自重新获得 15 分钟。
  - epic 最后一张 ticket 上的 `done_checkpoint` 在 epic 边界之前检查，与 bmad-loop 一致；批准后再进入 epic 边界。
  - retrospective 路径取自 epic 所在文件夹（`find` → `epic_file`），按 `bmad-retrospective` 的写法以文件夹命名，并保存在 run 上。epic 不在树中，或 git 无法确认关闭时，run 带着原因等待，不再继续往下走。
  - 恢复一张已用完尝试次数的 ticket 时，和任何重试一样开始新一轮：残留改动作为 WIP 提交，`built` 的 plan 重新置位。worker 简报只陈述实际发生过的步骤。
  - 仓库已往前推进后再批准 plan，会为 ticket 重新设定基线，这样 plan 等待期间用户自己做的提交不会被压进 ticket 的提交。
  - 待我处理不再在 subagent 仍在构建时或会话状态未知时把 run 报告为停滞。
  - plan frontmatter 只从 frontmatter 块中读取，并接受行尾的 `# comment`；以 `|` 块写的 `blocked_reason` 会完整读出。
  - 延期工作台账会跳过同一 plan 内重复的发现；台账写不进去时报告出来，而不是让 checkpoint 失败。
  - 交回内容会写明每张被搁置的 ticket 的失败尝试保存在哪里。
  - 本版本之前建立的项目，会在下一次 `bmad_loop_start` 时获得 `bmad-build-auto` 覆盖文件（`_bmad/custom/` 受 git 跟踪时单独提交）；已有文件不动。
  - 进度文本中不再出现 "x/y"，中文文本中 `ticket` 两侧保留空格。
- **`npm run test:all`** 跑语法检查、单元、集成和 e2e 测试套件；它是发版前的 gate。e2e 套件在一次性项目中用真实的 `tickets.py` 测试插件，不对用户项目做任何要求。
- **接入已有仓库。** 新工具 `bmad_task_adopt` 把用户已有的 git 仓库原地接进来：用 BMAD 自己的 setup 装好 `_bmad/` 并只提交它，不复制、不移动，也不写 `TASK.md` / `README.md` / `AGENTS.md` / `.gitignore`，用户未提交的改动和忽略规则原样保留。setup 每次都跑，由 BMAD 自己判断新装、补齐（不完整或 v6 的 `_bmad/`）还是已是最新，`custom/` 不动；调用按 BMAD 的协议先问还有哪些配置问题，只回答这些（对已装好的仓库再传答案，BMAD 会拒绝）。提交是一个整体：钩子或签名失败时撤销暂存，原来没有 `_bmad/` 就删掉装了一半的；被忽略时说出是哪个文件哪条规则。提交作者用仓库自己的身份加 `(BMAD)`。不是 git 仓库、是仓库里的子目录、还没有提交、和已有项目嵌套、正在 merge/rebase、HEAD 游离、缺 uv/git 时拒绝并说明原因，什么都不改；同一个仓库同时接入两次也只登记一次。列表里标出「接入的仓库」。接入后按 BMAD 的方式引导：先 `bmad-project-context` 了解仓库约定，再交给 Sofia 拆 ticket，小改直接 `bmad-build`。收尾不碰仓库里的 `TASK.md`，worker 改读仓库的 `AGENTS.md`。
- **换个会话接着做。** system prompt 要求用户提到已有项目时先用 `bmad_task_list` 找到它，不再新建；列表显示看板上的项目名，`bmad_task_get` 给出进度、run 状态和下一步。一个 run 只有一个驱动者，记在 `run.json` 的 `owner` 里，start / checkpoint / stop 都在项目锁里读盘上的 run 再判断（`lib/lease.js`，看板的「运行中断」用同一条规则）：驱动者或它底下任何 subagent 在跑，别的会话被拒绝；驱动者空闲或已不在 DSH 里，新会话接手，接手后第一次验收它留下的半成品不计入尝试；DSH 给不出会话状态时不自动接手，由用户确认后带 `takeover: true` 接手。被拒绝的会话不会再弹一张同样的审批卡。run 在跑时不再补写 override 文件，以免它被并进正在做的 ticket。
- **不改写已推送的提交。** ticket 落地时，基线以来有任何提交已在远端分支上，就不合并、不 amend，原样保留并在上面加一个带 `Bmad-Ticket` 的提交；失败尝试要回滚时不 reset，run 暂停等人处理。git 答不上来时按已推送处理。接入的仓库不看 `allowDirtyBaseline`，用户自己的改动不会被卷进 ticket 提交。插件的所有提交都用仓库自己的身份加 `(BMAD)`（没配身份时才用 `BMAD Loop` / `BMAD Orchestrator`），git 报错时给出真正的 `fatal:` / `error:` 行，而不是 CRLF 警告。
- **新项目把 `_bmad/` 提交进仓库。** 脚手架的 `.gitignore` 以前整个忽略 `_bmad/`，和 BMAD 的设计（团队配置 `_bmad/custom/config.toml` 要进仓库）以及接入仓库的做法都不一致；现在交给 BMAD 自己的 `.gitignore`，它挡住个人配置 `*.user.toml` 和渲染缓存。setup 的答案文件不再写进项目目录。
- **中文不再变成乱码。** 中文 Windows 上，`lib/plan_fields.py` 被管道调用时按 GBK 输出，插件按 UTF-8 读，plan 里中文的 `deferred:` 条目就以 `�` 写进了 `deferred-work.md` 并被提交（交回报告里也一样）。现在子进程分两类处理，见 `docs/DETAIL.md#encoding`：插件自己的工具（git、uv、BMAD 脚本）在 UTF-8 约定下运行（`PYTHONUTF8=1`、`PYTHONIOENCODING=utf-8`、git `core.quotepath=false`），输出严格按 UTF-8 解码，不合法就拒绝使用、绝不写进文件；用户自己的 verify 命令原样运行在用户的环境里，Windows 上和 Node 的 `shell: true` 一样走 `cmd /d /s /c "…"`（不再经过临时 `.cmd` 文件，中文路径不再被 cmd 按 GBK 误读），输出逐行解码（先 UTF-8，再系统代码页）。两类子进程共用一套约定：不给 stdin，超时结束整棵进程树并等它退出再返回，输出有上限。git 的 UTF-8 约定也覆盖用户自己设了 `i18n.logOutputEncoding` 的情况，因为 `git log` 的标题会写进 ticket 提交说明。同一次评审还修了 verify 的三处老问题：多行命令以前只看最后一行的退出码，现在每行是一条单独的检查；子进程不再拿到一个永不关闭的 stdin（要输入的命令以前会挂到超时）；Windows 上「不是内部或外部命令」按环境故障暂停，不再消耗尝试次数。行为变化：命令不再经过批处理文件，`%%`、`%~dp0` 这类批处理写法不再生效，和在终端里敲命令一致。`lib/scaffold.js` 里重复的子进程封装已删除。已经被写坏的台账可以从 plan 重新生成（plan 文件本身没有坏）。
- **说明文档改成中文**（README、`docs/`、CHANGELOG）；`skills/` 保持 BMAD 上游英文原样，许可证声明保留英文。
- **文档与本次发布一致：** 1.0 → 1.1 升级说明、代码评审发现的限制（approve 标志只靠 prompt 约束、ticket 落地会改写本地未推送的提交、何时跳过深度检查），以及一个验证页面，区分真实 DSH 窗口中看到的内容和只有 e2e 套件覆盖的内容。
- **单个 epic 的项目也有 epic 收尾。** 小项目里 Sofia 常常只建一个 epic，这个 epic 本身就是容器，`tickets.py status` 不列 `epics`，也不报它自己的状态。插件只在 `epics` 列表里找 epic，于是真实 run 做完最后一张 ticket 就直接收尾了：没有回顾，也没等用户关闭 epic。现在这种 epic 的状态从它的 epic 文件读（`find` → `epic_file`），回顾写在 epic 文件夹里，`bmad-retrospective -H` 传的是文件夹路径（按 slug 解析要靠 initiative 的 epic 列表，单个 epic 没有）。达到 ticket 上限的那一张恰好是 epic 的最后一张时，也先走 epic 收尾。
- **第一次开工不再被规划产物挡住。** `bmad-agent-po` 写完 ticket 树不提交，而 run 要求干净的工作树，所以每个新项目第一次 `bmad_loop_start` 都被拒绝，真实 run 里 agent 自己编了一个作者身份去提交。现在未提交的内容只有 `_bmad-output/` 时，开工前由插件提交它（`docs(bmad): planning output`）；还有别的改动就照旧拒绝，并列出是哪些文件。
- **Python 项目的测试能被识别。** 自动校验以前只认仓库根目录下的 `test_*.py`，标准的 `tests/` 布局识别不到，真实 run 的三张 ticket 编排器一次测试都没跑。现在按测试文件自己的写法选命令：import pytest 的用 `python -m pytest -q`，import unittest 的用 `python -m unittest discover`，两者都不是就不猜。开着自动校验却没有可跑的命令时，落地回复和交回报告都会写明「编排器未独立跑测试」。
- **BMAD 看板全面升级。**
  - 修复单 epic 项目的看板状态（已关闭的独立 epic 不再永远显示「等你确认关闭」，epic 计数也不再为 0）；详情页合并为单次 `tickets.py status` 查询并同步进度缓存，避免概览与看板数字打架或滞后；概览统计拆成 5 格，不再把阻塞同时计入进行中；所有时间按本机时区显示，会话状态与 journal 事件名全部中文化，看板文案统一使用 `ticket`。
  - **BMAD 证据与交付直出**：`运行` tab 和 `看板` 展开行直接展示每张已落地 ticket 的 commit、评审路径与 lens、复审轮数、verify 结论（或「编排器未独立跑测试」）、提醒与覆盖需求；原空泛的「文件」tab 升级为**「交付与文件」**，直接只读预览 `TASK.md`、`deferred-work.md` 遗留台账、epic 回顾报告（含结论）和最近 12 条 git 提交。
  - **筛选、状态分列看板与轻操作**：左侧列表支持按全部 / 进行中 / 已完成 / 已归档筛选和关键词搜索，支持手动刷新；看板支持「按 Epic」与经典「按状态分列（Kanban）」切换及「仅未完成」筛选；面板提供带二次确认的「归档 / 取消归档」和「停止 loop」操作（仅限本机回环且校验同源自定义头，从不修改 BMAD 工单文件）。
- **复审与重试保留 ticket 风险级别。** `run.current` 现在记住 ticket 的 `risk`，复审和重试的 worker prompt 不再把原风险印成「未标注」。
- 252 个单元测试、重写后的 `scripts/e2e-loop.mjs` 和 `scripts/e2e-recovery.mjs` 中的 24 个场景，都在真实 `tickets.py` 上通过。

## 1.0.2 — 延期回滚、固定 verify、持久化暂停

- **被延期的 ticket 不再漏进下一个提交。** 在把用尽尝试次数的 ticket 标为 blocked 之前，checkpoint 先保存这次尝试（worker 的提交存到 `attempt-preserve/<ref>-<stamp>`，未提交和未跟踪的改动存到 `refs/attempt-preserve-dirty/<ref>-<stamp>`），并把工作区重置到 ticket 的基线；blocked 标记单独提交。基线本身就不干净时绝不重置——改为暂停 run。此前，失败的文件会被下一张 ticket 的 `git add -A` 吞进去。
- **自动 verify 在 ticket 开始时固定。** 检测到的命令和 `package.json` 的 `scripts.test` 记录在 `run.current.verify` 中；测试脚本被改写或删除的 checkpoint 判定失败。缺失的脚本或 `npm init` 的占位脚本仍可由 ticket 设置。此前，`"test": "echo ok"` 能把失败的 ticket 变成通过。
- **`deferOnExhausted: false` 会把暂停写到磁盘。** 尝试用尽的路径现在把 `paused` 写入 `run.json`，恢复时 ticket 获得新的尝试额度。此前 `run.json` 停在 `running`，`bmad_loop_start` 拒绝恢复。
- **被构建 skill 标为 blocked 的 plan 是一次升级上报，不是一次失败尝试。** `bmad-build-auto` HALT 并把 plan 标为 `blocked`（意图缺口、无法解决的 plan）时，checkpoint 以 skill 给出的 `blocked_reason` 暂停 run，不扣尝试次数，也不回滚任何东西，因此它留给人的问题仍保留在 plan 里。用 `tickets.py mark <ref> ready-for-dev` 重新置位后，`bmad_loop_start` 即可恢复。此前它会被重试然后延期，而延期的回滚把这些问题从树里抹掉了。
- 新增 `scripts/e2e-recovery.mjs`（属于 `npm run test:e2e`），在真实 BMAD 上覆盖以上四项；132 个测试通过。

## 1.0.1 — 恢复时无事可做则关闭，不再暂停

- 当前没有 ticket、也没有剩余 ticket/阻塞项/待细化项的暂停 run，现在会在 `bmad_loop_start` 时标为 `done`（此前它会以「没有可开工的 ticket」暂停，这就是干净的 1.0 run 在 epic gate 之后以暂停结束的原因）。
- `resumeEmptyAction()` 覆盖 done/paused/ticket 三种情况；122 个测试通过；e2e 通过。

## 1.0.0 — 冻结范围

- 功能开发到此为止。`docs/SCOPE.md` 列出已交付的内容和刻意不做的目标（worktree、token 预算、延期台账、T2–T6 存储
  布局、自动派生的评审者）。
- 包含的近期能力：独立评审 gate（`reviewer: independent`）、
  epic 边界 + retrospective 要求、项目级 `tickets.py`、plan
  状态 gate、HITL 停放/解卡、自动 verify、`Bmad-Ticket`/`Bmad-Plan` trailer。

## 0.18.0 — 独立评审 gate 与 epic 边界

- **评审现在是独立的**：worker 被告知*不要*写评审记录。`review: required` 且没有产物时，checkpoint 返回一个现成的 `subagent(...)` 调用，用来启动一个全新上下文的评审者；产物必须带 `verdict: pass`、`reviewer: independent` 和 ticket ref。worker 不能再靠为自己的工作作证来通过 gate。
- **epic 边界**：一张 ticket 完成后，如果它所在 epic 的 ticket 全部是 `done`/`dropped`，而 epic 仍未关闭，run 停放为 `awaiting-operator`（`awaitingKind: epic`）。`bmad_loop_start({ approveEpic: true })` 只有在 `<epic>-retrospective.md` 存在后才放行；否则提示你先跑 `bmad-retrospective`。`epicGate: false` 关闭此功能（e2e 用它端到端跑完一个 epic）。
- `epicNeedsClosure` 的单元测试；121 个测试通过，e2e 通过。

## 0.17.0 — 评审修复

- **优先用项目内的 `tickets.py`**：loop 现在在 `<project>/_bmad/method/scripts/tickets.py` 存在时运行它，否则回退到当前激活的 skills 树，因此固定在其他 BMAD 版本的项目读写的是自己的看板。没有可用 `uv` 的宿主有 `python` 兜底。
- **HITL 是粘性的**：`hitl` 也从 `drift.hitl.entry` 读取（仅入口标志）；存在可自由开工的 ticket 时，就绪列表跳过被 gate 拦住的 ticket（避免队头阻塞）；人完成一张停放的 HITL ticket 后，`bmad_loop_start` 会清除停放状态，不再永远卡死。
- **记录的提交是 amend 之后的那个**：把 plan 折叠进 ticket 提交后，run 记录新的 SHA，而不是 amend 之前那个悬空的。
- **plan gate 有端到端测试**：e2e 先写一个 `status: draft` 的 plan，断言 checkpoint 拒绝它，再构建并继续；`Bmad-Plan` 必须是相对于项目的路径。
- **自动 verify**：顶层有 `*.test.js`、有 `package.json` 但没有测试脚本时，现在选用 `node --test`；Windows 的 9009 算作环境故障。
- 文档：更正 HITL 契约，刷新配置键和计数，合并重复的 changelog 标题。
- 测试：120 个通过；e2e 通过。
# Changelog

## 0.16.0 — plan 状态 gate 与 Bmad-Plan trailer

- **checkpoint 现在拒绝 plan 不是 `built`/`done` 的 ticket。** 它运行 `tickets.py find <ref>`，读取 plan frontmatter，除非设置了 `requirePlanStatus: false`，否则把 `draft`/`ready-for-dev`/缺失的 plan 视为一次失败尝试。这堵上了一个漏洞：此前 `bmad-build-auto` 还没完成 plan，loop 却因为「代码有改动」就接受了。
- **ticket 提交在 `Bmad-Ticket: <ref>` 之外还带 `Bmad-Plan: <path>`。**
- e2e 现在模拟真实的构建结果（在 checkpoint 之前写入 `ticket: N`、`status: built`），仍然通过；一个单元测试覆盖 draft/built/done/missing。
- worker prompt 的兜底路径也要求把 plan 写成 `ticket: <id>`、`status: built`。
- 测试：118 个通过；集成和 e2e 通过。
## 0.15.0 — DSH 上等价于 `bmad-build-auto ticket <ref>` 的做法

DSH 的 skill 工具无法传参，所以 worker 调用不了官方的 ticket 路由，只能退回「读叶子节点然后实现」。worker prompt 现在带上了确切的路由：

```
uv run --no-cache _bmad/scripts/render_skill.py --project-root . --skill <skills>/bmad-build-auto --require-version 2
```

并指示 worker 把渲染出的 workflow（以及它读到的 step 文件）中的每个 `{ticket_args}` 替换为 ticket ref，然后照着执行。渲染失败时，它会明确走兜底路径并记录原因。一个单元测试固定了这份 prompt。

## 0.14.1 — 与上游对齐的修复

- **HITL 从不派发**：`hitl` ticket 会停放，且不能用 `approvePlan` 放行；`approvePlan` 只放行 `plan_checkpoint` ticket。等待中的 run 会记录 `awaitingKind`。
- **ticket 提交带 `Bmad-Ticket: <ref>`**，与 bmad-loop 的 trailer 约定一致；e2e 对此做了断言。
- 上游评审记录：`docs/reviews/2026-11-30-upstream-alignment.md`（背景、BMAD 用法、git、仍有差异之处）。

## 0.14.0 — loop 现在会验证它声称的事

dogfood run 显示 checkpoint 在 `verifyCommands: []` 时也接受 ticket：它比对了 git 状态、读了 worker 的摘要，却从没跑过一个测试。已修复：

- **自动 verify**：未配置 `verifyCommands` 时，checkpoint 检测项目的测试命令（`npm test`、`node --test`、`python -m unittest`）并运行；失败会消耗一次尝试。`autoVerify: false` 关闭此功能。
- **记录证据**：每张完成的 ticket 现在在 `run.json` 和日志中保存 `commit`（SHA）和 `verify`（命令 → 结果），因此 run 记录能回答「这张 ticket 提交了什么、哪些检查通过了」。
- E2E 现在预置一个 `package.json` 测试脚本，并断言自动 verify 条目和提交 SHA 已被记录。
- 测试：116 个通过；集成和 e2e 通过。

## 0.13.3 — dogfood 发现的问题

- **worker prompt 处理深度为 0 的 subagent**：如果 worker 无法派生自己的评审者，会被告知先实现再自评审，而不是停下；在 `review: required` 下，它还会在 prompt 中拿到确切的 `docs/reviews/<ref>-review.md` 契约（verdict、长度、ref），而不只是写在编排者的说明里。
- **ticket 提交吸收看板生成的文件**：`tickets.py mark` 之后，`git commit --amend` 把 `*-plan.md` 之类的文件折叠进 ticket 提交，因此跑完的 run 会留下干净的工作区（e2e 有断言；dogfood 项目遗留的 plan 已折叠进去）。
- 测试：112 个通过；集成和 e2e 通过。

## 0.13.2 — 全面评审发现的正确性修复

- **锁的归属**：用一个随机 token 标识持有者；释放时只删除自己的锁；持有者 pid 已死或锁存在超过 6 h 时，先把它重命名到一旁再接管，因此两个竞争者不可能同时获胜。
- **校验 run 状态**：`run.json` 解析结果为 `null`/基本类型，或无法解析时，先备份（`*.corrupt-*`）再忽略；临时写入使用 `run.json.<pid>.<uuid>.tmp`。
- **延期/人工 gate**：`defer` 和 `resume-empty` 现在把 `hitl`/`plan_checkpoint` ticket 停放为 `awaiting-operator`，而不是派发它们。
- **环境故障有上限**：`maxEnvPauses`（默认 3）会停止 verify 命令因环境原因一直失败的 run。
- **不抢 ticket**：`pickOutcome` 优先 `ready_to_start`；不属于当前 run 的 `inProgress`/`review` ticket 会作为冲突报告。
- **成功一次后延期列表清零**，因此健康的长 run 不会因零星失败撞上 `maxDeferred`。
- **脚手架原子地占用其目录**；项目超过 40 个时面板显示 `shown / total`；详情缓存会被清理。
- 测试：111 个通过；集成和 e2e 通过。

## 0.13.1 — 全面评审修复

- **评审产物不算工作**：只改了 `docs/reviews/**` 的工作区不再通过证据检查。
- **verdict 必须是 `pass`**：`verdict: changes`/`fail`/其他任何值都是 checkpoint 失败，而不是接受。
- **只有 `bmad_loop_start` 能放行人工 gate**：checkpoint 不再接受 `approvePlan`，其提示指向真正可用的入口。
- **`maxTickets` 对非数字安全**：非数字参数回退到配置的上限，而不是把 `NaN` 持久化。
- **有就绪 ticket 的项目拒绝 finish**，不只是有 blocked/待细化 ticket 的项目。
- **轮询失败时面板保留列表**，而不是显示「没有项目」。
- **Host 守卫除了 `Host` 还检查 socket 地址**（包括 IPv6 字面量）。
- 测试：109 个通过；集成和 e2e 通过。

## 0.13.0 — 真正的评审 gate 和真正的端到端 run

- **评审 gate 现在是机械检查**：`review: required` 不再接受一句话。worker 写 `docs/reviews/<ref>-review.md`，带 `verdict: pass|changes`；checkpoint 校验路径在项目内、文件比 ticket 开始时间新、至少 200 个字符且提到了该 ticket，然后记录它。产物缺失或无效会消耗一次尝试，到 `maxAttempts` 时暂停。
- **端到端 loop 测试**：`scripts/e2e-loop.mjs`（`npm run test:e2e`）通过 `bmad_task_init`（uv + 内置 BMAD）创建一个真实项目，规划两张 ticket，然后驱动 `start → review-refused checkpoint → review-file checkpoint → no-work rejection → second ticket → run done`。它断言两个 ticket 提交、`run.completed` 和尝试次数。测试通过。
- program/容器根节点现在会列出可用的 initiative，而不只是拒绝。
- 为 `@deepseek-ai/dsh-tools` 加了 `peerDependencies`（可选）和 `test:e2e` 脚本。
- 测试：108 个通过；集成和 e2e 通过。

## 0.12.0 — 生产加固

- **两种模式，明确区分**：`bmad`（交互式，常规 BMAD v7 规划/构建）和 `loop`（无人值守）共享同一个项目、面板和注册表；README 现在说明该选哪个。
- **容器根节点不是空的**：`tickets.py next` 返回 `program`/多 initiative 父节点时，会给出可操作的提示并拒绝，而不是把项目当作完成关闭。
- **人工 gate**：标为 `hitl` 或 `plan_checkpoint` 的 ticket 会让 run 暂停为 `awaiting-operator`；`bmad_loop_start`/`bmad_loop_checkpoint` 接受 `approvePlan: true` 以继续。面板显示等待确认。
- **跨进程锁**：`acquireProject` 现在还会在 run 状态目录下加一个锁文件（pid + 时间戳，6 h 过期回收），因此两个 DSH 进程不能同时提交同一个项目。
- **API 只接受回环地址**：两个面板路由都拒绝非回环的 `Host` 头（403），加固只读的 HTTP 接口。
- 测试：105 个通过；集成通过。

## 0.11.0 — 来自 bmad-loop 的规模化功能

- **平台期延期（`deferOnExhausted`，默认开启）**：达到 `maxAttempts` 后，ticket 通过 `tickets.py` 标为 `blocked`，记入 `run.deferred`，尝试计数清零，run 继续下一张 ticket。`maxDeferred`（默认 5）在连续多张 ticket 失败时暂停（系统性故障）。面板显示 `跳过 N`。
- **评审 gate（`review: required`）**：没有 `review` 参数时 checkpoint 拒绝提交，每次缺失消耗一次尝试，到 `maxAttempts` 后暂停，而不是无限循环。
- **暂停的 run 保留历史**：没有 `current` 的暂停 run（只剩 blocked、只剩待细化）恢复时会挑选下一张 ticket，而不是被新 run 覆盖。
- **ticket 上限会检查剩余工作**：达到 `maxTickets` 时，如果还有 blocked/待细化/更多就绪的工作就暂停；只有树真正为空才把项目当作完成关闭。
- **stop 会获取项目锁**；finish 拒绝已归档/blocked/待细化的项目；archive 记录 `previousStatus`，`bmad_task_unarchive` 恢复它。
- **init 先预检 `uv` 和 `git`**，再创建任何东西；脚手架写入真正的 `.gitignore`（`_bmad/`、env 文件、缓存）。
- 测试：101 个通过；集成通过；新测试覆盖延期报告、finish/archive 守卫、预置的 `.gitignore` 和可发布的清单。

## 0.10.1 — marketplace 评审修复

- **包可以发布**：去掉 `"private": true`；加上 `license`、`engines`，并把 `skills/` 加入 `files`（否则内置的树不会随包发布）。
- **许可**：加入 `LICENSE`（MIT）和 `THIRD-PARTY-NOTICES.md`，内含上游 BMAD-METHOD 的 MIT 文本和商标说明。
- **包里没有个人路径**：`cordis.patch.yml` 不再硬编码 `D:\workspace\dsh-projects`；本 profile 通过自己的 patch 保留这个根目录。
- **块标量 frontmatter**：`description: >-` 能正确折叠（虽然下面两个非上游 skill 已移除，这项仍保留）。
- **只发布上游 skill**：移除了 `bmad-drama`（依赖未内置的 short-drama 套件和一个硬编码的工作台路径）和 `bmad-remote-task`（DSH 本地指南）；26 个上游 BMAD skill，每个都带 `bmod.toml`。
- **blocked 的工作不算「完成」**：只剩 blocked ticket 时，run 带着 blocked 的 ref 暂停，而不是把项目当作已完成关闭。
- **`tickets.py mark` 失败会消耗失败额度**并暂停，而不是无限重试。
- **stop、finish 和 archive 不再撒谎**：停止的 run 记录状态 `stopped`（而非 `blocked`）；loop 运行中时 finish/archive 拒绝执行。
- **finish 改写摘要时，`TASK.md` 保留 `## 结果` 之后的各节。**
- **打开会话报告宿主返回的结果**（`false` 触发复制兜底）。
- 测试：95 个通过；新断言覆盖 blocked 挑选、块标量、精确的内置数量和每个 skill 的 `resourceBase`。

## 0.10.0 — BMAD v7 内置进插件

- **`skills/` 中附带 26 个 BMAD v7 skill**（2.4 MB，MIT，复制自 `bmad-code-org/BMAD-METHOD`）。它们通过 DSH skill 注册表（`ctx.skills.registerProvider`）以 `bmad-bundled` 身份、内置优先级 600 提供，每个都有自己的 `resourceBase`，所以 `{skill-root}` 引用和 `scripts/` 都能用。
- **不需要安装到 `~/.agents/skills`。** `bmadSkillPath` 默认指向内置的 `skills/bmad`；已用它搭建一个项目验证——`_bmad/` 安装成功，`_bmad/method/scripts/tickets.py` 存在。
- frontmatter 解析器（带引号的值、`disable-model-invocation`、`user-invocable`）以及 provider 目录/加载测试；共 95 个测试。
- 如果用户在 `~/.agents/skills` 里也有副本，文件系统 provider（优先级 500）在重名时胜出；要只依赖内置版本，就删掉它们。

## 0.9.0 — 项目名称与 BMAD 形态的看板

- **项目显示自己的名称。** `bmad_task_init` 接受 `name`；已有任务回退到去掉 `YYYYMMDD-` 前缀的目录名（`20261129-bmad-skill-check` → `bmad-skill-check`），原先从简述派生的标题作为副标题。新增 `bmad_task_rename` 工具，用于重命名项目。旧行为是从聊天简述派生面板标题，所以它读起来像会话标题。
- **看板遵循 BMAD v7 的词汇。** ticket 标签现在反映 `status`（`draft`、`ready-for-dev`、`in-progress`、`in-review`、`built`、`done`、`blocked`、`dropped`），而不是更粗的 `state`；`HITL` ticket 有标记；展开的行保留依赖和阻塞原因。
- **看板以 initiative 开头**：容器类型 + 文件夹、总体进度条、进行中/评审中/完成/blocked/待细化/空 epic 的计数，然后是一条取自 `tickets.py status.ready_entries` 的「下一张可开工（ready_to_start）」条带。
- **epic 卡片**带有自己的进度条、待细化和 blocked 徽标。
- 宿主详情现在返回容器元数据、就绪条目、未细化的 epic，以及每张 ticket 的 `hitl`/`estimate`/`covers`/`blocks`。
- 测试 90 个；集成测试断言看板的 initiative 元数据。

## 0.8.0 — 一个 BMAD 插件

- **内置看板标签页。** 面板现在按 epic 分组 ticket（`1 epic-sum-cli · 2/3`），显示每个 epic 的待细化/blocked 状态，并汇总缺口：blocked ticket、未细化的 ticket/epic、空 epic。日常使用中它取代了第三方 sprint 看板。
- 详情返回 `board`（含 ticket/计数的 epic、缺口、总计）；纯函数 `buildBoard()` 位于 `lib/board.js`，有 5 个测试。
- 集成测试对照真实 BMAD 项目断言看板结构。
- 共 88 个测试。

## 0.7.1 — 面板打开很快

- **从读取路径中去掉 `uv run --no-cache`**（`tickets.py status` 和进度探测）。每次面板轮询都会丢掉 uv 的缓存；同一调用现在耗时约 0.3 s，原来约 2 s。
- **环境探测不再阻塞宿主。** `spawnSync` ×3（每次最多 15 s，跑在事件循环上）换成并行的异步探测（上限 2 s），插件 apply 时在后台预热。实测 62 ms；第一次面板响应不再等待它们。
- **项目摘要以 4 路并发生成**，不再逐个处理。六个项目：冷启动 761 ms（原来约 5.5 s）。
- 集成仍然通过；测试 83 个。

## 0.7.0 — 历史会话

- **旧项目可以再次打开它们的会话。** 0.6 之前创建的任务没有 `sessionId`；详情路由现在按 `workingDirectory` 在 DSH 的会话投影缓存（`<DSH_HOME>/storages/session_projcache/sessions/<id>.json`）中匹配，优先选最新的未归档会话。面板标记为 `会话 … · 历史`。
- **没匹配上？自己选。** 详情返回项目目录及其工作区根目录下最多 8 个候选会话；面板渲染一个「选择历史会话」下拉框，而不是一个无效按钮。
- 排除 subagent 会话；已归档会话只作为兜底，并会被标注。
- 6 个新测试（`test/sessions.test.js`）：索引过滤、最新匹配、仅归档兜底、目录不匹配、候选排序。共 83 个。

## 0.6.5 — 评审要求补的测试

- **服务端测试**（`test/server.test.js`，8 个）：ticket 领域错误会显示出来，而不是空看板；行规范化；无会话/活跃会话探测；未知 id 和 `constructor` 返回 404；TTL 内的两次轮询共享一次读取；日志上限 20 条；JSON `null` 的 run 文件不会弄坏详情。
- **工具层测试**（`test/tools.test.js`，6 个）：把插件复制到一个 `@deepseek-ai/dsh-tools` 桩旁边，用假 context 驱动 `apply()`，真实调用各 handler——注册、list、stop（已暂停和已结束）、archive，以及 finish 写 `TASK.md`。
- 客户端测试（3 个）：`uiWorkspace` 注入、服务缺失、带 blocked/待细化/未知状态的 ticket 分组。
- 共 77 个单元/契约测试；集成仍然通过。

## 0.6.4 — 对面板 v2 的 BMAD 评审

三个 lens（adversarial / edge-case / verification-gap）评审了面板。已修复：

- **缓存算术**：详情 TTL（4 s）比 5 s 的轮询间隔短，所以每次轮询都未命中。详情缓存 15 s，ticket 缓存 10 s，缓存键包含 `updatedAt`，状态变化会使其失效。
- **领域错误变成了空看板**：`readTickets` 忽略了 `tickets.py` 的 JSON `error`；现在会报告它（本地化），而不是显示「还没有 ticket」。
- **一次轮询失败就清空面板**：概览/详情出错时保留上一次正常的数据并显示横幅；详情 404 时停止轮询，并说明项目已不存在。
- **切换时显示了错误项目的详情**：面板以项目 id 为键，过期或不匹配的响应会被丢弃，每次轮询都会中止上一次（序号守卫）。
- **打开会话报告了并不存在的成功**：现在要求 `openSession === true`，否则复制会话 id 并如实说明；剪贴板结果会被 await，反馈如实。
- **blocked/待细化 ticket 看不见**：`tickets.py` 把状态 `blocked` 映射为 state `in-progress`；现在分组会把 blocked 和未细化的 ticket 分开，KPI 统计 `status === 'blocked'`。
- **`?id=constructor` 返回 500**：`getTask`/`patchTask` 改用 `Object.hasOwn`。
- **`summarizeLoop` 遇到 JSON `null` 的 run 文件会抛异常**。
- **第一次 checkpoint 后会话链接就过期了**：现在每次 checkpoint 状态转换都会记录 `sessionId`。
- 63 个单元/契约测试（新增 3 个：uiWorkspace 注入、注入缺失、ticket 分组）。

## 0.6.3 — 面板评审修复

- **「打开会话」一直悄无声息地什么都没做。** 客户端直接读取 `ctx.uiWorkspace`，而没有注入时客户端 context 会拒绝这种读取；现在通过 `ctx.inject(['uiWorkspace'])` 获取该服务，并回退到复制会话 id。
- **详情轮询可能显示错误的项目。** 改为每次选择对应一个可中止的 effect，因此项目 A 的慢响应不会覆盖项目 B。
- **详情路由每 5 s 轮询一次就派生两次 `uv` 读取。** 进度和 ticket 被缓存并并行获取，整个详情响应缓存 4 s。
- **「已阻塞」永远是 0。** 它读的是不存在的 `progress.problem`；现在统计处于 `blocked` 状态的 ticket。
- 详情加载失败时现在提供重试按钮。

## 0.6.2

- 会话状态探测改为通过 `ctx.inject(['agents'])` 注入，不再在路由处理函数里读取 `ctx.agents`——没有注入时 Cordis 会拒绝这种读取。没有记录会话的项目保持 `unknown`。

## 0.6.1

- 会话状态现在通过宿主的 agent 注册表（`ctx.agents` 或 `ctx.get('agents')`）解析，注册表不可用时保持 `unknown`，而不是 `offline`。
- 面板不认识其状态（例如 `planned`）的 ticket 归入「其他」组，而不是消失。

## 0.6.0 — 面板 v2

- **主从式面板。** 左栏列出所有项目，健康状况一目了然；右侧显示选中项目的概览、分组的 ticket（点击一行展开）、loop run 及其日志，以及文件元数据。
- **会话关联。** `bmad_task_init` / `bmad_loop_start` 记录调用方的 `sessionId`；面板显示会话状态和一个调用 `uiWorkspace.openSession` 的 **打开会话** 按钮。没有会话时改为复制 id。
- **新的宿主路由** `GET /bmad-hub/api/project?id=`：来自 `tickets.py status` 的 ticket、含尝试次数/失败的 run 摘要、最近 20 条日志、会话状态。
- 概览现在带上 `sessionId` 和 `currentTicket`。
- 集成测试覆盖两个面板路由。

设计说明：`docs/PANEL_V2.md`。

## 0.5.4 — 实际验收发现一次误判通过

- **一次 run 中的第二张及之后的 ticket 可能在没做任何工作的情况下通过。** 它们的快照只记录了 git head，没有记录 porcelain 状态和 dirty 标志，所以任何事先存在的改动——尤其是 `tickets.py mark` 留下的未跟踪 `*-plan.md` 文件——都被当作证据。`nextTicketState` 现在同时记录 head + status + dirty，第一张和之后的 ticket 都使用它。
- 新增一个单元测试，固定「同样的既有改动不算新工作」。

## 0.5.3 — 有选择的加固

只做那些成本低、能消除真实故障模式的修复；其余的记录为已接受。

- 子进程输出按增量解码（`setEncoding`），所以较大的中文内容在管道边界处不再出现 U+FFFD。
- 面板缓存存活 60 s，并合并并发加载，所以 15 s 的轮询不再每次为每个项目派生一轮 `uv run`。
- 注册表重置前，损坏的 `tasks.json` 会先被复制为 `tasks.json.corrupt-<ts>`。
- 从 `bmad_loop_start` 移除了 `epic` 参数：它被接受了，却被忽略。

## 0.5.2 — 评审遗留项（成本低的那些）

- 已归档任务会被 start/checkpoint/stop 拒绝，而不是在 run 中途重新出现在面板里。
- 结构不一致的 run（`running` 但没有当前 ticket，例如崩溃之后）会被报告，而不是被新 run 静默覆盖。
- 面板摘要和 run 摘要能容忍手工编辑过、缺少 `completed` 的 `run.json`，不再对每个项目都返回 500。

## 0.5.1 — 一轮评审

- **新的 run 要求工作区干净**（与 bmad-loop 的预检一样），这样编排者那一次 `git add -A` 提交不会把无关的改动卷进 ticket。可用 `allowDirtyBaseline` 关闭。
- **恢复的 run 会重新检查它的 ticket 是否仍可派发**；如果 ticket 已移动、被 blocked 或已完成，run 保持暂停并给出原因。
- 恢复时清除过时的 `run.failed`，面板不再在运行中的 ticket 旁边显示失败。
- 「继续一个暂停的 run」的提示不再让用户从头重启。

## 0.5.0 — 一轮 bmad-loop 对齐

保留 bmad-loop 的控制理念，执行器仍是 DSH（见 `docs/PARITY.md`）。

- **提交由编排者负责。** verify 通过后，插件把 ticket 作为一个整体提交（`ticket <ref>: <title>`）；worker 被告知不要提交。
- **暂停的 run 原地恢复。** 对暂停的 run 调用 `bmad_loop_start` 会保留 `completed`/`attempts`，并重新渲染当前 ticket，而不是覆盖 run。
- **环境故障不消耗尝试次数。** verify 命令以 126/127 或 `envFaultRc`（默认 75）退出时，run 以环境原因暂停。
- **「读不到看板」不再关闭 run。** `tickets.py next` 失败会暂停；只有队列真正为空才结束 run。只剩 `ready_to_refine` 的树也会暂停。
- `startDecision` / `pickOutcome` / `isEnvFault` / `commitTicket` 是纯函数或可测试的接缝；新增 3 个单元测试，集成脚本现在覆盖编排者提交。
- `docs/PARITY.md` 记录了哪些保留、哪些调整、哪些刻意舍弃。

## 0.4.0

- **每张 ticket 现在在一个全新的子会话中运行。** `bmad_loop_start` / `bmad_loop_checkpoint` 返回一份自包含的 worker prompt，外加运行它的 `subagent({ cwd })` 调用；编排者的上下文只保留 ticket prompt、worker 摘要和 checkpoint 结果，而不是每次构建的完整记录。设置 `worker = "self"` 可以在编排者会话中构建（调试、单张小 ticket）。
- `lib/dshloop.js` 新增 `renderWorkerPrompt` / `renderDelegation`；3 个测试固定自包含简报、subagent 交接和 `self` 模式。
- 文档、`bmad-remote-task` skill 和接入说明描述了这种委派。

## 0.3.2

2026-11-29 BMAD 评审的修复：

- **`tickets.py mark` 被拒绝算作失败。** 过去 JSON `error` 被当成成功，所以 checkpoint 可能报告「完成」，而看板根本没变。
- **带引号的 verify 命令保留退出码。** Windows 现在从临时 `.cmd` 文件运行每条 `verifyCommands`，而不是让 `cmd /c` 重新解析引号。
- **没有 ticket 的项目是「未规划」，不是 100 %。** 侧边栏不再为空树显示一条满格的绿色进度条。
- **git 无法证明任何东西时（没有仓库、没有 HEAD），checkpoint 拒绝通过**，而不是跳过证据检查。
- **强制执行 run 状态机：** `stop` 之后再 `checkpoint` 不再推进；第二次 `start` 不能覆盖运行中的 ticket；停止永远不会把已完成的任务重新标为 blocked。
- **`bmad_task_finish` 现在会回写 `TASK.md`。** 状态行变为 `done`，结果一节替换为交付摘要（此前 TASK.md 停在 `created`）。TASK.md 缺失时报告出来，不算错误。新增 `lib/taskfile.js`。
- 集成脚本移到 `scripts/`，让 `node --test` 保持为快速、不依赖 uv 的单元测试套件；更正了文档中的测试数量（50 个单元测试）。

## 0.3.1

- **修复 loop checkpoint 中的一次误判通过。** run 状态过去写在项目内（`.bmad-hub/loop`），所以第一次写状态就让工作区变脏，`bmad_loop_checkpoint` 接受了一张没做任何工作的 ticket。状态现在存放在 `<DSH_HOME>/orchestrator/loops/<hash>/` 下，checkpoint 把 git HEAD *和* porcelain 状态都与 ticket 开始时的快照比对。
- **修复 skills 根目录解析。** 插件过去在 `<skills>/../..` 找 `tickets.py`；`lib/paths.js` 现在选择真正包含 `bmod-method/scripts/tickets.py` 的目录。
- 新增 12 个测试（单元 + 契约测试共 36 个；集成现在也断言「没做工作则失败，未跟踪的工作则通过」）。
- 未规划的项目显示可操作的中文原因，而不是原始的 `no active initiative` 错误；环境行去掉了 `bmad-loop`/`pwsh`/`claude`（DSH 原生 loop 用不到）。

## 0.3.0

- **DSH 原生 loop。** `bmad_loop_start` / `bmad_loop_checkpoint` / `bmad_loop_state` / `bmad_loop_stop` 取代外部的 `bmad-loop` 运行器：构建步骤在当前 DSH agent 中用 BMAD 构建 skill 执行。
- 确定性的 checkpoint：git 基线、可选的 `verifyCommands`、尝试额度、`tickets.py mark done`，然后是下一张就绪 ticket。
- 每个项目一把状态转换锁；run 状态存放在 `.bmad-hub/loop/run.json` + 只追加的日志中，带 schema 标记。
- 侧边栏面板（宿主路由 `/bmad-hub/api/overview` + 客户端模块），列出每个项目的 ticket 进度和 loop 计数。
- 为飞书提供的 `bmad_project_overview` 摘要工具。
- 搭建脚手架时做一次初始提交，让第一次 checkpoint 有基线。
- 生成 slug 时为非 ASCII 标题加上内容哈希，避免目录冲突。

## 0.2.0

- 侧边栏面板和概览 API；进度通过 `tickets.py status` 读取。
- 推荐 `dsh-plugin-bmad-sprint-board` 作为会话内的深入视图。

## 0.1.0

- `bmad_task_init` 项目脚手架（`_bmad`、git、TASK/AGENTS/README）。
- 任务注册表位于 `~/.dsh/orchestrator/tasks.json`。













