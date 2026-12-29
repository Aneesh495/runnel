exception InvalidCapture(string)

let fail = message => throw(InvalidCapture(message))
let require = (condition, message) => if !condition { fail(message) }
let encoded = JSON.Encode.string
let obj = entries => JSON.Encode.object(Dict.fromArray(entries))
let quote = text => JSON.stringify(encoded(text))
let location = (path, index) => path ++ "[" ++ Int.toString(index) ++ "]"

@val @scope("Number")
external safeInteger: float => bool = "isSafeInteger"

let decodeObject = (value, path) =>
  switch JSON.Decode.object(value) {
  | Some(fields) => fields
  | None => fail(path ++ ": expected an object")
  }

let allowed = (fields, keys, path) =>
  fields->Dict.keysToArray->Array.forEach(key =>
    require(keys->Array.includes(key), path ++ ": unexpected field " ++ quote(key))
  )

let pick = (o, key, path) =>
  switch Dict.get(o, key) {
  | Some(value) => value
  | None => fail(path ++ "." ++ key ++ ": missing field")
  }

let number = (o, key, path, minimum) =>
  switch JSON.Decode.float(pick(o, key, path)) {
  | Some(n) if safeInteger(n) && n >= minimum => n
  | _ => fail(path ++ "." ++ key ++ ": expected a safe integer in range")
  }

let array = (value, path) =>
  switch JSON.Decode.array(value) {
  | Some(items) => items
  | None => fail(path ++ ": expected an array")
  }

let string = (value, path) =>
  switch JSON.Decode.string(value) {
  | Some(s) if s != "" => s
  | _ => fail(path ++ ": expected a nonempty string")
  }

let integerKey = value => JSON.stringify(JSON.Encode.float(value))

type observed = {status: string, conclusion: option<string>, snapshot: string}

let decodeObservation = (fields, path): observed => {
  let status = string(pick(fields, "status", path), path ++ ".status")
  let conclusionValue = pick(fields, "conclusion", path)
  let conclusion = if JSON.stringify(conclusionValue) == "null" {
    None
  } else {
    Some(string(conclusionValue, path ++ ".conclusion"))
  }
  let snapshot = switch (status, conclusion) {
  | ("requested" | "queued" | "pending" | "waiting", None) => "queued"
  | ("in_progress", None) => "running"
  | ("completed", Some(("success" | "failure" | "cancelled" | "skipped") as conclusion)) =>
    conclusion
  | ("completed", Some(_)) => "unknown"
  | ("completed", None) => fail(path ++ ".conclusion: completed job needs a conclusion")
  | (_, Some(_)) => fail(path ++ ".conclusion: conclusion must be null before completion")
  | (_, None) => "unknown"
  }
  {status, conclusion, snapshot}
}

type attemptCoverage = {taggedJobs: int, totalJobs: int}

