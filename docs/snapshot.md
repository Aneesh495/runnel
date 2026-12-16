# Saved workflow snapshots

Build the CLI with `npm run build`, then run:

```sh
node bin/runnel.mjs explain examples/interrupted.json
```

In this example, `test` has failed and `scan` is still running. Both are
prerequisites for `publish`. The report says `publish` is blocked by `test`
and is also awaiting `scan`. Its recorded observation remains `unknown`.
That is why `archive` is still waiting for recorded evidence from `publish`,
even though its upstream gate is already blocked.

For a terminal, add `--text` before the snapshot path:

```sh
node bin/runnel.mjs explain --text examples/interrupted.json
```

```text
"scan": observed running; gate ready
"test": observed failure; gate ready
"publish": observed unknown; gate blocked by "test" (failure); awaiting "scan"
"archive": observed unknown; gate waiting for "publish"
```

The text form keeps the same canonical order and always separates the
recorded observation from the inferred gate. Job IDs are quoted and terminal
control characters are escaped. The default JSON is unchanged and remains the
versioned interface for scripts.

## Compare two captures

```sh
node bin/runnel.mjs compare --text examples/interrupted.json examples/recovered.json
```

The second capture records successful outcomes for `scan` and `test`, so
`publish` changes from a blocked gate to a ready one. Neither capture says
that `publish` actually ran. `archive` still has the same gate and is not
included in the comparison.

The text view labels recorded changes as `observed` and inferred changes as
`gate`. It keeps blocker and awaiting details even when the same job remains
blocked. Identical captures get a short no-change message.

Without `--text`, a comparison returns `{"version": 1, "changes": [...]}`. Each changed job
has an `id` and one or both of `observation` and `gate`, each containing a
`before` and `after` value. Gate values keep the same structure used by
`explain`, including changed blocker or awaiting lists even when the gate
state is the same. Unchanged captures produce an empty `changes` array.

The snapshots must have the same job IDs, dependencies and conditions.
Input order can differ. A changed graph exits 2 with an incompatibility
diagnostic and no partial output. Invalid input diagnostics identify
`before` or `after`. Direction comes from the argument order; the report
does not establish timestamps, causal order between recorded changes,
or legal scheduler transitions.

## Version 1 input

The UTF-8 JSON object has exactly two fields: numeric `version` (currently 1)
and `jobs` (an array). Each job has these required fields:

| Field | Value |
| --- | --- |
| `id` | Unique nonempty string |
| `needs` | Array of distinct, defined job IDs; use `[]` for no dependencies |
| `condition` | `all-succeeded` or `all-settled` |
| `observation` | `unknown`, `queued`, `running`, `success`, `failure`, `cancelled`, or `skipped` |

Unknown fields, invalid references, and cycles are rejected. Set the
observation to `unknown` explicitly when you lack evidence. Job and dependency
input order do not affect the report.

## Output and exit codes

A successful report is a JSON object with `version: 1` and a `jobs` array
in canonical prerequisite-first order. Every row contains `id`,
`observation`, and `gate`. A gate has a `state` of `ready`, `waiting`,
or `blocked`. Waiting gates list `awaiting` job IDs. Blocked gates list
`by` entries (each an `id` and `conclusion`) and any `awaiting` IDs.

The CLI exits 0 after writing the report to stdout. It exits 2 for an
unreadable or invalid snapshot, or 64 for incorrect usage; in either
case it writes a diagnostic to stderr and no report to stdout.

## Trace a job through a saved snapshot

`runnel trace SNAPSHOT.json JOB_ID` emits a separate version 1 JSON report:

- `job` contains the selected job's own observation and direct gate, exactly as
  in `explain`.
- `recordedNonSuccess` lists reachable prerequisites with recorded failures,
  cancellations, or skips. These are observations, not all direct blockers.
- `unfinished` lists reachable prerequisites with unknown, queued, or running
  observations. A missing observation does not imply a skip or failure.

Each evidence row has the ancestor ID and a shortest path from the selected
job along `needs` edges. Shared ancestors appear once. Equal-length paths
use the first canonical ID sequence, and rows in each section appear in
breadth-first order. A successful intermediate job does not erase evidence
farther upstream. A path describes graph structure, not a claim that one job
caused another's outcome. The command validates the entire graph and exits 2
without writing a report if the snapshot or selected ID is invalid.

For a terminal report, use `runnel trace --text SNAPSHOT.json JOB_ID`. The
first line gives the selected job's observation and direct gate. Separate
sections list recorded non-success and unfinished evidence, with paths shown
as quoted job IDs joined by ` -> `. The text and JSON formats use the same
validated report and preserve witness order. Nothing is reported as failed
or skipped unless the saved snapshot records it.

## Find downstream jobs

`runnel downstream SNAPSHOT.json JOB_ID` returns a version 1 object with the
selected `job` and a `descendants` array. Each descendant has its own `id`,
`observation`, and direct `gate`, plus a shortest `path` of job IDs from the
selected job to that descendant. Breadth-first order and canonical
dependency order make ties stable. A job with no descendants returns an
empty array. Like `trace`, an unknown ID or invalid graph is a data error.

Use `--text` to scan the same paths in a terminal. A structural path can
pass through jobs that succeeded or have no recorded outcome. It does not
show that a failure propagated, that a job ran, or that the path was
critical. The size of the output includes the paths themselves; a long
chain has one path per reachable job, not just one entry per edge.

## Rank direct prerequisites

Run `runnel bottlenecks SNAPSHOT.json` to find where to start investigating
without picking a job first. The terminal report is the default. Both
formats rank prerequisites independently in two groups:

- **Recorded non-success:** failed, cancelled, or skipped jobs that block
  `all-succeeded` dependents.
- **Unfinished or unknown:** running, queued, or unobserved jobs that a
  dependent is still awaiting, even if another prerequisite already blocks it.

Only dependents recorded as queued or unknown are counted. Within each group,
more affected jobs sort first, then prerequisite ID; affected IDs are listed
in lexical order. Counts reflect direct edges, and the same dependent can
appear under multiple prerequisites. A missing job observation is not evidence
of a skip. No duration, critical path, or historical reason is inferred. Use
`trace --text` to follow a named job further upstream.


For use in scripts, run `runnel bottlenecks --json SNAPSHOT.json`. The report
has `version: 1` and arrays named `recordedNonSuccess` and `unfinished`. Each
entry contains the prerequisite `id`, its observed `observation`, and the
sorted IDs in `affected`. The length of `affected` is the count in the text
report. A valid snapshot with no qualifying edges returns both arrays empty;
an invalid snapshot writes no JSON. The same format is available on recorded
Actions captures using `runnel bottlenecks-recorded-actions --json MANIFEST MAP PAGE...`.
