import { test } from 'node:test'
import assert from 'node:assert/strict'
import { check } from '../src/check.mjs'
import { baseRefs, changesBetween } from '../src/git.mjs'
import { markdown, terminal } from '../src/report.mjs'
import { makeRepo, write, commitAll, sh, config, SAMPLE, AGE, AGE_TEST } from './helpers.mjs'

const open = { areas: { src: { planted: 18, caught: 18 } } }
const judge = (root, options = {}) => check({ root, config: options.config ?? config(), proof: open, base: 'main', seed: 's', floorMs: 2000, ...options })
const guards = (result, level) => result.findings.filter((f) => f.level === level).map((f) => f.guard)
const branch = (t, files = SAMPLE) => {
  const root = makeRepo(t, files)
  sh(root, 'git', 'checkout', '-q', '-b', 'feature')
  return root
}
const FREE = `export function isFree(age) {\n  return age <= 3\n}\n`

test('passes a proven change in an open area', async (t) => {
  const root = branch(t)
  write(root, {
    'src/age.mjs': AGE + FREE,
    'test/age.mjs': AGE_TEST.replace('canVote, fare', 'canVote, fare, isFree') + 'assert.deepEqual([2, 3, 4].map(isFree), [true, true, false])\n',
  })
  const result = await judge(root)
  assert.equal(result.verdict, 'PASS')
  assert.equal(result.bugs.planted, result.bugs.caught)
  assert.ok(result.bugs.planted >= 1)
})

test('green tests are not enough: a change whose bugs nobody would notice goes to review', async (t) => {
  const root = branch(t)
  write(root, { 'src/age.mjs': AGE + FREE })
  const result = await judge(root)
  assert.equal(result.gates[0].status, 'pass')
  assert.equal(result.verdict, 'REVIEW')
  const finding = result.findings.find((f) => f.guard === 'bugs')
  assert.equal(finding.where, 'src/age.mjs:9')
})

test('plants only in the lines that changed', async (t) => {
  const root = branch(t)
  write(root, { 'lib/loose.mjs': SAMPLE['lib/loose.mjs'] + FREE })
  const { bugs } = await judge(root)
  assert.deepEqual([...new Set(bugs.escaped.map((e) => e.line))], [7])
})

test('a failing gate stops the line, keeps its output, and skips the bugs', async (t) => {
  const root = branch(t)
  write(root, { 'src/age.mjs': AGE.replace('>= 18', '>= 21') })
  const result = await judge(root)
  assert.equal(result.verdict, 'STOP')
  assert.deepEqual(guards(result, 'stop'), ['test'])
  assert.match(result.gates[0].output, /AssertionError/)
  assert.equal(result.bugs, null)
})

test('a gate whose command does not exist stops the line', async (t) => {
  const result = await judge(branch(t), { config: config({ gates: [{ name: 'lint', run: 'no-such-tool-xyz' }] }) })
  assert.equal(result.verdict, 'STOP')
  assert.equal(result.gates[0].status, 'missing')
})

test('a ratchet allows old problems, blocks new ones, and does not excuse a crash', async (t) => {
  const lint = (lines, ratchet) => ({ gates: [{ name: 'lint', run: `printf '${lines}'; exit 1`, ratchet }] })
  const root = branch(t)
  assert.equal((await judge(root, { config: config(lint('a.js:1:2 bad\\nb.js:3:4 bad\\n', 2)) })).verdict, 'PASS')
  assert.equal((await judge(root, { config: config(lint('a.js:1:2 bad\\nb.js:3:4 bad\\n', 1)) })).verdict, 'STOP')
  assert.equal((await judge(root, { config: config(lint('Segmentation fault\\n', 2)) })).verdict, 'STOP')
})

test('a failed holdout stops the line without telling the agent what was checked', async (t) => {
  const root = branch(t)
  const result = await judge(root, { task: { allow: [], holdout: ['node -e "process.exit(1)" secret-check'] } })
  assert.equal(result.verdict, 'STOP')
  assert.deepEqual(guards(result, 'stop'), ['holdout'])
  assert.equal(JSON.stringify(result.findings).includes('secret-check'), false)
})

test('a change to a setting is still checked, even where the area itself is open', async (t) => {
  const root = branch(t, { ...SAMPLE, 'src/limits.mjs': 'export const MAX = 100\n' })
  write(root, { 'src/limits.mjs': 'export const MAX = 900\n' })
  const result = await judge(root)
  assert.equal(result.verdict, 'REVIEW')
  assert.deepEqual(result.bugs.escaped.map((e) => e.before), ['900'])
})

