import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import http from 'node:http';
import { JsonStore, Workbench, providerConfig, createProvider, reviewMarkdown } from '../lib/core.mjs';
import { createServer } from '../server.mjs';

async function fixture(t,options={}){
  const dir=await mkdtemp(join(tmpdir(),'verdict-test-'));
  assert.equal(dirname(dir),tmpdir());
  const store=new JsonStore(dir);await store.init();const app=new Workbench(store,options);
  t.after(async()=>{await app.close();await rm(dir,{recursive:true,force:true});});
  return {app,store,dir};
}
const manual=(overrides={})=>({title:'真实导入测试样例',prompt:'同一任务：实现可访问的查询页面。',mode:'manual',result:'由测试创建的固定样例，不代表真实模型调用。',...overrides});
const review=(a,b,overrides={})=>({title:'测试评审',taskA:a.id,taskB:b.id,functionalVerdict:'G',functionalReason:'测试样例：A包含清楚的错误反馈，而B缺少该状态。',visualVerdict:'S',visualReason:'测试样例：两者层级一致，本项仅核验数据结构。',overallVerdict:'G',overallReason:'测试样例：根据功能差异得到综合结论。',...overrides});
async function waitFor(predicate){const until=Date.now()+2000;while(!predicate()){if(Date.now()>until)throw new Error('condition timeout');await new Promise(r=>setTimeout(r,5));}}

