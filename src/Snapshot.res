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
  | CycleRemainder({unresolved, witness}) =>
    "graph: dependency cycle prevents ordering; cycle witness " ++
    JSON.stringify(JSON.Encode.stringArray(witness)) ++
    "; unresolved jobs " ++ JSON.stringify(JSON.Encode.stringArray(unresolved))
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

let reportFields = (row: Analysis.report) =>
  [
    ("id", str(row.id)),
    ("observation", str(observationName(row.observation))),
    ("gate", encodeGate(row.gate)),
  ]

let encodeReport = row => obj(reportFields(row))

let decodeGraph = value =>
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
          | Ok(graph) => Ok(graph)
          }
        }
      }
    | _ => Error("snapshot.version: expected the number 1")
    }
  }

let validate = value => decodeGraph(value)->Result.map(_ => ())

let explainRows = value => decodeGraph(value)->Result.map(Analysis.explain)

type delta = {
  before: Analysis.report,
  after: Analysis.report,
}

let observationChanged = change => change.before.observation != change.after.observation
let gateChanged = change => change.before.gate != change.after.gate

let compatibleTopology = (before, after) => {
  let beforeIds = Graph.order(before)
  let afterIds = Graph.order(after)
  if beforeIds->Array.length != afterIds->Array.length ||
     beforeIds->Array.some(id => Graph.observation(after, id) == None) {
    Error("incompatible workflow: jobs differ")
  } else {
    let incompatible = beforeIds->Array.findMap(id =>
      switch (Graph.job(before, id), Graph.job(after, id)) {
      | (Some(previous), Some(current)) =>
        // The validated graph sorts dependency IDs, independent of input order.
        if previous.needs != current.needs {
          Some("incompatible workflow: " ++ quote(id) ++ " dependencies differ")
        } else if previous.condition != current.condition {
          Some("incompatible workflow: " ++ quote(id) ++ " condition differs")
        } else {
          None
        }
      | _ => Some("incompatible workflow: jobs differ")
      }
    )
    switch incompatible {
    | Some(message) => Error(message)
    | None => Ok(())
    }
  }
}

let withComparableGraphs = (before, after, render) =>
  switch decodeGraph(before) {
  | Error(message) => Error("before: " ++ message)
  | Ok(beforeGraph) =>
    switch decodeGraph(after) {
    | Error(message) => Error("after: " ++ message)
    | Ok(afterGraph) =>
      compatibleTopology(beforeGraph, afterGraph)->Result.map(() => render(beforeGraph, afterGraph))
    }
  }

let comparisonRows = (before, after) =>
  withComparableGraphs(before, after, (beforeGraph, afterGraph) => {
    // Equal topology gives equal canonical job order on either side.
    let previous = Analysis.explain(beforeGraph)
    let current = Analysis.explain(afterGraph)
    let changes = []
    previous->Array.forEachWithIndex((beforeRow: Analysis.report, index) => {
      let afterRow = current->Belt.Array.getExn(index)
      let change = {before: beforeRow, after: afterRow}
      if observationChanged(change) || gateChanged(change) {
        changes->Array.push(change)
      }
    })
    changes
  })

let encodeDelta = change => {
  let fields = [("id", str(change.before.id))]
  if observationChanged(change) {
    fields->Array.push(("observation", obj([
      ("before", str(observationName(change.before.observation))),
      ("after", str(observationName(change.after.observation))),
    ])))
  }
  if gateChanged(change) {
    fields->Array.push(("gate", obj([
      ("before", encodeGate(change.before.gate)),
      ("after", encodeGate(change.after.gate)),
    ])))
  }
  obj(fields)
}

let compare = (before, after) =>
  comparisonRows(before, after)->Result.map(changes =>
    obj([("version", JSON.Encode.int(1)), ("changes", JSON.Encode.array(changes->Array.map(encodeDelta)))])
  )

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

let renderRow = (row: Analysis.report) =>
  quote(row.id) ++ ": observed " ++ observationName(row.observation) ++
  "; gate " ++ renderGate(row.gate)

let explainText = value =>
  explainRows(value)->Result.map(rows => {
    if rows->Array.length == 0 {
      "No jobs in snapshot."
    } else {
      rows->Array.map(renderRow)->Array.join("\n")
    }
  })


let compareText = (before, after) =>
  comparisonRows(before, after)->Result.map(changes => {
    if changes->Array.length == 0 {
      "No observation or gate changes."
    } else {
      changes->Array.map(change => {
        let lines = [quote(change.before.id) ++ ":"]
        if observationChanged(change) {
          lines->Array.push(
            "  observed: " ++ observationName(change.before.observation) ++ " -> " ++
            observationName(change.after.observation),
          )
        }
        if gateChanged(change) {
          lines->Array.push(
            "  gate: " ++ renderGate(change.before.gate) ++ " -> " ++ renderGate(change.after.gate),
          )
        }
        lines->Array.join("\n")
      })->Array.join("\n")
    }
  })

let traceRows = (value, id) =>
  decodeGraph(value)->Result.flatMap(graph =>
    switch Trace.trace(graph, id) {
    | None => Error("unknown job " ++ quote(id))
    | Some(report) => Ok(report)
    }
  )

let unfinishedName = (state: Trace.unfinishedState) =>
  switch state {
  | MissingObservation => "unknown"
  | StillQueued => "queued"
  | StillRunning => "running"
  }

