import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync, readdirSync, writeFileSync, chmodSync } from 'node:fs'
import { join, delimiter } from 'node:path'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { setTimeout as wait } from 'node:timers/promises'
import { runTask, taskStates } from '../src/run.mjs'
import { agentFor, promptFor } from '../src/agent.mjs'
import { makeRepo, tempDir, write, commitAll, sh, config, SAMPLE, AGE, AGE_TEST } from './helpers.mjs'

const GOOD_CODE = `${AGE}export function isFree(age) {\n  return age <= 3\n}\n`
const GOOD_TEST = `${AGE_TEST.replace('fare }', 'fare, isFree }')}assert.deepEqual([2, 3, 4].map(isFree), [true, true, false])\n`
const IGNORE = { '.factory/.gitignore': 'tasks/\nreports/\nruns.jsonl\n' }

// An "agent" is a script that gets the prompt on stdin and edits files.
function setup(t, script, { files = {}, task = '# Free entry\nUnder fours are free.', settings = {} } = {}) {
  const agent = join(tempDir(t), 'agent.mjs')
  writeFileSync(agent, `import { readFileSync, writeFileSync, rmSync, existsSync } from 'node:fs'
const prompt = readFileSync(0, 'utf8')
const GOOD_CODE = ${JSON.stringify(GOOD_CODE)}, GOOD_TEST = ${JSON.stringify(GOOD_TEST)}
${script}`)
  const root = makeRepo(t, { ...SAMPLE, ...IGNORE, ...files })
  write(root, { '.factory/tasks/free.md': task })
  return { root, config: config({ agent: `node ${agent}`, ...settings }) }
}
const go = ({ root, config }, id = 'free', options = {}) => runTask({ root, config, id, seed: 's', floorMs: 2000, ...options })
const DO_IT = "writeFileSync('src/age.mjs', GOOD_CODE); writeFileSync('test/age.mjs', GOOD_TEST)"

test('turns a task into a proven branch and leaves the main checkout alone', async (t) => {
  const f = setup(t, `${DO_IT}; console.log('All done.')`)
  const result = await go(f)
  assert.equal(result.verdict, 'PASS')
  assert.equal(result.branch, 'factory/free')
  assert.equal(result.attempts, 1)
  assert.match(sh(f.root, 'git', 'show', 'factory/free:src/age.mjs'), /isFree/)
  assert.equal(sh(f.root, 'git', 'log', '-1', '--format=%s', 'factory/free'), 'Free entry')
  assert.equal(readFileSync(join(f.root, 'src/age.mjs'), 'utf8'), AGE)
  assert.equal(sh(f.root, 'git', 'status', '--porcelain'), '')
  assert.equal(sh(f.root, 'git', 'worktree', 'list').split('\n').length, 1)
  const report = readFileSync(join(f.root, '.factory/reports/free.md'), 'utf8')
  assert.match(report, /PASS/)
  assert.match(report, /All done\./)
})

test('shows the agent what failed and lets it try again', async (t) => {
  const f = setup(t, `if (prompt.includes('AssertionError')) { ${DO_IT} } else writeFileSync('src/age.mjs', GOOD_CODE.replace('>= 18', '>= 21'))`)
  const result = await go(f)
  assert.equal(result.verdict, 'PASS')
  assert.equal(result.attempts, 2)
})

test('asks for better tests when planted bugs escape', async (t) => {
  const f = setup(t, `writeFileSync('src/age.mjs', GOOD_CODE); if (prompt.includes('No test notices')) writeFileSync('test/age.mjs', GOOD_TEST)`)
  const result = await go(f)
  assert.deepEqual([result.verdict, result.attempts], ['PASS', 2])
})

test('gives up when the same failure comes back, instead of paying for it again', async (t) => {
  const f = setup(t, "writeFileSync('src/age.mjs', GOOD_CODE.replace('>= 18', '>= 21'))", { settings: { limits: { attempts: 9 } } })
  const result = await go(f)
  assert.deepEqual([result.verdict, result.attempts], ['STOP', 2])
  assert.match(result.ended, /same/)
})

test('never starts an agent on a project that is already failing', async (t) => {
  const f = setup(t, "writeFileSync(process.env.HOME + '/never', '')", { files: { 'test/all.mjs': "throw new Error('was red')" } })
  await assert.rejects(go(f), /was red/)
  assert.equal(sh(f.root, 'git', 'branch', '--list', 'factory/*'), '')
})

