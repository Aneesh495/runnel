import assert from "node:assert/strict";
import {test} from "node:test";
import {recordedPerformance} from "../src/ActionsImport.res.mjs";
const mapping={version:1,run_id:10,jobs:[
 {job_id:101,id:"a",needs:[],condition:"all-succeeded"},
 {job_id:102,id:"b",needs:["a"],condition:"all-succeeded"},
 {job_id:103,id:"c",needs:[],condition:"all-succeeded"}]};
const row=(id,start,end,conclusion="success")=>({id,run_id:10,run_attempt:1,status:"completed",conclusion,
 started_at:start,completed_at:end});
const data=[row(101,"2026-01-01T00:00:00Z","2026-01-01T00:00:10Z"),
 row(102,"2026-01-01T00:00:13Z","2026-01-01T00:00:15Z"),
 row(103,"2026-01-01T00:00:01Z","2026-01-01T00:00:12Z")];
const performance=jobs=>recordedPerformance(mapping,[{total_count:3,jobs}],1,64);
test("complete observed intervals feed structural model without claiming queue time",()=>{
 const a=performance(data);assert.equal(a.TAG,"Ok",a._0);
 const r=a._0;assert.equal(r.structural.makespanMs,12000);
 assert.equal(r.evidence.timeline.observedSpanMs,15000);
 assert.equal(r.observedSpanMinusModelMs,3000);
 assert.equal(r.rankedImpact.eligibleCriticalJobs,2);
 assert.deepEqual(r.rankedImpact.candidates.map(x=>[x.id,x.potentialStructuralSavingsMs]),[["a",1000],["b",1000]]);
 assert.deepEqual(r.excludedDurations,[]);
});
test("skipped, missing, excessive duration and early evidence are explicit",()=>{
 const missing=performance([data[0],{...data[1],completed_at:null},{...data[2],conclusion:"skipped"}]);
 assert.equal(missing.TAG,"Ok",missing._0);
 assert.deepEqual(missing._0.excludedDurations.map(x=>[x.id,x.reason]),[["c","non-execution-or-unknown-observation"],["b","missing-interval"]]);
 assert.equal(missing._0.structural.status,"incomplete");assert.equal(missing._0.rankedImpact,null);
 assert.equal(missing._0.observedSpanMinusModelMs,null);
 const huge=performance([data[0],data[1],{...data[2],completed_at:"2026-02-01T00:00:00Z"}]);
 assert.equal(huge.TAG,"Ok",huge._0);
 assert.equal(huge._0.excludedDurations[0].reason,"duration-exceeds-model-bound");
 const early=performance([data[0],{...data[1],started_at:"2026-01-01T00:00:09Z"},data[2]]);
 assert.equal(early.TAG,"Ok",early._0);assert.deepEqual(early._0.earlyAgainstKnownJobs,["b"]);
 assert.equal(early._0.observedSpanMinusModelMs,null);
});

test("real captured Loadline release dependency and timestamp evidence",async()=>{
 const {readFileSync}=await import("node:fs");
 const root="examples/actions/loadline-release/";
 const read=name=>JSON.parse(readFileSync(root+name,"utf8"));
 const a=recordedPerformance(read("map.json"),[read("jobs.json")],1,64);
 assert.equal(a.TAG,"Ok",a._0);
 const p=a._0;
 assert.equal(p.evidence.run_id,51784095352);
 assert.equal(p.evidence.timeline.observedSpanMs,89000);
 assert.equal(p.structural.makespanMs,86000);
 assert.equal(p.observedSpanMinusModelMs,3000);
 assert.deepEqual(p.structural.criticalPath,["verify-linux","publish"]);
 assert.deepEqual(p.rankedImpact.candidates.map(x=>[x.id,x.potentialStructuralSavingsMs]),[["verify-linux",74000],["publish",12000]]);
 assert.equal(p.evidence.timeline.jobs[1].gapAfterPrerequisitesMs,3000);
});

test("derived receipt binds exact capture manifest bytes, settings and report",async()=>{
 const {mkdtempSync,writeFileSync,readFileSync,rmSync}=await import("node:fs");
 const {tmpdir}=await import("node:os");
 const {join,resolve}=await import("node:path");
 const {spawnSync}=await import("node:child_process");
 const {createHash}=await import("node:crypto");
 const dir=mkdtempSync(join(tmpdir(),"runnel-performance-receipt-"));
 try{
   const cli=resolve("bin/runnel.mjs"),fixture=resolve("examples/actions/loadline-release");
   const files=[join(fixture,"map.json"),join(fixture,"jobs.json")];
   const run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:dir,encoding:"utf8"});
   const base=run("record-actions","51784095352","1",...files);
   assert.equal(base.status,0,base.stderr);
   writeFileSync(join(dir,"manifest.json"),base.stdout);
   const args=["64","manifest.json",...files];
   const a=run("record-performance",...args);assert.equal(a.status,0,a.stderr);
   assert.equal(a.stdout,run("record-performance",...args).stdout);
   const parsed=JSON.parse(a.stdout);
   assert.equal(parsed.report.structural.makespanMs,86000);
   assert.equal(parsed.source_manifest_sha256,createHash("sha256").update(base.stdout).digest("hex"));
   writeFileSync(join(dir,"receipt.json"),a.stdout);
   const verify=()=>run("verify-performance","64","receipt.json","manifest.json",...files);
   const ok=verify();assert.equal(ok.status,0,ok.stderr);
   assert.deepEqual(JSON.parse(ok.stdout),{version:1,verified:true,receipt_sha256:createHash("sha256").update(a.stdout).digest("hex")});
   assert.equal(run("verify-performance","1","receipt.json","manifest.json",...files).status,2);
   writeFileSync(join(dir,"manifest.json"),JSON.stringify(JSON.parse(base.stdout)));
   assert.equal(verify().status,2);
   writeFileSync(join(dir,"manifest.json"),base.stdout);
   parsed.report.structural.makespanMs=1;
   parsed.path="/not/an/input";
   writeFileSync(join(dir,"receipt.json"),JSON.stringify(parsed));
   const tamper=verify();assert.equal(tamper.status,2);assert.match(tamper.stderr,/does not match/);assert.equal(tamper.stdout,"");
   assert.equal(readFileSync(join(dir,"manifest.json"),"utf8"),base.stdout);
 }finally{rmSync(dir,{recursive:true,force:true});}
});
