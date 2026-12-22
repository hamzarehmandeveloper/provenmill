// The factory line: one task in, one judged branch out.
//
// What is queued, waiting or merged is worked out from git each time rather than
// stored as a status, so a crash or a deleted branch cannot leave a task stuck.
import { spawnSync } from 'node:child_process'
import { appendFileSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { AS_PROVENMILL, addWorktree, baseRefs, commitOf, git, isMerged, newestOf, tryGit } from './git.mjs'
import { agentFor, promptFor } from './agent.mjs'
import { check, runGate } from './check.mjs'
import { loadProof } from './config.mjs'
import { markdown } from './report.mjs'
import { parseTask } from './tasks.mjs'
import { copyEnv, prepareCopy } from './prove.mjs'
import { run } from './exec.mjs'

const branchOf = (id) => `factory/${id}`
const now = () => new Date().toISOString()

export function readLedger(root) {
  const file = join(root, '.factory/runs.jsonl')
  return existsSync(file) ? readFileSync(file, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []
}
const record = (root, entry) => appendFileSync(join(root, '.factory/runs.jsonl'), `${JSON.stringify({ at: now(), ...entry })}\n`)

export function loadTasks(root) {
  const dir = join(root, '.factory/tasks')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith('.md')).sort().map((f) => parseTask(f.slice(0, -3), readFileSync(join(dir, f), 'utf8')))
}

// todo → review → merged, or rejected when the branch was thrown away.
export function taskStates(root, config) {
  const bases = baseRefs(root, config.base)
  const ledger = readLedger(root)
  return loadTasks(root).map(({ id, title }) => {
    const last = ledger.findLast((entry) => entry.id === id)
    if (last?.event === 'merged') return { id, title, state: 'merged' }
    const branch = commitOf(root, `refs/heads/${branchOf(id)}`)
    const commit = branch ?? (last?.commit && commitOf(root, last.commit))
    if (commit && last && bases.some((base) => isMerged(root, commit, base))) {
      record(root, { id, event: 'merged', commit }) // later edits could hide it
      return { id, title, state: 'merged' }
    }
    return { id, title, state: branch ? 'review' : last ? 'rejected' : 'todo', verdict: last?.verdict }
  })
}

function waitingBranches(root, bases) {
  const branches = git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads/factory/']).split('\n').filter(Boolean)
  return branches.filter((branch) => !bases.some((base) => isMerged(root, branch, base)))
}

// Two attempts that fail alike, apart from timings and paths, mean it is stuck.
const signature = (result) => JSON.stringify([
  result.findings.filter((f) => f.level !== 'note').map((f) => [f.guard, f.where]),
  result.gates.filter((g) => g.status !== 'pass').map((g) => g.output.replace(/\/\S+|\d+/g, '')),
])

// Only a person can clear a zone or size finding; the agent can fix the rest.
const canRetry = (result) => result.findings.some((f) => f.level === 'stop' || (f.level === 'review' && ['bugs', 'tests'].includes(f.guard)))

export async function runTask({ root, config, id, pr = false, onStep = () => {}, ...options }) {
  const task = loadTasks(root).find((t) => t.id === id)
  if (!task) throw new Error(`No task called "${id}" in .factory/tasks.`)
  if (pr) await run('git fetch --quiet origin', { cwd: root, timeoutMs: 60_000, env: { GIT_TERMINAL_PROMPT: '0' } })

  const bases = baseRefs(root, config.base)
  const branch = branchOf(id)
  if (!bases.length) throw new Error('Commit something first, so there is a point to start from.')
  if (commitOf(root, `refs/heads/${branch}`)) throw new Error(`Branch ${branch} already exists. Merge or delete it, then run the task again.`)
  const waiting = waitingBranches(root, bases)
  if (waiting.length >= config.limits.openBranches)
    throw new Error(`${waiting.length} finished branches are waiting for review (limit ${config.limits.openBranches}):\n${waiting.map((b) => `  ${b}`).join('\n')}\nMerge or delete some before starting more.`)

  const startRef = newestOf(root, bases)
  const start = commitOf(root, startRef)
  const copy = addWorktree(root, start, { branch })
  try {
    onStep('setting up a clean copy')
    const exclude = await prepareCopy(root, copy.dir, config, config.setup ? 'install' : 'link')
    for (const gate of config.gates) {
      const before = await runGate(gate, { cwd: copy.dir, timeoutMs: config.limits.gateMinutes * 60_000, env: copyEnv(copy.dir) })
      if (before.status !== 'pass') throw new Error(`"${gate.name}" already fails on ${startRef}, before any agent touched it. Fix that first.\n${before.output}`)
    }

    const proof = loadProof(root)
    const began = performance.now()
    const deadline = began + config.limits.minutes * 60_000
    let usd = null
    let attempts = 0
    let result = null
    let reply = null
    let ended = null
    while (!ended) {
      attempts++
      onStep(`agent, attempt ${attempts} of ${config.limits.attempts}`)
      const agent = agentFor(config, { usdLeft: Math.max(0.01, config.limits.usd - (usd ?? 0)) })
      const output = await run(agent.command, { cwd: copy.dir, env: copyEnv(copy.dir), input: promptFor(task, config, result), timeoutMs: Math.max(1, deadline - performance.now()) })
      reply = output.timedOut ? { message: '', usd: null, spent: false } : agent.read(output)
      if (reply.usd != null) usd = (usd ?? 0) + reply.usd
      if (reply.error) throw new Error(`The agent failed: ${reply.error}`)

      onStep('checking')
      const last = result
      result = await check({ root, cwd: copy.dir, config, proof, from: start, task, exclude, ...options })
      if (!result.files.length) { result.verdict = 'STOP'; ended = 'the agent changed nothing' }
      else if (result.verdict === 'PASS') ended = 'everything passed'
      else if (!canRetry(result)) ended = 'only a person can settle what is left'
      else if (performance.now() >= deadline) ended = `it used its ${config.limits.minutes} minutes`
      else if (reply.spent || (usd ?? 0) >= config.limits.usd) ended = `it used its $${config.limits.usd} budget`
      else if (last && signature(last) === signature(result)) ended = 'the same failure came back twice'
      else if (attempts >= config.limits.attempts) ended = `it used its ${config.limits.attempts} attempts`
    }

    const seconds = (performance.now() - began) / 1000
    const cost = usd == null ? 'not reported by this agent' : `$${usd.toFixed(2)}`
    const report = `${markdown(result, { attempts, cost, ended })}${reply.message ? `\n**The agent says**\n\n${reply.message}\n` : ''}`
    mkdirSync(join(root, '.factory/reports'), { recursive: true })
    writeFileSync(join(root, '.factory/reports', `${id}.md`), report)

    let commit = null
    if (result.files.length) {
      commit = commitWork(root, { start, tree: `${result.commit}^{tree}`, message: `${task.title}\n\nTask: ${id}\nprovenmill: ${result.verdict}` })
      git(root, ['update-ref', `refs/heads/${branch}`, commit])
      copy.keepBranch()
    }
    record(root, { id, event: 'run', verdict: result.verdict, attempts, usd, seconds: Math.round(seconds), ended, commit })
    const url = pr && commit && result.verdict !== 'STOP' ? openPullRequest(root, { branch, base: startRef.replace(/^origin\//, ''), id, task, draft: result.verdict !== 'PASS' }) : null
    return { ...result, id, attempts, usd, seconds, ended, message: reply.message, branch: commit ? branch : null, pr: url }
  } finally {
    copy.remove()
  }
}

// One commit from the exact files that were judged, whatever the agent did to
// the history in its copy.
function commitWork(root, { start, tree, message }) {
  const args = ['commit-tree', tree, '-p', start, '-m', message]
  const mine = tryGit(root, args)
  return mine.ok ? mine.out : git(root, args, { env: AS_PROVENMILL })
}

function openPullRequest(root, { branch, base, id, task, draft }) {
  git(root, ['push', '--quiet', '--set-upstream', 'origin', branch])
  const result = spawnSync('gh', ['pr', 'create', '--head', branch, '--base', base, '--title', task.title, '--body-file', join(root, '.factory/reports', `${id}.md`), ...(draft ? ['--draft'] : [])], { cwd: root, encoding: 'utf8' })
  if (result.error || result.status) throw new Error(`Pushed ${branch}, but could not open the pull request: ${result.error?.message ?? result.stderr.trim()}`)
  return result.stdout.trim()
}
