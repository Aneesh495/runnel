import assert from "node:assert/strict";
import {test} from "node:test";
import {readFileSync} from "node:fs";
import {recordedBudgetFrontier} from "../src/ActionsImport.res.mjs";
import {timingFrontier} from "../src/Snapshot.res.mjs";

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

test("full 128-job and 12-effective-offer frontier matches disjoint literal chains",()=>{
 const paths=Array.from({length:8},(_,c)=>Array.from({length:16},(_,j)=>"c"+c+"-j"+String(j).padStart(2,"0")));
 const jobs=paths.flatMap(path=>path.map((id,i)=>({id,needs:i?[path[i-1]]:[],condition:"all-succeeded",observation:"unknown"})));
 const durations=Object.fromEntries(paths.flatMap((path,c)=>path.map(id=>[id,c<6?10:8])));
 const offers=paths.slice(0,6).flatMap((path,c)=>[
  {id:path[0],durationMs:1+(c%3),cost:1+(c%4)},
  {id:path[15],durationMs:2+(c%2),cost:2+(c%3)}
 ]);
 assert.equal(jobs.length,128);assert.equal(offers.length,12);
 const cap=offers.reduce((s,o)=>s+o.cost,0),literal=[];
 for(let mask=0;mask<4096;mask++){
  const selected=offers.filter((_,i)=>mask&(1<<(11-i)));
  const cost=selected.reduce((s,o)=>s+o.cost,0),weights={...durations,...Object.fromEntries(selected.map(o=>[o.id,o.durationMs]))};
  const makespan=Math.max(...paths.map(path=>path.reduce((s,id)=>s+weights[id],0)));
  literal.push({cost,makespan,selected:selected.map(o=>o.id),weights});
 }
 const byCost=new Map;
 for(const row of literal){
  const prior=byCost.get(row.cost);
  if(!prior||row.makespan<prior.makespan)byCost.set(row.cost,{...row,tied:1});
  else if(row.makespan===prior.makespan)prior.tied++;
 }
 const expected=[];let best=Infinity;
 for(const row of [...byCost.values()].sort((a,b)=>a.cost-b.cost)){
  if(row.makespan<best){expected.push(row);best=row.makespan;}
 }
 const result=timingFrontier({version:1,jobs},{version:1,jobs:Object.entries(durations).map(([id,durationMs])=>({id,durationMs}))},{version:1,budget:cap,offers});
 assert.equal(result.TAG,"Ok",result._0);
 const actual=result._0;
 assert.equal(actual.feasiblePortfolios,4096);assert.equal(actual.modelEvaluations,4096);assert.equal(actual.memoHits,1);
 assert.equal(actual.baselineMakespanMs,160);
 assert.ok(expected.length>2);
 assert.deepEqual(actual.points.map(p=>[p.cost,p.makespanMs,p.selected,p.cooptimalPortfolios]),expected.map(p=>[p.cost,p.makespan,p.selected,p.tied]));
 for(let i=0;i<expected.length;i++){
  const point=actual.points[i];
  assert.ok(paths.some(path=>JSON.stringify(path)===JSON.stringify(point.criticalPath)));
  assert.equal(point.criticalPath.reduce((s,id)=>s+expected[i].weights[id],0),expected[i].makespan);
 }
 console.log(`Full bounded native frontier: 128 jobs, 12 real reductions, 4096 literal subsets, ${expected.length} nondominated points.`);
});
