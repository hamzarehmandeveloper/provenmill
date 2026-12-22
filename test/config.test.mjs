import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseConfig, zoneOf } from '../src/config.mjs'

const minimal = { gates: [{ name: 'test', run: 'npm test' }] }
const proof = (planted, caught, sites = 200) => ({ areas: { src: { planted, caught, sites } } })

test('fills in defaults so a config can be tiny', () => {
  const c = parseConfig(minimal)
  assert.equal(c.agent, 'claude')
  assert.equal(c.limits.attempts, 3)
  assert.equal(c.limits.usd, 5)
  assert.equal(c.prove.open, 0.8)
  assert.ok(c.closed.length > 0)
})

test('overriding one limit keeps the others', () => {
  const c = parseConfig({ ...minimal, limits: { usd: 1 } })
  assert.equal(c.limits.usd, 1)
  assert.equal(c.limits.attempts, 3)
})

test('rejects unknown keys at every level, so a misspelled budget cannot be ignored', () => {
  assert.throws(() => parseConfig({ ...minimal, budgte: 1 }), /budgte/)
  assert.throws(() => parseConfig({ ...minimal, limits: { dollars: 1 } }), /limits\.dollars/)
  assert.throws(() => parseConfig({ gates: [{ name: 'test', cmd: 'x' }] }), /cmd/)
})

test('rejects limits that are not positive numbers', () => {
  assert.throws(() => parseConfig({ ...minimal, limits: { usd: '5' } }), /limits\.usd/)
  assert.throws(() => parseConfig({ ...minimal, limits: { usd: 0 } }), /limits\.usd/)
})

test('rejects a config with no gates, and gates that share a name', () => {
  assert.throws(() => parseConfig({ gates: [] }), /gate/)
  assert.throws(() => parseConfig({ gates: [{ name: 'a', run: 'x' }, { name: 'a', run: 'y' }] }), /a/)
})

test('a rule must catch its own bad example and leave its good one alone', () => {
  const rule = { name: 'no-any', files: '**/*.ts', pattern: ': any\\b', message: 'Use a real type.', bad: 'x: any', good: 'x: string' }
  assert.equal(parseConfig({ ...minimal, rules: [rule] }).rules.length, 1)
  assert.throws(() => parseConfig({ ...minimal, rules: [{ ...rule, bad: 'x: string' }] }), /no-any.*bad/)
  assert.throws(() => parseConfig({ ...minimal, rules: [{ ...rule, good: 'x: any' }] }), /no-any.*good/)
})

test('an area opens only with enough bugs and a high enough catch rate', () => {
  const c = parseConfig(minimal)
  assert.equal(zoneOf('src/a.js', c, proof(18, 15)), 'open')
  assert.equal(zoneOf('src/a.js', c, proof(18, 14)), 'guarded')
  assert.equal(zoneOf('src/a.js', c, proof(20, 16)), 'open') // exactly 80%
  assert.equal(zoneOf('src/a.js', c, proof(4, 4)), 'guarded')
  assert.equal(zoneOf('src/a.js', c, null), 'guarded')
})

test('a few lucky catches do not open an area that has room for more bugs', () => {
  const c = parseConfig(minimal)
  assert.equal(zoneOf('src/a.js', c, proof(6, 6)), 'guarded')
  assert.equal(zoneOf('src/a.js', c, proof(17, 17)), 'guarded')
  assert.equal(zoneOf('src/a.js', c, proof(5, 5, 5)), 'open')
  assert.equal(zoneOf('src/a.js', c, proof(4, 4, 4)), 'guarded')
  assert.equal(zoneOf('src/a.js', c, { areas: { src: { planted: 6, caught: 6 } } }), 'guarded')
})

test('closed beats any amount of proof', () => {
  const c = parseConfig({ ...minimal, closed: ['src/billing'] })
  assert.equal(zoneOf('src/billing/a.js', c, { areas: { 'src/billing': { planted: 50, caught: 50 } } }), 'closed')
})

test('the factory itself is always closed, even if the config forgets it', () => {
  const c = parseConfig({ ...minimal, closed: [] })
  assert.equal(zoneOf('.factory/factory.json', c, null), 'closed')
  assert.equal(zoneOf('.github/workflows/ci.yml', c, null), 'closed')
})

test('docs and tests are open; config files are guarded', () => {
  const c = parseConfig(minimal)
  assert.equal(zoneOf('docs/a.md', c, null), 'open')
  assert.equal(zoneOf('src/a.test.js', c, null), 'open')
  assert.equal(zoneOf('package.json', c, null), 'guarded')
})
