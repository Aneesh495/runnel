# Design: keep recorded outcomes separate from inferred gates

Runnel answers two different questions about a saved workflow: what does the
record say happened to this job, and what do its direct prerequisites imply
under the chosen gate? The second answer never overwrites the first.

## Architecture

Use each boundary as a place to stop and inspect or fix one kind of evidence.

```mermaid
flowchart TD
    P["Saved Actions job pages"] --> A["ActionsImport: validate rows"]
    A --> I["Inventory: numeric ID, recorded state, optional name"]
    A --> J["Join every row to the reviewed map"]
    M["Reviewed map: logical IDs, edges, gate conditions"] --> J
    B["Manifest: run and attempt declaration, byte digests"] --> R["Node CLI: check saved bytes on recorded replay"]
    R --> A
    R --> J
    J --> S["Snapshot: version 1 jobs"]
    U["User-authored snapshot"] --> S
    S --> G["Graph: validate references, cycles and canonical order"]
    G --> E["Analysis and Gate: direct prerequisite state"]
    G --> T["Trace: canonical shortest upstream or downstream paths"]
    E --> T
    E --> O["Explain, compare and bottlenecks"]
    T --> O2["Selected-job trace or downstream report"]
```

The [Node CLI](../bin/runnel.mjs) handles filenames, UTF-8/JSON, hashing,
argument parsing and output. The ReScript modules own the meaning:

| Boundary | What it guarantees | What it cannot tell you |
| --- | --- | --- |
| `src/ActionsImport.resi` | Validates numeric identities and capture counts. The mapped path requires an exact row-to-map match. | Display names do not establish identity or edges. Matching a declared attempt does not authenticate the files. |
| `src/Snapshot.resi` and `src/Graph.resi` | Decode and validate the versioned snapshot; reject unknown dependencies, duplicate edges and cycles. The graph owns its validated views. | Canonical prerequisite order is an analysis order, not dispatch history. |
| `src/Gate.res` and `src/Analysis.resi` | Report the selected observation and its gate separately, using only the recorded states of direct prerequisites. | A ready job need not have launched, and a blocked job is not an observed skip. |
| `src/Trace.res` | Walk either direction from a selected job, retaining one shortest witness per included job with deterministic tie-breaking. | A witness is a dependency path, not a proven historical cause, critical path or time estimate. |

Digests are over the bytes consumed by the CLI. Replaying a manifest checks
the map and page digests in order before using them. The manifest is not a
signature, an attestation, or a substitute for keeping trusted copies of the
original files. The [capture guide](actions-import.md) has the exact format and
failure cases.

## Where the two answers diverge

```mermaid
flowchart LR
    F["test: observed failure"] --> P["publish: observed unknown"]
    W["scan: observed running"] --> P
    P --> A["archive: observed unknown"]
    P -. "direct gate" .-> PB["blocked by test; awaiting scan"]
    A -. "direct gate" .-> AW["waiting for publish"]
```

For an all-success gate, one recorded unsuccessful completion suffices to
block it, even if a different prerequisite is still unfinished. An
all-settled gate waits for all prerequisites to reach a recorded terminal
state. A zero-prerequisite job is ready by the model; that is not evidence of
execution. A recorded success remains a success even when the supplied
prerequisites would not explain it, because the saved model may lack scheduler
context. Conversely, the hypothetical `publish` above stays unknown even
though its gate is blocked.

The [graph rules](graph.md) explain deterministic validation. The
[snapshot contract](snapshot.md) specifies reports and errors. An attempt
comparison requires equivalent logical topology; changed dependencies or
gate conditions are incompatibilities, not recoveries. Bottlenecks rank
sets of directly affected jobs; tracing and ranking do not stand in for a
critical-path analysis.

## Reproduce the recorded-input boundary

From the repository root with a built CLI, inspect one public, saved example,
then compare direct and projected traces:

