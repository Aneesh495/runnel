type job = {
  id: string,
  needs: array<string>,
  condition: Gate.condition,
  observation: Gate.observation,
}

type issue =
  | EmptyJobId
  | DuplicateJob(string)
  | DuplicateDependency({job: string, needs: string})
  | UnknownDependency({job: string, needs: string})
  | CycleRemainder({unresolved: array<string>, witness: array<string>})

type t

/** Validate graph identity and topology, independently of recorded outcomes. */
let validate: array<job> => result<t, issue>

/** Prerequisite-first order with deterministic ties, not a dispatch schedule. */
let order: t => array<string>

/** Return a detached job with its prerequisites in canonical order. */
let job: (t, string) => option<job>

/** Read an observation without copying the job's dependency list. */
let observation: (t, string) => option<Gate.observation>

/** Return detached, canonically ordered direct dependents, if the job is known. */
let dependents: (t, string) => option<array<string>>


type dependencyAlternative =
  | DirectOnly
  | Indirect(array<string>)
  | BudgetExceeded

/** Find a structural alternate dependency path without mutating the graph.
    This does not establish equivalence of recorded gate outcomes. */
let alternateDependency: (t, ~jobId: string, ~prerequisite: string, ~maxEdges: int) => result<dependencyAlternative, string>

type shortestAlternative =
  | NoAlternate
  | ShortestAlternate({path: array<string>, shortestPaths: int})
  | AlternativeBudgetExceeded

/** Structural shortest alternate path classification. shortestPaths is saturated
    at two; budget exhaustion never claims uniqueness. The direct edge remains
    unchanged, and neither gate equivalence nor timing is inferred. */
let shortestAlternate: (t, ~jobId: string, ~prerequisite: string, ~maxEdges: int) => result<shortestAlternative, string>

type coverEdge = {jobId: string, prerequisite: string}
type reachabilityCover = {essential: array<coverEdge>, redundant: array<coverEdge>}

/** Bounded read-only unweighted reachability cover. Never removes original
    dependencies or asserts equivalence of observed gates, conditions, or timing. */
let reachabilityCover: t => result<reachabilityCover, string>

/** Count ancestor visits in the exact bounded read-only cover computation. */
type coverMeasure = {cover: reachabilityCover, ancestorVisits: int}
let reachabilityCoverMeasured: t => result<coverMeasure, string>
