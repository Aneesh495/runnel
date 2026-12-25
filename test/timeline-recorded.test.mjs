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
