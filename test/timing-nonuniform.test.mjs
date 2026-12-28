import assert from "node:assert/strict";
import {test} from "node:test";
import {timingSavings,timingImpact} from "../src/Snapshot.res.mjs";

// Full joins between consecutive stages make the independent stage-maximum
// oracle exact without depending on graph analysis, topological DP or the
// segment tree. Reverse stage IDs exercise dependency order, not ID sorting.
function fixture(count){
  const stages=[],jobs=[],values={};let previous=[];
  for(let i=0;i<count;i++){
    const prefix="s"+String(count-i).padStart(4,"0");
    const ids=Array.from({length:2+i%5},(_,k)=>prefix+"-"+k);
    const top=i%4===0?2000+i:30+i;
    const gap=i%7===0?0:i%4===0?1:Math.min(top,5+i%19);
    for(const [k,id] of ids.entries()){
      jobs.push({id,needs:previous,condition:"all-succeeded",observation:"unknown"});
      values[id]=k===0?top:k===1?top-gap:Math.max(0,top-gap-k);
    }
    stages.push(ids);previous=ids;
  }
  const s={version:1,jobs};
  const d={version:1,jobs:Object.entries(values).map(([id,durationMs])=>({id,durationMs}))};
  const oracle=weights=>{
    const baseline=stages.map(ids=>Math.max(...ids.map(id=>weights[id])));
    return {span:baseline.reduce((a,b)=>a+b,0),critical:stages.flatMap((ids,i)=>ids.filter(id=>weights[id]===baseline[i]))};
  };
  return {s,d,values,stages,oracle};
}
const take=result=>{assert.equal(result.TAG,"Ok",result._0);return result._0;};

test("nonuniform joined stages rank actual bypass gaps rather than absolute durations",()=>{
 const {s,d,values,stages,oracle}=fixture(180);
 const base=oracle(values);
 const expected=base.critical.filter(id=>values[id]>0).map(id=>({id,savings:base.span-oracle({...values,[id]:0}).span}))
  .sort((a,b)=>b.savings-a.savings||values[b.id]-values[a.id]||(a.id<b.id?-1:a.id>b.id?1:0));
 const rank=take(timingImpact(s,d,64));
 assert.equal(rank.exactRankedJobs,expected.length);
 assert.equal(rank.baselineMakespanMs,base.span);
 assert.equal(rank.evaluatedJobs,64);
 assert.equal(rank.mandatoryCriticalJobs,stages.filter(ids=>ids.filter(id=>base.critical.includes(id)).length===1).length);
 assert.deepEqual(rank.candidates.map(x=>({id:x.id,savings:x.potentialStructuralSavingsMs})),expected.slice(0,64));
 assert.notEqual(rank.candidates[0].id,[...expected].sort((a,b)=>values[b.id]-values[a.id])[0].id);
 for(const c of rank.candidates){
   assert.equal(c.counterfactualCriticalPath.length,stages.length);
   const revised={...values,[c.id]:0};
   c.counterfactualCriticalPath.forEach((id,i)=>assert.ok(stages[i].includes(id)));
   assert.equal(c.counterfactualCriticalPath.reduce((sum,id)=>sum+revised[id],0),base.span-c.potentialStructuralSavingsMs);
 }
});

test("indexed critical-set changes preserve dependency order, ties and 64 partial alternatives",()=>{
 const {s,d,values,stages,oracle}=fixture(512);
 const base=oracle(values);
 const changes=stages.slice(0,64).map((ids,i)=>({id:ids[i%2],durationMs:i%3===0?0:Math.floor(values[ids[i%2]]/2)}));
 const r=take(timingSavings(s,d,{version:1,jobs:changes}));
 assert.equal(r.baselineMakespanMs,base.span);
 assert.equal(r.alternatives.length,64);
 for(const [i,c] of changes.entries()){
   const revised={...values,[c.id]:c.durationMs},expected=oracle(revised),actual=r.alternatives[i];
   assert.equal(actual.id,c.id);
   assert.equal(actual.makespanMs,expected.span);
   assert.equal(actual.savingsMs,base.span-expected.span);
   assert.deepEqual(actual.newlyCritical,expected.critical.filter(id=>!base.critical.includes(id)));
   assert.deepEqual(actual.noLongerCritical,base.critical.filter(id=>!expected.critical.includes(id)));
   assert.equal(actual.criticalPath.length,stages.length);
   actual.criticalPath.forEach((id,j)=>assert.ok(stages[j].includes(id)));
   assert.equal(actual.criticalPath.reduce((sum,id)=>sum+revised[id],0),expected.span);
 }
});
