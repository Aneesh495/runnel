# Validating a saved workflow

A gate can be evaluated only once its prerequisite IDs mean something.
A missing observation for a declared job is useful evidence. A missing job
referenced by a dependency is a malformed graph instead. The validator does
not correct a typo by inventing a job.

## Input contracts

A job contains a nonempty ID, the IDs it explicitly needs, a gate condition,
and the observed status. IDs are case-sensitive and unique. A dependency may
point forward in the input, but it must refer to a declared job and may appear
only once on each dependent job. Validation does not guess why a workflow
provider omitted an observation.

For a diamond where linux and mac both need source, and publish needs both
linux and mac, validation makes it possible to visit publish last even when
it was listed first. The order is for analysis only. It is not evidence that
the workflow dispatched the jobs in that order.

## Deterministic drain

The validator first sorts IDs and prerequisite lists with a locale-independent
string comparison. It builds an index from each prerequisite to its dependents
and counts each job's outstanding edges. Roots enter a FIFO in ID order;
walking a root decrements each dependent, adding it once when its count
reaches zero. Since dependents were inserted in canonical job order, permuting
the original job or edge arrays cannot change the result. The resulting order
is not necessarily the lexicographically smallest topological order.

The drain is iterative. Its queue advances by index rather than shifting all
remaining entries. A balanced map holds one record per job. Together with
sorting, the cost is proportional to sorting the job and prerequisite lists
and performing a logarithmic lookup per edge, with linear graph storage.

If the drain stalls, the remaining IDs are returned in sorted order. Some may
be downstream of a cycle rather than on one. If A and B depend on each other
and publish depends on A, all three are in the remainder. It would be
misleading to draw one witnessed cycle containing all three. Runnel instead
reports one closed witness alongside the full sorted remainder. It starts at
the first remaining ID and follows each job's first remaining prerequisite
until an ID repeats, discarding the noncyclic prefix. Every hop in the witness
means “needs”; the terminal ID repeats the start. This deterministic witness
is not a list of all cycles or necessarily the shortest one.

The validated graph owns its internal arrays. Editing either the input list
or a returned order or job cannot mutate the snapshot the analyzer will read.

## Explaining a saved run

`Analysis.explain` takes a validated graph and emits one report per job in
`Graph.order`. It evaluates each immediate prerequisite from that job's
recorded observation rather than substituting the prerequisite's inferred gate.
For example, if validation failed and signing has no recorded status, publishing
can be blocked while also waiting on signing. If publishing itself has no
recorded status, archiving still waits for publishing; Runnel does not invent
a skipped result. Conversely, an already-recorded success stays intact when
incomplete observations leave the gate waiting. These are snapshot
explanations, not dispatch predictions or a reconstructed event timeline.
