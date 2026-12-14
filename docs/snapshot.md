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
