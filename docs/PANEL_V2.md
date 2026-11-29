# BMAD 看板 v2 — 调研与设计

> 目标：把当前"只有一张卡、看不出细节"的面板，改成**能下钻、能回到会话、能看到运行态**的项目工作台。
> 原则：不重复 BMAD 已有的语义（Sprint board 已经能看 ticket 树深度），面板负责**发现、导航、运行态**。

## 一、当前问题（实测）

- 一张卡只有标题、进度条、loop 计数、路径；点击无反应。
- 看不到 epic / story / 当前票 / 阻塞原因。
- 没有"打开会话"，项目与会话完全脱节。
- loop 失败、暂停、环境故障只能靠工具调用查，面板不显示原因。
- 多项目时都是同质卡片，无法按"卡住了"排序。

## 二、调研：成熟做法

### 通用产品（Linear / Jira / GitHub Projects）

| 模式 | 说明 | 借用点 |
|---|---|---|
| Master–detail | 左列表、右详情（宽屏并排，窄屏抽屉） | 面板主结构 |
| 行内逐步展开 | 列表行点开显示子项，不跳页 | 项目行 → ticket 行 |
| 详情抽屉 | 点条目从右侧滑出，保留列表上下文 | ticket 详情 |
| 状态胶囊 + 计数 | 一眼看出阻塞/进行/完成 | 项目行状态 |
| 活动时间线 | 最近发生了什么，按时间倒序 | 运行 tab |
| 键盘优先 | 上下选择、Enter 打开、Esc 返回 | 可后置 |

来源：Linear 的 issue detail / project overview、Jira 的 board + issue view、GitHub Projects 的 table + side panel。

### DSH 生态已有插件

| 插件 | 值得借的点 | 不借的点 |
|---|---|---|
| `dsh-project-kanban` | 项目区块 → 点项目进详情页；卡片菜单；主题 token；响应式；乐观更新 | 自建任务模型，不是 BMAD ticket |
| `dsh-workbench` | 任务抽屉、项目总览、SSE 实时、agent 回报 | 自建 `board.json` 任务模型 |
| `dsh-looptree-dashboard` | 泳道 + 节点详情 + 从节点发起会话；服务状态 | 自有 rotation 数据模型，重 |
| `dsh-plugin-bmad-sprint-board` | ticket / epic / 需求覆盖 / 缺口，深度 BMAD 语义 | 只读、只在会话侧栏、不跨项目 |
| `dsh-tac` | 会话 HUD、键盘导航、通知 | 授权协议非商用 |

**结论**：BMAD 的深度视图已有 sprint board，不重做；面板 v2 做**跨项目下钻 + 会话联动 + 运行时间线**。

### DSH 客户端能力（可用的公开 API）

- `ctx.uiWorkspace.openSession(target)`：把主区域切到指定会话；target 可以是 Session id，也可以是直接的 subagent 地址（[ui-workspace](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/client/ui-workspace/README.md)）。
- 客户端插件通过 `inject: ['slots', 'uiWorkspace']` 注入。
- Session id 在宿主侧可用 `exec.agent.id` 取得（`Agent.id` 就是 SessionId）。
- 深度链接：社区插件 `dsh-url-router` 把会话映射为 `#/session/<id>`；当前未安装，作为降级方案。

## 三、信息架构

```
┌ BMAD ────────────────────────────────────────────────────────────┐
│  [全部项目]  [进行中]  [受阻]        ⟳ 刷新    更新于 22:41       │
├───────────────┬──────────────────────────────────────────────────┤
│ ▸ 记账 CLI    │  记账 CLI                       ● 运行中  [打开会话] │
│   2/5 · 运行  │  D:\workspace\dsh-projects\...  模式 loop         │
│ ─────────────  │  ┌ 概览 ┬ Tickets ┬ 运行 ┬ 文件 ┐                 │
│ ▸ 数据看板    │  │ 进度 2/5 ███░░  当前票 1.3                  │ │
│   0/3 · 受阻  │  │ 最近：checkpoint 拒绝（无改动） 2 分钟前    │ │
│ ─────────────  │  │                                             │ │
│ ▸ 小工具      │  │ Tickets                                     │ │
│   5/5 · 完成  │  │ ● 1.3 Write third      in-progress  [详情]  │ │
│               │  │ ○ 1.4 README           backlog      [详情]  │ │
│               │  │ ✓ 1.1 Write greeting   done                 │ │
│               │  └─────────────────────────────────────────────┘ │
└───────────────┴──────────────────────────────────────────────────┘
```

### 层级

1. **项目列表**：每行显示名称、进度、运行状态点、最后活动、当前票；可按"受阻/运行/完成"过滤。
2. **项目详情**（右侧，宽度不足时整页）：头部 + 四个 tab。
   - **概览**：进度、当前票、最近事件、验证命令、项目路径（可复制/打开）。
   - **Tickets**：按状态分组（进行中 / 就绪 / 待细化 / 阻塞 / 完成），每行显示 ref、标题、风险、依赖；点击展开行内详情（描述、验收、plan 链接、阻塞原因）。
   - **运行**：loop 状态、当前票、attempts、journal 时间线（最近 20 条）、失败原因；按钮：继续 / 停止（见下）。
   - **文件**：TASK.md 摘要、最近提交、项目目录（只读展示，不做编辑器）。

3. **ticket 详情抽屉**：ref、状态、风险、verify、plan 路径、所属 epic；按钮"打开会话"（回到驱动它的 DSH 会话）。

### 与 Sprint board 的分工

