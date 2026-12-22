import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { execFileSync } from 'node:child_process'
import { parseConfig } from '../src/config.mjs'

export const sh = (cwd, ...args) => execFileSync(args[0], args.slice(1), { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()

export function tempDir(t, name = 'mill-test-') {
  const dir = mkdtempSync(join(tmpdir(), name))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

export function write(dir, files) {
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), body)
  }
}

export function makeRepo(t, files, { commit = true } = {}) {
  const dir = tempDir(t)
  sh(dir, 'git', 'init', '-q', '-b', 'main')
  sh(dir, 'git', 'config', 'user.name', 'Test')
  sh(dir, 'git', 'config', 'user.email', 'test@example.com')
  sh(dir, 'git', 'config', 'commit.gpgsign', 'false')
  write(dir, files)
  if (commit) commitAll(dir)
  return dir
}

export function commitAll(dir, message = 'work') {
  sh(dir, 'git', 'add', '-A')
  sh(dir, 'git', 'commit', '-q', '-m', message)
}

export const AGE = `export function canVote(age) {
  return age >= 18
}
export function fare(age, member) {
  if (age < 5) return 0
  return member && age > 64 ? 6 : 10
}
`
export const AGE_TEST = `import assert from 'node:assert/strict'
import { canVote, fare } from '../src/age.mjs'
assert.deepEqual([17, 18, 19].map(canVote), [false, true, true])
assert.deepEqual([4, 5, 6].map((a) => fare(a, false)), [0, 10, 10])
assert.deepEqual([63, 64, 65, 66].map((a) => fare(a, true)), [10, 10, 6, 6])
assert.equal(fare(70, false), 10)
`
export const LOOSE = `export function shipping(total, express) {
  if (total > 50 && express) return 3
  if (total < 10 || express) return 7
  return total >= 100 ? 1 : 4
}
`
// src is well tested; lib is imported but nothing about it is checked.
export const SAMPLE = {
  'src/age.mjs': AGE,
  'lib/loose.mjs': LOOSE,
  'test/age.mjs': AGE_TEST,
  'test/loose.mjs': "import '../lib/loose.mjs'\n",
  'test/all.mjs': "import './age.mjs'\nimport './loose.mjs'\n",
}
export const config = (extra = {}) => parseConfig({ gates: [{ name: 'test', run: 'node test/all.mjs' }], ...extra })
