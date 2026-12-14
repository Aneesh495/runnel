type report = {
  id: string,
  observation: Gate.observation,
  gate: Gate.readiness,
}

/** Explain each job's gate in canonical graph order. The recorded outcome
    remains separate, even if it does not agree with the current gate. */
let explain: Graph.t => array<report>

/** Explain one validated job's direct gate, or return None for an unknown ID. */
let forJob: (Graph.t, string) => option<report>