let decodePages = (pages, runId, runLabel, declaredAttempt, includeNames) => {
  // Native callers can bypass the CLI argument parser, including for empty pages.
  require(safeInteger(runId) && runId > 0.0, "declared run ID must be a positive safe integer")
  switch declaredAttempt {
  | Some(attempt) => require(safeInteger(attempt) && attempt > 0.0, "declared attempt must be a positive safe integer")
  | None => ()
  }
  let observations = Belt.MutableMap.String.make()
  let names = Belt.MutableMap.String.make()
  let expected = ref(None)
  let observedAttempt = ref(None)
  let taggedJobs = Belt.MutableSet.String.make()
  require(pages->Array.length != 0, "expected at least one page")

  pages->Array.forEachWithIndex((page, pageIndex) => {
    let pagePath = location("pages", pageIndex)
    let root = decodeObject(page, pagePath)
    let count = number(root, "total_count", pagePath, 0.0)
    switch expected.contents {
    | Some(total) => require(total == count, pagePath ++ ": inconsistent total_count")
    | None => expected.contents = Some(count)
    }
    array(pick(root, "jobs", pagePath), pagePath ++ ".jobs")->Array.forEachWithIndex(
      (job, jobIndex) => {
        let path = location(pagePath ++ ".jobs", jobIndex)
        let fields = decodeObject(job, path)
        let jobId = number(fields, "id", path, 1.0)
        let key = integerKey(jobId)
        require(number(fields, "run_id", path, 1.0) == runId, path ++ ": run_id does not match " ++ runLabel)
        if includeNames {
          switch Dict.get(fields, "name") {
          | None => ()
          | Some(value) =>
            let name = string(value, path ++ ".name")
            switch names->Belt.MutableMap.String.get(key) {
            | Some(previous) =>
              require(name == previous, path ++ ": conflicting names for job " ++ key)
            | None => names->Belt.MutableMap.String.set(key, name)
            }
          }
        }
        switch Dict.get(fields, "run_attempt") {
        | None => ()
        | Some(value) =>
          let attempt = switch JSON.Decode.float(value) {
          | Some(n) if safeInteger(n) && n > 0.0 => n
          | _ => fail(path ++ ".run_attempt: expected a positive safe integer")
          }
          let label = path ++ ".run_attempt (" ++ integerKey(attempt) ++ ")"
          switch declaredAttempt {
          | Some(n) =>
            require(n == attempt, label ++ " does not match declared attempt " ++ integerKey(n))
          | None => ()
          }
          switch observedAttempt.contents {
          | Some(n) =>
            require(n == attempt, label ++ " differs from earlier job run_attempt (" ++ integerKey(n) ++ ")")
          | None => observedAttempt.contents = Some(attempt)
          }
          taggedJobs->Belt.MutableSet.String.add(key)
        }
        let current = decodeObservation(fields, path)
        switch observations->Belt.MutableMap.String.get(key) {
        | Some((_, previous)) =>
          require(previous == current, path ++ ": conflicting observations for job " ++ key)
        | None => observations->Belt.MutableMap.String.set(key, (jobId, current))
        }
      },
    )
  })

  let actual = observations->Belt.MutableMap.String.size
  switch expected.contents {
  | Some(size) if size != Int.toFloat(actual) =>
    let counts = "expected " ++ integerKey(size) ++ " unique observations, found " ++
      Int.toString(actual)
    let remedy = Int.toFloat(actual) < size
      ? "capture is shorter than its advertised total; re-export all pages from the same attempt"
      : "capture exceeds its advertised total; re-export one coherent attempt"
    fail(counts ++ "; " ++ remedy)
  | Some(_) => ()
  | None => fail("expected at least one page")
  }
  (observations, names, observedAttempt.contents, taggedJobs, {taggedJobs: taggedJobs->Belt.MutableSet.String.size, totalJobs: actual})
}

let byNumericJobId = observations =>
  observations->Belt.MutableMap.String.toArray
  ->Belt.SortArray.stableSortBy(((_, (left, _)), (_, (right, _))) =>
    left < right ? -1 : left > right ? 1 : 0
  )

let inventory = (runId, attempt, pages) => {
  try {
    let (observations, names, observedAttempt, _, _) = decodePages(
      pages, runId, "declared run", Some(attempt), true,
    )
    let ordered = byNumericJobId(observations)
    let rows = ordered->Array.map(((key, (id, current))) => {
      let facts = [
        ("job_id", JSON.Encode.float(id)),
        ("status", encoded(current.status)),
        ("conclusion", current.conclusion->Option.mapOr(JSON.Encode.null, encoded)),
      ]
      switch names->Belt.MutableMap.String.get(key) {
      | Some(name) => obj(facts->Array.concat([("name", encoded(name))]))
      | None => obj(facts)
      }
    })
    Ok(obj([
      ("version", JSON.Encode.int(1)),
      ("run_id", JSON.Encode.float(runId)),
      ("declared_attempt", JSON.Encode.float(attempt)),
      ("observed_attempt", observedAttempt->Option.mapOr(JSON.Encode.null, JSON.Encode.float)),
      ("jobs", JSON.Encode.array(rows)),
    ]))
  } catch {
  | InvalidCapture(message) => Error(message)
  }
}

