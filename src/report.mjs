import { styleText } from 'node:util'

const MEANING = {
  PASS: 'Every gate is green and nothing here needs a closer look.',
  REVIEW: 'The gates are green, but a person should look at the points below.',
  STOP: 'Something is wrong. Do not merge this.',
}
const TONE = { PASS: 'green', REVIEW: 'yellow', STOP: 'red' }
const MARK = { stop: '✖', review: '●', note: '·' }

export const paint = (style, text) => (process.stdout.isTTY && !process.env.NO_COLOR ? styleText(style, text) : text)
export const seconds = (s) => (s < 60 ? `${s.toFixed(1)}s` : `${Math.floor(s / 60)}m ${Math.round(s % 60)}s`)

// Said once the first clean run shows how slow this is going to be.
export function waitNote({ seconds: one, planned, jobs }) {
  const total = (planned / jobs + 1) * one
  if (total < 60) return null
  const faster = jobs === 1 ? '\n  --jobs 3 tests three copies at once. Use it if your tests do not share a port or a database.' : ''
  const minutes = Math.ceil(total / 60)
  return `One run of your tests takes ${Math.round(one)}s, so ${planned} planted bugs need about ${minutes} ${minutes === 1 ? 'minute' : 'minutes'}, and more for files that look good.${faster}`
}

const planted = (bugs) => {
  if (!bugs) return 'not planted, because the line had already stopped'
  if (!bugs.planted) return 'none planted; this change has no logic to break'
  return `${bugs.caught} of ${bugs.planted} caught${bugs.partial ? ' (ran out of time before planting them all)' : ''}`
}
export const amount = (files) => `${files} ${files === 1 ? 'file' : 'files'}`
const gateNote = (g) => (g.status === 'pass' && g.problems ? `pass, ${g.problems} known problems` : g.status)

export function terminal({ verdict, files, gates, bugs, findings }) {
  const width = Math.max(8, ...gates.map((g) => g.name.length))
  const out = ['']
  for (const g of gates) out.push(`  ${paint(g.status === 'pass' ? 'green' : 'red', g.status === 'pass' ? '✔' : '✖')} ${g.name.padEnd(width)}  ${gateNote(g)}  ${paint('dim', seconds(g.seconds))}`)
  const good = bugs && bugs.caught === bugs.planted
  out.push(`  ${paint(good ? 'green' : 'yellow', good ? '✔' : '●')} ${'bugs'.padEnd(width)}  ${planted(bugs)}`, '')
  for (const f of findings) out.push(`  ${paint(f.level === 'stop' ? 'red' : f.level === 'review' ? 'yellow' : 'dim', MARK[f.level])} ${paint('bold', f.guard)}${f.where ? `  ${f.where}` : ''}`, `    ${f.message}`)
  for (const g of gates) if (g.status !== 'pass' && g.output) out.push('', paint('dim', `  ── ${g.name} ──`), g.output.split('\n').slice(-25).map((l) => `  ${l}`).join('\n'))
  out.push('', `  ${paint(['bold', TONE[verdict]], verdict)}  ${MEANING[verdict]} ${paint('dim', `(${amount(files.length)})`)}`, '')
  return out.join('\n')
}

export function markdown({ verdict, files, gates, bugs, findings }, facts = {}) {
  const out = [`### ${verdict}: ${MEANING[verdict]}`, '', '| Check | Result | Time |', '|---|---|---|']
  for (const g of gates) out.push(`| ${g.name} | ${gateNote(g)} | ${seconds(g.seconds)} |`)
  out.push(`| planted bugs | ${planted(bugs)} | |`)
  const list = (level, title) => {
    const found = findings.filter((f) => f.level === level)
    if (found.length) out.push('', `**${title}**`, '', ...found.map((f) => `- **${f.guard}**${f.where ? ` \`${f.where}\`` : ''}: ${f.message}`))
  }
  list('stop', 'Stopped by')
  list('review', 'Look at')
  list('note', 'Also seen')
  const details = [amount(files.length), ...Object.entries(facts).filter(([, v]) => v != null).map(([k, v]) => `${k}: ${v}`)]
  out.push('', `<sub>${details.join(' · ')} · checked by provenmill</sub>`, '')
  return out.join('\n')
}
