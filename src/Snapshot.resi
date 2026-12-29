/** Validate a versioned saved snapshot and return its portable explanation. */
let explain: JSON.t => result<JSON.t, string>

/** Render the same validated report for a human reader. */
let explainText: JSON.t => result<string, string>

/** Compare recorded facts and derived gates for two saved graphs with equal topology. */
let compare: (JSON.t, JSON.t) => result<JSON.t, string>

/** Render the same validated comparison, with facts and inferences on separate lines. */
let compareText: (JSON.t, JSON.t) => result<string, string>

/** Report one job and shortest structural witnesses to unresolved or non-successful ancestors. */
let trace: (JSON.t, string) => result<JSON.t, string>

/** Render the two traces for a selected job, only after validating equal topology. */
let compareTraces: (JSON.t, JSON.t, string) => result<JSON.t, string>

/** Render the selected job and the same structural witnesses in terminal-readable groups. */
let traceText: (JSON.t, string) => result<string, string>

/** Validate snapshot structure and topology without generating a report. */
let validate: JSON.t => result<unit, string>

/** Rank direct prerequisites by affected queued or unknown jobs in versioned JSON. */
let bottlenecks: JSON.t => result<JSON.t, string>

/** Render the same ranking as a terminal report. */
let bottlenecksText: JSON.t => result<string, string>

/** Compare direct affected-job sets across snapshots with identical topology. */
let compareImpactText: (JSON.t, JSON.t) => result<string, string>

/** Encode the same impact sets without relying on terminal formatting. */
let compareImpact: (JSON.t, JSON.t) => result<JSON.t, string>

/** Report a job and shortest structural paths to its descendants, with direct gates only. */
let downstream: (JSON.t, string) => result<JSON.t, string>

let downstreamText: (JSON.t, string) => result<string, string>

/** Bounded structural duration model; missing weights remain incomplete, not zero. */
let criticalPath: (JSON.t, JSON.t) => result<JSON.t, string>

/** Independent duration-reduction alternatives on one complete structural baseline. */
let timingSavings: (JSON.t, JSON.t, JSON.t) => result<JSON.t, string>

/** Reconstruct recorded interval evidence without inventing missing observations or timestamps. */
let recordedTimeline: (JSON.t, JSON.t) => result<JSON.t, string>

/** Rank bounded independent zero-duration structural counterfactuals among positive-duration critical jobs. */
let timingImpact: (JSON.t, JSON.t, int) => result<JSON.t, string>

/** Exact decimal critical route multiplicity and participation; missing duration evidence remains incomplete. */
let criticalRoutes: (JSON.t, JSON.t) => result<JSON.t, string>

/** Simultaneous explicit duration reductions, independent and combined savings and exact critical route counts. */
let timingBundle: (JSON.t, JSON.t, JSON.t) => result<JSON.t, string>

/** Exact bounded minimum-makespan acceleration subset under an explicit integer cost budget. */
let timingBudget: (JSON.t, JSON.t, JSON.t) => result<JSON.t, string>

/** Canonical exact nondominated cost-response points under the structural budget. */
let timingFrontier: (JSON.t, JSON.t, JSON.t) => result<JSON.t, string>

/** Recompute and compare a canonical native budget-frontier receipt. */
let verifyTimingFrontier: (JSON.t, JSON.t, JSON.t, JSON.t) => result<JSON.t, string>
