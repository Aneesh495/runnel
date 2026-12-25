// Read-only evidence over recorded, bounded integer timestamps. No inferred jobs.
type stamp = {started: option<float>, completed: option<float>}
type row = {
  id: string,
  observation: Gate.observation,
  started: option<float>,
  completed: option<float>,
  duration: option<float>,
  prerequisitesCompleted: option<float>,
  gapAfterPrerequisites: option<float>,
  missingPrerequisites: array<string>,
  earlyAgainstKnown: array<string>,
}
type event = {time: float, delta: int}
type report = {rows: array<row>, pairedIntervals: int, peakConcurrent: int, observedSpan: option<float>}

let compareEvent = (a: event, b: event) =>
  a.time < b.time ? -1 : a.time > b.time ? 1 : a.delta - b.delta

let analyze = (graph: Graph.t, stamps: Belt.MutableMap.String.t<stamp>): report => {
  let events = []
  let earliest = ref(None)
  let latest = ref(None)
  let paired = ref(0)
  let unknown: stamp = {started: None, completed: None}
  let stampFor = id => stamps->Belt.MutableMap.String.get(id)->Option.getOr(unknown)
  let rows = Graph.order(graph)->Array.map(id => {
    let node = Graph.job(graph, id)->Belt.Option.getExn
    let stamp = stampFor(id)
    let duration = switch (stamp.started, stamp.completed) {
    | (Some(start), Some(finish)) =>
      paired.contents = paired.contents + 1
      if start < finish {
        events->Array.push({time: start, delta: 1})
        events->Array.push({time: finish, delta: -1})
      }
      switch earliest.contents {
      | Some(value) if value <= start => ()
      | _ => earliest.contents = Some(start)
      }
      switch latest.contents {
      | Some(value) if value >= finish => ()
      | _ => latest.contents = Some(finish)
      }
      Some(finish -. start)
    | _ => None
    }
    let missingPrerequisites = []
    let earlyAgainstKnown = []
    let maxCompletion = ref(None)
    node.needs->Array.forEach(dep => {
      let prior = stampFor(dep)
      switch prior.completed {
      | None => missingPrerequisites->Array.push(dep)
      | Some(finish) =>
        switch maxCompletion.contents {
        | Some(value) if value >= finish => ()
        | _ => maxCompletion.contents = Some(finish)
        }
        switch stamp.started {
        | Some(start) if start < finish => earlyAgainstKnown->Array.push(dep)
        | _ => ()
        }
      }
    })
    let prerequisitesCompleted = missingPrerequisites->Array.length == 0 ? maxCompletion.contents : None
    let gapAfterPrerequisites = switch (stamp.started, prerequisitesCompleted) {
    | (Some(start), Some(finish)) if start >= finish => Some(start -. finish)
    | _ => None
    }
    {id, observation: node.observation, started: stamp.started, completed: stamp.completed,
      duration, prerequisitesCompleted, gapAfterPrerequisites, missingPrerequisites, earlyAgainstKnown}
  })
  let active = ref(0)
  let peak = ref(0)
  events->Belt.SortArray.stableSortBy(compareEvent)->Array.forEach(e => {
    active.contents = active.contents + e.delta
    if active.contents > peak.contents { peak.contents = active.contents }
  })
  let observedSpan = switch (earliest.contents, latest.contents) {
  | (Some(start), Some(finish)) => Some(finish -. start)
  | _ => None
  }
  {rows, pairedIntervals: paired.contents, peakConcurrent: peak.contents, observedSpan}
}
