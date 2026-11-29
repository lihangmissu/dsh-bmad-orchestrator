/**
 * Durable task registry for the BMAD orchestrator.
 *
 * One JSON document under <DSH_HOME>/orchestrator/tasks.json. Writes are
 * serialized in-process and land atomically (temp file + rename), so a crash
 * never leaves a half-written registry behind.
 */
import { readFile, writeFile, rename, mkdir, copyFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, dirname } from 'node:path'

/** Resolved lazily so tests and embedded hosts can set DSH_HOME after import. */
function stateFile() {
  const home = process.env.DSH_HOME || join(homedir(), '.dsh')
  return join(home, 'orchestrator', 'tasks.json')
}

let queue = Promise.resolve()

function emptyState() {
  return { version: 1, tasks: {} }
}

async function readState() {
  const file = stateFile()
  if (!existsSync(file)) return emptyState()
  try {
    const raw = await readFile(file, 'utf8')
    const parsed = JSON.parse(raw)
    if (parsed === null || typeof parsed !== 'object' || typeof parsed.tasks !== 'object') return emptyState()
    return parsed
  } catch {
    // Keep the bytes: a corrupt registry must not take every task with it.
    try { await copyFile(file, `${file}.corrupt-${Date.now()}`) } catch { /* best effort */ }
    return emptyState()
  }
}

async function writeState(state) {
  const file = stateFile()
  await mkdir(dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.tmp`
  await writeFile(temp, JSON.stringify(state, null, 2), 'utf8')
  await rename(temp, file)
}

/** Run one read-modify-write against the registry, serialized. */
export function transact(mutator) {
  const next = queue.then(async () => {
    const state = await readState()
    const result = await mutator(state)
    await writeState(state)
    return result
  })
  queue = next.then(() => undefined, () => undefined)
  return next
}

/** Read the whole registry. */
export async function listTasks() {
  const state = await readState()
  return Object.values(state.tasks).sort((a, b) => String(b.createdAt).localeCompare(String(a.createdAt)))
}

/** Read one task or undefined. */
export async function getTask(id) {
  const state = await readState()
  return Object.hasOwn(state.tasks, id) ? state.tasks[id] : undefined
}

/** Create or replace one task record. */
export function putTask(record) {
  return transact((state) => {
    state.tasks[record.id] = record
    return record
  })
}

/** Merge a patch into one task record. */
export function patchTask(id, patch) {
  return transact((state) => {
    const current = Object.hasOwn(state.tasks, id) ? state.tasks[id] : undefined
    if (current === undefined) return undefined
    state.tasks[id] = { ...current, ...patch, updatedAt: new Date().toISOString() }
    return state.tasks[id]
  })
}
