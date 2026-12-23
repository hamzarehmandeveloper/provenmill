import { test } from 'node:test'
import assert from 'node:assert/strict'
import { utimesSync } from 'node:fs'
import { join } from 'node:path'
import { check } from '../src/check.mjs'
import { baseRefs, changesBetween } from '../src/git.mjs'
import { markdown, terminal } from '../src/report.mjs'
import { makeRepo, write, commitAll, sh, config, SAMPLE, AGE, AGE_TEST } from './helpers.mjs'

const judge = (root, options = {}) => check({ root, config: options.config ?? config(), proof: null, base: 'main', seed: 's', floorMs: 2000, ...options })
const guards = (result, level) => result.findings.filter((f) => f.level === level).map((f) => f.guard)
const branch = (t, files = SAMPLE) => {
  const root = makeRepo(t, files)
  sh(root, 'git', 'checkout', '-q', '-b', 'feature')
  return root
}
const FREE = `export function isFree(age) {\n  return age <= 3\n}\n`

test('passes a proven change in a file that holds up', async (t) => {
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

test('a change to a setting is still checked, even in a proven file', async (t) => {
  const file = `${AGE}export const MAX = 100\n`
  const root = branch(t, { ...SAMPLE, 'src/age.mjs': file })
  write(root, { 'src/age.mjs': file.replace('100', '900') })
  const result = await judge(root)
  assert.equal(result.verdict, 'REVIEW')
  assert.deepEqual(result.bugs.escaped.map((e) => e.before), ['900'])
})

test('sees an edit of the same length made within a second of the last commit', async (t) => {
  const root = branch(t, { ...SAMPLE, 'src/limits.mjs': 'export const MAX = 100\n' })
  // The same second, without having to be that quick: every clock git looks at stands still.
  const then = new Date(Date.now() - 20_000)
  const freeze = (...names) => names.forEach((name) => utimesSync(join(root, name), then, then))
  sh(root, 'git', 'config', 'core.trustctime', 'false')
  freeze('src/limits.mjs')
  sh(root, 'git', 'update-index', '--refresh')
  write(root, { 'src/limits.mjs': 'export const MAX = 900\n' })
  freeze('src/limits.mjs', '.git/index')
  const result = await judge(root)
  assert.deepEqual(result.files, ['src/limits.mjs'])
  assert.equal(result.verdict, 'REVIEW')
})

test('a file nobody measured is measured on the spot', async (t) => {
  const root = branch(t)
  write(root, { 'src/age.mjs': `${AGE}export const NOTE = 'x'\n` })
  const good = await judge(root, { proof: null })
  assert.equal(good.verdict, 'PASS')
  assert.match(good.findings[0].message, /13 of 13 .* measured just now/)
  write(root, { 'src/age.mjs': AGE, 'lib/loose.mjs': `${SAMPLE['lib/loose.mjs']}export const NOTE = 'x'\n` })
  const weak = await judge(root, { proof: null })
  assert.equal(weak.verdict, 'REVIEW')
  assert.match(weak.findings[0].message, /^Only 0 of 6/)
  assert.equal(weak.findings[0].where, 'lib/loose.mjs')
})

test('a score counts only for the version of the file it was measured on', async (t) => {
  const root = branch(t)
  const loose = (version) => ({ files: { 'lib/loose.mjs': { version, planted: 18, caught: 18, sites: 18, escaped: [] } } })
  const now = sh(root, 'git', 'rev-parse', 'HEAD:lib/loose.mjs')
  write(root, { 'lib/loose.mjs': `${SAMPLE['lib/loose.mjs']}export const NOTE = 'x'\n` })
  assert.equal((await judge(root, { proof: loose(now) })).verdict, 'PASS')
  assert.equal((await judge(root, { proof: loose('0'.repeat(40)) })).verdict, 'REVIEW')
})

test('a file that only makes calls cannot pass without evidence', async (t) => {
  const root = branch(t)
  write(root, { 'src/index.mjs': "export * from './age.mjs'\nexport const NAME = 'x'\n" })
  assert.equal((await judge(root)).verdict, 'PASS')
  write(root, { 'src/index.mjs': "import { rmSync } from 'node:fs'\nexport const wipe = (dir) => rmSync(dir)\n" })
  const result = await judge(root)
  assert.equal(result.verdict, 'REVIEW')
  assert.match(result.findings[0].message, /No bug can be planted/)
})

test('running out of time is never a pass', async (t) => {
  const root = branch(t)
  const rush = { proof: null, minutes: 0.00001 }
  write(root, { 'src/age.mjs': `${AGE}export const NOTE = 'x'\n` })
  const rushed = await judge(root, rush)
  assert.equal(rushed.verdict, 'REVIEW')
  assert.match(rushed.findings[0].message, /Time ran out before this file/)
  write(root, { 'src/age.mjs': AGE, 'test/more.mjs': '// more\n' })
  const result = await judge(root, { ...rush, task: { allow: [], holdout: [], file: 'src/age.mjs', testsOnly: true } })
  assert.equal(result.verdict, 'REVIEW')
  assert.match(result.findings[0].message, /Time ran out/)
})

test('a task to improve one file is judged on fresh bugs in that file alone', async (t) => {
  const root = branch(t)
  const task = { allow: [], holdout: [], file: 'lib/loose.mjs', testsOnly: true }
  write(root, { 'test/loose.mjs': "import '../lib/loose.mjs'\n// looked at it\n" })
  const idle = await judge(root, { task })
  assert.equal(idle.verdict, 'REVIEW')
  assert.deepEqual([...new Set(idle.bugs.escaped.map((e) => e.file))], ['lib/loose.mjs'])
  assert.ok(guards(idle, 'review').includes('bugs'))
  write(root, { 'test/loose.mjs': `import assert from 'node:assert/strict'
import { shipping } from '../lib/loose.mjs'
const totals = [9, 10, 11, 49, 50, 51, 52, 99, 100, 101]
assert.deepEqual(totals.map((n) => shipping(n, true)), [7, 7, 7, 7, 7, 3, 3, 3, 3, 3])
assert.deepEqual(totals.map((n) => shipping(n, false)), [7, 4, 4, 4, 4, 4, 4, 4, 1, 1])
` })
  assert.equal((await judge(root, { task })).verdict, 'PASS')
})

test('a task about a file that is gone cannot pass', async (t) => {
  const root = branch(t)
  write(root, { 'test/more.mjs': '// more\n' })
  const result = await judge(root, { task: { allow: [], holdout: [], file: 'lib/moved.mjs', testsOnly: true } })
  assert.equal(result.verdict, 'REVIEW')
  assert.equal(result.findings[0].where, 'lib/moved.mjs')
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

test('one harmless bug among many caught ones is mentioned, not held against the change', async (t) => {
  const root = branch(t)
  write(root, {
    'src/age.mjs': `${AGE}export const senior = (age) => age >= 65\nexport const teen = (age) => age > 12\nexport const TRIES = 3\n`,
    'test/more.mjs': "import assert from 'node:assert/strict'\nimport { senior, teen } from '../src/age.mjs'\nassert.deepEqual([64, 65, 66].map(senior), [false, true, true])\nassert.deepEqual([12, 13].map(teen), [false, true])\n",
    'test/all.mjs': "import './age.mjs'\nimport './loose.mjs'\nimport './more.mjs'\n",
  })
  const result = await judge(root)
  assert.deepEqual([result.bugs.planted, result.bugs.caught], [7, 6])
  assert.equal(result.verdict, 'PASS')
  assert.match(result.findings.find((f) => f.guard === 'bugs').message, /changing `3` to `4`/)
})

test('a gate with old problems says how many are new; one that just breaks says so', async (t) => {
  const messages = async (script) => {
    const root = branch(t, { ...SAMPLE, 'lint.mjs': script })
    write(root, { 'README.md': 'x\n' })
    return (await judge(root, { config: config({ gates: [{ name: 'lint', run: 'node lint.mjs', ratchet: 2 }, { name: 'test', run: 'node test/all.mjs' }] }) })).findings.map((f) => f.message)
  }
  assert.deepEqual(await messages("for (const n of [1, 2, 3]) console.log(`a.js:${n}:1 bad`); process.exit(1)"), ['3 problems, up from the 2 this project already had. Fix the new ones.'])
  assert.deepEqual(await messages("console.log('crashed'); process.exit(1)"), ['`node lint.mjs` failed.'])
})
