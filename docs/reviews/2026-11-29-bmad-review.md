# BMAD Review — dsh-bmad-orchestrator 0.3.1

- 日期：2026-11-29
- 对象：`plugins/dsh-bmad-orchestrator`（Host 446 行 + Client 210 行 + lib 8 个模块 + 测试 6 个文件 + 文档 5 份）
- Lens：adversarial、edge-case-hunter、verification-gap（默认代码类镜头）
- 说明：`{project-root}` 无 `_bmad/`，`resolve_customization.py` 不存在，按 skill 的降级路径直接读取 `customize.toml` 默认值；`claims` 交给 edge-case lens。
- 复现环境：DSH 0.2.2-rc.5、Windows 11、Node 22.17、BMAD 7.0.0、bmad-loop 0.13.2。

## 一、这个插件用了什么

| 层 | 依赖 | 说明 |
|---|---|---|
| 插件外壳 | Cordis bundle（`dsh.bundle.patch` + `dsh.client`） | 无第三方 npm 依赖；Host/Client 两半 |
| Host API | `@deepseek-ai/dsh-tools` 的 `defineTool` / `ToolArgsError` | 8 个模型可见工具 |
| Host API | `ctx.inject(['webServer'])` + `webServer.register({kind,path,handler})` | `/bmad-hub/api/overview` |
| Host API | `ctx.inject(['systemPrompt'])` + `systemPrompt.section()` | 可选 BMAD 护栏（order 500） |
| Client API | `window.__ModuleLoader__.load` + 宿主 React | `main` + `sidebar.panellist` 两个槽位 |
| 外部命令 | `git`、`uv`（跑 BMAD 的 `setup.py` / `tickets.py`）、`node`（测试） | 无外部 coding CLI |
| BMAD 契约 | `_bmad/config.toml`、`bmod-method/scripts/tickets.py`（next/status/mark）、`_bmad-output/<initiative>/tickets/` | 进度事实源 |
| 存储 | `<DSH_HOME>/orchestrator/tasks.json`；`<DSH_HOME>/orchestrator/loops/<sha1(dir)>/run.json` + `journal.jsonl` | 任务表与运行态，均在项目外 |

## 二、怎么做的

```
Feishu 消息 → dsh-plugin-feishu（chat_id/topic → DSH 会话）
  → agent 判断是否值得建档
  → bmad_task_init：mkdir + git init + 初始提交 + TASK/AGENTS/README + bmad setup(_bmad)
  → working_directory 进入项目
  → bmad-agent-po 拆票（可选）→ bmad-build / bmad-build-auto
  → 无人值守：bmad_loop_start（选票 + git 基线）→ 干活 → bmad_loop_checkpoint（证据/verify/mark done）→ 下一张
进度：面板轮询 /bmad-hub/api/overview → 对每个项目跑 tickets.py status 聚合
```

## 三、能做什么

- 一条任务 → 一个独立项目（目录、git、`_bmad`、任务原文）
- 按 ticket 推进，进度与 BMAD 自身工具同源
- DSH 原生 loop：当前 agent 执行、编排器校验，无外部 CLI
- 跨项目面板 + 会话内 Sprint board + 飞书摘要（`bmad_project_overview`）
- 归档、环境自检、按需（非强制）启用 BMAD

## 四、评审发现

按镜头分组；同一问题被多个镜头命中时标注（重叠是信号）。

### 4.1 已复现的缺陷（本次手工验证）

