import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { DEFAULTS, holdsUp, parseConfig, zoneOf } from '../src/config.mjs'

const minimal = { gates: [{ name: 'test', run: 'npm test' }] }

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

test('a file opens only over a long enough round, or once it is full', () => {
  const c = parseConfig(minimal)
  const opens = (planted, caught, sites = 200) => holdsUp({ planted, caught, sites }, c)
  assert.equal(opens(18, 15), true)
  assert.equal(opens(18, 14), false)
  assert.equal(opens(20, 16), true) // exactly 80%
  assert.equal(opens(6, 6), false) // six catches can be luck
  assert.equal(opens(17, 17), false)
  assert.equal(opens(6, 6, 6), true)
  assert.equal(opens(1, 1, 1), true)
  assert.equal(opens(0, 0, 0), false)
  assert.equal(holdsUp({ planted: 6, caught: 6 }, c), false)
  assert.equal(holdsUp(undefined, c), false)
})

test('knows what kind of file it is looking at', () => {
  const c = parseConfig({ ...minimal, closed: ['src/billing'] })
  assert.equal(zoneOf('src/a.js', c), 'source')
  assert.equal(zoneOf('src/billing/a.js', c), 'closed')
  assert.equal(zoneOf('test/a.test.js', c), 'open')
  assert.equal(zoneOf('README.md', c), 'open')
  assert.equal(zoneOf('deploy.yml', c), 'guarded')
})

test('the factory itself is always closed, even if the config forgets it', () => {
  const c = parseConfig({ ...minimal, closed: [] })
  assert.equal(zoneOf('.factory/factory.json', c), 'closed')
  assert.equal(zoneOf('.github/workflows/ci.yml', c), 'closed')
})

test('docs and tests are open; config files are guarded', () => {
  const c = parseConfig(minimal)
  assert.equal(zoneOf('docs/a.md', c), 'open')
  assert.equal(zoneOf('src/a.test.js', c), 'open')
  assert.equal(zoneOf('package.json', c), 'guarded')
})

test('the documented defaults are the real ones', () => {
  const docs = readFileSync(new URL('../docs/configuration.md', import.meta.url), 'utf8')
  const rows = new Map([...docs.matchAll(/^\| (`[^|]+`) \| ([\d., ]+) \|/gm)].flatMap(([, names, values]) => {
    const numbers = values.split(',').map(Number)
    return names.split(',').map((name, i) => [name.trim().replaceAll('`', ''), numbers[i]])
  }))
  const real = ['limits', 'prove'].flatMap((section) => Object.entries(DEFAULTS[section]).filter(([, value]) => typeof value === 'number').map(([key, value]) => [`${section}.${key}`, value]))
  assert.deepEqual([...rows].sort(), real.sort())
})

test('a gate needs both a name and a command', () => {
  assert.throws(() => parseConfig({ gates: [{ name: 'test' }] }), /every gate needs/)
  assert.throws(() => parseConfig({ gates: [{ run: 'npm test' }] }), /every gate needs/)
})

test('a misspelled key in a rule is an error, even when nothing is missing', () => {
  const rule = { name: 'n', files: '*.js', pattern: 'a', message: 'm', bad: 'a', good: 'b' }
  assert.doesNotThrow(() => parseConfig({ ...minimal, rules: [rule] }))
  assert.throws(() => parseConfig({ ...minimal, rules: [{ ...rule, mesage: 'm' }] }), /unknown setting "rules\[\]\.mesage"/)
})
