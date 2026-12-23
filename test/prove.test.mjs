import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, readFileSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { proveFiles, linkDependencies } from '../src/prove.mjs'
import { readAt } from '../src/git.mjs'
import { makeRepo, tempDir, write, commitAll, sh, config, SAMPLE } from './helpers.mjs'

const prove = (root, options = {}) => proveFiles({ root, config: options.config ?? config(), seed: 's', floorMs: 2000, ...options })

test('a tested file catches its bugs and an untested one lets them all escape', async (t) => {
  const planted = []
  const { files, partial } = await prove(makeRepo(t, SAMPLE), { onResult: ({ site }) => planted.push(site) })
  assert.equal(planted.length, 13 + 6) // the second round does not repeat the first
  assert.equal(partial, false)
  assert.equal(files['src/age.mjs'].planted, 13)
  assert.equal(files['src/age.mjs'].caught, 13)
  assert.deepEqual(files['src/age.mjs'].escaped, [])
  assert.equal(files['lib/loose.mjs'].caught, 0)
  assert.equal(files['lib/loose.mjs'].escaped.length, files['lib/loose.mjs'].planted)
  assert.ok(files['lib/loose.mjs'].planted >= 3)
  assert.deepEqual(Object.keys(files['lib/loose.mjs'].escaped[0]).sort(), ['after', 'before', 'file', 'line'])
})

test('a file that looks good has to hold up over a longer second round', async (t) => {
  const lines = (from, to) => Array.from({ length: to - from }, (_, i) => `export const f${from + i} = (a, b) => a === b\n`).join('')
  const calls = (from, to) => Array.from({ length: to - from }, (_, i) => `assert.equal(m.f${from + i}(1, 1), true)\n`).join('')
  const root = makeRepo(t, {
    'good/a.mjs': lines(0, 30), 'weak/a.mjs': lines(0, 30), 'tiny/a.mjs': lines(0, 7),
    'test/all.mjs': `import assert from 'node:assert/strict'\nimport * as m from '../good/a.mjs'\nimport * as n from '../tiny/a.mjs'\nimport '../weak/a.mjs'\n${calls(0, 30)}${calls(0, 7).replaceAll('m.f', 'n.f')}`,
  })
  const { files, partial } = await prove(root, { jobs: 4 })
  const count = ({ planted, caught, sites }) => [planted, caught, sites]
  assert.equal(partial, false)
  assert.deepEqual(count(files['good/a.mjs']), [18, 18, 30])
  assert.deepEqual(count(files['weak/a.mjs']), [6, 0, 30])
  assert.deepEqual(count(files['tiny/a.mjs']), [7, 7, 7])
})

test('settings do not count against a file, unless there is nothing else in it', async (t) => {
  const logic = Array.from({ length: 6 }, (_, i) => `export const f${i} = (a, b) => a === b\n`).join('')
  const settings = Array.from({ length: 12 }, (_, i) => `export const T${i} = ${1000 + i}\n`).join('')
  const root = makeRepo(t, {
    'mixed/a.mjs': logic + settings, 'plain/a.mjs': settings,
    'test/all.mjs': `import assert from 'node:assert/strict'\nimport * as m from '../mixed/a.mjs'\nimport '../plain/a.mjs'\n${Array.from({ length: 6 }, (_, i) => `assert.equal(m.f${i}(1, 1), true)\n`).join('')}`,
  })
  const { files } = await prove(root, { jobs: 4 })
  assert.deepEqual([files['mixed/a.mjs'].planted, files['mixed/a.mjs'].caught, files['mixed/a.mjs'].sites], [6, 6, 6])
  assert.deepEqual([files['plain/a.mjs'].planted, files['plain/a.mjs'].caught, files['plain/a.mjs'].sites], [6, 0, 12])
})

