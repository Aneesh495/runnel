/** Validate a versioned saved snapshot and return its portable explanation. */
let explain: JSON.t => result<JSON.t, string>

/** Render the same validated report for a human reader. */
let explainText: JSON.t => result<string, string>
