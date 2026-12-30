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


// Structural diagnosis only. A direct dependency may still convey a gate
// condition or observed outcome; never remove it from a workflow.
type dependencyAlternative =
  | DirectOnly
  | Indirect(array<string>)
  | BudgetExceeded

let alternateDependency = (graph: t, ~jobId: string, ~prerequisite: string, ~maxEdges: int): result<dependencyAlternative, string> => {
  if maxEdges < 1 || maxEdges > 100000 {
    Error("maxEdges must be 1..100000")
  } else {
    switch graph.nodes->Belt.MutableMap.String.get(jobId) {
    | None => Error("unknown job")
    | Some(entry) =>
      if entry.node.needs->Array.find(id => id == prerequisite) == None {
        Error("not a direct prerequisite")
      } else {
        // Traverse backward from the job, skipping its named direct edge.
        // Parent links point forward toward the job to recover a witness.
        let parent = Belt.MutableMap.String.make()
        parent->Belt.MutableMap.String.set(jobId, jobId)
        let queue = [jobId]
        let cursor = ref(0)
        let examined = ref(0)
        let found = ref(false)
        let exhausted = ref(false)
        while cursor.contents < (queue->Array.length) && !found.contents && !exhausted.contents {
          let here = queue->Belt.Array.getExn(cursor.contents)
          cursor.contents = cursor.contents + 1
          let needs = (graph.nodes->Belt.MutableMap.String.getExn(here)).node.needs
          let i = ref(0)
          while i.contents < (needs->Array.length) && !found.contents && !exhausted.contents {
            let previous = needs->Belt.Array.getExn(i.contents)
            i.contents = i.contents + 1
            if examined.contents >= maxEdges {
              exhausted.contents = true
            } else {
              examined.contents = examined.contents + 1
              if !(here == jobId && previous == prerequisite) && !(parent->Belt.MutableMap.String.has(previous)) {
                parent->Belt.MutableMap.String.set(previous, here)
                queue->Array.push(previous)
                if previous == prerequisite {
                  found.contents = true
                }
              }
            }
          }
        }
        if found.contents {
          let path = [prerequisite]
          let here = ref(prerequisite)
          while here.contents != jobId {
            here.contents = parent->Belt.MutableMap.String.getExn(here.contents)
            path->Array.push(here.contents)
          }
          Ok(Indirect(path))
        } else if exhausted.contents {
          Ok(BudgetExceeded)
        } else {
          Ok(DirectOnly)
        }
      }
    }
  }
}

type shortestAlternative =
  | NoAlternate
  | ShortestAlternate({path: array<string>, shortestPaths: int})
  | AlternativeBudgetExceeded

type pathState = {
  distance: int,
  mutable ways: int,
  parent: string,
}