test('says how long one test run takes and how many are planned', async (t) => {
  const seen = []
  await prove(makeRepo(t, SAMPLE), { paths: ['src'], onReady: (facts) => seen.push(facts) })
  assert.equal(seen.length, 1)
  assert.equal(seen[0].planned, 6)
  assert.ok(seen[0].seconds > 0 && seen[0].seconds < 60)
})

test('sees uncommitted work, works before the first commit, and leaves no trace', async (t) => {
  const root = makeRepo(t, SAMPLE, { commit: false })
  const before = sh(root, 'git', 'status', '--porcelain', '-uall')
  const { files } = await prove(root, { paths: ['src'] })
  assert.equal(files['src/age.mjs'].caught, 13)
  assert.deepEqual(Object.keys(files), ['src/age.mjs'])
  assert.equal(sh(root, 'git', 'status', '--porcelain', '-uall'), before)
  assert.equal(sh(root, 'git', 'worktree', 'list').split('\n').length, 1)
})

test('refuses to measure anything when the tests are already failing', async (t) => {
  const root = makeRepo(t, { ...SAMPLE, 'test/all.mjs': "throw new Error('already broken')" })
  await assert.rejects(prove(root), /already broken/)
})

test('a missing command is an error, not a catch', async (t) => {
  await assert.rejects(prove(makeRepo(t, SAMPLE), { config: config({ gates: [{ name: 'test', run: 'no-such-tool-xyz' }] }) }), /no-such-tool-xyz/)
})

test('throws the results away if the environment breaks halfway', async (t) => {
  const counter = join(tempDir(t), 'runs')
  const root = makeRepo(t, { ...SAMPLE, 'test/all.mjs': `import fs from 'node:fs'
fs.appendFileSync(${JSON.stringify(counter)}, 'x')
if (fs.readFileSync(${JSON.stringify(counter)}, 'utf8').length > 3) throw new Error('disk full')
` })
  await assert.rejects(prove(root), /disk full/)
})

test('a bug that makes the tests hang counts as caught', async (t) => {
  const root = makeRepo(t, {
    'src/loop.mjs': 'export function count(n, i, step) {\n  while (i !== n) i = next(i, step)\n  return i\n}\nconst next = (i, step) => i + step\n',
    'test/all.mjs': "import { count } from '../src/loop.mjs'\nif (count(3, 0, 1) !== 3) process.exit(1)\n",
  })
  const { files } = await prove(root, { floorMs: 700 })
  assert.deepEqual([files['src/loop.mjs'].planted, files['src/loop.mjs'].caught], [2, 2])
})

test('python: a same-second, same-size edit is not hidden by cached bytecode', async (t) => {
  const root = makeRepo(t, {
    'app/rules.py': 'def ok(a, b):\n    return a == b\n\ndef both(a, b):\n    return a and b\n',
    'app/__init__.py': '',
    'tests/test_rules.py': 'import unittest\nfrom app.rules import ok, both\nclass T(unittest.TestCase):\n    def test(self):\n        self.assertTrue(ok(1, 1))\n        self.assertFalse(both(True, False))\n',
  })
  const { files } = await prove(root, { config: config({ gates: [{ name: 'test', run: 'python3 -m unittest discover -s tests' }] }) })
  assert.deepEqual([files['app/rules.py'].planted, files['app/rules.py'].caught], [2, 2])
})

test('shares installed dependencies with the scratch copy', async (t) => {
  const root = makeRepo(t, {
    ...SAMPLE, '.gitignore': 'node_modules/\n',
    'test/all.mjs': "import 'dep'\nimport './age.mjs'\n",
    'node_modules/dep/package.json': '{"name":"dep","type":"module","exports":"./i.js"}',
    'node_modules/dep/i.js': 'export default 1\n',
  })
  const { files } = await prove(root, { paths: ['src'] })
  assert.equal(files['src/age.mjs'].caught, 13)
  assert.equal(existsSync(join(root, 'node_modules/dep/i.js')), true) // cleaning up removed the link, not the original
})

