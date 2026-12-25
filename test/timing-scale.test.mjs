import assert from "node:assert/strict";
import {test} from "node:test";
import {criticalPath,timingSavings,recordedTimeline} from "../src/Snapshot.res.mjs";
const job=(id,needs=[])=>({id,needs,condition:"all-succeeded",observation:"success"});
const s=jobs=>({version:1,jobs});
const d=jobs=>({version:1,jobs});
const take=result=>{assert.equal(result.TAG,"Ok",result._0);return result._0;};
test("100-stage 10-way parallel workflow has exact independent structural and observed witness",()=>{
 const count=100,width=10,jobs=[],weights=[],stamps=[];
 let prev=[];
 for(let stage=0;stage<count;stage++){
  const ids=Array.from({length:width},(_,i)=>"s"+String(stage).padStart(3,"0")+"-job"+i);
  for(let i=0;i<width;i++){
   jobs.push(job(ids[i],prev));weights.push({id:ids[i],durationMs:i+1});
   stamps.push({id:ids[i],startedMs:stage*10,completedMs:stage*10+i+1});
  }prev=ids;
 }
 const snap=s(jobs),durations=d(weights);
 const model=take(criticalPath(snap,durations));
 assert.equal(model.makespanMs,1000);
 assert.equal(model.criticalPath.length,100);
 assert.ok(model.criticalPath.every(id=>id.endsWith("job9")));
 assert.equal(model.jobs.filter(row=>row.critical).length,100);
 assert.deepEqual(model, take(criticalPath(s([...jobs].reverse()),d([...weights].reverse()))));
 const timeline=take(recordedTimeline(snap,d(stamps)));
 assert.equal(timeline.pairedIntervals,1000);assert.equal(timeline.peakConcurrentObserved,10);
 assert.equal(timeline.observedSpanMs,1000);
 assert.ok(timeline.jobs.every(row=>row.earlyAgainstKnownPrerequisites.length===0));
 assert.ok(timeline.jobs.slice(10).every(row=>row.gapAfterPrerequisitesMs===0));
 const alternatives=take(timingSavings(snap,durations,d([{id:"s000-job9",durationMs:2},{id:"s000-job8",durationMs:0}])));
 assert.deepEqual(alternatives.alternatives.map(row=>row.savingsMs),[1,0]);
 assert.equal(alternatives.alternatives[0].criticalPath[0],"s000-job8");
});
test("maximum supported chain stays exact; excess evidence fails closed",()=>{
 const count=10000;
 const ids=Array.from({length:count+1},(_,i)=>"j"+String(i).padStart(5,"0"));
 const jobs=ids.slice(0,count).map((id,i)=>job(id,i?[ids[i-1]]:[]));
 const weights=ids.slice(0,count).map(id=>({id,durationMs:1000000000}));
 const model=take(criticalPath(s(jobs),d(weights)));
 assert.equal(model.makespanMs,10000000000000);
 assert.equal(model.criticalPath.length,count);
 assert.equal(model.jobs[count-1].slackMs,0);
 assert.equal(criticalPath(s([...jobs,job(ids[count],[ids[count-1]])]),d(weights)).TAG,"Error");
});
