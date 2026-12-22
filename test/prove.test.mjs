import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, lstatSync, rmSync, symlinkSync } from 'node:fs'
import { join } from 'node:path'
import { proveAreas, linkDependencies } from '../src/prove.mjs'
import { makeRepo, tempDir, write, sh, config, SAMPLE } from './helpers.mjs'

const prove = (root, options = {}) => proveAreas({ root, config: options.config ?? config(), seed: 's', floorMs: 2000, ...options })

test('a tested area catches its bugs and an untested one lets them all escape', async (t) => {
  const { areas, partial } = await prove(makeRepo(t, SAMPLE))
  assert.equal(partial, false)
  assert.equal(areas.src.planted, 13)
  assert.equal(areas.src.caught, 13)
  assert.deepEqual(areas.src.escaped, [])
  assert.equal(areas.lib.caught, 0)
  assert.equal(areas.lib.escaped.length, areas.lib.planted)
  assert.ok(areas.lib.planted >= 3)
  assert.deepEqual(Object.keys(areas.lib.escaped[0]).sort(), ['after', 'before', 'file', 'line'])
})

test('an area that looks good has to hold up over a longer second round', async (t) => {
  const lines = (from, to) => Array.from({ length: to - from }, (_, i) => `export const f${from + i} = (a, b) => a === b\n`).join('')
  const calls = (from, to) => Array.from({ length: to - from }, (_, i) => `assert.equal(m.f${from + i}(1, 1), true)\n`).join('')
  const root = makeRepo(t, {
    'good/a.mjs': lines(0, 30), 'weak/a.mjs': lines(0, 30), 'tiny/a.mjs': lines(0, 7),
    'test/all.mjs': `import assert from 'node:assert/strict'\nimport * as m from '../good/a.mjs'\nimport * as n from '../tiny/a.mjs'\nimport '../weak/a.mjs'\n${calls(0, 30)}${calls(0, 7).replaceAll('m.f', 'n.f')}`,
  })
  const { areas, partial } = await prove(root, { jobs: 4 })
  const count = ({ planted, caught, sites }) => [planted, caught, sites]
  assert.equal(partial, false)
  assert.deepEqual(count(areas.good), [18, 18, 30])
  assert.deepEqual(count(areas.weak), [6, 0, 30])
  assert.deepEqual(count(areas.tiny), [7, 7, 7])
})

test('settings do not count against an area, unless there is nothing else in it', async (t) => {
  const logic = Array.from({ length: 6 }, (_, i) => `export const f${i} = (a, b) => a === b\n`).join('')
  const settings = Array.from({ length: 12 }, (_, i) => `export const T${i} = ${1000 + i}\n`).join('')
  const root = makeRepo(t, {
    'mixed/a.mjs': logic + settings, 'plain/a.mjs': settings,
    'test/all.mjs': `import assert from 'node:assert/strict'\nimport * as m from '../mixed/a.mjs'\nimport '../plain/a.mjs'\n${Array.from({ length: 6 }, (_, i) => `assert.equal(m.f${i}(1, 1), true)\n`).join('')}`,
  })
  const { areas } = await prove(root, { jobs: 4 })
  assert.deepEqual([areas.mixed.planted, areas.mixed.caught, areas.mixed.sites], [6, 6, 6])
  assert.deepEqual([areas.plain.planted, areas.plain.caught, areas.plain.sites], [6, 0, 12])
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
  const { areas } = await prove(root, { paths: ['src'] })
  assert.equal(areas.src.caught, 13)
  assert.deepEqual(Object.keys(areas), ['src'])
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
  const { areas } = await prove(root, { floorMs: 700 })
  assert.deepEqual([areas.src.planted, areas.src.caught], [2, 2])
})

test('python: a same-second, same-size edit is not hidden by cached bytecode', async (t) => {
  const root = makeRepo(t, {
    'app/rules.py': 'def ok(a, b):\n    return a == b\n\ndef both(a, b):\n    return a and b\n',
    'app/__init__.py': '',
    'tests/test_rules.py': 'import unittest\nfrom app.rules import ok, both\nclass T(unittest.TestCase):\n    def test(self):\n        self.assertTrue(ok(1, 1))\n        self.assertFalse(both(True, False))\n',
  })
  const { areas } = await prove(root, { config: config({ gates: [{ name: 'test', run: 'python3 -m unittest discover -s tests' }] }) })
  assert.deepEqual([areas.app.planted, areas.app.caught], [2, 2])
})

test('shares installed dependencies with the scratch copy', async (t) => {
  const root = makeRepo(t, {
    ...SAMPLE, '.gitignore': 'node_modules/\n',
    'test/all.mjs': "import 'dep'\nimport './age.mjs'\n",
    'node_modules/dep/package.json': '{"name":"dep","type":"module","exports":"./i.js"}',
    'node_modules/dep/i.js': 'export default 1\n',
  })
  const { areas } = await prove(root, { paths: ['src'] })
  assert.equal(areas.src.caught, 13)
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
  assert.deepEqual(three.areas, one.areas)
})

test('prove.run replaces the gates and is told which file changed', async (t) => {
  const root = makeRepo(t, { ...SAMPLE, 'quick.mjs': "if (process.argv[2] === 'src/age.mjs') await import('./test/age.mjs')\n" })
  const { areas } = await prove(root, { config: config({ prove: { run: 'node quick.mjs {file}' } }) })
  assert.equal(areas.src.caught, 13)
  assert.equal(areas.lib.caught, 0)
})

test('leaves other worktrees registered, even one whose folder is missing for now', async (t) => {
  const root = makeRepo(t, SAMPLE)
  const drive = join(tempDir(t), 'unplugged')
  sh(root, 'git', 'worktree', 'add', '-q', '--detach', drive)
  rmSync(drive, { recursive: true })
  await prove(root, { paths: ['src'], perArea: 1 })
  assert.match(sh(root, 'git', 'worktree', 'list'), /unplugged/)
})
