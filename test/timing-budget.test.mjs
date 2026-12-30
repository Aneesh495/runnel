import assert from "node:assert/strict";
import {test} from "node:test";
import {timingBudget, timingFrontier, verifyTimingFrontier} from "../src/Snapshot.res.mjs";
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
  const w=actual.searchWork;
  assert.equal(w.evaluatedPortfolios+w.prunedPortfolios,count);
  assert.equal(w.leafModelEvaluations+w.leafMemoHits,w.evaluatedPortfolios);
  assert.equal(w.modelEvaluations,1+w.boundModelEvaluations+w.leafModelEvaluations);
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

test("strict bound and witness memo retain exact tied and pruned counts",()=>{
 const jobs=Array.from({length:12},(_,i)=>job("n"+String(i).padStart(2,"0")));
 const base=Object.fromEntries(jobs.map(j=>[j.id,100]));
 const costly=jobs.map(j=>({id:j.id,durationMs:100,cost:1}));
 const a=ok(jobs,base,12,costly),w=a.searchWork;
 assert.equal(a.feasiblePortfolios,4096);assert.equal(a.cooptimalPortfolios,1);
 assert.deepEqual(a.selected,[]);
 assert.equal(w.evaluatedPortfolios,4);assert.equal(w.prunedPortfolios,4092);
 assert.equal(w.modelEvaluations,2);assert.equal(w.leafMemoHits,4);
 assert.ok(w.boundMemoHits>0);assert.ok(w.countMemoStates>0);
 const free=ok(jobs,base,0,costly.map(x=>({...x,cost:0}))),dw=free.searchWork;
 assert.equal(free.feasiblePortfolios,4096);assert.equal(free.cooptimalPortfolios,4096);
 assert.deepEqual(free.selected,[]);
 assert.equal(dw.evaluatedPortfolios,4096);assert.equal(dw.prunedPortfolios,0);
 assert.equal(dw.leafMemoHits,4096);assert.equal(dw.modelEvaluations,2);
 // Equal makespan and cost must not be pruned; zero-cost effective offers
 // can have different witnesses, and multiple co-optimal selections count.
 const tied=ok([job("a"),job("b"),job("c")],{a:10,b:10,c:20},0,
 [{id:"a",durationMs:1,cost:0},{id:"b",durationMs:2,cost:0}]);
 assert.equal(tied.cooptimalPortfolios,4);assert.deepEqual(tied.selected,[]);
 assert.equal(tied.searchWork.evaluatedPortfolios+tied.searchWork.prunedPortfolios,4);
 console.log("Budget proof accounting: 4096 feasible, 4092 strict-pruned, 4 evaluated; all 4096 equal free leaves retained, exactly 2 forward evaluations each.");
});

