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

// The forward witness is sufficient for scenario ranking; slack needs a separate
// backward pass. An optional override avoids copying the whole duration map.
let forwardModel = (graph: Graph.t, durations: Belt.MutableMap.String.t<float>, override: option<(string, float)>) => {
  let ordered = Graph.order(graph)
  let forward = Belt.MutableMap.String.make()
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
    let duration = switch override {
    | Some((key, replacement)) if key == id => replacement
    | _ => durations->Belt.MutableMap.String.getExn(id)
    }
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
  let path = []
  let cursor = ref(terminal.contents)
  while cursor.contents != None {
    let id = cursor.contents->Belt.Option.getExn
    path->Array.push(id)
    let info: forward = forward->Belt.MutableMap.String.getExn(id)
    cursor.contents = info.parent
  }
  (makespan.contents, path->Belt.Array.reverse, forward)
}

let counterfactual = (graph, durations, id, replacement) => {
  let (makespan, criticalPath, _) = forwardModel(graph, durations, Some((id, replacement)))
  (makespan, criticalPath)
}

let analyzeWithOverride = (graph: Graph.t, durations: Belt.MutableMap.String.t<float>, override): analysis => {
  let ordered = Graph.order(graph)
  let (makespan, criticalPath, forward) = forwardModel(graph, durations, override)
  let latest = Belt.MutableMap.String.make()
  ordered->Belt.Array.reverse->Array.forEach(id => {
    let children = Graph.dependents(graph, id)->Belt.Option.getExn
    let finish = ref(makespan)
    children->Array.forEach(child => {
      let childStart = latest->Belt.MutableMap.String.getExn(child)
      if childStart < finish.contents { finish.contents = childStart }
    })
    let info: forward = forward->Belt.MutableMap.String.getExn(id)
    latest->Belt.MutableMap.String.set(id, finish.contents -. info.duration)
  })
  let rows = ordered->Array.map(id => {
    let info: forward = forward->Belt.MutableMap.String.getExn(id)
    let latestStart = latest->Belt.MutableMap.String.getExn(id)
    {id, duration: info.duration, earliestStart: info.start, earliestFinish: info.finish,
      latestStart, latestFinish: latestStart +. info.duration, slack: latestStart -. info.start}
  })
  {makespan, criticalPath, rows}
}


let analyze = (graph, durations) => analyzeWithOverride(graph, durations, None)

// Every longest source-to-sink path uses only zero-slack vertices and tight
// dependency edges. A vertex lies on all such paths exactly when no critical
// edge skips over its topological index. Virtual source/sink edges account for
// disconnected critical components. Interval differences classify all vertices
// in one graph pass without enumerating or counting the (possibly exponential)
// paths. This is structural timing only, not observed queue or runner behavior.
let mandatoryCritical = (graph: Graph.t, baseline: analysis) => {
  let count = baseline.rows->Array.length
  let positions = Belt.MutableMap.String.make()
  baseline.rows->Array.forEachWithIndex((row, i) =>
    positions->Belt.MutableMap.String.set(row.id, i)
  )
  let delta = Belt.Array.make(count + 1, 0)
  let skip = (left, right) => {
    if left + 1 < right {
      delta[left + 1] = delta->Belt.Array.getExn(left + 1) + 1
      delta[right] = delta->Belt.Array.getExn(right) - 1
    }
  }
  baseline.rows->Array.forEachWithIndex((row, i) => {
    if row.slack == 0.0 {
      let node = Graph.job(graph, row.id)->Belt.Option.getExn
      if node.needs->Array.length == 0 { skip(-1, i) }
      if Graph.dependents(graph, row.id)->Belt.Option.getExn->Array.length == 0 {
        skip(i, count)
      }
      node.needs->Array.forEach(dep => {
        let parentIndex = positions->Belt.MutableMap.String.getExn(dep)
        let parent = baseline.rows->Belt.Array.getExn(parentIndex)
        if parent.slack == 0.0 && parent.earliestFinish == row.earliestStart {
          skip(parentIndex, i)
        }
      })
    }
  })
  let mandatory = Belt.MutableMap.String.make()
  let active = ref(0)
  baseline.rows->Array.forEachWithIndex((row, i) => {
    active.contents = active.contents + delta->Belt.Array.getExn(i)
    if row.slack == 0.0 && active.contents == 0 {
      mandatory->Belt.MutableMap.String.set(row.id, true)
    }
  })
  mandatory
}


