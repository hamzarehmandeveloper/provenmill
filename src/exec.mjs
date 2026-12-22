import { spawn, spawnSync } from 'node:child_process'

// Never handed to gates or agents. The tokens could publish things; the rest
// would make a nested git or node:test talk to the wrong place.
const WITHHELD = ['GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'NODE_TEST_CONTEXT', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']

const running = new Set()

const WINDOWS = process.platform === 'win32'
const kill = (pid) => { try { process.kill(pid, 'SIGKILL') } catch { /* already gone */ } }

// Everything a command started and has not finished. Browsers and servers often
// leave the group they were started in, so the group alone would miss them. A
// planted bug can loop for ever, and must not be left to do so.
function startedBy(pid) {
  const children = new Map()
  for (const line of (spawnSync('ps', ['-A', '-o', 'pid=,ppid='], { encoding: 'utf8' }).stdout ?? '').split('\n')) {
    const [child, parent] = line.trim().split(/\s+/).map(Number)
    children.set(parent, [...(children.get(parent) ?? []), child])
  }
  const all = [pid]
  for (let i = 0; i < all.length; i++) all.push(...(children.get(all[i]) ?? []))
  return all
}

function killTree(child) {
  if (WINDOWS) return void spawnSync('taskkill', ['/pid', String(child.pid), '/t', '/f'])
  const all = startedBy(child.pid)
  kill(-child.pid)
  all.forEach(kill)
}

// Runs however the process ends, so Ctrl-C leaves no stray tests or folders.
const cleanups = new Set()
process.on('exit', () => {
  for (const child of running) killTree(child)
  for (const cleanup of cleanups) cleanup()
})
export function onExit(cleanup) {
  cleanups.add(cleanup)
  return () => cleanups.delete(cleanup)
}

const KEEP = 1_000_000 // characters of output, counted from the end

// Runs a shell command. Never throws for a failing command; reports it.
export function run(command, { cwd, timeoutMs, input = '', env = {}, keepTokens = false } = {}) {
  return new Promise((resolve) => {
    const started = performance.now()
    const clean = { ...process.env, CI: process.env.CI || 'true', ...env }
    for (const name of WITHHELD) if (!(keepTokens && name.endsWith('TOKEN'))) delete clean[name]
    const child = spawn(command, { cwd, shell: true, env: clean, detached: !WINDOWS, stdio: ['pipe', 'pipe', 'pipe'] })
    running.add(child)

    let output = ''
    let stdout = ''
    let timedOut = false
    const keep = (text, chunk) => (text + chunk).slice(-KEEP)
    child.stdout.setEncoding('utf8').on('data', (chunk) => { stdout = keep(stdout, chunk); output = keep(output, chunk) })
    child.stderr.setEncoding('utf8').on('data', (chunk) => { output = keep(output, chunk) })
    child.stdin.on('error', () => {}) // the command may exit without reading
    child.stdin.end(input)

    const timer = timeoutMs && setTimeout(() => { timedOut = true; killTree(child) }, timeoutMs)
    child.on('error', (error) => { output += error.message })
    child.on('close', (code) => {
      clearTimeout(timer)
      running.delete(child)
      if (!WINDOWS) kill(-child.pid) // anything it left in the background
      resolve({ code: code ?? 1, timedOut, seconds: (performance.now() - started) / 1000, output, stdout })
    })
  })
}

export const tail = (text, max = 3000) => (text.length > max ? `…${text.slice(-max)}` : text).trim()

// The shell uses 127 for "command not found" and 126 for "cannot run it".
export const isMissing = ({ code, timedOut }) => !timedOut && (code === 127 || code === 126)
export const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`
