module G = Gate

let dependencies: array<G.dependency> = [
  {id: "lint", observation: G.Complete(G.Success)},
  {id: "macos", observation: G.Complete(G.Failure)},
  {id: "windows", observation: G.Unknown},
]

let namedCases = (): array<(string, bool)> => [
  ("independent job is ready", G.classify(G.AllSucceeded, []) == G.Ready),
  ("a green prerequisite permits a start", G.classify(G.AllSucceeded, [
    {id: "linux", observation: G.Complete(G.Success)},
  ]) == G.Ready),
  ("a missing status does not imply failure", G.classify(G.AllSucceeded, [
    {id: "linux", observation: G.Unknown},
  ]) == G.Waiting(["linux"])),
  ("queued and running jobs remain unsettled", G.classify(G.AllSucceeded, [
    {id: "lint", observation: G.Queued},
    {id: "unit", observation: G.Running},
  ]) == G.Waiting(["lint", "unit"])),
  ("observed failure does not hide incomplete evidence", G.classify(G.AllSucceeded, dependencies) ==
    G.Blocked({by: [{id: "macos", conclusion: G.Failure}], awaiting: ["windows"]})),
  ("skip and cancellation are distinct observed blockers", G.classify(G.AllSucceeded, [
    {id: "assets", observation: G.Complete(G.Skipped)},
    {id: "test", observation: G.Complete(G.Cancelled)},
  ]) == G.Blocked({by: [{id: "assets", conclusion: G.Skipped}, {id: "test", conclusion: G.Cancelled}], awaiting: []})),
  ("all-settled waits for the missing observation after a failure", G.classify(G.AllSettled, dependencies) ==
    G.Waiting(["windows"])),
  ("all-settled does not demand success", G.classify(G.AllSettled, [
    {id: "build", observation: G.Complete(G.Failure)},
    {id: "deploy", observation: G.Complete(G.Skipped)},
    {id: "recheck", observation: G.Complete(G.Cancelled)},
  ]) == G.Ready),
]

let demo = (): string =>
  switch G.classify(G.AllSucceeded, dependencies) {
  | G.Blocked({by: [{id, conclusion: G.Failure}], awaiting: [unobserved]}) =>
    `publish cannot pass its gate: ${id} failed; no status recorded for ${unobserved}.`
  | _ => "unexpected fixture result"
  }
