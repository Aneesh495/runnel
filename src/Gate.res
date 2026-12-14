type conclusion = Success | Failure | Cancelled | Skipped

type observation = Unknown | Queued | Running | Complete(conclusion)

type condition = AllSucceeded | AllSettled

type dependency = {
  id: string,
  observation: observation,
}

type blocker = {
  id: string,
  conclusion: conclusion,
}

type readiness =
  | Ready
  | Waiting(array<string>)
  | Blocked({by: array<blocker>, awaiting: array<string>})

let classify = (condition: condition, dependencies: array<dependency>): readiness => {
  let awaiting = dependencies->Array.filterMap(dep =>
    switch dep.observation {
    | Complete(_) => None
    | Unknown | Queued | Running => Some(dep.id)
    }
  )
  let by = switch condition {
  | AllSettled => []
  | AllSucceeded =>
    dependencies->Array.filterMap(dep =>
      switch dep.observation {
      | Complete(Success) | Unknown | Queued | Running => None
      | Complete(conclusion) => Some({id: dep.id, conclusion})
      }
    )
  }
  if by->Array.length > 0 {
    Blocked({by, awaiting})
  } else if awaiting->Array.length > 0 {
    Waiting(awaiting)
  } else {
    Ready
  }
}