// For any topological vertex i, a source-to-sink path avoiding i crosses
// exactly one edge strictly spanning i (including virtual endpoint edges).
// Its maximum possible weight is the longest prefix to that edge's source
// plus the longest suffix from its target. Range maximum updates compute
// every such bypass value in O((V+E) log V) time, O(V) storage.
// For a critical vertex, making its duration zero leaves the best path
// through that vertex at makespan-duration; compare with its best bypass.
let zeroDurationSavings = (graph: Graph.t, baseline: analysis) => {
  let count = baseline.rows->Array.length
  let positions = Belt.MutableMap.String.make()
  baseline.rows->Array.forEachWithIndex((row, i) =>
    positions->Belt.MutableMap.String.set(row.id, i))
  let leaves = ref(1)
  while leaves.contents < count { leaves.contents = leaves.contents * 2 }
  let maxima = Belt.Array.make(2 * leaves.contents, -1.0)
  let rec update = (node, lo, hi, first, stop, value) => {
    if first < hi && stop > lo {
      if first <= lo && hi <= stop {
        if value > maxima->Belt.Array.getExn(node) { maxima[node] = value }
      } else {
        let mid = (lo + hi) / 2
        update(node * 2, lo, mid, first, stop, value)
        update(node * 2 + 1, mid, hi, first, stop, value)
      }
    }
  }
  let offer = (left, right, length) => {
    if left + 1 < right {
      update(1, 0, leaves.contents, left + 1, right, length)
    }
  }
  baseline.rows->Array.forEachWithIndex((row, i) => {
    let node = Graph.job(graph, row.id)->Belt.Option.getExn
    let suffix = baseline.makespan -. row.latestStart
    if node.needs->Array.length == 0 { offer(-1, i, suffix) }
    if Graph.dependents(graph, row.id)->Belt.Option.getExn->Array.length == 0 {
      offer(i, count, row.earliestFinish)
    }
    node.needs->Array.forEach(dep => {
      let parentIndex = positions->Belt.MutableMap.String.getExn(dep)
      let parent = baseline.rows->Belt.Array.getExn(parentIndex)
      offer(parentIndex, i, parent.earliestFinish +. suffix)
    })
  })
  // Propagate greatest ancestor maximum to leaf positions once.
  for i in 1 to leaves.contents - 1 {
    let value = maxima->Belt.Array.getExn(i)
    if value > maxima->Belt.Array.getExn(2 * i) { maxima[2 * i] = value }
    if value > maxima->Belt.Array.getExn(2 * i + 1) { maxima[2 * i + 1] = value }
  }
  let savings = Belt.MutableMap.String.make()
  baseline.rows->Array.forEachWithIndex((row, i) => {
    let bypass = maxima->Belt.Array.getExn(leaves.contents + i)
    let after = max(baseline.makespan -. row.duration, bypass)
    savings->Belt.MutableMap.String.set(row.id, row.slack == 0.0 ? baseline.makespan -. after : 0.0)
  })
  savings
}

// Count all distinct longest source-to-sink vertex paths, rather than just
// one deterministic witness. Each path through a vertex has a unique tight
// prefix and suffix. Bigint preserves exponential counts exactly.
type routeRow = {id: string, through: bigint, mandatory: bool}
type routeCensus = {total: bigint, jobs: array<routeRow>}
let criticalRouteCensus = (graph: Graph.t, baseline: analysis): routeCensus => {
  let byId = Belt.MutableMap.String.make()
  baseline.rows->Array.forEach(row => byId->Belt.MutableMap.String.set(row.id, row))
  let prefixes = Belt.MutableMap.String.make()
  let total = ref(0n)
  baseline.rows->Array.forEach(row => {
    let count = ref(0n)
    if row.slack == 0.0 {
      let node = Graph.job(graph, row.id)->Belt.Option.getExn
      if node.needs->Array.length == 0 { count.contents = 1n }
      node.needs->Array.forEach(dep => {
        let prior: row = byId->Belt.MutableMap.String.getExn(dep)
        if prior.slack == 0.0 && prior.earliestFinish == row.earliestStart {
          count.contents = BigInt.add(count.contents, prefixes->Belt.MutableMap.String.getExn(dep))
        }
      })
      if Graph.dependents(graph, row.id)->Belt.Option.getExn->Array.length == 0 {
        total.contents = BigInt.add(total.contents, count.contents)
      }
    }
    prefixes->Belt.MutableMap.String.set(row.id, count.contents)
  })
  let suffixes = Belt.MutableMap.String.make()
  baseline.rows->Belt.Array.reverse->Array.forEach(row => {
    let count = ref(0n)
    if row.slack == 0.0 {
      let children = Graph.dependents(graph, row.id)->Belt.Option.getExn
      if children->Array.length == 0 { count.contents = 1n }
      children->Array.forEach(child => {
        let next: row = byId->Belt.MutableMap.String.getExn(child)
        if next.slack == 0.0 && row.earliestFinish == next.earliestStart {
          count.contents = BigInt.add(count.contents, suffixes->Belt.MutableMap.String.getExn(child))
        }
      })
    }
    suffixes->Belt.MutableMap.String.set(row.id, count.contents)
  })
  let jobs = baseline.rows->Array.map(row => {
    let through = BigInt.mul(prefixes->Belt.MutableMap.String.getExn(row.id), suffixes->Belt.MutableMap.String.getExn(row.id))
    {id: row.id, through, mandatory: total.contents != 0n && through == total.contents}
  })
  {total: total.contents, jobs}
}


