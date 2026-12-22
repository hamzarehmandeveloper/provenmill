import { baseRefs, changesBetween, forkPoint, snapshot } from './git.mjs'
import { isMissing, run, tail } from './exec.mjs'
import { describeBug } from './bugs.mjs'
import { guard } from './guards.mjs'
import { copyEnv, proveChange } from './prove.mjs'
import { holdsUp, looksGood } from './config.mjs'

// Most linters and compilers print file:line, file(line,col) or an indented
// line:col per problem. Counting those lines is enough to spot "more than before".
// Lines starting with "> " are npm repeating the command it runs.
const PROBLEM = /:\d+(:\d+)?\b|\(\d+,\d+\)|^\s+\d+:\d+\s/
export const countProblems = (output) => output.split('\n').filter((line) => PROBLEM.test(line) && !line.startsWith('> ')).length

export async function runGate(gate, { cwd, timeoutMs, env }) {
  const result = await run(gate.run, { cwd, timeoutMs, env })
  const report = { name: gate.name, run: gate.run, seconds: result.seconds, output: '', problems: null }
  if (result.timedOut) return { ...report, status: 'timeout', output: tail(result.output) }
  if (isMissing(result)) return { ...report, status: 'missing', output: tail(result.output) }
  if (!result.code) return { ...report, status: 'pass' }
  report.problems = countProblems(result.output)
  report.output = tail(result.output)
  const known = gate.ratchet && report.problems > 0 && report.problems <= gate.ratchet
  return { ...report, status: known ? 'pass' : 'fail' }
}

const GATE_MESSAGES = {
  fail: (gate, result) => gate.ratchet && result.problems
    ? `${result.problems} problems, up from the ${gate.ratchet} this project already had. Fix the new ones.`
    : `\`${gate.run}\` failed.`,
  missing: (gate) => `\`${gate.run}\` could not be started, so this gate checked nothing.`,
  timeout: (gate) => `\`${gate.run}\` did not finish in time.`,
}

const OUT_OF_TIME = 'Time ran out before this file could be proven. Raise prove.minutes, or make the tests faster with prove.run.'

// Judges the work in `cwd` against the point where it left `base`.
// STOP: something is wrong. REVIEW: a person should look, and here is why.
// PASS: every gate is green, and the tests caught bugs planted in this very change
// and in the files it touches.
export async function check({ root, cwd = root, config, proof, base = config.base, from = null, task = null, exclude = [], onStep = () => {}, ...options }) {
  const commit = snapshot(cwd, exclude)
  const start = from ?? forkPoint(cwd, baseRefs(cwd, base), commit)
  const changes = changesBetween(cwd, start, commit)
  const findings = guard(changes, { config, task })
  const add = (level, name, where, message) => findings.push({ level, guard: name, where, message })

  const gates = []
  const where = { cwd, timeoutMs: config.limits.gateMinutes * 60_000, env: cwd === root ? {} : copyEnv(cwd) }
  for (const gate of config.gates) {
    onStep(gate.name)
    const result = await runGate(gate, where)
    gates.push(result)
    if (result.status !== 'pass') add('stop', gate.name, null, GATE_MESSAGES[result.status](gate, result))
  }

  for (const command of task?.holdout ?? []) {
    onStep('holdout')
    const result = await run(command, where)
    if (result.code || result.timedOut) {
      add('stop', 'holdout', null, 'A hidden acceptance check failed. Read the acceptance criteria again; something they ask for is missing or wrong.')
      break
    }
  }

  let bugs = null
  if (!findings.some((f) => f.level === 'stop')) {
    onStep('bugs')
    const { first, files, blank } = await proveChange({ root, config, commit, from: start, changes, proof, file: task?.file, ...options })
    const escapes = (level, { escaped }) => {
      for (const { file, line, before, after } of escaped)
        add(level, 'bugs', `${file}:${line}`, `No test notices ${describeBug({ before, after })} here. Add one that does.`)
    }
    bugs = first
    escapes(first.planted && !looksGood(first, config) ? 'review' : 'note', first)
    if (first.partial) add('review', 'zone', null, 'Time ran out before every bug for this change was planted. Raise prove.minutes, or make the tests faster with prove.run.')

    // A task about one file is judged on fresh bugs in that file.
    if (task?.file && files[task.file]) {
      bugs = files[task.file]
      escapes(holdsUp(bugs, config) ? 'note' : 'review', bugs)
      if (looksGood(bugs, config) && !holdsUp(bugs, config) || !bugs.planted) add('review', 'zone', task.file, OUT_OF_TIME)
      delete files[task.file]
    } else if (task?.file) {
      add('review', 'zone', task.file, 'This task is about a file that is gone, or that no bug can be planted in, so nothing shows that the new tests help.')
    }
    for (const [file, result] of Object.entries(files)) {
      const score = `${result.caught} of ${result.planted} bugs planted in this file were caught`
      if (holdsUp(result, config)) add('note', 'zone', file, `${score}, measured just now.`)
      else if (looksGood(result, config) || !result.planted) add('review', 'zone', file, OUT_OF_TIME)
      else add('review', 'zone', file, `Only ${score}. This change may break something here that no test would notice.`)
    }
    for (const file of blank) add('review', 'zone', file, 'No bug can be planted in this file, so nothing shows the tests cover what it does.')
  }

  const has = (level) => findings.some((f) => f.level === level)
  const verdict = has('stop') ? 'STOP' : has('review') ? 'REVIEW' : 'PASS'
  return { verdict, commit, files: changes.map((c) => c.file), gates, bugs, findings }
}
