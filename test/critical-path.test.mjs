import assert from "node:assert/strict";
import {test} from "node:test";
import {spawnSync} from "node:child_process";
import {mkdtempSync, rmSync, writeFileSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {criticalPath} from "../src/Snapshot.res.mjs";

const job = (id, needs=[]) => ({id, needs, condition:"all-succeeded", observation:"unknown"});
const snapshot = jobs => ({version:1, jobs});
const durations = values => ({version:1, jobs:Object.entries(values).map(([id,durationMs])=>({id,durationMs}))});
function ok(jobs, values) {
  const answer=criticalPath(snapshot(jobs), durations(values));
  assert.equal(answer.TAG,"Ok",answer._0);
  return answer._0;
}
test("diamond paths distinguish slack, canonical witness and parallel structural time",()=>{
  const jobs=[job("a"),job("b",["a"]),job("c",["a"]),job("d",["b","c"]),job("e")];
  const report=ok(jobs,{a:2,b:5,c:3,d:4,e:1});
  assert.equal(report.status,"complete");
  assert.equal(report.makespanMs,11);
  assert.deepEqual(report.criticalPath,["a","b","d"]);
  const byId=Object.fromEntries(report.jobs.map(r=>[r.id,r]));
  assert.deepEqual([byId.c.earliestStartMs,byId.c.latestStartMs,byId.c.slackMs],[2,4,2]);
  assert.equal(byId.e.slackMs,10);
  assert.deepEqual(report,ok([...jobs].reverse(),{e:1,d:4,c:3,b:5,a:2}));
  const tie=ok(jobs,{a:2,b:5,c:5,d:4,e:1});
  assert.deepEqual(tie.criticalPath,["a","b","d"]);
  assert.equal(tie.jobs.filter(r=>r.critical).length,4);
});
test("missing durations remain incomplete; malformed weights fail rather than impute",()=>{
  const jobs=[job("a"),job("b",["a"])];
  const incomplete=ok(jobs,{a:0});
  assert.equal(incomplete.status,"incomplete");
  assert.deepEqual(incomplete.missing,["b"]);
  assert.equal(incomplete.makespanMs,null);
  assert.deepEqual(incomplete.jobs,[]);
  const zero=ok(jobs,{a:0,b:0});
  assert.equal(zero.makespanMs,0);
  assert.deepEqual(zero.criticalPath,["a","b"]);
  for(const bad of [
    {a:-1,b:1},{a:1.5,b:1},{a:1e10,b:1},{a:1,b:1,c:1}
  ]) assert.equal(criticalPath(snapshot(jobs),durations(bad)).TAG,"Error");
  let dup=durations({a:1,b:2}); dup.jobs.push({id:"a",durationMs:0});
  assert.equal(criticalPath(snapshot(jobs),dup).TAG,"Error");
  assert.equal(criticalPath(snapshot([job("a",["a"])]),durations({a:0})).TAG,"Error");
});
test("critical path and slack agree with direct enumeration of 80 seeded small DAGs",()=>{
  let state=1250; const rand=n=>{state=(Math.imul(state,1664525)+1013904223)>>>0;return state%n;};
  for(let trial=0;trial<80;trial++){
    const n=2+rand(7), jobs=[], weights={};
    for(let i=0;i<n;i++){
      const id="j"+i, needs=[];
      for(let j=0;j<i;j++)if(rand(4)===0)needs.push("j"+j);
      jobs.push(job(id,needs));weights[id]=rand(7);
    }
    const children=Object.fromEntries(jobs.map(j=>[j.id,jobs.filter(k=>k.needs.includes(j.id)).map(k=>k.id)]));
    const paths=[];
    function walk(id,path){const p=[...path,id];if(!children[id].length) paths.push(p);else for(const next of children[id])walk(next,p);}
    for(const j of jobs)if(!j.needs.length)walk(j.id,[]);
    const cost=p=>p.reduce((a,id)=>a+weights[id],0);
    const best=Math.max(...paths.map(cost));
    const r=ok(jobs,weights);
    assert.equal(r.makespanMs,best);
    assert.equal(cost(r.criticalPath),best);
    assert.ok(paths.some(p=>JSON.stringify(p)===JSON.stringify(r.criticalPath)));
    for(const row of r.jobs){
      const through=paths.filter(p=>p.includes(row.id));
      assert.equal(row.slackMs,best-Math.max(...through.map(cost)));
      assert.equal(row.critical,row.slackMs===0);
    }
  }
});
test("CLI keeps the actual observation separate from the structural model",()=>{
  const dir=mkdtempSync(join(tmpdir(),"runnel-timing-"));
  try{
    const s=join(dir,"snapshot.json"), d=join(dir,"duration.json");
    writeFileSync(s,JSON.stringify(snapshot([job("a"),job("b",["a"])])));
    writeFileSync(d,JSON.stringify(durations({a:2,b:4})));
    const run=spawnSync(process.execPath,["bin/runnel.mjs","critical-path",s,d],{encoding:"utf8"});
    assert.equal(run.status,0,run.stderr);
    assert.equal(JSON.parse(run.stdout).makespanMs,6);
  } finally {rmSync(dir,{recursive:true,force:true});}
});
