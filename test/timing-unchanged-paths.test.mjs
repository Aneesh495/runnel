import assert from "node:assert/strict";
import {test} from "node:test";
import {timingSavings} from "../src/Snapshot.res.mjs";

const job=(id,needs=[])=>({id,needs,condition:"all-succeeded",observation:"unknown"});
const duration=weights=>({version:1,jobs:Object.entries(weights).map(([id,durationMs])=>({id,durationMs}))});
const sorted=s=>[...s].sort();

test("unchanged and noncritical alternatives keep the exact baseline witness",()=>{
  let seed=3171; const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return (seed>>>8)%n;};
  let unchanged=0, noncritical=0, changed=0;
  for(let trial=0;trial<128;trial++){
    const jobs=[], weights={}, changes={};
    for(let i=0;i<8;i++){
      const id="j"+i,needs=[];
      for(let k=0;k<i;k++)if(rand(trial%2?3:7)===0)needs.push("j"+k);
      jobs.push(job(id,needs)); weights[id]=rand(9);
      changes[id]=i%3===0?weights[id]:Math.floor(weights[id]/2);
    }
    const children=Object.fromEntries(jobs.map(j=>[j.id,jobs.filter(k=>k.needs.includes(j.id)).map(k=>k.id)]));
    const paths=[];
    function visit(id,previous){const path=[...previous,id];if(!children[id].length)paths.push(path);else children[id].forEach(c=>visit(c,path));}
    jobs.filter(j=>!j.needs.length).forEach(j=>visit(j.id,[]));
    const oracle=w=>{
      const lengths=paths.map(p=>p.reduce((sum,id)=>sum+w[id],0));
      const span=Math.max(...lengths);
      return {span,critical:new Set(paths.filter((_,i)=>lengths[i]===span).flat())};
    };
    const base=oracle(weights);
    const answer=timingSavings({version:1,jobs},duration(weights),duration(changes));
    assert.equal(answer.TAG,"Ok",answer._0);
    const report=answer._0;
    assert.equal(report.baselineMakespanMs,base.span);
    for(const actual of report.alternatives){
      const id=actual.id, revised={...weights,[id]:changes[id]}, expected=oracle(revised);
      assert.equal(actual.makespanMs,expected.span);
      assert.equal(actual.savingsMs,base.span-expected.span);
      assert.deepEqual(sorted(actual.newlyCritical),sorted([...expected.critical].filter(x=>!base.critical.has(x))));
      assert.deepEqual(sorted(actual.noLongerCritical),sorted([...base.critical].filter(x=>!expected.critical.has(x))));
      assert.ok(paths.some(p=>JSON.stringify(p)===JSON.stringify(actual.criticalPath)));
      assert.equal(actual.criticalPath.reduce((sum,x)=>sum+revised[x],0),expected.span);
      if(changes[id]===weights[id] || !base.critical.has(id)){
        assert.deepEqual(actual.criticalPath,report.baselineCriticalPath);
        assert.deepEqual(actual.newlyCritical,[]); assert.deepEqual(actual.noLongerCritical,[]);
        if(changes[id]===weights[id]) unchanged++; else noncritical++;
      } else changed++;
    }
  }
  assert.ok(unchanged>0&&noncritical>0&&changed>0);
  console.log({unchanged,noncritical,changed});
});
