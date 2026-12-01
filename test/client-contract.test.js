import test from 'node:test'
import assert from 'node:assert/strict'

// The client module registers itself on window.__ModuleLoader__ at import time.
let loaded
globalThis.window = {
  __ModuleLoader__: {
    load(definition) { loaded = definition },
  },
}

const React = {
  createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat() }),
  useState: (initial) => [initial, () => {}],
  useCallback: (fn) => fn,
  useEffect: () => {},
}

await import('../client.js')

const module = loaded.factory((name) => {
  assert.equal(name, 'react')
  return React
})

test('the client declares the slots service', () => {
  assert.deepEqual(module.inject, ['slots'])
})

test('apply registers a sidebar entry and a main panel with the same key', () => {
  const registrations = []
  const ctx = {
    inject: (_names, callback) => { callback({ uiWorkspace: { openSession: () => {} } }); return () => {} },
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => {
        registrations.push({ options, component })
        return () => {}
      },
    },
  }
  module.apply(ctx)
  assert.equal(registrations.length, 2)
  const main = registrations.find((item) => item.options.name === 'main')
  const entry = registrations.find((item) => item.options.name === 'sidebar.panellist')
  assert.ok(main, 'main panel not registered')
  assert.ok(entry, 'sidebar entry not registered')
  assert.equal(main.options.key, 'bmad-hub')
  assert.equal(entry.options.id, 'bmad-hub')
  assert.equal(entry.options.label(), 'BMAD')
  assert.equal(typeof main.component, 'function')
  assert.equal(typeof entry.component, 'function')
})

test('the injected uiWorkspace service is what the panel navigates with', () => {
  const opened = []
  const registrations = []
  const ctx = {
    inject: (names, callback) => {
      assert.deepEqual(names, ['uiWorkspace'])
      callback({ uiWorkspace: { openSession: (id) => opened.push(id) } })
      return () => {}
    },
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => { registrations.push({ options, component }); return () => {} },
    },
  }
  module.apply(ctx)
  const props = registrations.find((item) => item.options.name === 'main').options.inject()
  assert.equal(props.openSession('session-1'), true)
  assert.deepEqual(opened, ['session-1'])
})

test('without uiWorkspace the open button reports failure', () => {
  const registrations = []
  const ctx = {
    slots: {
      inject: (_name, callback) => callback(),
      register: (options, component) => { registrations.push({ options, component }); return () => {} },
    },
  }
  module.apply(ctx)
  const props = registrations.find((item) => item.options.name === 'main').options.inject()
  assert.equal(props.openSession('session-1'), false)
})

test('the Tickets tab separates blocked and unrefined tickets from their state', () => {
  const groups = module.groupTickets([
    { ref: '1.1', state: 'in-progress', status: 'in-progress' },
    { ref: '1.2', state: 'in-progress', status: 'blocked', blockedReason: 'waiting' },
    { ref: '1.3', state: 'backlog', refined: false },
    { ref: '1.4', state: 'planned' },
  ])
  assert.deepEqual(groups.map((group) => `${group.key}:${group.items.length}`), [
    'in-progress:1', 'blocked:1', 'refine:1', 'other:1',
  ])
})

test('the panel renders its title and loading state', () => {
  const tree = module.BmadHubPanel({})
  const rendered = JSON.stringify(tree)
  assert.match(rendered, /BMAD 项目/)
  assert.match(rendered, /加载中/)
})

test('the icon renders an svg marked as a plugin part', () => {
  const tree = module.BmadHubIcon({ size: 18, active: true })
  const rendered = JSON.stringify(tree)
  assert.match(rendered, /"tagName"|"type":"svg"|svg/)
  assert.match(rendered, /dsh-bmad-orchestrator/)
})

test('filterProjects filters by status and search query', () => {
  const items = [
    { id: '1', name: 'Alpha', title: 'Alpha CLI', status: 'running', path: '/a' },
    { id: '2', name: 'Beta', title: 'Beta Web', status: 'done', path: '/b' },
    { id: '3', name: 'Old', title: 'Old Archive', status: 'archived', path: '/old' },
  ]
  assert.deepEqual(module.filterProjects(items, 'all', '').map((x) => x.id), ['1', '2'])
  assert.deepEqual(module.filterProjects(items, 'active', '').map((x) => x.id), ['1'])
  assert.deepEqual(module.filterProjects(items, 'done', '').map((x) => x.id), ['2'])
  assert.deepEqual(module.filterProjects(items, 'archived', '').map((x) => x.id), ['3'])
  assert.deepEqual(module.filterProjects(items, 'all', 'web').map((x) => x.id), ['2'])
})

test('formatLocalTime converts ISO timestamps to local clock and journalLabel translates events', () => {
  const iso = '2026-12-01T10:33:23.000Z'
  const local = new Date(iso)
  const expectedTime = [local.getHours(), local.getMinutes(), local.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')
  assert.equal(module.formatLocalTime(iso, 'time'), expectedTime)
  assert.equal(module.formatLocalTime('', 'time'), '—')
  assert.equal(module.journalLabel('followup-review'), '复审')
  assert.equal(module.journalLabel('takeover'), '换会话接手')
  assert.equal(module.journalLabel('custom-event'), 'custom-event')
})

test('client UI uses ticket consistently instead of 票', async () => {
  const { readFile } = await import('node:fs/promises')
  const source = await readFile(new URL('../client.js', import.meta.url), 'utf8')
  assert.equal(/张票|可开工的票|拆票/.test(source), false)
})
