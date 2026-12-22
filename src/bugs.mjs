// Plants one-token bugs in source code, to find out whether the tests notice.
//
// Everything works on text, not on a syntax tree, so one implementation covers
// every language. Each swap trades a token for another of the same kind, which
// keeps the program well-formed: a planted bug should be caught by a test that
// notices wrong behaviour, not by a parser that notices broken syntax.
import { createHash } from 'node:crypto'
import { extname, basename } from 'node:path'

// `nothing` is what stands in for a call that was left out. It has to be valid
// wherever the call was, or a syntax error would pass for a caught bug.
const C_LIKE = { line: ['//'], block: ['/*', '*/'], nothing: '' }
const HASH = { line: ['#'] }
const LANGUAGES = {
  ...Object.fromEntries(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.mts', '.cts'].map((e) => [e, { ...C_LIKE, js: true, nothing: 'void 0' }])),
  ...Object.fromEntries(['.go', '.java', '.kt', '.cs', '.swift', '.scala', '.dart', '.c', '.cc', '.cpp', '.h', '.hpp'].map((e) => [e, C_LIKE])),
  '.rs': { ...C_LIKE, lifetimes: true },
  '.php': { line: ['//', '#'], block: ['/*', '*/'], nothing: 'null' },
  '.py': { ...HASH, triple: true, words: true, nothing: 'None' },
  '.rb': { ...HASH, words: true, nothing: 'nil' },
  '.ex': { ...HASH, triple: true, words: true, nothing: 'nil' },
}

const SWAPS = [
  [' === ', [' !== ']], [' !== ', [' === ']],
  [' == ', [' != ']], [' != ', [' == ']],
  [' < ', [' <= ', ' >= ']], [' <= ', [' < ', ' > ']],
  [' > ', [' >= ', ' <= ']], [' >= ', [' > ', ' < ']],
  [' && ', [' || ']], [' || ', [' && ']],
  [' + ', [' - ']], [' - ', [' + ']],
]
const WORD_SWAPS = [
  [' and ', [' or ']], [' or ', [' and ']],
  [' is not None', [' is None']], [' is None', [' is not None']],
]
// A big number standing alone is nearly always a setting: a timeout, a width, a
// buffer size. No test should notice one more. The same goes for one written out,
// as in 15 * 60 * 1000. Beside anything else, a number is logic.
function isSetting(text, at, digits) {
  const [left] = /(?:\b\d+\s*\*\s*)*$/.exec(text.slice(0, at))
  const [right] = /^(?:\s*\*\s*\d+\b)*/.exec(text.slice(at + digits.length))
  const value = `${left}${digits}${right}`.split('*').reduce((product, factor) => product * Number(factor), 1)
  return value >= 100
    && /(^|[:,([]|(^|[^=!<>])=)\s*$/.test(text.slice(0, at - left.length))
    && /^\s*([,;)\]}]|$)/.test(text.slice(at + digits.length + right.length))
}
const FLIPS = { true: 'false', false: 'true', True: 'False', False: 'True' }

