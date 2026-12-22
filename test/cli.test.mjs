import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync, writeFileSync } from 'node:fs'
import { join, delimiter } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { makeRepo, tempDir, write, commitAll, sh, SAMPLE, AGE, AGE_TEST } from './helpers.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
function mill(cwd, args, extra = {}) {
  const env = { ...process.env, NO_COLOR: '1', ...extra }
  delete env.NODE_TEST_CONTEXT
  const { status, stdout, stderr } = spawnSync('node', [CLI, ...args], { cwd, encoding: 'utf8', env })
  return { code: status, out: stdout + stderr }
}

// A project with the factory settings in place, and an agent that adds a
// function together with its test.
function project(t, { agent = 'true', files = {} } = {}) {
  const settings = { agent, gates: [{ name: 'test', run: 'node test/all.mjs' }] }
  return makeRepo(t, {
    ...SAMPLE, ...files, '.factory/factory.json': JSON.stringify(settings), '.factory/.gitignore': 'tasks/\nreports/\nruns.jsonl\n',
  })
}
function goodAgent(t) {
  const script = join(tempDir(t), 'agent.cjs')
  writeFileSync(script, `const fs = require('fs')
const name = /# Task: (\\w+)/.exec(fs.readFileSync(0, 'utf8'))[1]
fs.appendFileSync('src/age.mjs', 'export const ' + name + ' = (n) => n > 9\\n')
fs.writeFileSync('test/all.mjs', "import './age.mjs'\\nimport { " + name + " } from '../src/age.mjs'\\nif (" + name + "(9) || !" + name + "(10)) throw new Error('assert')\\n")
`)
  return `node ${script}`
}

test('in CI only STOP fails the job; REVIEW leaves a warning and a summary', (t) => {
  const root = project(t)
  sh(root, 'git', 'checkout', '-q', '-b', 'feature')
  const summary = join(tempDir(t), 'summary.md')
  const ci = () => mill(root, ['check', '--ci', '--base', 'main'], { GITHUB_STEP_SUMMARY: summary })
  write(root, { 'lib/loose.mjs': SAMPLE['lib/loose.mjs'] + 'export const big = (n) => n > 9\n' })
  const review = ci()
  assert.equal(review.code, 0)
  assert.match(review.out, /::warning::/)
  assert.match(readFileSync(summary, 'utf8'), /REVIEW/)
  write(root, { 'src/age.mjs': AGE.replace('>= 18', '>= 21') })
  assert.equal(ci().code, 1)
})

test('run --all works through the queue, and status adds up what came of it', (t) => {
  const root = project(t, { agent: goodAgent(t) })
  assert.match(mill(root, ['run']).out, /No tasks to do/)
  mill(root, ['task', 'add', 'alpha'])
  mill(root, ['task', 'add', 'beta'])
  const all = mill(root, ['run', '--all'])
  assert.equal(all.code, 0, all.out)
  assert.match(all.out, /alpha: everything passed, after 1 attempt/)
  assert.match(all.out, /Branch +factory\/beta/)
  sh(root, 'git', 'merge', '-q', 'factory/alpha')
  const status = mill(root, ['status']).out
  assert.match(status, /alpha +merged/)
  assert.match(status, /beta +review \(PASS\)/)
  assert.match(status, /2 runs, 2 passed first time, 1 merged\. \$0\.00 spent, \$0\.00 per merged change \(2 runs did not report a cost\)/)
})

test('a run that ends in STOP exits 1', (t) => {
  const root = project(t, { agent: 'echo broken > src/age.mjs' })
  mill(root, ['task', 'add', 'alpha'])
  const { code, out } = mill(root, ['run', 'alpha'])
  assert.equal(code, 1)
  assert.match(out, /same failure came back twice, after 2 attempts/)
})

test('--agent replaces the configured agent for one run', (t) => {
  const root = project(t, { agent: 'exit 9' })
  mill(root, ['task', 'add', 'alpha'])
  assert.equal(mill(root, ['run', '--agent', goodAgent(t)]).code, 0)
})

