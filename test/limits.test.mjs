// What a task may spend, how long things may take, and what gets reported.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, delimiter } from 'node:path'
import { runTask } from '../src/run.mjs'
import { check, countProblems } from '../src/check.mjs'
import { run, tail } from '../src/exec.mjs'
import { agentFor } from '../src/agent.mjs'
import { markdown, seconds, terminal, waitNote } from '../src/report.mjs'
import { findSites } from '../src/bugs.mjs'
import { makeRepo, tempDir, write, sh, config, SAMPLE, AGE } from './helpers.mjs'

const IGNORE = { '.factory/.gitignore': 'tasks/\nreports/\nruns.jsonl\n' }
const BROKEN = AGE.replace('>= 18', '>= 21')
const ledger = (root) => readFileSync(join(root, '.factory/runs.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))

function project(t) {
  const root = makeRepo(t, { ...SAMPLE, ...IGNORE })
  write(root, { '.factory/tasks/a.md': '# A task' })
  return root
}

// Stands in for the real claude: notes its arguments, breaks the code, reports a cost.
function fakeClaude(t, usd) {
  const bin = tempDir(t)
  writeFileSync(join(bin, 'claude'), `#!/usr/bin/env node
require('fs').appendFileSync(${JSON.stringify(join(bin, 'args'))}, process.argv.join(' ') + '\\n')
require('fs').writeFileSync('src/age.mjs', ${JSON.stringify(BROKEN)} + '// ' + Date.now())
console.log(JSON.stringify({ result: 'tried', is_error: false, subtype: 'success', total_cost_usd: ${usd} }))
`)
  chmodSync(join(bin, 'claude'), 0o755)
  const path = process.env.PATH
  process.env.PATH = bin + delimiter + path
  t.after(() => { process.env.PATH = path })
  return () => readFileSync(join(bin, 'args'), 'utf8').trim().split('\n').map((line) => /--max-budget-usd (\S+)/.exec(line)[1])
}

test('a task stops when its money is gone, and each attempt is told what is left', async (t) => {
  const root = project(t)
  const budgets = fakeClaude(t, 0.75)
  const result = await runTask({ root, id: 'a', config: config({ limits: { usd: 1, attempts: 9 } }) })
  assert.deepEqual(budgets(), ['1.00', '0.25'])
  assert.deepEqual([result.verdict, result.attempts, result.usd], ['STOP', 2, 1.5])
  assert.match(result.ended, /\$1 budget/)
  assert.deepEqual(ledger(root).map((e) => [e.id, e.event, e.verdict, e.attempts, e.usd]), [['a', 'run', 'STOP', 2, 1.5]])
  assert.match(readFileSync(join(root, '.factory/reports/a.md'), 'utf8'), /attempts: 2 · cost: \$1\.50/)
})

test('codex reports no cost, so it can never look as if its money ran out', () => {
  const codex = agentFor(config({ agent: 'codex' }), { usdLeft: 1 })
  assert.deepEqual(codex.read({ code: 0, stdout: 'done', output: 'done' }), { message: 'done', usd: null, error: null, spent: false })
})

test('a long wait is announced with a way to shorten it, a short one is not', () => {
  assert.equal(waitNote({ seconds: 2, planned: 18, jobs: 1 }), null)
  assert.match(waitNote({ seconds: 28, planned: 18, jobs: 1 }), /takes 28s.*about 9 minutes.*--jobs 3/s)
  assert.match(waitNote({ seconds: 28, planned: 18, jobs: 3 }), /about 4 minutes/)
  assert.doesNotMatch(waitNote({ seconds: 28, planned: 18, jobs: 3 }), /--jobs/)
})

test('stopping a command also stops what it started in the background', async (t) => {
  const dir = tempDir(t)
  write(dir, {
    'child.cjs': "require('fs').writeFileSync('pid', String(process.pid)); setInterval(() => {}, 1000)",
    'parent.cjs': "require('child_process').spawn(process.execPath, ['child.cjs'], { detached: true, stdio: 'ignore' }); setInterval(() => {}, 1000)",
  })
  const { timedOut } = await run('node parent.cjs', { cwd: dir, timeoutMs: 1500 })
  assert.equal(timedOut, true)
  const pid = Number(readFileSync(join(dir, 'pid'), 'utf8'))
  t.after(() => { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } })
  await new Promise((resolve) => setTimeout(resolve, 200))
  assert.throws(() => process.kill(pid, 0), /ESRCH/)
})

test('a reply nobody can read is an error, not an empty budget', () => {
  const claude = agentFor(config({ agent: 'claude' }), { usdLeft: 1 })
  assert.deepEqual(claude.read({ code: 0, stdout: 'Welcome!', output: 'Welcome!' }), { message: '', usd: null, error: 'claude did not return JSON', spent: false })
  assert.equal(claude.read({ code: 1, stdout: '', output: 'not signed in' }).error, 'not signed in')
})

test('a task stops after its attempts, keeping the unfinished branch for a person', async (t) => {
  const root = project(t)
  const script = join(tempDir(t), 'agent.cjs')
  writeFileSync(script, `const fs = require('fs')
fs.writeFileSync('src/age.mjs', fs.existsSync('one.md') ? 'not javascript' : 'export const nothing = null')
fs.writeFileSync('one.md', 'x')`)
  const agent = `node ${script}`
  const result = await runTask({ root, id: 'a', config: config({ agent, limits: { attempts: 2 } }) })
  assert.match(result.ended, /2 attempts/)
  assert.equal(result.usd, null)
  assert.match(sh(root, 'git', 'branch', '--list', 'factory/a'), /factory\/a/)
  assert.match(readFileSync(join(root, '.factory/reports/a.md'), 'utf8'), /cost: not reported by this agent/)
})

test('a task stops when its time is up and what exists is still judged', async (t) => {
  const root = project(t)
  const result = await runTask({ root, id: 'a', config: config({ agent: 'echo broken > src/age.mjs; sleep 30', limits: { minutes: 0.02 } }) })
  assert.match(result.ended, /0\.02 minutes/)
  assert.deepEqual([result.verdict, result.files], ['STOP', ['src/age.mjs']])
  assert.ok(result.seconds < 15)
})

test('a gate that never finishes is stopped and reported', async (t) => {
  const root = makeRepo(t, SAMPLE)
  const slow = config({ gates: [{ name: 'test', run: 'sleep 30' }], limits: { gateMinutes: 0.005 } })
  const result = await check({ root, config: slow, proof: null })
  assert.deepEqual([result.verdict, result.gates[0].status], ['STOP', 'timeout'])
  assert.ok(result.gates[0].seconds < 10)
})

test('a command cannot leave background processes behind', async (t) => {
  const file = join(tempDir(t), 'late')
  await run(`(sleep 0.4; echo x > '${file}') >/dev/null 2>&1 & true`, {})
  await run('sleep 0.7', {})
  assert.equal(existsSync(file), false)
})

test('reports how long a command took, in seconds', async () => {
  const { seconds: took, code } = await run('sleep 0.3; exit 4', {})
  assert.equal(code, 4)
  assert.ok(took >= 0.3 && took < 3, String(took))
})

test('counts one problem per reported place, in the formats linters use', () => {
  const output = ['> eslint .', '', '/a/b.js', '  12:5  error  no', 'src/a.ts(3,5): error TS1', 'a.go:3:5: bad', 'a.py:9: bad', '✖ 4 problems'].join('\n')
  assert.equal(countProblems(output), 4)
})

test('formats durations and keeps the end of long output', () => {
  assert.deepEqual([seconds(1.25), seconds(59.94), seconds(60), seconds(125)], ['1.3s', '59.9s', '1m 0s', '2m 5s'])
  assert.equal(tail('abc'), 'abc')
  assert.equal(tail('0123456789', 4), '…6789')
})

const gate = { name: 'test', run: 'x', status: 'pass', seconds: 1, output: '', problems: null }
const base = { verdict: 'PASS', files: ['a.js'], gates: [gate], bugs: { planted: 0, caught: 0, escaped: [] }, findings: [] }

test('says plainly why no bugs were planted, or that there was no time for all', () => {
  assert.match(terminal(base), /✔ bugs +none planted; this change has no logic/)
  assert.match(terminal(base), /\(1 file\)/)
  assert.match(markdown({ ...base, files: ['a', 'b'] }), /<sub>2 files/)
  assert.match(terminal({ ...base, bugs: null, verdict: 'STOP' }), /● bugs +not planted, because the line had already stopped/)
  assert.match(terminal({ ...base, bugs: { planted: 3, caught: 2, escaped: [], partial: true } }), /● bugs +2 of 3 caught \(ran out of time/)
  assert.match(terminal({ ...base, gates: [{ ...gate, problems: 7 }] }), /pass, 7 known problems/)
})

test('shows output only for gates that failed, and sorts findings by how serious they are', () => {
  const findings = [{ level: 'note', guard: 'c', where: null, message: 'C' }, { level: 'review', guard: 'b', where: 'x:1', message: 'B' }, { level: 'stop', guard: 'a', where: null, message: 'A' }]
  const text = terminal({ ...base, verdict: 'STOP', findings, gates: [{ ...gate, output: 'quiet' }, { ...gate, name: 'lint', status: 'fail', output: 'loud' }] })
  assert.match(text, /── lint ──\n +loud/)
  assert.equal(text.includes('quiet'), false)
  const report = markdown({ ...base, findings }, { attempts: 2, cost: null })
  assert.ok(report.indexOf('Stopped by') < report.indexOf('Look at') && report.indexOf('Look at') < report.indexOf('Also seen'))
  assert.match(report, /- \*\*b\*\* `x:1`: B/)
  assert.match(report, /attempts: 2/)
  assert.equal(report.includes('cost'), false)
})

test('nested braces inside a template string do not hide the code after it', () => {
  const code = 'const t = `${ { a: { b: 1 } }.a.b } a === b`\nconst ok = c === d'
  const lines = findSites('a.js', code).filter((s) => s.before === ' === ').map((s) => s.line)
  assert.deepEqual(lines, [2])
})
