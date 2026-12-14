/** Convert a complete set of saved Actions job pages and an explicit job mapping
    into a validated Runnel snapshot. No external state is consulted. */
let run: (JSON.t, array<JSON.t>) => result<JSON.t, string>
