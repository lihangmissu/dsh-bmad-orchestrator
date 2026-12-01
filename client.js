/**
 * Browser half of the BMAD Hub: a master–detail panel.
 *
 * Left: "needs you" inbox, filter/search, and every project at a glance.
 * Right: Overview, Board (by Epic or Kanban columns), Run (with landed BMAD
 * evidence & safe stop control), and Deliverables & Files (TASK.md, deferred
 * work ledger, retrospectives, and recent git commits).
 */
window.__ModuleLoader__.load({
  id: 'dsh-bmad-orchestrator',
  factory: (require) => {
    const React = require('react')
    const h = React.createElement

    const T = {
      text: 'var(--dsw-alias-label-primary, #1f2329)',
      desc: 'var(--dsw-alias-label-secondary, #646a73)',
      faint: 'var(--dsw-alias-label-tertiary, #8f959e)',
      border: 'var(--dsw-alias-border-neutral, rgba(31, 35, 41, 0.10))',
      panel: 'var(--dsw-alias-bg-base, #ffffff)',
      card: 'var(--dsw-alias-bg-elevated, rgba(31, 35, 41, 0.03))',
      brand: 'var(--dsw-alias-button-primary-fill, #4d6bfe)',
      ok: 'var(--dsw-alias-state-success-primary, #2ea121)',
      warn: 'var(--dsw-alias-state-warn-primary, #e8a33d)',
      danger: 'var(--dsw-alias-state-danger-primary, #d83931)',
      purple: '#7b61ff',
    }

    const STATUS = {
      created: { label: '已建档', color: T.desc },
      running: { label: '进行中', color: T.brand },
      blocked: { label: '受阻', color: T.warn },
      stopped: { label: '已停止', color: T.desc },
      awaiting: { label: '等待确认', color: T.warn },
      done: { label: '已完成', color: T.ok },
      archived: { label: '已归档', color: T.faint },
    }

    const RUN_STATUS = {
      running: '运行中',
      paused: '已暂停',
      'awaiting-operator': '等你决定',
      done: '已完成',
      stopped: '已停止',
    }
    const runLabel = (status) => RUN_STATUS[status] ?? status ?? '未启动'

    const SESSION_STATUS = {
      running: { label: '运行中', color: T.brand },
      idle: { label: '空闲', color: T.desc },
      gone: { label: '已关闭', color: T.faint },
      unknown: { label: '状态未知', color: T.faint },
    }
    const sessionMeta = (status) => SESSION_STATUS[status] ?? SESSION_STATUS.unknown

    const JOURNAL_EVENT = {
      start: '开始运行',
      'ticket-start': '开工',
      'ticket-done': '已落地',
      'followup-review': '复审',
      'checkpoint-failed': '校验未过',
      retry: '重试',
      deferred: '已搁置',
      paused: '已暂停',
      'awaiting-plan': '等批 plan',
      'awaiting-hitl': '等人处理',
      'awaiting-done': '等验收',
      'awaiting-epic': '等 epic 收尾',
      'plan-approved': 'plan 已批准',
      'done-approved': '验收已确认',
      'epic-closed': 'epic 已关闭',
      takeover: '换会话接手',
      stopped: '已停止',
      'run-done': '本轮完成',
    }
    function journalLabel(event) {
      return JOURNAL_EVENT[event] ?? event ?? '事件'
    }

    const SEVERITY = {
      decision: { label: '等你决定', color: T.warn },
      attention: { label: '需要处理', color: T.warn },
      stalled: { label: '中断', color: T.danger },
    }

    const TICKET_STATES = [
      { key: 'in-progress', label: '进行中', color: T.brand },
      { key: 'review', label: '待评审', color: T.warn },
      { key: 'backlog', label: '待办', color: T.faint },
      { key: 'done', label: '已完成', color: T.ok },
      { key: 'dropped', label: '已丢弃', color: T.faint },
    ]

    // BMAD v7 ticket statuses (state is a coarser projection; status is the truth).
    const TICKET_STATUS = {
      draft: { label: '草稿', color: T.faint },
      'ready-for-dev': { label: '可开发', color: T.desc },
      'in-progress': { label: '进行中', color: T.brand },
      'in-review': { label: '评审中', color: T.warn },
      built: { label: '已构建', color: T.purple },
      done: { label: '完成', color: T.ok },
      blocked: { label: '阻塞', color: T.danger },
      dropped: { label: '丢弃', color: T.faint },
    }

    const KANBAN_COLUMNS = [
      { key: 'backlog', label: '待办', color: T.desc },
      { key: 'refine', label: '待细化', color: T.warn },
      { key: 'in-progress', label: '进行中', color: T.brand },
      { key: 'review', label: '评审中', color: T.warn },
      { key: 'blocked', label: '阻塞', color: T.danger },
      { key: 'done', label: '已完成', color: T.ok },
      { key: 'dropped', label: '已丢弃', color: T.faint },
    ]

    function pad2(n) { return String(n).padStart(2, '0') }

    function formatLocalTime(iso, mode = 'datetime') {
      if (!iso) return '—'
      const date = new Date(iso)
      if (Number.isNaN(date.getTime())) return String(iso).slice(0, 19).replace('T', ' ')
      const y = date.getFullYear()
      const m = pad2(date.getMonth() + 1)
      const d = pad2(date.getDate())
      const hh = pad2(date.getHours())
      const mm = pad2(date.getMinutes())
      const ss = pad2(date.getSeconds())
      if (mode === 'time') return `${hh}:${mm}:${ss}`
      if (mode === 'short') return `${m}-${d} ${hh}:${mm}`
      return `${y}-${m}-${d} ${hh}:${mm}:${ss}`
    }

    function formatRelative(iso) {
      if (!iso) return ''
      const ms = Date.parse(iso)
      if (!Number.isFinite(ms)) return ''
      const diff = Date.now() - ms
      if (diff < 60_000) return '刚刚'
      if (diff < 3_600_000) return `${Math.floor(diff / 60_000)} 分钟前`
      if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)} 小时前`
      if (diff < 7 * 86_400_000) return `${Math.floor(diff / 86_400_000)} 天前`
      return formatLocalTime(iso, 'short')
    }

    function ticketMeta(ticket) {
      return TICKET_STATUS[ticket.status] ?? TICKET_STATUS[ticket.state] ?? { label: ticket.status || ticket.state || '—', color: T.desc }
    }

    function isTicketBlocked(ticket) {
      return ticket.status === 'blocked' || Boolean(ticket.blockedReason)
    }

    function isTicketFinished(ticket) {
      return ticket.state === 'done' || ticket.state === 'dropped' || ticket.status === 'done' || ticket.status === 'dropped'
    }

    /**
     * Group tickets for status views.
     *
     * `tickets.py` never emits `state: blocked`: a blocked status keeps
     * `state: in-progress`, so blocked and unrefined tickets are split out by
     * their own fields rather than by state.
     */
    function groupTickets(tickets) {
      const groups = new Map()
      const add = (key, label, color, ticket) => {
        const group = groups.get(key) ?? { key, label, color, items: [] }
        group.items.push(ticket)
        groups.set(key, group)
      }
      for (const ticket of tickets ?? []) {
        if (isTicketBlocked(ticket)) add('blocked', '阻塞', T.danger, ticket)
        else if (ticket.refined === false) add('refine', '待细化', T.warn, ticket)
        else if (ticket.status === 'in-review' || ticket.state === 'review') add('review', '待评审', T.warn, ticket)
        else {
          const known = TICKET_STATES.find((state) => state.key === (ticket.state ?? 'backlog'))
          add(known?.key ?? 'other', known?.label ?? '其他', known?.color ?? T.desc, ticket)
        }
      }
      const order = ['in-progress', 'blocked', 'refine', 'review', 'backlog', 'done', 'dropped', 'other']
      return [...groups.values()].sort((left, right) => order.indexOf(left.key) - order.indexOf(right.key))
    }

    function filterProjects(projects, filter, query) {
      const q = String(query ?? '').trim().toLowerCase()
      return (projects ?? []).filter((project) => {
        if (filter === 'active' && (project.status === 'done' || project.status === 'archived')) return false
        if (filter === 'done' && project.status !== 'done') return false
        if (filter === 'archived' && project.status !== 'archived') return false
        if (filter === 'all' && project.status === 'archived') return false
        if (q.length === 0) return true
        const hay = `${project.name ?? ''} ${project.title ?? ''} ${project.path ?? ''} ${project.id ?? ''}`.toLowerCase()
        return hay.includes(q)
      })
    }

    async function postAction(payload) {
      const response = await fetch('/bmad-hub/api/action', {
        method: 'POST',
        credentials: 'same-origin',
        headers: {
          'content-type': 'application/json',
          accept: 'application/json',
          'x-dsh-bmad-action': '1',
        },
        body: JSON.stringify(payload),
      })
      const body = await response.json().catch(() => ({}))
      return { ok: response.ok, status: response.status, body }
    }

    function useOverview(includeArchived) {
      const [state, setState] = React.useState({ loading: true, refreshing: false })
      const load = React.useCallback(async (refresh = false) => {
        if (refresh) setState((prev) => ({ ...prev, refreshing: true }))
        try {
          const qs = []
          if (includeArchived) qs.push('includeArchived=1')
          if (refresh) qs.push('refresh=1')
          const url = `/bmad-hub/api/overview${qs.length > 0 ? `?${qs.join('&')}` : ''}`
          const response = await fetch(url, { credentials: 'same-origin', headers: { accept: 'application/json' } })
          const body = await response.json()
          if (!response.ok) setState((previous) => ({ loading: false, refreshing: false, error: body?.error ?? `HTTP ${response.status}`, data: previous.data }))
          else setState({ loading: false, refreshing: false, data: body })
        } catch (error) {
          setState((previous) => ({ loading: false, refreshing: false, error: String(error?.message ?? error), data: previous.data }))
        }
      }, [includeArchived])
      React.useEffect(() => {
        let alive = true
        const tick = () => { if (alive) void load(false) }
        tick()
        const timer = setInterval(tick, 15000)
        return () => { alive = false; clearInterval(timer) }
      }, [load])
      return [state, load]
    }

    function useDetail(selectedId) {
      const [state, setState] = React.useState({ loading: false })
      const [version, setVersion] = React.useState(0)
      const [forceNext, setForceNext] = React.useState(false)
      React.useEffect(() => {
        if (!selectedId) { setState({ loading: false }); return undefined }
        let alive = true
        let stopped = false
        let sequence = 0
        let controller
        const load = async (refresh = false) => {
          if (stopped) return
          controller?.abort()
          controller = new AbortController()
          const current = ++sequence
          try {
            const url = `/bmad-hub/api/project?id=${encodeURIComponent(selectedId)}${refresh ? '&refresh=1' : ''}`
            const response = await fetch(url, {
              credentials: 'same-origin', headers: { accept: 'application/json' }, signal: controller.signal,
            })
            const body = await response.json()
            if (!alive || current !== sequence) return
            if (response.status === 404) {
              stopped = true
              setState((previous) => ({ loading: false, error: '项目已不存在', data: previous.data, gone: true }))
              return
            }
            if (!response.ok) {
              setState((previous) => ({ loading: false, error: body?.error ?? `HTTP ${response.status}`, data: previous.data }))
              return
            }
            if (body?.id !== selectedId) return
            setState({ loading: false, data: body })
          } catch (error) {
            if (!alive || current !== sequence || error?.name === 'AbortError') return
            setState((previous) => ({ loading: false, error: String(error?.message ?? error), data: previous.data }))
          }
        }
        setState((prev) => ({ loading: true, data: prev.data?.id === selectedId ? prev.data : undefined }))
        void load(forceNext)
        if (forceNext) setForceNext(false)
        const timer = setInterval(() => void load(false), 5000)
        return () => { alive = false; stopped = true; controller?.abort(); clearInterval(timer) }
      }, [selectedId, version])
      return [state, (refresh = true) => { if (refresh) setForceNext(true); setVersion((value) => value + 1) }]
    }

    function useArtifacts(selectedId, active, version) {
      const [state, setState] = React.useState({ loading: false })
      React.useEffect(() => {
        if (!selectedId || !active) return undefined
        let alive = true
        const controller = new AbortController()
        setState((prev) => ({ loading: true, data: prev.data?.id === selectedId ? prev.data : undefined }))
        fetch(`/bmad-hub/api/artifacts?id=${encodeURIComponent(selectedId)}${version > 0 ? '&refresh=1' : ''}`, {
          credentials: 'same-origin', headers: { accept: 'application/json' }, signal: controller.signal,
        })
          .then(async (response) => {
            const body = await response.json()
            if (!alive) return
            if (!response.ok) setState((prev) => ({ loading: false, error: body?.error ?? `HTTP ${response.status}`, data: prev.data }))
            else setState({ loading: false, data: body })
          })
          .catch((error) => {
            if (!alive || error?.name === 'AbortError') return
            setState((prev) => ({ loading: false, error: String(error?.message ?? error), data: prev.data }))
          })
        return () => { alive = false; controller.abort() }
      }, [selectedId, active, version])
      return state
    }

    function BmadHubIcon({ size, active }) {
      const edge = typeof size === 'number' ? size : 18
      const stroke = active ? T.brand : 'currentColor'
      return h('span', { style: { display: 'inline-flex', width: edge, height: edge } },
        h('svg', {
          width: edge, height: edge, viewBox: '0 0 24 24', fill: 'none', stroke,
          strokeWidth: 1.7, strokeLinecap: 'round', strokeLinejoin: 'round',
          'data-dsh-plugin': 'dsh-bmad-orchestrator', 'data-dsh-part': 'sidebar-icon',
        }, [
          h('path', { key: 'trunk', d: 'M5 5v14' }),
          h('path', { key: 'a', d: 'M5 8h6' }),
          h('path', { key: 'b', d: 'M5 14h6' }),
          h('circle', { key: 'na', cx: 15, cy: 8, r: 2.4 }),
          h('circle', { key: 'nb', cx: 15, cy: 14, r: 2.4 }),
          h('circle', { key: 'nc', cx: 15, cy: 20, r: 1.6, opacity: 0.7 }),
        ]))
    }

    function Pill({ label, color, title }) {
      return h('span', {
        title,
        style: {
          display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 7px',
          borderRadius: 999, fontSize: 11, lineHeight: '17px', color,
          border: `1px solid ${color}`, whiteSpace: 'nowrap', flexShrink: 0,
        },
      }, [h('span', { key: 'd', style: { width: 5, height: 5, borderRadius: '50%', background: color } }), label])
    }

    function Tag({ label, color = T.desc, title }) {
      return h('span', {
        title,
        style: {
          display: 'inline-flex', alignItems: 'center', padding: '0 6px',
          borderRadius: 4, fontSize: 10, lineHeight: '17px', color,
          border: `1px solid ${T.border}`, background: T.card, whiteSpace: 'nowrap', flexShrink: 0,
        },
      }, label)
    }

    function Bar({ percent, color }) {
      const width = Math.max(0, Math.min(100, Number(percent) || 0))
      return h('div', { style: { height: 6, borderRadius: 999, background: T.card, overflow: 'hidden', flex: 1, minWidth: 40 } },
        h('div', { style: { width: `${width}%`, height: '100%', borderRadius: 999, background: color ?? (width === 100 ? T.ok : T.brand), transition: 'width .3s ease' } }))
    }

    function Btn({ children, onClick, disabled, title, primary, danger, small }) {
      const borderColor = danger ? T.danger : primary ? T.brand : T.border
      const bg = danger ? T.danger : primary ? T.brand : 'transparent'
      const fg = (primary || danger) ? '#fff' : T.text
      return h('button', {
        type: 'button', onClick, disabled, title,
        style: {
          border: `1px solid ${borderColor}`,
          background: bg,
          color: fg,
          borderRadius: 6, padding: small ? '2px 8px' : '4px 10px', fontSize: small ? 11 : 12,
          cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1,
          whiteSpace: 'nowrap', flexShrink: 0,
        },
      }, children)
    }

    function InboxItem({ item, onSelect, onOpenSession, showProject }) {
      const meta = SEVERITY[item.severity] ?? SEVERITY.attention
      return h('div', {
        'data-dsh-part': 'inbox-item',
        style: {
          border: `1px solid ${meta.color}`, borderRadius: 8, padding: '8px 10px', background: T.card,
          display: 'flex', flexDirection: 'column', gap: 4, minWidth: 0,
        },
      }, [
        h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } }, [
          h(Pill, { key: 'p', label: meta.label, color: meta.color }),
          showProject
            ? h('button', {
              key: 'n', type: 'button', onClick: onSelect, title: '查看这个项目',
              style: {
                border: 'none', background: 'transparent', color: T.desc, fontSize: 11, cursor: 'pointer', padding: 0,
                overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', font: 'inherit',
              },
            }, item.project)
            : null,
        ]),
        h('div', { key: 't', style: { fontSize: 12, fontWeight: 600, color: T.text, lineHeight: '18px' } }, item.title),
        item.detail ? h('div', { key: 'd', style: { fontSize: 11, color: T.desc, lineHeight: '17px', whiteSpace: 'pre-wrap', wordBreak: 'break-word' } }, item.detail) : null,
        h('div', { key: 'a', style: { fontSize: 11, color: T.desc, lineHeight: '17px' } }, item.advice),
        h('div', { key: 'b', style: { display: 'flex', gap: 6, marginTop: 2 } }, [
          h(Btn, {
            key: 'o', primary: true, small: true, disabled: !item.sessionId, onClick: () => onOpenSession(item.sessionId),
            title: item.sessionId ? '打开这个项目的会话' : '该项目还没有关联会话',
          }, '打开会话'),
        ]),
      ])
    }

    function subagentTarget(agent) {
      if (!agent.parentId) return agent.id
      const mode = agent.mode === 'one-shot' || agent.mode === 'continuable' ? agent.mode : 'unknown'
      return { parentSessionId: agent.parentId, childSessionId: agent.id, mode }
    }

    function SubagentRow({ agent, onOpen }) {
      return h('div', {
        style: {
          display: 'flex', alignItems: 'center', gap: 8, padding: '4px 0',
          paddingLeft: Math.max(0, (agent.depth ?? 1) - 1) * 16, fontSize: 12, minWidth: 0,
        },
      }, [
        h('span', { key: 'd', style: { width: 6, height: 6, borderRadius: '50%', flex: 'none', background: agent.running ? T.brand : T.faint } }),
        h('span', {
          key: 'l', title: agent.label,
          style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: agent.current ? 600 : 400 },
        }, agent.label),
        h('span', { key: 's', style: { fontSize: 10, color: agent.running ? T.brand : T.faint } }, agent.running ? '运行中' : '空闲'),
        h(Btn, { key: 'o', small: true, onClick: () => onOpen(subagentTarget(agent)), title: '在主区域打开这个 subagent 的会话' }, '打开'),
      ])
    }

    function ProjectRow({ project, active, onSelect }) {
      const status = STATUS[project.status] ?? STATUS.created
      const progress = project.progress ?? { planned: false }
      const loop = project.loop ?? {}
      const singleShot = !progress.planned && project.mode === 'bmad'
      const rel = formatRelative(project.updatedAt)
      return h('button', {
        type: 'button', onClick: onSelect, 'aria-pressed': active,
        style: {
          display: 'flex', flexDirection: 'column', gap: 5, width: '100%', textAlign: 'left',
          padding: '9px 10px', borderRadius: 8, cursor: 'pointer',
          background: active ? T.card : 'transparent',
          border: `1px solid ${active ? T.brand : 'transparent'}`,
          color: T.text, font: 'inherit',
        },
      }, [
        h('div', { key: 'top', style: { display: 'flex', alignItems: 'center', gap: 6, minWidth: 0 } }, [
          h('span', { key: 't', style: { fontSize: 13, fontWeight: 600, flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, project.name ?? project.title),
          h(Pill, { key: 's', label: status.label, color: status.color }),
        ]),
        project.name && project.name !== project.title
          ? h('div', { key: 'sub', style: { fontSize: 10, color: T.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, project.title)
          : null,
        singleShot
          ? h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: 6, fontSize: 11, color: T.desc } }, [
            h(Tag, { key: 'm', label: '单次构建' }),
            project.adopted ? h(Tag, { key: 'ad', label: '已有仓库' }) : null,
            rel ? h('span', { key: 'rt', style: { marginLeft: 'auto', fontSize: 10, color: T.faint } }, rel) : null,
          ])
          : h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
            h(Bar, { key: 'b', percent: progress.planned ? progress.percent : 0 }),
            h('span', { key: 'n', style: { fontSize: 11, color: T.desc, fontVariantNumeric: 'tabular-nums', whiteSpace: 'nowrap' } },
              progress.planned ? `${progress.done}/${progress.total}` : '未规划'),
          ]),
        h('div', { key: 'meta', style: { display: 'flex', gap: 6, fontSize: 10, color: T.desc, flexWrap: 'wrap', alignItems: 'center' } }, [
          !singleShot && project.mode ? h(Tag, { key: 'm', label: project.mode === 'loop' ? 'loop' : 'bmad' }) : null,
          !singleShot && project.adopted ? h(Tag, { key: 'ad', label: '已有仓库' }) : null,
          loop.status ? h('span', { key: 'l' }, `本轮 ${loop.count ?? 0} · ${runLabel(loop.status)}${loop.deferred ? ` · 搁置 ${loop.deferred}` : ''}`) : null,
          project.currentTicket ? h('span', { key: 'c', style: { color: T.brand } }, `当前 ${project.currentTicket}`) : null,
          !singleShot && rel ? h('span', { key: 'rt', style: { marginLeft: 'auto', color: T.faint } }, rel) : null,
        ]),
        project.inbox?.length
          ? h('div', {
            key: 'need',
            style: { fontSize: 11, color: (SEVERITY[project.inbox[0].severity] ?? SEVERITY.attention).color, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' },
          }, project.inbox[0].title)
          : null,
      ])
    }

    function EvidenceSummary({ evidence, onCopy }) {
      if (!evidence) return null
      const review = evidence.review
      const verifyOk = Array.isArray(evidence.verify) && evidence.verify.length > 0 && evidence.verify.every((line) => /→ ok$/.test(line))
      return h('div', {
        style: {
          marginTop: 6, padding: '6px 8px', borderRadius: 6, background: T.card,
          border: `1px solid ${T.border}`, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 11,
        },
      }, [
        h('div', { key: 'badges', style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } }, [
          evidence.commit
            ? h('button', {
              key: 'sha', type: 'button', onClick: () => onCopy?.(evidence.commit), title: `复制完整 commit：${evidence.commit}`,
              style: {
                fontFamily: 'ui-monospace, monospace', fontSize: 10, padding: '0 6px', borderRadius: 4,
                border: `1px solid ${T.border}`, background: T.panel, color: T.brand, cursor: 'pointer', lineHeight: '17px',
              },
            }, `commit ${String(evidence.commit).slice(0, 7)}`)
            : null,
          review?.route
            ? h(Tag, {
              key: 'rev',
              color: T.ok,
              label: `评审 ${review.route}${review.lenses?.length ? ` · ${review.lenses.length} lens` : ''}${review.followupCycles > 0 ? ` · 复审 ${review.followupCycles} 轮` : ''}`,
              title: review.lenses?.length ? `Lenses: ${review.lenses.join(', ')}` : undefined,
            })
            : null,
          evidence.untested
            ? h(Tag, { key: 'ut', color: T.warn, label: '编排器未独立跑测试' })
            : evidence.verify?.length > 0
              ? h(Tag, { key: 'vf', color: verifyOk ? T.ok : T.danger, label: verifyOk ? `测试通过 (${evidence.verify.length})` : '测试有失败', title: evidence.verify.join('\n') })
              : null,
          evidence.deferredHarvested > 0
            ? h(Tag, { key: 'df', color: T.warn, label: `遗留 ${evidence.deferredHarvested} 条` })
            : null,
          ...(evidence.warnings ?? []).map((w) => h(Tag, { key: `w-${w}`, color: T.warn, label: `提醒 ${w}` })),
          evidence.at ? h('span', { key: 'at', style: { marginLeft: 'auto', fontSize: 10, color: T.faint } }, formatLocalTime(evidence.at, 'short')) : null,
        ]),
        evidence.summary ? h('div', { key: 'sum', style: { color: T.text, lineHeight: '17px' } }, evidence.summary) : null,
        evidence.verify?.length > 0
          ? h('div', { key: 'vl', style: { fontFamily: 'ui-monospace, monospace', fontSize: 10, color: T.desc } }, evidence.verify.join(' · '))
          : null,
      ])
    }

    function TicketDetails({ ticket, evidence, onCopy }) {
      return h('div', { style: { fontSize: 11, color: T.desc, lineHeight: '18px', display: 'flex', flexDirection: 'column', gap: 2 } }, [
        ticket.epic ? h('div', { key: 'e' }, `epic：${ticket.epic}`) : null,
        ticket.covers?.length ? h('div', { key: 'cv' }, `覆盖需求：${ticket.covers.join(', ')}`) : null,
        ticket.after?.length ? h('div', { key: 'a2' }, `前置依赖：${ticket.after.join(', ')}`) : null,
        ticket.blocks?.length ? h('div', { key: 'bl' }, `阻塞后续：${ticket.blocks.join(', ')}`) : null,
        ticket.estimate ? h('div', { key: 'es' }, `估点：${ticket.estimate}`) : null,
        ticket.blockedReason ? h('div', { key: 'b', style: { color: T.danger } }, `阻塞原因：${ticket.blockedReason}`) : null,
        h('div', { key: 'f', style: { color: T.faint } }, `状态：${ticket.status || '（未开始）'}${ticket.refined === false ? ' · 待细化' : ''}`),
        evidence ? h(EvidenceSummary, { key: 'ev', evidence, onCopy }) : null,
      ])
    }

    function TicketRow({ ticket, evidence, expanded, onToggle, onCopy }) {
      const meta = ticketMeta(ticket)
      return h('div', { id: `bmad-ticket-${ticket.ref}`, style: { borderBottom: `1px solid ${T.border}` } }, [
        h('button', {
          key: 'row', type: 'button', onClick: onToggle, 'aria-expanded': expanded,
          style: {
            display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
            padding: '8px 4px', background: 'transparent', border: 'none', cursor: 'pointer',
            color: T.text, font: 'inherit',
          },
        }, [
          h('span', { key: 'r', style: { fontSize: 11, color: T.faint, minWidth: 34, fontVariantNumeric: 'tabular-nums' } }, ticket.ref),
          h('span', { key: 't', style: { flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, ticket.title),
          ticket.hitl ? h('span', { key: 'h', title: '需要人工参与', style: { fontSize: 9, color: T.warn, border: `1px solid ${T.warn}`, borderRadius: 4, padding: '0 4px' } }, 'HITL') : null,
          evidence?.commit ? h('span', { key: 'cm', style: { fontFamily: 'ui-monospace, monospace', fontSize: 10, color: T.faint } }, String(evidence.commit).slice(0, 7)) : null,
          ticket.risk ? h('span', { key: 'k', style: { fontSize: 10, color: T.faint } }, ticket.risk) : null,
          h(Pill, { key: 's', label: meta.label, color: meta.color }),
          h('span', { key: 'a', style: { fontSize: 10, color: T.faint } }, expanded ? '▾' : '▸'),
        ]),
        expanded
          ? h('div', { key: 'body', style: { padding: '4px 4px 10px 42px' } }, h(TicketDetails, { ticket, evidence, onCopy }))
          : null,
      ])
    }

    function KanbanColumns({ tickets, evidenceByRef, expanded, onToggle, onCopy }) {
      const grouped = new Map(groupTickets(tickets).map((g) => [g.key, g.items]))
      const cols = KANBAN_COLUMNS.filter((col) => {
        const count = grouped.get(col.key)?.length ?? 0
        if (col.key === 'dropped' || col.key === 'refine' || col.key === 'blocked') return count > 0
        return true
      })
      return h('div', { style: { display: 'flex', gap: 10, overflowX: 'auto', paddingBottom: 6, alignItems: 'flex-start' } },
        cols.map((col) => {
          const items = grouped.get(col.key) ?? []
          return h('div', {
            key: col.key,
            style: {
              minWidth: 210, maxWidth: 260, flex: '1 0 210px',
              background: T.card, border: `1px solid ${T.border}`, borderRadius: 8, padding: 8,
              display: 'flex', flexDirection: 'column', gap: 6,
            },
          }, [
            h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 6, padding: '2px 2px 4px' } }, [
              h('span', { key: 'd', style: { width: 7, height: 7, borderRadius: '50%', background: col.color } }),
              h('span', { key: 'l', style: { fontSize: 12, fontWeight: 600, flex: 1 } }, col.label),
              h('span', { key: 'n', style: { fontSize: 11, color: T.faint, fontVariantNumeric: 'tabular-nums' } }, String(items.length)),
            ]),
            items.length === 0
              ? h('div', { key: 'empty', style: { fontSize: 11, color: T.faint, padding: '8px 4px', textAlign: 'center' } }, '空')
              : items.map((ticket) => {
                const isOpen = expanded === ticket.ref
                const ev = evidenceByRef.get(ticket.ref)
                return h('div', {
                  key: ticket.ref,
                  id: `bmad-ticket-${ticket.ref}`,
                  style: {
                    background: T.panel, border: `1px solid ${isOpen ? T.brand : T.border}`, borderRadius: 7,
                    padding: '7px 9px', display: 'flex', flexDirection: 'column', gap: 4,
                  },
                }, [
                  h('button', {
                    key: 'btn', type: 'button', onClick: () => onToggle(ticket.ref),
                    style: {
                      border: 'none', background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer',
                      color: T.text, font: 'inherit', display: 'flex', flexDirection: 'column', gap: 3, width: '100%',
                    },
                  }, [
                    h('div', { key: 'top', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
                      h('span', { key: 'r', style: { fontSize: 10, color: T.faint, fontVariantNumeric: 'tabular-nums' } }, ticket.ref),
                      ticket.risk ? h('span', { key: 'k', style: { fontSize: 10, color: T.faint } }, ticket.risk) : null,
                      ticket.hitl ? h('span', { key: 'h', style: { fontSize: 9, color: T.warn, border: `1px solid ${T.warn}`, borderRadius: 4, padding: '0 3px' } }, 'HITL') : null,
                      ev?.commit ? h('span', { key: 'cm', style: { marginLeft: 'auto', fontFamily: 'ui-monospace, monospace', fontSize: 10, color: T.brand } }, String(ev.commit).slice(0, 7)) : null,
                    ]),
                    h('div', { key: 't', style: { fontSize: 12, lineHeight: '17px', fontWeight: 500 } }, ticket.title),
                    ticket.epic ? h('div', { key: 'e', style: { fontSize: 10, color: T.faint } }, ticket.epic) : null,
                  ]),
                  isOpen ? h('div', { key: 'det', style: { marginTop: 4, paddingTop: 6, borderTop: `1px solid ${T.border}` } },
                    h(TicketDetails, { ticket, evidence: ev, onCopy })) : null,
                ])
              }),
          ])
        }))
    }

    function Board({ board, tickets, evidenceByRef, expanded, onToggle, onCopy }) {
      const [view, setView] = React.useState('epic')
      const [onlyOpen, setOnlyOpen] = React.useState(false)
      const [collapsedEpics, setCollapsedEpics] = React.useState({})
      const { initiative, totals, counts, ready, gaps } = board
      const percent = totals.tickets === 0 ? 0 : Math.round((totals.done / totals.tickets) * 100)
      const activeInProgress = (tickets ?? []).filter((t) => t.state === 'in-progress' && !isTicketBlocked(t)).length
      const chips = [
        activeInProgress ? ['进行中', activeInProgress, T.brand] : null,
        counts['in-review'] ? ['评审中', counts['in-review'], T.warn] : null,
        counts.done ? ['完成', counts.done, T.ok] : null,
        counts.blocked ? ['阻塞', counts.blocked, T.danger] : null,
        (gaps.unrefined.length + gaps.unrefinedEpics.length) > 0
          ? ['待细化', gaps.unrefined.length + gaps.unrefinedEpics.length, T.warn] : null,
        gaps.emptyEpics.length > 0 ? ['空 epic', gaps.emptyEpics.length, T.warn] : null,
      ].filter(Boolean)

      const jumpToTicket = (ref) => {
        onToggle(ref)
        try {
          setTimeout(() => {
            const el = typeof document !== 'undefined' ? document.getElementById(`bmad-ticket-${ref}`) : null
            el?.scrollIntoView?.({ behavior: 'smooth', block: 'center' })
          }, 40)
        } catch { /* non-browser test env */ }
      }

      const visibleTickets = onlyOpen ? (tickets ?? []).filter((t) => !isTicketFinished(t)) : (tickets ?? [])

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
        h('div', { key: 'i', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '10px 12px', background: T.card } }, [
          h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, [
            h('span', { key: 'n', style: { fontSize: 12, fontWeight: 600 } },
              initiative ? `${initiative.type ?? 'initiative'} · ${initiative.folder}` : '看板'),
            h('span', { key: 'c', style: { fontSize: 10, color: T.desc } }, `${totals.epics} 个 epic · ${totals.tickets} 张 ticket`),
            h('div', { key: 'ctl', style: { marginLeft: 'auto', display: 'flex', gap: 4, alignItems: 'center' } }, [
              h(Btn, { key: 've', small: true, primary: view === 'epic', onClick: () => setView('epic') }, '按 Epic'),
              h(Btn, { key: 'vk', small: true, primary: view === 'kanban', onClick: () => setView('kanban') }, '按状态分列'),
              h(Btn, { key: 'oo', small: true, primary: onlyOpen, onClick: () => setOnlyOpen((v) => !v) }, onlyOpen ? '仅未完成 ✓' : '仅未完成'),
            ]),
          ]),
          h('div', { key: 'b', style: { display: 'flex', alignItems: 'center', gap: 8, marginTop: 6 } }, [
            h(Bar, { key: 'bar', percent }),
            h('span', { key: 'p', style: { fontSize: 11, color: T.desc, fontVariantNumeric: 'tabular-nums' } }, `${totals.done}/${totals.tickets} · ${percent}%`),
          ]),
          chips.length > 0 ? h('div', { key: 'chips', style: { display: 'flex', gap: 6, flexWrap: 'wrap', marginTop: 8 } },
            chips.map(([label, value, color]) => h(Pill, { key: label, label: `${label} ${value}`, color }))) : null,
        ]),
        h('div', { key: 'n', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px' } }, [
          h('div', { key: 'l', style: { fontSize: 10, color: T.faint, marginBottom: 4 } }, '下一张可开工（ready_to_start）'),
          ready.length === 0
            ? h('div', { key: 'e', style: { fontSize: 11, color: T.desc } },
              totals.tickets === 0 ? '还没有 ticket。' : '没有可开工的 ticket：先细化，或都已完成。')
            : h('div', { key: 'r', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, ready.map((ticket) => h('button', {
              key: ticket.ref,
              type: 'button',
              onClick: () => jumpToTicket(ticket.ref),
              title: ticket.title,
              style: {
                border: `1px solid ${T.brand}`, background: 'transparent', color: T.brand,
                borderRadius: 999, padding: '2px 9px', fontSize: 11, cursor: 'pointer',
              },
            }, `${ticket.ref} · ${ticket.title}`))),
        ]),
        view === 'kanban'
          ? h(KanbanColumns, { key: 'kb', tickets: visibleTickets, evidenceByRef, expanded, onToggle, onCopy })
          : h('div', { key: 'epics', style: { display: 'flex', flexDirection: 'column', gap: 10 } },
            board.epics.map((epic) => {
              const isCollapsed = collapsedEpics[epic.slug] === true
              const epicTickets = onlyOpen ? epic.tickets.filter((t) => !isTicketFinished(t)) : epic.tickets
              return h('div', {
                key: epic.slug,
                style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px' },
              }, [
                h('button', {
                  key: 'h', type: 'button',
                  onClick: () => setCollapsedEpics((prev) => ({ ...prev, [epic.slug]: !prev[epic.slug] })),
                  style: {
                    display: 'flex', alignItems: 'center', gap: 8, marginBottom: isCollapsed ? 0 : 4, flexWrap: 'wrap',
                    width: '100%', textAlign: 'left', border: 'none', background: 'transparent', padding: 0, cursor: 'pointer', color: T.text, font: 'inherit',
                  },
                }, [
                  h('span', { key: 'ar', style: { fontSize: 10, color: T.faint } }, isCollapsed ? '▸' : '▾'),
                  h('span', { key: 'n', style: { fontSize: 12, fontWeight: 600 } }, `${epic.id ?? '·'} ${epic.slug}`),
                  h('span', { key: 'c', style: { fontSize: 10, color: T.desc } }, `${epic.counts.done}/${epic.counts.total}`),
                  epic.refined === false ? h(Pill, { key: 'r', label: '待细化', color: T.warn }) : null,
                  epic.counts.blocked > 0 ? h(Pill, { key: 'b', label: `阻塞 ${epic.counts.blocked}`, color: T.danger }) : null,
                  epic.awaitingClosure ? h(Pill, { key: 'w', label: '等你确认关闭', color: T.warn }) : null,
                  epic.closed ? h(Pill, { key: 'x', label: epic.status === 'dropped' ? '已放弃' : '已关闭', color: T.ok }) : null,
                ]),
                !isCollapsed && epic.counts.total > 0 ? h('div', { key: 'bar', style: { marginBottom: 4 } },
                  h(Bar, { percent: Math.round((epic.counts.done / epic.counts.total) * 100) })) : null,
                !isCollapsed
                  ? (epicTickets.length === 0
                    ? h('div', { key: 'e', style: { fontSize: 11, color: T.faint, padding: '4px 0' } },
                      epic.tickets.length === 0 ? '这个 epic 还没有 story' : '没有未完成的 ticket')
                    : epicTickets.map((ticket) => h(TicketRow, {
                      key: ticket.ref,
                      ticket,
                      evidence: evidenceByRef.get(ticket.ref),
                      expanded: expanded === ticket.ref,
                      onToggle: () => onToggle(ticket.ref),
                      onCopy,
                    })))
                  : null,
              ])
            })),
      ])
    }

    function StopLoopControl({ projectId, run, onStopped }) {
      const [confirming, setConfirming] = React.useState(false)
      const [needsForce, setNeedsForce] = React.useState(false)
      const [busy, setBusy] = React.useState(false)
      const [err, setErr] = React.useState('')

      const isLive = run?.status === 'running' || run?.status === 'paused' || run?.status === 'awaiting-operator'
      if (!isLive) return null

      const doStop = async (force) => {
        setBusy(true)
        setErr('')
        const res = await postAction({ action: 'stop_loop', id: projectId, force })
        setBusy(false)
        if (res.ok) {
          setConfirming(false)
          setNeedsForce(false)
          onStopped?.(res.body?.message ?? '已停止 loop。')
        } else {
          setErr(res.body?.error ?? `停止失败（HTTP ${res.status}）`)
          if (res.body?.needsForce) setNeedsForce(true)
        }
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
        h('div', { key: 'row', style: { display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' } }, [
          !confirming
            ? h(Btn, { key: 'ask', small: true, onClick: () => { setConfirming(true); setErr(''); setNeedsForce(false) } }, '停止 loop')
            : needsForce
              ? [
                h(Btn, { key: 'force', small: true, danger: true, disabled: busy, onClick: () => void doStop(true) }, busy ? '停止中…' : '强制停止'),
                h(Btn, { key: 'cancel', small: true, disabled: busy, onClick: () => { setConfirming(false); setNeedsForce(false); setErr('') } }, '取消'),
              ]
              : [
                h('span', { key: 'q', style: { fontSize: 11, color: T.warn } }, '确认停止当前 loop？（当前 ticket 不会标为完成）'),
                h(Btn, { key: 'go', small: true, danger: true, disabled: busy, onClick: () => void doStop(false) }, busy ? '停止中…' : '确认停止'),
                h(Btn, { key: 'cancel', small: true, disabled: busy, onClick: () => { setConfirming(false); setErr('') } }, '取消'),
              ],
        ]),
        err ? h('div', { key: 'e', style: { fontSize: 11, color: T.danger } }, err) : null,
      ])
    }

    function ArtifactsView({ project, artifacts, onCopy }) {
      const [docTab, setDocTab] = React.useState('task')
      const data = artifacts.data
      const git = data?.git ?? { branch: null, dirtyCount: 0, commits: [] }
      const retros = data?.retrospectives ?? []

      let activeDoc = null
      if (docTab === 'task') activeDoc = data?.taskDoc ?? null
      else if (docTab === 'deferred') activeDoc = data?.deferredDoc ?? null
      else if (docTab.startsWith('retro:')) {
        const idx = Number(docTab.slice(6))
        activeDoc = retros[idx] ?? null
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, fontSize: 12 } }, [
        h('div', { key: 'meta', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '10px 12px', background: T.card, display: 'flex', flexDirection: 'column', gap: 6 } }, [
          h('div', { key: 'g', style: { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' } }, [
            git.branch ? h(Tag, { key: 'br', color: T.brand, label: `分支 ${git.branch}` }) : null,
            h(Tag, { key: 'dt', color: git.dirtyCount > 0 ? T.warn : T.ok, label: git.dirtyCount > 0 ? `未提交 ${git.dirtyCount} 处` : '工作区干净' }),
            project.adopted ? h(Tag, { key: 'ad', label: '已有仓库' }) : null,
            h('span', { key: 'tm', style: { marginLeft: 'auto', fontSize: 10, color: T.faint } },
              `创建 ${formatLocalTime(project.createdAt, 'short')} · 更新 ${formatLocalTime(project.updatedAt, 'short')}`),
          ]),
          h('div', { key: 'p', style: { fontSize: 11, color: T.desc, wordBreak: 'break-all' } }, `项目路径：${project.path}`),
          project.summary ? h('div', { key: 's', style: { fontSize: 11, color: T.text, lineHeight: '17px' } }, `交付摘要：${project.summary}`) : null,
        ]),

        artifacts.loading && !data ? h('div', { key: 'l', style: { fontSize: 11, color: T.desc } }, '读取项目文档与提交记录中…') : null,
        artifacts.error ? h('div', { key: 'err', style: { fontSize: 11, color: T.danger } }, `读取失败：${artifacts.error}`) : null,

        h('div', { key: 'docs', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 8 } }, [
          h('div', { key: 'tabs', style: { display: 'flex', gap: 6, flexWrap: 'wrap', alignItems: 'center' } }, [
            h(Btn, { key: 'task', small: true, primary: docTab === 'task', onClick: () => setDocTab('task') },
              `TASK.md${data?.taskDoc ? '' : '（无）'}`),
            h(Btn, { key: 'def', small: true, primary: docTab === 'deferred', onClick: () => setDocTab('deferred') },
              `遗留台账${data?.deferredDoc ? '' : '（无）'}`),
            ...retros.map((r, idx) => h(Btn, {
              key: `r-${idx}`, small: true, primary: docTab === `retro:${idx}`, onClick: () => setDocTab(`retro:${idx}`),
            }, `回顾：${r.epic}${r.verdict ? ` (${r.verdict})` : ''}`)),
          ]),
          activeDoc
            ? h('div', { key: 'body', style: { display: 'flex', flexDirection: 'column', gap: 4 } }, [
              h('div', { key: 'path', style: { display: 'flex', alignItems: 'center', gap: 8, fontSize: 10, color: T.faint } }, [
                h('span', { key: 'p' }, activeDoc.path),
                activeDoc.verdict ? h(Tag, { key: 'v', color: activeDoc.verdict === 'rejected' ? T.danger : T.ok, label: `结论 ${activeDoc.verdict}` }) : null,
                activeDoc.truncated ? h('span', { key: 'tr', style: { color: T.warn } }, '（内容较长，仅展示前段）') : null,
              ]),
              h('pre', {
                key: 'pre',
                style: {
                  margin: 0, padding: '10px 12px', borderRadius: 6, background: T.card, border: `1px solid ${T.border}`,
                  fontFamily: 'ui-monospace, monospace', fontSize: 11, lineHeight: '17px', color: T.text,
                  whiteSpace: 'pre-wrap', wordBreak: 'break-word', maxHeight: 360, overflowY: 'auto',
                },
              }, activeDoc.content),
            ])
            : h('div', { key: 'none', style: { fontSize: 11, color: T.faint, padding: '8px 0' } },
              docTab === 'task'
                ? (project.adopted ? '接入的已有仓库不会自动创建 TASK.md。' : '还没有 TASK.md。')
                : '这个项目目前没有遗留台账（deferred-work.md）。'),
        ]),

        h('div', { key: 'commits', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6 } }, [
          h('div', { key: 'h', style: { fontSize: 11, fontWeight: 600, color: T.text } }, `最近提交（${git.commits.length}）`),
          git.commits.length === 0
            ? h('div', { key: 'e', style: { fontSize: 11, color: T.faint } }, '没有读到 git 提交记录。')
            : git.commits.map((commit) => h('div', {
              key: commit.sha,
              style: { display: 'flex', alignItems: 'baseline', gap: 8, fontSize: 11, borderBottom: `1px solid ${T.border}`, paddingBottom: 4 },
            }, [
              h('button', {
                key: 's', type: 'button', onClick: () => onCopy(commit.sha), title: `复制 ${commit.sha}`,
                style: {
                  border: 'none', background: 'transparent', padding: 0, cursor: 'pointer',
                  fontFamily: 'ui-monospace, monospace', fontSize: 11, color: T.brand, flexShrink: 0,
                },
              }, commit.short),
              h('span', { key: 'm', style: { flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: T.text } }, commit.subject),
              h('span', { key: 'a', style: { fontSize: 10, color: T.faint, whiteSpace: 'nowrap' } }, commit.author),
              h('span', { key: 't', style: { fontSize: 10, color: T.faint, whiteSpace: 'nowrap', fontVariantNumeric: 'tabular-nums' } }, formatLocalTime(commit.at, 'short')),
            ])),
        ]),
      ])
    }

    function Detail({ project, detail, error, loading, onOpenSession, onCopy, onRetry, onRefreshAll, onFlash, message }) {
      const [tab, setTab] = React.useState('overview')
      const [expanded, setExpanded] = React.useState(null)
      const [artifactsTick, setArtifactsTick] = React.useState(0)
      const [archiveConfirm, setArchiveConfirm] = React.useState(false)
      const [archiveBusy, setArchiveBusy] = React.useState(false)
      const artifacts = useArtifacts(project.id, tab === 'files', artifactsTick)

      const status = STATUS[detail?.status ?? project.status] ?? STATUS.created
      const progress = detail?.progress ?? project.progress ?? { planned: false }
      const run = detail?.run ?? project.loop ?? {}
      // Prefer the fresher detail.sessionId (derived from run.owner) over the overview snapshot.
      const sessionId = detail?.sessionId ?? project.sessionId ?? null
      const sessionSource = detail?.sessionSource ?? (sessionId ? 'recorded' : null)
      const candidates = detail?.sessionCandidates ?? []
      const sessionStatus = detail?.sessionStatus ?? 'unknown'
      const sMeta = sessionMeta(sessionStatus)
      const tickets = detail?.tickets ?? []
      const needs = detail?.inbox ?? project.inbox ?? []
      const subagents = detail?.subagents ?? []
      const currentAgents = subagents.filter((agent) => agent.current)
      const completed = Array.isArray(run.completed) ? run.completed : []
      const evidenceByRef = new Map(completed.filter((c) => c.ref).map((c) => [c.ref, c]))
      const singleShot = !progress.planned && (detail?.mode ?? project.mode) === 'bmad'
      const isArchived = (detail?.status ?? project.status) === 'archived'

      const grouped = groupTickets(tickets)
      const board = detail?.board ?? null

      // Accurate non-overlapping stats (blocked tickets have state='in-progress' in tickets.py).
      const blockedCount = tickets.filter(isTicketBlocked).length
      const inProgressCount = tickets.length > 0
        ? tickets.filter((t) => t.state === 'in-progress' && !isTicketBlocked(t)).length
        : (progress.inProgress ?? 0)
      const reviewCount = tickets.length > 0
        ? tickets.filter((t) => !isTicketBlocked(t) && (t.status === 'in-review' || t.state === 'review')).length
        : (progress.review ?? 0)
      const todoCount = tickets.length > 0
        ? tickets.filter((t) => !isTicketBlocked(t) && (t.state === 'backlog' || t.state === 'ready')).length
        : ((progress.backlog ?? 0) + (progress.ready ?? 0))
      const doneCount = progress.done ?? tickets.filter((t) => t.state === 'done').length

      const handleRefresh = () => {
        onRetry(true)
        setArtifactsTick((v) => v + 1)
        onRefreshAll(true)
      }

      const handleArchiveToggle = async () => {
        setArchiveBusy(true)
        const res = await postAction({ action: isArchived ? 'unarchive' : 'archive', id: project.id })
        setArchiveBusy(false)
        setArchiveConfirm(false)
        if (res.ok) {
          onFlash(res.body?.message ?? (isArchived ? '已取消归档。' : '已归档。'))
          onRefreshAll(true)
          onRetry(true)
        } else {
          onFlash(res.body?.error ?? `操作失败（HTTP ${res.status}）`)
        }
      }

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 } }, [
        h('header', { key: 'h', style: { display: 'flex', alignItems: 'flex-start', gap: 8, flexWrap: 'wrap' } }, [
          h('div', { key: 't', style: { flex: 1, minWidth: 180 } }, [
            h('div', { key: 'nr', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
              h('span', { key: 'n', style: { fontSize: 15, fontWeight: 600, color: T.text } }, project.name ?? project.title),
              h(Pill, { key: 's', label: status.label, color: status.color }),
              h(Tag, { key: 'm', label: (detail?.mode ?? project.mode) === 'loop' ? 'loop 模式' : 'bmad 模式' }),
              (detail?.adopted ?? project.adopted) ? h(Tag, { key: 'ad', label: '已有仓库' }) : null,
            ]),
            project.name && project.name !== project.title
              ? h('div', { key: 'o', style: { fontSize: 11, color: T.desc, marginTop: 2 } }, project.title)
              : null,
            h('div', { key: 'p', title: project.path, style: { fontSize: 10, color: T.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', marginTop: 2 } }, project.path),
          ]),
          h('div', { key: 'acts', style: { display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' } }, [
            h('span', {
              key: 'ss',
              title: detail?.sessionTitle ?? (sessionSource === 'matched' ? '按项目目录匹配到的历史会话' : ''),
              style: { fontSize: 11, color: sMeta.color, whiteSpace: 'nowrap' },
            }, sessionId ? `会话：${sMeta.label}${sessionSource === 'matched' ? '（历史）' : ''}` : '会话：未关联'),
            !sessionId && candidates.length > 0
              ? h('select', {
                key: 'pick',
                title: '选择这个项目的历史会话',
                defaultValue: '',
                onChange: (event) => { if (event.target.value) onOpenSession(event.target.value) },
                style: { maxWidth: 190, fontSize: 11, padding: '3px 6px', borderRadius: 6, border: `1px solid ${T.border}`, background: T.panel, color: T.text },
              }, [h('option', { key: 'none', value: '' }, `选择历史会话（${candidates.length}）`), ...candidates.map((candidate) => h('option', {
                key: candidate.id,
                value: candidate.id,
              }, `${candidate.title ?? candidate.id}${candidate.archived ? '（已归档）' : ''}`))])
              : h(Btn, {
                key: 'o', primary: true, disabled: !sessionId,
                title: sessionId ? (sessionSource === 'matched' ? '打开按目录匹配到的历史会话' : '在 DSH 主区域打开这个会话') : '该项目还没有关联会话',
                onClick: () => onOpenSession(sessionId),
              }, '打开会话'),
            h(Btn, { key: 'rf', onClick: handleRefresh, title: '立即刷新当前项目与列表' }, '刷新'),
            h(Btn, { key: 'c', onClick: () => onCopy(project.path), title: '复制项目路径' }, '复制路径'),
            isArchived
              ? h(Btn, { key: 'ua', disabled: archiveBusy, onClick: () => void handleArchiveToggle() }, archiveBusy ? '处理中…' : '取消归档')
              : archiveConfirm
                ? [
                  h(Btn, { key: 'ac', danger: true, disabled: archiveBusy, onClick: () => void handleArchiveToggle() }, archiveBusy ? '归档中…' : '确认归档'),
                  h(Btn, { key: 'ax', disabled: archiveBusy, onClick: () => setArchiveConfirm(false) }, '取消'),
                ]
                : h(Btn, { key: 'ar', onClick: () => setArchiveConfirm(true), title: '归档隐藏该项目（不删本地文件）' }, '归档'),
          ]),
        ]),

        h('div', { key: 'tabs', style: { display: 'flex', gap: 4, borderBottom: `1px solid ${T.border}` } },
          [['overview', '概览'], ['board', '看板'], ['run', '运行'], ['files', '交付与文件']].map(([key, label]) =>
            h('button', {
              key, type: 'button', onClick: () => setTab(key),
              style: {
                border: 'none', background: 'transparent', cursor: 'pointer', padding: '6px 12px',
                fontSize: 12, fontWeight: tab === key ? 600 : 400, color: tab === key ? T.text : T.desc,
                borderBottom: `2px solid ${tab === key ? T.brand : 'transparent'}`, marginBottom: -1,
              },
            }, label))),

        message ? h('div', { key: 'm', style: { fontSize: 11, color: T.brand } }, message) : null,
        error ? h('div', { key: 'e', style: { fontSize: 11, color: T.danger, display: 'flex', gap: 8, alignItems: 'center' } }, [
          h('span', { key: 'm' }, `详情读取失败：${error}`),
          h(Btn, { key: 'r', small: true, onClick: () => onRetry(true), title: '重新读取详情' }, '重试'),
        ]) : null,
        loading && detail === undefined ? h('div', { key: 'l', style: { fontSize: 11, color: T.desc } }, '加载中…') : null,

        tab === 'overview' ? h('div', { key: 'ov', style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
          ...needs.map((item, index) => h(InboxItem, { key: `need-${index}`, item, onOpenSession })),
          currentAgents.length > 0
            ? h('div', { key: 'agents', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px' } }, [
              h('div', { key: 't', style: { fontSize: 10, color: T.faint, marginBottom: 4 } }, `正在做 ticket ${run.current ?? ''} 的 subagent`),
              ...currentAgents.map((agent) => h(SubagentRow, { key: agent.id, agent, onOpen: onOpenSession })),
            ])
            : null,
          singleShot
            ? h('div', { key: 'ss-card', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '10px 12px', background: T.card, fontSize: 12, color: T.desc } },
              '单次构建项目（未拆分 ticket 树）。可在「交付与文件」查看 TASK.md 和提交记录。')
            : h('div', { key: 'p', style: { display: 'flex', alignItems: 'center', gap: 10 } }, [
              h(Bar, { key: 'b', percent: progress.planned ? progress.percent : 0 }),
              h('span', { key: 'n', style: { fontSize: 12, color: T.desc, fontVariantNumeric: 'tabular-nums' } },
                progress.planned ? `${progress.done}/${progress.total} · ${progress.percent}%` : '未规划'),
            ]),
          !singleShot
            ? h('div', { key: 'grid', style: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(84px, 1fr))', gap: 8 } },
              [
                ['进行中', inProgressCount, T.brand],
                ['评审中', reviewCount, T.warn],
                ['待办', todoCount, T.desc],
                ['已完成', doneCount, T.ok],
                ['阻塞', blockedCount, blockedCount > 0 ? T.danger : T.faint],
              ].map(([label, value, color]) =>
                h('div', { key: label, style: { background: T.card, border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 10px' } }, [
                  h('div', { key: 'v', style: { fontSize: 16, fontWeight: 600, color, fontVariantNumeric: 'tabular-nums' } }, String(value)),
                  h('div', { key: 'l', style: { fontSize: 10, color: T.desc } }, label),
                ])))
            : null,
          h('div', { key: 'run', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '10px 12px', display: 'flex', flexDirection: 'column', gap: 6, fontSize: 12, color: T.desc } }, [
            h('div', { key: 'a', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, [
              h('span', { key: 't', style: { color: T.text, fontWeight: 500 } }, `运行：${runLabel(run.status)}${run.current ? ` · 当前 ticket ${run.current}` : ''}`),
              run.count > 0 ? h('span', { key: 'c', style: { fontSize: 11 } }, `本轮落地 ${run.count} 张${run.max ? `（上限 ${run.max}）` : ''}`) : null,
            ]),
            run.failed ? h('div', { key: 'b', style: { color: T.danger, fontSize: 11 } }, `最近失败：${run.failed}`) : null,
            project.summary ? h('div', { key: 'c', style: { fontSize: 11, color: T.text, lineHeight: '18px' } }, `结论：${project.summary}`) : null,
            h(StopLoopControl, {
              key: 'st', projectId: project.id, run,
              onStopped: (msg) => { onFlash(msg); onRefreshAll(true); onRetry(true) },
            }),
          ]),
          (detail?.journal ?? []).length > 0
            ? h('div', { key: 'j', style: { fontSize: 11, color: T.desc } }, [
              h('div', { key: 't', style: { color: T.faint, marginBottom: 4 } }, '最近事件'),
              ...[...(detail?.journal ?? [])].slice(-5).reverse().map((entry, index) =>
                h('div', { key: index, style: { display: 'flex', gap: 8, fontSize: 11, lineHeight: '19px' } }, [
                  h('span', { key: 'tm', style: { fontFamily: 'ui-monospace, monospace', fontSize: 10, color: T.faint, flexShrink: 0 } }, formatLocalTime(entry.at, 'time')),
                  h('span', { key: 'ev', style: { color: T.text, fontWeight: 500, flexShrink: 0 } }, journalLabel(entry.event)),
                  entry.ticket ? h('span', { key: 'tk', style: { color: T.brand } }, `ticket ${entry.ticket}`) : null,
                  entry.reason ? h('span', { key: 'rs', style: { color: T.desc, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, entry.reason) : null,
                ])),
            ])
            : null,
        ]) : null,

        tab === 'board' ? h('div', { key: 'bd', style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
          detail?.ticketsError ? h('div', { key: 'te', style: { fontSize: 11, color: T.danger } }, `看板读取失败：${detail.ticketsError}`) : null,
          board
            ? h(Board, { board, tickets, evidenceByRef, expanded, onToggle: (ref) => setExpanded(expanded === ref ? null : ref), onCopy })
            : grouped.length === 0
              ? h('div', { key: 'empty2', style: { fontSize: 12, color: T.desc, padding: '12px 0' } },
                detail === undefined && loading ? '加载中…' : '还没有 ticket。用 bmad-agent-po 规划，或直接在会话里让 agent 拆 ticket。')
              : grouped.map((group) => h('div', { key: group.key, style: { marginBottom: 8 } }, [
                h('div', { key: 'h', style: { fontSize: 11, color: group.color, margin: '6px 0 2px' } }, `${group.label} · ${group.items.length}`),
                ...group.items.map((ticket) => h(TicketRow, {
                  key: ticket.ref,
                  ticket,
                  evidence: evidenceByRef.get(ticket.ref),
                  expanded: expanded === ticket.ref,
                  onToggle: () => setExpanded(expanded === ticket.ref ? null : ticket.ref),
                  onCopy,
                })),
              ])),
        ]) : null,

        tab === 'run' ? h('div', { key: 'rn', style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12 } }, [
          h('div', { key: 'head', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '10px 12px', background: T.card, display: 'flex', flexDirection: 'column', gap: 6 } }, [
            h('div', { key: 's', style: { color: run.status === 'done' ? T.ok : run.status === 'paused' ? T.warn : T.text, fontWeight: 500 } },
              `运行状态：${runLabel(run.status)} · 本轮落地 ${run.count ?? 0} 张${run.max ? `（上限 ${run.max}）` : ''}${run.current ? ` · 当前 ticket ${run.current}` : ''}${run.deferred ? ` · 搁置 ${run.deferred}` : ''}`),
            run.failed ? h('div', { key: 'f', style: { color: T.danger, fontSize: 11 } }, `失败原因：${run.failed}`) : null,
            Object.keys(run.attempts ?? {}).length > 0
              ? h('div', { key: 'at', style: { color: T.desc, fontSize: 11 } }, `重试计数：${Object.entries(run.attempts).map(([ref, n]) => `${ref} × ${n}`).join(' · ')}`)
              : null,
            h(StopLoopControl, {
              key: 'st', projectId: project.id, run,
              onStopped: (msg) => { onFlash(msg); onRefreshAll(true); onRetry(true) },
            }),
          ]),

          h('div', { key: 'landed', style: { display: 'flex', flexDirection: 'column', gap: 6 } }, [
            h('div', { key: 't', style: { fontSize: 11, color: T.faint } }, `本轮已落地 ticket 证据（${completed.length}）`),
            completed.length === 0
              ? h('div', { key: 'e', style: { fontSize: 11, color: T.desc } }, '本轮还没有落地的 ticket。')
              : completed.map((item, idx) => h('div', {
                key: `${item.ref ?? idx}-${idx}`,
                style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 10px' },
              }, [
                h('div', { key: 'h', style: { fontSize: 12, fontWeight: 600, color: T.text } }, `ticket ${item.ref ?? '?'} · ${item.title ?? ''}`),
                h(EvidenceSummary, { key: 'ev', evidence: item, onCopy }),
              ])),
          ]),

          (run.setAside ?? []).length > 0
            ? h('div', { key: 'sa2', style: { border: `1px solid ${T.warn}`, borderRadius: 8, padding: '8px 10px', fontSize: 11, color: T.desc } }, [
              h('div', { key: 't', style: { fontWeight: 600, color: T.warn, marginBottom: 4 } }, '已搁置并保留现场的 ticket'),
              ...(run.setAside ?? []).map((item, idx) => h('div', { key: idx },
                `ticket ${item.ref}：${item.reason ?? '已搁置'}${item.preserved?.length ? `（保留在 ${item.preserved.join('、')}）` : ''}`)),
            ])
            : null,

          h('div', { key: 'sa', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px' } }, [
            h('div', { key: 't', style: { fontSize: 11, color: T.faint, marginBottom: 4 } }, `subagent（${subagents.length}）`),
            subagents.length === 0
              ? h('div', { key: 'e', style: { fontSize: 11, color: T.desc } }, sessionId ? '这个会话还没有派过 subagent。' : '没有关联会话，读不到 subagent。')
              : subagents.map((agent) => h(SubagentRow, { key: agent.id, agent, onOpen: onOpenSession })),
          ]),

          h('div', { key: 'j', style: { fontSize: 11, color: T.desc } }, [
            h('div', { key: 't', style: { color: T.faint, marginBottom: 4 } }, '运行日志（最近 20 条，最新在上）'),
            ...[...(detail?.journal ?? [])].reverse().map((entry, index) =>
              h('div', { key: index, style: { display: 'flex', gap: 8, fontSize: 11, lineHeight: '19px', borderBottom: `1px solid ${T.border}`, padding: '2px 0' } }, [
                h('span', { key: 'tm', style: { fontFamily: 'ui-monospace, monospace', fontSize: 10, color: T.faint, flexShrink: 0 } }, formatLocalTime(entry.at, 'datetime')),
                h('span', { key: 'ev', style: { color: T.text, fontWeight: 500, flexShrink: 0 } }, journalLabel(entry.event)),
                entry.ticket ? h('span', { key: 'tk', style: { color: T.brand, flexShrink: 0 } }, `ticket ${entry.ticket}`) : null,
                entry.reason ? h('span', { key: 'rs', style: { color: T.desc } }, entry.reason) : null,
                entry.inherited ? h(Tag, { key: 'inh', label: '接手半成品·不计次' }) : null,
              ])),
          ]),
        ]) : null,

        tab === 'files' ? h(ArtifactsView, { key: 'fl', project, artifacts, onCopy }) : null,
      ])
    }

    function BmadHubPanel({ openSession: openSessionProp, onCopy: copyProp }) {
      const [filter, setFilter] = React.useState('all')
      const [query, setQuery] = React.useState('')
      const [overview, reloadOverview] = useOverview(filter === 'archived')
      const allProjects = overview.data?.projects ?? []
      const projects = filterProjects(allProjects, filter, query)
      const inbox = overview.data?.inbox ?? []
      const archivedCount = overview.data?.archivedCount ?? 0
      const [selectedId, setSelectedId] = React.useState(null)
      const selected = projects.find((project) => project.id === selectedId)
        ?? allProjects.find((project) => project.id === selectedId)
        ?? projects[0]
      const missing = selectedId !== null && !allProjects.some((project) => project.id === selectedId)
      const [detail, reloadDetail] = useDetail(selected?.id)
      const [message, setMessage] = React.useState('')

      const flash = (text, ms = 4000) => {
        setMessage(text)
        setTimeout(() => setMessage(''), ms)
      }

      const copy = async (value) => {
        const ok = await Promise.resolve(copyProp?.(value)).then((result) => result === true, () => false)
        flash(ok ? '已复制。' : `无法写剪贴板，请手动复制：${value}`)
        return ok
      }

      const openSession = async (target) => {
        if (!target) { flash('该项目还没有关联会话。'); return }
        const ok = openSessionProp?.(target) === true
        if (ok) { setMessage(''); return }
        const sessionId = typeof target === 'string' ? target : target.childSessionId
        const copied = await copy(sessionId)
        flash(copied
          ? '当前环境无法直接打开会话，已复制 session id。'
          : `无法打开会话，也复制失败，请手动复制：${sessionId}`, 6000)
      }

      return h('div', {
        style: {
          display: 'flex', height: '100%', boxSizing: 'border-box', background: T.panel, color: T.text,
          overflow: 'hidden',
        },
      }, [
        h('aside', {
          key: 'list',
          style: {
            width: 300, minWidth: 250, flexShrink: 0, borderRight: `1px solid ${T.border}`, display: 'flex',
            flexDirection: 'column', gap: 8, padding: '16px 12px', overflowY: 'auto',
          },
        }, [
          h('section', { key: 'inbox', 'aria-label': '待我处理', style: { display: 'flex', flexDirection: 'column', gap: 6, marginBottom: 4 } }, [
            h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
              h('h2', { key: 't', style: { margin: 0, fontSize: 13, fontWeight: 600 } }, inbox.length > 0 ? `待我处理 · ${inbox.length}` : '待我处理'),
              inbox.length === 0
                ? h('span', { key: 'e', style: { fontSize: 11, color: T.faint } }, overview.data ? '全部顺畅' : '…')
                : null,
            ]),
            ...inbox.map((item, index) => h(InboxItem, {
              key: `${item.projectId}:${item.kind}:${index}`,
              item,
              showProject: true,
              onSelect: () => setSelectedId(item.projectId),
              onOpenSession: openSession,
            })),
          ]),
          h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
            h('h2', { key: 't', style: { margin: 0, fontSize: 14, fontWeight: 600, flex: 1 } }, 'BMAD 项目'),
            h('span', { key: 'n', style: { fontSize: 11, color: T.desc } }, `${projects.length}`),
            h(Btn, {
              key: 'rf', small: true, disabled: overview.refreshing,
              onClick: () => void reloadOverview(true), title: '刷新项目列表',
            }, overview.refreshing ? '刷新中…' : '刷新'),
          ]),
          h('div', { key: 'flt', style: { display: 'flex', gap: 4, flexWrap: 'wrap' } }, [
            ['all', '全部'],
            ['active', '进行中'],
            ['done', '已完成'],
            ['archived', archivedCount > 0 ? `已归档 (${archivedCount})` : '已归档'],
          ].map(([key, label]) => h(Btn, {
            key, small: true, primary: filter === key, onClick: () => setFilter(key),
          }, label))),
          h('input', {
            key: 'q',
            type: 'search',
            value: query,
            placeholder: '搜索项目名或路径…',
            onChange: (event) => setQuery(event.target.value),
            style: {
              width: '100%', boxSizing: 'border-box', padding: '5px 8px', fontSize: 12,
              borderRadius: 6, border: `1px solid ${T.border}`, background: T.card, color: T.text,
            },
          }),
          overview.error ? h('div', { key: 'e', style: { fontSize: 11, color: T.danger } }, `读取失败：${overview.error}`) : null,
          overview.loading && allProjects.length === 0 ? h('div', { key: 'l', style: { fontSize: 11, color: T.desc } }, '加载中…') : null,
          projects.length === 0 && !overview.loading
            ? h('div', { key: 'empty', style: { fontSize: 12, color: T.desc, lineHeight: '18px', border: `1px dashed ${T.border}`, borderRadius: 8, padding: '14px' } },
              query.trim().length > 0 || filter !== 'all'
                ? '没有符合条件的项目。'
                : '还没有项目。在会话里说「用 BMAD 做一个…」，或让 agent 调用 bmad_task_init。')
            : projects.map((project) => h(ProjectRow, {
              key: project.id,
              project,
              active: project.id === selected?.id,
              onSelect: () => setSelectedId(project.id),
            })),
          overview.data?.env
            ? h('div', { key: 'env', style: { marginTop: 'auto', fontSize: 10, color: T.faint, paddingTop: 10 } },
              Object.entries(overview.data.env).map(([key, ok]) => `${key} ${ok ? '✓' : '×'}`).join(' · '))
            : null,
        ]),
        h('main', { key: 'main', style: { flex: 1, minWidth: 0, padding: '18px 22px', overflowY: 'auto' } },
          missing
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12, color: T.desc } }, [
              h('div', { key: 'm' }, '所选项目已不在列表（可能已归档，或超出显示上限）。'),
              h(Btn, { key: 'b', onClick: () => setSelectedId(null) }, '回到列表'),
            ])
            : selected
              ? h(Detail, {
                key: selected.id,
                project: selected,
                detail: detail.data,
                error: detail.error,
                loading: detail.loading,
                onOpenSession: openSession,
                onCopy: copy,
                onRetry: reloadDetail,
                onRefreshAll: reloadOverview,
                onFlash: flash,
                message,
              })
              : h('div', { style: { fontSize: 12, color: T.desc } }, '选择一个项目查看详情。')),
      ])
    }

    const inject = ['slots']

    function apply(ctx) {
      if (!ctx || !ctx.slots) return
      // The client context rejects undeclared service access, so capture the
      // workspace navigation verb through inject instead of reading ctx.uiWorkspace.
      let workspaceService
      try {
        ctx.inject?.(['uiWorkspace'], (sub) => {
          workspaceService = sub.uiWorkspace
          return () => { workspaceService = undefined }
        })
      } catch { /* older host: no navigation service */ }
      const openSession = (sessionId) => {
        try {
          if (!workspaceService?.openSession) return false
          const result = workspaceService.openSession(sessionId)
          return result === false ? false : true
        } catch {
          return false
        }
      }
      const onCopy = (value) => {
        try {
          const pending = navigator.clipboard?.writeText(String(value ?? ''))
          return pending ? Promise.resolve(pending).then(() => true, () => false) : false
        } catch {
          return false
        }
      }
      try {
        ctx.slots.inject('main', () => ctx.slots.inject('sidebar.panellist', () => {
          const stopMain = ctx.slots.register({
            name: 'main', key: 'bmad-hub', inject: () => ({ openSession, onCopy }),
          }, BmadHubPanel)
          let stopIcon
          try {
            stopIcon = ctx.slots.register({
              name: 'sidebar.panellist', id: 'bmad-hub', order: 12, label: () => 'BMAD',
            }, BmadHubIcon)
          } catch (error) {
            stopMain()
            throw error
          }
          return () => { stopIcon?.(); stopMain() }
        }))
      } catch (error) {
        console.warn('[dsh-bmad-orchestrator] 面板注册失败（不影响工具）', error)
      }
    }

    return { inject, apply, BmadHubPanel, BmadHubIcon, groupTickets, filterProjects, formatLocalTime, journalLabel }
  },
})
