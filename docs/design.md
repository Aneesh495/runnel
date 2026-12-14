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

The core now validates a complete dependency graph and classifies an
individual gate. The classifier takes declared prerequisite observations from
its caller; wiring analysis over a saved workflow is still subsequent work.
[Graph validation](graph.md) documents identity and ordering.

- A missing observation is unknown, not cancelled or skipped.
- All-success waits on an unfinished prerequisite and is known blocked by any
  observed unsuccessful conclusion. It still reports other unfinished inputs.
- All-settled requires a terminal observation for every prerequisite, even
  when one has failed. It does not claim this models every provider override.
- A gate with no prerequisites is ready, not proof of dispatch or execution.
- The single-gate classifier preserves the order supplied by its caller. The
  graph boundary canonicalizes prerequisites and offers a stable visit order.

Next: join validated dependencies to their observations, then connect recorded
job evidence to a local file format and a read-only explanation UI.
