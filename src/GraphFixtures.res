module F = Graph

let pending = (id, needs): F.job => {id, needs, condition: Gate.AllSucceeded, observation: Gate.Unknown}

let caseOrder = (jobs, expected) =>
  switch F.validate(jobs) {
  | Ok(graph) => F.order(graph) == expected
  | Error(_) => false
  }

let canonical = () => {
  let graph = [pending("publish", ["mac", "linux"]), pending("mac", ["source"]),
    pending("lint", []), pending("linux", ["source"]), pending("source", [])]
  let reversed = [pending("source", []), pending("linux", ["source"]), pending("lint", []),
    pending("mac", ["source"]), pending("publish", ["linux", "mac"])]
  let expected = ["lint", "source", "linux", "mac", "publish"]
  caseOrder(graph, expected) && caseOrder(reversed, expected)
}

let detached = () => {
  let needs = ["root"]
  switch F.validate([pending("child", needs), pending("root", [])]) {
  | Error(_) => false
  | Ok(graph) =>
    needs[0] = "outside"
    let output = F.order(graph)
    output[0] = "outside"
    switch F.job(graph, "child") {
    | None => false
    | Some(child) =>
      if child.needs != ["root"] {
        false
      } else {
        child.needs[0] = "outside"
        F.order(graph) == ["root", "child"] &&
        F.job(graph, "child") == Some(pending("child", ["root"])) &&
        F.job(graph, "missing") == None
      }
    }
  }
}

let longChain = () => {
  let count = 15000
  let jobs = Belt.Array.makeBy(count, cursor => {
    let n = count - cursor - 1
    pending(n->Int.toString, n == 0 ? [] : [(n - 1)->Int.toString])
  })
  switch F.validate(jobs) {
  | Error(_) => false
  | Ok(graph) =>
    let order = F.order(graph)
    order->Array.length == count &&
    Belt.Array.get(order, 0) == Some("0") &&
    Belt.Array.get(order, count - 1) == Some("14999")
  }
}

let namedCases = (): array<(string, bool)> => [
  ("an empty graph has no jobs", caseOrder([], [])),
  ("forward edges and shuffled input use a stable prerequisite-first order", canonical()),
  ("empty job IDs are rejected", F.validate([pending("", [])]) == Error(F.EmptyJobId)),
  ("duplicate jobs are rejected", F.validate([pending("job", []), pending("job", ["elsewhere"])]) ==
    Error(F.DuplicateJob("job"))),
  ("unknown dependencies are distinct from known jobs with missing observations",
    F.validate([pending("job", ["missing"])]) == Error(F.UnknownDependency({job: "job", needs: "missing"}))),
  ("repeated edges are rejected even when both jobs exist",
    F.validate([pending("a", ["b", "b"]), pending("b", [])]) ==
      Error(F.DuplicateDependency({job: "a", needs: "b"}))),
  ("labels that name JavaScript object properties are still ordinary job IDs",
    caseOrder([pending("constructor", ["__proto__"]), pending("__proto__", [])],
      ["__proto__", "constructor"])),
  ("the first bad reference does not depend on job or prerequisite order",
    F.validate([pending("z", ["d"]), pending("a", ["c", "b"])]) ==
      Error(F.UnknownDependency({job: "a", needs: "b"})) &&
    F.validate([pending("a", ["b", "c"]), pending("z", ["d"])]) ==
      Error(F.UnknownDependency({job: "a", needs: "b"}))),
  ("a self-cycle cannot be evaluated", F.validate([pending("job", ["job"])]) ==
    Error(F.CycleRemainder({unresolved: ["job"], witness: ["job", "job"]}))),
  ("cycle results preserve blocked descendants without mislabeling them as witness vertices",
    F.validate([pending("gate", ["b"]), pending("b", ["a"]), pending("a", ["b"]), pending("ok", [])]) ==
      Error(F.CycleRemainder({unresolved: ["a", "b", "gate"], witness: ["a", "b", "a"]}))),
  ("validated jobs do not borrow mutable caller or result arrays", detached()),
  ("graph validation is iterative for long dependency chains", longChain()),
]