let encodeTrace = (report: Trace.report) => {
  let recorded = report.recordedNonSuccess->Array.map((row: Trace.recorded) =>
    obj([
      ("id", str(row.id)),
      ("conclusion", str(conclusionName(row.conclusion))),
      ("path", JSON.Encode.stringArray(row.path)),
    ])
  )
  let unfinished = report.unfinished->Array.map((row: Trace.unfinished) =>
    obj([
      ("id", str(row.id)),
      ("observation", str(unfinishedName(row.state))),
      ("path", JSON.Encode.stringArray(row.path)),
    ])
  )
  obj([
    ("version", JSON.Encode.int(1)),
    ("job", encodeReport(report.job)),
    ("recordedNonSuccess", JSON.Encode.array(recorded)),
    ("unfinished", JSON.Encode.array(unfinished)),
  ])
}

let trace = (value, id) => traceRows(value, id)->Result.map(encodeTrace)

let compareTraces = (before, after, id) =>
  withComparableGraphs(before, after, (beforeGraph, afterGraph) =>
    switch (Trace.trace(beforeGraph, id), Trace.trace(afterGraph, id)) {
    | (Some(earlier), Some(later)) =>
      Ok(obj([("before", encodeTrace(earlier)), ("after", encodeTrace(later))]))
    | _ => Error("unknown job " ++ quote(id))
    }
  )->Result.flatMap(result => result)

// Keep every ID quoted, so arrows inside IDs are distinct from path separators.
let renderPath = path => path->Array.map(quote)->Array.join(" -> ")

let traceText = (value, id) =>
  traceRows(value, id)->Result.map((report: Trace.report) => {
    let lines = [renderRow(report.job)]
    if report.recordedNonSuccess->Array.length != 0 {
      lines->Array.push("Recorded non-success:")
      report.recordedNonSuccess->Array.forEach((row: Trace.recorded) =>
        lines->Array.push("  " ++ conclusionName(row.conclusion) ++ ": " ++ renderPath(row.path))
      )
    }
    if report.unfinished->Array.length != 0 {
      lines->Array.push("Unfinished or unknown:")
      report.unfinished->Array.forEach((row: Trace.unfinished) =>
        lines->Array.push("  " ++ unfinishedName(row.state) ++ ": " ++ renderPath(row.path))
      )
    }
    if lines->Array.length == 1 {
      lines->Array.push("No upstream non-success or unfinished observations.")
    }
    lines->Array.join("\n")
  })

let downstreamRows = (value, id) =>
  decodeGraph(value)->Result.flatMap(graph =>
    switch Trace.downstream(graph, id) {
    | Some(report) => Ok(report)
    | None => Error("unknown job " ++ quote(id))
    }
  )

let downstream = (value, id) =>
  downstreamRows(value, id)->Result.map((report: Trace.downstreamReport) => {
    let descendants = report.descendants->Array.map((row: Trace.descendant) => {
      let fields = reportFields(row.job)
      fields->Array.push(("path", JSON.Encode.stringArray(row.path)))
      obj(fields)
    })
    obj([
      ("version", JSON.Encode.int(1)),
      ("job", encodeReport(report.job)),
      ("descendants", JSON.Encode.array(descendants)),
    ])
  })

let downstreamText = (value, id) =>
  downstreamRows(value, id)->Result.map((report: Trace.downstreamReport) => {
    let lines = [renderRow(report.job)]
    if report.descendants->Array.length == 0 {
      lines->Array.push("No downstream jobs in the saved graph.")
    } else {
      lines->Array.push("Downstream jobs (structural paths, not execution evidence):")
      report.descendants->Array.forEach((row: Trace.descendant) => {
        lines->Array.push("  " ++ renderRow(row.job))
        lines->Array.push("    " ++ renderPath(row.path))
      })
    }
    lines->Array.join("\n")
  })

type prerequisiteGroup = {
  id: string,
  observation: Gate.observation,
  affected: array<string>,
}

let addAffected = (groups, id, observation, dependent) =>
  switch groups->Belt.MutableMap.String.get(id) {
  | Some(group) => group.affected->Array.push(dependent)
  | None => groups->Belt.MutableMap.String.set(id, {id, observation, affected: [dependent]})
  }

let compareId = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0

let rankGroups = groups =>
  groups->Belt.MutableMap.String.toArray
  ->Array.map(((_, group)) => group)
  ->Belt.SortArray.stableSortBy((a, b) => b.affected->Array.length - a.affected->Array.length)
  ->Array.map(group => {...group, affected: group.affected->Belt.SortArray.stableSortBy(compareId)})

let renderGroups = (groups, verb, heading, lines) => {
  if groups->Array.length > 0 {
    lines->Array.push(heading)
    groups->Array.forEach(group => {
      lines->Array.push(
        "  " ++ quote(group.id) ++ " (" ++ observationName(group.observation) ++ ") " ++
        verb ++ " " ++ Int.toString(group.affected->Array.length) ++ ": " ++ quotedIds(group.affected),
      )
    })
  }
}

let prerequisiteGroups = (graph, rows: array<Analysis.report>) => {
  let blockers = Belt.MutableMap.String.make()
  let pending = Belt.MutableMap.String.make()
  rows->Array.forEach(row => {
    let addPending = ids =>
      ids->Array.forEach(id =>
        addAffected(pending, id, Graph.observation(graph, id)->Belt.Option.getExn, row.id)
      )
    // Do not infer that a recorded running or completed job has yet to start.
    switch row.observation {
    | Running | Complete(_) => ()
    | Unknown | Queued =>
      switch row.gate {
      | Ready => ()
      | Waiting(awaiting) => addPending(awaiting)
      | Blocked({by, awaiting}) =>
        by->Array.forEach(blocker =>
          addAffected(blockers, blocker.id, Complete(blocker.conclusion), row.id)
        )
        addPending(awaiting)
      }
    }
  })
  (blockers, pending)
}

