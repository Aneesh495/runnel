type job = {
  id: string,
  needs: array<string>,
  condition: Gate.condition,
  observation: Gate.observation,
}

type issue =
  | EmptyJobId
  | DuplicateJob(string)
  | DuplicateDependency({job: string, needs: string})
  | UnknownDependency({job: string, needs: string})
  | CycleRemainder({unresolved: array<string>, witness: array<string>})

type entry = {
  node: job,
  dependents: array<string>,
  mutable remaining: int,
}

type t = {
  nodes: Belt.MutableMap.String.t<entry>,
  ordered: array<string>,
}

let compareId = (a: string, b: string): int => a < b ? -1 : a > b ? 1 : 0

let orderedNodes = (jobs: array<job>) =>
  jobs
  ->Belt.SortArray.stableSortBy((a, b) => compareId(a.id, b.id))
  ->Array.map(node => {...node, needs: node.needs->Belt.SortArray.stableSortBy(compareId)})

// In the stalled remainder, every job still needs at least one other
// unresolved job. Following the first such edge must eventually repeat.
// The prefix can be downstream of the cycle, so keep only the closed part.
let cycleWitness = (nodes: Belt.MutableMap.String.t<entry>, first: string) => {
  let positions = Belt.MutableMap.String.make()
  let path = []
  let current = ref(first)
  while !(positions->Belt.MutableMap.String.has(current.contents)) {
    let id = current.contents
    positions->Belt.MutableMap.String.set(id, path->Array.length)
    path->Array.push(id)
    let entry = nodes->Belt.MutableMap.String.getExn(id)
    current.contents = entry.node.needs
      ->Array.find(needs => (nodes->Belt.MutableMap.String.getExn(needs)).remaining > 0)
      ->Belt.Option.getExn
  }
  let start = positions->Belt.MutableMap.String.getExn(current.contents)
  let witness = path->Belt.Array.slice(~offset=start, ~len=(path->Array.length) - start)
  witness->Array.push(current.contents)
  witness
}

let validate = (jobs: array<job>): result<t, issue> => {
  let canonical = orderedNodes(jobs)
  let nodes = Belt.MutableMap.String.make()
  let issue = ref(None)
  canonical->Array.forEach(node => {
    if issue.contents == None {
      if node.id == "" {
        issue.contents = Some(EmptyJobId)
      } else if nodes->Belt.MutableMap.String.has(node.id) {
        issue.contents = Some(DuplicateJob(node.id))
      } else {
        nodes->Belt.MutableMap.String.set(node.id, {
          node,
          dependents: [],
          remaining: node.needs->Array.length,
        })
      }
    }
  })

  // The complete identity table must exist before any forward edge is looked up.
  canonical->Array.forEach(node => {
    let previous = ref(None)
    node.needs->Array.forEach(prerequisite => {
      if issue.contents == None {
        if previous.contents == Some(prerequisite) {
          issue.contents = Some(DuplicateDependency({job: node.id, needs: prerequisite}))
        } else {
          switch nodes->Belt.MutableMap.String.get(prerequisite) {
          | Some(entry) => entry.dependents->Array.push(node.id)
          | None => issue.contents = Some(UnknownDependency({job: node.id, needs: prerequisite}))
          }
        }
      }
      previous.contents = Some(prerequisite)
    })
  })

  switch issue.contents {
  | Some(problem) => Error(problem)
  | None =>
    // Reuse the output array as a FIFO. Canonical roots and outgoing edges
    // make the order stable without repeatedly re-sorting the frontier.
    let ordered = canonical->Array.filterMap(node =>
      node.needs->Array.length == 0 ? Some(node.id) : None
    )
    let cursor = ref(0)
    while cursor.contents < (ordered->Array.length) {
      let id = ordered->Belt.Array.getExn(cursor.contents)
      cursor.contents = cursor.contents + 1
      let parent = nodes->Belt.MutableMap.String.getExn(id)
      parent.dependents->Array.forEach(next => {
        let entry = nodes->Belt.MutableMap.String.getExn(next)
        entry.remaining = entry.remaining - 1
        if entry.remaining == 0 {
          ordered->Array.push(next)
        }
      })
    }
    if ordered->Array.length == canonical->Array.length {
      Ok({nodes, ordered})
    } else {
      let unresolved = canonical->Array.filterMap(node => {
        let entry = nodes->Belt.MutableMap.String.getExn(node.id)
        entry.remaining > 0 ? Some(node.id) : None
      })
      Error(CycleRemainder({
        unresolved,
        witness: cycleWitness(nodes, unresolved->Belt.Array.getExn(0)),
      }))
    }
  }
}

let order = (graph: t) => graph.ordered->Belt.Array.copy

let job = (graph: t, id: string) =>
  switch graph.nodes->Belt.MutableMap.String.get(id) {
  | None => None
  | Some(entry) => Some({...entry.node, needs: entry.node.needs->Belt.Array.copy})
  }

let observation = (graph: t, id: string) =>
  graph.nodes->Belt.MutableMap.String.get(id)->Option.map(entry => entry.node.observation)

let dependents = (graph: t, id: string) =>
  graph.nodes->Belt.MutableMap.String.get(id)
  ->Option.map(entry => entry.dependents->Belt.Array.copy)
