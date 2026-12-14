type report = {
  id: string,
  observation: Gate.observation,
  gate: Gate.readiness,
}

let forJob = (graph: Graph.t, id: string): option<report> =>
  Graph.job(graph, id)->Option.map(node => {
    // Graph.validate guarantees that every prerequisite exists.
    let dependencies: array<Gate.dependency> = node.needs->Array.map(needs => {
      Gate.id: needs,
      observation: Graph.observation(graph, needs)->Belt.Option.getExn,
    })
    {id, observation: node.observation, gate: Gate.classify(node.condition, dependencies)}
  })

let explain = (graph: Graph.t): array<report> =>
  graph->Graph.order->Array.map(id => forJob(graph, id)->Belt.Option.getExn)
