// Exact integer milliseconds within the caller-validated bounded model.
// Unlimited parallelism and mandatory structural predecessors; no live dispatch.
type row = {
  id: string,
  duration: float,
  earliestStart: float,
  earliestFinish: float,
  latestStart: float,
  latestFinish: float,
  slack: float,
}
type analysis = {makespan: float, criticalPath: array<string>, rows: array<row>}
type forward = {duration: float, start: float, finish: float, parent: option<string>}

let analyze = (graph: Graph.t, durations: Belt.MutableMap.String.t<float>): analysis => {
  let ordered = Graph.order(graph)
  let forward = Belt.MutableMap.String.make()
  let latest = Belt.MutableMap.String.make()
  let makespan = ref(0.0)
  let terminal = ref(None)
  ordered->Array.forEach(id => {
    let node = Graph.job(graph, id)->Belt.Option.getExn
    let start = ref(0.0)
    let parent = ref(None)
    node.needs->Array.forEach(dep => {
      let prior: forward = forward->Belt.MutableMap.String.getExn(dep)
      if parent.contents == None || prior.finish > start.contents {
        start.contents = prior.finish
        parent.contents = Some(dep)
      }
    })
    let duration = durations->Belt.MutableMap.String.getExn(id)
    let finish = start.contents +. duration
    forward->Belt.MutableMap.String.set(id, {duration, start: start.contents, finish, parent: parent.contents})
    let children = Graph.dependents(graph, id)->Belt.Option.getExn
    if children->Array.length == 0 {
      if terminal.contents == None || finish > makespan.contents {
        makespan.contents = finish
        terminal.contents = Some(id)
      }
    }
  })
  ordered->Belt.Array.reverse->Array.forEach(id => {
    let children = Graph.dependents(graph, id)->Belt.Option.getExn
    let finish = ref(makespan.contents)
    children->Array.forEach(child => {
      let childStart = latest->Belt.MutableMap.String.getExn(child)
      if childStart < finish.contents { finish.contents = childStart }
    })
    let info: forward = forward->Belt.MutableMap.String.getExn(id)
    latest->Belt.MutableMap.String.set(id, finish.contents -. info.duration)
  })
  let path = []
  let cursor = ref(terminal.contents)
  while cursor.contents != None {
    let id = cursor.contents->Belt.Option.getExn
    path->Array.push(id)
    let info: forward = forward->Belt.MutableMap.String.getExn(id)
    cursor.contents = info.parent
  }
  let rows = ordered->Array.map(id => {
    let info: forward = forward->Belt.MutableMap.String.getExn(id)
    let latestStart = latest->Belt.MutableMap.String.getExn(id)
    {id, duration: info.duration, earliestStart: info.start, earliestFinish: info.finish,
      latestStart, latestFinish: latestStart +. info.duration, slack: latestStart -. info.start}
  })
  {makespan: makespan.contents, criticalPath: path->Belt.Array.reverse, rows}
}
