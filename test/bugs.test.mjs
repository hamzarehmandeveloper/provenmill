import { test } from 'node:test'
import assert from 'node:assert/strict'
import { findSites, plant, isSource, isTest, areaOf, sample } from '../src/bugs.mjs'

const swaps = (file, code) => findSites(file, code).map((s) => `${s.before.trim()}→${s.after.trim()}`)

test('plants in comparisons, logic, booleans and numbers', () => {
  assert.ok(swaps('a.js', 'const ok = a === b').includes('===→!=='))
  assert.ok(swaps('a.js', 'const ok = a && b').includes('&&→||'))
  assert.ok(swaps('a.js', 'const ok = true').includes('true→false'))
  assert.ok(swaps('a.py', 'ok = a and b').includes('and→or'))
  assert.ok(swaps('a.py', 'limit = 10').includes('10→11'))
})

test('offers the off-by-one version of a comparison as well as the opposite', () => {
  const found = swaps('a.js', 'if (a < b) go()')
  assert.ok(found.includes('<→<='))
  assert.ok(found.includes('<→>='))
})

test('never plants inside strings or comments', () => {
  assert.deepEqual(swaps('a.js', 'const s = "a === b && true 10"'), [])
  assert.deepEqual(swaps('a.js', '// a === b && true 10'), [])
  assert.deepEqual(swaps('a.js', '/* a === b\n && true */'), [])
  assert.deepEqual(swaps('a.py', '# a == b and True'), [])
  assert.deepEqual(swaps('a.py', '"""a == b\nand True 10"""'), [])
})

test('an apostrophe in a rust lifetime does not swallow the rest of the file', () => {
  assert.ok(swaps('a.rs', "fn f<'a>(x: &'a str) -> bool { x.len() == y }").includes('==→!='))
})

test('leaves imports and logging alone, because a bug there proves nothing', () => {
  assert.deepEqual(swaps('a.js', "import * as x from 'x'"), [])
  assert.deepEqual(swaps('a.js', 'console.log(a + 10)'), [])
})

test('does not turn string concatenation into subtraction', () => {
  assert.deepEqual(swaps('a.go', 'x := "a" + b'), [])
})

test('does not touch numbers that are part of names, floats or hex', () => {
  assert.deepEqual(swaps('a.js', 'const x = base64 + 0xff'), ['+→-'])
  assert.deepEqual(swaps('a.py', 'x = 1.5'), [])
})

test('reports the line, and plant changes only that spot', () => {
  const code = 'let a = 1\nif (a === b) go()\n'
  const site = findSites('a.js', code).find((s) => s.before === ' === ')
  assert.equal(site.line, 2)
  assert.equal(plant(code, site), 'let a = 1\nif (a !== b) go()\n')
})

test('tells source, tests and generated files apart', () => {
  assert.equal(isSource('src/a.ts'), true)
  assert.equal(isSource('src/a.test.ts'), false)
  assert.equal(isSource('README.md'), false)
  assert.equal(isSource('dist/a.js'), false)
  assert.equal(isSource('src/a.min.js'), false)
  assert.equal(isSource('src/types.d.ts'), false)
  for (const t of ['a.test.ts', 'tests/x.py', 'pkg/test_x.py', 'pkg/x_test.go', 'spec/a_spec.rb', 'src/__tests__/a.js', 'src/test/java/A.java', 'FooTest.java'])
    assert.equal(isTest(t), true, t)
  assert.equal(isTest('index.test-d.ts'), true)
  assert.equal(isSource('src/parse.bench.ts'), false)
  assert.equal(isSource('benchmarks/run.js'), false)
  assert.equal(isTest('src/latest.js'), false)
  assert.equal(isTest('src/contest/a.js'), false)
})

test('groups files into areas two directories deep', () => {
  assert.equal(areaOf('packages/core/src/deep/a.ts'), 'packages/core')
  assert.equal(areaOf('src/a.ts'), 'src')
  assert.equal(areaOf('a.ts'), '.')
  assert.equal(areaOf('a/b/c/d.ts', 3), 'a/b/c')
})

test('sampling is repeatable for a seed and spreads over lines first', () => {
  const code = Array.from({ length: 30 }, (_, i) => `const v${i} = a < b`).join('\n')
  const sites = findSites('a.js', code)
  const one = sample(sites, 8, 'seed')
  assert.equal(one.length, 8)
  assert.deepEqual(one, sample(sites, 8, 'seed'))
  assert.notDeepEqual(one, sample(sites, 8, 'other'))
  assert.equal(new Set(one.map((s) => s.line)).size, 8)
})

test('does not plant in rust tests that live beside the code', () => {
  assert.deepEqual(swaps('a.rs', 'let a = b == c;\n#[cfg(test)]\nmod tests { fn t() { assert!(x == y) } }').filter((s) => s === '==→!=').length, 1)
})

test('sees past regex literals and nested template strings', () => {
  assert.ok(swaps('a.js', 'const r = /["\'`]/\nconst ok = a === b').includes('===→!=='))
  assert.ok(swaps('a.js', 'const t = `x ${f(`y`)} z`\nconst ok = a === b').includes('===→!=='))
})

test('sampling returns to the same line only when a small file has no others left', () => {
  const sites = findSites('a.js', 'const x = a < b && c\nconst y = d === e')
  const all = sample(sites, 99, 's')
  assert.equal(all.length, sites.length)
  assert.deepEqual(all.slice(0, 2).map((s) => s.line).sort(), [1, 2])
})

test('tells a setting, such as a timeout, from a number that takes part in logic', () => {
  const settings = (code) => findSites('a.js', code).filter((s) => s.setting).map((s) => s.before)
  assert.deepEqual(settings('go(url, { timeout: 30000 })\nconst W = 120, H = 240\ny += 600;\nwait(400)\nconst sizes = [768, 375]'), ['30000', '120', '240', '600', '400', '768', '375'])
  assert.deepEqual(settings('if (gap < 300) go()\nif (status === 404) go()\nconst p = n * 1000\nconst q = n / 100\nreturn 500\nconst r = a ? 200 : b'), [])
  assert.deepEqual(settings('const LIMIT = 20\npage(0, 99)'), [])
  assert.deepEqual(settings('const LIMIT = 100'), ['100'])
})

test('code after an empty raw string is still seen', () => {
  assert.ok(swaps('a.go', 'x := ``\nok := a == b').includes('==→!='))
})

test('code after a comment block is still seen', () => {
  assert.ok(swaps('a.js', '/* note */ const ok = a === b\n').includes('===→!=='))
  assert.ok(swaps('a.py', '\"\"\"note\"\"\"\nok = a == b\n').includes('==→!='))
})

test('sampling takes from every file in turn and stops at exactly the number asked for', () => {
  const sites = ['a.js', 'b.js', 'c.js'].flatMap((file) => findSites(file, 'const x = a < b\nconst y = c < d\nconst z = e < f'))
  const picked = sample(sites, 4, 's')
  assert.equal(picked.length, 4)
  assert.equal(new Set(picked.slice(0, 3).map((s) => s.file)).size, 3)
})
