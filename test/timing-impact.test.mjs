import assert from "node:assert/strict";
import {test} from "node:test";
import {timingImpact} from "../src/Snapshot.res.mjs";
const j=(id,needs=[])=>({id,needs,condition:"all-succeeded",observation:"unknown"});
const s=jobs=>({version:1,jobs});
const d=values=>({version:1,jobs:Object.entries(values).map(([id,durationMs])=>({id,durationMs}))});
test("ranked structural reductions discount tied critical branches and disclose screening",()=>{
  const jobs=s([j("start"),j("a",["start"]),j("b",["start"]),j("end",["a","b"]),j("short")]);
  const weights=d({start:2,a:5,b:5,end:3,short:1});
  const all=timingImpact(jobs,weights,64);
  assert.equal(all.TAG,"Ok",all._0);
  assert.equal(all._0.baselineMakespanMs,10);
  assert.deepEqual(all._0.candidates.map(x=>[x.id,x.potentialStructuralSavingsMs]),[["end",3],["start",2],["a",0],["b",0]]);
  const limited=timingImpact(jobs,weights,2)._0;
  assert.equal(limited.omittedJobs,2);assert.equal(limited.eligibleCriticalJobs,4);
  assert.deepEqual(limited.candidates.map(x=>x.id),["a","b"]);
  assert.equal(timingImpact(jobs,weights,65).TAG,"Error");
  assert.equal(timingImpact(jobs,d({start:2}),5).TAG,"Error");
});
test("independent small path enumeration validates ranked counterfactual values",()=>{
 let seed=1350;const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
 for(let k=0;k<50;k++){
   const jobs=[],weights={};
   for(let i=0;i<7;i++){const id="n"+i,depends=[];for(let t=0;t<i;t++)if(rand(4)<2)depends.push("n"+t);
     jobs.push(j(id,depends));weights[id]=rand(8);}
   const paths=[];function walk(id,p){const next=[...p,id],children=jobs.filter(x=>x.needs.includes(id));if(!children.length)paths.push(next);else children.forEach(x=>walk(x.id,next));}
   jobs.filter(x=>!x.needs.length).forEach(x=>walk(x.id,[]));
   const span=v=>Math.max(...paths.map(p=>p.reduce((t,id)=>t+v[id],0)));
   const baseline=span(weights), critical=new Set(paths.filter(p=>p.reduce((t,id)=>t+weights[id],0)===baseline).flat());
   const expected=[...critical].filter(id=>weights[id]>0).map(id=>[id,baseline-span({...weights,[id]:0})])
     .sort((a,b)=>b[1]-a[1]||weights[b[0]]-weights[a[0]]||a[0].localeCompare(b[0]));
   const got=timingImpact(s(jobs),d(weights),64);
   assert.equal(got.TAG,"Ok",got._0);
   assert.deepEqual(got._0.candidates.map(x=>[x.id,x.potentialStructuralSavingsMs]),expected);
 }
});
