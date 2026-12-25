import assert from "node:assert/strict";
import {test} from "node:test";
import {recordedTimeline} from "../src/Snapshot.res.mjs";
const j=(id,needs=[],observation="unknown")=>({id,needs,condition:"all-succeeded",observation});
const s=jobs=>({version:1,jobs});
const time=rows=>({version:1,jobs:rows.map(([id,startedMs,completedMs])=>({id,startedMs,completedMs}))});
function ok(jobs,rows){
  const got=recordedTimeline(s(jobs),time(rows));
  assert.equal(got.TAG,"Ok",got._0);
  return got._0;
}
test("timeline separates observations, complete intervals, unknown clocks and structural anomalies",()=>{
  const jobs=[j("a",[],"success"),j("b",["a"]),j("c",["a"],"failure"),j("d",["b","c"]),
    j("e",["missing","b"]),j("missing"),j("running"),j("completion-only")];
  const rows=[["a",0,10],["b",12,22],["c",7,18],["d",25,30],
    ["e",20,21],["running",20,null],["completion-only",null,12]];
  const report=ok(jobs,rows), by=Object.fromEntries(report.jobs.map(x=>[x.id,x]));
  assert.equal(report.pairedIntervals,5);
  assert.equal(report.peakConcurrentObserved,2);
  assert.equal(report.observedSpanMs,30);
  assert.deepEqual(report.missingRows,["missing"]);
  assert.equal(by.a.observation,"success");
  assert.equal(by.a.gapAfterPrerequisitesMs,null);
  assert.equal(by.b.gapAfterPrerequisitesMs,2);
  assert.equal(by.d.prerequisitesCompletedMs,22);
  assert.equal(by.d.gapAfterPrerequisitesMs,3);
  assert.deepEqual(by.c.earlyAgainstKnownPrerequisites,["a"]);
  assert.equal(by.c.gapAfterPrerequisitesMs,null);
  assert.deepEqual(by.e.earlyAgainstKnownPrerequisites,["b"]);
  assert.deepEqual(by.e.missingPrerequisiteCompletions,["missing"]);
  assert.equal(by.e.prerequisitesCompletedMs,null);
  assert.equal(by.running.durationMs,null);
  assert.equal(by["completion-only"].durationMs,null);
  assert.deepEqual(report,ok([...jobs].reverse(),[...rows].reverse()));
});
test("half-open intervals, simultaneous boundaries and zero durations",()=>{
  const jobs=[j("a"),j("b"),j("c"),j("d")];
  const r=ok(jobs,[["a",0,10],["b",10,20],["c",10,10],["d",null,null]]);
  assert.equal(r.peakConcurrentObserved,1);
  assert.equal(r.pairedIntervals,3);
  assert.equal(r.observedSpanMs,20);
  const empty=ok(jobs,[]);
  assert.equal(empty.peakConcurrentObserved,0);
  assert.equal(empty.observedSpanMs,null);
});
test("80 seeded interval sweeps match direct half-open overlap oracle",()=>{
  let seed=1252;const rand=n=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed%n;};
  for(let k=0;k<80;k++){
    const jobs=[],rows=[];for(let i=0;i<12;i++){
      const id="j"+i,a=rand(20),b=a+rand(8);jobs.push(j(id));rows.push([id,a,b]);
    }
    const r=ok(jobs,rows);
    assert.equal(r.peakConcurrentObserved,Math.max(...Array.from({length:28},(_,t)=>rows.filter(x=>x[1]<=t&&t<x[2]).length)));
    assert.equal(r.observedSpanMs,Math.max(...rows.map(x=>x[2]))-Math.min(...rows.map(x=>x[1])));
  }
});
test("invalid evidence fails rather than fabricating a timeline",()=>{
  const jobs=s([j("a")]);
  for(const rows of [[["a",2,1]],[["a",-1,1]],[["a",.2,1]],[["b",1,2]],[["a",0,1],["a",0,1]]])
    assert.equal(recordedTimeline(jobs,time(rows)).TAG,"Error");
  assert.equal(recordedTimeline(jobs,{version:1,jobs:[{id:"a",startedMs:0}]}).TAG,"Error");
});