test('manual result persists without fabricated AI source',async t=>{
 const {app,dir}=await fixture(t);const item=await app.create(manual());assert.equal(item.status,'completed');assert.equal(item.source,'manual');
 const saved=JSON.parse(await readFile(join(dir,'workbench.json'),'utf8'));assert.equal(saved.tasks[0].id,item.id);
 const loaded=new JsonStore(dir);await loaded.init();assert.equal(loaded.state.tasks[0].result,item.result);
});
test('missing provider rejects AI generation and leaves no task',async t=>{
 const {app}=await fixture(t);await assert.rejects(app.create({...manual(),mode:'ai'}),{code:'PROVIDER_NOT_CONFIGURED'});assert.equal(app.listTasks().length,0);
});
test('input trim, type and length limits',async t=>{
 const {app}=await fixture(t);for(const invalid of [{title:' '},{prompt:''},{title:7},{result:''},{prompt:'x'.repeat(8001)},{mode:'unknown'}])await assert.rejects(app.create(manual(invalid)),{code:'INVALID_INPUT'});
 const item=await app.create(manual({title:'  ok  '}));assert.equal(item.title,'ok');
});
test('single-worker FIFO queue with deterministic test provider',async t=>{
 const calls=[];const resolvers=[];const {app}=await fixture(t,{configured:true,model:'fixture-model',provider:task=>new Promise(resolve=>{calls.push(task.title);resolvers.push(resolve);})});
 const a=await app.create({...manual({title:'A'}),mode:'ai'});await waitFor(()=>resolvers.length===1);
 const b=await app.create({...manual({title:'B'}),mode:'ai'});assert.equal(b.status,'queued');assert.deepEqual(calls,['A']);
 resolvers[0]('fixture A');await waitFor(()=>resolvers.length===2);assert.equal(a.status,'completed');assert.deepEqual(calls,['A','B']);
 resolvers[1]('fixture B');await waitFor(()=>b.status==='completed');
});
test('queued cancellation skips provider',async t=>{
 let finish;const {app}=await fixture(t,{configured:true,provider:()=>new Promise(resolve=>finish=resolve)});
 const a=await app.create({...manual(),mode:'ai'});await waitFor(()=>Boolean(finish));const b=await app.create({...manual(),mode:'ai'});
 await app.cancel(b.id);finish('fixture');await waitFor(()=>a.status==='completed'&&!app.active);assert.equal(b.status,'cancelled');assert.equal(b.result,'');
});
test('late result after cancellation never overwrites cancelled state',async t=>{
 let finish;const {app}=await fixture(t,{configured:true,provider:()=>new Promise(resolve=>finish=resolve)});
 const a=await app.create({...manual(),mode:'ai'});await waitFor(()=>Boolean(finish));await app.cancel(a.id);finish('late fixture');await waitFor(()=>!app.active);
 assert.equal(a.status,'cancelled');assert.equal(a.result,'');await assert.rejects(app.cancel(a.id),{code:'INVALID_STATE'});
});
test('provider failures recorded without leaking exception secrets',async t=>{
 const {app,dir}=await fixture(t,{configured:true,provider:async()=>{throw new Error('test-secret-never-expose');}});
 const a=await app.create({...manual(),mode:'ai'});await waitFor(()=>a.status==='failed');await waitFor(()=>!app.active);
 assert.doesNotMatch(a.error,/test-secret/);assert.doesNotMatch(await readFile(join(dir,'workbench.json'),'utf8'),/test-secret/);
});
test('restart marks interrupted work failed, preserves completed imports',async t=>{
 const {store,dir}=await fixture(t);store.state.tasks=[{id:'fixture',status:'running',result:'',updatedAt:''},{id:'manual',status:'completed',result:'retained'}];await store.save();
 const reopened=new JsonStore(dir);await reopened.init();assert.equal(reopened.state.tasks[0].status,'failed');assert.equal(reopened.state.tasks[1].result,'retained');
});
test('malformed storage is not silently replaced',async t=>{
 const {dir}=await fixture(t);await writeFile(join(dir,'workbench.json'),'{broken');await assert.rejects(new JsonStore(dir).init(),/损坏/);
});
test('GSB requires distinct completed same-prompt results and specific reasons',async t=>{
 const {app}=await fixture(t);const a=await app.create(manual());const b=await app.create(manual({result:'第二份固定测试样例'}));
 for(const invalid of [{taskB:a.id},{functionalVerdict:'bad'},{visualReason:'好看'},{overallReason:''}])await assert.rejects(app.review(review(a,b,invalid)),{code:'INVALID_INPUT'});
 const c=await app.create(manual({prompt:'不同的要求'}));await assert.rejects(app.review(review(a,c)),{code:'INVALID_INPUT'});
 const r=await app.review(review(a,b));assert.equal(r.resultA,a.result);assert.equal(r.overallVerdict,'G');assert.match(reviewMarkdown(r),/A 相对 B/);
});
test('review snapshots remain after source record change',async t=>{
 const {app}=await fixture(t);const a=await app.create(manual());const b=await app.create(manual({result:'样例二'}));const r=await app.review(review(a,b));const original=r.resultA;a.result='changed';assert.equal(r.resultA,original);
});
test('provider config requires model and key; blocks malformed and credential URLs',()=>{
 assert.equal(providerConfig({}).configured,false);
 assert.equal(providerConfig({AI_PROVIDER:'openai',AI_API_KEY:'fixture-key',AI_MODEL:'fixture-model'}).configured,true);
 for(const base of ['file:///tmp/secret','http://remote.example/v1','https://user:password@example.com/v1'])assert.equal(providerConfig({AI_PROVIDER:'openai',AI_API_KEY:'x',AI_MODEL:'m',AI_BASE_URL:base}).configured,false);
 assert.equal(providerConfig({AI_TIMEOUT_MS:'NaN'}).timeout,120000);
});
test('OpenAI-compatible transport tested only against local fixture HTTP server',async t=>{
 let received;const upstream=http.createServer(async(req,res)=>{let input='';for await(const c of req)input+=c;received={url:req.url,auth:req.headers.authorization,body:JSON.parse(input)};res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:'local fixture response'}}]}));});
 await new Promise(r=>upstream.listen(0,'127.0.0.1',r));t.after(()=>new Promise(r=>upstream.close(r)));
 const provider=createProvider({base:`http://127.0.0.1:${upstream.address().port}/v1`,model:'fixture-model',key:'fixture-key',timeout:1000});
 assert.equal(await provider({prompt:'fixture prompt'},new AbortController().signal),'local fixture response');assert.equal(received.url,'/v1/chat/completions');assert.equal(received.auth,'Bearer fixture-key');assert.equal(received.body.messages[0].content,'fixture prompt');
});
test('HTTP API, origin protection, downloads and exports',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'verdict-test-'));assert.equal(dirname(dir),tmpdir());
 const service=await createServer({dataDir:dir,config:{configured:false,model:''}});await new Promise(r=>service.server.listen(0,'127.0.0.1',r));t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${service.server.address().port}`;
 const send=(path,value,headers={})=>fetch(base+path,{method:'POST',headers:{'Content-Type':'application/json',...headers},body:JSON.stringify(value)});
 const config=await (await fetch(base+'/api/config')).json();assert.equal(config.configured,false);assert.equal(config.mode,'manual');
 assert.equal((await fetch(base+'/')).status,200);assert.match((await fetch(base+'/')).headers.get('content-security-policy'),/frame-ancestors 'none'/);
 assert.equal((await send('/api/tasks',manual(),{Origin:'https://other.example'})).status,403);
 assert.equal((await fetch(base+'/api/tasks',{method:'POST',body:'{}'})).status,415);
 assert.equal((await send('/api/tasks',{...manual(),mode:'ai'})).status,409);
 const a=await (await send('/api/tasks',manual())).json();const b=await (await send('/api/tasks',manual({result:'second fixture'}))).json();
 assert.equal((await fetch(base+`/api/tasks/${a.task.id}/result`)).headers.get('content-disposition').startsWith('attachment;'),true);
 const created=await send('/api/reviews',review(a.task,b.task));assert.equal(created.status,201);const r=(await created.json()).review;
 const md=await fetch(base+`/api/reviews/${r.id}/export`);assert.equal(md.status,200);assert.match(await md.text(),/功能：G/);
 const raw=await (await fetch(base+`/api/reviews/${r.id}/export?format=json`)).json();assert.equal(raw.resultB,'second fixture');
 assert.equal((await fetch(base+`/api/reviews/${r.id}/export?format=html`)).status,400);
 assert.equal((await fetch(base+'/.env')).status,404);assert.equal((await fetch(base+'/api/unknown')).status,404);
});
