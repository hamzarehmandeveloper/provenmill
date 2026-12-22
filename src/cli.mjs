#!/usr/bin/env node
import { appendFileSync, existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'
import { STACKS, install, scaffold } from './install.mjs'
import { VERSION } from './version.mjs'
import { baseRefs, findRoot, git, snapshot, treeAt, tryGit } from './git.mjs'
import { check } from './check.mjs'
import { holdsUp, loadConfig, loadProof, zoneOf } from './config.mjs'
import { readLedger, runTask, taskStates } from './run.mjs'
import { amount, markdown, paint, seconds, terminal, waitNote } from './report.mjs'
import { proveFiles } from './prove.mjs'
import { run, tail } from './exec.mjs'
import { slug, taskFromIssue, tasksFromProof } from './tasks.mjs'
import { describeBug } from './bugs.mjs'

const HELP = `provenmill ${VERSION}: a software factory that proves its own checks

  init                  install into this project (existing code is fine)
  new <folder>          start a project with the factory already in it
  prove [path...]       plant bugs and see which ones your tests catch, file by file
  check                 judge the current change: PASS, REVIEW or STOP
  task add "<title>"    write a task           task from-proof    tasks from escaped bugs
  task import <issue>   copy a GitHub issue    task list          what is queued
  run [task]            let an agent do the next task, or the one you name
  status                which files are open, the queue, and the cost so far

  init    --test <cmd> --lint <cmd> --types <cmd> --setup <cmd>  --ci  --no-ci  --dry-run
  new     --stack ${STACKS.join('|') || 'node|python'}
  prove   --jobs <n>  --per-file <n>  --minutes <n>
  check   --base <ref>  --json
  run     --all  --pr  --agent <claude|codex|command>

check exits 0 for PASS, 3 for REVIEW, 1 for STOP. Anything misused exits 2.`

class Usage extends Error {}

const text = { type: 'string' }
const flag = { type: 'boolean' }
const OPTIONS = {
  init: { test: text, lint: text, types: text, setup: text, ci: flag, 'no-ci': flag, 'dry-run': flag },
  new: { stack: text },
  prove: { jobs: text, 'per-file': text, minutes: text },
  check: { base: text, json: flag, ci: flag, rules: text },
  task: {},
  run: { all: flag, pr: flag, agent: text },
  status: {},
}

const say = (...lines) => console.log(lines.join('\n'))
const step = (message) => { if (process.stderr.isTTY) process.stderr.write(`\r\x1b[2K  ${message}`) }
const stepDone = () => { if (process.stderr.isTTY) process.stderr.write('\r\x1b[2K') }
const self = () => (existsSync('.factory/mill.mjs') ? 'node .factory/mill.mjs' : 'provenmill')
const count = (value, name) => {
  if (value === undefined) return undefined
  if (!(Number(value) > 0)) throw new Usage(`--${name} needs a number above 0`)
  return Number(value)
}

const commands = {
  async init(options) {
    const root = findRoot(process.cwd())
    const result = await install(root, {
      dryRun: options['dry-run'], ci: options.ci ? true : options['no-ci'] ? false : null, commands: options,
      onStep: (name) => step(`running ${name} once to see where it stands`),
    })
    stepDone()
    if (result.missing) {
      throw new Usage(`Could not tell how this project is tested, so nothing was installed.\nName the command yourself, for example:\n\n  provenmill init --test "make test"`)
    }
    const { found, configured, onGitHub, files, notes } = result
    const gates = configured ? loadConfig(root).gates : found.gates
    say('', configured ? '  Your .factory/factory.json was kept as it is.' : `  Found: ${found.stacks.join(', ') || 'a project with its own commands'}`)
    for (const g of gates) say(`    ${g.name.padEnd(8)} ${g.run}`)
    if (options['dry-run']) return say('', `  Would add .factory/, a section in AGENTS.md${onGitHub ? ', and .github/workflows/factory.yml' : ''}. Nothing was written.`, '')
    say('', `  Wrote: ${files.join(', ')}`)
    for (const note of notes) say(`  ${paint('yellow', '●')} ${note}`)
    say('', `  Next:  ${self()} prove`, '         Plants bugs in a scratch copy to find out what your tests notice.', '')
  },

  async new(options, [folder]) {
    if (!folder) throw new Usage('Name the folder: provenmill new my-app')
    const target = resolve(folder)
    scaffold(target, options.stack ?? 'node')
    git(target, ['init', '-q', '-b', 'main'])
    process.chdir(target)
    await install(target, { ci: true })
    const { files } = await proveFiles({ root: target, config: loadConfig(target) })
    saveProof(target, files)
    git(target, ['add', '-A'])
    const saved = tryGit(target, ['commit', '-q', '-m', 'Start with a proven factory'])
    say('', `  ${basename(target)} is ready.`, '', `    cd ${/\s/.test(folder) ? JSON.stringify(folder) : folder}`, `    node .factory/mill.mjs task add "Your first feature"`, '    node .factory/mill.mjs run', '')
    if (!saved.ok) say(`  ${paint('yellow', '●')} Nothing is committed yet: git needs your name and email first.`, '')
  },

  async prove(options, paths) {
    const root = findRoot(process.cwd())
    const config = loadConfig(root)
    const jobs = count(options.jobs, 'jobs') ?? config.prove.jobs
    const perFile = count(options['per-file'], 'per-file') ?? config.prove.perFile
    let done = 0
    step('testing a clean copy first')
    const { files, kept, left } = await proveFiles({
      root, config: { ...config, prove: { ...config.prove, perFile } }, jobs, proof: loadProof(root),
      paths: paths.map((p) => p.replace(/^\.\//, '').replace(/\/$/, '')).filter((p) => p && p !== '.'),
      minutes: count(options.minutes, 'minutes') ?? config.prove.minutes,
      onReady: (facts) => {
        const note = waitNote({ ...facts, jobs })
        if (note) { stepDone(); say('', `  ${note}`) }
      },
      onResult: ({ site, caught }) => step(`${++done} planted, last ${caught ? 'caught' : 'escaped'}: ${site.file}:${site.line}`),
    })
    stepDone()
    if (!Object.keys({ ...files, ...kept }).length && !left.length) return say('', '  Found no code to plant bugs in.', '')
    saveProof(root, files)
    if (!Object.keys(files).length && !left.length) {
      printFiles(kept, config)
      return say('', '  Nothing changed since these were measured. Name a file or folder to measure it again.', '')
    }
    printFiles(files, config)
    const all = Object.values(files)
    const total = (key) => all.reduce((sum, entry) => sum + entry[key], 0)
    say('', `  ${total('caught')} of ${total('planted')} planted bugs were caught.${Object.keys(kept).length ? ` Skipped ${amount(Object.keys(kept).length)} unchanged since last time.` : ''}`)
    if (left.length) say(`  ${paint('yellow', '●')} Time ran out with ${amount(left.length)} to go. Run it again to carry on, or name the folder you care about.`)
    if (total('planted') && !total('caught')) say(`  ${paint('yellow', '●')} None at all. Either nothing here is tested, or the tests load this code from another place,`, '    such as an installed copy. If so, set "prove": { "deps": "install" } and a "setup" command.')
    const escaped = all.flatMap((entry) => entry.escaped)
    if (escaped.length) {
      say('', '  Bugs your tests let through:')
      for (const e of escaped.slice(0, 10)) say(`    ${e.file}:${e.line}  ${paint('dim', describeBug(e).replaceAll('`', ''))}`)
      if (escaped.length > 10) say(`    and ${escaped.length - 10} more in .factory/proof.json`)
      if (all.some((entry) => !holdsUp(entry, config))) say('', `  Next:  ${self()} task from-proof`, '         Turns the weakest files into test-writing tasks an agent can do safely.')
    }
    say('', '  Commit .factory/proof.json, so that CI and your team need not measure again.', '')
  },

  async check(options) {
    const root = findRoot(process.cwd())
    const rules = options.rules && resolve(options.rules, '..')
    const config = loadConfig(rules ?? root)
    if (options.ci && config.setup) {
      const setup = await run(config.setup, { cwd: root, timeoutMs: config.limits.gateMinutes * 60_000 })
      if (setup.code) throw new Error(`Setup failed: ${config.setup}\n${tail(setup.output)}`)
    }
    const result = await check({ root, config, proof: loadProof(rules ?? root), base: options.base ?? config.base, onStep: (name) => step(`checking ${name}`) })
    stepDone()
    say(options.json ? JSON.stringify(result, null, 2) : terminal(result))
    if (options.ci) {
      if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, markdown(result))
      if (result.verdict === 'REVIEW') say('::warning::provenmill: a person should look at this change. See the job summary.')
      process.exitCode = result.verdict === 'STOP' ? 1 : 0
    } else process.exitCode = { PASS: 0, REVIEW: 3, STOP: 1 }[result.verdict]
  },

  async task(options, [action, ...rest]) {
    const root = findRoot(process.cwd())
    const config = loadConfig(root)
    const dir = join(root, '.factory/tasks')
    const save = (id, body) => {
      mkdirSync(dir, { recursive: true })
      const file = join(dir, `${id}.md`)
      if (existsSync(file)) return say(`  kept  .factory/tasks/${id}.md (already there)`)
      writeFileSync(file, body)
      say(`  wrote .factory/tasks/${id}.md`)
    }

    if (action === 'add' && rest.length) {
      const title = rest.join(' ')
      save(slug(title), `---\ntitle: ${title}\n---\nWhat should be different, and why.\n\n## Acceptance\n- Something you can observe when it works.\n`)
      say('  Describe it there, then run it. A "## Holdout" section with a fenced block of commands', '  is checked at the end and never shown to the agent.')
    } else if (action === 'from-proof') {
      const proof = loadProof(root)
      if (!proof) throw new Usage(`Nothing is proven yet. Run "${self()} prove" first.`)
      const tasks = tasksFromProof(proof, config)
      if (!tasks.length) return say('  Every file that was measured holds up, so there is nothing to write.')
      // A file can need a second round, and a finished task keeps its name.
      const finished = new Map(taskStates(root, config).map(({ id, state }) => [id, state === 'merged' || state === 'rejected']))
      for (const task of tasks) {
        let id = task.id
        for (let round = 2; finished.get(id); round++) id = `${task.id}-${round}`
        save(id, task.text)
      }
    } else if (action === 'import' && /^\d+$/.test(rest[0] ?? '')) {
      // A copy, made by a person: later edits to the issue cannot reach an agent.
      const issue = await run(`gh issue view ${rest[0]} --json title,body`, { cwd: root, timeoutMs: 60_000, keepTokens: true })
      if (issue.code) throw new Error(`Could not read issue ${rest[0]}: ${tail(issue.output, 500)}`)
      const task = taskFromIssue(rest[0], JSON.parse(issue.stdout))
      save(task.id, task.text)
      say('  Read it before you run it. Anyone can write an issue.')
    } else if (action === 'list') printQueue(root, config)
    else throw new Usage(`Use: task add "<title>", task from-proof, task import <issue number>, or task list`)
  },

  async run(options, [id]) {
    const root = findRoot(process.cwd())
    const config = options.agent ? { ...loadConfig(root), agent: options.agent } : loadConfig(root)
    const next = () => taskStates(root, config).find((t) => t.state === 'todo')?.id
    let current = id ?? next()
    if (!current) return say(`  No tasks to do. Add one with: ${self()} task add "<title>"`)
    while (current) {
      const name = current
      if (!process.stderr.isTTY) say(`  ${name}: running`)
      const result = await runTask({ root, config, id: name, pr: options.pr, onStep: (what) => step(`${name}: ${what}`) })
      stepDone()
      say(terminal(result), `  ${paint('bold', name)}: ${result.ended}, after ${result.attempts} ${result.attempts === 1 ? 'attempt' : 'attempts'} and ${seconds(result.seconds)}${result.usd == null ? '' : `, $${result.usd.toFixed(2)}`}.`)
      if (result.branch) say(`  Branch  ${result.branch}`, `  Report  .factory/reports/${name}.md`, `  Diff    git diff ${baseRefs(root, config.base)[0]}...${result.branch}`)
      if (result.pr) say(`  Pull request  ${result.pr}`)
      say('')
      if (result.verdict === 'STOP') process.exitCode = 1
      current = options.all ? next() : null
    }
  },

  async status() {
    const root = findRoot(process.cwd())
    const config = loadConfig(root)
    const now = treeAt(root, snapshot(root))
    const entries = Object.entries(loadProof(root)?.files ?? {})
    const current = entries.filter(([file, entry]) => now.get(file) === entry.version)
    if (current.length) printFiles(Object.fromEntries(current), config)
    else say('', `  Nothing is measured yet. A check measures the files a change touches. To see them all: ${self()} prove`)
    if (current.length < entries.length) say(`  ${amount(entries.length - current.length)} changed since being measured, so the score no longer counts.`)
    say(`  ${paint('red', 'closed')}   ${config.closed.join('  ')}`)
    printQueue(root, config)
    const ledger = readLedger(root)
    const runs = ledger.filter((e) => e.event === 'run')
    if (runs.length) {
      const merged = new Set(ledger.filter((e) => e.event === 'merged').map((e) => e.id)).size
      const usd = runs.reduce((sum, r) => sum + (r.usd ?? 0), 0)
      const first = runs.filter((r) => r.attempts === 1 && r.verdict === 'PASS').length
      const unknown = runs.filter((r) => r.usd == null).length
      say(`  ${runs.length} ${runs.length === 1 ? 'run' : 'runs'}, ${first} passed first time, ${merged} merged. $${usd.toFixed(2)} spent${merged ? `, $${(usd / merged).toFixed(2)} per merged change` : ''}${unknown ? ` (${unknown} runs did not report a cost)` : ''}.`, '')
    }
  },
}

// Keeps earlier scores only for files that are still what they were.
function saveProof(root, files) {
  const now = treeAt(root, snapshot(root))
  const earlier = Object.entries(loadProof(root)?.files ?? {}).filter(([file, entry]) => now.get(file) === entry.version)
  const on = new Date().toISOString().slice(0, 10)
  const fresh = Object.entries(files).map(([file, entry]) => [file, { ...entry, on }])
  const merged = [...new Map([...earlier, ...fresh])].sort(([a], [b]) => (a < b ? -1 : 1))
  writeFileSync(join(root, '.factory/proof.json'), `${JSON.stringify({ files: Object.fromEntries(merged) }, null, 2)}\n`)
}

function printFiles(files, config, most = 20) {
  const share = ({ caught, planted }) => caught / planted
  const rows = Object.entries(files).sort(([, a], [, b]) => share(b) - share(a))
  // Good tests do not open a file that the settings close.
  const state = ([file, entry]) => (zoneOf(file, config) === 'closed' ? 'closed' : holdsUp(entry, config) ? 'open' : 'guarded')
  const open = rows.filter((row) => state(row) === 'open')
  const guarded = rows.filter((row) => state(row) !== 'open')
  // On a long list the weakest files matter most.
  const shown = [...open.slice(0, Math.max(5, most - guarded.length)), ...guarded.slice(-most)]
  const width = Math.max(4, ...shown.map(([name]) => name.length))
  say('')
  for (const row of shown) {
    const [name, entry] = row
    say(`  ${paint({ open: 'green', guarded: 'yellow', closed: 'red' }[state(row)], state(row).padEnd(7))}  ${name.padEnd(width)}  ${entry.caught} of ${entry.planted} caught`)
  }
  if (shown.length < rows.length) say('', `  ${rows.length} files: ${open.length} open, ${guarded.length} not. The weakest are shown.`)
}

function printQueue(root, config) {
  const tasks = taskStates(root, config)
  if (!tasks.length) return say('', '  No tasks.', '')
  const width = Math.max(...tasks.map((t) => t.id.length))
  say('', ...tasks.map((t) => `  ${t.id.padEnd(width)}  ${t.state}${t.state === 'review' && t.verdict ? ` (${t.verdict})` : ''}`), '')
}

async function main([name, ...args]) {
  if (!name || name === 'help' || name === '--help' || name === '-h') return say(HELP)
  if (name === '--version' || name === '-v') return say(VERSION)
  if (!Object.hasOwn(commands, name)) throw new Usage(`Unknown command "${name}". Try: provenmill --help`)
  if (args.includes('--help') || args.includes('-h')) return say(HELP)
  let parsed
  try { parsed = parseArgs({ args, options: OPTIONS[name], allowPositionals: true }) } catch (error) { throw new Usage(error.message) }
  await commands[name](parsed.values, parsed.positionals)
}

process.on('SIGINT', () => process.exit(130))
process.on('SIGTERM', () => process.exit(143))
process.on('SIGHUP', () => process.exit(129)) // the terminal was closed
main(process.argv.slice(2)).catch((error) => {
  stepDone()
  console.error(`\n${process.env.PROVENMILL_DEBUG ? error.stack : error.message}\n`)
  process.exitCode = 2
})