| 视图 | 回答 |
|---|---|
| 面板 v2 概览/Tickets | 哪个项目卡住了？下一张票是什么？最近发生了什么？ |
| 面板"打开会话" | 跳到该项目的 DSH 会话，继续对话/看完整过程 |
| 会话内 Sprint board | 这个项目的需求覆盖、缺口、epic 依赖（深度只读） |

## 四、数据与接口

### 记录会话归属

`bmad_task_init`、`bmad_loop_start`、`bmad_loop_checkpoint` 在 `exec.agent.id` 存在时写入 task 记录：

```json
{ "sessionId": "session-...", "chatId": "oc_...", "lastSeenAt": "..." }
```

旧任务没有 sessionId：面板显示"未关联会话"，提供复制项目路径。

### Host 接口

| 方法 | 路径 | 返回 |
|---|---|---|
| GET | `/bmad-hub/api/overview` | 现有轻量列表（保留），增加 `sessionId`、`currentTicket`、`lastEvent`（当前只有前两个） |
| GET | `/bmad-hub/api/project?id=` | 详情：progress、tickets[]（ref/status/title/risk/blockedReason/plan）、run（status/attempts/journal 尾）、session（id/status） |
| GET | `/bmad-hub/api/ticket?id=&ref=` | 未实现 |
| POST | `/bmad-hub/api/loop/resume` · `/stop` | 未实现（面板只读） |

tickets 数据来自 `tickets.py status`（与 BMAD 同源），按状态分组由宿主完成，避免前端理解 BMAD 细节。

### 刷新策略

- 列表：15s 轮询（现有）。
- 详情：打开时立即拉取，之后 5s；tab 切换不重复请求。
- journal：详情接口只返回最近 20 条，避免大文件。
- 缓存：列表进度 60s；详情响应 15s、tickets 10s（key 含 `updatedAt`）；环境探测异步预热，不阻塞首个响应。
- 性能：读路径不再带 `--no-cache`；六个项目的进度按 4 路并发汇总（实测冷读 ~0.8s）。

## 五、交互细节

- 点项目行 → 选中并加载详情；宽屏并排，窄屏（<900px）整页切换，Esc 返回列表。
- 点 ticket 行 → 行内展开（不跳页），再次点击收起；"打开会话"始终在详情头部和 ticket 抽屉里。
- 状态颜色：运行中蓝、阻塞橙、完成绿、待办灰，全部用 `--dsw-alias-*` token。
- 错误：接口失败显示原因 + 重试；项目目录不存在显示"目录丢失"。
- 空态：无项目时引导"在飞书里发任务，或用 bmad_task_init"。
- 无障碍：行可 Tab 聚焦、Enter 打开、Esc 关闭抽屉；按钮有 aria-label。

## 六、实施计划（用 BMAD 建树）

建议作为一个 initiative（`initiative-panel-v2`），三个 epic：

| Epic | 故事 | 验收 |
|---|---|---|
| E1 详情数据面 | 1.1 记录 sessionId；1.2 `/api/project` 返回 tickets + run + session；1.3 单票详情接口 | 用真实项目请求，字段齐全；无 session 的旧任务不报错 |
| E2 主从面板 | 2.1 列表/详情布局与选中态；2.2 概览 + Tickets tab；2.3 运行 tab（journal/状态）；2.4 窄屏整页切换 | 点击项目能下钻；ticket 行内展开；空/错/加载态齐全 |
| E3 会话联动 | 3.1 详情头部"打开会话"（`uiWorkspace.openSession`）；3.2 无会话时复制路径；3.3 会话运行状态点 | 点按钮能切到对应 DSH 会话；失败有可读提示 |

每个故事都带 Given/When/Then 验收，交给 `bmad-build-auto`/loop 实现；E3 需要客户端宿主的 `uiWorkspace` 服务可用。

## 七、风险与取舍

| 风险 | 处理 |
|---|---|
| `uiWorkspace.openSession` 在 Desktop 上的可用性 | 先做能力检测（`ctx.get('uiWorkspace')`），不可用时降级为复制 session id + 路径 |
| 旧任务没有 sessionId | 显示"未关联会话"，不阻塞 |
| `tickets.py` 调用慢 | 详情接口 5s 节流 + 12s 超时，失败显示原因 |
| 面板变大导致复杂度膨胀 | 只读为主；"继续/停止"作为第二阶段，先给命令复制 |
| 与 sprint board 重复 | 面板只做跨项目摘要，深度视图留在会话侧栏 |

## 八、不做什么

- 不在面板里编辑 ticket、拖拽改状态（BMAD 的板只有一个写者，保持只读）。
- 不重做 sprint board 的需求覆盖/缺口分析。
- 不做多项目并行调度的可视化（顺序执行的现实）。
- 不引入第二套任务模型（一切读 `tickets.py` 与 `run.json`）。

---

下一步：按第六节建 initiative/epic/story，用 `bmad_loop_start` 逐票实现；E1 先做，因为 E2/E3 都依赖它的数据面。

## 九、实现状态（0.6.4）

已实现：主从布局、概览、Tickets 分组（阻塞/待细化由 `status`/`refined` 派生）、运行 tab（journal 20 条）、文件 tab、打开会话（`uiWorkspace` 注入 + 降级复制）、详情缓存、错误保留旧数据、切项目中止旧请求。

未实现（文档其余部分视为目标而非现状）：筛选 chips、手动刷新按钮与"更新于"、单票详情接口、从面板继续/停止 loop、<900px 整页切换与 Esc、`aria-label` 与键盘导航、顶部 `lastEvent`、`GET /api/ticket`、12s 超时。
