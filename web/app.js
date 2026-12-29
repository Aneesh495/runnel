import {explain,trace,downstream,compare,bottlenecks,criticalPath,criticalRoutes} from './core/Snapshot.res.mjs';
const el=id=>document.getElementById(id);
const node=(t,v,c)=>{const n=document.createElement(t);n.textContent=String(v??'');if(c)n.className=c;return n;};
let active,interrupted,recovered,report,selected,revision,timingData;
const unwrap=r=>{if(r.TAG==='Error')throw new Error(r._0);return r._0};
const line=(c,title,info)=>{const x=node('div','','fact');x.append(node('strong',title),node('code',info));c.append(x);};
const empty=(c,msg)=>c.append(node('p',msg,'empty'));
const gate=g=>g.state+(g.by?.length?' · by '+g.by.map(b=>b.id+' ('+b.conclusion+')').join(', '):'')+(g.awaiting?.length?' · awaiting '+g.awaiting.join(', '):'');
function status(msg,err=false){el('status').textContent=msg;el('status').classList.toggle('error',err);}
function details(){
  const up=el('upstream'),down=el('downstream');up.replaceChildren();down.replaceChildren();
  if(selected===null){empty(up,'No job selected.');empty(down,'No job selected.');return;}
  const t=unwrap(trace(active,selected)),d=unwrap(downstream(active,selected));
  line(up,t.job.id,'Recorded '+t.job.observation+' / gate '+gate(t.job.gate));
  for(const x of t.recordedNonSuccess)line(up,'Recorded '+x.conclusion,x.path.join(' → '));
  for(const x of t.unfinished)line(up,'Unfinished '+x.observation,x.path.join(' → '));
  if(!t.recordedNonSuccess.length&&!t.unfinished.length)empty(up,'No upstream non-success or unfinished evidence.');
  for(const x of d.descendants)line(down,x.id+' · '+x.observation,x.path.join(' → ')+' · '+gate(x.gate));
  if(!d.descendants.length)empty(down,'No downstream jobs.');
}
function setActive(value){
  if(!Array.isArray(value?.jobs)||value.jobs.length>40)throw new Error('Load a version 1 snapshot with no more than 40 jobs.');
  const next=unwrap(explain(value));
  active=value;report=next;el('jobCount').textContent=report.jobs.length;
  el('input').value=JSON.stringify(active,null,2);
  if(!report.jobs.some(x=>x.id===selected))selected=report.jobs.find(x=>x.id==='publish')?.id??report.jobs[0]?.id??null;
  const jobs=el('jobs');jobs.replaceChildren();
  for(const row of report.jobs){
    const b=node('button','','job');b.dataset.job=row.id;b.type='button';b.setAttribute('aria-pressed',String(row.id===selected));
    b.append(node('strong',row.id),node('span','Observed: '+row.observation,'obs'),node('span','Gate: '+gate(row.gate),'gate '+row.gate.state));
    b.onclick=()=>{selected=row.id;for(const other of jobs.querySelectorAll('button'))other.setAttribute('aria-pressed',String(other.dataset.job===selected));details();};jobs.append(b);
  }
  if(!report.jobs.length)empty(jobs,'No jobs in this snapshot.');
  details();const changes=el('comparison'),blocks=el('bottlenecks');changes.replaceChildren();blocks.replaceChildren();
  try{const result=unwrap(compare(active,recovered));for(const x of result.changes)line(changes,x.id,[x.observation?'Observed '+x.observation.before+' → '+x.observation.after:'',x.gate?'Gate '+gate(x.gate.before)+' → '+gate(x.gate.after):''].filter(Boolean).join(' / '));if(!result.changes.length)empty(changes,'No changes from recovered fixture.');}catch(e){empty(changes,e.message);}
  const b=unwrap(bottlenecks(active));
  for(const x of [...b.recordedNonSuccess,...b.unfinished])line(blocks,x.id+' · '+x.observation,'Directly affects '+x.affected.join(', '));
  if(!b.recordedNonSuccess.length&&!b.unfinished.length)empty(blocks,'No non-success or unfinished direct prerequisites.');
  const controls=el('durationControls');controls.replaceChildren();const demo={test:12000,scan:6000,publish:4000,archive:2000};
  for(const x of report.jobs){const label=node('label',x.id+' (ms)');const input=node('input','');input.type='number';input.min=0;input.max=1000000000;input.step=1;input.value=Object.hasOwn(demo,x.id)?demo[x.id]:1000;input.dataset.id=x.id;label.append(input);controls.append(label);}
  calcTiming();status('Snapshot validated by the original ReScript engine.');
}
function calcTiming(){
  const jobs=[...el('durationControls').querySelectorAll('input')].map(n=>({id:n.dataset.id,durationMs:n.valueAsNumber}));
  const durations={version:1,jobs};const p=unwrap(criticalPath(active,durations)),c=unwrap(criticalRoutes(active,durations));timingData={durations,path:p,routes:c};
  el('makespan').textContent=p.makespanMs+' ms';el('routes').textContent=c.criticalRouteCount;
  el('path').textContent='Critical path: '+(p.criticalPath.join(' → ')||'empty graph');
  const timeline=el('timeline');timeline.replaceChildren();
  for(const row of p.jobs){const a=node('div','','bar'),track=node('div','','track'),bar=node('b','',row.critical?'critical':'');bar.style.left=(100*row.earliestStartMs/Math.max(1,p.makespanMs))+'%';bar.style.width=(100*row.durationMs/Math.max(1,p.makespanMs))+'%';track.title='Start '+row.earliestStartMs+' ms · duration '+row.durationMs+' ms · slack '+row.slackMs+' ms';track.append(bar);a.append(node('span',row.id),track);timeline.append(a);}
}
async function data(path){const response=await fetch(path);if(!response.ok)throw new Error('Missing local '+path);return response.json();}
async function start(){try{const source=await data('./source.json');revision=source.revision;[interrupted,recovered]=await Promise.all([data('./examples/interrupted.json'),data('./examples/recovered.json')]);document.body.dataset.revision=revision;el('revision').textContent='Source '+revision.slice(0,12);setActive(interrupted);
    el('interrupted').onclick=()=>setActive(interrupted);el('recovered').onclick=()=>setActive(recovered);
    el('apply').onclick=()=>{try{if(el('input').value.length>32768)throw new Error('Input exceeds 32 KiB');setActive(JSON.parse(el('input').value));}catch(e){status(e.message,true);}};
    el('timing').onclick=()=>{try{calcTiming();status('Explicit-duration model recomputed.');}catch(e){status(e.message,true);}};
    el('export').onclick=()=>{const local={revision,active,report,selected,timing:timingData};const u=URL.createObjectURL(new Blob([JSON.stringify(local,null,2)+'\n'],{type:'application/json'}));const a=node('a','');a.href=u;a.download='runnel-native-evidence.json';document.body.append(a);a.click();a.remove();setTimeout(()=>URL.revokeObjectURL(u),1000);};
  }catch(e){status('Native initialization failed: '+e.message,true);}}
start();
