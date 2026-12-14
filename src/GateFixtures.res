open Gate

let dependencies = [
  {id: "lint", observation: Complete(Success)},
  {id: "macos", observation: Complete(Failure)},
  {id: "windows", observation: Unknown},
]

let namedCases = (): array<(string, bool)> => [
  ("independent job is ready", classify(AllSucceeded, []) == Ready),
  ("a green prerequisite permits a start", classify(AllSucceeded, [
    {id: "linux", observation: Complete(Success)},
  ]) == Ready),
  ("a missing status does not imply failure", classify(AllSucceeded, [
    {id: "linux", observation: Unknown},
  ]) == Waiting(["linux"])),
  ("queued and running jobs remain unsettled", classify(AllSucceeded, [
    {id: "lint", observation: Queued},
    {id: "unit", observation: Running},
  ]) == Waiting(["lint", "unit"])),
  ("observed failure does not hide incomplete evidence", classify(AllSucceeded, dependencies) ==
    Blocked({by: [{id: "macos", conclusion: Failure}], awaiting: ["windows"]})),
  ("skip and cancellation are distinct observed blockers", classify(AllSucceeded, [
    {id: "assets", observation: Complete(Skipped)},
    {id: "test", observation: Complete(Cancelled)},
  ]) == Blocked({by: [{id: "assets", conclusion: Skipped}, {id: "test", conclusion: Cancelled}], awaiting: []})),
  ("all-settled waits for the missing observation after a failure", classify(AllSettled, dependencies) ==
    Waiting(["windows"])),
  ("all-settled does not demand success", classify(AllSettled, [
    {id: "build", observation: Complete(Failure)},
    {id: "deploy", observation: Complete(Skipped)},
    {id: "recheck", observation: Complete(Cancelled)},
  ]) == Ready),
]

let demo = (): string =>
  switch classify(AllSucceeded, dependencies) {
  | Blocked({by: [{id, conclusion: Failure}], awaiting: [unobserved]}) =>
    `publish cannot pass its gate: ${id} failed; no status recorded for ${unobserved}.`
  | _ => "unexpected fixture result"
  }
