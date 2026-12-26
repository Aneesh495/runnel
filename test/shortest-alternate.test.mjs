import assert from "node:assert/strict";
import {test} from "node:test";
import {validate, shortestAlternate} from "../src/Graph.res.mjs";

const node = (id, needs = []) => ({id, needs, condition:"all-succeeded", observation:"unknown"});
function graph(nodes) {
  const result = validate(nodes);
  assert.equal(result.TAG, "Ok");
  return result._0;
}
function value(g, target, start, budget = 1000) {
  const result = shortestAlternate(g, target, start, budget);
  assert.equal(result.TAG, "Ok");
  return result._0;
}
test("alternate shortest witness distinguishes ambiguity and incomplete edge budget", () => {
  const g = graph([node("c", ["root", "b", "a"]), node("root"), node("b", ["root"]), node("a", ["root"])]);
  assert.deepEqual(value(g, "c", "root"), {
    TAG:"ShortestAlternate", path:["root", "a", "c"], shortestPaths:2
  });
  assert.equal(value(g, "c", "root", 4), "AlternativeBudgetExceeded");
  assert.deepEqual(value(g, "c", "root", 5), value(g, "c", "root"));
  assert.equal(value(g, "c", "a"), "NoAlternate");
  assert.equal(shortestAlternate(g, "missing", "root", 10).TAG, "Error");
  assert.equal(shortestAlternate(g, "c", "root", 0).TAG, "Error");
});
test("shortest alternate multiplicity agrees with independent simple paths on every five-label DAG", () => {
  const labels = ["a","b","c","d","e"];
  const edges = labels.flatMap((a,i)=>labels.slice(i+1).map(b=>[a,b]));
  let checked = 0;
  for (let mask=0; mask<(1<<edges.length); mask++) {
    const needs = new Map(labels.map(label=>[label,[]]));
    const next = new Map(labels.map(label=>[label,[]]));
    for (let i=0; i<edges.length; i++) if (mask & (1<<i)) {
      const [a,b] = edges[i];
      needs.get(b).push(a);
      next.get(a).push(b);
    }
    const g = graph(labels.map(label=>node(label,needs.get(label))).reverse());
    for (const target of labels) for (const source of needs.get(target)) {
      const paths = [];
      function visit(path) {
        const last = path.at(-1);
        if (last === target) {paths.push(path); return;}
        for (const child of next.get(last)) {
          if (last === source && child === target) continue;
          visit([...path,child]);
        }
      }
      visit([source]);
      const got = value(g,target,source);
      if (paths.length === 0) assert.equal(got,"NoAlternate");
      else {
        const shortest = Math.min(...paths.map(p=>p.length));
        const tied = paths.filter(p=>p.length===shortest).sort((a,b)=>a.join().localeCompare(b.join()));
        assert.deepEqual(got,{TAG:"ShortestAlternate", path:tied[0],shortestPaths:Math.min(2,tied.length)});
      }
      checked++;
    }
  }
  assert.equal(checked,5120);
});
