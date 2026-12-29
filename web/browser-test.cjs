const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),http=require('node:http'),path=require('node:path');
const {chromium}=require('playwright');
async function main(){
 let base=process.argv[2],server;const rev=process.argv[3];
 if(!base.startsWith('https://')){
   const root=path.resolve(base),types={'.html':'text/html','.js':'text/javascript','.mjs':'text/javascript','.css':'text/css','.json':'application/json'};
   server=http.createServer(async(req,res)=>{const u=new URL(req.url,'http://localhost');const f=path.resolve(root,u.pathname==='/'?'index.html':u.pathname.slice(1));if(!f.startsWith(root+path.sep)||!types[path.extname(f)]){res.writeHead(404).end();return;}try{const b=await fs.readFile(f);res.writeHead(200,{'content-type':types[path.extname(f)]});res.end(b);}catch{res.writeHead(404).end();}});
   await new Promise(r=>server.listen(0,'127.0.0.1',r));base='http://127.0.0.1:'+server.address().port+'/';
 }
 const browser=await chromium.launch({headless:true});
 try{
  const page=await browser.newPage({viewport:{width:1280,height:720},acceptDownloads:true}),errors=[],reqs=[];
  page.on('pageerror',e=>errors.push(e.message));page.on('request',r=>reqs.push(r.url()));
  await page.goto(base);await page.waitForFunction(v=>document.body.dataset.revision===v,rev,{timeout:45000});
  await page.waitForFunction(()=>document.querySelectorAll('#jobs button').length===4,undefined,{timeout:45000});
  const get=id=>page.locator('#'+id);
  assert.match(await page.locator('[data-job=publish]').innerText(),/Observed: unknown[\s\S]*Gate: blocked/);
  await page.locator('[data-job=archive]').click();assert.match(await get('upstream').innerText(),/archive → publish → test/);
  assert.match(await get('makespan').innerText(),/18000 ms/);
  await page.locator('[data-id=scan]').fill('12000');await get('timing').click();assert.equal(await get('routes').innerText(),'2');
  await get('recovered').click();assert.match(await page.locator('[data-job=publish]').innerText(),/Observed: unknown[\s\S]*Gate: ready/);
  assert.match(await get('comparison').innerText(),/No changes/);
  await page.getByText('Inspect or load your own local JSON',{exact:false}).click();
  await get('input').fill(JSON.stringify({version:1,jobs:[{id:'a',needs:['a'],condition:'all-succeeded',observation:'unknown'}]}));await get('apply').click();assert.ok(await get('status').evaluate(n=>n.classList.contains('error')));assert.equal(await get('jobCount').innerText(),'4');
  await get('input').fill(JSON.stringify({version:1,jobs:[{id:'compile',needs:[],condition:'all-succeeded',observation:'success'},{id:'ship',needs:['compile'],condition:'all-succeeded',observation:'unknown'}]}));await get('apply').click();assert.equal(await get('jobCount').innerText(),'2');assert.match(await page.locator('[data-job=ship]').innerText(),/Gate: ready/);
  const event=page.waitForEvent('download');await get('export').click();const d=await event;const payload=JSON.parse(await fs.readFile(await d.path(),'utf8'));assert.equal(payload.revision,rev);assert.equal(payload.report.jobs.length,2);assert.equal(payload.timing.path.makespanMs,2000);
  await get('interrupted').click();await page.setViewportSize({width:390,height:844});await page.waitForFunction(()=>document.documentElement.scrollWidth<=innerWidth);
  assert.deepEqual(errors,[]);assert.ok(reqs.some(url=>url.includes('/core/Snapshot.res.mjs')));assert.ok(reqs.every(url=>url.startsWith(base)||url.startsWith('blob:')));
  console.log('Actual compiled ReScript: gate/observation distinction, trace, recovery comparison, exact tied routes, invalid graph, local import/export and mobile; no network service.');
 }finally{await browser.close();if(server)await new Promise(r=>server.close(r));}
}
main().catch(e=>{console.error(e);process.exit(1);});