const STRING = '\x01'
const IMPORTS = /^\s*(?:(?:import|from|use|using|package|require)\b|export\s*[*{]|#include|@)/
const LOGGING = /\b(console|log|logger|logging|print|println|printf|puts|debug|fmt\.Print\w*)\b[\w.]*\s*\(/

// A line that is one call and nothing else. Without a semicolon, leaving out a
// call in a compiled language could break the build instead of the behaviour.
function loneCall(text, lang) {
  const [, indent, call, end] = /^(\s*)(.*?)(;?)\s*$/.exec(text)
  if (!/^(await\s+)?[A-Za-z_$][\w$.?]*\(.*\)$/.test(call) || /^(if|for|while|switch|catch|return|function|with|not|elif|unless|until|def|fn|func)\b/.test(call)) return null
  if (lang.nothing === '' && !end) return null
  let depth = 0
  for (let i = 0; i < call.length; i++) {
    if (call[i] === '(') depth++
    else if (call[i] === ')' && --depth === 0 && i < call.length - 1 && !/^\??\./.test(call.slice(i + 1))) return null
  }
  return depth === 0 ? { at: indent.length, length: call.length } : null
}

const NOTHING = new Set(Object.values(LANGUAGES).map((lang) => lang.nothing))
const short = (text) => (text.length > 50 ? `${text.slice(0, 49)}…` : text)
export const describeBug = ({ before, after }) =>
  (NOTHING.has(after) ? `leaving out \`${short(before.trim())}\`` : `changing \`${before.trim()}\` to \`${after.trim()}\``)

// Blanks out strings and comments, keeping every character's position.
function mask(code, lang) {
  const out = code.split('')
  const blank = (from, to, fill) => {
    for (let k = from; k < to && k < out.length; k++) if (out[k] !== '\n') out[k] = fill
  }
  const until = (needle, from) => {
    const at = code.indexOf(needle, from)
    return at === -1 ? code.length : at + needle.length
  }
  const template = (from) => {
    let i = from + 1
    while (i < code.length && code[i] !== '`') {
      if (code[i] === '\\') i += 2
      else if (code.startsWith('${', i)) {
        let depth = 1
        for (i += 2; i < code.length && depth; i++) {
          if (code[i] === '{') depth++
          else if (code[i] === '}') depth--
          else if (code[i] === '`') i = template(i) - 1
        }
      } else i++
    }
    return i + 1
  }
  const quoted = (quote, from) => {
    let i = from + 1
    while (i < code.length && code[i] !== quote && code[i] !== '\n') i += code[i] === '\\' ? 2 : 1
    return i + 1
  }
  const regex = (from) => {
    const before = code.slice(0, from).trimEnd()
    if (before && !/[(,=:[!&|?{};]$|\b(return|typeof|case)$/.test(before)) return null
    const found = /^\/(?![*/])(?:\\.|\[(?:\\.|[^\]\n])*\]|[^/\\\n[])+\//.exec(code.slice(from))
    return found && from + found[0].length
  }

  for (let i = 0; i < code.length;) {
    const c = code[i]
    let end = null
    let fill = STRING
    if (lang.line.some((mark) => code.startsWith(mark, i))) { end = code.indexOf('\n', i); if (end === -1) end = code.length; fill = ' ' }
    else if (lang.block && code.startsWith(lang.block[0], i)) { end = until(lang.block[1], i + 2); fill = ' ' }
    else if (lang.triple && (code.startsWith('"""', i) || code.startsWith("'''", i))) end = until(code.slice(i, i + 3), i + 3)
    else if (c === '`') end = lang.js ? template(i) : until('`', i + 1)
    else if (c === "'" && lang.lifetimes) end = /^'(\\[^']+|[^\\'])'/.test(code.slice(i, i + 12)) ? until("'", i + 2) : null
    else if (c === '"' || c === "'") end = quoted(c, i)
    else if (c === '/' && lang.js) end = regex(i)
    if (end === null) i++
    else { blank(i, end, fill); i = end }
  }
  return out.join('')
}

export function findSites(file, code) {
  const lang = LANGUAGES[extname(file)]
  if (!lang) return []
  let masked = mask(code, lang)
  if (lang.lifetimes) masked = masked.split('#[cfg(test)]')[0]

  const swaps = lang.words ? [...SWAPS, ...WORD_SWAPS] : SWAPS
  const sites = []
  let offset = 0
  masked.split('\n').forEach((text, index) => {
    const add = (at, before, afters, facts) => {
      for (const after of afters) sites.push({ file, line: index + 1, offset: offset + at, before, after, ...facts })
    }
    if (!IMPORTS.test(text) && !LOGGING.test(text)) {
      for (const [before, afters] of swaps) {
        for (let at = text.indexOf(before); at !== -1; at = text.indexOf(before, at + 1)) {
          const joinsText = before === ' + ' && (text[at - 1] === STRING || text[at + 3] === STRING)
          if (!joinsText) add(at, before, afters)
        }
      }
      for (const m of text.matchAll(/(?<![\w.$])(true|false|True|False)(?![\w$])/g)) add(m.index, m[0], [FLIPS[m[0]]])
      for (const m of text.matchAll(/(?<![\w.$])\d{1,9}(?![\w.])/g)) add(m.index, m[0], [String(Number(m[0]) + 1)], isSetting(text, m.index, m[0]) && { setting: true })
      const call = loneCall(text, lang)
      if (call) add(call.at, code.substr(offset + call.at, call.length), [lang.nothing], { call: true })
    }
    offset += text.length + 1
  })
  return sites
}

export const plant = (code, site) =>
  code.slice(0, site.offset) + site.after + code.slice(site.offset + site.before.length)

const TEST_DIRS = /(^|\/)(test|tests|__tests__|spec|specs|e2e|testdata|fixtures)\//
const TEST_FILES = /(^|[._-])(test|tests|spec|test-d)\.\w+$|^test_.*\.py$|^conftest\.py$|(Test|Tests|Spec)\.(java|kt|cs|scala|swift|php)$/
export const isTest = (file) => TEST_DIRS.test(file) || TEST_FILES.test(basename(file))

const NOT_OURS = /(^|\/)(\.[^/]+|node_modules|vendor|third_party|dist|build|out|target|coverage|generated|__generated__|examples?|docs?|bench|benchmarks?)\//
const GENERATED = /(^|\.)bench(mark)?\.\w+$|\.min\.|\.d\.[mc]?ts$|\.config\.\w+$|\.gen\.|\.generated\.|\.pb\.go$|_pb2(_grpc)?\.py$|^setup\.py$/
export const isSource = (file) =>
  extname(file) in LANGUAGES && !isTest(file) && !NOT_OURS.test(file) && !GENERATED.test(basename(file))

// Picks up to n sites: repeatable for a seed, spread across files and then lines.
export function sample(sites, n, seed) {
  const rank = (s) => createHash('sha256').update(`${seed}|${s.file}|${s.offset}|${s.after}`).digest('hex')
  const ranked = sites.map((site) => ({ site, key: rank(site) })).sort((a, b) => (a.key < b.key ? -1 : 1))

  const seen = new Map()
  const queues = new Map()
  for (const { site } of ranked) {
    const line = `${site.file}:${site.line}`
    const visit = seen.get(line) ?? 0
    seen.set(line, visit + 1)
    if (!queues.has(site.file)) queues.set(site.file, [])
    queues.get(site.file).push({ site, visit })
  }
  const spread = [...queues.values()].map((queue) => queue.sort((a, b) => a.visit - b.visit).map((q) => q.site))
  const picked = []
  for (let i = 0; picked.length < n && spread.some((queue) => i < queue.length); i++) {
    for (const queue of spread) if (i < queue.length && picked.length < n) picked.push(queue[i])
  }
  return picked
}
