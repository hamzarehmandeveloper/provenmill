// The only file that knows about particular coding agents. An agent is a shell
// command that reads a prompt on stdin and edits files in the current folder.
import { quote, tail } from './exec.mjs'

const failed = ({ code, output }) => (code ? tail(output || `exit code ${code}`, 1500) : null)

const PRESETS = {
  claude: (config, { usdLeft }) => ({
    // acceptEdits lets it change files; of the shell it gets only the gates.
    command: [
      'claude -p --output-format json --permission-mode acceptEdits', `--max-budget-usd ${usdLeft.toFixed(2)}`,
      '--allowedTools', ...config.gates.flatMap(({ run }) => [quote(`Bash(${run})`), quote(`Bash(${run} *)`)]),
    ].join(' '),
    read(result) {
      let reply
      try { reply = JSON.parse(result.stdout) } catch { return { message: '', usd: null, error: failed(result) ?? 'claude did not return JSON', spent: false } }
      const usd = reply.total_cost_usd ?? null
      const spent = reply.subtype === 'error_max_budget_usd'
      return { message: reply.result ?? '', usd, error: reply.is_error && !spent ? reply.result ?? reply.subtype : null, spent }
    },
  }),
  codex: () => ({
    command: 'codex exec --sandbox workspace-write --color never -',
    read: (result) => ({ message: tail(result.stdout, 2000), usd: null, error: failed(result), spent: false }),
  }),
}

export function agentFor(config, { usdLeft }) {
  if (PRESETS[config.agent]) return PRESETS[config.agent](config, { usdLeft })
  return { command: config.agent, read: (result) => ({ message: tail(result.stdout, 2000), usd: null, error: failed(result), spent: false }) }
}

const bullets = (lines) => lines.map((line) => `- ${line}`).join('\n')

export function promptFor(task, config, previous) {
  const parts = [
    'You are working alone on one task in this git repository. Nobody can answer questions. Where something is unclear, take the simplest reading and say so at the end.',
    `# Task: ${task.title}\n\n${task.brief}`,
    `# How the result is judged

These commands must pass:
${bullets(config.gates.map((g) => `\`${g.run}\`${g.ratchet ? ` (it already reports ${g.ratchet} problems; add none)` : ''}`))}

Then small bugs are planted in the lines you changed, such as a flipped comparison or an off-by-one, and the tests run again. A test has to fail for each. So cover both sides of every condition you write, and its exact boundary.

Limits:
${bullets([
    task.testsOnly ? 'Change only test files.' : task.allow.length ? `Change only files matching: ${task.allow.join(', ')}` : `Stay out of these paths: ${[...config.closed, '.factory/**', '.github/workflows/**', '.claude/**', 'AGENTS.md', 'CLAUDE.md'].join(', ')}`,
    `Keep it under ${config.limits.files} files and ${config.limits.lines} new lines.`,
    'Do not skip, weaken or delete tests.',
    'Do not commit, push, or run the factory check. That is done for you when you finish.',
  ])}`,
  ]
  if (previous) {
    const outputs = previous.gates.filter((g) => g.status !== 'pass').map((g) => `Output of \`${g.run}\`:\n\n${g.output}`)
    parts.push(`# Your last attempt was not accepted

Its files are still here. Fix the points below and keep what works.

${bullets(previous.findings.filter((f) => f.level !== 'note').map((f) => `${f.guard}${f.where ? ` (${f.where})` : ''}: ${f.message}`))}`, ...outputs)
  }
  parts.push('# When you finish\n\nReply in a few sentences: what changed, what you assumed, and what a reviewer should look at.')
  return `${parts.join('\n\n')}\n`
}
