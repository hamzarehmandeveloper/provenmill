# How it works

## Scoring a file

provenmill plants one small bug at a time in a scratch copy of your repository, such as `>` changed to `>=` or a call left out. It then runs your tests. If they fail, the bug was caught.

Each file gets 6 bugs first. If at least 80% are caught, it gets more, up to 18 or as many as the code has room for. The file opens if at least 80% of all of them are caught.

The longer round is there because six catches can be luck. Tests that miss half of all bugs would still pass a round of six about one time in nine. Over 18 bugs that drops to less than one in 300.

Some planted bugs are harmless, so 100% is not the goal. Large numbers standing alone, such as `timeout: 30000`, are not held against a file at all, but a change that edits one is still checked.

`prove` starts with the files you change most and skips what has not changed since last time. If time runs out, run it again and it carries on.

## Judging a change

`check` treats your own changes the same way it treats an agent's:

1. It runs your gates: tests, lint and type checks.
2. It looks at the change itself for added secrets, skipped tests, broken rules, and changes too big to review.
3. It plants bugs in the lines that were added.
4. It measures every source file the change touches, unless that exact version is already proven. So you can use `check` without running `prove` first.

Lint and type errors that were there when you installed provenmill become a ceiling. They block nobody, but new ones do.

## Safeguards

- **A score is for one exact version of one file.** Change the file and the score stops counting until it is measured again.
- **A clean copy is tested before and after planting.** If the environment breaks halfway, every bug would look caught, so the results are thrown away.
- **A missing command stops the line.** It never counts as a pass or a catch.
- **A pull request cannot loosen its own check.** CI takes the rules and the checker from the target branch.
- **Hidden checks.** Commands under `## Holdout` in a task run at the end. The agent never sees them.
- **Limits.** Each task has a budget, a time limit and an attempt limit. The same failure twice ends the run.
- **Work stops when review falls behind.** With three finished branches waiting, `run` refuses to start more.
- **Nothing is merged.** That stays with you.
