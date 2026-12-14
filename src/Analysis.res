type report = {
  id: string,
  observation: Gate.observation,
  gate: Gate.readiness,
}

let explain = (graph: Graph.t): array<report> =>
  graph->Graph.order->Array.map(id => {
    // Graph.validate guarantees that every ordered ID and prerequisite exists.
    let node = Graph.job(graph, id)->Belt.Option.getExn
    let dependencies: array<Gate.dependency> = node.needs->Array.map(needs => {
      Gate.id: needs,
      observation: Graph.observation(graph, needs)->Belt.Option.getExn,
    })
    {id, observation: node.observation, gate: Gate.classify(node.condition, dependencies)}
  })
