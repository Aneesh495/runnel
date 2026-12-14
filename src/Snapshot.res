let jobKeys = ["id", "needs", "condition", "observation"]

let field = (obj, name, decode) => Dict.get(obj, name)->Option.flatMap(decode)

let strictObject = (value, path, allowed): result<dict<JSON.t>, string> =>
  switch JSON.Decode.object(value) {
  | None => Error(path ++ ": expected an object")
  | Some(obj) =>
    switch Dict.keysToArray(obj)->Array.find(key => !(allowed->Array.includes(key))) {
    | Some(key) => Error(path ++ ": unexpected field " ++ JSON.stringify(JSON.Encode.string(key)))
    | None => Ok(obj)
    }
  }

let mapIndexed = (items: array<'a>, decode: ('a, int) => result<'b, string>) => {
  let values = []
  let problem = ref(None)
  let index = ref(0)
  while index.contents < items->Array.length && problem.contents == None {
    switch decode(items->Belt.Array.getExn(index.contents), index.contents) {
    | Ok(value) => values->Array.push(value)
    | Error(message) => problem.contents = Some(message)
    }
    index.contents = index.contents + 1
  }
  switch problem.contents {
  | Some(message) => Error(message)
  | None => Ok(values)
  }
}

let indexedPath = (path, index) => path ++ "[" ++ Int.toString(index) ++ "]"

let decodeNeeds = (obj, path) => {
  let path = path ++ ".needs"
  switch field(obj, "needs", JSON.Decode.array) {
  | None => Error(path ++ ": expected an array")
  | Some(items) =>
    items->mapIndexed((value, index) =>
      switch JSON.Decode.string(value) {
      | Some(id) if id != "" => Ok(id)
      | _ => Error(indexedPath(path, index) ++ ": expected a nonempty job ID")
      }
    )
  }
}

let decodeCondition = (obj, path): result<Gate.condition, string> =>
  switch field(obj, "condition", JSON.Decode.string) {
  | Some("all-succeeded") => Ok(AllSucceeded)
  | Some("all-settled") => Ok(AllSettled)
  | _ => Error(path ++ ".condition: expected all-succeeded or all-settled")
  }

let decodeObservation = (obj, path): result<Gate.observation, string> =>
  switch field(obj, "observation", JSON.Decode.string) {
  | Some("unknown") => Ok(Unknown)
  | Some("queued") => Ok(Queued)
  | Some("running") => Ok(Running)
  | Some("success") => Ok(Complete(Success))
  | Some("failure") => Ok(Complete(Failure))
  | Some("cancelled") => Ok(Complete(Cancelled))
  | Some("skipped") => Ok(Complete(Skipped))
  | _ =>
    Error(
      path ++ ".observation: expected unknown, queued, running, success, failure, cancelled, or skipped",
    )
  }

let decodeJob = (value, index): result<Graph.job, string> => {
  let path = indexedPath("snapshot.jobs", index)
  switch strictObject(value, path, jobKeys) {
  | Error(message) => Error(message)
  | Ok(obj) =>
    switch field(obj, "id", JSON.Decode.string) {
    | Some(id) if id != "" =>
      switch (decodeNeeds(obj, path), decodeCondition(obj, path), decodeObservation(obj, path)) {
      | (Ok(needs), Ok(condition), Ok(observation)) => Ok({id, needs, condition, observation})
      | (Error(message), _, _) | (_, Error(message), _) | (_, _, Error(message)) => Error(message)
      }
    | _ => Error(path ++ ".id: expected a nonempty job ID")
    }
  }
}

let quote = text => JSON.stringify(JSON.Encode.string(text))

