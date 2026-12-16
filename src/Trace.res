type recorded = {
  id: string,
  conclusion: Gate.conclusion,
  path: array<string>,
}

type unfinishedState = MissingObservation | StillQueued | StillRunning

type unfinished = {
  id: string,
  state: unfinishedState,
  path: array<string>,
}

type report = {
  job: Analysis.report,
  recordedNonSuccess: array<recorded>,
  unfinished: array<unfinished>,
}

let walk = (selected, neighbors) => {
  let parent = Belt.MutableMap.String.make()
  parent->Belt.MutableMap.String.set(selected, selected)
  let queue = [selected]
  let cursor = ref(0)
  while cursor.contents < queue->Array.length {
    let id = queue->Belt.Array.getExn(cursor.contents)
    cursor.contents = cursor.contents + 1
    // Canonical neighbors and a FIFO make the first parent a stable shortest witness.
    neighbors(id)->Array.forEach(next => {
      if !(parent->Belt.MutableMap.String.has(next)) {
        parent->Belt.MutableMap.String.set(next, id)
        queue->Array.push(next)
      }
    })
  }
  (queue, parent)
}

let pathTo = (parent, selected, id) => {
  let path = [id]
  let cursor = ref(id)
  while cursor.contents != selected {
    cursor.contents = parent->Belt.MutableMap.String.getExn(cursor.contents)
    path->Array.push(cursor.contents)
  }
  path->Array.reverse
  path
}

let trace = (graph: Graph.t, selected: string): option<report> =>
  Analysis.forJob(graph, selected)->Option.map(job => {
    let (queue, parent) = walk(selected, id => {
      let node = Graph.job(graph, id)->Belt.Option.getExn
      node.needs
    })
    let recordedNonSuccess = []
    let unfinished = []
    queue->Array.forEach(id => {
      if id != selected {
        let markUnfinished = state =>
          unfinished->Array.push({id, state, path: pathTo(parent, selected, id)})
        switch Graph.observation(graph, id)->Belt.Option.getExn {
        | Complete(Success) => ()
        | Complete(conclusion) =>
          recordedNonSuccess->Array.push({id, conclusion, path: pathTo(parent, selected, id)})
        | Unknown => markUnfinished(MissingObservation)
        | Queued => markUnfinished(StillQueued)
        | Running => markUnfinished(StillRunning)
        }
      }
    })
    {job, recordedNonSuccess, unfinished}
  })

type descendant = {
  job: Analysis.report,
  path: array<string>,
}

type downstreamReport = {
  job: Analysis.report,
  descendants: array<descendant>,
}

let downstream = (graph: Graph.t, selected: string): option<downstreamReport> =>
  Analysis.forJob(graph, selected)->Option.map(job => {
    let (queue, parent) = walk(selected, id => Graph.dependents(graph, id)->Belt.Option.getExn)
    let descendants = queue->Array.filterMap(id =>
      if id == selected {
        None
      } else {
        let job = Analysis.forJob(graph, id)->Belt.Option.getExn
        Some({job, path: pathTo(parent, selected, id)})
      }
    )
    {job, descendants}
  })
