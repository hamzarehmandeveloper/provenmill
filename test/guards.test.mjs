import { test } from 'node:test'
import assert from 'node:assert/strict'
import { guard } from '../src/guards.mjs'
import { parseConfig } from '../src/config.mjs'

const config = parseConfig({
  gates: [{ name: 'test', run: 'x' }],
  limits: { files: 3, lines: 10 },
  rules: [{ name: 'no-any', files: '**/*.ts', pattern: ': any\\b', message: 'Use a real type.', bad: 'x: any', good: 'x: string' }],
})
const change = (file, added = [], removed = [], status = 'M') => ({
  file, status, added: added.map((text, i) => ({ line: i + 1, text })), removed,
})
const names = (changes, options = {}) => guard(changes, { config, ...options }).map((f) => `${f.level}:${f.guard}`)

test('a clean documentation change raises nothing', () => {
  assert.deepEqual(names([change('README.md', ['hello'])]), [])
})

test('secrets stop the line and are never echoed back', () => {
  const key = 'AKIA' + 'QWERTYUIOPASDFGH'
  const [finding] = guard([change('README.md', [`key = ${key}`])], { config })
  assert.equal(finding.level, 'stop')
  assert.equal(finding.guard, 'secret')
  assert.equal(JSON.stringify(finding).includes(key), false)
})

test('weakening tests needs a person', () => {
  assert.deepEqual(names([change('a.test.js', [], ['x'], 'D')]), ['review:tests'])
  assert.deepEqual(names([change('a.test.js', ["it.skip('x', () => {"])]), ['review:tests'])
  assert.deepEqual(names([change('test_a.py', ['@pytest.mark.skip'])]), ['review:tests'])
  assert.deepEqual(names([change('a_test.go', ['\tt.Skip("later")'])]), ['review:tests'])
  assert.deepEqual(names([change('a.test.js', ['ok()'], ['  assert.equal(a, 1)'])]), ['review:tests'])
})

test('adding or rewriting assertions is fine', () => {
  assert.deepEqual(names([change('a.test.js', ['  assert.equal(a, 2)'], ['  assert.equal(a, 1)'])]), [])
})

test('a rule applies only to the files it names, and only where it matches', () => {
  assert.deepEqual(names([change('README.md', ['x: any'])]), [])
  assert.equal(names([change('a.ts', ['x: string'])]).includes('stop:no-any'), false)
  assert.equal(names([change('a.ts', ['x: any'])]).includes('stop:no-any'), true)
})

test('project rules stop only new lines and carry their fix', () => {
  const [finding] = guard([change('docs/a.ts', ['let x: any'], ['let y: any'])], { config })
  assert.equal(finding.guard, 'no-any')
  assert.equal(finding.message, 'Use a real type.')
  assert.equal(finding.where, 'docs/a.ts:1')
})

test('a change too big to review is flagged', () => {
  assert.deepEqual(names([change('a.md', Array(11).fill('x'))]), ['review:size'])
  assert.deepEqual(names(['a', 'b', 'c', 'd'].map((n) => change(`${n}.md`, ['x']))), ['review:size'])
})

test('zones: closed needs review from a person but stops an agent', () => {
  assert.deepEqual(names([change('src/a.js', ['x'])]), []) // judged later, by planting bugs
  assert.deepEqual(names([change('deploy.yml', ['x'])]), ['review:zone'])
  assert.deepEqual(names([change('src/a.js', [], ['x'], 'D')]), ['review:zone'])
  assert.deepEqual(names([change('.factory/factory.json', ['x'])]), ['review:zone'])
  assert.deepEqual(names([change('.factory/factory.json', ['x'])], { task: { allow: [] } }), ['stop:zone'])
})

test('a task may open a closed path only by naming it', () => {
  const task = { allow: ['src/auth/**'] }
  const closed = parseConfig({ gates: [{ name: 'test', run: 'x' }], closed: ['src/auth'] })
  assert.deepEqual(guard([change('src/auth/a.js', ['x'])], { config: closed, task }).map((f) => f.level), ['review'])
})

test('an agent that leaves its allowed files is stopped', () => {
  assert.deepEqual(names([change('README.md', ['x'])], { task: { allow: ['src/**'] } }), ['stop:scope'])
})
