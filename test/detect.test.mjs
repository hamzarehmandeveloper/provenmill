import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { tmpdir } from 'node:os'
import { detect } from '../src/detect.mjs'

function project(t, files) {
  const dir = mkdtempSync(join(tmpdir(), 'mill-detect-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  for (const [name, body] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, name)), { recursive: true })
    writeFileSync(join(dir, name), typeof body === 'string' ? body : JSON.stringify(body))
  }
  return detect(dir)
}
const gates = (found) => Object.fromEntries(found.gates.map((g) => [g.name, g.run]))

test('node: uses the scripts and the package manager the project already has', (t) => {
  const found = project(t, {
    'package.json': { scripts: { test: 'vitest run', lint: 'eslint .', typecheck: 'tsc --noEmit' } },
    'pnpm-lock.yaml': '',
  })
  assert.deepEqual(gates(found), { types: 'pnpm run typecheck', lint: 'pnpm run lint', test: 'pnpm run test' })
  assert.equal(found.setup, 'pnpm install --frozen-lockfile')
  assert.deepEqual(found.stacks, ['node'])
})

test('node: typescript without a script still gets a type gate', (t) => {
  const found = project(t, { 'package.json': { devDependencies: { typescript: '5' }, scripts: { test: 'jest' } }, 'tsconfig.json': '{}', 'package-lock.json': '{}' })
  assert.equal(gates(found).types, 'npx tsc --noEmit')
  assert.equal(found.setup, 'npm ci')
})

test("node: npm's placeholder test script is not a test", (t) => {
  const found = project(t, { 'package.json': { scripts: { test: 'echo "Error: no test specified" && exit 1' } } })
  assert.deepEqual(gates(found), {})
})

test('python: uv, pytest and ruff', (t) => {
  const found = project(t, { 'pyproject.toml': '[tool.ruff]\n[dependency-groups]\ndev=["pytest"]', 'uv.lock': '' })
  assert.deepEqual(gates(found), { lint: 'uv run ruff check .', test: 'uv run pytest -q' })
  assert.equal(found.setup, 'uv sync')
})

test('python: falls back to unittest when pytest is nowhere', (t) => {
  const found = project(t, { 'setup.py': '', 'tests/test_a.py': 'import unittest' })
  assert.equal(gates(found).test, 'python3 -m unittest discover -s tests')
  const pkg = project(t, { 'setup.py': '', 'tests/__init__.py': '', 'tests/test_a.py': 'import unittest' })
  assert.equal(gates(pkg).test, 'python3 -m unittest discover -s tests -t .')
})

test('go, rust, maven and gradle', (t) => {
  assert.equal(gates(project(t, { 'go.mod': '' })).test, 'go test ./...')
  assert.equal(gates(project(t, { 'Cargo.toml': '' })).test, 'cargo test')
  assert.equal(gates(project(t, { 'pom.xml': '' })).test, 'mvn -q -B test')
  assert.equal(gates(project(t, { 'build.gradle.kts': '', gradlew: '' })).test, './gradlew test')
})

test('a makefile test target is used when nothing else is known', (t) => {
  assert.deepEqual(gates(project(t, { Makefile: 'lint:\n\tx\ntest: build\n\ty\n' })), { lint: 'make lint', test: 'make test' })
})

test('looks one level down when the root has no tests', (t) => {
  const found = project(t, { 'api/go.mod': '', 'web/package.json': { scripts: { test: 'vitest run' } }, 'web/package-lock.json': '{}' })
  assert.deepEqual(gates(found), { 'lint:api': 'cd api && go vet ./...', 'test:api': 'cd api && go test ./...', 'test:web': 'cd web && npm run test' })
  assert.equal(found.setup, 'cd web && npm ci')
})

test('does not mistake docs, examples or hidden folders for the project', (t) => {
  const pkg = { scripts: { test: 'jest' } }
  assert.deepEqual(project(t, { 'docs/package.json': pkg, 'examples/package.json': pkg, '.cache/package.json': pkg }).gates, [])
})

test('workspaces are flagged, because linked dependencies would point at the wrong copy', (t) => {
  assert.equal(project(t, { 'package.json': { workspaces: ['packages/*'], scripts: { test: 'x' } } }).workspaces, true)
  assert.equal(project(t, { 'package.json': { scripts: { test: 'x' } } }).workspaces, false)
})

test('node: browser tests need their browsers installed, with the version the project locked', (t) => {
  const lock = { 'package-lock.json': '{}' }
  const pkg = (deps) => ({ scripts: { test: 'playwright test' }, devDependencies: deps })
  assert.deepEqual(project(t, { 'package.json': pkg({ '@playwright/test': '1' }), ...lock }).browsers, ['npm ci && npx playwright install --with-deps'])
  assert.deepEqual(project(t, { 'package.json': pkg({ playwright: '1' }), 'pnpm-lock.yaml': '' }).browsers, ['pnpm install --frozen-lockfile && pnpm exec playwright install --with-deps'])
  assert.deepEqual(project(t, { 'web/package.json': pkg({ playwright: '1' }), 'web/package-lock.json': '{}' }).browsers, ['cd web && npm ci && npx playwright install --with-deps'])
  assert.deepEqual(project(t, { 'package.json': pkg({ jest: '1' }), ...lock }).browsers, [])
})

test('an unknown project reports nothing instead of guessing', (t) => {
  assert.deepEqual(project(t, { 'notes.txt': '' }), { stacks: [], gates: [], quick: null, setup: null, browsers: [], workspaces: false })
})

test('knows how to run only the tests that matter for one file', (t) => {
  const node = (test, extra = {}) => project(t, { 'package.json': { scripts: { test }, devDependencies: { vitest: '5', jest: '30' } }, ...extra }).quick
  const vitest = 'vitest related --run --bail=1 --passWithNoTests {file}'
  assert.equal(node('vitest'), `npx ${vitest}`)
  assert.equal(node('vitest run'), `npx ${vitest}`)
  assert.equal(node('vitest run --config unit.config.ts', { 'pnpm-lock.yaml': '' }), 'pnpm exec vitest related --config unit.config.ts --run --bail=1 --passWithNoTests {file}')
  assert.equal(node('jest'), 'npx jest --bail --passWithNoTests --findRelatedTests {file}')
  assert.equal(node('NODE_OPTIONS=--experimental-vm-modules jest -c jest.unit.js'), 'NODE_OPTIONS=--experimental-vm-modules npx jest -c jest.unit.js --bail --passWithNoTests --findRelatedTests {file}')
  // Anything this does not fully understand is left alone.
  for (const script of ['jest && node check.js', 'vitest run --coverage', 'jest src/unit', 'node --test', 'npm run jest']) assert.equal(node(script), null, script)
  assert.equal(project(t, { 'web/package.json': { scripts: { test: 'vitest run' }, devDependencies: { vitest: '5' } } }).quick, null)
})

test('python: a suite that judges bugs may stop at the first failure', (t) => {
  assert.equal(project(t, { 'pyproject.toml': '[tool.pytest.ini_options]\n', 'uv.lock': '' }).quick, 'uv run pytest -q -x')
  assert.equal(project(t, { 'pyproject.toml': '', 'tests/test_a.py': '' }).quick, null)
})

test('node: the packageManager field decides when there is no lock file', (t) => {
  assert.equal(gates(project(t, { 'package.json': { packageManager: 'pnpm@10.1.0', scripts: { test: 'node t.js' } } })).test, 'pnpm run test')
})

test('python: a mypy.ini is enough for a type gate', (t) => {
  assert.equal(gates(project(t, { 'pyproject.toml': '', 'mypy.ini': '' })).types, 'python3 -m mypy .')
})