let rankedPrerequisites = value =>
  decodeGraph(value)->Result.map(graph => {
    let rows = Analysis.explain(graph)
    let (blockers, pending) = prerequisiteGroups(graph, rows)
    (rows->Array.length, rankGroups(blockers), rankGroups(pending))
  })

let bottlenecks = value =>
  rankedPrerequisites(value)->Result.map(((_, blockers, pending)) => {
    let encode = (group: prerequisiteGroup) => obj([
      ("id", str(group.id)),
      ("observation", str(observationName(group.observation))),
      ("affected", JSON.Encode.array(group.affected->Array.map(str))),
    ])
    obj([
      ("version", JSON.Encode.int(1)),
      ("recordedNonSuccess", JSON.Encode.array(blockers->Array.map(encode))),
      ("unfinished", JSON.Encode.array(pending->Array.map(encode))),
    ])
  })

let bottlenecksText = value =>
  rankedPrerequisites(value)->Result.map(((total, blockers, pending)) => {
    if total == 0 {
      "No jobs in snapshot."
    } else if blockers->Array.length == 0 && pending->Array.length == 0 {
      "No unfinished or non-successful direct prerequisites for jobs recorded as queued or unknown."
    } else {
      let lines = ["Direct prerequisites for jobs recorded as queued or unknown:"]
      renderGroups(blockers, "blocks", "Recorded non-success:", lines)
      renderGroups(pending, "awaited by", "Unfinished or unknown:", lines)
      lines->Array.push("Counts cover direct edges only, not elapsed time or historical causes.")
      lines->Array.join("\n")
    }
  })

let affectedBy = (groups, id) =>
  switch groups->Belt.MutableMap.String.get(id) {
  | Some(group) => group.affected
  | None => []
  }

let difference = (left, right) => {
  let other = Belt.MutableSet.String.fromArray(right)
  left->Array.filter(id => !(other->Belt.MutableSet.String.has(id)))
    ->Belt.SortArray.stableSortBy(compareId)
}

type impactChange = {
  id: string,
  beforeCount: int,
  afterCount: int,
  added: array<string>,
  removed: array<string>,
}

let impactChanges = (before, after) => {
  let ids = Belt.MutableSet.String.make()
  before->Belt.MutableMap.String.forEach((id, _) => ids->Belt.MutableSet.String.add(id))
  after->Belt.MutableMap.String.forEach((id, _) => ids->Belt.MutableSet.String.add(id))
  let rows = []
  ids->Belt.MutableSet.String.forEach(id => {
    let previous = affectedBy(before, id)
    let current = affectedBy(after, id)
    let added = difference(current, previous)
    let removed = difference(previous, current)
    if added->Array.length != 0 || removed->Array.length != 0 {
      rows->Array.push({
        id,
        beforeCount: previous->Array.length,
        afterCount: current->Array.length,
        added,
        removed,
      })
    }
  })
  rows
}

let groupedImpactChanges = (before, after) =>
  withComparableGraphs(before, after, (beforeGraph, afterGraph) => {
    let (beforeBlockers, beforePending) = prerequisiteGroups(beforeGraph, Analysis.explain(beforeGraph))
    let (afterBlockers, afterPending) = prerequisiteGroups(afterGraph, Analysis.explain(afterGraph))
    (impactChanges(beforeBlockers, afterBlockers), impactChanges(beforePending, afterPending))
  })

let compareImpact = (before, after) =>
  groupedImpactChanges(before, after)->Result.map(((blockers, pending)) => {
    let encode = (row: impactChange) => obj([
      ("id", str(row.id)),
      ("beforeCount", JSON.Encode.int(row.beforeCount)),
      ("afterCount", JSON.Encode.int(row.afterCount)),
      ("added", JSON.Encode.stringArray(row.added)),
      ("removed", JSON.Encode.stringArray(row.removed)),
    ])
    obj([
      ("recordedNonSuccess", JSON.Encode.array(blockers->Array.map(encode))),
      ("unfinished", JSON.Encode.array(pending->Array.map(encode))),
    ])
  })

let renderImpactChanges = (rows: array<impactChange>, heading, lines) => {
  if rows->Array.length != 0 {
    lines->Array.push(heading)
    rows->Array.forEach(row => {
      let components = [
        "  " ++ quote(row.id) ++ ": " ++ Int.toString(row.beforeCount) ++ " -> " ++
          Int.toString(row.afterCount),
      ]
      if row.added->Array.length != 0 {
        components->Array.push("added " ++ quotedIds(row.added))
      }
      if row.removed->Array.length != 0 {
        components->Array.push("removed " ++ quotedIds(row.removed))
      }
      lines->Array.push(components->Array.join("; "))
    })
  }
}

let compareImpactText = (before, after) =>
  groupedImpactChanges(before, after)->Result.map(((blockers, pending)) => {
    let lines = ["Direct prerequisite impact changes for jobs recorded as queued or unknown:"]
    renderImpactChanges(blockers, "Recorded non-success:", lines)
    renderImpactChanges(pending, "Unfinished or unknown:", lines)
    if lines->Array.length == 1 {
      lines->Array.push("No direct prerequisite impact changes.")
    }
    lines->Array.push("Changes compare direct edge sets, not recorded job transitions or historical causes.")
    lines->Array.join("\n")
  })

@val @scope("Number")
external timingSafeInteger: float => bool = "isSafeInteger"

