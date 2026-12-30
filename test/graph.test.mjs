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

import {reachabilityCover} from "../src/Graph.res.mjs";

test("global reachability cover recognizes longer alternate chains without changing graph",()=>{
  const g=graph([node("d",["a","c"]),node("c",["b"]),node("b",["a"]),node("a")]);
  const before=job(g,"d");
  const r=reachabilityCover(g);
  assert.equal(r.TAG,"Ok");
  assert.deepEqual(r._0.redundant,[{jobId:"d",prerequisite:"a"}]);
  assert.deepEqual(r._0.essential,[{jobId:"b",prerequisite:"a"},
    {jobId:"c",prerequisite:"b"},{jobId:"d",prerequisite:"c"}]);
  assert.deepEqual(job(g,"d"),before);
  assert.equal(reachabilityCover(graph(Array.from({length:129},(_,i)=>node("j"+i)))).TAG,"Error");
});

test("native cover matches independent deletion on every five-vertex forward DAG",()=>{
  const labels=["a","b","c","d","e"];
  const edges=labels.flatMap((a,i)=>labels.slice(i+1).map(b=>[a,b]));
  for(let mask=0;mask<(1<<edges.length);mask++){
    const active=edges.filter((_,i)=>mask&(1<<i));
    const g=graph(labels.slice().reverse().map(id=>node(id,active.filter(([,b])=>b===id).map(([a])=>a))));
    const got=reachabilityCover(g);
    assert.equal(got.TAG,"Ok");
    const reaches=(start,end,rows)=>{
      const seen=new Set([start]),queue=[start];
      for(const u of queue)for(const [a,b] of rows)if(a===u&&!seen.has(b)){
        if(b===end)return true;
        seen.add(b);queue.push(b);
      }
      return false;
    };
    const keys=rows=>rows.map(({prerequisite,jobId})=>prerequisite+jobId).sort();
    const expected=active.filter(([a,b],i)=>!reaches(a,b,active.filter((_,j)=>i!==j))).map(x=>x.join("")).sort();
    assert.deepEqual(keys(got._0.essential),expected);
    for(const {jobId,prerequisite} of got._0.redundant){
      assert(reaches(prerequisite,jobId,got._0.essential.map(e=>[e.prerequisite,e.jobId])));
    }
  }
});

import {reachabilityCoverMeasured} from "../src/Graph.res.mjs";
test("dense 128-vertex cover reuses already reached ancestor sets",()=>{
  const labels=Array.from({length:128},(_,i)=>"n"+String(i).padStart(3,"0"));
  const g=graph(labels.map((id,i)=>node(id,labels.slice(0,i))));
  const actual=reachabilityCoverMeasured(g);
  assert.equal(actual.TAG,"Ok");
  assert.deepEqual(actual._0.cover,reachabilityCover(g)._0);
  assert.deepEqual(actual._0.cover.essential,labels.slice(1).map((id,i)=>({jobId:id,prerequisite:labels[i]})));
  assert.equal(actual._0.cover.redundant.length,8001);
  const baseline=2*128*127*126/6;
  assert.equal(baseline,682752);
  console.log("DENSE COVER ancestor visits",actual._0.ancestorVisits,"old double traversal",baseline);
  assert.equal(actual._0.ancestorVisits,8001);
});
