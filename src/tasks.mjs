import { describeBug } from './bugs.mjs'
import { holdsUp } from './config.mjs'

// A task is a markdown file in .factory/tasks. Only three header keys exist, all
// optional. A "## Holdout" section lists commands that check the result; it is
// removed before the agent sees the task, so the agent cannot aim at the check.
const KEYS = ['title', 'allow', 'file']

export function parseTask(id, source) {
  const text = source.replaceAll('\r\n', '\n')
  const header = {}
  const front = /^---\n([\s\S]*?)\n---\n?/.exec(text)
  for (const line of front?.[1].split('\n') ?? []) {
    if (!line.trim()) continue
    const [, key, value] = /^([\w-]+)\s*:\s*(.*)$/.exec(line) ?? []
    if (!KEYS.includes(key)) throw new Error(`Task "${id}": unknown header "${key ?? line}". Known: ${KEYS.join(', ')}`)
    header[key] = value.trim()
  }

  const holdout = []
  const brief = (front ? text.slice(front[0].length) : text)
    .replace(/^## Holdout[^\n]*\n([\s\S]*?)(?=^## |(?![\s\S]))/im, (_, section) => {
      for (const block of section.matchAll(/^```\w*\n([\s\S]*?)^```/gm))
        holdout.push(...block[1].split('\n').map((l) => l.trim()).filter(Boolean))
      if (!holdout.length) throw new Error(`Task "${id}": the Holdout section needs a fenced block of commands`)
      return ''
    }).trim()

  return {
    id,
    title: header.title || /^#\s+(.+)$/m.exec(brief)?.[1] || id,
    allow: header.allow ? header.allow.split(',').map((s) => s.trim()).filter(Boolean) : [],
    file: header.file ?? null, // set by from-proof: improve the tests of this file
    testsOnly: Boolean(header.file),
    brief,
    holdout,
  }
}

export const slug = (title) => title.toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 50).replace(/^-+|-+$/g, '') || 'task'

// Anyone can write an issue, and holdout commands run on this machine, so a
// holdout that arrives in an issue is turned into ordinary text.
export function taskFromIssue(number, { title, body }) {
  const inert = (body ?? '').replace(/^(#+\s*)holdout\b/gim, '$1Checks suggested in the issue')
  return { id: `issue-${number}-${slug(title)}`, text: `---\ntitle: ${title}\n---\n${inert}\n` }
}

// One task per weak file, those with the most room for bugs first.
export function tasksFromProof(proof, config, most = 5) {
  const weak = Object.entries(proof.files).filter(([, entry]) => entry.escaped.length && !holdsUp(entry, config))
  return weak.sort(([, a], [, b]) => b.sites - a.sites).slice(0, most).map(([file, { planted, escaped }]) => ({
    id: `prove-${file.replace(/[^\w]+/g, '-').replace(/^-/, '')}`,
    text: `---
title: Catch the bugs that escaped in ${file}
file: ${file}
---
${planted} bugs were planted in \`${file}\` on purpose, one at a time. The test suite still passed with each of these ${escaped.length}:

${escaped.map(({ line, before, after }) => `- line ${line}: ${describeBug({ before, after })}`).join('\n')}

Write tests that would fail if each of these bugs were real.

- Only add or change test files, and make sure the project's test command runs them.
- Test behaviour through the code's normal entry points, not its internals.
- Pin down what the code does today, even where it looks odd. If something looks like a real bug, leave it alone and say so in your final message.
- Some planted bugs change nothing a caller could ever see. Skip those and say which.

## Acceptance
- The full test suite passes on the unchanged code.
- Different bugs planted anywhere in \`${file}\` are caught too, not only the ones listed here. So cover the whole file.
`,
  }))
}
