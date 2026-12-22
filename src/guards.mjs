// Checks on the change itself. They need no knowledge of the language, and they
// look only at what the change adds or removes, so old debt never blocks work.
import { matches } from './glob.mjs'
import { isTest } from './bugs.mjs'
import { zoneOf } from './config.mjs'

const SECRETS = {
  'an AWS access key': /\bAKIA[0-9A-Z]{16}\b/,
  'a private key': /-----BEGIN [A-Z ]*PRIVATE KEY-----/,
  'a GitHub token': /\b(gh[pousr]_[A-Za-z0-9]{36,}|github_pat_\w{50,})/,
  'a Slack token': /\bxox[abprs]-[\w-]{10,}/,
  'a live Stripe key': /\b[rs]k_live_\w{16,}/,
  'a Google API key': /\bAIza[\w-]{35}\b/,
  'an API key': /\bsk-[\w-]{32,}/,
}
const SKIPPED = /\b(it|test|describe|context|suite)\.(skip|only|todo|fixme)\b|\bx(it|describe|test)\(|\bskip:\s*true|@(pytest\.mark\.(skip|xfail)|unittest\.skip|Disabled|Ignore)|\b(pytest\.skip|self\.skipTest|t\.Skip)|#\[ignore/
const ASSERTION = /\b(assert|expect|should|verify)|\brequire\.\w|\bt\.(Error|Fatal)|XCTAssert/
const IMPORT = /^\s*(import|from|use|using)\b|\brequire\(/
const LOCKFILE = /(^|\/)(package-lock\.json|pnpm-lock\.yaml|yarn\.lock|bun\.lockb?|uv\.lock|poetry\.lock|Cargo\.lock|go\.sum|Gemfile\.lock|composer\.lock|mix\.lock)$/

const asserts = (lines) => lines.filter((text) => ASSERTION.test(text) && !IMPORT.test(text)).length

// changes: [{ file, status, added: [{ line, text }], removed: [text] }]
// task: set only when an agent made the change; { allow, testsOnly }
// Source files are left to check(), which finds out what their tests can catch.
export function guard(changes, { config, task = null }) {
  const findings = []
  const add = (level, guardName, where, message) => findings.push({ level, guard: guardName, where, message })

  for (const { file, status, added, removed } of changes) {
    for (const { line, text } of added) {
      for (const [what, pattern] of Object.entries(SECRETS))
        if (pattern.test(text)) add('stop', 'secret', `${file}:${line}`, `This looks like ${what}. Remove it, and revoke it if it was ever real.`)
      for (const rule of config.rules)
        if (matches(file, [rule.files]) && rule.regex.test(text)) add('stop', rule.name, `${file}:${line}`, rule.message)
    }

    if (isTest(file)) {
      const skip = added.find(({ text }) => SKIPPED.test(text))
      if (status === 'D') add('review', 'tests', file, 'This test file was deleted.')
      else if (skip) add('review', 'tests', `${file}:${skip.line}`, 'A test is being skipped or run alone, so the suite proves less than before.')
      else if (asserts(removed) > asserts(added.map((a) => a.text))) add('review', 'tests', file, 'This change removes more assertions than it adds.')
    }

    const named = Boolean(task?.allow?.length) && matches(file, task.allow)
    const zone = zoneOf(file, config)
    if (task?.testsOnly && !isTest(file)) add('stop', 'scope', file, 'This task may only add or change tests.')
    else if (task?.allow?.length && !named) add('stop', 'scope', file, `Outside the files this task allows (${task.allow.join(', ')}).`)
    else if (zone === 'closed') add(task && !named ? 'stop' : 'review', 'zone', file, 'Closed: a person makes changes here.')
    else if (zone === 'guarded') add('review', 'zone', file, 'No bug can be planted in this kind of file, so nothing shows a mistake here would be caught.')
    else if (zone === 'source' && status === 'D') add('review', 'zone', file, 'This file was deleted. Green tests cannot show that nothing needed it.')
  }

  const counted = changes.filter(({ file }) => !LOCKFILE.test(file))
  const lines = counted.reduce((sum, c) => sum + c.added.length, 0)
  if (counted.length > config.limits.files || lines > config.limits.lines)
    add('review', 'size', null, `${counted.length} files and ${lines} new lines is more than one person reviews well (limits: ${config.limits.files} files, ${config.limits.lines} lines). Split it.`)
  return findings
}
