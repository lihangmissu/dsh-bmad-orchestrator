/**
 * Browser half of the BMAD Hub: a master–detail panel.
 *
 * Left: every project, health at a glance. Right: the selected project's
 * tickets, loop run and journal, plus the jump back to its DSH session.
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
      built: { label: '已构建', color: '#7b61ff' },
      done: { label: '完成', color: T.ok },
      blocked: { label: '阻塞', color: T.danger },
      dropped: { label: '丢弃', color: T.faint },
    }

    function ticketMeta(ticket) {
      return TICKET_STATUS[ticket.status] ?? TICKET_STATUS[ticket.state] ?? { label: ticket.status || ticket.state || '—', color: T.desc }
    }

    /**
     * Group tickets for the Tickets tab.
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
        if (ticket.status === 'blocked' || ticket.blockedReason) add('blocked', '阻塞', T.danger, ticket)
        else if (ticket.refined === false) add('refine', '待细化', T.warn, ticket)
        else {
          const known = TICKET_STATES.find((state) => state.key === (ticket.state ?? 'backlog'))
          add(known?.key ?? 'other', known?.label ?? '其他', known?.color ?? T.desc, ticket)
        }
      }
      const order = ['in-progress', 'blocked', 'refine', 'review', 'backlog', 'done', 'dropped', 'other']
      return [...groups.values()].sort((left, right) => order.indexOf(left.key) - order.indexOf(right.key))
    }

    function useOverview() {
      const [state, setState] = React.useState({ loading: true })
      const load = React.useCallback(async () => {
        try {
          const response = await fetch('/bmad-hub/api/overview', { credentials: 'same-origin', headers: { accept: 'application/json' } })
          const body = await response.json()
          if (!response.ok) setState((previous) => ({ loading: false, error: body?.error ?? `HTTP ${response.status}`, data: previous.data }))
          else setState({ loading: false, data: body })
        } catch (error) {
          setState((previous) => ({ loading: false, error: String(error?.message ?? error), data: previous.data }))
        }
      }, [])
      React.useEffect(() => {
        let alive = true
        const tick = () => { if (alive) void load() }
        tick()
        const timer = setInterval(tick, 15000)
        return () => { alive = false; clearInterval(timer) }
      }, [load])
      return [state, load]
    }

    function useDetail(selectedId) {
      const [state, setState] = React.useState({ loading: false })
      const [version, setVersion] = React.useState(0)
      React.useEffect(() => {
        if (!selectedId) { setState({ loading: false }); return undefined }
        let alive = true
        let stopped = false
        let sequence = 0
        let controller
        const load = async () => {
          if (stopped) return
          controller?.abort()
          controller = new AbortController()
          const current = ++sequence
          try {
            const response = await fetch(`/bmad-hub/api/project?id=${encodeURIComponent(selectedId)}`, {
              credentials: 'same-origin', headers: { accept: 'application/json' }, signal: controller.signal,
            })
            const body = await response.json()
            if (!alive || current !== sequence) return
            if (response.status === 404) {
              stopped = true
              setState((previous) => ({ loading: false, error: '项目已不存在或已归档', data: previous.data, gone: true }))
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
        setState({ loading: true })
        void load()
        const timer = setInterval(load, 5000)
        return () => { alive = false; stopped = true; controller?.abort(); clearInterval(timer) }
      }, [selectedId, version])
      return [state, () => setVersion((value) => value + 1)]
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
          display: 'inline-flex', alignItems: 'center', gap: 4, padding: '1px 8px',
          borderRadius: 999, fontSize: 11, lineHeight: '18px', color,
          border: `1px solid ${color}`, whiteSpace: 'nowrap',
        },
      }, [h('span', { key: 'd', style: { width: 5, height: 5, borderRadius: '50%', background: color } }), label])
    }

    function Bar({ percent }) {
      const width = Math.max(0, Math.min(100, Number(percent) || 0))
      return h('div', { style: { height: 6, borderRadius: 999, background: T.card, overflow: 'hidden', flex: 1 } },
        h('div', { style: { width: `${width}%`, height: '100%', borderRadius: 999, background: width === 100 ? T.ok : T.brand, transition: 'width .3s ease' } }))
    }

    function Btn({ children, onClick, disabled, title, primary }) {
      return h('button', {
        onClick, disabled, title,
        style: {
          border: `1px solid ${primary ? T.brand : T.border}`,
          background: primary ? T.brand : 'transparent',
          color: primary ? '#fff' : T.text,
          borderRadius: 7, padding: '4px 10px', fontSize: 12,
          cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.5 : 1,
        },
      }, children)
    }

    function ProjectRow({ project, active, onSelect }) {
      const status = STATUS[project.status] ?? STATUS.created
      const progress = project.progress ?? { planned: false }
      const loop = project.loop ?? {}
      return h('button', {
        onClick: onSelect,
        'aria-pressed': active,
        style: {
          display: 'flex', flexDirection: 'column', gap: 6, width: '100%', textAlign: 'left',
          padding: '10px 12px', borderRadius: 8, cursor: 'pointer',
          background: active ? T.card : 'transparent',
          border: `1px solid ${active ? T.border : 'transparent'}`,
          color: T.text, font: 'inherit',
        },
      }, [
        h('div', { key: 'top', style: { display: 'flex', alignItems: 'center', gap: 6 } }, [
          h('span', { key: 't', style: { fontSize: 13, fontWeight: 600, flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, project.name ?? project.title),
          h(Pill, { key: 's', label: status.label, color: status.color }),
        ]),
        project.name && project.name !== project.title
          ? h('div', { key: 'sub', style: { fontSize: 10, color: T.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, project.title)
          : null,
        h('div', { key: 'bar', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
          h(Bar, { key: 'b', percent: progress.planned ? progress.percent : 0 }),
          h('span', { key: 'n', style: { fontSize: 11, color: T.desc, fontVariantNumeric: 'tabular-nums' } },
            progress.planned ? `${progress.done}/${progress.total}` : '未规划'),
        ]),
        h('div', { key: 'meta', style: { display: 'flex', gap: 8, fontSize: 11, color: T.desc, flexWrap: 'wrap' } }, [
          loop.status ? h('span', { key: 'l' }, `loop ${loop.count ?? 0}/${loop.max ?? '?'} · ${loop.status}${loop.deferred ? ` · 跳过 ${loop.deferred}` : ''}`) : null,
          project.currentTicket ? h('span', { key: 'c' }, `当前 ${project.currentTicket}`) : null,
        ]),
      ])
    }

    function TicketRow({ ticket, expanded, onToggle }) {
      const meta = ticketMeta(ticket)
      return h('div', { style: { borderBottom: `1px solid ${T.border}` } }, [
        h('button', {
          key: 'row', onClick: onToggle, 'aria-expanded': expanded,
          style: {
            display: 'flex', alignItems: 'center', gap: 8, width: '100%', textAlign: 'left',
            padding: '8px 4px', background: 'transparent', border: 'none', cursor: 'pointer',
            color: T.text, font: 'inherit',
          },
        }, [
          h('span', { key: 'r', style: { fontSize: 11, color: T.faint, minWidth: 34, fontVariantNumeric: 'tabular-nums' } }, ticket.ref),
          h('span', { key: 't', style: { flex: 1, fontSize: 12, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, ticket.title),
          ticket.hitl ? h('span', { key: 'h', title: '需要人工参与', style: { fontSize: 9, color: T.warn, border: `1px solid ${T.warn}`, borderRadius: 4, padding: '0 4px' } }, 'HITL') : null,
          ticket.risk ? h('span', { key: 'k', style: { fontSize: 10, color: T.faint } }, ticket.risk) : null,
          h(Pill, { key: 's', label: meta.label, color: meta.color }),
          h('span', { key: 'a', style: { fontSize: 10, color: T.faint } }, expanded ? '▾' : '▸'),
        ]),
        expanded ? h('div', { key: 'body', style: { padding: '4px 4px 10px 42px', fontSize: 11, color: T.desc, lineHeight: '18px' } }, [
          ticket.epic ? h('div', { key: 'e' }, `epic：${ticket.epic}`) : null,
          ticket.after?.length ? h('div', { key: 'a2' }, `依赖：${ticket.after.join(', ')}`) : null,
          ticket.blockedReason ? h('div', { key: 'b', style: { color: T.danger } }, `阻塞：${ticket.blockedReason}`) : null,
          h('div', { key: 'f', style: { color: T.faint } }, `状态：${ticket.status || '（未开始）'}${ticket.refined === false ? ' · 待细化' : ''}`),
        ]) : null,
      ])
    }

    function Board({ board, expanded, onToggle }) {
      const { initiative, totals, counts, ready, gaps } = board
      const percent = totals.tickets === 0 ? 0 : Math.round((totals.done / totals.tickets) * 100)
      const chips = [
        counts['in-progress'] ? ['进行中', counts['in-progress'], T.brand] : null,
        counts['in-review'] ? ['评审中', counts['in-review'], T.warn] : null,
        counts.done ? ['完成', counts.done, T.ok] : null,
        counts.blocked ? ['阻塞', counts.blocked, T.danger] : null,
        (gaps.unrefined.length + gaps.unrefinedEpics.length) > 0
          ? ['待细化', gaps.unrefined.length + gaps.unrefinedEpics.length, T.warn] : null,
        gaps.emptyEpics.length > 0 ? ['空 epic', gaps.emptyEpics.length, T.warn] : null,
      ].filter(Boolean)
      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
        h('div', { key: 'i', style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '10px 12px', background: T.card } }, [
          h('div', { key: 'h', style: { display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' } }, [
            h('span', { key: 'n', style: { fontSize: 12, fontWeight: 600 } },
              initiative ? `${initiative.type ?? 'initiative'} · ${initiative.folder}` : '看板'),
            h('span', { key: 'c', style: { fontSize: 10, color: T.desc } }, `${totals.epics} 个 epic · ${totals.tickets} 张票`),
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
              totals.tickets === 0 ? '还没有 ticket。' : '没有可开工的票：先细化，或都已完成。')
            : h('div', { key: 'r', style: { display: 'flex', gap: 6, flexWrap: 'wrap' } }, ready.map((ticket) => h('button', {
              key: ticket.ref,
              onClick: () => onToggle(ticket.ref),
              title: ticket.title,
              style: {
                border: `1px solid ${T.brand}`, background: 'transparent', color: T.brand,
                borderRadius: 999, padding: '2px 9px', fontSize: 11, cursor: 'pointer',
              },
            }, `${ticket.ref} · ${ticket.title}`))),
        ]),
        ...board.epics.map((epic) => h('div', {
          key: epic.slug,
          style: { border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 12px' },
        }, [
          h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2, flexWrap: 'wrap' } }, [
            h('span', { key: 'n', style: { fontSize: 12, fontWeight: 600 } }, `${epic.id ?? '·'} ${epic.slug}`),
            h('span', { key: 'c', style: { fontSize: 10, color: T.desc } }, `${epic.counts.done}/${epic.counts.total}`),
            epic.refined === false ? h(Pill, { key: 'r', label: '待细化', color: T.warn }) : null,
            epic.counts.blocked > 0 ? h(Pill, { key: 'b', label: `阻塞 ${epic.counts.blocked}`, color: T.danger }) : null,
          ]),
          epic.counts.total > 0 ? h('div', { key: 'bar', style: { marginBottom: 4 } },
            h(Bar, { percent: Math.round((epic.counts.done / epic.counts.total) * 100) })) : null,
          epic.tickets.length === 0
            ? h('div', { key: 'e', style: { fontSize: 11, color: T.faint } }, '这个 epic 还没有 story')
            : epic.tickets.map((ticket) => h(TicketRow, {
              key: ticket.ref,
              ticket,
              expanded: expanded === ticket.ref,
              onToggle: () => onToggle(ticket.ref),
            })),
        ])),
      ])
    }

    function Detail({ project, detail, error, loading, onOpenSession, onCopy, onRetry, message }) {
      const [tab, setTab] = React.useState('overview')
      const [expanded, setExpanded] = React.useState(null)
      const status = STATUS[project.status] ?? STATUS.created
      const progress = project.progress ?? { planned: false }
      const run = detail?.run ?? project.loop ?? {}
      const sessionId = project.sessionId ?? detail?.sessionId ?? null
      const sessionSource = detail?.sessionSource ?? (project.sessionId ? 'recorded' : null)
      const candidates = detail?.sessionCandidates ?? []
      const sessionStatus = detail?.sessionStatus ?? 'unknown'
      const tickets = detail?.tickets ?? []

      const grouped = groupTickets(tickets)
      const board = detail?.board ?? null

      return h('div', { style: { display: 'flex', flexDirection: 'column', gap: 12, minWidth: 0 } }, [
        h('header', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } }, [
          h('div', { key: 't', style: { flex: 1, minWidth: 180 } }, [
            h('div', { key: 'n', style: { fontSize: 15, fontWeight: 600, color: T.text } }, project.name ?? project.title),
            project.name && project.name !== project.title
              ? h('div', { key: 'o', style: { fontSize: 10, color: T.desc } }, project.title)
              : null,
            h('div', { key: 'p', title: project.path, style: { fontSize: 10, color: T.faint, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' } }, project.path),
          ]),
          h(Pill, { key: 's', label: status.label, color: status.color }),
          h('span', {
            key: 'ss',
            title: detail?.sessionTitle ?? (sessionSource === 'matched' ? '按项目目录匹配到的历史会话' : ''),
            style: { fontSize: 10, color: sessionStatus === 'running' ? T.brand : T.faint },
          }, sessionId ? `会话 ${sessionStatus}${sessionSource === 'matched' ? ' · 历史' : ''}` : '会话 未关联'),
          !sessionId && candidates.length > 0
            ? h('select', {
              key: 'pick',
              title: '选择这个项目的历史会话',
              defaultValue: '',
              onChange: (event) => { if (event.target.value) onOpenSession(event.target.value) },
              style: { maxWidth: 190, fontSize: 11, padding: '2px 4px', borderRadius: 6, border: `1px solid ${T.border}`, background: T.panel, color: T.text },
            }, [h('option', { key: 'none', value: '' }, `选择历史会话（${candidates.length}）`), ...candidates.map((candidate) => h('option', {
              key: candidate.id,
              value: candidate.id,
            }, `${candidate.title ?? candidate.id}${candidate.archived ? '（已归档）' : ''}`))])
            : h(Btn, {
              key: 'o', primary: true, disabled: !sessionId,
              title: sessionId ? (sessionSource === 'matched' ? '打开按目录匹配到的历史会话' : '在 DSH 主区域打开这个会话') : '该项目还没有关联会话',
              onClick: () => onOpenSession(sessionId),
            }, '打开会话'),
          h(Btn, { key: 'c', onClick: () => onCopy(project.path), title: '复制项目路径' }, '复制路径'),
        ]),

        h('div', { key: 'tabs', style: { display: 'flex', gap: 4, borderBottom: `1px solid ${T.border}` } },
          [['overview', '概览'], ['board', '看板'], ['run', '运行'], ['files', '文件']].map(([key, label]) =>
            h('button', {
              key, onClick: () => setTab(key),
              style: {
                border: 'none', background: 'transparent', cursor: 'pointer', padding: '6px 10px',
                fontSize: 12, color: tab === key ? T.text : T.desc,
                borderBottom: `2px solid ${tab === key ? T.brand : 'transparent'}`, marginBottom: -1,
              },
            }, label))),

        message ? h('div', { key: 'm', style: { fontSize: 11, color: T.brand } }, message) : null,
        error ? h('div', { key: 'e', style: { fontSize: 11, color: T.danger, display: 'flex', gap: 8, alignItems: 'center' } }, [
          h('span', { key: 'm' }, `详情读取失败：${error}`),
          h(Btn, { key: 'r', onClick: onRetry, title: '重新读取详情' }, '重试'),
        ]) : null,
        loading && detail === undefined ? h('div', { key: 'l', style: { fontSize: 11, color: T.desc } }, '加载中…') : null,

        tab === 'overview' ? h('div', { key: 'ov', style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
          h('div', { key: 'p', style: { display: 'flex', alignItems: 'center', gap: 10 } }, [
            h(Bar, { key: 'b', percent: progress.planned ? progress.percent : 0 }),
            h('span', { key: 'n', style: { fontSize: 12, color: T.desc } },
              progress.planned ? `${progress.done}/${progress.total} · ${progress.percent}%` : '未规划'),
          ]),
          h('div', { key: 'grid', style: { display: 'grid', gridTemplateColumns: 'repeat(4, minmax(0, 1fr))', gap: 8 } },
            [['进行中', progress.inProgress ?? 0], ['待评审', progress.review ?? 0], ['待办', (progress.backlog ?? 0) + (progress.ready ?? 0)], ['已阻塞', tickets.filter((ticket) => ticket.status === 'blocked' || ticket.blockedReason).length]].map(([label, value]) =>
              h('div', { key: label, style: { background: T.card, border: `1px solid ${T.border}`, borderRadius: 8, padding: '8px 10px' } }, [
                h('div', { key: 'v', style: { fontSize: 16, fontWeight: 600 } }, String(value)),
                h('div', { key: 'l', style: { fontSize: 10, color: T.desc } }, label),
              ]))),
          h('div', { key: 'run', style: { fontSize: 12, color: T.desc, lineHeight: '20px' } }, [
            h('div', { key: 'a' }, `运行：${run.status ?? '未启动'}${run.current ? ` · 当前 ${run.current}` : ''}`),
            run.failed ? h('div', { key: 'b', style: { color: T.danger } }, `最近失败：${run.failed}`) : null,
            project.summary ? h('div', { key: 'c' }, `结论：${project.summary}`) : null,
          ]),
          h('div', { key: 'j', style: { fontSize: 11, color: T.desc } }, [
            h('div', { key: 't', style: { color: T.faint, marginBottom: 4 } }, '最近事件'),
            ...(detail?.journal ?? []).slice(-5).map((entry, index) =>
              h('div', { key: index, style: { fontFamily: 'ui-monospace, monospace', fontSize: 10 } },
                `${(entry.at ?? '').slice(11, 19)}  ${entry.event ?? '?'}${entry.ticket ? `  ${entry.ticket}` : ''}`)),
          ]),
        ]) : null,

        tab === 'board' ? h('div', { key: 'bd', style: { display: 'flex', flexDirection: 'column', gap: 10 } }, [
          detail?.ticketsError ? h('div', { key: 'te', style: { fontSize: 11, color: T.danger } }, `看板读取失败：${detail.ticketsError}`) : null,
          board
            ? h(Board, { board, expanded, onToggle: (ref) => setExpanded(expanded === ref ? null : ref) })
            : grouped.length === 0
              ? h('div', { key: 'empty2', style: { fontSize: 12, color: T.desc, padding: '12px 0' } },
                detail === undefined && loading ? '加载中…' : '还没有 ticket。用 bmad-agent-po 规划，或直接在会话里让 agent 拆票。')
              : grouped.map((group) => h('div', { key: group.key, style: { marginBottom: 8 } }, [
                h('div', { key: 'h', style: { fontSize: 11, color: group.color, margin: '6px 0 2px' } }, `${group.label} · ${group.items.length}`),
                ...group.items.map((ticket) => h(TicketRow, {
                  key: ticket.ref,
                  ticket,
                  expanded: expanded === ticket.ref,
                  onToggle: () => setExpanded(expanded === ticket.ref ? null : ticket.ref),
                })),
              ])),
        ]) : null,

        tab === 'run' ? h('div', { key: 'rn', style: { display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 } }, [
          h('div', { key: 's', style: { color: run.status === 'done' ? T.ok : run.status === 'paused' ? T.warn : T.desc } },
            `运行状态：${run.status ?? '未启动'} · 完成 ${run.count ?? 0}/${run.max ?? '?'}${run.current ? ` · 当前 ${run.current}` : ''}${run.deferred ? ` · 跳过 ${run.deferred}` : ''}`),
          run.failed ? h('div', { key: 'f', style: { color: T.danger } }, `失败原因：${run.failed}`) : null,
          Object.keys(run.attempts ?? {}).length > 0
            ? h('div', { key: 'at', style: { color: T.desc } }, `尝试：${Object.entries(run.attempts).map(([ref, n]) => `${ref}×${n}`).join(' · ')}`)
            : null,
          h('div', { key: 'j', style: { fontSize: 11, color: T.desc } }, [
            h('div', { key: 't', style: { color: T.faint, marginBottom: 4 } }, 'journal（最近 20 条）'),
            ...(detail?.journal ?? []).map((entry, index) =>
              h('div', { key: index, style: { fontFamily: 'ui-monospace, monospace', fontSize: 10, lineHeight: '16px' } },
                `${(entry.at ?? '').replace('T', ' ').slice(0, 19)}  ${entry.event ?? '?'}${entry.ticket ? `  ${entry.ticket}` : ''}${entry.reason ? `  ${entry.reason}` : ''}`)),
          ]),
        ]) : null,

        tab === 'files' ? h('div', { key: 'fl', style: { display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12, color: T.desc } }, [
          h('div', { key: 'p' }, `项目路径：${project.path}`),
          h('div', { key: 'c' }, `创建：${(project.createdAt ?? '').slice(0, 19).replace('T', ' ')}`),
          h('div', { key: 'u' }, `更新：${(project.updatedAt ?? '').slice(0, 19).replace('T', ' ')}`),
          h('div', { key: 's' }, project.summary ? `交付摘要：${project.summary}` : '还没有交付摘要。'),
          h('div', { key: 'hint', style: { color: T.faint } }, '打开会话后可以在 DSH 里查看完整对话、TASK.md 与提交记录。'),
        ]) : null,
      ])
    }

    function BmadHubPanel({ openSession: openSessionProp, onCopy: copyProp }) {
      const [overview] = useOverview()
      const projects = overview.data?.projects ?? []
      const [selectedId, setSelectedId] = React.useState(null)
      const selected = projects.find((project) => project.id === selectedId) ?? projects[0]
      const missing = selectedId !== null && !projects.some((project) => project.id === selectedId)
      const [detail, reloadDetail] = useDetail(selected?.id)
      const [message, setMessage] = React.useState('')

      const copy = async (value) => {
        const ok = await Promise.resolve(copyProp?.(value)).then((result) => result === true, () => false)
        setMessage(ok ? '已复制。' : `无法写剪贴板，请手动复制：${value}`)
        setTimeout(() => setMessage(''), 4000)
        return ok
      }

      const openSession = async (sessionId) => {
        if (!sessionId) { setMessage('该项目还没有关联会话。'); return }
        const ok = openSessionProp?.(sessionId) === true
        if (ok) { setMessage(''); setTimeout(() => setMessage(''), 2000); return }
        const copied = await copy(sessionId)
        setMessage(copied
          ? '当前环境无法直接打开会话，已复制 session id。'
          : `无法打开会话，也复制失败，请手动复制：${sessionId}`)
        setTimeout(() => setMessage(''), 6000)
      }

      return h('div', {
        style: {
          display: 'flex', height: '100%', boxSizing: 'border-box', background: T.panel, color: T.text,
          flexWrap: 'wrap',
        },
      }, [
        h('aside', {
          key: 'list',
          style: {
            width: 300, minWidth: 240, borderRight: `1px solid ${T.border}`, display: 'flex',
            flexDirection: 'column', gap: 8, padding: '18px 14px', overflowY: 'auto',
          },
        }, [
          h('div', { key: 'h', style: { display: 'flex', alignItems: 'center', gap: 8 } }, [
            h('h2', { key: 't', style: { margin: 0, fontSize: 16, fontWeight: 600, flex: 1 } }, 'BMAD 项目'),
            h('span', { key: 'n', style: { fontSize: 11, color: T.desc } },
              overview.data?.total > projects.length ? `${projects.length} / ${overview.data.total}` : `${projects.length}`),
          ]),
          overview.error ? h('div', { key: 'e', style: { fontSize: 11, color: T.danger } }, `读取失败：${overview.error}`) : null,
          overview.loading && projects.length === 0 ? h('div', { key: 'l', style: { fontSize: 11, color: T.desc } }, '加载中…') : null,
          projects.length === 0 && !overview.loading
            ? h('div', { key: 'empty', style: { fontSize: 12, color: T.desc, lineHeight: '18px', border: `1px dashed ${T.border}`, borderRadius: 8, padding: '14px' } },
              '还没有项目。在飞书里派一个值得建档的任务，或让 agent 调用 bmad_task_init。')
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
        h('main', { key: 'main', style: { flex: 1, minWidth: 320, padding: '18px 22px', overflowY: 'auto' } },
          missing
            ? h('div', { style: { display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12, color: T.desc } }, [
              h('div', { key: 'm' }, '所选项目已不在列表（可能已归档，或超出最近 40 个）。'),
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

    return { inject, apply, BmadHubPanel, BmadHubIcon, groupTickets }
  },
})