let decodeDuration = (value, index): result<(string, float), string> => {
  let path = indexedPath("durations.jobs", index)
  switch strictObject(value, path, ["id", "durationMs"]) {
  | Error(message) => Error(message)
  | Ok(row) =>
    switch (field(row, "id", JSON.Decode.string), field(row, "durationMs", JSON.Decode.float)) {
    | (Some(id), Some(ms)) if id != "" && timingSafeInteger(ms) && ms >= 0.0 && ms <= 1000000000.0 =>
      Ok((id, ms))
    | _ => Error(path ++ ": expected nonempty id and integer durationMs from 0 to 1000000000")
    }
  }
}

let decodeTiming = (graph, value) => {
  let ordered = Graph.order(graph)
  if ordered->Array.length > 10000 {
    Error("timing: graph exceeds 10000 jobs")
  } else {
    switch strictObject(value, "durations", ["version", "jobs"]) {
    | Error(message) => Error(message)
    | Ok(root) =>
      switch (field(root, "version", JSON.Decode.float), field(root, "jobs", JSON.Decode.array)) {
      | (Some(version), Some(rows)) if version == 1.0 && rows->Array.length <= 10000 =>
        rows->mapIndexed(decodeDuration)->Result.flatMap(entries => {
          let durations = Belt.MutableMap.String.make()
          let problem = ref(None)
          entries->Array.forEach(((id, ms)) => {
            if problem.contents == None {
              if Graph.job(graph, id) == None {
                problem.contents = Some("durations: unknown job " ++ quote(id))
              } else if durations->Belt.MutableMap.String.has(id) {
                problem.contents = Some("durations: duplicate job " ++ quote(id))
              } else {
                durations->Belt.MutableMap.String.set(id, ms)
              }
            }
          })
          switch problem.contents {
          | Some(message) => Error(message)
          | None =>
            let missing = ordered->Array.filter(id => !(durations->Belt.MutableMap.String.has(id)))
            Ok((durations, missing))
          }
        })
      | _ => Error("durations: expected version 1 and at most 10000 jobs")
      }
    }
  }
}

let criticalPath = (snapshot, durations) => decodeGraph(snapshot)->Result.flatMap(graph =>
  decodeTiming(graph, durations)->Result.map(((weights, missing)) => {
    let common = [("version", JSON.Encode.int(1)),
      ("model", str("unlimited-parallel-structural-duration"))]
    if missing->Array.length > 0 {
      obj(common->Array.concat([("status", str("incomplete")),
        ("missing", JSON.Encode.stringArray(missing)), ("makespanMs", JSON.Encode.null),
        ("criticalPath", JSON.Encode.array([])), ("jobs", JSON.Encode.array([]))]))
    } else {
      let result = Timing.analyze(graph, weights)
      let jobs = result.rows->Array.map((row: Timing.row) => obj([
        ("id", str(row.id)), ("durationMs", JSON.Encode.float(row.duration)),
        ("earliestStartMs", JSON.Encode.float(row.earliestStart)),
        ("earliestFinishMs", JSON.Encode.float(row.earliestFinish)),
        ("latestStartMs", JSON.Encode.float(row.latestStart)),
        ("latestFinishMs", JSON.Encode.float(row.latestFinish)),
        ("slackMs", JSON.Encode.float(row.slack)),
        ("critical", JSON.Encode.bool(row.slack == 0.0)),
      ]))
      obj(common->Array.concat([("status", str("complete")),
        ("missing", JSON.Encode.array([])), ("makespanMs", JSON.Encode.float(result.makespan)),
        ("criticalPath", JSON.Encode.stringArray(result.criticalPath)), ("jobs", JSON.Encode.array(jobs))]))
    }
  })
)

// Exact multiplicity of structural critical routes. Strings are intentional:
// finite DAG path populations can exceed the exact JSON number range.
let criticalRoutes = (snapshot, durations) => decodeGraph(snapshot)->Result.flatMap(graph =>
  decodeTiming(graph, durations)->Result.map(((weights, missing)) => {
    let common = [("version", JSON.Encode.int(1)), ("model", str("unlimited-parallel-structural-critical-routes"))]
    if missing->Array.length > 0 {
      obj(common->Array.concat([("status", str("incomplete")),
        ("missing", JSON.Encode.stringArray(missing)), ("makespanMs", JSON.Encode.null),
        ("criticalRouteCount", JSON.Encode.null), ("jobs", JSON.Encode.array([]))]))
    } else {
      let baseline = Timing.analyze(graph, weights)
      let result = Timing.criticalRouteCensus(graph, baseline)
      obj(common->Array.concat([("status", str("complete")), ("missing", JSON.Encode.array([])),
        ("makespanMs", JSON.Encode.float(baseline.makespan)),
        ("criticalRouteCount", str(BigInt.toString(result.total))),
        ("jobs", JSON.Encode.array(result.jobs->Array.map((row: Timing.routeRow) => obj([
          ("id", str(row.id)), ("criticalRoutesThrough", str(BigInt.toString(row.through))),
          ("mandatory", JSON.Encode.bool(row.mandatory)),
        ]))))]))
    }
  })
)