test('never links a uv environment, because uv would rewire the original to the copy', (t) => {
  const root = tempDir(t)
  write(root, { '.venv/x': '', 'node_modules/y': '', 'uv.lock': '' })
  const copy = tempDir(t)
  assert.deepEqual(linkDependencies(root, copy), ['node_modules'])
  assert.equal(existsSync(join(copy, '.venv')), false)
  assert.equal(lstatSync(join(copy, 'node_modules')).isSymbolicLink(), true)
})

test('links the dependencies of packages further down, but not without end', (t) => {
  const root = tempDir(t)
  write(root, { 'packages/a/node_modules/x': '', 'a/b/c/d/node_modules/x': '' })
  assert.deepEqual(linkDependencies(root, tempDir(t)), [join('packages', 'a', 'node_modules')])
})

test('a dependency folder that is itself a link is linked too', (t) => {
  const root = tempDir(t)
  const real = tempDir(t)
  symlinkSync(real, join(root, 'node_modules'), 'junction')
  assert.deepEqual(linkDependencies(root, tempDir(t)), ['node_modules'])
})

test('stops planting when time runs out and says so', async (t) => {
  const result = await prove(makeRepo(t, SAMPLE), { minutes: 0.00001 })
  assert.equal(result.partial, true)
})

test('running several copies at once gives the same answer', async (t) => {
  const root = makeRepo(t, SAMPLE)
  const [one, three] = await Promise.all([prove(root), prove(root, { jobs: 3 })])
  const scores = ({ files }) => Object.entries(files).map(([file, { planted, caught }]) => [file, planted, caught]).sort()
  assert.deepEqual(scores(three), scores(one))
})

test('prove.run replaces the gates and is told which file changed', async (t) => {
  const root = makeRepo(t, { ...SAMPLE, 'quick.mjs': "if (process.argv[2] === 'src/age.mjs') await import('./test/age.mjs')\n" })
  const { files } = await prove(root, { config: config({ prove: { run: 'node quick.mjs {file}' } }) })
  assert.equal(files['src/age.mjs'].caught, 13)
  assert.equal(files['lib/loose.mjs'].caught, 0)
})

test('leaves other worktrees registered, even one whose folder is missing for now', async (t) => {
  const root = makeRepo(t, SAMPLE)
  const drive = join(tempDir(t), 'unplugged')
  sh(root, 'git', 'worktree', 'add', '-q', '--detach', drive)
  rmSync(drive, { recursive: true })
  await prove(root, { paths: ['src'] })
  assert.match(sh(root, 'git', 'worktree', 'list'), /unplugged/)
})

test('an untested file is not hidden by a well tested one beside it', async (t) => {
  const { files } = await prove(makeRepo(t, { ...SAMPLE, 'src/idle.mjs': SAMPLE['lib/loose.mjs'] }), { paths: ['src'] })
  assert.equal(files['src/age.mjs'].caught, files['src/age.mjs'].planted)
  assert.equal(files['src/idle.mjs'].caught, 0)
})

test('skips what is known, and measures again when the file or the tests changed', async (t) => {
  const root = makeRepo(t, SAMPLE)
  const first = await prove(root)
  const again = (options) => prove(root, { proof: { files: first.files }, ...options })
  assert.deepEqual([Object.keys((await again()).files), Object.keys((await again()).kept).sort()], [[], ['lib/loose.mjs', 'src/age.mjs']])
  assert.deepEqual(Object.keys((await again({ paths: ['src'] })).files), ['src/age.mjs']) // asked for by name

  write(root, { 'test/more.mjs': '// a new test\n' }) // could help the weak file, cannot hurt the strong one
  assert.deepEqual(Object.keys((await again()).files), ['lib/loose.mjs'])
  write(root, { 'src/age.mjs': `${SAMPLE['src/age.mjs']}// touched\n` })
  assert.deepEqual(Object.keys((await again()).files).sort(), ['lib/loose.mjs', 'src/age.mjs'])
})

