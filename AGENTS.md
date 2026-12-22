# provenmill

A command-line tool with no dependencies and no build step. `CONTRIBUTING.md` says which file does what.

- Write the failing test first, and watch it fail.
- The code in `src/` is copied into other people's repositories. Prefer less of it.
- User-facing text is plain English: say what happened and what to do next.

<!-- provenmill:start -->
## Factory checks

This repository plants small bugs in changed code and checks that a test fails for each one.

- Before you call work finished, run `node .factory/mill.mjs check` and act on what it lists. STOP means something is broken. REVIEW means a person has to decide.
- Give new logic a test that would fail if the logic were wrong: both sides of each condition, and its exact boundary.
- Do not skip, weaken or delete a test to get to green, and do not edit `.factory/`. Ask instead.
- `node .factory/mill.mjs status` lists which areas are open to agents, guarded or closed.
<!-- provenmill:end -->