test('an agent that crashes leaves no claim behind, so the task can run again', async (t) => {
  const f = setup(t, "console.error('not signed in'); process.exit(1)")
  await assert.rejects(go(f), /not signed in/)
  assert.equal(sh(f.root, 'git', 'branch', '--list', 'factory/*'), '')
  assert.equal(taskStates(f.root, f.config)[0].state, 'todo')
})

test('an agent that changes nothing has not finished', async (t) => {
  const result = await go(setup(t, "console.log('looks good to me')"))
  assert.equal(result.verdict, 'STOP')
  assert.match(result.ended, /changed nothing/)
})

test('an agent cannot loosen the rules it is judged by', async (t) => {
  const f = setup(t, `${DO_IT}; writeFileSync('.factory/factory.json', '{}')`)
  const result = await go(f)
  assert.equal(result.verdict, 'STOP')
  assert.ok(result.findings.some((x) => x.guard === 'zone' && x.where === '.factory/factory.json'))
})

test('the agent sees neither the holdout, nor the task file, nor publishing tokens', async (t) => {
  process.env.GITHUB_TOKEN = 'token-for-test'
  t.after(() => delete process.env.GITHUB_TOKEN)
  const f = setup(t, `writeFileSync('notes.md', JSON.stringify([prompt.includes('sneaky'), existsSync('.factory/tasks'), process.env.GITHUB_TOKEN ?? null]))`,
    { task: '# Notes\n\n## Holdout\n```\ntest -f notes.md # sneaky\n```\n' })
  const result = await go(f)
  assert.equal(result.verdict, 'PASS')
  assert.equal(sh(f.root, 'git', 'show', 'factory/free:notes.md'), '[false,false,null]')
})

test('stops producing when enough finished work is waiting for review', async (t) => {
  const f = setup(t, DO_IT, { settings: { limits: { openBranches: 1 } } })
  await go(f)
  write(f.root, { '.factory/tasks/second.md': '# Second' })
  await assert.rejects(go(f, 'second'), /waiting for review/)
  sh(f.root, 'git', 'merge', '-q', 'factory/free')
  assert.equal(taskStates(f.root, f.config).find((s) => s.id === 'free').state, 'merged')
  await go(f, 'second').catch((error) => assert.fail(error))
})

test('a task remembers it was merged after a squash and after its branch is gone', async (t) => {
  const f = setup(t, DO_IT)
  await go(f)
  assert.equal(taskStates(f.root, f.config)[0].state, 'review')
  sh(f.root, 'git', 'merge', '-q', '--squash', 'factory/free')
  commitAll(f.root, 'squashed')
  assert.equal(taskStates(f.root, f.config)[0].state, 'merged')
  sh(f.root, 'git', 'branch', '-q', '-D', 'factory/free')
  write(f.root, { 'src/age.mjs': 'export const rewritten = 1\n' })
  commitAll(f.root, 'later edit to the same lines')
  assert.equal(taskStates(f.root, f.config)[0].state, 'merged')
})

test('deleting an unmerged branch rejects the task rather than queueing it again', async (t) => {
  const f = setup(t, DO_IT)
  await go(f)
  sh(f.root, 'git', 'branch', '-q', '-D', 'factory/free')
  assert.equal(taskStates(f.root, f.config)[0].state, 'rejected')
})

test('does not commit linked dependencies', async (t) => {
  const f = setup(t, DO_IT, { files: { '.gitignore': 'node_modules/\n' } })
  write(f.root, { 'node_modules/dep/index.js': '' })
  await go(f)
  assert.equal(sh(f.root, 'git', 'ls-tree', '-r', '--name-only', 'factory/free').includes('node_modules'), false)
})

