import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdtempSync, realpathSync, rmSync, statSync, utimesSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { onExit } from './exec.mjs'

const EMPTY_TREE = '4b825dc642cb6eb9a060e54bf8d69288fbee4904'
export const AS_PROVENMILL = Object.fromEntries(['AUTHOR', 'COMMITTER'].flatMap((who) => [[`GIT_${who}_NAME`, 'provenmill'], [`GIT_${who}_EMAIL`, 'provenmill@localhost']]))

export function tryGit(cwd, args, options = {}) {
  const env = { ...process.env, ...options.env }
  if (!options.env?.GIT_INDEX_FILE) for (const name of ['GIT_DIR', 'GIT_WORK_TREE', 'GIT_INDEX_FILE']) delete env[name]
  const result = spawnSync('git', args, { cwd, encoding: 'utf8', maxBuffer: 1 << 30, env })
  if (result.error) throw new Error(`git could not start: ${result.error.message}`)
  return { ok: result.status === 0, out: result.stdout.replace(/\n$/, ''), err: result.stderr.trim() }
}

export function git(cwd, args, options) {
  const { ok, out, err } = tryGit(cwd, args, options)
  if (!ok) throw new Error(`git ${args.slice(0, 2).join(' ')}: ${err || out}`)
  return out
}

export function findRoot(cwd) {
  const { ok, out } = tryGit(cwd, ['rev-parse', '--show-toplevel'])
  if (!ok) throw new Error('This is not a git repository. Run "git init" first.')
  return out
}

export const commitOf = (cwd, ref) => {
  const { ok, out } = tryGit(cwd, ['rev-parse', '--verify', '--quiet', `${ref}^{commit}`])
  return ok ? out : null
}

// Records the working folder, uncommitted and untracked files included, as a
// commit no branch points to. A private index keeps the user's staging as it is.
export function snapshot(cwd, exclude = []) {
  const dir = mkdtempSync(join(tmpdir(), 'provenmill-index-'))
  const clean = () => rmSync(dir, { recursive: true, force: true })
  const forget = onExit(clean)
  try {
    const env = { ...AS_PROVENMILL, GIT_INDEX_FILE: join(dir, 'index') }
    const index = resolve(cwd, git(cwd, ['rev-parse', '--git-path', 'index']))
    if (existsSync(index)) {
      copyFileSync(index, env.GIT_INDEX_FILE)
      // Git rereads a file that may have changed right after the index was written,
      // and tells by the time of the index. A copy that looks newer would hide an
      // edit of the same length made in the same second.
      const written = Math.floor(statSync(index).mtimeMs / 1000)
      utimesSync(env.GIT_INDEX_FILE, written, written)
    }
    git(cwd, ['add', '-A', '--', '.', ...exclude.map((path) => `:(exclude)${path}`)], { env })
    const tree = git(cwd, ['write-tree'], { env })
    const head = commitOf(cwd, 'HEAD')
    return git(cwd, ['commit-tree', tree, ...(head ? ['-p', head] : []), '-m', 'provenmill snapshot'], { env })
  } finally {
    clean()
    forget()
  }
}

const isAncestor = (cwd, a, b) => tryGit(cwd, ['merge-base', '--is-ancestor', a, b]).ok