// Each alternative changes only its declared job, preserving the common baseline.
// It is a different structural model, not a recommendation to change CI.
let timingSavings = (snapshot, durations, alternatives) => decodeGraph(snapshot)->Result.flatMap(graph =>
  decodeTiming(graph, durations)->Result.flatMap(((weights, missing)) =>
    if missing->Array.length > 0 {
      Error("timing savings needs complete duration evidence")
    } else {
      switch strictObject(alternatives, "alternatives", ["version", "jobs"]) {
      | Error(message) => Error(message)
      | Ok(root) =>
        switch (field(root, "version", JSON.Decode.float), field(root, "jobs", JSON.Decode.array)) {
        | (Some(version), Some(rows)) if version == 1.0 && rows->Array.length > 0 && rows->Array.length <= 64 =>
          rows->mapIndexed(decodeDuration)->Result.flatMap(changes => {
            let baseline = Timing.analyze(graph, weights)
            // A common baseline serves every alternative. Indexed membership
            // preserves topological output order without pairwise scans.
            let before = baseline.rows->Array.filter(row => row.Timing.slack == 0.0)->Array.map(row => row.Timing.id)
            let beforeSet = Belt.MutableSet.String.fromArray(before)
            let seen = Belt.MutableMap.String.make()
            let problem = ref(None)
            let outcomes = []
            changes->Array.forEach(((id, ms)) => {
              if problem.contents == None {
                switch weights->Belt.MutableMap.String.get(id) {
                | None => problem.contents = Some("alternative: unknown job " ++ quote(id))
                | Some(previous) =>
                  if seen->Belt.MutableMap.String.has(id) {
                    problem.contents = Some("alternative: duplicate job " ++ quote(id))
                  } else if ms > previous {
                    problem.contents = Some("alternative: replacement duration exceeds baseline for " ++ quote(id))
                  } else {
                    seen->Belt.MutableMap.String.set(id, true)
                    // Reducing a noncritical job cannot alter any longest path:
                    // no longest path contains it, and every other path is unchanged.
                    // A no-op likewise preserves the complete witness and critical set.
                    let unchanged = ms == previous || !(beforeSet->Belt.MutableSet.String.has(id))
                    let result = if unchanged { baseline } else {
                      Timing.analyzeWithOverride(graph, weights, Some((id, ms)))
                    }
                    let after = if unchanged { before } else {
                      result.rows->Array.filter(row => row.Timing.slack == 0.0)->Array.map(row => row.Timing.id)
                    }
                    let afterSet = if unchanged { beforeSet } else { Belt.MutableSet.String.fromArray(after) }
                    outcomes->Array.push(obj([
                      ("id", str(id)), ("baselineDurationMs", JSON.Encode.float(previous)),
                      ("replacementDurationMs", JSON.Encode.float(ms)),
                      ("makespanMs", JSON.Encode.float(result.makespan)),
                      ("savingsMs", JSON.Encode.float(baseline.makespan -. result.makespan)),
                      ("criticalPath", JSON.Encode.stringArray(result.criticalPath)),
                      ("newlyCritical", JSON.Encode.stringArray(unchanged ? [] : after->Array.filter(key => !(beforeSet->Belt.MutableSet.String.has(key))))),
                      ("noLongerCritical", JSON.Encode.stringArray(unchanged ? [] : before->Array.filter(key => !(afterSet->Belt.MutableSet.String.has(key))))),
                    ]))
                  }
                }
              }
            })
            switch problem.contents {
            | Some(message) => Error(message)
            | None => Ok(obj([
                ("version", JSON.Encode.int(1)), ("model", str("independent-structural-duration-alternatives")),
                ("baselineMakespanMs", JSON.Encode.float(baseline.makespan)),
                ("baselineCriticalPath", JSON.Encode.stringArray(baseline.criticalPath)),
                ("alternatives", JSON.Encode.array(outcomes)),
              ]))
            }
          })
        | _ => Error("alternatives: expected version 1 and 1 to 64 jobs")
        }
      }
    }
  )
)