let project = (runId, attempt, pages) => {
  try {
    let (observations, _, observedAttempt, taggedJobs, coverage) = decodePages(
      pages, runId, "declared run", Some(attempt), false,
    )
    let rows = observations->byNumericJobId->Array.map(((key, (id, current))) => {
      let required = [
        ("id", JSON.Encode.float(id)),
        ("run_id", JSON.Encode.float(runId)),
        ("status", encoded(current.status)),
        ("conclusion", current.conclusion->Option.mapOr(JSON.Encode.null, encoded)),
      ]
      switch observedAttempt {
      | Some(value) if taggedJobs->Belt.MutableSet.String.has(key) =>
        obj(required->Array.concat([("run_attempt", JSON.Encode.float(value))]))
      | _ => obj(required)
      }
    })
    Ok(obj([
      ("total_count", JSON.Encode.int(coverage.totalJobs)),
      ("jobs", JSON.Encode.array(rows)),
    ]))
  } catch {
  | InvalidCapture(message) => Error(message)
  }
}

type rowSelection = NoRows | OneRow(string) | AllRows

type savedRow = {jobId: float, observation: observed, attempt: option<float>}

type capture = {
  runId: float,
  snapshot: JSON.t,
  coverage: attemptCoverage,
  savedRows: Belt.MutableMap.String.t<savedRow>,
}

let encodeSavedRow = ({jobId, observation, attempt}: savedRow) =>
  obj([
    ("job_id", JSON.Encode.float(jobId)),
    ("status", encoded(observation.status)),
    ("conclusion", observation.conclusion->Option.mapOr(JSON.Encode.null, encoded)),
    ("saved_run_attempt", attempt->Option.mapOr(JSON.Encode.null, JSON.Encode.float)),
  ])

let decodeCapture = (mapping, pages, declaredAttempt, selection) => {
  try {
    let map = decodeObject(mapping, "map")
    allowed(map, ["version", "run_id", "jobs"], "map")
    require(number(map, "version", "map", 1.0) == 1.0, "map.version: expected 1")
    let runId = number(map, "run_id", "map", 1.0)
    let definitions = array(pick(map, "jobs", "map"), "map.jobs")
    let (observations, _, observedAttempt, taggedJobs, coverage) = decodePages(
      pages, runId, "map.run_id", declaredAttempt, false,
    )
    let savedRows = Belt.MutableMap.String.make()
    let mappings = Belt.MutableSet.String.make()

    let jobs = definitions->Array.mapWithIndex((value, index) => {
      let path = location("map.jobs", index)
      let fields = decodeObject(value, path)
      allowed(fields, ["job_id", "id", "needs", "condition"], path)
      let key = integerKey(number(fields, "job_id", path, 1.0))
      require(!(mappings->Belt.MutableSet.String.has(key)), path ++ ": duplicate mapped job_id " ++ key)
      mappings->Belt.MutableSet.String.add(key)
      let id = string(pick(fields, "id", path), path ++ ".id")
      let state = switch observations->Belt.MutableMap.String.get(key) {
      | Some((jobId, current)) =>
        let keepRow = switch selection {
        | NoRows => false
        | OneRow(selected) => selected == id
        | AllRows => true
        }
        if keepRow {
          let attempt = taggedJobs->Belt.MutableSet.String.has(key) ? observedAttempt : None
          savedRows->Belt.MutableMap.String.set(id, {jobId, observation: current, attempt})
        }
        current.snapshot
      | None =>
        fail(
          path ++ ": missing observation for job " ++ key ++ " (" ++ quote(id) ++
          "); advertised total is satisfied; check the attempt and mapping; absent is not skipped",
        )
      }
      let needs = array(pick(fields, "needs", path), path ++ ".needs")
        ->Array.mapWithIndex((value, index) => string(value, location(path ++ ".needs", index)))
      let condition = string(pick(fields, "condition", path), path ++ ".condition")
      (id, needs, condition, state)
    })
    observations->Belt.MutableMap.String.forEach((key, _) =>
      require(mappings->Belt.MutableSet.String.has(key), "no mapping for observed job " ++ key)
    )
    let rows = jobs->Belt.SortArray.stableSortBy(((left, _, _, _), (right, _, _, _)) =>
      left < right ? -1 : left > right ? 1 : 0
    )->Array.map(((id, needs, condition, state)) =>
      obj([
        ("id", encoded(id)),
        ("needs", JSON.Encode.stringArray(needs->Belt.SortArray.String.stableSort)),
        ("condition", encoded(condition)),
        ("observation", encoded(state)),
      ])
    )
    let snapshot = obj([("version", JSON.Encode.int(1)), ("jobs", JSON.Encode.array(rows))])
    Snapshot.validate(snapshot)->Result.map(() => {runId, snapshot, coverage, savedRows})
  } catch {
  | InvalidCapture(message) => Error(message)
  }
}