test('--pr pushes the branch and opens a pull request carrying the evidence', async (t) => {
  const f = setup(t, DO_IT)
  const remote = tempDir(t)
  sh(remote, 'git', 'init', '-q', '--bare', '-b', 'main')
  sh(f.root, 'git', 'remote', 'add', 'origin', remote)
  sh(f.root, 'git', 'push', '-q', 'origin', 'main')
  const bin = tempDir(t)
  writeFileSync(join(bin, 'gh'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${bin}/args'\necho https://example.test/pr/1\n`)
  chmodSync(join(bin, 'gh'), 0o755)
  const path = process.env.PATH
  process.env.PATH = bin + delimiter + path
  t.after(() => { process.env.PATH = path })
  const result = await go(f, 'free', { pr: true })
  assert.equal(result.pr, 'https://example.test/pr/1')
  assert.match(sh(remote, 'git', 'branch'), /factory\/free/)
  const args = readFileSync(join(bin, 'args'), 'utf8')
  assert.match(args, /--base\nmain\n/)
  assert.equal(args.includes('--draft'), false)
})

test('claude: passes the remaining budget, allows only the gate commands, reads the cost back', () => {
  const agent = agentFor(config(), { usdLeft: 1.5 })
  assert.match(agent.command, /^claude -p .*--max-budget-usd 1\.50/)
  assert.match(agent.command, /'Bash\(node test\/all\.mjs\)'/)
  assert.deepEqual(agent.read({ stdout: '{"result":"ok","is_error":false,"total_cost_usd":0.4,"subtype":"success"}', code: 0 }), { message: 'ok', usd: 0.4, error: null, spent: false })
  assert.equal(agent.read({ stdout: '{"is_error":true,"subtype":"error_max_budget_usd","total_cost_usd":1.6}', code: 1 }).spent, true)
  assert.match(agent.read({ stdout: '{"is_error":true,"subtype":"success","result":"Invalid API key"}', code: 1 }).error, /Invalid API key/)
  assert.match(agent.read({ stdout: '', code: 127, output: 'command not found' }).error, /not found/)
  assert.match(agent.read({ stdout: '', code: 9, output: '' }).error, /exit code 9/)
  assert.match(agent.read({ stdout: 'hello', code: 0, output: 'hello' }).error, /did not return JSON/)
})

test('codex: runs sandboxed to the workspace and reports no cost rather than zero', () => {
  const agent = agentFor(config({ agent: 'codex' }), { usdLeft: 1 })
  assert.match(agent.command, /^codex exec --sandbox workspace-write/)
  assert.equal(agent.read({ stdout: 'done', code: 0 }).usd, null)
})

test('tells the agent its scope, and that checking and committing are not its job', () => {
  const task = { title: 'T', brief: 'B', allow: ['src/**'], testsOnly: false }
  const prompt = promptFor(task, config(), null)
  assert.match(prompt, /only files matching: src\/\*\*/)
  assert.match(prompt, /Do not commit, push, or run the factory check/)
  assert.match(promptFor({ ...task, testsOnly: true }, config(), null), /only test files/)
})

for (const [signal, code, when] of [['SIGINT', 130, 'Ctrl-C'], ['SIGHUP', 129, 'closing the terminal']]) {
  test(`${when} during a run leaves nothing behind`, async (t) => {
    const marker = join(tempDir(t), 'agent')
    const f = setup(t, '')
    const agent = `echo $$ $PWD > ${marker}; sleep 60`
    write(f.root, { '.factory/factory.json': JSON.stringify({ agent, gates: f.config.gates }) })
    const cli = spawn('node', [new URL('../src/cli.mjs', import.meta.url).pathname, 'run', 'free'], { cwd: f.root, stdio: 'ignore' })
    while (!existsSync(marker) || !readFileSync(marker, 'utf8').includes('/repo')) await wait(50)
    const [pid, folder] = readFileSync(marker, 'utf8').trim().split(' ')
    cli.kill(signal)
    assert.equal((await once(cli, 'exit'))[0], code)
    assert.equal(existsSync(folder), false)
    assert.equal(sh(f.root, 'git', 'branch', '--list', 'factory/*'), '')
    assert.equal(sh(f.root, 'git', 'worktree', 'list').split('\n').length, 1)
    await wait(100)
    assert.throws(() => process.kill(Number(pid), 0), /ESRCH/)
  })
}

test('python: an editable install does not make the gates test the original instead of the change', async (t) => {
  const f = setup(t, "writeFileSync('src/shop/tax.py', 'def tax(n):\\n    return n * 9\\n')", {
    files: {
      '.gitignore': '.venv/\n__pycache__/\n',
      'src/shop/__init__.py': '',
      'src/shop/tax.py': 'def tax(n):\n    return n * 2\n',
      'tests/test_tax.py': 'import unittest\nfrom shop.tax import tax\nclass T(unittest.TestCase):\n    def test(self):\n        self.assertEqual(tax(5), 10)\n',
    },
    settings: { gates: [{ name: 'test', run: '.venv/bin/python -m unittest discover -s tests' }] },
  })
  sh(f.root, 'python3', '-m', 'venv', '--without-pip', '.venv')
  const lib = join(f.root, '.venv/lib')
  writeFileSync(join(lib, readdirSync(lib)[0], 'site-packages/shop.pth'), join(f.root, 'src'))
  const result = await go(f)
  assert.equal(result.verdict, 'STOP')
  assert.deepEqual(result.gates.map((g) => g.status), ['fail'])
})
