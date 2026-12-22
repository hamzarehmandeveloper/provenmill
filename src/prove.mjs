// Plants bugs one at a time in a scratch copy and runs the tests against each.
//
// A catch only means something if the tests were green without the bug, so an
// untouched copy is tested first and again at the end. If either run is red, the
// environment is at fault and nothing is reported: a full disk or a taken port
// would otherwise look like a perfect score.
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { addWorktree, filesAt, snapshot, tryGit } from './git.mjs'
import { isMissing, quote, run, tail } from './exec.mjs'
import { areaOf, findSites, isSource, plant, sample } from './bugs.mjs'
import { matches } from './glob.mjs'
import { looksGood } from './config.mjs'

const DEPENDENCY_DIRS = new Set(['node_modules', '.venv', 'venv', 'vendor', 'deps'])

// uv and poetry reinstall the project into whichever environment they find, so a
// linked one would leave the user's original pointing at the scratch copy. They
// build a fresh environment quickly on their own instead.
export function linkDependencies(root, copy) {
  const linked = []
  const walk = (dir, depth) => {
    const ownsVenv = existsSync(join(dir, 'uv.lock')) || existsSync(join(dir, 'poetry.lock'))
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const linkedDeps = entry.isSymbolicLink() && DEPENDENCY_DIRS.has(entry.name)
      if (!(entry.isDirectory() || linkedDeps) || entry.name === '.git') continue
      const path = join(dir, entry.name)
      const target = join(copy, relative(root, path))
      if (!DEPENDENCY_DIRS.has(entry.name)) { if (depth < 3 && !entry.name.startsWith('.')) walk(path, depth + 1); continue }
      if ((/venv$/.test(entry.name) && ownsVenv) || existsSync(target)) continue
      mkdirSync(dirname(target), { recursive: true })
      symlinkSync(path, target, 'junction')
      linked.push(relative(root, path))
    }
  }
  walk(root, 0)
  return linked
}

export async function prepareCopy(root, dir, config, deps = config.prove.deps) {
  if (deps === 'link' || !config.setup) return linkDependencies(root, dir)
  const result = await run(config.setup, { cwd: dir, timeoutMs: config.limits.gateMinutes * 60_000 })
  if (result.code) throw new Error(`Setup failed in a fresh copy: ${config.setup}\n${tail(result.output)}`)
  return []
}

function proofCommands(config) {
  if (config.prove.run) return [config.prove.run]
  const tests = config.gates.filter((g) => !g.ratchet && /^test\b/.test(g.name))
  return (tests.length ? tests : config.gates.filter((g) => !g.ratchet)).map((g) => g.run)
}

// For every command that runs in a copy. Python caches compiled files by size and
// whole-second timestamp, so a quick edit could go unnoticed by Python itself.
// PYTHONPATH makes an editable install resolve to the copy, not the original.
export const copyEnv = (dir) => ({
  PYTHONDONTWRITEBYTECODE: '1',
  PYTHONPATH: [dir, join(dir, 'src'), process.env.PYTHONPATH].filter(Boolean).join(process.platform === 'win32' ? ';' : ':'),
})