```sh
sample=examples/actions/grid-logic-release-skip
scratch=$(mktemp -d)
node bin/runnel.mjs list-actions-jobs 49079369000 1 "$sample/jobs.json"
node bin/runnel.mjs record-actions 49079369000 1 \
  "$sample/map.json" "$sample/jobs.json" > "$scratch/manifest.json"
node bin/runnel.mjs import-recorded-actions "$scratch/manifest.json" \
  "$sample/map.json" "$sample/jobs.json" > "$scratch/snapshot.json"
node bin/runnel.mjs trace-recorded-actions --text publish-release \
  "$scratch/manifest.json" "$sample/map.json" "$sample/jobs.json" > "$scratch/direct.txt"
node bin/runnel.mjs trace --text "$scratch/snapshot.json" publish-release > "$scratch/projected.txt"
cmp "$scratch/direct.txt" "$scratch/projected.txt"
cat "$scratch/direct.txt"
node bin/runnel.mjs downstream --text "$scratch/snapshot.json" build-assets
rm -rf "$scratch"
```

The example's publish job is *recorded* as skipped. Its gate is *inferred*
to be blocked by the failed build. The files contain a minimal public
projection, not the complete original API response. The same analysis runs
whether you keep a snapshot for later reuse or trace directly from the capture.
The last command follows that reviewed edge in the opposite direction,
starting from the failed build.

## Release gates

- **Clean source:** install the pinned dependencies, run the source tests and demo
  from a fresh checkout, and verify the documented trace above.
- **Consumer path:** pack and install in a separate empty directory, with only
  the compiled CLI and pinned runtime. Check working commands and error exit
  behavior without reaching back into the source tree.
- **Coverage before publishing:** repeat a new-user walkthrough with a
  multi-platform build gate and changed evidence across attempts. Exercise the
  installer on a second supported host and verify exact-commit hosted jobs.
  Do not convert local with-fixture success into cross-platform support claims.
- **Publication:** independently fetch and verify whatever artifact is released,
  check its exact commit and SHA-256, and report origin or signing only if
  separately verified. Neither npm publication nor a hosted run is implied by
  the current local package tests.

### Reproduce the npm tarball

From a clean commit, run `npm ci --ignore-scripts` once to warm your npm
cache, then run `npm --silent run verify:pack`. The verifier uses two
independent clones of that commit, installs the locked dependencies offline,
and packs each clone with its normal build hook. One clone lives under a
path containing a space and the two run in different time zones. It succeeds
only if the tarballs match byte for byte and prints the commit, archive name,
size and SHA-256. The Linux source verification job runs this check too.

This measures reproducibility on one host and toolchain. It is not proof
that builds across platforms match, provenance for a published file, or
a replacement for the separate offline install smoke.

### Versioned preview

The preview declaration names an immutable GitHub prerelease, not a registry
publish. The release workflow first runs the complete source and offline
consumer matrix, builds the Linux package from two independent clones,
checks the digest-bound commit receipt, and compares the pack against a
separate publish-job checkout. Only a verified push to the owned main
branch can publish. A pre-existing conflicting tag or incomplete release
is never overwritten. Verify the checksum before installing the tarball.

### Measure structural sensitivity report scaling

Independent duration alternatives retain complete witness paths and critical-set
changes. Their shared baseline critical set is indexed once; each alternative
indexes its own critical set. Filtering the original topological arrays keeps
reported ordering unchanged and replaces pairwise membership scans with
ordered-set lookups.

From two independently built checkouts, run the benchmark from the newer one:
```sh
node scripts/benchmark-timing-savings.mjs /path/to/old/src/Snapshot.res.mjs
```
The synthetic joined-stage inputs grow from 576 to 4,608 jobs and use 32
alternatives. The benchmark alternates evaluation order, records three raw
wall-clock samples per implementation and verifies equality of the entire
report on every comparison. It is not a timing test of GitHub's actual runners
or a guarantee of a particular acceleration on other workloads.
