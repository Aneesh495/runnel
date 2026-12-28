import assert from "node:assert/strict";
import {test} from "node:test";
import {criticalRoutes} from "../src/Snapshot.res.mjs";
const job=(id,needs=[])=>({id,needs,condition:"all-succeeded",observation:"unknown"});
const snapshot=jobs=>({version:1,jobs});
const durations=values=>({version:1,jobs:Object.entries(values).map(([id,durationMs])=>({id,durationMs}))});
function routes(jobs,weights) {
  const r=criticalRoutes(snapshot(jobs),durations(weights));
  assert.equal(r.TAG,"Ok",r._0);
  return r._0;
}
test("exact critical-route census matches all 3072 five-vertex weighted DAGs",()=>{
  for(let mask=0;mask<1024;mask++){
    const jobs=[];let edge=0;
    for(let i=0;i<5;i++){
      const needs=[];
      for(let k=0;k<i;k++,edge++) if(mask&(1<<edge)) needs.push("n"+k);
      jobs.push(job("n"+i,needs));
    }
    const paths=[];
    function walk(id,prefix){
      const path=[...prefix,id],children=jobs.filter(x=>x.needs.includes(id));
      if(!children.length)paths.push(path);else children.forEach(x=>walk(x.id,path));
    }
    jobs.filter(x=>!x.needs.length).forEach(x=>walk(x.id,[]));
    for(let profile=0;profile<3;profile++){
      const weights=Object.fromEntries(jobs.map((j,i)=>[j.id,profile===0?0:(mask+i*profile)%4]));
      const length=path=>path.reduce((sum,id)=>sum+weights[id],0);
      const span=Math.max(...paths.map(length));
      const exact=paths.filter(path=>length(path)===span);
      const report=routes(jobs,weights);
      assert.equal(report.makespanMs,span);
      assert.equal(report.criticalRouteCount,String(exact.length));
      const actual=Object.fromEntries(report.jobs.map(x=>[x.id,x]));
      for(const j of jobs){
        const count=exact.filter(path=>path.includes(j.id)).length;
        assert.equal(actual[j.id].criticalRoutesThrough,String(count));
        assert.equal(actual[j.id].mandatory,count===exact.length);
      }
      assert.deepEqual(routes([...jobs].reverse(),weights),report);
    }
  }
});
test("exponential tied branches remain exact without enumerating routes",()=>{
  const jobs=[job("start")], weights={start:1};let prev=["start"];
  for(let i=0;i<160;i++){
    const ids=["a"+i,"b"+i];
    ids.forEach(id=>{jobs.push(job(id,prev));weights[id]=1;});
    prev=ids;
  }
  jobs.push(job("end",prev));weights.end=1;
  const report=routes(jobs,weights), total=2n**160n, half=2n**159n;
  assert.equal(report.makespanMs,162);
  assert.equal(report.criticalRouteCount,total.toString());
  for(const row of report.jobs){
    const mandatory=row.id==="start"||row.id==="end";
    assert.equal(row.mandatory,mandatory);
    assert.equal(row.criticalRoutesThrough,(mandatory?total:half).toString());
  }
});
test("missing evidence and invalid durations never produce a route count",()=>{
  const jobs=[job("a"),job("b",["a"])];
  assert.deepEqual(routes(jobs,{a:1}),{version:1,model:"unlimited-parallel-structural-critical-routes",
    status:"incomplete",missing:["b"],makespanMs:null,criticalRouteCount:null,jobs:[]});
  assert.equal(routes([],{}).criticalRouteCount,"0");
  assert.equal(criticalRoutes(snapshot(jobs),durations({a:0,b:-1})).TAG,"Error");
  assert.equal(criticalRoutes(snapshot(jobs),durations({a:0,b:1,c:2})).TAG,"Error");
});
