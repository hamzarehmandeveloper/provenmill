import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { matches } from './glob.mjs'
import { isSource, isTest } from './bugs.mjs'

export const DEFAULTS = {
  base: null, // branch that work is compared to and started from; null = detect
  setup: null, // command that installs dependencies in a fresh checkout
  agent: 'claude', // "claude", "codex", or any command that reads a prompt on stdin
  gates: [],
  closed: ['**/{auth,billing,payment,payments,permissions,security,crypto}/**', '**/migrations/**', '**/*.tf'],
  rules: [],
  limits: {
    files: 25, lines: 500, // largest change one person can really review
    attempts: 3, minutes: 30, usd: 5, // what one task may spend
    openBranches: 3, // finished work waiting for review before the line stops
    gateMinutes: 15,
  },
  prove: {
    open: 0.8, // share of the planted bugs the tests must catch
    perFile: 6, confirm: 18, // a first look at a file, then how many it takes to open it
    perChange: 8, minutes: 10,
    jobs: 1, // copies tested at once; more only if tests share no port or database
    run: null, // faster stand-in for the test gates; {file} is the changed file
    deps: 'link', // "link" shares installed dependencies, "install" runs setup
  },
}

// These judge or steer every other change, so no setting can open them.
const ALWAYS_CLOSED = ['.factory', '.github/workflows', '.claude', 'AGENTS.md', 'CLAUDE.md']

const fail = (message) => { throw new Error(`factory.json: ${message}`) }
const onlyKeys = (value, allowed, at) => {
  for (const key of Object.keys(value)) if (!allowed.includes(key)) fail(`unknown setting "${at}${key}". Known here: ${allowed.join(', ')}`)
}

export function parseConfig(raw) {
  onlyKeys(raw, Object.keys(DEFAULTS), '')
  const config = { ...DEFAULTS, ...raw }

  for (const section of ['limits', 'prove']) {
    onlyKeys(raw[section] ?? {}, Object.keys(DEFAULTS[section]), `${section}.`)
    config[section] = { ...DEFAULTS[section], ...raw[section] }
    for (const [key, value] of Object.entries(config[section])) {
      if (typeof DEFAULTS[section][key] === 'number' && !(typeof value === 'number' && value > 0)) fail(`"${section}.${key}" must be a number above 0`)
    }
  }
  if (!['link', 'install'].includes(config.prove.deps)) fail('"prove.deps" must be "link" or "install"')

  if (!config.gates.length) fail('needs at least one gate, for example { "name": "test", "run": "npm test" }')
  const names = new Set()
  for (const gate of config.gates) {
    onlyKeys(gate, ['name', 'run', 'ratchet'], 'gates[].')
    if (!gate.name || !gate.run) fail('every gate needs a "name" and a "run" command')
    if (names.has(gate.name)) fail(`two gates are both called "${gate.name}"`)
    names.add(gate.name)
  }

  config.rules = config.rules.map((rule) => {
    onlyKeys(rule, ['name', 'files', 'pattern', 'message', 'bad', 'good'], 'rules[].')
    for (const key of ['name', 'files', 'pattern', 'message', 'bad', 'good']) if (typeof rule[key] !== 'string') fail(`rule "${rule.name ?? '?'}" needs "${key}"`)
    const regex = new RegExp(rule.pattern)
    if (!regex.test(rule.bad)) fail(`rule "${rule.name}" does not catch its own "bad" example`)
    if (regex.test(rule.good)) fail(`rule "${rule.name}" wrongly flags its own "good" example`)
    return { ...rule, regex }
  })
  return config
}

const readJson = (file) => {
  try { return JSON.parse(readFileSync(file, 'utf8')) } catch (error) { throw new Error(`${file}: ${error.message}`) }
}

export function loadConfig(root) {
  const file = join(root, '.factory/factory.json')
  if (!existsSync(file)) throw new Error('No .factory/factory.json here. Run "provenmill init" first.')
  return parseConfig(readJson(file))
}

export function loadProof(root) {
  const file = join(root, '.factory/proof.json')
  return existsSync(file) ? readJson(file) : null
}

export const looksGood = ({ planted, caught }, { prove }) => planted > 0 && caught / planted >= prove.open

// Six bugs can all be caught by luck. A file opens after a longer round, or once
// every bug it has room for has been planted.
export const holdsUp = (entry, config) =>
  Boolean(entry) && looksGood(entry, config) && entry.planted >= Math.min(config.prove.confirm, entry.sites ?? Infinity)

// closed: a person decides, whatever the tests say.
// open: tests and documents, where a mistake cannot reach a user by itself.
// source: open once its tests are seen to catch bugs, guarded until then.
// guarded: nothing can be planted here, so a person reviews.
export function zoneOf(file, config) {
  if (matches(file, [...ALWAYS_CLOSED, ...config.closed])) return 'closed'
  if (isTest(file) || /\.(md|mdx|txt|rst)$/.test(file)) return 'open'
  return isSource(file) ? 'source' : 'guarded'
}
