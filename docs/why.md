# Why it works this way

Research done in December 2026. Most writing on this subject is opinion or comes from someone with a product to sell, so each claim says where it comes from.

## What a software factory is

One agent in a chat window is not a factory. A factory is what surrounds the agents: a queue of work, a clean place to do it, checks that decide what is acceptable, and a person at the points where judgment matters. The term goes back to 1968. The current meaning took hold in 2025 and 2026.

People describe a range from *dark*, where nobody reads the code, to *lit*, where people still make the decisions that matter. [Addy Osmani](https://addyosmani.com/blog/software-factories/) argues for deciding which kind you want one loop at a time. provenmill makes that decision per folder, from evidence.

## Where the idea comes from

Factories test their own inspection. They send a part down the line that was made wrong on purpose, known as a [red rabbit](https://www.leanmanufacture.net/article/what-is-a-red-rabbit-in-manufacturing/), and see whether it gets caught. Software has done the same for decades under the name mutation testing. provenmill's part is what it does with the answer: the catch rate decides where agents may work unreviewed, and each miss becomes a task.

## What makes one productive

**The environment, more than the model.** OpenAI reports about 1,500 merged pull requests in five months from a team that began with three engineers, and [puts early slowness down to an underspecified environment](https://openai.com/index/harness-engineering/). Its estimate of a tenth of the usual time is exactly that, an estimate. What it describes building: short instructions that point to deeper documents, custom lint rules whose messages tell the agent how to fix the problem, and a separate running app for each change.

**Checking, more than writing.** Osmani: "Verification, not generation, is the real constraint on a factory." Studies point the same way:

- Microsoft engineers who took up command-line agents [merged about 24% more pull requests](https://arxiv.org/abs/2607.01418) than they otherwise would have. The study did not measure quality.
- A working paper on more than 600 companies found that time from review to merge grew by about half, while finished Jira issues barely moved. We read this only [in summary](https://www.vincirufus.com/en/posts/state-of-software-factories/).
- In open-source projects that adopted agents, those with no committed AI instructions saw code complexity [rise about twice as much](https://arxiv.org/abs/2608.25241) (53% against 27%). The authors are clear that this is a correlation, and that it does not show which files help.

## What goes wrong, and what we did about it

These come from public incident reports and write-ups about running coding agents unattended.

| What happens | What provenmill does |
|---|---|
| Agents pass the tests without solving the problem | Plants bugs in each change; hides holdout checks |
| A checking step silently never runs, or accepts any crash as proof that a test works | Swaps like for like, so the code still parses; tests a clean copy before and after; a missing command is never a pass |
| One run spends a fortune and still fails, or a misspelled budget setting is ignored | Limits on money, time and attempts; stops on a repeated failure; unknown settings are errors |
| An agent writes to files it was never given | Compares the actual changes with what the task allows |
| Tasks stay "claimed" forever after a crash | Works out the state from git each time, so there is no claim to go stale |
| Agents copy the bad patterns they find in the code | Rules that stop a pattern as it is added, and carry the fix |
| Finished work piles up faster than people can review it | Refuses to start more until some is reviewed |

## Choices you might question

**Why not have a second AI review the change?** It costs money each time, and its answer is an opinion. Planting a bug gives a fact. If you like AI review, run it on the pull request as well.

**Why text swaps and not a proper parser for each language?** One implementation covers sixteen languages with nothing to install. The price is that it plants a narrower range of bugs than a dedicated mutation testing tool for one language. If you already use one, keep it.

**Why start with tests?** Osmani's advice for older codebases is to [begin with work that carries no risk](https://addyosmani.com/blog/brownfield-agentic-engineering/), such as writing down current behaviour in tests before changing anything. `task from-proof` produces exactly that kind of work, and doing it is what opens the next area.

**Why is the checker copied into the repository?** So that CI and agents never download it, and so that a pull request which edits the checker shows up as doing that.
