# Runnel

Runnel reconstructs why a job in a completed or interrupted workflow could
not start, using the dependency graph and the observations you actually have.
It is meant for inspecting a saved run locally, without rerunning anything,
using credentials, or sending workflow data anywhere.

The core validates a dependency graph and explains each job in prerequisite
order. For every job it returns two separate facts: the recorded observation and
the gate implied by its directly recorded prerequisites. A recorded success
remains a success even if the available prerequisite evidence would not explain
it. An inferred block never becomes a recorded skip for downstream jobs.

```sh
npm ci --ignore-scripts
npm test
npm run demo
node bin/runnel.mjs --help
node bin/runnel.mjs explain --text examples/interrupted.json
node bin/runnel.mjs compare --text examples/interrupted.json examples/recovered.json
node bin/runnel.mjs trace --text examples/interrupted.json archive
node bin/runnel.mjs downstream --text examples/interrupted.json test
node bin/runnel.mjs bottlenecks examples/interrupted.json
```

`explain`, `compare`, `trace`, and `downstream` write versioned JSON without `--text`.
Use `runnel help COMMAND` for the installed CLI’s argument order and options.
`bottlenecks` defaults to a terminal report; pass `--json` to use it in scripts.
The comparison prints only changed recorded
observations and dependency gates.

Start with `bottlenecks` when you do not know which job to look at. It ranks
direct prerequisites by how many queued or unobserved jobs they affect. In the
example, `test` blocks `publish`; `publish` itself is still unknown, not a
recorded failure. Counts show direct impact, not a critical path or time lost.

Use `trace` to follow a selected job upstream. In the example, `archive`
is directly waiting on `publish`; the trace also shows the recorded failure
at `test` and the still-running `scan`. Those upstream facts do not turn
`archive` into a failed or skipped job.

```text
"archive": observed unknown; gate waiting for "publish"
Recorded non-success:
  failure: "archive" -> "publish" -> "test"
Unfinished or unknown:
  unknown: "archive" -> "publish"
  running: "archive" -> "publish" -> "scan"
```

Use Node.js 24. CI uses the exact version in `.node-version`. The ReScript
compiler is pinned in the lockfile. The test cases
call the compiled core rather than reimplementing the classifier in JavaScript.
See [the architecture and release gates](docs/design.md) for how inputs become reports,
and [graph validation](docs/graph.md) for the exact ordering and error rules.
See [saved snapshots](docs/snapshot.md) to bring your own workflow data.

Use `downstream` when a job is already known and you want to see what
depends on it. Starting at `test`, it shows both `publish` and `archive`.
Only `publish` has a direct block from `test`; `archive` is still waiting
for `publish`. Paths are structural and do not establish execution.

## Scope

The current model accepts explicit all-success and all-settled gates. It is not
a workflow engine or a parser for arbitrary GitHub Actions expressions.
It does not launch jobs, infer missing observations, or claim a job was skipped
just because its prerequisites could have blocked it.

### Replay saved GitHub Actions jobs

