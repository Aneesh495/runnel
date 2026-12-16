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
