import assert from "node:assert/strict";
import {test} from "node:test";
import {timingBundle} from "../src/Snapshot.res.mjs";
const job=(id,needs=[])=>({id,needs,condition:"all-succeeded",observation:"unknown"});
const input=jobs=>({version:1,jobs});
const weights=values=>input(Object.entries(values).map(([id,durationMs])=>({id,durationMs})));
const apply=(jobs,base,changes)=>timingBundle(input(jobs),weights(base),weights(changes));
function ok(jobs,base,changes){const x=apply(jobs,base,changes);assert.equal(x.TAG,"Ok",x._0);return x._0;}
test("simultaneous reductions reveal synergy and diminishing returns",()=>{
 const tie=ok([job("a"),job("b")],{a:10,b:10},{a:5,b:5});
 assert.equal(tie.combinedSavingsMs,5);assert.equal(tie.sumIndependentSavingsMs,0);assert.equal(tie.interactionMs,5);
 assert.equal(tie.baselineCriticalRouteCount,"2");assert.equal(tie.combinedCriticalRouteCount,"2");
 const bypass=ok([job("a"),job("b",["a"]),job("c")],{a:5,b:5,c:7},{a:2,b:2});
 assert.equal(bypass.combinedSavingsMs,3);assert.equal(bypass.sumIndependentSavingsMs,6);assert.equal(bypass.interactionMs,-3);
 assert.deepEqual(bypass.combinedCriticalPath,["c"]);
});
test("combined and independent models agree with literal path oracle on 1024 DAGs",()=>{
 for(let mask=0;mask<1024;mask++){
  const jobs=[];let edge=0;
  for(let i=0;i<5;i++){const needs=[];for(let k=0;k<i;k++,edge++)if(mask&(1<<edge))needs.push("n"+k);jobs.push(job("n"+i,needs));}
  const paths=[];function walk(id,p){const path=[...p,id],children=jobs.filter(j=>j.needs.includes(id));if(!children.length)paths.push(path);else children.forEach(x=>walk(x.id,path));}
  jobs.filter(j=>j.needs.length===0).forEach(j=>walk(j.id,[]));
  const base=Object.fromEntries(jobs.map((j,i)=>[j.id,(mask+i*3)%7]));
  const changes={n1:0,n3:Math.floor(base.n3/2)};
  const get=v=>{const values=paths.map(p=>p.reduce((sum,id)=>sum+v[id],0)),span=Math.max(...values);return [span,values.filter(x=>x===span).length];};
  const [before,countBefore]=get(base),afterValues={...base,...changes},[after,countAfter]=get(afterValues);
  const independent=Object.entries(changes).reduce((sum,[id,ms])=>sum+before-get({...base,[id]:ms})[0],0);
  const actual=ok(jobs,base,changes);
  assert.equal(actual.combinedSavingsMs,before-after);
  assert.equal(actual.sumIndependentSavingsMs,independent);
  assert.equal(actual.interactionMs,before-after-independent);
  assert.equal(actual.baselineCriticalRouteCount,String(countBefore));
  assert.equal(actual.combinedCriticalRouteCount,String(countAfter));
  assert.equal(actual.combinedCriticalPath.reduce((sum,id)=>sum+afterValues[id],0),after);
 }
});
test("invalid, missing and no-op bundle inputs retain bounded evidence semantics",()=>{
 const jobs=[job("a"),job("b")];
 for(const [base,changes] of [[{a:1},{a:0}],[{a:1,b:1},{a:2}],[{a:1,b:1},{c:0}],[{a:1,b:1},{}]])
  assert.equal(apply(jobs,base,changes).TAG,"Error");
 assert.equal(timingBundle(input(jobs),weights({a:1,b:1}),input([{id:"a",durationMs:0},{id:"a",durationMs:0}])).TAG,"Error");
 const unchanged=ok(jobs,{a:1,b:1},{a:1,b:1});assert.equal(unchanged.combinedSavingsMs,0);assert.equal(unchanged.interactionMs,0);
});
