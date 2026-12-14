let job = (id, needs, condition, observation): Graph.job => {id, needs, condition, observation}

let jobs = [
  job("publish", ["test", "scan"], Gate.AllSucceeded, Gate.Unknown),
  job("report", ["test", "scan"], Gate.AllSettled, Gate.Complete(Gate.Success)),
  job("test", ["build"], Gate.AllSucceeded, Gate.Complete(Gate.Failure)),
  job("scan", ["build"], Gate.AllSucceeded, Gate.Unknown),
  job("build", [], Gate.AllSucceeded, Gate.Complete(Gate.Success)),
  job("archive", ["publish"], Gate.AllSucceeded, Gate.Unknown),
  job("collect", ["test"], Gate.AllSettled, Gate.Unknown),
]
let reports = jobs->Graph.validate->Belt.Result.getExn->Analysis.explain

let byId = id => reports->Array.find(item => item.Analysis.id == id)->Belt.Option.getExn

let namedCases = () => [
  ("analyzed jobs stay in canonical prerequisite-first order",
    reports->Array.map(item => item.Analysis.id) ==
      ["build", "scan", "test", "collect", "publish", "report", "archive"]),
  ("a successful direct prerequisite opens an all-success gate",
    byId("scan").gate == Gate.Ready && byId("scan").observation == Gate.Unknown),
  ("a blocked gate reports known failures and unresolved prerequisites",
    byId("publish").gate == Gate.Blocked({
      by: [{id: "test", conclusion: Gate.Failure}],
      awaiting: ["scan"],
    })),
  ("observed success stays recorded even when an all-settled gate is waiting",
    byId("report").observation == Gate.Complete(Gate.Success) &&
      byId("report").gate == Gate.Waiting(["scan"])),
  ("a failed prerequisite still opens an all-settled gate",
    byId("collect").gate == Gate.Ready),
  ("an inferred block is not a recorded skip for downstream jobs",
    byId("archive").gate == Gate.Waiting(["publish"]) &&
      byId("publish").observation == Gate.Unknown),
  ("shuffling declarations does not change reports",
    jobs->Belt.Array.reverse->Graph.validate->Belt.Result.getExn->Analysis.explain == reports),
  ("an empty workflow produces no reports",
    []->Graph.validate->Belt.Result.getExn->Analysis.explain == []),
]

let savedRunDemo = () => {
  let publish = byId("publish")
  let archive = byId("archive")
  switch (publish.gate, publish.observation, archive.gate) {
  | (Gate.Blocked({by, awaiting}), Gate.Unknown, Gate.Waiting(archiveAwaiting)) =>
    let blockers = by->Array.map(blocker => blocker.Gate.id)->Array.join(", ")
    let unsettled = awaiting->Array.join(", ")
    let downstream = archiveAwaiting->Array.join(", ")
    "publish: blocked by " ++ blockers ++ "; awaiting " ++ unsettled ++
    "; no outcome recorded. archive: waiting on " ++ downstream ++ "."
  | _ => "Unexpected analysis for the demo workflow."
  }
}
