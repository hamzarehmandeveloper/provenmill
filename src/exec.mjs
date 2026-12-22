import { spawn } from 'node:child_process'

// Never handed to gates or agents. The tokens could publish things; the rest
// would make a nested git or node:test talk to the wrong place.
const WITHHELD = ['GH_TOKEN', 'GITHUB_TOKEN', 'NPM_TOKEN', 'NODE_AUTH_TOKEN', 'NODE_TEST_CONTEXT', 'GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']

const running = new Set()

function killTree(child) {
  try { process.platform === 'win32' ? child.kill('SIGKILL') : process.kill(-child.pid, 'SIGKILL') } catch { /* already gone */ }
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
    const child = spawn(command, { cwd, shell: true, env: clean, detached: process.platform !== 'win32', stdio: ['pipe', 'pipe', 'pipe'] })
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
      killTree(child) // anything it left in the background
      resolve({ code: code ?? 1, timedOut, seconds: (performance.now() - started) / 1000, output, stdout })
    })
  })
}

export const tail = (text, max = 3000) => (text.length > max ? `…${text.slice(-max)}` : text).trim()

// The shell uses 127 for "command not found" and 126 for "cannot run it".
export const isMissing = ({ code, timedOut }) => !timedOut && (code === 127 || code === 126)
export const quote = (text) => `'${text.replaceAll("'", "'\\''")}'`
