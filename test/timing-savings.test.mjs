import assert from "node:assert/strict";
import {test} from "node:test";
import {timingSavings} from "../src/Snapshot.res.mjs";
const j=(id,needs=[])=>({id,needs,condition:"all-succeeded",observation:"unknown"});
const s=jobs=>({version:1,jobs});
const d=values=>({version:1,jobs:Object.entries(values).map(([id,durationMs])=>({id,durationMs}))});
test("tied critical paths can make a locally faster job globally useless",()=>{
  const jobs=[j("start"),j("a",["start"]),j("b",["start"]),j("finish",["a","b"]),j("other")];
  const answer=timingSavings(s(jobs),d({start:2,a:5,b:5,finish:3,other:1}),d({a:0,b:1,start:0}));
  assert.equal(answer.TAG,"Ok",answer._0);
  const r=answer._0;
  assert.equal(r.baselineMakespanMs,10);
  assert.deepEqual(r.alternatives.map(x=>x.savingsMs),[0,0,2]);
  assert.deepEqual(r.alternatives[0].criticalPath,["start","b","finish"]);
  assert.deepEqual(r.alternatives[0].noLongerCritical,["a"]);
  assert.deepEqual(r.alternatives[1].criticalPath,["start","a","finish"]);
  assert.deepEqual(r.alternatives[2].criticalPath,["start","a","finish"]);
});
test("independent alternatives agree with exhaustive path enumeration",()=>{
  let seed=1251;const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  for(let trial=0;trial<50;trial++){
    const jobs=[],values={},replacements={};
    for(let i=0;i<7;i++){
      let id="j"+i,needs=[];for(let k=0;k<i;k++)if(rand(5)<2)needs.push("j"+k);
      jobs.push(j(id,needs));values[id]=rand(8);replacements[id]=rand(values[id]+1);
    }
    const children=Object.fromEntries(jobs.map(x=>[x.id,jobs.filter(y=>y.needs.includes(x.id)).map(y=>y.id)]));
    const paths=[];function walk(id,prev){const next=[...prev,id];if(!children[id].length)paths.push(next);else for(const child of children[id])walk(child,next);}
    for(const x of jobs)if(!x.needs.length)walk(x.id,[]);
    const span=v=>Math.max(...paths.map(p=>p.reduce((sum,id)=>sum+v[id],0)));
    const answer=timingSavings(s(jobs),d(values),d(replacements));
    assert.equal(answer.TAG,"Ok",answer._0);
    const report=answer._0;assert.equal(report.baselineMakespanMs,span(values));
    for(const x of report.alternatives){const expected=span({...values,[x.id]:replacements[x.id]});assert.equal(x.makespanMs,expected);assert.equal(x.savingsMs,span(values)-expected);}
  }
});
test("invalid duration changes and incomplete baselines fail explicitly",()=>{
  const jobs=s([j("a"),j("b",["a"])]);
  const baseline=d({a:2,b:3});
  for(const change of [{a:3},{b:-1},{none:0},{}])
    assert.equal(timingSavings(jobs,baseline,d(change)).TAG,"Error");
  assert.equal(timingSavings(jobs,d({a:2}),d({a:1})).TAG,"Error");
  const duplicate=d({a:0});duplicate.jobs.push({id:"a",durationMs:1});
  assert.equal(timingSavings(jobs,baseline,duplicate).TAG,"Error");
});
