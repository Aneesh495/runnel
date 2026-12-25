import assert from "node:assert/strict";
import {test} from "node:test";
import {namedCases} from "../src/GraphFixtures.res.mjs";

for (const [name, passes] of namedCases()) {
  test(name, () => assert.equal(passes, true));
}


import {validate, alternateDependency, job} from "../src/Graph.res.mjs";
const node = (id, needs = []) => ({id, needs, condition:"all-succeeded", observation:"unknown"});
function graph(nodes) {
  const validated=validate(nodes);
  assert.equal(validated.TAG,"Ok");
  return validated._0;
}

test("structural alternate path is a witness, not a gate-removal instruction",()=>{
  const g=graph([node("c",["a","b"]),node("a"),node("b",["a"])]);
  const found=alternateDependency(g,"c","a",100);
  assert.equal(found.TAG,"Ok");
  assert.equal(found._0.TAG,"Indirect");
  assert.deepEqual(found._0._0,["a","b","c"]);
  assert.deepEqual(alternateDependency(g,"c","b",100),{TAG:"Ok",_0:"DirectOnly"});
  assert.deepEqual(alternateDependency(g,"c","a",1),{TAG:"Ok",_0:"BudgetExceeded"});
  assert.equal(alternateDependency(g,"missing","a",10).TAG,"Error");
  assert.equal(alternateDependency(g,"c","a",0).TAG,"Error");
  assert.deepEqual(job(g,"c").needs,["a","b"]);
});

test("alternate dependency witnesses agree with direct reachability on 60 seeded DAGs",()=>{
  let seed=2035;
  const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  for(let trial=0;trial<60;trial++){
    const n=4+rand(5), nodes=[];
    for(let i=0;i<n;i++){
      const needs=[];
      for(let j=0;j<i;j++)if(rand(5)<3)needs.push("j"+j);
      nodes.push(node("j"+i,needs));
    }
    const g=graph(nodes), deps=new Map(nodes.map(x=>[x.id,x.needs]));
    for(const target of nodes)for(const source of target.needs){
      function reaches(current){
        if(current===source)return true;
        return deps.get(current).some(p=>!(current===target.id&&p===source)&&reaches(p));
      }
      const r=alternateDependency(g,target.id,source,10000);
      assert.equal(r.TAG,"Ok");
      const expected=reaches(target.id);
      assert.equal(r._0?.TAG==="Indirect",expected);
      if(expected){
        const path=r._0._0;
        assert.equal(path[0],source);
        assert.equal(path.at(-1),target.id);
        assert.ok(path.length>2);
        for(let i=1;i<path.length;i++)assert.ok(deps.get(path[i]).includes(path[i-1]));
      }else assert.equal(r._0,"DirectOnly");
    }
  }
});