function frontier(jobs,base,budget,offers) {
 const x=timingFrontier(snapshot(jobs),weights(base),request(budget,offers));assert.equal(x.TAG,"Ok",x._0);return x._0;
}
test("native cost frontier matches independent literal dominance and every affordable budget",()=>{
 let points=0,leaves=0,choices=0;
 for(let seed=0;seed<512;seed++){
  const jobs=Array.from({length:5},(_,i)=>job("n"+i,Array.from({length:i},(_,j)=>"n"+j).filter((_,j)=>(seed>>((i+j)%9))&1)));
  const base=Object.fromEntries(jobs.map((j,i)=>[j.id,(seed+i*7)%15]));
  const offers=jobs.map((j,i)=>({id:j.id,durationMs:Math.floor(base[j.id]*((seed+i)%4)/3),cost:(seed+i*3)%5}));
  const cap=seed%13,paths=[];
  function walk(id,p){const path=[...p,id],children=jobs.filter(j=>j.needs.includes(id));if(!children.length)paths.push(path);else children.forEach(j=>walk(j.id,path));}
  jobs.filter(j=>!j.needs.length).forEach(j=>walk(j.id,[]));
  const literal=[];
  for(let mask=0;mask<32;mask++){
   const selected=offers.filter((_,i)=>mask&(1<<(4-i))),cost=selected.reduce((s,o)=>s+o.cost,0);
   if(cost>cap)continue;
   const revised={...base,...Object.fromEntries(selected.map(o=>[o.id,o.durationMs]))};
   const makespan=Math.max(...paths.map(p=>p.reduce((s,id)=>s+revised[id],0)));
   literal.push({cost,makespan,selected:selected.map(o=>o.id),revised});
  }
  const nondominated=literal.filter(p=>!literal.some(q=>q.cost<=p.cost&&q.makespan<=p.makespan&&(q.cost<p.cost||q.makespan<p.makespan)))
   .filter((p,i,a)=>a.findIndex(q=>q.cost===p.cost&&q.makespan===p.makespan)===i)
   .sort((a,b)=>a.cost-b.cost);
  const actual=frontier(jobs,base,cap,offers);
  assert.equal(actual.feasiblePortfolios,literal.length);
  assert.equal(actual.modelEvaluations+actual.memoHits,literal.length+1);
  assert.equal(actual.points.length,nondominated.length);
  for(let i=0;i<nondominated.length;i++){
   const expected=nondominated[i],point=actual.points[i];
   assert.deepEqual([point.cost,point.makespanMs,point.selected],[expected.cost,expected.makespan,expected.selected]);
   assert.equal(point.cooptimalPortfolios,literal.filter(q=>q.cost===expected.cost&&q.makespan===expected.makespan).length);
   assert.ok(paths.some(path=>point.criticalPath.length>0&&point.criticalPath.length<=path.length&&point.criticalPath.every((id,j)=>path[j]===id)));
   assert.equal(point.criticalPath.reduce((s,id)=>s+expected.revised[id],0),expected.makespan);
   if(i)assert.ok(actual.points[i-1].cost<point.cost&&actual.points[i-1].makespanMs>point.makespanMs);
   points++;
  }
  for(let budget=0;budget<=cap;budget++){
   const expected=literal.filter(x=>x.cost<=budget).sort((a,b)=>a.makespan-b.makespan||a.cost-b.cost)[0];
   const point=actual.points.filter(x=>x.cost<=budget).at(-1);
   assert.deepEqual([point.makespanMs,point.cost,point.selected],[expected.makespan,expected.cost,expected.selected]);choices++;
  }
  const best=ok(jobs,base,cap,offers);
  assert.deepEqual([best.cost,best.optimalMakespanMs,best.selected],[actual.points.at(-1).cost,actual.points.at(-1).makespanMs,actual.points.at(-1).selected]);
  leaves+=literal.length;
 }
 console.log(`Budget frontier: 512 literal DAGs, ${leaves} affordable leaves, ${points} nondominated points, ${choices} budget choices`);
});
test("frontier ties, normalized receipt and altered claims are checked",()=>{
 const jobs=[job("a"),job("b"),job("c")],base={a:10,b:10,c:20};
 const offers=[{id:"a",durationMs:1,cost:0},{id:"b",durationMs:2,cost:0},{id:"c",durationMs:5,cost:3}];
 const report=frontier(jobs,base,3,offers);
 assert.deepEqual(report.points.map(p=>[p.cost,p.makespanMs,p.cooptimalPortfolios,p.selected]),[[0,20,4,[]],[3,5,1,["a","b","c"]]]);
 assert.deepEqual(frontier([...jobs].reverse(),base,3,[...offers].reverse()),report);
 const check=receipt=>verifyTimingFrontier(snapshot(jobs),weights(base),request(3,offers),receipt);
 assert.equal(check(report).TAG,"Ok");
 for(const mutate of [r=>r.points.pop(),r=>r.points[0].cooptimalPortfolios++,r=>r.points[1].criticalPath=["a"],r=>r.points[0].selected=["a"],r=>r.jobs[0].durationMs++,r=>r.modelEvaluations++]) {
  const bad=structuredClone(report);mutate(bad);assert.equal(check(bad).TAG,"Error");
 }
 assert.equal(verifyTimingFrontier(snapshot(jobs),weights({...base,b:11}),request(3,offers),report).TAG,"Error");
 const empty=frontier([job("a")],{a:2},0,[]);
 assert.deepEqual(empty.points.map(p=>[p.cost,p.makespanMs,p.selected]),[[0,2,[]]]);
 const many=Array.from({length:12},(_,i)=>job("n"+i)),durations=Object.fromEntries(many.map(j=>[j.id,100]));
 const noops=frontier(many,durations,0,many.map(j=>({id:j.id,durationMs:100,cost:0})));
 assert.equal(noops.feasiblePortfolios,4096);assert.equal(noops.points.length,1);
 assert.equal(noops.points[0].cooptimalPortfolios,4096);assert.equal(noops.modelEvaluations,1);assert.equal(noops.memoHits,4096);
 console.log("Frontier proof: six altered receipts rejected, changed inputs rejected, all 4096 free ties retained from one effective model.");
});

test("affordable suffixes use closed cardinalities without changing the budget proof",()=>{
 const jobs=Array.from({length:12},(_,i)=>job("n"+String(i).padStart(2,"0")));
 const base=Object.fromEntries(jobs.map(j=>[j.id,100]));
 const offers=jobs.map((j,i)=>({id:j.id,durationMs:100,cost:1+(i%3)}));
 const budget=offers.reduce((sum,x)=>sum+x.cost,0);
 const actual=ok(jobs,base,budget,offers);
 assert.deepEqual(actual.selected,[]);
 assert.equal(actual.optimalMakespanMs,100);
 assert.equal(actual.cost,0);
 assert.equal(actual.feasiblePortfolios,4096);
 assert.equal(actual.cooptimalPortfolios,1);
 assert.equal(actual.searchWork.prunedPortfolios+actual.searchWork.evaluatedPortfolios,4096);
 // Full-budget suffixes share a single closed-form state per index.
 assert.ok(actual.searchWork.countMemoStates<=13,JSON.stringify(actual.searchWork));
 const free=ok(jobs,base,0,offers.map(o=>({...o,cost:0})));
 assert.equal(free.feasiblePortfolios,4096);assert.equal(free.cooptimalPortfolios,4096);
 assert.equal(free.searchWork.countMemoStates,1);
});
