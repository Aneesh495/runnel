# Import saved GitHub Actions jobs

Runnel reads JSON files, not GitHub credentials or URLs. Use saved response bodies from [List jobs for a workflow run attempt](https://docs.github.com/en/rest/actions/workflow-jobs#list-jobs-for-a-workflow-run-attempt). Save every page from **one run attempt**. Capture pages together, preferably after the run stops changing. When job rows include `run_attempt`, Runnel checks that those values agree. Missing values remain allowed for redacted or older captures. Saved metadata is not independent proof of where the files came from. Don't combine pages from reruns or use a list that includes all attempts.

Run the synthetic example after `npm run build`:

```sh
node bin/runnel.mjs import-actions examples/actions/map.json \
  examples/actions/page-1.json examples/actions/page-2.json > capture.json
node bin/runnel.mjs trace --text capture.json publish
```

The trace reports a failed test and a scan still running. It does not claim either was the historical reason a job ran or didn't run.

## Start with job pages, not a prepared map

1. Save every response body from one attempt and write down the run and attempt
   numbers used in the export. Follow the response pagination links; a page
   with 100 rows does not necessarily contain the whole attempt.
2. List the numeric job IDs and captured states. This command does not need a
   map and does not contact GitHub:

   ```sh
   node bin/runnel.mjs list-actions-jobs 49079369000 1 saved-jobs.json > job-inventory.json
   ```

   Try it offline with `examples/actions/grid-logic-release-skip/jobs.json` in
   place of `saved-jobs.json`. For a multi-page capture, list all of its saved
   page files after the attempt number. The inventory keeps only the job ID,
   status, conclusion and optional display name, sorted by numeric job ID. It
   checks totals and attempt declarations before printing anything.
   `observed_attempt: null` means no row included attempt metadata; matching a
   declaration is not independent proof of provenance. Names can be repeated
   or missing; treat them as hints, and keep an inventory private if its
   names reveal anything sensitive.
3. Open the workflow **at the run's recorded commit**, not its current branch
   tip. In the [Grid Logic workflow](https://github.com/Aneesh495/grid-logic/blob/f4b3c7aec3b6fde9c31e7287e6b87c4948276cd6/.github/workflows/release.yml),
   the reviewed Linux matrix row was job `150970654792`; the release job
   `150971071655` declared `needs: build-assets` and no custom condition.
   Choose stable IDs for those jobs and write the reviewed map:

   ```json
   {
     "version": 1,
     "run_id": 49079369000,
     "jobs": [
       {"job_id": 150970654792, "id": "build-assets", "needs": [], "condition": "all-succeeded"},
       {"job_id": 150971071655, "id": "publish-release", "needs": ["build-assets"], "condition": "all-succeeded"}
     ]
   }
   ```

   Expand matrix dependencies to their actual rows. If you can't pair a row
   confidently, or you can't represent a gate with one of the two supported
   conditions, stop rather than guessing. For example, a gate that checks an
   output or event payload is not equivalent to waiting for all predecessors
   to finish.
4. Save the map as `reviewed-map.json`, using the **same** page files for both
   commands:

   ```sh
   node bin/runnel.mjs record-actions 49079369000 1 reviewed-map.json saved-jobs.json > manifest.json
   node bin/runnel.mjs trace-recorded-actions --text publish-release \
     manifest.json reviewed-map.json saved-jobs.json
   ```

   Publication is recorded as skipped; the reviewed graph separately shows its
   failed build gate. If the release row is missing, fix the capture rather
   than calling the release skipped. A short capture fails even before a map
   exists. Record and trace only after the inventory and map check out.

## Make a minimal jobs page

If you need a smaller input for reproducing an observation, run `project-actions`
before recording it. Review the mapping privately first if you need provider names
to identify a row. This command does not need a map:

```sh
node bin/runnel.mjs project-actions 49079369000 1 saved-jobs.json > minimal-jobs.json
node bin/runnel.mjs record-actions 49079369000 1 reviewed-map.json minimal-jobs.json > minimal-manifest.json
node bin/runnel.mjs trace-recorded-actions --text publish-release \
  minimal-manifest.json reviewed-map.json minimal-jobs.json
```

Use a new output filename, not one of the input pages. For a paginated capture,
pass every saved page after the attempt number; the command validates the whole
capture before writing a single page sorted by numeric job ID. It retains only
`id`, `run_id`, raw `status`, raw `conclusion`, and each job's saved `run_attempt`
if present. No display names, URLs, steps, runner labels, or other fields are
copied. A tag is never filled in from a different job or the declared attempt.
If otherwise identical rows are repeated, their evidence collapses to one row;
an actual saved tag, if present on a copy, is retained.

This is a field projection, not anonymization or provenance. Numeric IDs and
raw state strings may still identify a run or carry sensitive data. Review the
page and map before sharing either. A new digest manifest describes the bytes
of this new page, not the original files. A manifest made from the original
pages cannot verify the projected page.

## Mapping

The REST rows record jobs, but they are not a dependency graph. Provide a version-1 map containing a numeric `run_id` and a `jobs` array. Each entry maps one numeric Actions `job_id` to a stable Runnel `id`, a `needs` array of stable IDs, and a `condition` of `all-succeeded` or `all-settled`. Copy dependencies from the workflow or its reviewed expansion; names alone are not IDs. Assign individual stable IDs for matrix jobs. Runnel models these two gates, not arbitrary workflow expressions or platform scheduling.

Every saved page needs `total_count` and `jobs`; each row needs `id`, `run_id`, `status`, and `conclusion`. An optional `run_attempt` must be a positive safe integer. If present on multiple jobs, it must agree across all pages. Other fields, such as names and steps, are ignored. Ignore no mapped or observed job: the mapping and unique returned IDs must match exactly. Equivalent duplicate observations are accepted, while conflicting duplicates, inconsistent totals, mismatched run IDs, unsafe numeric IDs, and invalid graphs are errors. Page, row, mapping, and dependency order do not affect the resulting snapshot.

`queued`, `requested`, `pending`, and `waiting` become queued observations; `in_progress` becomes running. Completed success, failure, cancellation and skipped outcomes retain their meaning. States outside this model, including completed neutral or timed-out outcomes, are `unknown`, not inferred success or failure. The captured jobs may still change after export. Keep raw responses private if they contain names, runner details, or links that should not be shared; the importer does not emit those fields.

## Compare two attempts

```sh
node bin/runnel.mjs compare-actions --text \
  examples/actions/map.json examples/actions/page-1.json examples/actions/page-2.json \
  -- examples/actions/retry-map.json examples/actions/retry-page.json
```

Supply a separate map and all saved pages for each attempt. Keep the Runnel
logical IDs stable even when GitHub assigns new job IDs. The captures must
belong to the same run and describe the same jobs, dependencies, and modeled
gates. A partial rerun that omits a job is not comparable; don't fill its
missing rows with observations from another attempt. Save the attempt number
with each capture in your own notes and pass the older one first. Runnel checks
the recorded run IDs and rejects inconsistent attempt fields within each capture, but raw comparison still relies on the order you pass.

The synthetic retry shows `test` recovering and `scan` finishing. The
`publish` gate changes from blocked to ready, but no recorded `publish`
observation changed. That is not evidence that `publish` started. Omit
`--text` for the same versioned change report as `compare`. If the topology
changed, you receive an error rather than a report that calls it a recovery.

## Diagnose an incomplete capture

| What Runnel reports | What to check |
| --- | --- |
| Fewer unique rows than the advertised total | Re-export every page from the same attempt. A short export is not evidence about any individual job. |
| More unique rows than the advertised total | Re-export one coherent attempt. Adding another page will not fix it. |
| Conflicting `run_attempt` fields | Re-export all pages from the same attempt-specific endpoint. In recorded mode, check the declaration too. |
| A mapped job is missing, but the count matches | Check the named logical job and its numeric ID against the attempt. A partial rerun or an old map may leave a job without a row. |

A completed row with conclusion `skipped` is an observation. An absent row is
not. Runnel returns exit code 2 and no report on these errors; it never
substitutes an old attempt's result. Matching the advertised count alone does
not prove capture provenance.

## Record an attempt for later verification

To catch an accidental edit or page mix-up after exporting, record the run ID
and attempt number you used in the GitHub API request:

```sh
node bin/runnel.mjs record-actions 750001 1 examples/actions/map.json \
  examples/actions/page-1.json examples/actions/page-2.json > attempt-1.json
node bin/runnel.mjs import-recorded-actions attempt-1.json examples/actions/map.json \
  examples/actions/page-1.json examples/actions/page-2.json > capture.json
```

The version-1 manifest stores the supplied IDs and SHA-256 digests of the
original mapping and page bytes, in the order passed. It does not store file
paths. Files can move or be renamed, but supply pages in the original order;
even reformatting a JSON file changes its digest. Recording validates the
capture with the ordinary importer before writing the manifest. Importing
verifies the bytes it actually parses, then emits the same snapshot as
`import-actions`. A mismatch yields a diagnostic and no snapshot.

The attempt number is your record of what you fetched. Recording and replay both
reject a declaration that contradicts a saved job's `run_attempt`. When the
field is omitted, validation cannot detect a mix-up from attempt metadata alone.
To see every job, run `runnel explain-recorded-actions --text MANIFEST MAP PAGE...`
directly. It refuses changed mapping or page bytes before writing a report.
Omit `--text` for the same JSON as `explain` on the imported snapshot. The
text heading labels the manifest's attempt as a declaration, not proof of where
the saved data came from.

A manifest cannot prove the response came from GitHub or protect against
someone replacing both the manifest and the files. Keep the original manifest separately if you need a stable
reference. The legacy import and comparison commands still take raw pages.

## Compare two recorded attempts

Record both exports as above, supplying the run ID and the attempt number
actually used for each export. Then pass the earlier capture first:

```sh
node bin/runnel.mjs record-actions 750001 3 examples/actions/retry-map.json \
  examples/actions/retry-page.json > attempt-3.json
node bin/runnel.mjs compare-recorded-actions --text \
  attempt-1.json examples/actions/map.json examples/actions/page-1.json \
  examples/actions/page-2.json -- attempt-3.json examples/actions/retry-map.json \
  examples/actions/retry-page.json
```

The example skips attempt 2: numbers need to increase, not be consecutive.
Both manifests must declare the same run; duplicate or descending attempt
numbers are errors. Both groups of files are checked against their respective
manifests before comparison. The original compatibility checks still apply:
different dependencies or an incomplete capture yield no report.

The terminal heading identifies attempt numbers as caller declarations. Runnel
checks them against any saved job metadata, but does not authenticate it. Without `--text`, the command returns a version-1
envelope with `declared_attempts` (`run_id`, `before`, `after`) and the
ordinary report under `comparison`. The observed outcomes and inferred gates
inside that report have the same meaning as before. The manifests are not
provider attestations, and the raw commands still produce the same output.

### Compare the upstream trace for one job

On a large workflow, replace `--text` with `--trace publish` to focus on
one logical job:

```sh
node bin/runnel.mjs compare-recorded-actions --trace publish \
  attempt-1.json examples/actions/map.json examples/actions/page-1.json \
  examples/actions/page-2.json -- attempt-3.json examples/actions/retry-map.json \
  examples/actions/retry-page.json
```

The version-1 JSON envelope keeps `declared_attempts` and returns
`traces.before` and `traces.after`. Each is the same report you would get
from `trace-recorded-actions` on that attempt alone: the selected job's
observation, its gate, and paths to non-successful or unfinished upstream
jobs. Both full captures must pass digest and topology checks. In this
example, the gate becomes ready while `publish` stays queued. A cleared
blocker is not evidence that the selected job ran. This mode cannot be
combined with text or impact options.

`recorded_rows.before` and `recorded_rows.after` retain the selected job's
numeric `job_id`, exact saved `status` and `conclusion`, and its own
`saved_run_attempt` (null if this row has no attempt tag). This keeps a
provider conclusion such as `neutral` visible even when the model maps it
to `unknown`. In the real failed-job rerun below, the
`core` row got a different numeric ID even though the original export
retained its execution timestamps and conclusion. Neither a new ID nor a
matching attempt tag establishes that the job executed again.

### Audit saved provider row changes

Use `compare-recorded-actions --rows-json` with the same two manifest,
mapping, and page groups as the default comparison. This version-1 envelope
keeps `declared_attempts` and the original `comparison` report and adds
`recorded_row_changes`. Each changed row has a logical `id` and its raw
`before` and `after` values in the same shape as the focused trace. Rows are
ordered by logical ID; rows with identical saved facts are omitted. An
untagged row reports a null `saved_run_attempt` even if another row has a tag.

In the real failed-job rerun, both provider IDs change; only
`browser-smoke` changes its modeled outcome. `core` appears in
`recorded_row_changes`, not in `comparison.changes`. Likewise a raw change
from `neutral` to `timed_out` can appear with no modeled change. The report
does not use IDs or timestamps to decide whether work was executed. This
option is exclusive with the text, impact, and focused trace options, and
requires the same digest and topology checks as the default comparison.

### Compare affected-job sets

Replace `--text` in the whole-run comparison with `--impact` to compare which
queued or unknown jobs each direct prerequisite affected, rather than
listing per-job observation and gate changes. In the worked example,
`publish` is recorded as queued in both captures. It disappears from both
the failed `test` list and the unfinished `scan` list because those
prerequisites are now recorded as successful, not because `publish` ran.

Rows list both counts and the exact added or removed job IDs, so an
unchanged count does not hide a change in membership. Failed and unfinished
prerequisites are separate sections. The report omits unchanged sets and
does not estimate duration, attribute historical causes, or infer unrecorded
job transitions. The default JSON is unchanged. Use `--impact-json` instead of
`--impact` to consume the same sets without parsing the terminal text:

```json
{
  "version": 1,
  "declared_attempts": {"run_id": 750007, "before": 1, "after": 2},
  "impact": {
    "recordedNonSuccess": [
      {"id": "verify-linux", "beforeCount": 1, "afterCount": 0, "added": [], "removed": ["package"]},
      {"id": "verify-macos", "beforeCount": 0, "afterCount": 1, "added": ["package"], "removed": []}
    ],
    "unfinished": [
      {"id": "verify-macos", "beforeCount": 2, "afterCount": 0, "added": [], "removed": ["build-summary", "package"]}
    ]
  }
}
```

That output is from the [two-platform example](#two-platform-checks-one-package-gate).
Groups and ID arrays are ordered by ID. Empty groups are retained, unchanged
sets are omitted, and a swap is shown even if both counts match. The format
inherits the manifest and same-topology checks; the declared metadata and
affected counts do not certify actual job execution.

## Walk through a two-page export offline

The `examples/actions/matrix/` fixture keeps the shape and outcomes of two
pages from one completed public run attempt, but replaces the numeric IDs
and drops names, URLs, timestamps, runner fields, and steps. Both entries
were expansions of the same matrix job, with no `needs` between them. The
recorded macOS failure does not prove why GitHub cancelled the Linux job.

For your own public run, fetch from the attempt-specific endpoint. For
example, use a small page size to exercise pagination:

```sh
repo=OWNER/REPO
run=RUN_ID
attempt=1
endpoint="https://api.github.com/repos/$repo/actions/runs/$run/attempts/$attempt/jobs"
curl -fsS -D page-1.headers "$endpoint?per_page=1&page=1" -o page-1.json
```

Follow each `Link` header's `rel="next"` URL until there is no next link.
Keep the same endpoint, run, and attempt. Create the map from the workflow
at the run's commit and its returned job IDs. If sharing a fixture, keep
only `total_count` and each job's `id`, `run_id`, `status`, and
`conclusion`. Do that before recording: the manifest must describe the
bytes actually retained, not an earlier copy.

Replay the included fixture without GitHub access, after building Runnel:

```sh
fixture=examples/actions/matrix
node bin/runnel.mjs record-actions 750002 1 "$fixture/map.json" \
  "$fixture/page-1.json" "$fixture/page-2.json" > matrix-manifest.json
node bin/runnel.mjs import-recorded-actions matrix-manifest.json "$fixture/map.json" \
  "$fixture/page-1.json" "$fixture/page-2.json" > matrix-snapshot.json
node bin/runnel.mjs trace --text matrix-snapshot.json linux
```

The snapshot contains Linux `cancelled` and macOS `failure`, both as
observations. Leaving page 2 out of the recording command fails instead of
turning a missing row into a skipped job. This fixture preserves one
attempt, so there is no retry comparison to infer from it. Use the two
captures in the preceding example to try the comparison command.

## Replay a real deployment rerun offline

The two captures in `examples/actions/pages-rerun/` come from attempts 1 and
2 of the same [Skein Pages run](https://github.com/Aneesh495/skein/actions/runs/49493913809).
Both were completed at the same commit. The
[workflow at that commit](https://github.com/Aneesh495/skein/blob/5a5b7183c14cdefa17d05b018b5acab1bcef19a0/.github/workflows/pages.yml)
has one job, `deploy`, with no prerequisites. The attempt-specific API
responses each returned exactly one row. The fixture retains only the
fields Runnel reads. Job IDs differ between attempts, but both map to the
same logical job. The raw API responses and logs are not bundled.

Run from the checkout root after building:

```sh
fixture=examples/actions/pages-rerun
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
for attempt in 1 2; do
  node bin/runnel.mjs record-actions 49493913809 "$attempt" \
    "$fixture/map-$attempt.json" "$fixture/jobs-$attempt.json" > "$scratch/attempt-$attempt.json"
done
node bin/runnel.mjs compare-recorded-actions --text \
  "$scratch/attempt-1.json" "$fixture/map-1.json" "$fixture/jobs-1.json" -- \
  "$scratch/attempt-2.json" "$fixture/map-2.json" "$fixture/jobs-2.json"
```

The comparison shows `deploy` changed from observed failure to observed
success. Running it with `--impact` instead reports no change in direct
prerequisite impact. The job ran in both attempts; Runnel does not identify
the reason for the earlier failure or make claims about other runs.

## Replay a failed-job rerun without counting carried results as work

The two-job [Linebound CI run](https://github.com/Aneesh495/linebound/actions/runs/49532475089)
is a second case, not a general guarantee about what GitHub returns.
The [workflow at that commit](https://github.com/Aneesh495/linebound/blob/dfe2592e25db293957a739cdf6e08cda6427abfa/.github/workflows/ci.yml)
has two independent jobs. The first attempt reported a failed `browser-smoke`
and a successful `core`. After a failed-job rerun, the attempt-specific
endpoint still returned both jobs. The second `core` row had a new ID and
`run_attempt: 2`, but its start and completion timestamps were identical to
those of attempt 1. The browser check had new times and a new conclusion.
A job row tagged with a new attempt does not, by itself, establish that
the job executed again.

The offline fixture keeps only the fields Runnel reads. Run this after
building, from the repository root:

```sh
fixture=examples/actions/failed-jobs-rerun
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
for attempt in 1 2; do
  node bin/runnel.mjs record-actions 49532475089 "$attempt" \
    "$fixture/map-$attempt.json" "$fixture/jobs-$attempt.json" > "$scratch/$attempt.json"
done
node bin/runnel.mjs compare-recorded-actions --text \
  "$scratch/1.json" "$fixture/map-1.json" "$fixture/jobs-1.json" -- \
  "$scratch/2.json" "$fixture/map-2.json" "$fixture/jobs-2.json"
```

Both saved captures have matching `run_attempt` metadata for 2/2 distinct
jobs. The text and impact reports show this coverage alongside the declared
attempt numbers. A job present on overlapping pages counts once. If one
capture has no job-level metadata, its count is zero; if neither capture
contains any, only the declaration is shown. These counts describe the saved
rows, not whether the files are authentic or the jobs executed. The JSON
comparison contract is unchanged.

Only `browser-smoke` changes observed outcome, from failure to success.
Unchanged `core` success is omitted, and there is no prerequisite impact
change. Runnel does not read timing fields or label an unchanged result as
a newly executed job.

The run-level list with `filter=all` returned four rows with two attempt
numbers (`jobs-all.json`). Recording that file as attempt 2 fails rather than
selecting a row per logical job. If another rerun really returns a smaller
job set, keep it separate: comparing it against a full graph fails rather
than making up an observation for a missing job.

## Expand a real matrix dependency

The [Pulse Flight release preview](https://github.com/Aneesh495/pulse-flight/actions/runs/48900333190)
ran at commit `6654980b6ebc5a083b8d3f591eb108b632a889f4`. Its
[workflow at that revision](https://github.com/Aneesh495/pulse-flight/blob/6654980b6ebc5a083b8d3f591eb108b632a889f4/.github/workflows/preview.yml)
declares `publish: needs: [native, evidence]` with no custom publish
condition. The [attempt 1 job response](https://api.github.com/repos/Aneesh495/pulse-flight/actions/runs/48900333190/attempts/1/jobs?per_page=100)
returned two rows for `native`, plus one each for `evidence` and `publish`.
The reviewed map expands the matrix dependency to Linux and macOS rather
than selecting only one row. The job fixture retains only the fields the
offline importer uses; it is a projection, not the raw API response.

```sh
fixture=examples/actions/pulse-flight-preview
capture=$(mktemp -d)
node bin/runnel.mjs record-actions 48900333190 1 "$fixture/map.json" \
  "$fixture/jobs.json" > "$capture/manifest.json"
node bin/runnel.mjs import-recorded-actions "$capture/manifest.json" \
  "$fixture/map.json" "$fixture/jobs.json" > "$capture/snapshot.json"
node bin/runnel.mjs trace --text "$capture/snapshot.json" publish
```

The API recorded `publish` as successful. The mapped gate is independently
reported as ready. In three explicitly hypothetical test cases, changing
one prerequisite at a time to failure makes the modeled publish gate
blocked and leaves the supplied queued observation unchanged. These are
controls, not reruns or claims about what happened on GitHub.

## Trace a real skipped release

In [Grid Logic release run 49079369000](https://github.com/Aneesh495/grid-logic/actions/runs/49079369000),
GitHub recorded the Linux build as failed and the release publication job as
skipped. The [workflow at the recorded head](https://github.com/Aneesh495/grid-logic/blob/f4b3c7aec3b6fde9c31e7287e6b87c4948276cd6/.github/workflows/release.yml)
declares `publish-release: needs: build-assets` without a custom job
condition. The [attempt 1 job page](https://api.github.com/repos/Aneesh495/grid-logic/actions/runs/49079369000/attempts/1/jobs?per_page=100)
contains one row for each job; the fixture retains only the fields Runnel
reads. This describes one historical attempt, not the status of the current
release or the reason the build itself failed.

```sh
fixture=examples/actions/grid-logic-release-skip
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
node bin/runnel.mjs record-actions 49079369000 1 "$fixture/map.json" \
  "$fixture/jobs.json" > "$scratch/manifest.json"
node bin/runnel.mjs trace-recorded-actions --text publish-release \
  "$scratch/manifest.json" "$fixture/map.json" "$fixture/jobs.json"
```

```text
"publish-release": observed skipped; gate blocked by "build-assets" (failure)
Recorded non-success:
  failure: "publish-release" -> "build-assets"
```

This command checks the digests and the run/attempt evidence before tracing.
It emits the same report as `import-recorded-actions` followed by `trace`,
without writing an intermediate snapshot. Omit `--text` for the same
versioned JSON. The API supplied the skip; the gate comes from the reviewed
map plus the failed build. Dropping the publish row does not preserve that
observation: a job absent from a claimed complete capture is rejected. Neither
the observed skip nor the modeled gate establishes that publication is
still unavailable.

## Rank a shared gate before tracing one job

The synthetic parallel fixture models two builds that both need a successful
lockfile validation. The capture records a validation failure and both builds
as queued. Documentation built successfully, a compatibility job is still
running, and the diagnostic summary only requires its two dependencies to
settle. None of that tells us whether the platform will schedule a queued job.

```sh
fixture=examples/actions/parallel
node bin/runnel.mjs record-actions 750003 2 "$fixture/map.json" \
  "$fixture/page-1.json" "$fixture/page-2.json" > parallel-manifest.json
node bin/runnel.mjs bottlenecks-recorded-actions parallel-manifest.json \
  "$fixture/map.json" "$fixture/page-1.json" "$fixture/page-2.json"
```

Use `bottlenecks-recorded-actions --json MANIFEST MAP PAGE...` to script this
report. The command verifies the same capture bytes before emitting anything.
Its [versioned groups](snapshot.md#rank-direct-prerequisites) are identical
to running `bottlenecks --json` on the imported snapshot. The JSON names
observed prerequisites only; it does not add any claim about which attempt
actually executed a job.

`validate-lockfile` ranks first in recorded non-success because it directly
blocks both builds. The diagnostic summary is not included in that count:
its all-settled gate accepts the completed failure. `compatibility` is listed
separately as a running dependency for `publish`. These are direct edges,
not estimates of time lost or proof of what prevented a job from starting.

To take the next step, import the verified bytes and follow the package job:

```sh
node bin/runnel.mjs import-recorded-actions parallel-manifest.json \
  "$fixture/map.json" "$fixture/page-1.json" "$fixture/page-2.json" > parallel-snapshot.json
node bin/runnel.mjs trace --text parallel-snapshot.json package
```

`package` remains recorded as queued. Its direct gate waits for
`build-macos` and `integration-linux`. The trace shows the lockfile failure
along one shortest upstream path, not every path through the shared
prerequisite. No credentials are used when recording or replaying these
local files. For your own capture, redact before recording and keep the
original pages private when they contain names, links, or runner details.

## Two platform checks, one package gate

"Still blocked" is not the same as "blocked for the same reason." This
**synthetic** example models a release with independent Linux and macOS
verification jobs. The package job needs both to succeed. A separate
summary needs both to finish, even if one fails. The two reviewed maps
encode those same edges with different numeric job IDs.

Each capture has two pages. In attempt 1, Linux is recorded as failed and
macOS is still running. In attempt 2, Linux is recorded as successful and
macOS has failed. Both captures record the package and summary jobs as
queued. The timestamps and event history are not part of this example.

Run after building, from the repository root:

```sh
fixture=examples/actions/platform-gate-rerun
scratch=$(mktemp -d)
trap 'rm -rf "$scratch"' EXIT
for attempt in 1 2; do
  node bin/runnel.mjs list-actions-jobs 750007 "$attempt" \
    "$fixture/attempt-$attempt-page-1.json" \
    "$fixture/attempt-$attempt-page-2.json" > "$scratch/inventory-$attempt.json"
  node bin/runnel.mjs record-actions 750007 "$attempt" "$fixture/map-$attempt.json" \
    "$fixture/attempt-$attempt-page-1.json" \
    "$fixture/attempt-$attempt-page-2.json" > "$scratch/attempt-$attempt.json"
done
node bin/runnel.mjs compare-recorded-actions --impact \
  "$scratch/attempt-1.json" "$fixture/map-1.json" \
  "$fixture/attempt-1-page-1.json" "$fixture/attempt-1-page-2.json" -- \
  "$scratch/attempt-2.json" "$fixture/map-2.json" \
  "$fixture/attempt-2-page-1.json" "$fixture/attempt-2-page-2.json"
node bin/runnel.mjs trace-recorded-actions --text package \
  "$scratch/attempt-2.json" "$fixture/map-2.json" \
  "$fixture/attempt-2-page-1.json" "$fixture/attempt-2-page-2.json"
```

The impact report removes `package` from the failed Linux check's set and
adds it to the failed macOS check's set. The package is still observed as
queued; tracing it names the macOS result in the modeled gate. Substitute
`--text` for `--impact` to see that the summary's all-settled gate is
now ready, but its recorded observation did not change. This suggests
which recorded prerequisite to inspect next. It does not tell us why the
scheduler left either job queued or whether it started later.

For the same independently reviewed Linebound run, the attempt-specific
API was read again on 2026-12-25. The minimal `timed-jobs-1.json` and
`timed-jobs-2.json` fixtures retain those actual UTC clock values separately
from the historical clock-omitted fixtures. Record each with its matching
map, then compare using `compare-recorded-timing`. The core job has a
different provider ID and a new attempt tag but identical 9-second recorded
intervals. Browser-smoke moves from 15 seconds to 9 seconds with an
80-second start offset and 74-second finish offset. The new interval-evidence
classification explicitly describes same, different, or incomplete clock
evidence; it never asserts a new execution occurred. Equivalent UTC timestamp
spellings with or without .000 milliseconds compare as the same instant.