// Rank every positive-duration critical job by exact structural savings;
// materialize independent counterfactual witness paths for the best 64 or fewer.
let timingImpact = (snapshot, durations, limit) => decodeGraph(snapshot)->Result.flatMap(graph =>
  decodeTiming(graph, durations)->Result.flatMap(((weights, missing)) =>
    if limit < 1 || limit > 64 {
      Error("timing impact: expected candidate limit 1 to 64")
    } else if missing->Array.length > 0 {
      Error("timing impact needs complete duration evidence")
    } else {
      let baseline = Timing.analyze(graph, weights)
      let mandatory = Timing.mandatoryCritical(graph, baseline)
      let savings = Timing.zeroDurationSavings(graph, baseline)
      let candidates = baseline.rows->Array.filter(row => row.Timing.slack == 0.0 && row.duration > 0.0)
        ->Belt.SortArray.stableSortBy((left, right) => {
          let a = savings->Belt.MutableMap.String.getExn(left.id)
          let b = savings->Belt.MutableMap.String.getExn(right.id)
          a > b ? -1 : a < b ? 1 :
          left.duration > right.duration ? -1 : left.duration < right.duration ? 1 :
          left.id < right.id ? -1 : left.id > right.id ? 1 : 0
        })
      let mandatoryCount = candidates->Array.filter(row => mandatory->Belt.MutableMap.String.has(row.id))->Array.length
      let selected = candidates->Belt.Array.slice(~offset=0, ~len=min(limit, candidates->Array.length))
      let outcomes = selected->Array.map(row => {
        let (makespan, path) = Timing.counterfactual(graph, weights, row.id, 0.0)
        (row, baseline.makespan -. makespan, path)
      })->Belt.SortArray.stableSortBy(((a, x, _), (b, y, _)) =>
        x > y ? -1 : x < y ? 1 :
        a.duration > b.duration ? -1 : a.duration < b.duration ? 1 :
        a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
      if outcomes->Array.some(((row, actual, _)) =>
        actual != savings->Belt.MutableMap.String.getExn(row.id)
      ) {
        Error("timing impact: exact ranking and reconstructed witness disagree")
      } else {
      Ok(obj([
          ("version", JSON.Encode.int(1)), ("model", str("independent-zero-duration-structural-counterfactuals")),
          ("baselineMakespanMs", JSON.Encode.float(baseline.makespan)),
          ("candidateLimit", JSON.Encode.int(limit)), ("eligibleCriticalJobs", JSON.Encode.int(candidates->Array.length)),
          ("mandatoryCriticalJobs", JSON.Encode.int(mandatoryCount)),
          ("guaranteedZeroJobs", JSON.Encode.int(candidates->Array.length - mandatoryCount)),
          ("exactRankedJobs", JSON.Encode.int(candidates->Array.length)),
          ("evaluatedJobs", JSON.Encode.int(selected->Array.length)),
          ("omittedJobs", JSON.Encode.int(candidates->Array.length - selected->Array.length)),
          ("candidates", JSON.Encode.array(outcomes->Array.map(((row, saving, path)) => obj([
            ("id", str(row.id)), ("durationMs", JSON.Encode.float(row.duration)),
            ("potentialStructuralSavingsMs", JSON.Encode.float(saving)),
            ("counterfactualCriticalPath", JSON.Encode.stringArray(path)),
          ])))),
        ]))
      }
    }
  )
)

// Simultaneous replacements use one shared structural model, not a sum
// of independent counterfactuals. Interaction may have either sign.
let timingBundle = (snapshot, durations, alternatives) => decodeGraph(snapshot)->Result.flatMap(graph =>
  decodeTiming(graph, durations)->Result.flatMap(((weights, missing)) =>
    if missing->Array.length > 0 {
      Error("timing bundle needs complete duration evidence")
    } else {
      switch strictObject(alternatives, "alternatives", ["version", "jobs"]) {
      | Error(message) => Error(message)
      | Ok(root) => switch (field(root, "version", JSON.Decode.float), field(root, "jobs", JSON.Decode.array)) {
        | (Some(version), Some(rows)) if version == 1.0 && rows->Array.length > 0 && rows->Array.length <= 64 =>
          rows->mapIndexed(decodeDuration)->Result.flatMap(changes => {
            let revised = Belt.MutableMap.String.make()
            weights->Belt.MutableMap.String.forEach((id, ms) => revised->Belt.MutableMap.String.set(id, ms))
            let seen = Belt.MutableSet.String.make()
            let problem = ref(None)
            changes->Array.forEach(((id, ms)) => {
              if problem.contents == None {
                switch weights->Belt.MutableMap.String.get(id) {
                | None => problem.contents = Some("alternative: unknown job " ++ quote(id))
                | Some(previous) =>
                  if seen->Belt.MutableSet.String.has(id) {
                    problem.contents = Some("alternative: duplicate job " ++ quote(id))
                  } else if ms > previous {
                    problem.contents = Some("alternative: replacement duration exceeds baseline for " ++ quote(id))
                  } else {
                    seen->Belt.MutableSet.String.add(id)
                    revised->Belt.MutableMap.String.set(id, ms)
                  }
                }
              }
            })
            switch problem.contents {
            | Some(message) => Error(message)
            | None =>
              let baseline = Timing.analyze(graph, weights)
              let combined = Timing.analyze(graph, revised)
              let beforeRoutes = Timing.criticalRouteCensus(graph, baseline)
              let afterRoutes = Timing.criticalRouteCensus(graph, combined)
              let independentTotal = ref(0.0)
              let independent = changes->Array.map(((id, ms)) => {
                let (span, _) = Timing.counterfactual(graph, weights, id, ms)
                let saving = baseline.makespan -. span
                independentTotal.contents = independentTotal.contents +. saving
                obj([("id", str(id)), ("replacementDurationMs", JSON.Encode.float(ms)),
                  ("independentSavingsMs", JSON.Encode.float(saving))])
              })
              let saving = baseline.makespan -. combined.makespan
              Ok(obj([
                ("version", JSON.Encode.int(1)), ("model", str("simultaneous-structural-duration-reductions")),
                ("baselineMakespanMs", JSON.Encode.float(baseline.makespan)),
                ("combinedMakespanMs", JSON.Encode.float(combined.makespan)),
                ("combinedSavingsMs", JSON.Encode.float(saving)),
                ("sumIndependentSavingsMs", JSON.Encode.float(independentTotal.contents)),
                ("interactionMs", JSON.Encode.float(saving -. independentTotal.contents)),
                ("baselineCriticalRouteCount", str(BigInt.toString(beforeRoutes.total))),
                ("combinedCriticalRouteCount", str(BigInt.toString(afterRoutes.total))),
                ("combinedCriticalPath", JSON.Encode.stringArray(combined.criticalPath)),
                ("individual", JSON.Encode.array(independent)),
              ]))
            }
          })
        | _ => Error("alternatives: expected version 1 and 1 to 64 jobs")
        }
      }
    }
  )
)

let decodeTimestamp = (row, key, path) =>
  switch Dict.get(row, key) {
  | Some(value) if JSON.stringify(value) == "null" => Ok(None)
  | Some(value) =>
    switch JSON.Decode.float(value) {
    | Some(ms) if timingSafeInteger(ms) && ms >= 0.0 && ms <= 1000000000000000.0 => Ok(Some(ms))
    | _ => Error(path ++ "." ++ key ++ ": expected null or nonnegative integer ms <= 10^15")
    }
  | None => Error(path ++ "." ++ key ++ ": missing field")
  }

let decodeStamp = (value, index): result<(string, Timeline.stamp), string> => {
  let path = indexedPath("timeline.jobs", index)
  switch strictObject(value, path, ["id", "startedMs", "completedMs"]) {
  | Error(message) => Error(message)
  | Ok(row) =>
    switch (field(row, "id", JSON.Decode.string), decodeTimestamp(row, "startedMs", path),
      decodeTimestamp(row, "completedMs", path)) {
    | (Some(id), Ok(started), Ok(completed)) if id != "" =>
      switch (started, completed) {
      | (Some(start), Some(finish)) if finish < start => Error(path ++ ": completion precedes start")
      | _ => Ok((id, {started, completed}))
      }
    | (_, Error(message), _) | (_, _, Error(message)) => Error(message)
    | _ => Error(path ++ ".id: expected a nonempty job ID")
    }
  }
}

let recordedTimeline = (snapshot, timing) => decodeGraph(snapshot)->Result.flatMap(graph => {
  let ordered = Graph.order(graph)
  if ordered->Array.length > 10000 {
    Error("timeline: graph exceeds 10000 jobs")
  } else {
    switch strictObject(timing, "timeline", ["version", "jobs"]) {
    | Error(message) => Error(message)
    | Ok(root) =>
      switch (field(root, "version", JSON.Decode.float), field(root, "jobs", JSON.Decode.array)) {
      | (Some(version), Some(rows)) if version == 1.0 && rows->Array.length <= 10000 =>
        rows->mapIndexed(decodeStamp)->Result.flatMap(entries => {
          let stamps = Belt.MutableMap.String.make()
          let problem = ref(None)
          entries->Array.forEach(((id, stamp)) => {
            if problem.contents == None {
              if Graph.job(graph, id) == None {
                problem.contents = Some("timeline: unknown job " ++ quote(id))
              } else if stamps->Belt.MutableMap.String.has(id) {
                problem.contents = Some("timeline: duplicate job " ++ quote(id))
              } else {
                stamps->Belt.MutableMap.String.set(id, stamp)
              }
            }
          })
          switch problem.contents {
          | Some(message) => Error(message)
          | None =>
            let report = Timeline.analyze(graph, stamps)
            let number = value => value->Option.mapOr(JSON.Encode.null, JSON.Encode.float)
            let missing = ordered->Array.filter(id => !(stamps->Belt.MutableMap.String.has(id)))
            Ok(obj([
              ("version", JSON.Encode.int(1)), ("model", str("recorded-timing-evidence")),
              ("missingRows", JSON.Encode.stringArray(missing)),
              ("pairedIntervals", JSON.Encode.int(report.pairedIntervals)),
              ("peakConcurrentObserved", JSON.Encode.int(report.peakConcurrent)),
              ("observedSpanMs", number(report.observedSpan)),
              ("jobs", JSON.Encode.array(report.rows->Array.map((row: Timeline.row) => obj([
                ("id", str(row.id)), ("observation", str(observationName(row.observation))),
                ("startedMs", number(row.started)), ("completedMs", number(row.completed)),
                ("durationMs", number(row.duration)),
                ("prerequisitesCompletedMs", number(row.prerequisitesCompleted)),
                ("gapAfterPrerequisitesMs", number(row.gapAfterPrerequisites)),
                ("missingPrerequisiteCompletions", JSON.Encode.stringArray(row.missingPrerequisites)),
                ("earlyAgainstKnownPrerequisites", JSON.Encode.stringArray(row.earlyAgainstKnown)),
              ])))),
            ]))
          }
        })
      | _ => Error("timeline: expected version 1 and at most 10000 jobs")
      }
    }
  }
})


let decodeBudgetOffer = (value, index): result<Timing.purchase, string> => {
  let path = indexedPath("budget.offers", index)
  switch strictObject(value, path, ["id", "durationMs", "cost"]) {
  | Error(message) => Error(message)
  | Ok(row) =>
    switch (field(row, "id", JSON.Decode.string), field(row, "durationMs", JSON.Decode.float), field(row, "cost", JSON.Decode.float)) {
    | (Some(id), Some(ms), Some(cost)) if id != "" && timingSafeInteger(ms) && ms >= 0.0 && ms <= 1000000000.0 &&
        timingSafeInteger(cost) && cost >= 0.0 && cost <= 1000000.0 =>
      Ok({id, replacement: ms, cost})
    | _ => Error(path ++ ": expected nonempty id, integer durationMs 0..1000000000, integer cost 0..1000000")
    }
  }
}

let timingBudgetReport = (snapshot, durations, request, frontierMode) => decodeGraph(snapshot)->Result.flatMap(graph =>
  decodeTiming(graph, durations)->Result.flatMap(((weights, missing)) => {
    let ids = Graph.order(graph)
    let edges = ref(0)
    ids->Array.forEach(id => {
      let job = Graph.job(graph, id)->Belt.Option.getExn
      edges.contents = edges.contents + (job.needs->Array.length)
    })
    if missing->Array.length > 0 {
      Error("timing budget needs complete duration evidence")
    } else if ids->Array.length > 128 || edges.contents > 1024 {
      Error("timing budget: graph exceeds 128 jobs or 1024 dependencies")
    } else {
      switch strictObject(request, "budget", ["version", "budget", "offers"]) {
      | Error(message) => Error(message)
      | Ok(root) => switch (field(root, "version", JSON.Decode.float), field(root, "budget", JSON.Decode.float), field(root, "offers", JSON.Decode.array)) {
        | (Some(version), Some(budget), Some(rows)) if version == 1.0 && timingSafeInteger(budget) && budget >= 0.0 &&
            budget <= 12000000.0 && rows->Array.length <= 12 =>
          rows->mapIndexed(decodeBudgetOffer)->Result.flatMap(offers => {
            let seen = Belt.MutableSet.String.make()
            let problem = ref(None)
            offers->Array.forEach((offer: Timing.purchase) => {
              if problem.contents == None {
                switch weights->Belt.MutableMap.String.get(offer.id) {
                | None => problem.contents = Some("budget: unknown job " ++ quote(offer.id))
                | Some(previous) =>
                  if seen->Belt.MutableSet.String.has(offer.id) {
                    problem.contents = Some("budget: duplicate job " ++ quote(offer.id))
                  } else if offer.replacement > previous {
                    problem.contents = Some("budget: replacement duration exceeds baseline for " ++ quote(offer.id))
                  } else {
                    seen->Belt.MutableSet.String.add(offer.id)
                  }
                }
              }
            })
            switch problem.contents {
            | Some(message) => Error(message)
            | None =>
              if frontierMode {
                let result = Timing.budgetFrontier(graph, weights, offers, budget)
                let canonicalOffers = offers->Belt.SortArray.stableSortBy((a, b) =>
                  a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
                Ok(obj([
                  ("version", JSON.Encode.int(1)),
                  ("model", str("bounded-structural-budget-frontier")),
                  ("budget", JSON.Encode.float(budget)),
                  ("baselineMakespanMs", JSON.Encode.float(result.baselineMakespan)),
                  ("jobs", JSON.Encode.array(ids->Array.map(id => {
                    let job = Graph.job(graph, id)->Belt.Option.getExn
                    obj([("id", str(id)), ("needs", JSON.Encode.stringArray(job.needs)),
                      ("durationMs", JSON.Encode.float(weights->Belt.MutableMap.String.getExn(id)))])
                  }))),
                  ("offers", JSON.Encode.array(canonicalOffers->Array.map((offer: Timing.purchase) =>
                    obj([("id", str(offer.id)), ("durationMs", JSON.Encode.float(offer.replacement)),
                      ("cost", JSON.Encode.float(offer.cost))])))),
                  ("points", JSON.Encode.array(result.points->Array.map((point: Timing.frontierPoint) =>
                    obj([("cost", JSON.Encode.float(point.choice.cost)),
                      ("makespanMs", JSON.Encode.float(point.choice.makespan)),
                      ("savingsMs", JSON.Encode.float(result.baselineMakespan -. point.choice.makespan)),
                      ("selected", JSON.Encode.stringArray(point.choice.selected)),
                      ("criticalPath", JSON.Encode.stringArray(point.choice.criticalPath)),
                      ("cooptimalPortfolios", JSON.Encode.int(point.tied))])))),
                  ("feasiblePortfolios", JSON.Encode.int(result.feasible)),
                  ("modelEvaluations", JSON.Encode.int(result.modelEvaluations)),
                  ("memoHits", JSON.Encode.int(result.memoHits)),
                ]))
              } else {
              let result = Timing.optimizeBudget(graph, weights, offers, budget)
              Ok(obj([
                ("version", JSON.Encode.int(1)),
                ("model", str("bounded-structural-acceleration-portfolio")),
                ("budget", JSON.Encode.float(budget)),
                ("baselineMakespanMs", JSON.Encode.float(result.baselineMakespan)),
                ("optimalMakespanMs", JSON.Encode.float(result.best.makespan)),
                ("savingsMs", JSON.Encode.float(result.baselineMakespan -. result.best.makespan)),
                ("cost", JSON.Encode.float(result.best.cost)),
                ("selected", JSON.Encode.stringArray(result.best.selected)),
                ("criticalPath", JSON.Encode.stringArray(result.best.criticalPath)),
                ("feasiblePortfolios", JSON.Encode.int(result.feasible)),
                ("cooptimalPortfolios", JSON.Encode.int(result.optimal)),
                ("searchWork", obj([
                  ("visitedNodes", JSON.Encode.int(result.work.visited)),
                  ("evaluatedPortfolios", JSON.Encode.int(result.work.evaluated)),
                  ("prunedPortfolios", JSON.Encode.int(result.work.pruned)),
                  ("boundModelEvaluations", JSON.Encode.int(result.work.boundEvaluations)),
                  ("boundMemoHits", JSON.Encode.int(result.work.boundMemoHits)),
                  ("leafModelEvaluations", JSON.Encode.int(result.work.leafEvaluations)),
                  ("leafMemoHits", JSON.Encode.int(result.work.leafMemoHits)),
                  ("countMemoStates", JSON.Encode.int(result.work.countMemoStates)),
                  ("modelEvaluations", JSON.Encode.int(1 + result.work.boundEvaluations + result.work.leafEvaluations)),
                ])),
              ]))
              }
            }
          })
        | _ => Error("budget: expected version 1, integer budget 0..12000000, at most 12 offers")
        }
      }
    }
  })
)

let timingBudget = (snapshot, durations, request) =>
  timingBudgetReport(snapshot, durations, request, false)

let timingFrontier = (snapshot, durations, request) =>
  timingBudgetReport(snapshot, durations, request, true)

let verifyTimingFrontier = (snapshot, durations, request, receipt) =>
  timingFrontier(snapshot, durations, request)->Result.flatMap(expected =>
    if JSON.stringify(expected) == JSON.stringify(receipt) {
      Ok(obj([("version", JSON.Encode.int(1)), ("verified", JSON.Encode.bool(true))]))
    } else {
      Error("frontier receipt differs from the canonical recomputed structural analysis")
    }
  )
