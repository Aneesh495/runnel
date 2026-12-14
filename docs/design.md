# Design

## A useful failure story

A release job depends on three checks. Linux is green, macOS is failed, and
Windows has not reported. Saying "three checks ran" overstates the evidence;
saying "wait for Windows" hides the failure that already rules out this gate.
Runnel keeps both facts and shows which comes from the supplied record.

```text
saved graph and observations
             |
             v
    validate input identity
             |
             v
      typed gate analysis
             |
             v
  deterministic explanation
```

This first increment implements the typed gate analysis for a single job.
It takes a declared gate and distinct prerequisite observations from its
caller; graph validation and file import are subsequent work.

- A missing observation is unknown, not cancelled or skipped.
- All-success waits on an unfinished prerequisite and is known blocked by any
  observed unsuccessful conclusion. It still reports other unfinished inputs.
- All-settled requires a terminal observation for every prerequisite, even
  when one has failed. It does not claim this models every provider override.
- A gate with no prerequisites is ready, not proof of dispatch or execution.
- Output follows input order in this slice. Canonical sorting and causal walks
  belong at the graph boundary.

Next: reject invalid graph IDs and cycles, then connect recorded job evidence
to a local file format and a read-only explanation UI.
