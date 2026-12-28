import assert from "node:assert/strict";
import {test} from "node:test";
import {recordedTimeline} from "../src/ActionsImport.res.mjs";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {tmpdir} from "node:os";

const mapping={version:1,run_id:10,jobs:[
 {job_id:101,id:"a",needs:[],condition:"all-succeeded"},
 {job_id:102,id:"b",needs:["a"],condition:"all-succeeded"},
 {job_id:103,id:"c",needs:["b"],condition:"all-settled"}]};
const row=(id, started_at, completed_at, attempt=2)=>({id,run_id:10,run_attempt:attempt,
 status:"completed",conclusion:"success",started_at,completed_at});
const jobs=[row(101,"2026-01-01T00:00:00Z","2026-01-01T00:00:10Z"),
 row(102,"2026-01-01T00:00:12.250Z","2026-01-01T00:00:15Z"),
 row(103,null,null)];
const page=jobs=>({total_count:3,jobs});
test("native mapped timestamps preserve provider evidence and attempt coverage",()=>{
 const answer=recordedTimeline(mapping,[page(jobs)],2);
 assert.equal(answer.TAG,"Ok",answer._0);
 const r=answer._0;
 assert.equal(r.run_id,10);assert.equal(r.declared_attempt,2);assert.equal(r.tagged_jobs,3);
 assert.equal(r.timeline.pairedIntervals,2);assert.equal(r.timeline.observedSpanMs,15000);
 assert.equal(r.timeline.jobs[1].gapAfterPrerequisitesMs,2250);
 assert.equal(r.timeline.jobs[2].durationMs,null);
 assert.deepEqual(r.saved_rows[1],{id:"b",provider_job_id:102,saved_run_attempt:2,
 started_at:"2026-01-01T00:00:12.250Z",completed_at:"2026-01-01T00:00:15Z"});
});
test("partial rows, impossible dates, conflicting duplicates and mismatched attempts",()=>{
 const absent={...jobs[2]};delete absent.started_at;delete absent.completed_at;
 const ok=recordedTimeline(mapping,[page([jobs[0],jobs[1],absent])],2);
 assert.equal(ok.TAG,"Ok");assert.equal(ok._0.saved_rows[2].started_at,null);
 for(const bad of ["2026-02-30T00:00:00Z","2026-01-01","2026-01-01T00:00:00+00:00","invalid",123]){
  assert.equal(recordedTimeline(mapping,[page([{...jobs[0],started_at:bad},...jobs.slice(1)])],2).TAG,"Error");
 }
 assert.equal(recordedTimeline(mapping,[page([...jobs,{...jobs[0],started_at:"2026-01-01T00:00:01Z"}])],2).TAG,"Error");
 assert.equal(recordedTimeline(mapping,[page(jobs)],1).TAG,"Error");
});
test("recorded CLI verifies digests before replaying timing",()=>{
 const dir=mkdtempSync(join(tmpdir(),"runnel-recorded-timing-"));
 try{
  const cli=join(process.cwd(),"bin/runnel.mjs");
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:dir,encoding:"utf8"});
  writeFileSync(join(dir,"map.json"),JSON.stringify(mapping));
  writeFileSync(join(dir,"pages.json"),JSON.stringify(page(jobs)));
  const receipt=run("record-actions","10","2","map.json","pages.json");
  assert.equal(receipt.status,0,receipt.stderr);writeFileSync(join(dir,"manifest.json"),receipt.stdout);
  const out=run("timeline-recorded-actions","manifest.json","map.json","pages.json");
  assert.equal(out.status,0,out.stderr);const r=JSON.parse(out.stdout);
  assert.equal(r.timeline.observedSpanMs,15000);
  assert.deepEqual(r.source_manifest,JSON.parse(receipt.stdout));
  writeFileSync(join(dir,"pages.json"),JSON.stringify(page([{...jobs[0],completed_at:null},...jobs.slice(1)])));
  const tamper=run("timeline-recorded-actions","manifest.json","map.json","pages.json");
  assert.equal(tamper.status,2);assert.match(tamper.stderr,/digest mismatch/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test("cross-attempt timings retain provider identity, missing deltas and actual attempt tags",async()=>{
 const {compareRecordedTiming}=await import("../src/ActionsImport.res.mjs");
 const laterMap={...mapping,jobs:mapping.jobs.map(x=>x.id==="b"?{...x,job_id:202}:x)};
 const later=jobs.map(x=>({...x,run_attempt:3}));
 later[0]={...later[0],completed_at:"2026-01-01T00:00:08Z"};
 later[1]={...later[1],id:202,started_at:"2026-01-01T00:00:09Z",completed_at:"2026-01-01T00:00:13Z"};
 const result=compareRecordedTiming(mapping,[page(jobs)],laterMap,[page(later)],2,3);
 assert.equal(result.TAG,"Ok",result._0);const r=result._0, by=Object.fromEntries(r.jobs.map(x=>[x.id,x]));
 assert.equal(by.a.same_provider_job_id,true);assert.equal(by.a.durationDeltaMs,-2000);
 assert.equal(by.b.same_provider_job_id,false);assert.equal(by.b.durationDeltaMs,1250);
 assert.equal(by.b.before.provider_job_id,102);assert.equal(by.b.after.provider_job_id,202);
 assert.equal(by.c.durationDeltaMs,null);
 assert.equal(compareRecordedTiming(mapping,[page(jobs)],laterMap,[page(later)],3,2).TAG,"Error");
 const different={...laterMap,jobs:laterMap.jobs.map(j=>j.id==="b"?{...j,needs:[]}:j)};
 assert.equal(compareRecordedTiming(mapping,[page(jobs)],different,[page(later)],2,3).TAG,"Error");
});


test("cross-attempt CLI verifies both manifests before comparing",()=>{
 const dir=mkdtempSync(join(tmpdir(),"runnel-timing-compare-"));
 try{
  const cli=join(process.cwd(),"bin/runnel.mjs");
  const run=(...args)=>spawnSync(process.execPath,[cli,...args],{cwd:dir,encoding:"utf8"});
  writeFileSync(join(dir,"map.json"),JSON.stringify(mapping));
  writeFileSync(join(dir,"one.json"),JSON.stringify(page(jobs)));
  writeFileSync(join(dir,"two.json"),JSON.stringify(page(jobs.map(x=>({...x,run_attempt:3})))));
  for(const [n,attempt] of [["one","2"],["two","3"]]){
   const rec=run("record-actions","10",attempt,"map.json",n+".json");
   assert.equal(rec.status,0,rec.stderr);writeFileSync(join(dir,n+"-manifest.json"),rec.stdout);
  }
  const args=["compare-recorded-timing","one-manifest.json","map.json","one.json","--","two-manifest.json","map.json","two.json"];
  const out=run(...args);assert.equal(out.status,0,out.stderr);
  const report=JSON.parse(out.stdout);assert.equal(report.before_manifest.attempt,2);
  assert.equal(report.after_manifest.attempt,3);assert.equal(report.jobs[0].durationDeltaMs,0);
  writeFileSync(join(dir,"two.json"),JSON.stringify(page(jobs)));
  const tampered=run(...args);assert.equal(tampered.status,2);assert.match(tampered.stderr,/after: digest mismatch/);
 }finally{rmSync(dir,{recursive:true,force:true});}
});

test("actual Linebound failed-job rerun distinguishes identical clocks from changed identity",async()=>{
 const {readFileSync}=await import("node:fs");
 const {compareRecordedTiming}=await import("../src/ActionsImport.res.mjs");
 const read=n=>JSON.parse(readFileSync("examples/actions/failed-jobs-rerun/"+n,"utf8"));
 const result=compareRecordedTiming(read("map-1.json"),[read("timed-jobs-1.json")],
                                    read("map-2.json"),[read("timed-jobs-2.json")],1,2);
 assert.equal(result.TAG,"Ok",result._0);
 const by=Object.fromEntries(result._0.jobs.map(x=>[x.id,x]));
 assert.equal(by.core.same_provider_job_id,false);
 assert.equal(by.core.intervalEvidence,"same-recorded-interval");
 assert.equal(by.core.startedDeltaMs,0);assert.equal(by.core.completedDeltaMs,0);
 assert.equal(by["browser-smoke"].intervalEvidence,"different-recorded-interval");
 assert.equal(by["browser-smoke"].startedDeltaMs,80000);
 assert.equal(by["browser-smoke"].completedDeltaMs,74000);
 assert.equal(by["browser-smoke"].durationDeltaMs,-6000);
 // Canonical alternate millisecond spelling does not manufacture a change.
 const revised=read("timed-jobs-2.json");revised.jobs[1].started_at=revised.jobs[1].started_at.replace("Z",".000Z");
 const same=compareRecordedTiming(read("map-1.json"),[read("timed-jobs-1.json")],read("map-2.json"),[revised],1,2);
 assert.equal(same.TAG,"Ok",same._0);
 assert.equal(same._0.jobs.find(x=>x.id==="core").intervalEvidence,"same-recorded-interval");
});

test("equivalent duplicate provider clocks do not manufacture a conflict",()=>{
 const alternate={...jobs[0],started_at:"2026-01-01T00:00:00.000Z",completed_at:"2026-01-01T00:00:10.000Z"};
 const left=recordedTimeline(mapping,[page(jobs),page([alternate])],2);
 const right=recordedTimeline(mapping,[page([alternate]),page(jobs)],2);
 assert.equal(left.TAG,"Ok",left._0);
 assert.equal(right.TAG,"Ok",right._0);
 assert.deepEqual(left._0,right._0,"overlap order must not change recorded evidence");
 assert.equal(left._0.timeline.observedSpanMs,15000);
 assert.equal(left._0.saved_rows[0].started_at,alternate.started_at);
 const changed={...alternate,started_at:"2026-01-01T00:00:00.001Z"};
 assert.equal(recordedTimeline(mapping,[page(jobs),page([changed])],2).TAG,"Error");
});
