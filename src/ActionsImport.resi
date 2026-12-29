/** Convert a complete set of saved Actions job pages and an explicit job mapping
    into a validated Runnel snapshot. An optional declared attempt must match
    any job-level run_attempt supplied. No external state is consulted. */
let run: (JSON.t, array<JSON.t>, option<float>) => result<JSON.t, string>

/** Compare two captures from one run, joining on mapped logical IDs.
    Optional declarations constrain saved metadata, not authenticity or chronology. */
let compare: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>, option<float>, option<float>) => result<JSON.t, string>

let compareText: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>, option<float>, option<float>) => result<string, string>

/** Encode changed direct affected-job sets from two compatible saved captures. */
let compareImpact: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>, option<float>, option<float>) => result<JSON.t, string>

/** Trace one job with its saved provider rows in both captures, without claiming execution. */
let compareTraces: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>, option<float>, option<float>, string) => result<JSON.t, string>

/** Compare raw saved provider rows separately from normalized observations and gates. */
let compareRows: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>, option<float>, option<float>) => result<JSON.t, string>

/** Render observed changes or direct impact with optional saved metadata coverage. */
let compareRecordedText: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>, option<float>, option<float>, bool) => result<string, string>

/** List observed numeric job identities without interpreting names as graph edges. */
let inventory: (float, float, array<JSON.t>) => result<JSON.t, string>

/** Validate saved pages and emit a single minimal provider-form jobs page.
    Preserve only numeric identity, observations, and job-level attempt tags. */
let project: (float, float, array<JSON.t>) => result<JSON.t, string>

/** Decode canonical UTC timestamps only after validating the exact mapped saved capture. */
let recordedTimeline: (JSON.t, array<JSON.t>, option<float>) => result<JSON.t, string>

/** Compare timing evidence across ordered attempts with equal logical topology. */
let compareRecordedTiming: (JSON.t, array<JSON.t>, JSON.t, array<JSON.t>, float, float) => result<JSON.t, string>

/** Combine observed interval evidence and bounded structural impact only on eligible paired durations. */
let recordedPerformance: (JSON.t, array<JSON.t>, option<float>, int) => result<JSON.t, string>

/** Exact structural critical-route census from eligible intervals in a validated saved capture. */
let recordedCriticalRoutes: (JSON.t, array<JSON.t>, option<float>) => result<JSON.t, string>

/** Exact native cost-response analysis from fully eligible saved provider durations. */
let recordedBudgetFrontier: (JSON.t, array<JSON.t>, option<float>, JSON.t) => result<JSON.t, string>