// Count distinct shortest vertex paths (saturated at two), not gate equivalence.
let shortestAlternate = (graph: t, ~jobId: string, ~prerequisite: string, ~maxEdges: int): result<shortestAlternative, string> => {
  if maxEdges < 1 || maxEdges > 100000 {
    Error("maxEdges must be 1..100000")
  } else {
    switch graph.nodes->Belt.MutableMap.String.get(jobId) {
    | None => Error("unknown job")
    | Some(entry) =>
      if entry.node.needs->Array.find(id => id == prerequisite) == None {
        Error("not a direct prerequisite")
      } else {
        let states = Belt.MutableMap.String.make()
        states->Belt.MutableMap.String.set(prerequisite, {distance: 0, ways: 1, parent: prerequisite})
        let queue = [prerequisite]
        let cursor = ref(0)
        let examined = ref(0)
        let exhausted = ref(false)
        let finished = ref(false)
        while cursor.contents < (queue->Array.length) && !exhausted.contents && !finished.contents {
          let here = queue->Belt.Array.getExn(cursor.contents)
          cursor.contents = cursor.contents + 1
          let state = states->Belt.MutableMap.String.getExn(here)
          switch states->Belt.MutableMap.String.get(jobId) {
          | Some(target) => if state.distance >= target.distance { finished.contents = true }
          | None => ()
          }
          if !finished.contents {
            let edges = (graph.nodes->Belt.MutableMap.String.getExn(here)).dependents
            let i = ref(0)
            while i.contents < (edges->Array.length) && !exhausted.contents {
              let next = edges->Belt.Array.getExn(i.contents)
              i.contents = i.contents + 1
              if examined.contents >= maxEdges {
                exhausted.contents = true
              } else {
                examined.contents = examined.contents + 1
                if !(here == prerequisite && next == jobId) {
                  let distance = state.distance + 1
                  switch states->Belt.MutableMap.String.get(next) {
                  | None =>
                    states->Belt.MutableMap.String.set(next, {distance, ways: state.ways, parent: here})
                    queue->Array.push(next)
                  | Some(other) =>
                    if other.distance == distance {
                      let sum = other.ways + state.ways
                      other.ways = sum > 2 ? 2 : sum
                    }
                  }
                }
              }
            }
          }
        }
        if exhausted.contents {
          Ok(AlternativeBudgetExceeded)
        } else {
          switch states->Belt.MutableMap.String.get(jobId) {
          | None => Ok(NoAlternate)
          | Some(target) =>
            let reverse = [jobId]
            let here = ref(jobId)
            while here.contents != prerequisite {
              here.contents = (states->Belt.MutableMap.String.getExn(here.contents)).parent
              reverse->Array.push(here.contents)
            }
            reverse->Array.reverse
            Ok(ShortestAlternate({path: reverse, shortestPaths: target.ways}))
          }
        }
      }
    }
  }
}

type coverEdge = {jobId: string, prerequisite: string}
type reachabilityCover = {essential: array<coverEdge>, redundant: array<coverEdge>}

// Derived relation only, not a change to any prerequisite or gate condition.
// Bounded to small abstract graphs so a report has predictable cost.
type coverMeasure = {cover: reachabilityCover, ancestorVisits: int}
let reachabilityCoverMeasured = (graph: t): result<coverMeasure, string> => {
  if graph.ordered->Array.length > 128 {
    Error("reachability cover is limited to 128 vertices")
  } else {
    let closure = Belt.MutableMap.String.make()
    let positions = Belt.MutableMap.String.make()
    graph.ordered->Array.forEachWithIndex((id, index) =>
      positions->Belt.MutableMap.String.set(id, index)
    )
    let ancestorVisits = ref(0)
    let essential = []
    let redundant = []
    graph.ordered->Array.forEach(id => {
      let needs = (graph.nodes->Belt.MutableMap.String.getExn(id)).node.needs
      // Descending topological order puts possible intermediate ancestors
      // before the direct edges they make redundant. A covered predecessor
      // contributes nothing new: its entire ancestor set is already covered.
      let ordered = needs->Belt.SortArray.stableSortBy((a, b) =>
        (positions->Belt.MutableMap.String.getExn(b)) - (positions->Belt.MutableMap.String.getExn(a))
      )
      let covered = Belt.MutableMap.String.make()
      let indirect = Belt.MutableMap.String.make()
      ordered->Array.forEach(parent => {
        if covered->Belt.MutableMap.String.has(parent) {
          indirect->Belt.MutableMap.String.set(parent, true)
        } else {
          covered->Belt.MutableMap.String.set(parent, true)
          (closure->Belt.MutableMap.String.getExn(parent))->Array.forEach(ancestor => {
            ancestorVisits.contents = ancestorVisits.contents + 1
            covered->Belt.MutableMap.String.set(ancestor, true)
          })
        }
      })
      // Preserve the public canonical edge ordering.
      needs->Array.forEach(parent => {
        let edge = {jobId: id, prerequisite: parent}
        if indirect->Belt.MutableMap.String.has(parent) {
          redundant->Array.push(edge)
        } else {
          essential->Array.push(edge)
        }
      })
      closure->Belt.MutableMap.String.set(id, covered->Belt.MutableMap.String.keysToArray)
    })
    Ok({cover: {essential, redundant}, ancestorVisits: ancestorVisits.contents})
  }
}

let reachabilityCover = graph => switch reachabilityCoverMeasured(graph) {
  | Ok(result) => Ok(result.cover)
  | Error(reason) => Error(reason)
}