| # | 位置 | 问题 | 复现结果 | 修法 |
|---|---|---|---|---|
| R1 | `lib/dshloop.js:45-57` + `index.js:321-324` | `tickets.py mark` 拒绝时仍返回 JSON error，`markTicket` 判为 `ok:true` | `markTicket(dir, skills, '9.9', 'done')` → `{"ok":true,"data":{"error":"no ticket matches '9.9'"}}`，checkpoint 会报"已完成" | `if (!marked.ok \|\| typeof marked.data?.error === 'string')` 才算失败 |
| R2 | `lib/dshloop.js:127-132` | Windows verify 用 `cmd /d /s /c <command>`，含引号的命令被错误解析 | `runVerify('node -e "process.exit(3)"')` → `{ok:true, code:0}`（应为失败） | 写临时 `.cmd` 再执行，或正确预引用整条命令 |
| R3 | `lib/progress.js:53-76` | `counts.total === 0` 时 `planned:true`、`percent:100` | `summarize({counts:{total:0}})` → `{"planned":true,"percent":100}` | total 为 0 视为"未规划"并给出原因 |
| R4 | `lib/dshloop.js:76-83` + `index.js:285-290` | `gitState` 返回 undefined 时直接放行（`workChanged` 返回 true，调用方还跳过检查） | 代码路径确认；无 git 的项目所有 checkpoint 都会通过 | git 不可用时应拒绝 checkpoint 并说明原因 |
| R5 | `index.js:398-409` + `index.js:273-281` | `bmad_loop_stop` 置 stopped 但不清 `current`；checkpoint 只检查 `current` | 停止后仍可继续 checkpoint 并标票；已交付任务会被改回 `blocked` | checkpoint 前置校验 `run.status === 'running'`；stop 不覆盖 done |

### 4.2 对抗镜头（adversarial）

| 位置 | 触发 | 后果 | 修法 |
|---|---|---|---|
| `index.js:229-261` | 已有 running/paused run 时再次 start | 直接覆盖 run.json，completed/attempts 清零、基线重置为已脏树 | 检测进行中 run，提供显式 resume |
| `lib/scaffold.js:77-85` | BMAD 版本变更导致配置问题增减 | 答案文件与 `--list-config-questions` 不匹配，建出没有 `_bmad` 的项目却报成功 | 先查问题再生成答案；setup 失败应硬失败并回滚 |
| `cordis.patch.yml:3-6` | 机器没有 D 盘 | 首个 `bmad_task_init` 直接 ENOENT | 默认根改回 `~/dsh-projects`，或在 apply 时校验并报可读错误 |
| `lib/server.js:46-56` | 任意本地进程/页面 | `/bmad-hub/api/overview` 无 Host/Origin/会话校验，泄露所有项目绝对路径 | 走 `ctx.connection.requestRejection` |
| `lib/server.js:18-24,57-62` | 项目多 + 15s 轮询 | 每轮对每个项目串行跑 `uv run`，进程风暴、面板卡"加载中" | 请求合并 + 有界并发 + TTL 大于轮询间隔 |
| `lib/scaffold.js:66-75` | 并发同名建档 | `existsSync` + 递归 mkdir 的 TOCTOU，两个任务共用一个目录 | 非递归 mkdir 作为原子占位，EEXIST 再递增 |
| `index.js:338-348` | 没有可开工票（待细化/阻塞） | 把 run 和任务都标 `done`，项目看起来已交付 | 用 idle 终态并说明原因，不写 done |
| `lib/dshloop.js:19-38` | 两个宿主/进程操作同一项目 | 进程内 Set 锁跨进程无效；`toLowerCase` 在大小写敏感平台合并不同项目 | 磁盘锁（wx + 心跳 + 陈旧接管），路径 realpath 规范化 |
| `index.js:411-448` | 飞书问"进度怎么样" | 20 个项目串行 `uv run`，且 `spawnSync` 探测阻塞事件循环 | 加超时预算、异步探测 |
| `lib/paths.js:12-18` | `bmadSkillPath` 指向 skills 根而非 `skills/bmad` | 解析失败，loop 与面板静默失效 | 候选路径包含 skills 根本身 |
| `package.json:30-38` | DSH 升级 | 无 `engines.dsh`/peerDependencies，装了才发现 API 不兼容 | 声明兼容范围 |

### 4.3 边界镜头（edge-case-hunter）

