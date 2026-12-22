import { baseRefs, changesBetween, forkPoint, snapshot } from './git.mjs'
import { isMissing, run, tail } from './exec.mjs'
import { guard } from './guards.mjs'
import { copyEnv, proveAreas, proveChange } from './prove.mjs'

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

// Judges the work in `cwd` against the point where it left `base`.
// STOP: something is wrong. REVIEW: a person should look, and here is why.
// PASS: every gate is green, and bugs planted in this very change were caught.
export async function check({ root, cwd = root, config, proof, base = config.base, from = null, task = null, exclude = [], onStep = () => {}, ...options }) {
  const commit = snapshot(cwd, exclude)
  const changes = changesBetween(cwd, from ?? forkPoint(cwd, baseRefs(cwd, base), commit), commit)
  const findings = guard(changes, { config, proof, task })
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
    const shared = { root, config, commit, ...options }
    bugs = await proveChange({ ...shared, changes })
    if (task?.area) {
      const { areas, partial } = await proveAreas({ ...shared, only: task.area })
      bugs.partial ||= partial
      for (const area of Object.values(areas)) {
        bugs.planted += area.planted
        bugs.caught += area.caught
        bugs.escaped.push(...area.escaped)
      }
    }
    const enough = bugs.planted === 0 || bugs.caught / bugs.planted >= config.prove.open
    for (const { file, line, before, after } of bugs.escaped)
      add(enough ? 'note' : 'review', 'bugs', `${file}:${line}`, `Changing \`${before.trim()}\` to \`${after.trim()}\` here breaks no test. Add one that notices.`)
  }

  const has = (level) => findings.some((f) => f.level === level)
  const verdict = has('stop') ? 'STOP' : has('review') ? 'REVIEW' : 'PASS'
  return { verdict, commit, files: changes.map((c) => c.file), gates, bugs, findings }
}