let run = (mapping, pages, declaredAttempt) =>
  decodeCapture(mapping, pages, declaredAttempt, NoRows)->Result.map(capture => capture.snapshot)

let compareAttempts = (beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt, selection, render) =>
  switch decodeCapture(beforeMap, beforePages, beforeAttempt, selection) {
  | Error(message) => Error("before: " ++ message)
  | Ok(before) =>
    switch decodeCapture(afterMap, afterPages, afterAttempt, selection) {
    | Error(message) => Error("after: " ++ message)
    | Ok(after) =>
      if before.runId != after.runId {
        Error("attempt comparison requires the same run_id")
      } else {
        render(before, after)
      }
    }
  }

let compare = (beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt) =>
  compareAttempts(beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt, NoRows, (before, after) =>
    Snapshot.compare(before.snapshot, after.snapshot)
  )

let compareText = (beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt) =>
  compareAttempts(beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt, NoRows, (before, after) =>
    Snapshot.compareText(before.snapshot, after.snapshot)
  )

let compareImpact = (beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt) =>
  compareAttempts(beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt, NoRows, (before, after) =>
    Snapshot.compareImpact(before.snapshot, after.snapshot)
  )

let compareTraces = (beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt, id) =>
  compareAttempts(beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt, OneRow(id), (before, after) =>
    Snapshot.compareTraces(before.snapshot, after.snapshot, id)->Result.flatMap(traces =>
      switch (before.savedRows->Belt.MutableMap.String.get(id), after.savedRows->Belt.MutableMap.String.get(id)) {
      | (Some(earlier), Some(later)) =>
        Ok(obj([("traces", traces), ("recorded_rows", obj([("before", encodeSavedRow(earlier)), ("after", encodeSavedRow(later))]))]))
      | _ => Error("missing saved row for job " ++ quote(id))
      }
    )
  )

let compareRows = (beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt) =>
  compareAttempts(beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt, AllRows, (before, after) =>
    Snapshot.compare(before.snapshot, after.snapshot)->Result.map(comparison => {
      let changes = []
      // Snapshot.compare has required matching topology and therefore the same job set.
      before.savedRows->Belt.MutableMap.String.forEach((id, earlier) => {
        let later = after.savedRows->Belt.MutableMap.String.get(id)->Belt.Option.getExn
        if earlier != later {
          changes->Array.push(obj([
            ("id", encoded(id)),
            ("before", encodeSavedRow(earlier)),
            ("after", encodeSavedRow(later)),
          ]))
        }
      })
      obj([("comparison", comparison), ("recorded_row_changes", JSON.Encode.array(changes))])
    })
  )

let coverageText = (coverage: attemptCoverage) =>
  Int.toString(coverage.taggedJobs) ++ "/" ++ Int.toString(coverage.totalJobs) ++ " jobs"