| 位置 | 触发 | 后果 | 修法 |
|---|---|---|---|
| `lib/dshloop.js:45-57` | mark 拒绝（与 R1 重叠） | 假成功 | 同上 |
| `lib/dshloop.js:60-66` | 无 `.git` / 无 HEAD / git 缺失（与 R4 重叠） | 无证据也通过 | 拒绝 checkpoint |
| `lib/server.js:26-38` | run.json 缺少 `completed`/`attempts` | 一次解析异常返回 500，整个面板消失 | 字段级兜底 |
| `index.js:228-261` | 重复 start（与 4.2 重叠） | 覆盖进行中 run | 同上 |
| `lib/dshloop.js:34-38` | 大小写差异路径（与 4.2 重叠） | 两个项目共用一个 run | 平台相关规范化 |
| `index.js:292-300` | 宿主 900s 超时后 verify 仍在跑 | 失控的 verify 继续改项目 | 把 exec.signal 传进子进程 |
| `index.js:258,309,406` | 运行中任务被归档 | 下一次 checkpoint 又把卡片带回面板 | 归档即拒绝操作 |
| `index.js:338-349` | mark 成功后 `tickets.py next` 瞬时失败 | 直接结束 run 并标 done，剩余票被放弃 | 区分"没有下一张"与"读失败"（暂停重试） |
| `index.js:276-277` | 崩溃在 ticket-done 与下一张之间 | 只能重新 start，历史丢失 | 支持从 current 为空且 running 的状态恢复 |
| `lib/dshloop.js:34-36` | DSH_HOME 变化 | 运行态不可见，任务停在 running | 把 stateDir 记进任务记录 |
| `lib/scaffold.js:161-169` | 目录没有自己的 `.git`（GIT_DIR 继承） | `git add -A` 提交外层仓库 | 校验 `rev-parse --show-toplevel` |
| `lib/scaffold.js:66-75` | 并发同名（与 4.2 重叠） | 共用一个目录 | 原子 mkdir |
| `lib/loop.js:39-53` | 探测命令卡住 | spawnSync 阻塞事件循环最多 45s | 异步探测 + 3s 超时 |
| `lib/loop.js:28-31` | verify 超时 | 子进程树继续写项目 | 进程树 kill |
| `lib/server.js:57` | 任务 > 40 | 静默截断，旧项目消失 | 返回 total 并标注 |
| `index.js:236-259` | start 不写 in-progress | 活动票仍显示待办，可能被重复选中 | start 时 mark in-progress |
| `index.js:258` | loop 启动改写 `task.mode` | 面板的声明式引擎被静默改写 | 记录 lastRunMode，不改声明 |
| `client.js:38-62` | 请求挂起/卸载后 setState | 面板永久"加载中" | AbortController + mounted 检查 |
| `lib/store.js:25-37` | tasks.json 损坏（与 4.4 重叠） | 下一次写入清空所有任务 | 备份后拒绝写 |
| `index.js:119-145` | 建档成功但 putTask 失败 | 磁盘上有项目但没有任务记录 | 失败时回滚目录 |

### 4.4 验证缺口镜头（verification-gap）

| 位置 | 缺口 | 后果 | 补法 |
|---|---|---|---|
| `index.js` 全部工具 | 没有任何测试 import `index.js`（`@deepseek-ai/dsh-tools` 在仓库内不可解析） | 工具层的决策（checkpoint/start/stop）完全未测 | 用 fake ctx 驱动 apply()，覆盖 R1–R5 |
| `test/integration.mjs:98-157` | 手工构造 run 并直接调 `markTicket`，断言自己的 fixture | 即使工具层写错也能全绿；文档却称其覆盖 loop | 改造为经过工具层；补"拒绝/重复 start/stop 后 checkpoint/无 git" 四个反例 |
| `lib/dshloop.js:128-132` + `index.js:292-300` | `runVerify` / `verifyCommands` 零测试 | 引号解析或失败判定写错无人发现（R2 即此类） | 单测 exit 0/非 0/带引号命令 |
| `index.js:302-319` | `maxAttempts` 暂停/blocked 无测试 | 失败永远不暂停或永远暂停都不会被发现 | 抽出判定函数并单测 |
| `index.js:285-290` | `allowEmptyChange` 两个方向都未测 | 0.3.1 的假通过 bug 可再次回归 | 抽出 gate 并单测 |
| `lib/store.js:25-37` | "损坏容错"仅注释，无测试；且实现会覆盖坏文件 | 一次读失败清空注册表 | 测试损坏文件 + 备份 |
| `client.js:105-141` | 只测了标题与"加载中"，未渲染任何项目卡 | 进度/loop 字段写反无人知 | 用带数据的 useState 桩渲染卡片 |
| `lib/server.js:57` / `index.js:422` | archived 过滤从未测（两处重复实现） | 归档项目重新出现 | 加 archived fixture |
| `docs/VERIFICATION.md:9` 等 | 测试数量 28 / 36 / 36 与实测 39 不一致；`node --test` 会自动跑集成脚本 | 文档可信度受损；无 uv 的机器上单测变红 | 统一数字，把集成移出自动发现路径 |
| `lib/progress.js:33-40` | python 回退路径未测 | uv 坏掉时进度全部显示错误原因 | 注入 runner 测回退 |
| `docs/DETAIL.md:51` | 仍写环境行包含 bmad-loop/pwsh/claude（实际只有 uv/git/node） | 读者按文档排查不存在的依赖 | 改文档 |

