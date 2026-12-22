# Security

Please report problems privately through **Security → Report a vulnerability** on GitHub, not in a public issue.

We especially want to hear about a way to make `check` report PASS for a change that should not pass, including a pull request that influences its own checks in CI.

## What to expect from it

- `run` starts a coding agent as your user. Its copy of the repository is a separate folder, not a sandbox: the agent can read what you can read. Use a container or a virtual machine for work you don't trust.
- `check`, `prove` and `run` execute your project's own commands. On a pull request from a stranger, that means running a stranger's code, as any CI test job does. The workflow gives it a read-only token and no secrets.
- `GH_TOKEN`, `GITHUB_TOKEN`, `NPM_TOKEN` and `NODE_AUTH_TOKEN` are removed from the environment of gates and agents. Other variables are passed through.
- The secret check knows a handful of common key formats. Use a dedicated scanner as well.
- Text in an issue can try to instruct an agent. `task import` makes a copy for you to read first, and turns any holdout commands in it into plain text.
