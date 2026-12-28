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
  assert.deepEqual(limited.candidates.map(x=>x.id),["end","start"]);
  assert.equal(all._0.mandatoryCriticalJobs,2);
  assert.equal(all._0.guaranteedZeroJobs,2);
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

test("rank 64 counterfactuals in a 100-stage 1000-job graph against the stage oracle",()=>{
 const jobs=[],weights={};let prev=[];
 for(let stage=0;stage<100;stage++){
  const ids=Array.from({length:10},(_,i)=>"s"+String(stage).padStart(3,"0")+"-job"+i);
  ids.forEach((id,i)=>{jobs.push(j(id,prev));weights[id]=i===9?20+stage:10+stage;});
  prev=ids;
 }
 const expected=Array.from({length:64},(_,i)=>"s"+String(99-i).padStart(3,"0")+"-job9");
 const result=timingImpact(s(jobs),d(weights),64);
 assert.equal(result.TAG,"Ok",result._0);
 const report=result._0;
 assert.equal(report.baselineMakespanMs,6950);
 assert.equal(report.evaluatedJobs,64);
 assert.equal(report.eligibleCriticalJobs,100);
 assert.equal(report.omittedJobs,36);
 assert.deepEqual(report.candidates.map(x=>x.id),expected);
 for(const item of report.candidates){
  assert.equal(item.potentialStructuralSavingsMs,10);
  assert.equal(item.counterfactualCriticalPath.length,100);
  assert.equal(item.counterfactualCriticalPath.filter(id=>!id.endsWith("job9")).length,1);
  assert.equal(item.counterfactualCriticalPath.find(id=>!id.endsWith("job9")),item.id.replace(/9$/,"0"));
  assert.equal(item.counterfactualCriticalPath.reduce((total,id)=>total+weights[id],0),6940);
 }
 assert.deepEqual(timingImpact(s([...jobs].reverse()),d(Object.fromEntries(Object.entries(weights).reverse())),64),result);
});

test("critical path bypass classification matches literal small DAGs and protects useful screening",()=>{
  for(let mask=0;mask<1024;mask++){
    const jobs=[];let bit=0;
    for(let i=0;i<5;i++){
      const needs=[];
      for(let k=0;k<i;k++,bit++)if(mask&(1<<bit))needs.push("n"+k);
      jobs.push(j("n"+i,needs));
    }
    const paths=[];
    function walk(id,p){
      const next=[...p,id], children=jobs.filter(x=>x.needs.includes(id));
      if(!children.length)paths.push(next);else children.forEach(x=>walk(x.id,next));
    }
    jobs.filter(x=>!x.needs.length).forEach(x=>walk(x.id,[]));
    for(let profile=0;profile<3;profile++){
      const weights=Object.fromEntries(jobs.map((job,i)=>[job.id,(mask+i*(profile+1)+profile)%3]));
      const span=v=>Math.max(...paths.map(p=>p.reduce((sum,id)=>sum+v[id],0)));
      const baseline=span(weights);
      const critical=paths.filter(p=>p.reduce((sum,id)=>sum+weights[id],0)===baseline);
      const eligible=[...new Set(critical.flat())].filter(id=>weights[id]>0);
      const mandatory=eligible.filter(id=>critical.every(p=>p.includes(id)));
      const got=timingImpact(s(jobs),d(weights),1);
      assert.equal(got.TAG,"Ok",got._0);
      assert.equal(got._0.mandatoryCriticalJobs,mandatory.length);
      assert.equal(got._0.guaranteedZeroJobs,eligible.length-mandatory.length);
      const expected=eligible.map(id=>[id,baseline-span({...weights,[id]:0})])
        .sort((a,b)=>b[1]-a[1]||weights[b[0]]-weights[a[0]]||a[0].localeCompare(b[0]));
      assert.equal(got._0.exactRankedJobs,eligible.length);
      assert.deepEqual(got._0.candidates.map(x=>[x.id,x.potentialStructuralSavingsMs]),expected.slice(0,1));
    }
  }
});

test("exact global screening chooses the best savings, not longest mandatory duration",()=>{
  const jobs=s([j("a"),j("b"),j("end",["a","b"])]);
  const r=timingImpact(jobs,d({a:2,b:1,end:2}),1);
  assert.equal(r.TAG,"Ok",r._0);
  assert.equal(r._0.candidates[0].id,"end");
  assert.equal(r._0.candidates[0].potentialStructuralSavingsMs,2);
  assert.equal(r._0.exactRankedJobs,2);
});
