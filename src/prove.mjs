// Plants bugs one at a time in a scratch copy and runs the tests against each.
//
// A catch only means something if the tests were green without the bug, so they
// run on an untouched copy first and again at the end. If either run is red, the
// environment is at fault and nothing is reported: a full disk or a taken port
// would otherwise look like a perfect score.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { dirname, join, relative } from 'node:path'
import { addWorktree, churn, readAt, snapshot, treeAt } from './git.mjs'
import { isMissing, quote, run, tail } from './exec.mjs'
import { findSites, isSource, isTest, plant, sample } from './bugs.mjs'
import { matches } from './glob.mjs'
import { holdsUp, looksGood } from './config.mjs'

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

function wholeSuite(config) {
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

const BROKEN = ')]} not a program {[(\n'

// `follow` sees each result and may answer with more bugs, which go next.
export async function plantAndTest({ root, commit, sites, config, jobs = config.prove.jobs, minutes = config.prove.minutes, floorMs = 10_000, follow = () => [], onReady, onResult }) {
  if (!sites.length) return { partial: false }
  // With {file}, prove.run picks the tests for one file, and may overlook some: a
  // test that starts the program does not import it. Without {file} it is a suite.
  const picks = config.prove.run?.includes('{file}')
  const whole = config.prove.run && !picks ? [config.prove.run] : wholeSuite(config)
  if (!whole.length) throw new Error('No gate can judge a planted bug. Add a gate called "test" to factory.json.')

  const copies = []
  try {
    for (let i = 0; i < Math.min(jobs, sites.length); i++) copies.push(addWorktree(root, commit))
    await Promise.all(copies.map(({ dir }) => prepareCopy(root, dir, config)))

    const test = async (dir, commands, file, timeoutMs) => {
      for (const command of commands) {
        const result = await run(command.replaceAll('{file}', quote(file)), { cwd: dir, timeoutMs, env: copyEnv(dir) })
        if (isMissing(result)) throw new Error(`Could not run "${command}":\n${tail(result.output)}`)
        if (result.code || result.timedOut) return { red: true, ...result }
      }
      return { red: false }
    }
    const control = async (when, dir, commands, file) => {
      const started = performance.now()
      const result = await test(dir, commands, file, config.limits.gateMinutes * 60_000)
      if (result.red) throw new Error(`The tests fail ${when}, so nothing can be concluded.\n${tail(result.output)}`)
      return performance.now() - started
    }
    // How long the tests take without a bug. What was never green proves nothing by
    // turning red, so each choice of tests has to pass once, just before it is used.
    const clean = new Map()
    const normal = (dir, commands, file) => {
      const key = commands === whole ? '' : file
      if (!clean.has(key)) clean.set(key, control('in a clean copy, before any bug was planted', dir, commands, file))
      return clean.get(key)
    }
    let lastCatch = null
    const notices = async (dir, commands, site, change = (text) => plant(text, site)) => {
      const timeoutMs = Math.max(floorMs, (await normal(dir, commands, site.file)) * 4)
      const path = join(dir, site.file)
      const original = readFileSync(path, 'utf8')
      writeFileSync(path, change(original))
      const { red } = await test(dir, commands, site.file, timeoutMs)
      writeFileSync(path, original)
      if (red) lastCatch = { commands, file: site.file }
      return red
    }
    // A bug that gets past the picked tests may still be noticed by the others. To
    // see which tests load a file at all, it is broken beyond use. If even the whole
    // suite does not mind, nothing will notice a small bug in it either.
    const loadedBy = new Map()
    const probe = async (dir, site) => {
      const minds = (commands) => notices(dir, commands, site, () => BROKEN)
      if (await minds([config.prove.run])) return 'picked'
      return (await minds(whole)) ? 'others' : 'none'
    }
    const isCaught = async (dir, site) => {
      const { file } = site
      const known = await loadedBy.get(file)
      if (picks && known !== 'others' && await notices(dir, [config.prove.run], site)) return true
      if (picks && !loadedBy.has(file)) loadedBy.set(file, probe(dir, site))
      if (picks && await loadedBy.get(file) === 'none') return false
      return notices(dir, whole, site)
    }

    const deadline = performance.now() + minutes * 60_000
    const queue = [...sites]
    const running = new Set()
    const one = await normal(copies[0].dir, picks ? [config.prove.run] : whole, sites[0].file)
    onReady?.({ seconds: one / 1000, planned: sites.length })
    const plantOne = async (dir, site) => {
      const caught = await isCaught(dir, site)
      queue.unshift(...follow({ site, caught }))
      onResult?.({ site, caught })
    }
    await Promise.all(copies.map(async ({ dir }) => {
      while (performance.now() < deadline) {
        const site = queue.shift()
        if (site) {
          const job = plantOne(dir, site).finally(() => running.delete(job))
          running.add(job)
          await job
        } else if (running.size) await Promise.race(running) // it may bring more work
        else return
      }
    }))
    if (lastCatch) await control('in a clean copy, after the bugs were removed', copies[0].dir, lastCatch.commands, lastCatch.file)
    return { partial: queue.length > 0 }
  } finally {
    for (const copy of copies) copy.remove()
  }
}

const sitesAt = (root, commit, files) => new Map([...readAt(root, commit, files)].map(([file, text]) => [file, findSites(file, text)]))

// Settings say little about the tests, so they count only in a file that holds
// nothing else. A change that edits one is still checked.
const countable = (sites) => {
  const logic = sites.filter((site) => !site.setting)
  return logic.length ? logic : sites
}

const keyOf = ({ file, offset, after }) => `${file}|${offset}|${after}`

// Plants a few bugs in each file. A weak file shows itself at once. One that looks
// good gets a longer round, because a good start may be luck and opening a file is
// a promise. `first` holds places that must be tried whatever the files turn up.
async function measure({ root, commit, config, places, names, first = [], seed = commit, ...options }) {
  const { perFile, confirm } = config.prove
  const plans = new Map()
  for (const file of names) {
    const sites = countable(places.get(file) ?? [])
    if (sites.length) plans.set(file, { sites: sites.length, order: sample(sites, Math.max(perFile, confirm), seed), followed: false })
  }

  const outcome = new Map()
  const planned = new Set()
  const unplanned = (sites) => sites.filter((site) => !planned.has(keyOf(site)) && planned.add(keyOf(site)))
  const tally = (sites) => {
    const done = sites.filter((site) => outcome.has(keyOf(site)))
    const escaped = done.filter((site) => !outcome.get(keyOf(site)))
    return { planted: done.length, caught: done.length - escaped.length, escaped: escaped.map(({ file, line, before, after }) => ({ file, line, before, after })) }
  }
  const follow = ({ site, caught }) => {
    outcome.set(keyOf(site), caught)
    const plan = plans.get(site.file)
    if (!plan || plan.followed) return []
    const look = plan.order.slice(0, perFile)
    const seen = tally(look)
    if (seen.planted < look.length) return []
    plan.followed = true
    return looksGood(seen, config) ? unplanned(plan.order) : []
  }

  const sites = unplanned([...first, ...[...plans.values()].flatMap(({ order }) => order.slice(0, perFile))])
  const { partial } = await plantAndTest({ root, commit, sites, config, follow, ...options })
  return {
    first: { ...tally(first), partial: tally(first).planted < first.length },
    files: Object.fromEntries([...plans].map(([file, { order, sites }]) => [file, { ...tally(order), sites }])),
    partial,
  }
}

// A score holds for the exact version of the file it was measured on.
export const stillProven = (entry, version, config) => Boolean(version) && entry?.version === version && holdsUp(entry, config)

// Measures files, those that change most often first, and skips what is known: a
// file that held up and has not changed, or a weak one when no test changed either.
export async function proveFiles({ root, config, commit = snapshot(root), paths = [], proof = null, ...options }) {
  const tree = treeAt(root, commit)
  const tests = createHash('sha256').update([...tree].filter(([file]) => isTest(file)).join('\n')).digest('hex').slice(0, 16)
  const places = sitesAt(root, commit, [...tree.keys()].filter((file) => isSource(file) && (!paths.length || matches(file, paths))))
  const names = [...places.keys()].filter((file) => places.get(file).length)
  const known = (file) => {
    const entry = proof?.files?.[file]
    return stillProven(entry, tree.get(file), config) || (entry?.version === tree.get(file) && entry?.tests === tests)
  }
  const often = churn(root)
  const due = names.filter((file) => paths.length || !known(file)).sort((a, b) => (often.get(b) ?? 0) - (often.get(a) ?? 0) || (a < b ? -1 : 1))

  const { files, partial } = await measure({ root, commit, config, places, names: due, ...options })
  const look = (file) => Math.min(config.prove.perFile, files[file].sites)
  const finished = due.filter((file) => files[file].planted >= look(file))
  return {
    files: Object.fromEntries(finished.map((file) => [file, { version: tree.get(file), tests, ...files[file] }])),
    kept: Object.fromEntries(names.filter((file) => !due.includes(file)).map((file) => [file, proof.files[file]])),
    left: due.filter((file) => !finished.includes(file)),
    partial,
  }
}

// Judges a change: bugs in the lines it added, and in every source file it touches
// that has not been proven in the version the change started from.
export async function proveChange({ root, config, commit, from, changes, proof = null, file: wanted = null, ...options }) {
  const before = treeAt(root, from)
  const touched = changes.filter(({ file, status }) => status !== 'D' && isSource(file))
  const names = touched.map(({ file }) => file).filter((file) => !stillProven(proof?.files?.[file], before.get(file), config))
  const measured = [...new Set([...names, ...(wanted ? [wanted] : [])])]
  const places = sitesAt(root, commit, [...new Set([...touched.map(({ file }) => file), ...measured])])
  const added = touched.flatMap(({ file, added }) => {
    const lines = new Set(added.map(({ line }) => line))
    return (places.get(file) ?? []).filter(({ line }) => lines.has(line))
  })
  const result = await measure({ root, commit, config, places, names: measured, first: sample(added, config.prove.perChange, commit), ...options })
  const blank = touched.filter(({ file, added }) => names.includes(file) && !result.files[file] && added.some(({ text }) => CALLS.test(text))).map(({ file }) => file)
  return { ...result, blank }
}

// Something happens on this line, as opposed to a type, a constant or an export.
const CALLS = /^(?!\s*(import|export\s*[*{]|from|use|using|\/\/|#|\*)).*[\w$]\(/
