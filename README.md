# provenmill

**A software factory that proves its own checks.**

Coding agents can write more code than anyone can review, so teams let automated checks decide what is safe to merge. That raises a question few setups answer: would those checks notice a bug?

provenmill finds out. It plants small bugs in your code, runs your tests, and counts how many get caught. Agents may then work on their own where bugs get caught, and nowhere else.

A mill is an old word for a factory. This one has to prove that its inspection works before it runs.

## See it

A small shop project. Three tests, all green, 100% line coverage:

```
$ node .factory/mill.mjs prove

  open     src/cart     12 of 12 caught
  guarded  src/coupons  1 of 6 caught

  13 of 18 planted bugs were caught.

  Bugs your tests let through:
    src/coupons/apply.mjs:3  0 → 1
    src/coupons/apply.mjs:4  100 → 101
    src/coupons/apply.mjs:2  < → <=
    src/coupons/apply.mjs:5  0 → 1
    src/coupons/apply.mjs:3  > → >=
```

Five of six bugs in the coupon code went unnoticed. So the factory's first job is to fix that:

```
$ node .factory/mill.mjs task from-proof
  wrote .factory/tasks/prove-src-coupons.md

$ node .factory/mill.mjs run
  ✔ test      pass  0.3s
  ✔ bugs      11 of 11 caught

  PASS  Every gate is green and nothing here needs a closer look. (1 file)

  prove-src-coupons: everything passed, after 1 attempt and 1m 20s, $0.03.
  Branch  factory/prove-src-coupons
```

That is a real run with Claude Haiku. It changed one test file and nothing else. Its report also asked a person to confirm some odd behaviour it had left alone, such as a coupon of 0 percent being treated as having no percentage at all. After the merge, `src/coupons` opened.

provenmill is held to the same rule, and does not get a free pass. All of its own tests are green, yet in the latest round they caught 17 of 24 bugs planted in `src`, short of the 80% it asks for. So that folder is marked guarded, and a person reviews every change to it. Each round's gaps get tests, and the next round plants different bugs.

## Start

You need git and Node 20.12 or newer. Your project can be in any language. There is nothing else to install and no account to make.

**In a project you already have:**

```sh
npx github:hamzarehmandeveloper/provenmill init
node .factory/mill.mjs prove
```

`init` finds your test, lint and type-check commands and runs each once. Lint and type errors you already have become a ceiling: they do not block anyone, but new ones do. It never overwrites your files, and `init --dry-run` shows the plan first.

`prove` needs no AI and costs nothing. If you stop there, you still know which parts of your code are untested in practice.

**For a new project:**

```sh
npx github:hamzarehmandeveloper/provenmill new my-app                  # Node
npx github:hamzarehmandeveloper/provenmill new my-app --stack python
```

**Then hand over work:**

```sh
node .factory/mill.mjs task add "Export orders as CSV"   # describe it in the file this makes
node .factory/mill.mjs run                               # add --pr to open a pull request
```

`run` uses Claude Code by default. For Codex, set `"agent": "codex"`. For anything else, set `agent` to a command that reads a prompt on stdin and edits files.

## How it works

```
 task ──► clean copy ──► agent ──► check ──► branch or pull request, with evidence
                           ▲         │
                           └─ fix ◄──┘   until it passes, stalls, or hits its budget
```

**Three kinds of area**, worked out by `prove`:

| | What it means | What an agent may do |
|---|---|---|
| **open** | At least 80% caught, over 18 planted bugs or as many as the code has room for | Work here; can reach PASS |
| **guarded** | Not shown yet | Work here; a person reviews |
| **closed** | You said so: auth, billing, migrations | Nothing, unless the task names the path |

**Three verdicts**, from `check`. It judges your own changes the same way it judges an agent's:

- **STOP**: a gate failed, a secret was added, or an agent left its files.
- **REVIEW**: a person should look, and the reasons are listed. For example: a guarded area, a skipped test, a change too big to review, or planted bugs that nobody noticed.
- **PASS**: the gates are green, the area is open, *and* bugs planted in this very change were caught.

An area gets 6 bugs first. If that looks good, it gets the rest, because six catches can be luck: tests that miss half of all bugs would still pass a round of six about one time in nine. Over 18 bugs that drops to less than one in 300.

provenmill never merges anything. That stays with you.

### What keeps it honest

- **A clean copy is tested before and after planting.** If the environment breaks halfway, every bug would look "caught", so the results are thrown away.
- **A missing command stops the line.** It never counts as a pass or a catch.
- **A pull request cannot loosen its own judge.** CI takes the rules and the checker from the target branch.
- **Hidden checks.** Commands under `## Holdout` in a task run at the end. The agent never sees them.
- **Hard limits.** Each task has a budget, a time limit and an attempt limit. The same failure twice ends the run.
- **The line stops when review falls behind.** With three finished branches waiting, `run` refuses to start more.

## Configure

Everything is in `.factory/factory.json`, and `init` writes it for you. Most projects never need more than this:

```json
{
  "setup": "npm ci",
  "agent": "claude",
  "gates": [
    { "name": "lint", "run": "npm run lint", "ratchet": 42 },
    { "name": "test", "run": "npm test" }
  ],
  "closed": ["src/billing/**"],
  "limits": { "usd": 5, "minutes": 30, "openBranches": 3 }
}
```

A misspelled setting is an error, not something quietly ignored. [Every setting](docs/configuration.md) is one page, including how to turn a repeated review comment into a rule and how to speed up a slow test suite.

## Know the limits

- **A caught bug proves the tests are awake, not that the feature is right.** Whether a change does what you wanted is still your call.
- **Some planted bugs are harmless**, so 100% is not the goal. That is why 80% opens an area. Large numbers standing alone, such as `timeout: 30000`, are not held against an area at all, but a change that edits one is still checked.
- **A separate folder is not a sandbox.** Agents run as you, with your access. For work you don't trust, run the factory in a container or a virtual machine.
- **Slow tests make it slow.** Every planted bug is one test run. `prove.run` lets you use a faster command.
- **It is new.** See [what has been tested](docs/configuration.md#what-has-been-tested) before relying on it.

## Design

The reasoning behind these choices is in [docs/why.md](docs/why.md).

## Contribute

Languages, agents and new kinds of planted bugs are each a few lines in one file. See [CONTRIBUTING.md](CONTRIBUTING.md). MIT licensed.