Import complete saved REST job pages using an explicit, reviewed dependency map.
The command is offline; it does not infer dependencies or contact GitHub.
Start with [the job inventory walkthrough](docs/actions-import.md#start-with-job-pages-not-a-prepared-map)
if you have saved pages but no dependency map yet. Use
[`project-actions`](docs/actions-import.md#make-a-minimal-jobs-page) to drop
names and other metadata before recording a separate minimal copy. Use
`bottlenecks-recorded-actions` to rank shared prerequisites directly from a
recorded capture, without writing an intermediate snapshot.
Use `explain-recorded-actions --text MANIFEST MAP PAGE...` for the full job
report without first exporting a snapshot. The default JSON has the same
schema and order as `explain` on the imported snapshot.
Use `trace-recorded-actions --text JOB_ID MANIFEST MAP PAGE...` to follow one
job directly. In the [Grid Logic release example](docs/actions-import.md#trace-a-real-skipped-release),
GitHub recorded publication as skipped; the reviewed map separately explains
that its build prerequisite did not succeed.
Use `downstream-recorded-actions --text JOB_ID MANIFEST MAP PAGE...` to
start from the build and follow dependent jobs in the same capture. Its paths
show reachability, not execution or a claim that a failure propagated.
Use `compare-recorded-actions --impact` to see which direct affected-job
sets changed between two recorded attempts. Use `--impact-json` for the
same changes in a versioned form suitable for scripts.
A synthetic 802-job regression case exercises that comparison across nine saved
pages per attempt, with different page boundaries, page order, and mapping order.
It checks exact output and equal-size changes, not a throughput guarantee.

Use `compare-actions` to compare two saved attempts of one run, even when
provider job IDs change. It refuses mismatched topology and keeps recorded
recovery separate from a downstream job merely becoming ready.
Add `--rows-json` to `compare-recorded-actions` to audit changed provider job
IDs or raw statuses across the whole workflow, separately from topology and
modeled observations. It does not count executions.
The [failed-job rerun example](docs/actions-import.md#replay-a-failed-job-rerun-without-counting-carried-results-as-work)
shows why a new attempt row is not proof that the job ran again. The
[release matrix example](docs/actions-import.md#expand-a-real-matrix-dependency)
shows how to map both native builds into one publish gate.
The [two-platform rerun](docs/actions-import.md#two-platform-checks-one-package-gate)
shows how to spot a different failed prerequisite when the package stays queued.

### Try the local package

`npm run test:package` builds and tests an npm tarball with the normal
`prepack` build hook. It installs that exact tarball and its pinned ReScript
runtime offline in a fresh directory, then runs the installed command
without the compiler or source tree.
That smoke test also replays the two captures from the platform-gate
example and the real failed-job rerun. It checks that matching attempt tags
do not turn an unchanged result into a reported execution.

To try the package yourself with Node.js 24, build a tarball from the checkout:

```sh
npm ci --ignore-scripts
npm pack
```

Then open a separate working directory, install the tarball, and use the two
example snapshots bundled with it. You no longer need the source checkout to
run these commands:

```sh
npm install --ignore-scripts /absolute/path/to/runnel-0.4.0-preview.tgz
samples=./node_modules/runnel/examples
./node_modules/.bin/runnel bottlenecks "$samples/interrupted.json"
./node_modules/.bin/runnel trace --text "$samples/interrupted.json" archive
./node_modules/.bin/runnel compare --text "$samples/interrupted.json" "$samples/recovered.json"
```

The first command names `test` as a blocker for `publish`. The trace shows why
that leaves `archive` waiting, and the comparison shows what changed after
`test` succeeded. The installed package contains the CLI, compiled modules,
the walkthrough guides and their saved examples. For the longer walkthroughs,
copy `node_modules/runnel/examples` to a working directory and replace
`node bin/runnel.mjs` with the installed `runnel` command. Those samples are
small synthetic inputs or minimal projections of public runs, not raw logs.
The compiler, tests and repository configuration stay in the source checkout.
This is a private npm package; a verified GitHub preview can be installed
from its tarball. No npm registry publication is implied.

The verification workflow runs the source tests and demo, builds two
independent byte-identical npm packages, and retains the resulting tarball,
checksum and revision-bound receipt. It also retains a Git source archive
with a separate receipt. Both Ubuntu and macOS installed-package jobs
download that exact build artifact to a separate directory, independently
compare every source archive file and executable mode with their own clean
checkout, check the tarball against the source revision and its checksum,
and install those exact package bytes offline. A matching filename or
independently repacked local package is not proof about the shipped archive.
These are reproducibility and integrity checks, not signatures.
Every versioned preview remains tied to its own tagged revision. The v0.2.0 and v0.3.0 previews are retained unchanged.

### Structural duration analysis

`runnel critical-path SNAPSHOT.json DURATIONS.json` accepts an explicit
version-one duration receipt, for example
`{"version":1,"jobs":[{"id":"build","durationMs":1200}]}`. Supply every job
in the saved graph exactly once. Missing durations return an incomplete
result (no predicted makespan or job schedule); invalid, extra or duplicate
entries fail. The native ReScript model assumes every structural edge must
finish before its successor and unlimited parallel capacity. It produces
earliest/latest times, slack, and one deterministic longest root-to-sink
path; multiple critical branches can exist. It does not claim that the
recorded job was runnable, ran for that duration, or would follow this schedule.
The model is bounded to 10,000 jobs and 0–1,000,000,000 integer milliseconds
per job to keep all sums exact.

Use `runnel critical-routes SNAPSHOT.json DURATIONS.json` to distinguish one
critical witness from the entire set of longest structural routes. It reports
exact root-to-sink path counts and, for every job, the number of critical routes
that pass through it and whether it lies on every such route. Counts are decimal
strings, not rounded JSON numbers. The ReScript core combines tight-prefix and
tight-suffix counts using arbitrary-precision integers without enumerating paths.
Disconnected tied routes and zero-duration jobs are included; an empty graph
has zero routes. Missing duration evidence remains incomplete. This is not a
claim that any particular route ran, blocked another job, or caused a delay.

For a saved provider capture, `runnel critical-routes-recorded-actions MANIFEST MAP PAGE...`
uses the same verified duration eligibility rules as recorded performance. Skipped,
cancelled, unknown, incomplete, or over-bound intervals are explicitly excluded;
the census stays incomplete instead of treating them as zero. The report carries
source manifest evidence without changing the existing performance receipt schema.

`runnel timing-savings SNAPSHOT.json DURATIONS.json ALTERNATIVES.json` evaluates
1–64 independently specified one-job duration reductions against the same
complete structural baseline. The alternatives file has the duration-file
shape and lists one unique existing job per alternative. Results report
makespan savings, a deterministic longest path and changes to the critical
set; equal parallel critical paths can make an apparently large local
speedup yield zero global gain. These are counterfactual structural results,
not evidence that the workflow can or should be changed, and not combined
savings when multiple alternatives are shown.

`runnel timing-bundle SNAPSHOT.json DURATIONS.json ALTERNATIVES.json` applies
all declared reductions simultaneously. It reports actual modeled combined
savings, sum of independent savings, and their signed interaction. Parallel
ties can make combined savings larger; a previously shorter bypass can make
combined savings smaller. Exact before/after route counts and one combined
witness make the changed structure inspectable. This is a structural
counterfactual, not a recommendation or measured scheduling effect.

### Budgeted acceleration portfolios

`runnel timing-budget SNAPSHOT.json DURATIONS.json BUDGET.json` considers
all feasible subsets of at most 12 explicitly priced, unique job reductions.
The budget receipt is `{"version":1,"budget":3,"offers":[{"id":"build","durationMs":100,"cost":2}]}`.
All amounts are caller-declared nonnegative integers; costs use abstract
units, not measured money or time. The exact native objective minimizes
structural makespan, then total cost; among equal solutions the deterministic
sorted-ID membership order excludes before including. It reports the chosen
subset, exact cost, a longest-path witness, feasible subset count and count of
portfolios tied on both objectives. The native search uses a monotone lower
bound assuming every remaining reduction is applied, even beyond the budget.
It prunes only strictly worse possibilities (never equal-time/equal-cost ties).
Exact residual-budget suffix counts account for every skipped feasible leaf,
and effective duration states memoize bounds and canonical leaf witnesses;
no-op purchases still count as separate portfolios.

The additive `searchWork` receipt reports visited nodes, evaluated and
proof-pruned feasible portfolios, bound and leaf model evaluations, memo
hits and suffix-count memo states. `evaluatedPortfolios + prunedPortfolios`
always equals `feasiblePortfolios`; `modelEvaluations` includes one baseline
forward pass. These are structural counts, not measured latency. A dense
case may cost more than enumeration, and a fully tied case cannot discard
equal optima even when cached model witnesses eliminate repeated graph
analysis. Empty offers and zero budget are allowed.

Use `runnel timing-frontier SNAPSHOT.json DURATIONS.json BUDGET.json` to calculate the
whole nondominated cost-response curve up to the same maximum budget. Each
point has the cheapest cost at which that makespan is attainable, its canonical
exclusion-first portfolio, critical path and exact co-optimal count at that
cost. Strictly dominated points are absent. There is one bounded enumeration
of all affordable subsets, with effective-duration witness memoization; the
receipt reports feasible leaves, model evaluations and memo hits separately.

Save stdout to a receipt file and run
`runnel timing-frontier-verify SNAPSHOT.json DURATIONS.json BUDGET.json RECEIPT.json`.
The verifier recomputes the canonical ordered JSON from all normalized graph,
duration and offer inputs and rejects altered claims, mismatched inputs or
extra fields. This is an offline, exact bounded structural proof, not a
cryptographic attestation or actual workflow-cost forecast. The single-budget
command retains its faster branch-and-bound path; the full curve necessarily
considers more feasible alternatives.

Graph limit: 128 jobs and 1,024 dependencies. It requires complete duration
evidence and never estimates omitted timings. This is offline structural
analysis, not an instruction to modify a workflow or a forecast of live CI.

### Recorded timeline evidence

`runnel timeline SNAPSHOT.json TIMESTAMPS.json` accepts version-one timestamp
rows such as `{"version":1,"jobs":[{"id":"build","startedMs":100,"completedMs":250}]}`.
Each value is a nonnegative integer millisecond timestamp or explicit null.
Omitted jobs and missing clock values remain unknown. Completion-only and
start-only rows preserve the observed fields without inventing duration.
Structural prerequisite completion and any nonnegative gap after all such
completions are reported separately from the recorded job state; a start
before known predecessor completion is flagged even if another predecessor
is missing. No inference of gate permission or causal queue delay is made.
Peak overlap and span describe only fully observed intervals, using half-open
intervals (zero-length intervals do not contribute occupancy); they are
not whole-workflow concurrency or wall-clock estimates.

`runnel timeline-recorded-actions MANIFEST MAP PAGE...` replays saved Actions
job pages through the existing SHA-256 capture verification. The native
decoder maps numeric provider job IDs to reviewed logical IDs and accepts
only canonical UTC timestamps with seconds or exactly three fractional
digits. Conflicting repeated job timestamps, impossible dates or inconsistent
run/attempt metadata fail closed. The report includes the saved timestamps
and attempt tag per mapped job, the explicit source manifest, and the same
native recorded-timeline report. This verifies source bytes and internal
consistency, not authenticity or that an attempt actually ran again.

`runnel compare-recorded-timing BEFORE_MANIFEST BEFORE_MAP BEFORE_PAGE... --
AFTER_MANIFEST AFTER_MAP AFTER_PAGE...` compares two strictly ordered declared
attempts of one run with equal logical graph topology. Both source manifests
are independently byte-verified. Per-job duration deltas require both actual
start/completion pairs; provider identity equality and raw attempt tags are
preserved independently. An unchanged provider row is not evidence of
another execution, and different observed coverage makes aggregate elapsed
times descriptive rather than a measured speedup.

The independent scale acceptance covers a 100-stage, ten-way parallel graph
(1,000 jobs and 9,900 structural edges) and a 10,000-job maximal chain with
an exact 10^13 millisecond modeled span. It compares the critical witness,
slack, recorded overlap, and independent reduction result with analytical
expectations, including reversed input order. These are synthetic structural
controls, not a claim about production CI throughput.

For a bounded prioritization experiment, use
`runnel timing-impact SNAPSHOT.json DURATIONS.json LIMIT`. It ranks all eligible jobs
and returns witness paths for at most 64 positive-duration critical jobs.
A range-maximum pass computes exact hypothetical single-job savings for
every eligible job without re-running the graph for each omitted job: the
best path bypassing a vertex competes with its shortened through-path.
Results are selected globally by exact savings (then duration and ID).
The report distinguishes exact ranked jobs from materialized witness paths
and discloses mandatory/guaranteed-zero counts. This is neither an execution
plan nor a claim about observed runner throughput.

For saved provider timestamps, use
`runnel performance-recorded-actions LIMIT MANIFEST MAP PAGE...`.
The report carries the digest-verified source manifest, observed timeline,
explicit reasons for excluding duration evidence, and a separate structural
critical-path/savings model. Only paired terminal success/failure intervals
within the structural bound supply weights; skipped, cancelled, unknown,
incomplete or unsupported intervals never become zero-duration jobs. If
any duration is excluded, the structural model is incomplete and impact
ranking is unavailable. The span difference is reported only for complete
weights without observed prerequisite chronology contradictions; it is
not proof of queue delay or causal lost time.

The bundled `examples/actions/loadline-release` is a minimal projection of
the actual public Loadline Actions run 51784095352 (attempt 1, commit
7e391157771e3069a3190ef57d1ee757130bcdb5), fetched on 2026-12-25.
The reviewed release workflow's publish job requires the reusable verify
job; its only recorded linux job is mapped as verify-linux. The provider
recorded 74 seconds for verify, 12 for publish and a 3-second interval
between them. The structural makespan is 86 seconds and the observed paired
span is 89 seconds. The fixture preserves recorded IDs, statuses, attempt
and UTC timestamps, not unrelated provider fields; mapping is human-readable,
not inferred from job names or a claim about arbitrary Actions conditions.

Use `runnel record-performance LIMIT MANIFEST MAP PAGE...` to save a
deterministic derived performance receipt. Use
`runnel verify-performance LIMIT RECEIPT MANIFEST MAP PAGE...` to regenerate
the same report in a relocated checkout or installed CLI and compare exact
receipt bytes. It binds the original manifest bytes, capture digests,
candidate limit and the full native analytical result. A source, setting,
or result change invalidates the receipt; paths are always provided
explicitly, never loaded from receipt fields. This provides offline integrity
and reproducibility, not proof of provider authenticity or a digital signature.

### Budget frontiers from reviewed saved Actions captures

The existing Loadline release capture contains two serial eligible observed
intervals, 74s and 12s. Its modeled structure is 86s, while its actual observed
span is 89s. A hypothetical offer to reduce verify-linux to 50s for cost 3
and publish to 6s for cost 1 gives these exact structural points:

| Cost | Modeled milliseconds | Selected offer IDs |
| ---: | ---: | --- |
| 0 | 86000 | none |
| 1 | 80000 | publish |
| 3 | 62000 | verify-linux |
| 4 | 56000 | publish, verify-linux |

```sh
runnel record-actions 51784095352 1 examples/actions/loadline-release/map.json examples/actions/loadline-release/jobs.json > capture.json
printf '%s\n' '{"version":1,"budget":4,"offers":[{"id":"verify-linux","durationMs":50000,"cost":3},{"id":"publish","durationMs":6000,"cost":1}]}' > budget.json
runnel record-frontier budget.json capture.json examples/actions/loadline-release/map.json examples/actions/loadline-release/jobs.json > frontier.json
runnel verify-frontier budget.json frontier.json capture.json examples/actions/loadline-release/map.json examples/actions/loadline-release/jobs.json
```

The source capture and explicit budget bytes are digest-bound; the host verifies
canonical receipt bytes by recomputing the ReScript report. Incomplete eligible
intervals, including skipped jobs, fail closed rather than becoming free work.
These are hypothetical structural savings, not observed speedups or live CI changes.
