// A small glob matcher: **, *, ? and {a,b}. A pattern without wildcards also
// matches everything beneath it, so "src/auth" and "src/auth/**" mean the same.
const cache = new Map()

function toRegex(pattern) {
  let out = ''
  let depth = 0
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (pattern.startsWith('**/', i)) { out += '(?:.*/)?'; i += 2 }
    else if (pattern.startsWith('**', i)) { out += '.*'; i += 1 }
    else if (c === '*') out += '[^/]*'
    else if (c === '?') out += '[^/]'
    else if (c === '{') { out += '(?:'; depth++ }
    else if (c === '}' && depth) { out += ')'; depth-- }
    else if (c === ',' && depth) out += '|'
    else out += c.replace(/[.+^${}()|[\]\\]/g, '\\$&')
  }
  return new RegExp(`^${out}(?:/.*)?$`)
}

export function matches(file, patterns) {
  return patterns.some((pattern) => {
    const clean = pattern.replace(/^\.\//, '').replace(/\/$/, '')
    if (!cache.has(clean)) cache.set(clean, toRegex(clean))
    return cache.get(clean).test(file)
  })
}