let compareRecordedText = (beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt, impact) =>
  compareAttempts(beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt, NoRows, (before, after) => {
    let beforeCoverage = before.coverage
    let afterCoverage = after.coverage
    let render = impact ? Snapshot.compareImpactText : Snapshot.compareText
    render(before.snapshot, after.snapshot)->Result.map(report => {
      if beforeCoverage.taggedJobs == 0 && afterCoverage.taggedJobs == 0 {
        report
      } else {
        "Saved run_attempt coverage: before " ++ coverageText(beforeCoverage) ++
        "; after " ++ coverageText(afterCoverage) ++ ".\n" ++
        "Matching metadata does not prove execution or authenticity.\n\n" ++ report
      }
    })
  })

// Provider clock conversion accepts only canonical UTC ISO-8601 seconds or
// milliseconds. All validation and association with the reviewed map is native.
type providerDate
@val @scope("Date")
external parseProviderDate: string => float = "parse"
@new
external providerDate: float => providerDate = "Date"
@send
external iso: providerDate => string = "toISOString"
@send
external replaceOnce: (string, string, string) => string = "replace"

type providerClock = {raw: string, ms: float}
type savedClock = {started: option<providerClock>, completed: option<providerClock>}

// Two accepted UTC spellings may denote the same millisecond. Reconcile
// instants, preserving a deterministic actually observed spelling for receipts.
let sameInstant = (left: option<providerClock>, right: option<providerClock>) =>
  switch (left, right) {
  | (None, None) => true
  | (Some(a), Some(b)) => a.ms == b.ms
  | _ => false
  }

let stableClock = (left: option<providerClock>, right: option<providerClock>) =>
  switch (left, right) {
  | (Some(a), Some(b)) => Some(a.raw <= b.raw ? a : b)
  | _ => left
  }

let providerClock = (row, field, path): option<providerClock> =>
  switch Dict.get(row, field) {
  | None => None
  | Some(value) if JSON.stringify(value) == "null" => None
  | Some(value) =>
    let raw = string(value, path ++ "." ++ field)
    let ms = parseProviderDate(raw)
    require(safeInteger(ms) && ms >= 0.0 && ms <= 1000000000000000.0,
      path ++ "." ++ field ++ ": invalid UTC timestamp")
    let canonical = providerDate(ms)->iso
    require(raw == canonical || raw == canonical->replaceOnce(".000Z", "Z"),
      path ++ "." ++ field ++ ": expected canonical UTC ISO timestamp")
    Some({raw, ms})
  }

let recordedTimeline = (mapping, pages, declaredAttempt) =>
  decodeCapture(mapping, pages, declaredAttempt, AllRows)->Result.flatMap(capture => {
    try {
      let clockById = Belt.MutableMap.String.make()
      pages->Array.forEachWithIndex((page, pageIndex) => {
        let pagePath = location("pages", pageIndex)
        let root = decodeObject(page, pagePath)
        array(pick(root, "jobs", pagePath), pagePath ++ ".jobs")->Array.forEachWithIndex((job, jobIndex) => {
          let path = location(pagePath ++ ".jobs", jobIndex)
          let row = decodeObject(job, path)
          let key = integerKey(number(row, "id", path, 1.0))
          let clock: savedClock = {
            started: providerClock(row, "started_at", path),
            completed: providerClock(row, "completed_at", path),
          }
          switch clockById->Belt.MutableMap.String.get(key) {
          | Some(previous) =>
            require(sameInstant(previous.started, clock.started) &&
              sameInstant(previous.completed, clock.completed), path ++ ": conflicting timestamps for job " ++ key)
            clockById->Belt.MutableMap.String.set(key, {
              started: stableClock(previous.started, clock.started),
              completed: stableClock(previous.completed, clock.completed),
            })
          | None => clockById->Belt.MutableMap.String.set(key, clock)
          }
        })
      })
      let entries = capture.savedRows->Belt.MutableMap.String.toArray
      let timingRows = entries->Array.map(((id, row)) => {
        let clock = clockById->Belt.MutableMap.String.getExn(integerKey(row.jobId))
        obj([
          ("id", encoded(id)),
          ("startedMs", clock.started->Option.mapOr(JSON.Encode.null, value => JSON.Encode.float(value.ms))),
          ("completedMs", clock.completed->Option.mapOr(JSON.Encode.null, value => JSON.Encode.float(value.ms))),
        ])
      })
      let saved = entries->Array.map(((id, row)) => {
        let clock = clockById->Belt.MutableMap.String.getExn(integerKey(row.jobId))
        obj([
          ("id", encoded(id)), ("provider_job_id", JSON.Encode.float(row.jobId)),
          ("saved_run_attempt", row.attempt->Option.mapOr(JSON.Encode.null, JSON.Encode.float)),
          ("started_at", clock.started->Option.mapOr(JSON.Encode.null, value => encoded(value.raw))),
          ("completed_at", clock.completed->Option.mapOr(JSON.Encode.null, value => encoded(value.raw))),
        ])
      })
      Snapshot.recordedTimeline(capture.snapshot, obj([
        ("version", JSON.Encode.int(1)), ("jobs", JSON.Encode.array(timingRows)),
      ]))->Result.map(report => obj([
        ("version", JSON.Encode.int(1)), ("run_id", JSON.Encode.float(capture.runId)),
        ("declared_attempt", declaredAttempt->Option.mapOr(JSON.Encode.null, JSON.Encode.float)),
        ("tagged_jobs", JSON.Encode.int(capture.coverage.taggedJobs)),
        ("total_jobs", JSON.Encode.int(capture.coverage.totalJobs)),
        ("saved_rows", JSON.Encode.array(saved)), ("timeline", report),
      ]))
    } catch {
    | InvalidCapture(message) => Error(message)
    }
  })

