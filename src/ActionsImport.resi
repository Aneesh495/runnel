/** Convert a complete set of saved Actions job pages and an explicit job mapping
    into a validated Runnel snapshot. No external state is consulted. */
let run: (JSON.t, array<JSON.t>) => result<JSON.t, string>

/** Compare two captures from one run, joining on mapped logical IDs.
    Capture order and attempt provenance are supplied by the caller. */
let compare: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>) => result<JSON.t, string>

let compareText: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>) => result<string, string>

/** Compare direct affected-job sets for two complete captures of the same run. */
let compareImpactText: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>) => result<string, string>
