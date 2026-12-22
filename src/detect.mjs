// Works out how a project already installs, lints, type-checks and tests itself.
// It only reports what the project shows evidence of. A wrong guess here would
// become a gate that means nothing, so "nothing found" is a valid answer.
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'

const SKIP_DIRS = new Set(['node_modules', 'vendor', 'dist', 'build', 'target', 'docs', 'examples', 'venv'])

export function detect(root) {
  const here = detectDir(root)
  if (here.gates.some((g) => g.name === 'test')) return here

  const found = { stacks: [...here.stacks], gates: [...here.gates], quick: null, setups: here.setup ? [here.setup] : [], browsers: [...here.browsers], workspaces: here.workspaces }
  const dirs = readdirSync(root, { withFileTypes: true })
    .filter((d) => d.isDirectory() && !d.name.startsWith('.') && !SKIP_DIRS.has(d.name)).map((d) => d.name).sort()
  for (const dir of dirs) {
    const sub = detectDir(join(root, dir))
    if (!sub.gates.some((g) => g.name === 'test')) continue
    found.stacks.push(...sub.stacks)
    found.gates.push(...sub.gates.map((g) => ({ name: `${g.name}:${dir}`, run: `cd ${dir} && ${g.run}` })))
    if (sub.setup) found.setups.push(`cd ${dir} && ${sub.setup}`)
    found.browsers.push(...sub.browsers.map((b) => `cd ${dir} && ${b}`))
    found.workspaces ||= sub.workspaces
  }
  const { setups, ...rest } = found
  return { ...rest, stacks: [...new Set(rest.stacks)], setup: setups.length > 1 ? setups.map((s) => `(${s})`).join(' && ') : setups[0] ?? null }
}

function detectDir(dir) {
  const has = (...names) => names.some((n) => existsSync(join(dir, n)))
  const read = (name) => (has(name) ? readFileSync(join(dir, name), 'utf8') : '')
  const result = { stacks: [], gates: [], quick: null, setup: null, browsers: [], workspaces: false }
  for (const [stack, look] of Object.entries(STACKS)) {
    const found = look({ dir, has, read })
    if (!found) continue
    result.stacks.push(stack)
    for (const [name, run] of Object.entries(found.gates))
      if (run && !result.gates.some((g) => g.name === name)) {
        result.gates.push({ name, run })
        if (name === 'test') result.quick = found.quick ?? null
      }
    result.setup ??= found.setup ?? null
    if (found.browsers) result.browsers.push(found.browsers)
    result.workspaces ||= Boolean(found.workspaces)
  }
  if (!result.gates.length) {
    const makefile = read('Makefile')
    for (const name of ['lint', 'test'])
      if (new RegExp(`^${name}\\s*:(?!=)`, 'm').test(makefile)) result.gates.push({ name, run: `make ${name}` })
  }
  return result
}

// Judging a planted bug takes one test run, so a run of only the tests that import
// the changed file saves the most time. A script with anything unknown in it is
// left alone.
function related(script = '', exec) {
  const [, env, runner, config] = /^((?:\w+=\S+ )*)(vitest run|vitest|jest)((?: (?:-c|--config)[ =]\S+)?)$/.exec(script.trim()) ?? []
  if (runner?.startsWith('vitest')) return `${env}${exec} vitest related${config} --run --bail=1 --passWithNoTests {file}`
  if (runner === 'jest') return `${env}${exec} jest${config} --bail --passWithNoTests --findRelatedTests {file}`
  return null
}