// Use the same native eligibility authority for every structural analysis.
// Historical receipts keep their original report schema and byte semantics.
let durationEvidence = evidence => {
  let report = decodeObject(evidence, "evidence")
  let timeline = decodeObject(pick(report, "timeline", "evidence"), "timeline")
  let rows = array(pick(timeline, "jobs", "timeline"), "timeline.jobs")
  let eligible = []
  let excluded = []
  let earlyJobs = []
  rows->Array.forEach(row => {
    let fields = decodeObject(row, "timeline.job")
    let id = string(pick(fields, "id", "timeline.job"), "timeline.job.id")
    let observed = string(pick(fields, "observation", "timeline.job"), "timeline.job.observation")
    let duration = JSON.Decode.float(pick(fields, "durationMs", "timeline.job"))
    let early = array(pick(fields, "earlyAgainstKnownPrerequisites", "timeline.job"), "timeline.job.early")
    if early->Array.length > 0 { earlyJobs->Array.push(id) }
    let reason = if observed != "success" && observed != "failure" {
      Some("non-execution-or-unknown-observation")
    } else {
      switch duration {
      | None => Some("missing-interval")
      | Some(ms) if ms > 1000000000.0 => Some("duration-exceeds-model-bound")
      | Some(ms) =>
        eligible->Array.push(obj([("id", encoded(id)), ("durationMs", JSON.Encode.float(ms))]))
        None
      }
    }
    reason->Option.forEach(value => excluded->Array.push(obj([
      ("id", encoded(id)), ("observation", encoded(observed)), ("reason", encoded(value)),
    ])))
  })
  let durations = obj([("version", JSON.Encode.int(1)), ("jobs", JSON.Encode.array(eligible))])
  (timeline, durations, excluded, earlyJobs)
}