// Bounded portfolio of explicit, independent acceleration offers. Enumerate
// feasible subsets in a canonical exclusion-first order. No CI execution or
// real-world cost inference: both cost and duration are declared inputs.
type purchase = {id: string, replacement: float, cost: float}
type budgetChoice = {makespan: float, cost: float, selected: array<string>, criticalPath: array<string>}
type budgetWitness = {makespan: float, criticalPath: array<string>}
type budgetWork = {
  visited: int, evaluated: int, pruned: int,
  boundEvaluations: int, boundMemoHits: int,
  leafEvaluations: int, leafMemoHits: int, countMemoStates: int,
}
type budgetResult = {baselineMakespan: float, best: budgetChoice, feasible: int, optimal: int, work: budgetWork}

let optimizeBudget = (graph: Graph.t, durations: Belt.MutableMap.String.t<float>, offers: array<purchase>, budget: float): budgetResult => {
  let sorted = offers->Belt.SortArray.stableSortBy((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  let size = sorted->Array.length
  let (baseline, path, _) = forwardModel(graph, durations, None)
  let revised = Belt.MutableMap.String.make()
  let optimistic = Belt.MutableMap.String.make()
  durations->Belt.MutableMap.String.forEach((id, ms) => {
    revised->Belt.MutableMap.String.set(id, ms)
    optimistic->Belt.MutableMap.String.set(id, ms)
  })
  sorted->Array.forEach(offer => optimistic->Belt.MutableMap.String.set(offer.id, offer.replacement))
  let best = ref({makespan: baseline, cost: 0.0, selected: [], criticalPath: path})
  let optimal = ref(0)
  let visited = ref(0)
  let evaluated = ref(0)
  let pruned = ref(0)
  let boundEvaluations = ref(0)
  let boundMemoHits = ref(0)
  let leafEvaluations = ref(0)
  let leafMemoHits = ref(0)
  let countMemoStates = ref(0)
  let countMemo = Belt.MutableMap.String.make()
  let boundMemo = Belt.MutableMap.String.make()
  let leafMemo = Belt.MutableMap.String.make()
  leafMemo->Belt.MutableMap.String.set("", {makespan: baseline, criticalPath: path})
  // If the remaining budget covers the sum of the suffix costs, all its
  // subsets are affordable. Cache that exact closed form by suffix index.
  let suffixCost = Belt.Array.make(size + 1, 0.0)
  let suffixWays = Belt.Array.make(size + 1, 1)
  let suffix = ref(size - 1)
  while suffix.contents >= 0 {
    let i = suffix.contents
    let offer = sorted->Belt.Array.getExn(i)
    suffixCost[i] = offer.cost +. suffixCost->Belt.Array.getExn(i + 1)
    suffixWays[i] = 2 * suffixWays->Belt.Array.getExn(i + 1)
    suffix.contents = i - 1
  }
  // Exact cost-only suffix counts remain valid even for leaves discarded by
  // the objective proof. Cost was validated as an exact integer at the boundary.
  let rec countSuffix = (i, remaining) => {
    let allAffordable = remaining >= suffixCost->Belt.Array.getExn(i)
    let key = Int.toString(i) ++ ":" ++ (allAffordable ? "all" : JSON.stringify(JSON.Encode.float(remaining)))
    switch countMemo->Belt.MutableMap.String.get(key) {
    | Some(count) => count
    | None =>
      let count = if allAffordable {
        suffixWays->Belt.Array.getExn(i)
      } else if i == size {
        1
      } else {
        let offer = sorted->Belt.Array.getExn(i)
        let excluded = countSuffix(i + 1, remaining)
        excluded + (offer.cost <= remaining ? countSuffix(i + 1, remaining -. offer.cost) : 0)
      }
      countMemoStates.contents = countMemoStates.contents + 1
      countMemo->Belt.MutableMap.String.set(key, count)
      count
    }
  }
  // Optimistic durations include every remaining reduction, even if their
  // combined cost would exceed the budget. Because all reductions are
  // non-increasing, the resulting longest-path duration is a sound bound.
  // The effective excluded-ID indices fully describe this optimistic state.
  let lowerBound = key => switch boundMemo->Belt.MutableMap.String.get(key) {
  | Some(value) =>
    boundMemoHits.contents = boundMemoHits.contents + 1
    value
  | None =>
    let (value, _, _) = forwardModel(graph, optimistic, None)
    boundEvaluations.contents = boundEvaluations.contents + 1
    boundMemo->Belt.MutableMap.String.set(key, value)
    value
  }
  // The selected effective indices determine all job durations and the
  // canonical critical-path witness. No-op purchases may share a witness
  // but are still distinct cost/selection leaves for exact tie counting.
  let leafWitness = key => switch leafMemo->Belt.MutableMap.String.get(key) {
  | Some(value) =>
    leafMemoHits.contents = leafMemoHits.contents + 1
    value
  | None =>
    let (makespan, criticalPath, _) = forwardModel(graph, revised, None)
    let value: budgetWitness = {makespan, criticalPath}
    leafEvaluations.contents = leafEvaluations.contents + 1
    leafMemo->Belt.MutableMap.String.set(key, value)
    value
  }
  let rec search = (i, cost, chosen, excludedKey, selectedKey) => {
    visited.contents = visited.contents + 1
    if i == size {
      evaluated.contents = evaluated.contents + 1
      let witness = leafWitness(selectedKey)
      let incumbent = best.contents
      if witness.makespan < incumbent.makespan || (witness.makespan == incumbent.makespan && cost < incumbent.cost) {
        best.contents = {makespan: witness.makespan, cost, selected: chosen, criticalPath: witness.criticalPath}
        optimal.contents = 1
      } else if witness.makespan == incumbent.makespan && cost == incumbent.cost {
        optimal.contents = optimal.contents + 1
      }
    } else {
      // Do not spend a bound evaluation on the last two leaves. Strict
      // pruning only: equal time and equal cost may contain more optima.
      let discard = if i + 1 < size {
        let bound = lowerBound(excludedKey)
        let incumbent = best.contents
        bound > incumbent.makespan || (bound == incumbent.makespan && cost > incumbent.cost)
      } else {
        false
      }
      if discard {
        pruned.contents = pruned.contents + countSuffix(i, budget -. cost)
      } else {
        let offer = sorted->Belt.Array.getExn(i)
        let previous = revised->Belt.MutableMap.String.getExn(offer.id)
        let changes = previous != offer.replacement
        let index = ":" ++ Int.toString(i)
        optimistic->Belt.MutableMap.String.set(offer.id, previous)
        search(i + 1, cost, chosen, changes ? excludedKey ++ index : excludedKey, selectedKey)
        optimistic->Belt.MutableMap.String.set(offer.id, offer.replacement)
        if cost +. offer.cost <= budget {
          revised->Belt.MutableMap.String.set(offer.id, offer.replacement)
          search(i + 1, cost +. offer.cost, chosen->Array.concat([offer.id]), excludedKey,
            changes ? selectedKey ++ index : selectedKey)
          revised->Belt.MutableMap.String.set(offer.id, previous)
        }
      }
    }
  }
  search(0, 0.0, [], "", "")
  let feasible = countSuffix(0, budget)
  {baselineMakespan: baseline, best: best.contents, feasible, optimal: optimal.contents, work: {
    visited: visited.contents, evaluated: evaluated.contents, pruned: pruned.contents,
    boundEvaluations: boundEvaluations.contents, boundMemoHits: boundMemoHits.contents,
    leafEvaluations: leafEvaluations.contents, leafMemoHits: leafMemoHits.contents,
    countMemoStates: countMemoStates.contents,
  }}
}

// A budget response curve has one witness for each nondominated cost/time
// point. Enumerate affordable subsets once: repeated single-budget searches
// would revisit the same effective duration states and their critical paths.
type frontierPoint = {choice: budgetChoice, tied: int}
type frontierResult = {
  baselineMakespan: float, points: array<frontierPoint>, feasible: int,
  modelEvaluations: int, memoHits: int,
}

let budgetFrontier = (graph: Graph.t, durations: Belt.MutableMap.String.t<float>,
    offers: array<purchase>, budget: float): frontierResult => {
  let sorted = offers->Belt.SortArray.stableSortBy((a, b) =>
    a.id < b.id ? -1 : a.id > b.id ? 1 : 0)
  let size = sorted->Array.length
  let (baseline, path, _) = forwardModel(graph, durations, None)
  let revised = Belt.MutableMap.String.make()
  durations->Belt.MutableMap.String.forEach((id, ms) =>
    revised->Belt.MutableMap.String.set(id, ms))
  let memo = Belt.MutableMap.String.make()
  memo->Belt.MutableMap.String.set("", {makespan: baseline, criticalPath: path})
  let byCost: Belt.MutableMap.String.t<frontierPoint> = Belt.MutableMap.String.make()
  let feasible = ref(0)
  let evaluations = ref(1)
  let hits = ref(0)
  let rec search = (i, cost, chosen, key) => {
    if i == size {
      feasible.contents = feasible.contents + 1
      let witness: budgetWitness = switch memo->Belt.MutableMap.String.get(key) {
      | Some(witness) =>
        hits.contents = hits.contents + 1
        witness
      | None =>
        let (makespan, criticalPath, _) = forwardModel(graph, revised, None)
        let witness: budgetWitness = {makespan, criticalPath}
        evaluations.contents = evaluations.contents + 1
        memo->Belt.MutableMap.String.set(key, witness)
        witness
      }
      let costKey = JSON.stringify(JSON.Encode.float(cost))
      let choice: budgetChoice = {makespan: witness.makespan, cost, selected: chosen, criticalPath: witness.criticalPath}
      switch byCost->Belt.MutableMap.String.get(costKey) {
      | Some(point) =>
        if choice.makespan < point.choice.makespan {
          byCost->Belt.MutableMap.String.set(costKey, {choice, tied: 1})
        } else if choice.makespan == point.choice.makespan {
          // Exclusion-first traversal leaves the earliest witness intact.
          byCost->Belt.MutableMap.String.set(costKey, {...point, tied: point.tied + 1})
        }
      | None => byCost->Belt.MutableMap.String.set(costKey, {choice, tied: 1})
      }
    } else {
      let offer = sorted->Belt.Array.getExn(i)
      search(i + 1, cost, chosen, key)
      if cost +. offer.cost <= budget {
        let previous = revised->Belt.MutableMap.String.getExn(offer.id)
        revised->Belt.MutableMap.String.set(offer.id, offer.replacement)
        search(i + 1, cost +. offer.cost, chosen->Array.concat([offer.id]),
          previous == offer.replacement ? key : key ++ ":" ++ Int.toString(i))
        revised->Belt.MutableMap.String.set(offer.id, previous)
      }
    }
  }
  search(0, 0.0, [], "")
  let candidates: array<frontierPoint> = []
  byCost->Belt.MutableMap.String.forEach((_, point) => candidates->Array.push(point))
  let ordered = candidates->Belt.SortArray.stableSortBy((a, b) =>
    a.choice.cost < b.choice.cost ? -1 : a.choice.cost > b.choice.cost ? 1 : 0)
  let points: array<frontierPoint> = []
  ordered->Array.forEach(point => {
    switch points->Belt.Array.get(points->Array.length - 1) {
    | None => points->Array.push(point)
    | Some(previous) =>
      if point.choice.makespan < previous.choice.makespan {
        points->Array.push(point)
      }
    }
  })
  {baselineMakespan: baseline, points, feasible: feasible.contents,
   modelEvaluations: evaluations.contents, memoHits: hits.contents}
}
