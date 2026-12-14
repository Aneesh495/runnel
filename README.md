# Runnel

Runnel reconstructs why a job in a completed or interrupted workflow could
not start, using the dependency graph and the observations you actually have.
It is meant for inspecting a saved run locally, without rerunning anything,
using credentials, or sending workflow data anywhere.

The core validates a dependency graph and can classify a single gate against
its immediate prerequisites. It distinguishes a job with no recorded status from a skipped job, and keeps
both the known blockers and the prerequisites still waiting on evidence.

```sh
npm ci --ignore-scripts
npm test
npm run demo
```

Use Node.js 24. The ReScript compiler is pinned in the lockfile. The test cases
call the compiled core rather than reimplementing the classifier in JavaScript.
See [graph validation](docs/graph.md) for the exact ordering and error rules.

## Scope

The current model accepts explicit all-success and all-settled gates. It is not
a workflow engine or a parser for arbitrary GitHub Actions expressions.
It does not launch jobs, infer missing observations, or claim a job was skipped
just because its prerequisites could have blocked it.