// Duration models require eligible terminal execution observations and paired
// clocks. A skipped/cancelled/unknown observation is not a zero-weight job.
let recordedPerformance = (mapping, pages, declaredAttempt, limit) =>
  if limit < 1 || limit > 64 {
    Error("recorded performance: expected candidate limit 1 to 64")
  } else {
    recordedTimeline(mapping, pages, declaredAttempt)->Result.flatMap(evidence =>
      run(mapping, pages, declaredAttempt)->Result.flatMap(snapshot => {
        let (timeline, durations, excluded, earlyJobs) = durationEvidence(evidence)
        Snapshot.criticalPath(snapshot, durations)->Result.flatMap(structural => {
          let impact = excluded->Array.length == 0 ?
            Snapshot.timingImpact(snapshot, durations, limit) : Ok(JSON.Encode.null)
          impact->Result.map(impactReport => {
            let structure = decodeObject(structural, "structural")
            let modeled = JSON.Decode.float(pick(structure, "makespanMs", "structural"))
            let span = JSON.Decode.float(pick(timeline, "observedSpanMs", "timeline"))
            let difference = switch (modeled, span) {
            | (Some(m), Some(s)) if earlyJobs->Array.length == 0 && s >= m => JSON.Encode.float(s -. m)
            | _ => JSON.Encode.null
            }
            obj([
              ("version", JSON.Encode.int(1)), ("model", encoded("recorded-and-structural-performance")),
              ("evidence", evidence), ("snapshot", snapshot), ("eligibleDurations", durations),
              ("excludedDurations", JSON.Encode.array(excluded)), ("earlyAgainstKnownJobs", JSON.Encode.stringArray(earlyJobs)),
              ("structural", structural), ("rankedImpact", impactReport),
              ("observedSpanMinusModelMs", difference),
            ])
          })
        })
      })
    )
  }

// An independent versioned route report for saved captures. Do not change
// the existing performance receipt schema; excluded durations remain unknown.
let recordedCriticalRoutes = (mapping, pages, declaredAttempt) =>
  recordedTimeline(mapping, pages, declaredAttempt)->Result.flatMap(evidence =>
    run(mapping, pages, declaredAttempt)->Result.flatMap(snapshot => {
      let (_, durations, excluded, earlyJobs) = durationEvidence(evidence)
      Snapshot.criticalRoutes(snapshot, durations)->Result.map(routes => obj([
        ("version", JSON.Encode.int(1)), ("model", encoded("recorded-and-structural-critical-routes")),
        ("evidence", evidence), ("snapshot", snapshot), ("eligibleDurations", durations),
        ("excludedDurations", JSON.Encode.array(excluded)),
        ("earlyAgainstKnownJobs", JSON.Encode.stringArray(earlyJobs)), ("routes", routes),
      ]))
    })
  )

// Reuse the capture's native eligibility rules rather than infer missing
// durations or assume skipped jobs ran for zero time.
let recordedBudgetFrontier = (mapping, pages, declaredAttempt, request) =>
  recordedTimeline(mapping, pages, declaredAttempt)->Result.flatMap(evidence =>
    run(mapping, pages, declaredAttempt)->Result.flatMap(snapshot => {
      let (_, durations, excluded, earlyJobs) = durationEvidence(evidence)
      if excluded->Array.length > 0 {
        Error("recorded frontier requires complete eligible duration evidence; skipped or missing jobs are not zero")
      } else {
        Snapshot.timingFrontier(snapshot, durations, request)->Result.map(frontier => obj([
          ("version", JSON.Encode.int(1)),
          ("model", encoded("recorded-structural-budget-frontier")),
          ("evidence", evidence), ("snapshot", snapshot), ("eligibleDurations", durations),
          ("earlyAgainstKnownJobs", JSON.Encode.stringArray(earlyJobs)),
          ("frontier", frontier),
        ]))
      }
    })
  )