## 五、评审结论

**设计成立**：项目与会话解耦、进度以 `tickets.py` 为唯一事实源、loop 在 DSH 内执行——方向对。

**当前不可交付**：R1/R2/R3 会让"没做"看起来"做了"，而且现有测试的集成脚本恰好绕过了出问题的那一层。修复顺序建议：

1. R1 mark 失败判定（一行）
2. R2 verify 引号（改 `.cmd` 或预引用）
3. R3 total=0 的语义
4. R4/R5 状态机（git 不可用拒绝、stopped 不可 checkpoint、start 不覆盖）
5. 把集成测试改为经过工具层，补上述反例
6. 面板接口加连接鉴权、请求合并；文档数字对齐

其余为健壮性与体验问题，可在 0.4 处理。

## 六、修复记录（0.3.2）

| 发现 | 修复 | 验证 |
|---|---|---|
| R1 mark 拒绝被当成功 | `markTicket` 遇 JSON `error` 返回 `ok:false` | 集成断言未知 ref 被拒 |
| R2 带引号 verify 假通过 | Windows 改为写临时 `.cmd` 再执行 | 单测 `process.exit(3)` → `ok:false, code:3` |
| R3 空 ticket 显示 100% | `total === 0` 判为未规划 | 单测 |
| R4 无 git 时放行 | `evidenceProblems` 在无仓库时直接拒绝 | 单测（无 git/未变/已变） |
| R5 stop 后仍可 checkpoint / 重复 start 覆盖 | `runStateProblem` + `startBlockedBy`；stop 清空 current 且不改 done 任务 | 单测 |
| 测试数字失真、集成污染单测 | 集成移到 `scripts/integration.mjs`，文档数字统一 | `node --test` 50 项、0.4s |

未修复（列入 0.4）：面板接口鉴权、跨进程磁盘锁、轮询进程风暴、归档运行中任务、`epic` 参数未生效、大体积中文输出分块解码。

## 七、第二轮审查（0.5.1）

重点看 bmad-loop 对齐后的 loop 代码，发现并修复：

| 发现 | 修复 | 测试 |
|---|---|---|
| 续跑保留旧的 `run.failed`，面板会同时显示"运行中"和失败 | resume 时清除 | 代码审阅 |
| 续跑不检查票是否还在可开工队列（可能已被移动/阻塞/完成） | `resumeTicketProblem`，不在队列则保持暂停 | 单测 |
| 编排器 `git add -A` 会把开工前就存在的脏改动卷进 ticket 提交 | `startDirtyProblem`：脏树拒绝开工，`allowDirtyBaseline` 显式放开（对齐 bmad-loop 的 clean-tree 预检） | 单测 |
| `runStateProblem` 文案仍说"重开" | 改为"续跑" | — |

仍然保留的欠账（未新增）：review 阶段、plateau-defer、attempt preservation、工具层测试、面板鉴权与跨进程锁。按"只吸收有价值的部分"，tmux/hook relay/worktree 隔离/token 预算不进入实现。
