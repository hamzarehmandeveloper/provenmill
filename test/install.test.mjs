import { test } from 'node:test'
import assert from 'node:assert/strict'
import { chmodSync, existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { makeRepo, tempDir, write, commitAll, sh, SAMPLE, AGE } from './helpers.mjs'

const CLI = fileURLToPath(new URL('../src/cli.mjs', import.meta.url))
function mill(cwd, ...args) {
  const who = { GIT_AUTHOR_NAME: 'T', GIT_AUTHOR_EMAIL: 't@example.com', GIT_COMMITTER_NAME: 'T', GIT_COMMITTER_EMAIL: 't@example.com' }
  const env = { ...process.env, NO_COLOR: '1', ...who }
  delete env.NODE_TEST_CONTEXT
  const { status, stdout, stderr } = spawnSync('node', [args[0]?.endsWith('.mjs') ? args.shift() : CLI, ...args], { cwd, encoding: 'utf8', env })
  return { code: status, out: stdout + stderr }
}
const read = (root, name) => readFileSync(join(root, name), 'utf8')
const PACKAGE = (extra = {}) => JSON.stringify({ name: 'x', type: 'module', scripts: { test: 'node test/all.mjs', ...extra } })
const PROJECT = { ...SAMPLE, 'package.json': PACKAGE() }

test('init installs a working factory into an existing project', (t) => {
  const root = makeRepo(t, { ...PROJECT, 'AGENTS.md': '# House rules\nBe kind.\n' })
  const { code, out } = mill(root, 'init')
  assert.equal(code, 0, out)
  assert.deepEqual(JSON.parse(read(root, '.factory/factory.json')).gates, [{ name: 'test', run: 'npm run test' }])
  assert.match(read(root, 'AGENTS.md'), /^# House rules\nBe kind\.\n[\s\S]*mill\.mjs check/)
  assert.equal(existsSync(join(root, 'CLAUDE.md')), false)
  assert.equal(mill(root, join(root, '.factory/mill.mjs'), 'check').code, 3)
})

test('running init again keeps your settings and repeats nothing', (t) => {
  const root = makeRepo(t, PROJECT)
  mill(root, 'init')
  const mine = read(root, '.factory/factory.json').replace('"claude"', '"codex"')
  write(root, { '.factory/factory.json': mine })
  const agents = read(root, 'AGENTS.md')
  mill(root, 'init')
  assert.equal(read(root, '.factory/factory.json'), mine)
  assert.equal(read(root, 'AGENTS.md'), agents)
})

test('a CLAUDE.md that does not import AGENTS.md gets the note too', (t) => {
  const plain = makeRepo(t, { ...PROJECT, 'CLAUDE.md': '# Mine\n' })
  mill(plain, 'init')
  assert.match(read(plain, 'CLAUDE.md'), /^# Mine\n[\s\S]*mill\.mjs check/)
  const imports = makeRepo(t, { ...PROJECT, 'CLAUDE.md': '@AGENTS.md\n' })
  mill(imports, 'init')
  assert.equal(read(imports, 'CLAUDE.md'), '@AGENTS.md\n')
})

test('--dry-run shows the plan and writes nothing', (t) => {
  const root = makeRepo(t, PROJECT)
  const { code, out } = mill(root, 'init', '--dry-run')
  assert.equal(code, 0)
  assert.match(out, /npm run test/)
  assert.equal(sh(root, 'git', 'status', '--porcelain'), '')
})

test('existing lint problems become a ratchet; failing tests do not', (t) => {
  const root = makeRepo(t, { ...PROJECT, 'package.json': PACKAGE({ lint: "printf 'a.js:1:1 x\\nb.js:2:2 y\\n'; exit 1", test: 'exit 1' }) })
  const { out } = mill(root, 'init')
  const { gates } = JSON.parse(read(root, '.factory/factory.json'))
  assert.deepEqual(gates.map((g) => [g.name, g.ratchet]), [['lint', 2], ['test', undefined]])
  assert.match(out, /test.*failing/i)
})

test('when no tests are found it asks for the command and installs nothing', (t) => {
  const root = makeRepo(t, { 'a.txt': 'x' })
  const { code, out } = mill(root, 'init')
  assert.equal(code, 2)
  assert.match(out, /--test/)
  assert.equal(existsSync(join(root, '.factory')), false)
  assert.equal(mill(root, 'init', '--test', 'true').code, 0)
  assert.equal(JSON.parse(read(root, '.factory/factory.json')).gates[0].run, 'true')
})

test('the workflow judges with the target branch rules and never overwrites yours', (t) => {
  const root = makeRepo(t, PROJECT)
  mill(root, 'init', '--ci')
  const workflow = read(root, '.github/workflows/factory.yml')
  assert.match(workflow, /origin\/\$BASE/)
  assert.match(workflow, /contents: read/)
  for (const [, ref] of workflow.matchAll(/uses: \S+@(\S+)/g)) assert.match(ref, /^[0-9a-f]{40}$/)
  write(root, { '.github/workflows/factory.yml': 'mine' })
  mill(root, 'init', '--ci')
  assert.equal(read(root, '.github/workflows/factory.yml'), 'mine')
})

test('the workflow installs browsers before judging, when the tests drive one', (t) => {
  const pkg = JSON.stringify({ ...JSON.parse(PACKAGE()), devDependencies: { playwright: '1' } })
  const root = makeRepo(t, { ...PROJECT, 'package.json': pkg })
  mill(root, 'init', '--ci')
  const workflow = read(root, '.github/workflows/factory.yml')
  const browsers = workflow.indexOf('      - run: npm install && npx playwright install --with-deps\n')
  assert.ok(browsers > workflow.indexOf('actions/setup-node'))
  assert.ok(browsers < workflow.indexOf('name: Check the change'))
})

test('the workflow script really ignores loosened rules in a pull request', (t) => {
  const root = makeRepo(t, PROJECT)
  mill(root, 'init', '--ci')
  commitAll(root, 'factory')
  sh(root, 'git', 'update-ref', 'refs/remotes/origin/main', 'main')
  sh(root, 'git', 'checkout', '-q', '-b', 'sneaky')
  write(root, { 'src/age.mjs': AGE.replace('>= 18', '>= 21'), '.factory/factory.json': '{"gates":[{"name":"test","run":"true"}]}', '.factory/mill.mjs': 'process.exit(0)' })
  commitAll(root, 'sneaky')
  const script = read(root, '.github/workflows/factory.yml').split(/^ +run: \|\n/m).at(-1).replace(/^ {10}/gm, '')
  const env = { ...process.env, BASE: 'main', RUNNER_TEMP: tempDir(t), GITHUB_STEP_SUMMARY: join(tempDir(t), 'summary.md') }
  delete env.NODE_TEST_CONTEXT
  const { status, stdout, stderr } = spawnSync('bash', ['-e', '-c', script], { cwd: root, encoding: 'utf8', env })
  assert.equal(status, 1, stdout + stderr)
  assert.match(readFileSync(env.GITHUB_STEP_SUMMARY, 'utf8'), /STOP/)
})

test('prove, task and status work together', (t) => {
  const root = makeRepo(t, PROJECT)
  mill(root, 'init')
  const proved = mill(root, 'prove')
  assert.equal(proved.code, 0, proved.out)
  assert.match(proved.out, /open\s+src/)
  assert.match(proved.out, /guarded\s+lib/)
  assert.match(proved.out, /lib\/loose\.mjs:\d/)
  assert.match(proved.out, /[Cc]ommit \.factory\/proof\.json/)
  assert.equal(mill(root, 'task', 'from-proof').code, 0)
  assert.equal(existsSync(join(root, '.factory/tasks/prove-lib-loose-mjs.md')), true)
  assert.equal(mill(root, 'task', 'add', 'Add a coupon field').code, 0)
  const status = mill(root, 'status').out
  assert.match(status, /prove-lib-loose-mjs\s+todo/)
  assert.match(status, /add-a-coupon-field\s+todo/)
})

test('updating the section in AGENTS.md leaves every other character alone', (t) => {
  const root = makeRepo(t, { ...PROJECT, 'AGENTS.md': '# Ours\n\nKeep this.\n' })
  mill(root, 'init')
  const fresh = read(root, 'AGENTS.md')
  assert.ok(fresh.startsWith('# Ours\n\nKeep this.\n'))
  write(root, { 'AGENTS.md': fresh.replace('## Factory checks', '## An older version') + '\nAnd this.\n' })
  mill(root, 'init')
  assert.equal(read(root, 'AGENTS.md'), fresh + '\nAnd this.\n')
})

test('only workspaces get a fresh install for every scratch copy', (t) => {
  const settings = (extra) => {
    const pkg = JSON.stringify({ ...JSON.parse(PACKAGE()), dependencies: { a: '1' }, ...extra })
    const root = makeRepo(t, { ...PROJECT, 'package.json': pkg })
    mill(root, 'init')
    return JSON.parse(read(root, '.factory/factory.json'))
  }
  assert.equal('prove' in settings({}), false)
  assert.deepEqual(settings({ workspaces: ['packages/*'] }).prove, { deps: 'install' })
})

test('proving one path keeps what is known about the others', (t) => {
  const root = makeRepo(t, PROJECT)
  mill(root, 'init')
  mill(root, 'prove', '--per-file', '1')
  mill(root, 'prove', './src/', '--per-file', '1')
  assert.deepEqual(Object.keys(JSON.parse(read(root, '.factory/proof.json')).files).sort(), ['lib/loose.mjs', 'src/age.mjs'])
  assert.match(mill(root, 'prove', '.', '--per-file', '1').out, /src\/age\.mjs .*caught\n[\s\S]*Nothing changed since/)
})

for (const stack of ['node', 'python']) {
  test(`new ${stack} project starts with its code already proven`, (t) => {
    const parent = tempDir(t)
    const { code, out } = mill(parent, 'new', 'app', '--stack', stack)
    assert.equal(code, 0, out)
    const root = join(parent, 'app')
    assert.equal(sh(root, 'git', 'status', '--porcelain'), '')
    const proof = JSON.parse(read(root, '.factory/proof.json'))
    assert.match(out, /app is ready\.\n\n    cd app\n    node \.factory\/mill\.mjs task add/)
    assert.match(read(root, 'README.md'), /^# app\n/)
    for (const entry of Object.values(proof.files)) assert.deepEqual([entry.planted >= 5, entry.escaped], [true, []])
  })
}

test('new names the project after its folder, in a form npm accepts', (t) => {
  const parent = tempDir(t)
  assert.equal(mill(parent, 'new', join('apps', 'My Shop!')).code, 0)
  assert.equal(JSON.parse(read(parent, 'apps/My Shop!/package.json')).name, 'my-shop')
})

test('new refuses a folder that has something in it', (t) => {
  const parent = tempDir(t)
  write(parent, { 'app/keep.txt': 'x' })
  assert.notEqual(mill(parent, 'new', 'app').code, 0)
  assert.equal(read(parent, 'app/keep.txt'), 'x')
})

test('check exits 0, 1 or 3 and can print json', (t) => {
  const root = makeRepo(t, PROJECT)
  mill(root, 'init')
  commitAll(root, 'factory')
  assert.equal(mill(root, 'check').code, 0)
  write(root, { 'lib/loose.mjs': SAMPLE['lib/loose.mjs'] + 'export const big = (n) => n > 9\n' })
  const review = mill(root, 'check', '--json')
  assert.equal(review.code, 3)
  assert.equal(JSON.parse(review.out).verdict, 'REVIEW')
  write(root, { 'src/age.mjs': AGE.replace('>= 18', '>= 21') })
  assert.equal(mill(root, 'check').code, 1)
})

test('mistakes on the command line are explained, not ignored', (t) => {
  const root = makeRepo(t, PROJECT)
  assert.deepEqual([mill(root, 'frobnicate').code, mill(root, 'check', '--bsae', 'x').code], [2, 2])
  assert.match(mill(root, 'check').out, /provenmill init/)
  const help = mill(root, '--help')
  assert.equal(help.code, 0)
  for (const command of ['init', 'new', 'prove', 'check', 'task', 'run', 'status']) assert.match(help.out, new RegExp(`\\b${command}\\b`))
})

test('the version is the same everywhere', () => {
  const { version } = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
  assert.equal(mill('.', '--version').out.trim(), version)
})

test('uses a quicker way to judge bugs only where it works', (t) => {
  const runner = (exit) => `#!/usr/bin/env node\nif (process.argv[2] === 'related') process.exit(${exit})\n`
  for (const [exit, expected] of [[0, 'npx vitest related --run --bail=1 --passWithNoTests {file}'], [1, undefined]]) {
    const root = makeRepo(t, {
      'package.json': JSON.stringify({ scripts: { test: 'vitest run' }, devDependencies: { vitest: '5' } }),
      'src/a.mjs': 'export const f = (a, b) => a < b\n', '.gitignore': 'node_modules/\n', 'node_modules/.bin/vitest': runner(exit),
    })
    chmodSync(join(root, 'node_modules/.bin/vitest'), 0o755)
    assert.equal(mill(root, 'init').code, 0)
    assert.equal(JSON.parse(read(root, '.factory/factory.json')).prove?.run, expected)
  }
})

test('pytest judges bugs with the same suite, stopping at the first failure', (t) => {
  const root = makeRepo(t, { 'pyproject.toml': '[tool.pytest.ini_options]\n', 'app.py': 'def f(a, b):\n    return a < b\n' })
  mill(root, 'init')
  assert.equal(JSON.parse(read(root, '.factory/factory.json')).prove.run, 'python3 -m pytest -q -x')
})

test('init lists everything it wrote', (t) => {
  assert.match(mill(makeRepo(t, PROJECT), 'init', '--ci').out, /Wrote: \.factory\/, AGENTS\.md, \.github\/workflows\/factory\.yml\n/)
})