// Compare the saved rows, not newly inferred execution. Numeric provider ID
// equality is evidence of identity only, not evidence of another execution.
let compareRecordedTiming = (beforeMap, beforePages, afterMap, afterPages, beforeAttempt, afterAttempt) => {
  if !(safeInteger(beforeAttempt) && safeInteger(afterAttempt) && beforeAttempt > 0.0 && afterAttempt > beforeAttempt) {
    Error("timing comparison requires ordered positive declared attempts")
  } else {
    compareAttempts(beforeMap, beforePages, afterMap, afterPages, Some(beforeAttempt), Some(afterAttempt), NoRows,
      (before, after) => Snapshot.compare(before.snapshot, after.snapshot)->Result.flatMap(_ =>
        recordedTimeline(beforeMap, beforePages, Some(beforeAttempt))->Result.flatMap(left =>
          recordedTimeline(afterMap, afterPages, Some(afterAttempt))->Result.map(right => {
            let beforeReport = decodeObject(left, "before timing")
            let afterReport = decodeObject(right, "after timing")
            let keyed = value => {
              let map = Belt.MutableMap.String.make()
              array(pick(value, "saved_rows", "timing"), "timing.saved_rows")->Array.forEach(row => {
                let fields = decodeObject(row, "timing.saved_rows")
                let id = string(pick(fields, "id", "timing.saved_rows"), "timing.saved_rows.id")
                map->Belt.MutableMap.String.set(id, (row, fields))
              })
              map
            }
            let durations = value => {
              let timeline = decodeObject(pick(value, "timeline", "timing"), "timing.timeline")
              let map = Belt.MutableMap.String.make()
              array(pick(timeline, "jobs", "timing.timeline"), "timing.timeline.jobs")->Array.forEach(row => {
                let fields = decodeObject(row, "timing.timeline.jobs")
                let id = string(pick(fields, "id", "timing.timeline.jobs"), "timing.timeline.jobs.id")
                map->Belt.MutableMap.String.set(id, pick(fields, "durationMs", "timing.timeline.jobs")->JSON.Decode.float)
              })
              map
            }
            let leftRows = keyed(beforeReport)
            let rightRows = keyed(afterReport)
            let leftDuration = durations(beforeReport)
            let rightDuration = durations(afterReport)
            let comparisons = leftRows->Belt.MutableMap.String.toArray->Array.map(((id, (a, av))) => {
              let (b, bv) = rightRows->Belt.MutableMap.String.getExn(id)
              let sameProvider = pick(av, "provider_job_id", "row") == pick(bv, "provider_job_id", "row")
              let oldMs = leftDuration->Belt.MutableMap.String.getExn(id)
              let newMs = rightDuration->Belt.MutableMap.String.getExn(id)
              let delta = switch (oldMs, newMs) {
              | (Some(x), Some(y)) => JSON.Encode.float(y -. x)
              | _ => JSON.Encode.null
              }
              let clock = (fields, key) =>
                JSON.Decode.string(pick(fields, key, "saved timing row"))->Option.map(parseProviderDate)
              let startA = clock(av, "started_at")
              let startB = clock(bv, "started_at")
              let endA = clock(av, "completed_at")
              let endB = clock(bv, "completed_at")
              let offset = (a, b) => switch (a,b) {
              | (Some(x), Some(y)) => JSON.Encode.float(y -. x)
              | _ => JSON.Encode.null
              }
              let interval = switch (startA,startB,endA,endB) {
              | (Some(sa),Some(sb),Some(ea),Some(eb)) if sa == sb && ea == eb => "same-recorded-interval"
              | (Some(_),Some(_),Some(_),Some(_)) => "different-recorded-interval"
              | _ => "incomplete-interval-evidence"
              }
              obj([
                ("id", encoded(id)), ("same_provider_job_id", JSON.Encode.bool(sameProvider)),
                ("intervalEvidence", encoded(interval)),
                ("startedDeltaMs", offset(startA,startB)), ("completedDeltaMs", offset(endA,endB)),
                ("before", a), ("after", b),
                ("beforeDurationMs", oldMs->Option.mapOr(JSON.Encode.null, JSON.Encode.float)),
                ("afterDurationMs", newMs->Option.mapOr(JSON.Encode.null, JSON.Encode.float)),
                ("durationDeltaMs", delta),
              ])
            })
            obj([("version", JSON.Encode.int(1)), ("run_id", JSON.Encode.float(before.runId)),
              ("beforeAttempt", JSON.Encode.float(beforeAttempt)), ("afterAttempt", JSON.Encode.float(afterAttempt)),
              ("before", left), ("after", right), ("jobs", JSON.Encode.array(comparisons))])
          })
        )
      )
    )
  }
}
