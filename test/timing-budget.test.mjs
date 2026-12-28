import assert from "node:assert/strict";
import {test} from "node:test";
import {timingBudget} from "../src/Snapshot.res.mjs";
const job=(id,needs=[])=>({id,needs,condition:"all-succeeded",observation:"unknown"});
const snapshot=jobs=>({version:1,jobs});
const weights=values=>snapshot(Object.entries(values).map(([id,durationMs])=>({id,durationMs})));
const request=(budget,offers)=>({version:1,budget,offers});
const solve=(jobs,base,budget,offers)=>timingBudget(snapshot(jobs),weights(base),request(budget,offers));
function ok(jobs,base,budget,offers){const x=solve(jobs,base,budget,offers);assert.equal(x.TAG,"Ok",x._0);return x._0;}
test("budgeted portfolios capture tied-route synergy, not independent greedy gains",()=>{
 const jobs=[job("a"),job("b"),job("c")],base={a:10,b:10,c:8};
 const offers=[{id:"a",durationMs:3,cost:2},{id:"b",durationMs:3,cost:2},{id:"c",durationMs:2,cost:1}];
 const one=ok(jobs,base,3,offers);
 assert.equal(one.optimalMakespanMs,10);assert.equal(one.cost,0);assert.deepEqual(one.selected,[]);
 const two=ok(jobs,base,4,offers);
 assert.equal(two.optimalMakespanMs,8);assert.equal(two.cost,4);assert.deepEqual(two.selected,["a","b"]);
 assert.equal(two.savingsMs,2);
 const full=ok(jobs,base,5,offers);
 assert.equal(full.optimalMakespanMs,3);assert.equal(full.cost,5);assert.deepEqual(full.selected,["a","b","c"]);
 assert.deepEqual(ok([...jobs].reverse(),base,5,[...offers].reverse()),full);
});
test("native budget subset choices match independent literal path enumeration",()=>{
 let comparisons=0;
 for(let mask=0;mask<256;mask++){
  const jobs=[];let bit=0;
  for(let i=0;i<5;i++){const needs=[];for(let j=0;j<i;j++,bit++)if(mask&(1<<(bit%8)))needs.push("n"+j);jobs.push(job("n"+i,needs));}
  const base=Object.fromEntries(jobs.map((j,i)=>[j.id,(mask+i*3)%11]));
  const offers=jobs.map((j,i)=>({id:j.id,durationMs:Math.floor(base[j.id]/2),cost:(mask+i)%4}));
  const paths=[];function walk(id,p){const path=[...p,id],children=jobs.filter(j=>j.needs.includes(id));if(!children.length)paths.push(path);else children.forEach(j=>walk(j.id,path));}
  jobs.filter(j=>!j.needs.length).forEach(j=>walk(j.id,[]));
  const budget=mask%9;let best=null,count=0,optimal=0;
  for(let code=0;code<32;code++){
   const selected=offers.filter((_,i)=>code&(1<<(4-i))),cost=selected.reduce((a,v)=>a+v.cost,0);
   if(cost>budget)continue;
   count++;const revised={...base,...Object.fromEntries(selected.map(v=>[v.id,v.durationMs]))};
   const makespan=Math.max(...paths.map(path=>path.reduce((a,id)=>a+revised[id],0)));
   if(!best||makespan<best.makespan||(makespan===best.makespan&&cost<best.cost)){
    best={makespan,cost,selected:selected.map(x=>x.id),revised};optimal=1;
   }else if(makespan===best.makespan&&cost===best.cost)optimal++;
  }
  const actual=ok(jobs,base,budget,offers);
  assert.deepEqual([actual.optimalMakespanMs,actual.cost,actual.selected],[best.makespan,best.cost,best.selected]);
  assert.equal(actual.feasiblePortfolios,count);assert.equal(actual.cooptimalPortfolios,optimal);
  assert.equal(actual.criticalPath.reduce((sum,id)=>sum+best.revised[id],0),best.makespan);
  comparisons++;
 }
 console.log(`Budget portfolio: ${comparisons} literal DAG/path-subset comparisons`);
});
test("bounded budget inputs fail closed and empty offers are valid",()=>{
 const jobs=[job("a"),job("b",["a"])],base={a:2,b:1};
 for(const [duration,budget,offers] of [[{a:2},1,[]],[base,-1,[]],[base,0.5,[]],
 [base,1,[{id:"a",durationMs:3,cost:1}]],[base,1,[{id:"a",durationMs:1,cost:-1}]],
 [base,1,[{id:"c",durationMs:1,cost:1}]],[base,1,[{id:"a",durationMs:1,cost:1},{id:"a",durationMs:0,cost:1}]]])
  assert.equal(solve(jobs,duration,budget,offers).TAG,"Error");
 const empty=ok(jobs,base,0,[]);assert.equal(empty.optimalMakespanMs,3);assert.equal(empty.feasiblePortfolios,1);
 const many=Array.from({length:13},(_,i)=>job("n"+i)),values=Object.fromEntries(many.map(j=>[j.id,1]));
 assert.equal(solve(many,values,13,many.map(j=>({id:j.id,durationMs:0,cost:1}))).TAG,"Error");
});
