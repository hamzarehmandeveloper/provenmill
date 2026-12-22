# Contributing

```sh
git clone https://github.com/hamzarehmandeveloper/provenmill && cd provenmill
npm test
```

There are no dependencies and no build step, and it should stay that way. The code is copied into other people's repositories, so every line is one somebody else has to trust.

## Where things are

| To change | Edit |
|---|---|
| Which commands a project type uses | `STACKS` in `src/detect.mjs` |
| Support for another coding agent | `PRESETS` in `src/agent.mjs` |
| Another language, or another kind of planted bug | `LANGUAGES` and `SWAPS` in `src/bugs.mjs` |
| Checks on the change itself | `src/guards.mjs` |
| The verdict | `src/check.mjs` |
| The agent loop, budgets and queue | `src/run.mjs` |
| A starter project | `templates/<name>/` |

## Two rules

1. **Start with a failing test.** This project judges other people's tests, so its own have to hold up. A pull request here goes through `node .factory/mill.mjs check` like any other.
2. **A planted bug must still parse.** Swap one token for another of the same kind, or leave out a whole call. If the program stops compiling, the compiler caught it, and that says nothing about the tests.

## Especially useful

- A run on a real project in a language that [has not been tested yet](docs/configuration.md#what-has-been-tested). A report with the output is worth as much as code.
- A bug that `prove` should plant and doesn't.
- A case where `check` said PASS and shouldn't have. Please open an issue even if you have no fix.