test('a task to improve one folder is not judged on the folders around it', async (t) => {
  const code = 'export const f = (a, b) => a < b && b < 9\n'
  const root = branch(t, { ...SAMPLE, 'main.mjs': code, 'util/a.mjs': code, 'util/deep/b.mjs': code })
  write(root, { 'test/more.mjs': '// more\n' })
  const judged = async (area) => {
    const { bugs } = await judge(root, { task: { allow: [], holdout: [], area, testsOnly: true } })
    return [...new Set(bugs.escaped.map((e) => e.file))]
  }
  assert.deepEqual(await judged('.'), ['main.mjs'])
  assert.deepEqual(await judged('util'), ['util/a.mjs'])
})

test('a test-writing task is judged by fresh bugs in its area', async (t) => {
  const root = branch(t)
  const task = { allow: [], holdout: [], area: 'lib', testsOnly: true }
  write(root, { 'test/loose.mjs': "import '../lib/loose.mjs'\n// looked at it\n" })
  const idle = await judge(root, { task })
  assert.equal(idle.verdict, 'REVIEW')
  assert.ok(guards(idle, 'review').includes('bugs'))
  write(root, { 'test/loose.mjs': `import assert from 'node:assert/strict'
import { shipping } from '../lib/loose.mjs'
const totals = [9, 10, 11, 49, 50, 51, 52, 99, 100, 101]
assert.deepEqual(totals.map((n) => shipping(n, true)), [7, 7, 7, 7, 7, 3, 3, 3, 3, 3])
assert.deepEqual(totals.map((n) => shipping(n, false)), [7, 4, 4, 4, 4, 4, 4, 4, 1, 1])
` })
  assert.equal((await judge(root, { task })).verdict, 'PASS')
})

test('reads exactly the lines a change added and removed, with their numbers', (t) => {
  const root = makeRepo(t, { 'a.js': 'one\ntwo\nthree\n' })
  write(root, { 'a.js': 'one\n2\nthree\nfour\n' })
  commitAll(root)
  const [{ file, added, removed }] = changesBetween(root, 'HEAD~1', 'HEAD')
  assert.equal(file, 'a.js')
  assert.deepEqual(added, [{ line: 2, text: '2' }, { line: 4, text: 'four' }])
  assert.deepEqual(removed, ['two'])
})

test('follows a default branch that is not called main', (t) => {
  const root = makeRepo(t, SAMPLE)
  assert.deepEqual(baseRefs(root), ['main'])
  sh(root, 'git', 'branch', 'develop')
  sh(root, 'git', 'update-ref', 'refs/remotes/origin/develop', 'main')
  sh(root, 'git', 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop')
  assert.deepEqual(baseRefs(root), ['develop', 'origin/develop'])
})

test('compares with where the branch started, not with what main did since', async (t) => {
  const root = branch(t)
  write(root, { 'notes.md': 'hi\n' })
  commitAll(root)
  sh(root, 'git', 'checkout', '-q', 'main')
  write(root, { 'src/age.mjs': AGE + FREE })
  commitAll(root)
  sh(root, 'git', 'checkout', '-q', 'feature')
  const result = await judge(root)
  assert.deepEqual(result.files, ['notes.md'])
  assert.equal(result.verdict, 'PASS')
})

test('handles deleted files and odd file names', async (t) => {
  const root = branch(t, { ...SAMPLE, 'old.md': 'x\n' })
  sh(root, 'git', 'rm', '-q', 'old.md')
  write(root, { 'añ b.md': 'new\n' })
  assert.deepEqual((await judge(root)).files.sort(), ['añ b.md', 'old.md'])
})

test('an unknown base branch is an error, not an empty diff', async (t) => {
  await assert.rejects(judge(branch(t), { base: 'nope' }), /nope/)
})

test('the report states the verdict and the evidence behind it', async (t) => {
  const root = branch(t)
  write(root, { 'src/age.mjs': AGE + FREE })
  const result = await judge(root)
  for (const text of [markdown(result), terminal(result)]) {
    assert.match(text, /REVIEW/)
    assert.match(text, /src\/age\.mjs:9/)
    assert.match(text, /0 of \d/)
  }
})
