// Run from two separately built, exact source checkouts. The first argument
// is the baseline's compiled Snapshot module; the second is optional and
// defaults to this checkout. All reported wall times are host-specific.
import {performance} from "node:perf_hooks";
import {pathToFileURL} from "node:url";
import {resolve} from "node:path";
import assert from "node:assert/strict";

if(process.argv.length<3||process.argv.length>4){
 console.error("usage: node scripts/benchmark-timing-savings.mjs BASELINE_SNAPSHOT_MJS [CANDIDATE_SNAPSHOT_MJS]");
 process.exit(2);
}
const before=(await import(pathToFileURL(resolve(process.argv[2])))).timingSavings;
const after=(await import(process.argv[3]?pathToFileURL(resolve(process.argv[3])):new URL("../src/Snapshot.res.mjs",import.meta.url))).timingSavings;
function run(impl,s,d,a){
 const start=performance.now(), result=impl(s,d,a);
 assert.equal(result.TAG,"Ok",result._0);
 return [performance.now()-start,result];
}
function inputs(n){
 const jobs=[],durations=[],alternatives=[];let prior=[];
 for(let i=0;i<n;i++){
  const prefix="s"+String(i).padStart(5,"0");
  const ids=i%8===0?[prefix+"a",prefix+"b"]:[prefix+"a"];
  for(const [k,id] of ids.entries()){
   jobs.push({id,needs:prior,condition:"all-succeeded",observation:"unknown"});
   durations.push({id,durationMs:4+k});
  }
  if(i%8===0&&alternatives.length<32)alternatives.push({id:ids.at(-1),durationMs:0});
  prior=ids;
 }
 return [{version:1,jobs},{version:1,jobs:durations},{version:1,jobs:alternatives}];
}
const median=list=>[...list].sort((a,b)=>a-b)[Math.floor(list.length/2)];
const warm=inputs(96);run(before,...warm);run(after,...warm);
for(const n of [512,1024,2048,4096]){
 const args=inputs(n),baselineMs=[],candidateMs=[];
 for(let i=0;i<3;i++){
  let x,y;
  if(i%2===0){x=run(before,...args);y=run(after,...args);}
  else{y=run(after,...args);x=run(before,...args);}
  assert.deepEqual(x[1],y[1]); // Full witness and critical-set output equality.
  baselineMs.push(x[0]);candidateMs.push(y[0]);
 }
 console.log(JSON.stringify({stages:n,jobs:args[0].jobs.length,alternatives:args[2].jobs.length,
  baselineMs,candidateMs,baselineMedian:median(baselineMs),candidateMedian:median(candidateMs),
  outputEqual:true}));
}


// Vary graph composition and the fraction of unchanged longest paths.
// Sparse independent chains and dense joined stages have different edge counts.
// All-critical reductions are the negative control for fast-path applicability.
function shape(width,depth,dense,control){
 const jobs=[],weights=[],changes=[];let prev=[];
 for(let i=0;i<depth;i++){
  const ids=Array.from({length:width},(_,k)=>"j"+String(i).padStart(5,"0")+"-"+k);
  for(let k=0;k<width;k++){
   jobs.push({id:ids[k],needs:dense?prev:i?[prev[k]]:[],condition:"all-succeeded",observation:"unknown"});
   weights.push({id:ids[k],durationMs:k===0?10:1+k});
  }
  if(i<64){const k=control==="critical"?0:control==="mixed"?i%width:1+(i%(width-1));changes.push({id:ids[k],durationMs:0});}
  prev=ids;
 }
 return [{version:1,jobs},{version:1,jobs:weights},{version:1,jobs:changes}];
}
for(const [name,width,depth,dense,control] of [["sparse",8,256,false,"noncritical"],["dense",6,512,true,"noncritical"],["mixed",6,512,true,"mixed"],["all-critical-control",6,512,true,"critical"]]){
 const args=shape(width,depth,dense,control),baselineMs=[],candidateMs=[];
 for(let i=0;i<3;i++){
  let a,b;if(i%2){b=run(after,...args);a=run(before,...args);}else{a=run(before,...args);b=run(after,...args);}
  assert.deepEqual(a[1],b[1]);baselineMs.push(a[0]);candidateMs.push(b[0]);
 }
 console.log(JSON.stringify({name,jobs:args[0].jobs.length,edges:args[0].jobs.reduce((sum,j)=>sum+j.needs.length,0),alternatives:args[2].jobs.length,baselineMs,candidateMs,baselineMedian:median(baselineMs),candidateMedian:median(candidateMs),outputEqual:true}));
}