test('task import copies an issue and reminds you to read it', (t) => {
  const root = project(t)
  const bin = tempDir(t)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\necho '{"title":"Fix paging","body":"It skips one."}'\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  const { code, out } = mill(root, ['task', 'import', '7'], { PATH: bin + delimiter + process.env.PATH })
  assert.equal(code, 0, out)
  assert.match(out, /Anyone can write an issue/)
  assert.match(readFileSync(join(root, '.factory/tasks/issue-7-fix-paging.md'), 'utf8'), /It skips one/)
  assert.match(mill(root, ['task', 'list']).out, /issue-7-fix-paging +todo/)
})

test('task add never replaces a task you already wrote', (t) => {
  const root = project(t)
  mill(root, ['task', 'add', 'alpha'])
  write(root, { '.factory/tasks/alpha.md': 'mine' })
  assert.match(mill(root, ['task', 'add', 'alpha']).out, /kept/)
  assert.equal(readFileSync(join(root, '.factory/tasks/alpha.md'), 'utf8'), 'mine')
})

test('prove explains a total miss, and says when nothing can be planted', (t) => {
  const none = project(t, { files: { 'test/all.mjs': '' } })
  const miss = mill(none, ['prove', '--per-file', '1'])
  assert.match(miss.out, /None at all/)
  assert.match(mill(none, ['prove', 'docs']).out, /Found no code/)
})

test('status shows the best protected files first, and drops scores of files that changed', (t) => {
  const root = project(t, { files: { 'src/a.mjs': 'a', 'src/b.mjs': 'b', 'src/c.mjs': 'c', 'src/d.mjs': 'd' } })
  const entry = (name, planted, caught) => [`src/${name}.mjs`, { version: sh(root, 'git', 'rev-parse', `HEAD:src/${name}.mjs`), planted, caught, sites: 40, escaped: [] }]
  writeFileSync(join(root, '.factory/proof.json'), JSON.stringify({ files: Object.fromEntries([entry('a', 6, 1), entry('b', 18, 18), entry('c', 6, 3), entry('d', 18, 18)]) }))
  writeFileSync(join(root, 'src/d.mjs'), 'changed')
  const { out } = mill(root, ['status'])
  assert.deepEqual([...out.matchAll(/(open|guarded) +src\/(\w)/g)].map((m) => `${m[2]} ${m[1]}`), ['b open', 'c guarded', 'a guarded'])
  assert.match(out, /1 files? changed since/)
})

test('a closed file is never shown as open, however good its tests are', (t) => {
  const root = project(t, { files: { 'src/billing/a.mjs': 'a' } })
  const entry = { version: sh(root, 'git', 'rev-parse', 'HEAD:src/billing/a.mjs'), planted: 18, caught: 18, sites: 40, escaped: [] }
  writeFileSync(join(root, '.factory/proof.json'), JSON.stringify({ files: { 'src/billing/a.mjs': entry } }))
  const { out } = mill(root, ['status'])
  assert.match(out, /closed +src\/billing\/a\.mjs  18 of 18 caught/)
  assert.doesNotMatch(out, /open/)
})

test('a file that is still weak after its first task gets another one', (t) => {
  const root = project(t)
  mill(root, ['prove'])
  mill(root, ['task', 'from-proof'])
  sh(root, 'git', 'branch', 'factory/prove-lib-loose-mjs')
  const commit = sh(root, 'git', 'rev-parse', 'HEAD')
  writeFileSync(join(root, '.factory/runs.jsonl'), `${JSON.stringify({ id: 'prove-lib-loose-mjs', event: 'merged', commit })}\n`)
  assert.match(mill(root, ['task', 'from-proof']).out, /wrote .*prove-lib-loose-mjs-2\.md/)
})

test('wrong numbers, wrong subcommands and missing names are refused', (t) => {
  const root = project(t)
  for (const args of [['prove', '--jobs', '0'], ['prove', '--minutes', 'soon'], ['task', 'delete'], ['task', 'add'], ['new'], ['run', 'nope']])
    assert.equal(mill(root, args).code, 2, args.join(' '))
  assert.equal(mill(tempDir(t), ['check']).code, 2)
})