let graphMessage = (issue: Graph.issue) =>
  switch issue {
  | EmptyJobId => "graph: a job ID is empty"
  | DuplicateJob(id) => "graph: duplicate job " ++ quote(id)
  | DuplicateDependency({job, needs}) =>
    "graph: " ++ quote(job) ++ " repeats dependency " ++ quote(needs)
  | UnknownDependency({job, needs}) =>
    "graph: " ++ quote(job) ++ " depends on undefined job " ++ quote(needs)
  | CycleRemainder(ids) =>
    "graph: dependency cycle prevents ordering " ++ JSON.stringify(JSON.Encode.stringArray(ids))
  }

let obj = entries => JSON.Encode.object(Dict.fromArray(entries))
let str = JSON.Encode.string

let conclusionName = (state: Gate.conclusion) =>
  switch state {
  | Success => "success"
  | Failure => "failure"
  | Cancelled => "cancelled"
  | Skipped => "skipped"
  }

let observationName = (state: Gate.observation) =>
  switch state {
  | Unknown => "unknown"
  | Queued => "queued"
  | Running => "running"
  | Complete(conclusion) => conclusionName(conclusion)
  }

let encodeGate = (gate: Gate.readiness) =>
  switch gate {
  | Ready => obj([("state", str("ready"))])
  | Waiting(awaiting) =>
    obj([("state", str("waiting")), ("awaiting", JSON.Encode.stringArray(awaiting))])
  | Blocked({by, awaiting}) =>
    let blockers =
      by->Array.map((blocker: Gate.blocker) =>
        obj([("id", str(blocker.id)), ("conclusion", str(conclusionName(blocker.conclusion)))])
      )
    obj([
      ("state", str("blocked")),
      ("by", JSON.Encode.array(blockers)),
      ("awaiting", JSON.Encode.stringArray(awaiting)),
    ])
  }

let encodeReport = (row: Analysis.report) =>
  obj([
    ("id", str(row.id)),
    ("observation", str(observationName(row.observation))),
    ("gate", encodeGate(row.gate)),
  ])

let explainRows = value =>
  switch strictObject(value, "snapshot", ["version", "jobs"]) {
  | Error(message) => Error(message)
  | Ok(root) =>
    switch field(root, "version", JSON.Decode.float) {
    | Some(version) if version == 1.0 =>
      switch field(root, "jobs", JSON.Decode.array) {
      | None => Error("snapshot.jobs: expected an array")
      | Some(entries) =>
        switch entries->mapIndexed(decodeJob) {
        | Error(message) => Error(message)
        | Ok(jobs) =>
          switch Graph.validate(jobs) {
          | Error(issue) => Error(graphMessage(issue))
          | Ok(graph) => Ok(Analysis.explain(graph))
          }
        }
      }
    | _ => Error("snapshot.version: expected the number 1")
    }
  }

let explain = value =>
  explainRows(value)->Result.map(rows => {
    let reports = rows->Array.map(encodeReport)
    obj([("version", JSON.Encode.int(1)), ("jobs", JSON.Encode.array(reports))])
  })

let quotedIds = ids => ids->Array.map(quote)->Array.join(", ")

let renderGate = (gate: Gate.readiness) =>
  switch gate {
  | Ready => "ready"
  | Waiting(awaiting) => "waiting for " ++ quotedIds(awaiting)
  | Blocked({by, awaiting}) =>
    let blockers = by->Array.map((blocker: Gate.blocker) =>
      quote(blocker.id) ++ " (" ++ conclusionName(blocker.conclusion) ++ ")"
    )
    let pending = if awaiting->Array.length == 0 {
      ""
    } else {
      "; awaiting " ++ quotedIds(awaiting)
    }
    "blocked by " ++ blockers->Array.join(", ") ++ pending
  }

let explainText = value =>
  explainRows(value)->Result.map(rows => {
    if rows->Array.length == 0 {
      "No jobs in snapshot."
    } else {
      rows->Array.map((row: Analysis.report) =>
        quote(row.id) ++ ": observed " ++ observationName(row.observation) ++
        "; gate " ++ renderGate(row.gate)
      )->Array.join("\n")
    }
  })