export async function plantAndTest({ root, commit, sites, config, jobs = 1, minutes = config.prove.minutes, floorMs = 10_000, more = () => [], onReady, onResult }) {
  if (!sites.length) return { results: [], partial: false }
  const commands = proofCommands(config)
  if (!commands.length) throw new Error('No gate can judge a planted bug. Add a gate called "test" to factory.json.')

  const copies = []
  try {
    for (let i = 0; i < Math.min(jobs, sites.length); i++) copies.push(addWorktree(root, commit))
    await Promise.all(copies.map(({ dir }) => prepareCopy(root, dir, config)))

    const test = async (dir, file, timeoutMs) => {
      for (const command of commands) {
        const result = await run(command.replaceAll('{file}', quote(file)), { cwd: dir, timeoutMs, env: copyEnv(dir) })
        if (isMissing(result)) throw new Error(`Could not run "${command}":\n${tail(result.output)}`)
        if (result.code || result.timedOut) return { red: true, ...result }
      }
      return { red: false }
    }
    const control = async (when) => {
      const started = performance.now()
      const result = await test(copies[0].dir, sites[0].file, config.limits.gateMinutes * 60_000)
      if (result.red) throw new Error(`The tests fail ${when}, so nothing can be concluded.\n${tail(result.output)}`)
      return performance.now() - started
    }

    const normal = await control('in a clean copy, before any bug was planted')
    onReady?.({ seconds: normal / 1000, planned: sites.length })
    const timeoutMs = Math.max(floorMs, normal * 4)
    const deadline = performance.now() + minutes * 60_000
    const results = []
    let queue = []
    let total = 0
    const add = (next) => { queue = next.map((site) => ({ site, index: total++ })) }
    const work = () => Promise.all(copies.map(async ({ dir }) => {
      while (queue.length && performance.now() < deadline) {
        const { site, index } = queue.shift()
        const path = join(dir, site.file)
        const original = readFileSync(path, 'utf8')
        writeFileSync(path, plant(original, site))
        const { red } = await test(dir, site.file, timeoutMs)
        writeFileSync(path, original)
        results[index] = { site, caught: red }
        onResult?.(results[index])
      }
    }))
    add(sites)
    await work()
    if (!queue.length) {
      add(more(results))
      await work()
    }
    const done = results.filter(Boolean)
    if (done.some((r) => r.caught)) await control('in a clean copy, after the bugs were removed')
    return { results: done, partial: queue.length > 0 }
  } finally {
    for (const copy of copies) copy.remove()
  }
}

const readAt = (root, commit, file) => tryGit(root, ['show', `${commit}:${file}`])

export const escape = ({ file, line, before, after }) => ({ file, line, before, after })

export async function proveAreas({ root, config, commit = snapshot(root), paths = [], only = null, perArea = config.prove.perArea, seed = commit, ...options }) {
  const byArea = new Map()
  for (const file of filesAt(root, commit)) {
    if (!isSource(file) || (paths.length && !matches(file, paths))) continue
    const area = areaOf(file, config.prove.depth)
    if (only && area !== only) continue
    const { ok, out } = readAt(root, commit, file)
    if (!ok) continue
    byArea.set(area, [...(byArea.get(area) ?? []), ...findSites(file, out)])
  }

  // Settings say little about the tests, so they count only where there is nothing
  // else. A change that edits one is still checked, by proveChange.
  for (const [area, sites] of byArea) {
    const logic = sites.filter((site) => !site.setting)
    if (logic.length >= config.prove.min) byArea.set(area, logic)
  }

  // A weak area shows itself in a few bugs. One that looks good gets a longer
  // round, because a good start may be luck and opening it is a promise.
  const picks = [...byArea].map(([area, sites]) => [area, sample(sites, Math.max(perArea, config.prove.confirm), seed)])
  const tally = (results) => {
    const areas = {}
    for (const { site, caught } of results) {
      const name = areaOf(site.file, config.prove.depth)
      const area = (areas[name] ??= { planted: 0, caught: 0, sites: byArea.get(name).length, escaped: [] })
      area.planted++
      if (caught) area.caught++
      else area.escaped.push(escape(site))
    }
    return areas
  }
  const more = (results) => {
    const areas = tally(results)
    return inTurn(picks.filter(([area]) => areas[area] && looksGood(areas[area], config)).map(([, sites]) => sites.slice(perArea)))
  }
  const { results, partial } = await plantAndTest({ root, commit, sites: inTurn(picks.map(([, sites]) => sites.slice(0, perArea))), more, config, ...options })
  return { areas: tally(results), partial }
}

// One bug per area in turn, so running out of time still covers every area.
const inTurn = (queues) => {
  const longest = Math.max(0, ...queues.map((queue) => queue.length))
  return Array.from({ length: longest }, (_, i) => queues.flatMap((queue) => queue[i] ?? [])).flat()
}

// The same test, aimed only at the lines a change added.
export async function proveChange({ root, config, commit, changes, seed = commit, ...options }) {
  const sites = changes.filter(({ file, added }) => added.length && isSource(file)).flatMap(({ file, added }) => {
    const lines = new Set(added.map((a) => a.line))
    return findSites(file, readAt(root, commit, file).out).filter((site) => lines.has(site.line))
  })
  const { results, partial } = await plantAndTest({ root, commit, sites: sample(sites, config.prove.perChange, seed), config, ...options })
  const escaped = results.filter((r) => !r.caught).map((r) => escape(r.site))
  return { planted: results.length, caught: results.length - escaped.length, escaped, partial }
}