test('starts with the files that change most, and says which it did not reach', async (t) => {
  const code = 'export const f = (a, b) => a < b && b < 9\n'
  const root = makeRepo(t, { ...SAMPLE, 'src/a.mjs': code, 'src/z.mjs': code })
  for (const n of [1, 2]) {
    write(root, { 'src/z.mjs': `${code}// ${n}\n` })
    commitAll(root)
  }
  const order = []
  await prove(root, { paths: ['src'], onResult: ({ site }) => order.push(site.file) })
  assert.equal(order[0], 'src/z.mjs')
  const none = await prove(root, { minutes: 0.00001 })
  assert.deepEqual([none.files, none.left.length], [{}, 4])
})

test('reads many files in one go, including empty, missing and accented ones', (t) => {
  const root = makeRepo(t, { 'a.js': 'one\ntwo\n', 'empty.js': '', 'é b.js': 'é = 1' })
  const texts = readAt(root, 'HEAD', ['a.js', 'gone.js', 'empty.js', 'é b.js'])
  assert.deepEqual([...texts], [['a.js', 'one\ntwo\n'], ['empty.js', ''], ['é b.js', 'é = 1']])
})

// Stands in for a runner that picks the tests related to a file. Each run of the
// whole suite leaves a mark, so a test can count them.
const picky = (t, quick) => {
  const marks = join(tempDir(t), 'marks')
  const root = makeRepo(t, {
    ...SAMPLE, 'quick.mjs': quick,
    'whole.mjs': `import { appendFileSync } from 'node:fs'\nappendFileSync(${JSON.stringify(marks)}, '.')\nawait import('./test/all.mjs')\n`,
  })
  const settings = config({ gates: [{ name: 'test', run: 'node whole.mjs' }], prove: { run: 'node quick.mjs {file}' } })
  return { root, settings, wholeRuns: () => (existsSync(marks) ? readFileSync(marks, 'utf8').length : 0) }
}

test('a quick command that overlooks the tests of a file does not make them look bad', async (t) => {
  for (const jobs of [1, 3]) {
    const { root, settings } = picky(t, '// finds no related tests\n')
    const { files } = await prove(root, { config: settings, jobs, paths: ['src', 'lib'] })
    assert.deepEqual([files['src/age.mjs'].planted, files['src/age.mjs'].caught], [13, 13])
    assert.equal(files['lib/loose.mjs'].caught, 0)
  }
})

test('a quick command never changes a score, whichever bugs come first', async (t) => {
  // Half of this file is tested, by tests that the quick command does not find.
  const half = `${SAMPLE['src/age.mjs']}export const a = (n) => n > 1 && n < 9\nexport const b = (n) => n > 2 || n < 8\n`
  const { root, settings } = picky(t, '// finds no related tests\n')
  write(root, { 'src/age.mjs': half })
  const score = async (seed, options) => {
    const { planted, caught } = (await prove(root, { seed, paths: ['src'], jobs: 2, ...options })).files['src/age.mjs']
    return [planted, caught]
  }
  for (const seed of ['p', 'q', 'r', 's']) assert.deepEqual(await score(seed, { config: settings }), await score(seed, {}), seed)
})

test('a file that no test ever loads costs two runs of the whole suite, not one per bug', async (t) => {
  const { root, settings, wholeRuns } = picky(t, '// finds no related tests\n')
  write(root, { 'src/idle.mjs': SAMPLE['lib/loose.mjs'] })
  const { files } = await prove(root, { config: settings, paths: ['src/idle.mjs'] })
  assert.deepEqual([files['src/idle.mjs'].planted, files['src/idle.mjs'].caught], [6, 0])
  assert.equal(wholeRuns(), 2) // once clean, once with the file broken beyond use
})

test('tests that fail on their own are not taken for good tests', async (t) => {
  const { root, settings } = picky(t, "if (process.argv[2] === 'src/age.mjs') process.exit(1)\n")
  await assert.rejects(prove(root, { config: settings, paths: ['src', 'lib'] }), /nothing can be concluded/)
})
