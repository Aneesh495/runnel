let object = fields => JSON.Encode.object(Dict.fromArray(fields))
let page = object([("total_count", JSON.Encode.int(0)), ("jobs", JSON.Encode.array([]))])
let mapping = object([
  ("version", JSON.Encode.int(1)),
  ("run_id", JSON.Encode.int(101)),
  ("jobs", JSON.Encode.array([])),
])
let rejected = result => switch result { | Error(_) => true | Ok(_) => false }
let accepted = result => !rejected(result)
let invalid = [0.0, -1.0, 1.5, 9007199254740992.0]
let namedCases = () => [
  ("native inventory rejects invalid declared run IDs on empty pages",
    invalid->Array.every(id => rejected(ActionsImport.inventory(id, 1.0, [page])))),
  ("native projection rejects invalid declared run IDs on empty pages",
    invalid->Array.every(id => rejected(ActionsImport.project(id, 1.0, [page])))),
  ("all native entry points reject invalid declared attempts even without tagged observations",
    invalid->Array.every(attempt => rejected(ActionsImport.inventory(101.0, attempt, [page])) &&
      rejected(ActionsImport.project(101.0, attempt, [page])) &&
      rejected(ActionsImport.run(mapping, [page], Some(attempt))))),
  ("a valid declaration or absent optional attempt still accepts an empty capture",
    accepted(ActionsImport.inventory(101.0, 1.0, [page])) &&
    accepted(ActionsImport.project(101.0, 1.0, [page])) &&
    accepted(ActionsImport.run(mapping, [page], None))),
]
