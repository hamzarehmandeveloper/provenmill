// Puts the factory into a repository. It adds files and one marked section in
// AGENTS.md; it never rewrites a file somebody else made.
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { DEFAULTS } from './config.mjs'
import { VERSION } from './version.mjs'
import { detect } from './detect.mjs'
import { runGate } from './check.mjs'
import { snapshot, treeAt, tryGit } from './git.mjs'
import { quote, run } from './exec.mjs'
import { isSource } from './bugs.mjs'

const HERE = dirname(fileURLToPath(import.meta.url))
const START = '<!-- provenmill:start -->'
const END = '<!-- provenmill:end -->'

const AGENTS = `${START}
## Factory checks

This repository plants small bugs in changed files and checks that a test fails for each one.

- Before you call work finished, run \`node .factory/mill.mjs check\` and act on what it lists. STOP means something is broken. REVIEW means a person has to decide.
- Give new logic a test that would fail if the logic were wrong: both sides of each condition, and its exact boundary.
- Do not skip, weaken or delete a test to get to green, and do not edit \`.factory/\`. Ask instead.
- \`node .factory/mill.mjs status\` lists which files are open (the tests catch bugs there), guarded or closed.
${END}
`

const PINS = {
  checkout: 'actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1',
  node: 'actions/setup-node@8fccf151e3ba8038c300f83b40c8fd1e94f9c5ce # v7.2.0',
  go: 'actions/setup-go@d8cbb8045d7f43706b9177cceb36c1f91a6644d5 # v7.1.0',
  uv: 'astral-sh/setup-uv@36300bab3f61b84e19f32b6bd26b7897f3c7e951 # v10.4.2',
}

function workflow(root, { stacks, setup, browsers }) {
  const has = (name) => existsSync(join(root, name))
  const nodeVersion = ['.nvmrc', '.node-version'].find(has)
  const steps = [`uses: ${PINS.node}\n        with: { ${nodeVersion ? `node-version-file: ${nodeVersion}` : "node-version: 'lts/*'"} }`]
  if (/\b(pnpm|yarn)\b/.test(setup ?? '')) steps.push('run: npm install --global corepack && corepack enable')
  if (/\bbun\b/.test(setup ?? '')) steps.push('run: npm install --global bun')
  if (/\buv\b/.test(setup ?? '')) steps.push(`uses: ${PINS.uv}`)
  if (stacks.includes('go')) steps.push(`uses: ${PINS.go}\n        with: { ${has('go.mod') ? 'go-version-file: go.mod' : 'go-version: stable'} }`)
  steps.push(...browsers.map((command) => `run: ${command}`))
  return `# Installed by provenmill. Yours to edit; "provenmill init" will not overwrite it.
# If your tests need a database or another service, add it here.
name: factory
on: pull_request
permissions:
  contents: read
concurrency:
  group: factory-\${{ github.ref }}
  cancel-in-progress: true
jobs:
  check:
    runs-on: ubuntu-latest
    timeout-minutes: 45
    steps:
      - uses: ${PINS.checkout}
        with: { fetch-depth: 0, persist-credentials: false }
${steps.map((step) => `      - ${step}`).join('\n')}
      # The rules come from the target branch, so a pull request cannot loosen
      # the checks that judge it.
      - name: Check the change
        env:
          BASE: \${{ github.base_ref }}
        run: |
          git worktree add --quiet --detach "$RUNNER_TEMP/trusted" "origin/$BASE"
          rules="$RUNNER_TEMP/trusted/.factory"
          if [ ! -f "$rules/mill.mjs" ]; then
            echo "::notice::$BASE has no factory yet, so this pull request is judged by its own rules."
            rules=.factory
          fi
          node "$rules/mill.mjs" check --ci --base "origin/$BASE" --rules "$rules"
`
}

// Runs each gate once. Old lint and type problems become a ceiling that may only
// come down. Failing tests get no such pass: they cannot vouch for anything.
async function measure(root, gates, onStep) {
  const notes = []
  for (const gate of gates) {
    onStep(gate.name)
    const result = await runGate(gate, { cwd: root, timeoutMs: DEFAULTS.limits.gateMinutes * 60_000 })
    if (result.status === 'pass') continue
    if (!gate.name.startsWith('test') && result.problems) {
      gate.ratchet = result.problems
      notes.push(`${gate.name}: ${result.problems} existing problems accepted as the ceiling. New ones will stop the line.`)
    } else {
      const last = result.output.split('\n').slice(-6).map((l) => `      ${l}`).join('\n')
      notes.push(`${gate.name}: currently failing (${result.status}). Agents cannot start until it passes, or until you correct the command in .factory/factory.json.\n${last}`)
    }
  }
  return notes
}

// One that picks tests is kept only if it works here, tried on one of the files.
async function quickCommand(root, command, onStep) {
  if (!command?.includes('{file}')) return command
  const file = [...treeAt(root, snapshot(root)).keys()].find((name) => isSource(name) && !name.startsWith('.factory/'))
  if (!file) return null
  onStep('a quicker way to judge bugs')
  const { code } = await run(command.replaceAll('{file}', quote(file)), { cwd: root, timeoutMs: DEFAULTS.limits.gateMinutes * 60_000 })
  return code === 0 ? command : null
}

function addSection(root, name, files) {
  const path = join(root, name)
  const text = existsSync(path) ? readFileSync(path, 'utf8') : ''
  const from = text.indexOf(START)
  const to = text.indexOf(END)
  const next = from !== -1 && to > from
    ? text.slice(0, from) + AGENTS.trimEnd() + text.slice(to + END.length)
    : `${text}${text && !text.endsWith('\n') ? '\n' : ''}${text ? '\n' : ''}${AGENTS}`
  if (next === text) return
  writeFileSync(path, next)
  files.push(name)
}

