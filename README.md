<div align="center">

<img src="docs/assets/mark.svg" width="88" height="88" alt="">

# provenmill

**Prove that your tests catch bugs. Then let coding agents work.**

[![CI](https://github.com/hamzarehmandeveloper/provenmill/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/hamzarehmandeveloper/provenmill/actions/workflows/ci.yml) [![License: MIT](https://img.shields.io/badge/license-MIT-12724b)](LICENSE) [![Node 20.12+](https://img.shields.io/badge/node-20.12%2B-12724b)](package.json) [![No dependencies](https://img.shields.io/badge/dependencies-0-12724b)](package.json)

[Website](https://hamzarehmandeveloper.github.io/provenmill/) · [Quick start](#quick-start) · [How it works](#how-it-works) · [Configuration](docs/configuration.md) · [Contributing](CONTRIBUTING.md)

<img src="docs/assets/demo.svg" width="760" alt="Terminal: 'prove' finds that tests for the cart catch 12 of 12 planted bugs, but tests for the coupons only 2 of 6. 'task from-proof' writes a task. 'run' lets an agent write better tests, which catch 11 of 11 bugs, and the verdict is PASS, for $0.03.">

<sub>A shop project with 100% line coverage. Real output, shortened. The agent is Claude Haiku.</sub>

</div>

provenmill is a software factory for any Git repository. It plants small bugs in your code, runs your own tests against them, and shows which files are really protected. Coding agents can then take on work there, and every change comes back with a verdict and the evidence behind it.

## Highlights

- **Evidence, not coverage.** Coverage shows which lines your tests run. provenmill shows which mistakes they notice.
- **A verdict on every change.** `PASS`, `REVIEW` or `STOP`, with reasons, for agents and people alike.
- **Your tests, your language.** It uses the test command you already have, and can plant bugs in 16 languages.
- **Your agent.** Claude Code by default, Codex, or any command that reads a prompt.
- **Firm limits.** Every task has a cap on cost, time and attempts. Sensitive paths stay closed, and nothing is ever merged for you.
- **Self-contained.** No dependencies and no service to sign up for. The checker lives in your repository, so your machine and CI run the same code.

## Quick start

You need Git and Node 20.12 or newer. Your project can be in any language.

**Add it to a project**

```sh
npx github:hamzarehmandeveloper/provenmill init
node .factory/mill.mjs prove
```

`init` finds your test, lint and type-check commands and never overwrites your files. `prove` uses no AI and costs nothing.

**Or start a new one**

```sh
npx github:hamzarehmandeveloper/provenmill new my-app    # add --stack python for Python
```

**Give an agent its first task**

```sh
node .factory/mill.mjs task from-proof    # turn weak spots into test-writing tasks
node .factory/mill.mjs run                # add --pr to open a pull request
```

## Commands

Run them with `node .factory/mill.mjs <command>`.

| Command | What it does |
|---|---|
| `prove [path]` | Plants bugs and shows which ones your tests catch, file by file |
| `check` | Judges your current change |
| `task add "<title>"` | Creates a task for you to describe |
| `task from-proof` | Creates tasks for the files with the weakest tests |
| `task import <issue>` | Copies a GitHub issue into a task |
| `run [task]` | Lets an agent do the next task, or the one you name |
| `status` | Shows which files are open, the queue, and the cost so far |

## How it works

```
 task ──► clean copy ──► agent ──► check ──► branch or pull request, with evidence
                           ▲         │
                           └─ fix ◄──┘   until it passes, stalls, or reaches a limit
```

Planting bugs sorts your files into three kinds:

| File | Meaning | What an agent may do |
|---|---|---|
| **Open** | Your tests catch at least 80% of the bugs planted in it | Work on it, and reach `PASS` |
| **Guarded** | Not proven yet | Work on it, and a person reviews |
| **Closed** | You marked it as sensitive, such as billing or login | Nothing, unless a task names it |

Every change is then checked, including by bugs planted in the change itself:

| Verdict | Meaning |
|---|---|
| **`PASS`** | All checks are green, every file it touched is open, and the bugs planted in it were caught |
| **`REVIEW`** | A person should look, and the reasons are listed |
| **`STOP`** | Something is broken, or an agent went where it was not allowed |

[How it works](docs/how-it-works.md) explains how a file is scored and what keeps the result honest.

## Continuous integration

On GitHub, `init` adds a workflow that judges every pull request. It takes its rules from the target branch, so a pull request cannot loosen the check it has to pass. For other systems, see [Other CI systems](docs/configuration.md#other-ci-systems).

## Configuration

`init` writes `.factory/factory.json` for you. Most projects need little more than this:

```json
{
  "agent": "claude",
  "gates": [
    { "name": "lint", "run": "npm run lint" },
    { "name": "test", "run": "npm test" }
  ],
  "closed": ["src/billing/**"],
  "limits": { "usd": 5, "minutes": 30 }
}
```

[Configuration](docs/configuration.md) covers every setting, custom rules, and what to do when your tests are slow.

## Limitations

- **It measures your tests, not your intent.** Whether a feature does what you wanted is still your call.
- **It is as slow as your tests.** Each planted bug costs one test run. With Vitest and Jest, the related tests go first, and often they are enough.
- **Agents are not sandboxed.** They run as you, in a separate folder. For work you don't trust, use a container.
- **It is young.** See [what has been tested](docs/configuration.md#what-has-been-tested) before you rely on it.

## Documentation

- [How it works](docs/how-it-works.md): scores, verdicts and safeguards
- [Configuration](docs/configuration.md): settings, rules, tasks and CI
- [Design](docs/why.md): the reasoning behind the choices

## Contributing

Contributions are welcome. A new language, agent or kind of planted bug is a few lines in one file. Start with [CONTRIBUTING.md](CONTRIBUTING.md), and please report security problems [in private](SECURITY.md).

## License

[MIT](LICENSE)
