# Configuration

All settings live in `.factory/factory.json`. Everything except `gates` is optional.

| Setting | Default | What it does |
|---|---|---|
| `gates` | | Commands that must succeed. Names starting with `test` also judge planted bugs. |
| `gates[].ratchet` | | Problems this gate already reports. Fewer is fine, more stops the line. |
| `setup` | | Installs dependencies in a fresh copy, for example `npm ci`. |
| `agent` | `claude` | `claude`, `codex`, or any command that reads a prompt on stdin. |
| `base` | detected | The branch work starts from and is compared with. |
| `closed` | auth, billing, payments, permissions, security, crypto, migrations, Terraform | Paths where a person makes the changes. |
| `rules` | | Your own patterns to refuse. See below. |
| `limits.usd` | 5 | Most one task may spend. Needs an agent that reports cost; Claude does, Codex does not. |
| `limits.minutes` | 30 | Most agent time for one task. |
| `limits.attempts` | 3 | Tries before it gives up. |
| `limits.openBranches` | 3 | Finished branches waiting for review before `run` refuses to start more. |
| `limits.files`, `limits.lines` | 25, 500 | A bigger change goes to review. |
| `limits.gateMinutes` | 15 | A gate still running after this has failed. |
| `prove.open` | 0.8 | Share of planted bugs that must be caught for a file to open. |
| `prove.perFile` | 6 | How many to plant in each file as a first look. |
| `prove.confirm` | 18 | How many a file that looks good must hold up over before it opens. If its code has room for fewer, all of them. |
| `prove.perChange` | 8 | How many to plant in each change. |
| `prove.minutes` | 10 | Time limit for planting. Run `prove` again and it carries on where it stopped. |
| `prove.jobs` | 1 | Copies to test at the same time. |
| `prove.run` | found by `init` for Vitest, Jest and pytest | A faster way to judge planted bugs than the test gates. `{file}` becomes the file with the bug. |
| `prove.deps` | `link` | `link` shares your installed dependencies with the scratch copy. `install` runs `setup` there. |

`.factory/`, `.github/workflows/`, `.claude/`, `AGENTS.md` and `CLAUDE.md` are always closed, because they steer or judge every other change.

## My tests are slow

Each planted bug costs one test run, so run only the tests that matter for the file with the bug. For Vitest and Jest, `init` sets this up if it works in your project:

```json
"prove": { "run": "npx vitest related --run --bail=1 --passWithNoTests {file}" }
```

For another runner, write your own. Use whatever option makes it succeed when it finds no tests, or every bug in an untested file would look caught.

Picking tests this way can overlook some, such as a test that starts your program instead of importing it. So the first bug that gets past the picked tests in a file is tried on the whole suite too. If the suite notices it, the whole suite judges that file from then on.

You also don't have to measure everything:

- `prove src/orders` looks at one folder, and `prove src/orders/export.js` at one file.
- `prove` starts with the files you change most and skips what has not changed since last time. When time runs out, run it again to carry on.
- `check` measures the files in a change by itself, so you can skip `prove` and let the scores build up as you work.
- `prove --jobs 4` tests four copies at once. Use it only if your tests don't share a port or a database.

## Turn a review comment into a rule

When you write the same comment twice, write a rule instead. The message goes straight to the agent, so say what to do:

```json
"rules": [{
  "name": "no-raw-sql",
  "files": "src/**/*.ts",
  "pattern": "\\.query\\(`",
  "message": "Use the query builder in src/db. Raw SQL has caused injection bugs here.",
  "bad": "db.query(`select 1`)",
  "good": "db.select(users)"
}]
```

`bad` and `good` are required. A rule that misses its own bad example, or flags its good one, is refused. Rules look only at added lines, so old code never blocks new work.

## Tasks

A task is a markdown file in `.factory/tasks/`. The header is optional:

````markdown
---
title: Export orders as CSV
allow: src/orders/**, test/**
---
Finance needs last month's orders in a spreadsheet.

## Acceptance
- An order with a comma in the customer name stays in one column.

## Holdout
```sh
node scripts/check-export.mjs
```
````

`allow` limits what the agent may touch. Naming a closed path there opens it for this task, and the result still goes to review. `## Holdout` is removed before the agent sees the task. It is hidden, not locked away: the agent runs on your machine, so don't treat it as a secret.

Task files, reports and the run history stay on your machine and out of git. For shared work, keep using your issue tracker and copy an issue over with `task import 42`. The agent gets that copy, so a later edit to the issue cannot reach it.

## What `proof.json` holds

One entry per file: how many bugs were planted and caught, which got through, and the exact version of the file that was measured. When the file changes, its score stops counting until it is measured again, so an old score can never vouch for new code. Commit it, so that CI and your team can skip the files that are already proven.

## Every planted bug escaped

Either nothing there is tested, or your tests load the code from somewhere other than the scratch copy, such as an installed package. In that case use `"prove": { "deps": "install" }` together with a `setup` command. `init` does this for JavaScript workspaces already.

## Other CI systems

`init` writes a GitHub Actions workflow. Elsewhere, fetch the full history and run:

```sh
node .factory/mill.mjs check --ci --base origin/main
```

Exit code 1 means STOP. To stop a change from loosening its own rules, check out the target branch in a second folder and run that copy with `--rules <folder>/.factory`, as the workflow does.

## What has been tested

As of version 0.2.0:

| | State |
|---|---|
| Node and Python projects | Tested from start to finish on small projects, by the test suite |
| A real Node project | Run on one of about 1,400 lines, whose tests drive a browser and take about 30 seconds. `init` took half a minute. Measuring one file with 18 bugs took 13 minutes, so expect `prove` to need several rounds on a project like that |
| Go, Rust, Java, Ruby, PHP, Elixir | Commands are detected and bugs can be planted, but nobody has run it on a real project yet |
| Kotlin, C#, Swift, Scala, Dart, C, C++ | Bugs can be planted. Name the test command yourself with `init --test` |
| Claude Code | Four real test-writing tasks, with Claude Haiku, at $0.03 to $0.05 each. Three passed, one went to review |
| Vitest and Jest | The quicker commands `init` sets up, on a small project each |
| Codex | Options checked against Codex 0.179, but no real task run yet |
| Large or old codebases | Not tried yet |
| GitHub Actions workflow | Runs on GitHub for this repository's own pull requests. Its script is also tested against a pull request that tampers with the rules |
| Linux | Tested on Node 20, 22 and 26 |
| macOS | The test suite passed on Node 20 and 24 for version 0.1.0. Not run yet for 0.2.0 |
| Windows | Not run yet, and some commands assume a Unix shell. Use WSL |

If you try one of the untested ones, a report is very welcome, good or bad.