// The copy means CI and agents need no download, and a pull request that edits
// the checker is visible as exactly that.
function copyEngine(root) {
  const target = join(root, '.factory/engine')
  if (resolve(target) === HERE) throw new Error('Run "provenmill init" from the package to update; this is the installed copy.')
  rmSync(target, { recursive: true, force: true })
  mkdirSync(target, { recursive: true })
  for (const file of readdirSync(HERE)) {
    const code = readFileSync(join(HERE, file), 'utf8').replace(/^#!.*\n/, '')
    writeFileSync(join(target, file), `/* eslint-disable */ // provenmill ${VERSION}. Run "provenmill init" to update.\n${code}`)
  }
  writeFileSync(join(root, '.factory/mill.mjs'), "/* eslint-disable */\nimport './engine/cli.mjs'\n")
  writeFileSync(join(root, '.factory/.gitignore'), 'tasks/\nreports/\nruns.jsonl\n')
  writeFileSync(join(root, '.factory/.gitattributes'), 'engine/** linguist-generated\n')
}

export async function install(root, { dryRun = false, ci = null, commands = {}, onStep = () => {} } = {}) {
  const found = detect(root)
  for (const name of ['types', 'lint', 'test']) {
    if (!commands[name]) continue
    found.gates = [...found.gates.filter((g) => g.name !== name), { name, run: commands[name] }]
  }
  if (commands.setup) found.setup = commands.setup
  const configured = existsSync(join(root, '.factory/factory.json'))
  if (!configured && !found.gates.some((g) => g.name.startsWith('test'))) return { found, missing: true }

  const onGitHub = ci ?? (existsSync(join(root, '.github')) || /github\.com/.test(tryGit(root, ['remote', '-v']).out))
  if (dryRun) return { found, configured, onGitHub, files: [], notes: [] }

  const files = []
  mkdirSync(join(root, '.factory'), { recursive: true })
  copyEngine(root)
  files.push('.factory/')

  const usesPrettier = existsSync(join(root, '.prettierignore')) || /"prettier"/.test(existsSync(join(root, 'package.json')) ? readFileSync(join(root, 'package.json'), 'utf8') : '')
  const ignored = existsSync(join(root, '.prettierignore')) ? readFileSync(join(root, '.prettierignore'), 'utf8') : ''
  if (usesPrettier && !/^\.factory\/?$/m.test(ignored)) {
    writeFileSync(join(root, '.prettierignore'), `${ignored}${ignored && !ignored.endsWith('\n') ? '\n' : ''}.factory/\n`)
    files.push('.prettierignore')
  }

  let notes = []
  if (!configured) {
    notes = await measure(root, found.gates, onStep)
    const quick = !commands.test && await quickCommand(root, found.quick, onStep)
    const prove = { ...(found.workspaces && found.setup && { deps: 'install' }), ...(quick && { run: quick }) }
    const config = {
      ...(found.setup && { setup: found.setup }),
      agent: DEFAULTS.agent,
      gates: found.gates,
      closed: DEFAULTS.closed,
      limits: { usd: DEFAULTS.limits.usd, minutes: DEFAULTS.limits.minutes, openBranches: DEFAULTS.limits.openBranches },
      ...(Object.keys(prove).length && { prove }),
    }
    writeFileSync(join(root, '.factory/factory.json'), `${JSON.stringify(config, null, 2)}\n`)
  }

  addSection(root, 'AGENTS.md', files)
  // Claude Code reads AGENTS.md by itself unless there is a CLAUDE.md.
  if (existsSync(join(root, 'CLAUDE.md')) && !/^@(\.\/)?AGENTS\.md/m.test(readFileSync(join(root, 'CLAUDE.md'), 'utf8'))) addSection(root, 'CLAUDE.md', files)

  const flow = '.github/workflows/factory.yml'
  if (onGitHub && !existsSync(join(root, flow))) {
    mkdirSync(join(root, '.github/workflows'), { recursive: true })
    writeFileSync(join(root, flow), workflow(root, found))
    files.push(flow)
  }
  return { found, configured, onGitHub, files, notes }
}

export const STACKS = existsSync(join(HERE, '../templates')) ? readdirSync(join(HERE, '../templates')) : []

export function scaffold(target, stack) {
  if (!STACKS.includes(stack)) throw new Error(`Unknown stack "${stack}". Available: ${STACKS.join(', ') || 'none in the installed copy'}. For anything else, run "provenmill init" in your own project.`)
  if (existsSync(target) && readdirSync(target).length) throw new Error(`${target} is not empty. Use "provenmill init" inside it instead.`)
  const name = target.split(/[\\/]/).at(-1).toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '') || 'app'
  cpSync(join(HERE, '../templates', stack), target, { recursive: true, filter: (from) => !from.includes('__pycache__') })
  // npm leaves .gitignore files out of packages, so it ships under another name.
  writeFileSync(join(target, '.gitignore'), readFileSync(join(target, '_gitignore')))
  rmSync(join(target, '_gitignore'))
  for (const file of ['package.json', 'pyproject.toml']) {
    const path = join(target, file)
    if (existsSync(path)) writeFileSync(path, readFileSync(path, 'utf8').replaceAll('__NAME__', name))
  }
  writeFileSync(join(target, 'README.md'), `# ${name}\n\nBuilt with a [provenmill](https://github.com/hamzarehmandeveloper/provenmill) factory. Start with \`node .factory/mill.mjs status\`.\n`)
}