// The main branch, as it exists here and on the remote. Either copy can be the
// stale one: local after a merge on GitHub, remote before a push.
export function baseRefs(cwd, wanted) {
  const existing = (name) => [name, `origin/${name}`].filter((ref) => commitOf(cwd, ref))
  if (wanted) {
    const refs = existing(wanted)
    if (!refs.length) throw new Error(`Base "${wanted}" does not exist here. In CI, fetch the full history.`)
    return refs
  }
  const remote = tryGit(cwd, ['symbolic-ref', '--quiet', '--short', 'refs/remotes/origin/HEAD'])
  const names = [remote.ok && remote.out.replace(/^origin\//, ''), 'main', 'master'].filter(Boolean)
  return names.map(existing).find((refs) => refs.length) ?? (commitOf(cwd, 'HEAD') ? ['HEAD'] : [])
}

// Where `commit` left the main branch, using whichever copy is closest to it.
export function forkPoint(cwd, refs, commit) {
  if (!refs.length) return EMPTY_TREE
  const points = refs.map((ref) => tryGit(cwd, ['merge-base', ref, commit])).filter((r) => r.ok).map((r) => r.out)
  if (!points.length) throw new Error(`"${refs[0]}" and this work share no history. In CI, fetch the full history.`)
  return points.reduce((best, point) => (isAncestor(cwd, best, point) ? point : best))
}

export const newestOf = (cwd, refs) => refs.reduce((best, ref) => (isAncestor(cwd, best, ref) ? ref : best))

// [{ file, status, added: [{ line, text }], removed: [text] }]
export function changesBetween(cwd, from, to) {
  const diff = (...options) => git(cwd, ['-c', 'core.quotePath=false', 'diff', '--no-renames', '--no-ext-diff', '--no-color', ...options, from, to])
  const names = diff('--name-status', '-z').split('\0').filter(Boolean)
  const files = []
  for (let i = 0; i < names.length; i += 2) files.push({ status: names[i], file: names[i + 1], added: [], removed: [] })
  if (!files.length) return files

  // Content lines start with a space, + or -, so this can only match headers.
  const patches = diff('--unified=0').split(/^diff --git .*\n/m).slice(1)
  patches.forEach((patch, i) => {
    let line = 0
    let inHunk = false
    for (const text of patch.split('\n')) {
      const hunk = /^@@ -\S+ \+(\d+)/.exec(text)
      if (hunk) { line = Number(hunk[1]); inHunk = true }
      else if (inHunk && text[0] === '+') files[i].added.push({ line: line++, text: text.slice(1) })
      else if (inHunk && text[0] === '-') files[i].removed.push(text.slice(1))
    }
  })
  return files
}

// Every file at a commit, with the id git gives its exact content.
export const treeAt = (cwd, commit) => new Map(git(cwd, ['ls-tree', '-r', '-z', commit]).split('\0').filter(Boolean).map((entry) => {
  const [facts, file] = entry.split('\t')
  return [file, facts.split(' ')[2]]
}))

// The text of many files at once. Starting git for each would take minutes on a
// large project. A file that is not there is left out.
export function readAt(cwd, commit, files) {
  const texts = new Map()
  if (!files.length) return texts
  const { stdout } = spawnSync('git', ['cat-file', '--batch'], { cwd, input: files.map((file) => `${commit}:${file}\n`).join(''), maxBuffer: 1 << 30 })
  let at = 0
  for (const file of files) {
    const end = stdout.indexOf(10, at)
    const size = /^[0-9a-f]+ blob (\d+)$/.exec(stdout.toString('utf8', at, end))?.[1]
    at = end + 1
    if (size === undefined) continue
    texts.set(file, stdout.toString('utf8', at, at + Number(size)))
    at += Number(size) + 1
  }
  return texts
}

// How often each file changed lately. That is where the next change will be too.
export function churn(cwd) {
  const counts = new Map()
  const log = tryGit(cwd, ['-c', 'core.quotePath=false', 'log', '-500', '--format=', '--name-only'])
  for (const file of log.ok ? log.out.split('\n') : []) counts.set(file, (counts.get(file) ?? 0) + 1)
  return counts
}

// Checks a commit out into its own folder under the system temp directory. Only
// this worktree is ever removed: pruning could drop the user's own ones that
// happen to be on a drive that is not connected.
export function addWorktree(root, commit, { branch } = {}) {
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'provenmill-')))
  const dir = join(parent, 'repo')
  const clean = () => {
    tryGit(root, ['worktree', 'remove', '--force', dir])
    rmSync(parent, { recursive: true, force: true })
    if (branch && !kept) tryGit(root, ['branch', '-q', '-D', branch])
  }
  const forget = onExit(clean)
  let kept = false
  git(root, ['worktree', 'add', '-q', ...(branch ? ['-b', branch] : ['--detach']), dir, commit])
  return {
    dir,
    keepBranch() { kept = true },
    remove() { clean(); forget() },
  }
}

// True once merging the branch would change nothing. Unlike asking "is it an
// ancestor", this also recognises squash and rebase merges.
export function isMerged(root, branch, base) {
  if (isAncestor(root, branch, base)) return true
  const merged = tryGit(root, ['merge-tree', '--write-tree', base, branch])
  return merged.ok && merged.out.split('\n')[0] === git(root, ['rev-parse', `${base}^{tree}`])
}