const STACKS = {
  node({ has, read }) {
    if (!has('package.json')) return null
    let pkg
    try { pkg = JSON.parse(read('package.json')) } catch { return null }
    const deps = { ...pkg.dependencies, ...pkg.devDependencies }
    const scripts = pkg.scripts ?? {}
    const manager = has('pnpm-lock.yaml') ? 'pnpm' : has('yarn.lock') ? 'yarn' : has('bun.lock', 'bun.lockb') ? 'bun' : /^(pnpm|yarn|bun)@/.exec(pkg.packageManager ?? '')?.[1] ?? 'npm'
    const script = (...names) => {
      const name = names.find((n) => scripts[n] && !/no test specified/.test(scripts[n]))
      return name && `${manager} run ${name}`
    }
    const exec = { pnpm: 'pnpm exec', yarn: 'yarn', bun: 'bunx', npm: 'npx' }[manager]
    const install = { pnpm: 'pnpm install --frozen-lockfile', yarn: 'yarn install --immutable', bun: 'bun install --frozen-lockfile', npm: has('package-lock.json') ? 'npm ci' : 'npm install' }[manager]
    return {
      gates: {
        types: script('typecheck', 'type-check', 'check-types', 'types', 'tsc') ?? (has('tsconfig.json') && deps.typescript ? 'npx tsc --noEmit' : null),
        lint: script('lint'),
        test: script('test'),
      },
      quick: related(scripts.test, exec),
      setup: Object.keys(deps).length || has('package-lock.json') || manager !== 'npm' ? install : null,
      // A CI machine starts without browsers. Dependencies go in first, so that
      // the browsers match the Playwright version the project locked.
      browsers: deps.playwright || deps['@playwright/test'] ? `${install} && ${exec} playwright install --with-deps` : null,
      workspaces: Boolean(pkg.workspaces) || has('pnpm-workspace.yaml'),
    }
  },

  python({ dir, has, read }) {
    if (!has('pyproject.toml', 'setup.py', 'setup.cfg', 'requirements.txt', 'uv.lock')) return null
    const uv = has('uv.lock')
    const text = ['pyproject.toml', 'setup.cfg', 'tox.ini', 'requirements.txt', 'requirements-dev.txt', 'dev-requirements.txt'].map(read).join('\n')
    const python = has('.venv/bin/python') ? '.venv/bin/python' : 'python3'
    const tool = (command) => (uv ? `uv run ${command}` : `${python} -m ${command}`)
    const testDir = ['tests', 'test'].find((d) => has(d) && readdirSync(join(dir, d)).some((f) => /^test.*\.py$/.test(f)))
    const pytest = /\bpytest\b/.test(text) || has('pytest.ini', 'conftest.py', 'tests/conftest.py')
    const unittest = testDir && `${uv ? 'uv run python' : python} -m unittest discover -s ${testDir}${has(`${testDir}/__init__.py`) ? ' -t .' : ''}`
    return {
      gates: {
        types: /\[(tool\.)?mypy\]/.test(text) || has('mypy.ini') ? tool('mypy .') : null,
        lint: /\bruff\b/.test(text) || has('ruff.toml', '.ruff.toml') ? tool('ruff check .') : null,
        test: pytest ? tool('pytest -q') : unittest,
      },
      quick: pytest ? tool('pytest -q -x') : null, // one failure is enough to catch a bug
      setup: uv ? 'uv sync' : null,
    }
  },

  go: ({ has }) => has('go.mod') && { gates: { lint: 'go vet ./...', test: 'go test ./...' } },
  rust: ({ has }) => has('Cargo.toml') && { gates: { test: 'cargo test' } },
  java({ has }) {
    if (has('pom.xml')) return { gates: { test: `${has('mvnw') ? './mvnw' : 'mvn'} -q -B test` } }
    return has('build.gradle', 'build.gradle.kts') && { gates: { test: `${has('gradlew') ? './gradlew' : 'gradle'} test` } }
  },
  ruby: ({ has }) => has('Gemfile') && { gates: { test: has('spec') ? 'bundle exec rspec' : has('Rakefile') ? 'bundle exec rake test' : null }, setup: 'bundle install' },
  php: ({ has }) => has('composer.json') && { gates: { test: has('phpunit.xml', 'phpunit.xml.dist') ? 'vendor/bin/phpunit' : null }, setup: 'composer install' },
  elixir: ({ has }) => has('mix.exs') && { gates: { test: 'mix test' }, setup: 'mix deps.get' },
}
