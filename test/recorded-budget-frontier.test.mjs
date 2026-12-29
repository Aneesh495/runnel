import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {recordedBudgetFrontier} from "../src/ActionsImport.res.mjs";

const fixture=(name)=>JSON.parse(readFileSync(new URL("../examples/actions/"+name,import.meta.url),"utf8"));
const loadlineMap=fixture("loadline-release/map.json"),loadlinePages=[fixture("loadline-release/jobs.json")];
const request={version:1,budget:4,offers:[
  {id:"verify-linux",durationMs:50000,cost:3},{id:"publish",durationMs:6000,cost:1}
]};
test("reviewed saved release capture yields exact hypothetical structural frontier",()=>{
 const x=recordedBudgetFrontier(loadlineMap,loadlinePages,1,request);
 assert.equal(x.TAG,"Ok",x._0);
 const result=x._0;
 // Recompute both timestamps and all four literal serial-path choices.
 const duration=Object.fromEntries(loadlineMap.jobs.map(job=>{
  const raw=loadlinePages[0].jobs.find(row=>row.id===job.job_id);
  return [job.id,Date.parse(raw.completed_at)-Date.parse(raw.started_at)];
 }));
 assert.deepEqual(duration,{"verify-linux":74000,publish:12000});
 const expected=[];
 for(let mask=0;mask<4;mask++){
  const selected=request.offers.filter((_,i)=>mask&(1<<i));
  const cost=selected.reduce((s,x)=>s+x.cost,0);
  const weights={...duration,...Object.fromEntries(selected.map(o=>[o.id,o.durationMs]))};
  expected.push([cost,weights["verify-linux"]+weights.publish,selected.map(o=>o.id).sort()]);
 }
 expected.sort((a,b)=>a[0]-b[0]);
 assert.deepEqual(result.frontier.points.map(p=>[p.cost,p.makespanMs,p.selected]),expected);
 assert.equal(result.frontier.baselineMakespanMs,86000);
 assert.equal(result.evidence.timeline.observedSpanMs,89000);
 assert.equal(result.frontier.feasiblePortfolios,4);
 assert.deepEqual(result.frontier.points.map(p=>p.criticalPath),Array(4).fill(["verify-linux","publish"]));
 assert.ok(result.frontier.points.every(p=>p.cooptimalPortfolios===1));
 assert.deepEqual(recordedBudgetFrontier(loadlineMap,loadlinePages,1,{...request,offers:[...request.offers].reverse()}),x);
 console.log("Recorded native frontier: four literal choices, 86s structural vs 89s observed; hypothetical offers only.");
});
test("recorded frontier rejects skipped and missing duration evidence",()=>{
 const map=fixture("grid-logic-release-skip/map.json"),pages=[fixture("grid-logic-release-skip/jobs.json")];
 const noOffers={version:1,budget:0,offers:[]};
 const skipped=recordedBudgetFrontier(map,pages,1,noOffers);
 assert.equal(skipped.TAG,"Error");assert.match(skipped._0,/complete eligible duration evidence/);
 const missing=structuredClone(loadlinePages);missing[0].jobs[0].completed_at=null;
 const result=recordedBudgetFrontier(loadlineMap,missing,1,noOffers);
 assert.equal(result.TAG,"Error");
});
