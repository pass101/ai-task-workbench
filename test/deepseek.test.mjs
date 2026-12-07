import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp,rm,readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join,dirname } from 'node:path';
import { providerConfig,createProvider } from '../lib/core.mjs';
import { createServer } from '../server.mjs';

const KEY='fixture-deepseek-key-not-a-real-credential';
const config=(extra={})=>providerConfig({AI_PROVIDER:'deepseek',DEEPSEEK_API_KEY:KEY,...extra});
async function upstream(t,handler){
 const server=http.createServer(handler);
 await new Promise(r=>server.listen(0,'127.0.0.1',r));
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));});
 return `http://127.0.0.1:${server.address().port}`;
}
function output(res,data){res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));}

test('DeepSeek profile has current defaults and never inherits another provider key or endpoint',()=>{
 const c=config({AI_API_KEY:'different-fixture-key',AI_BASE_URL:'https://other.example/v1'});
 assert.equal(c.kind,'deepseek');assert.equal(c.base,'https://api.deepseek.com');
 assert.equal(c.model,'deepseek-flash');assert.equal(c.key,KEY);assert.equal(c.thinking,'disabled');assert.equal(c.maxTokens,8192);assert.equal(c.configured,true);
 const missing=providerConfig({AI_PROVIDER:'deepseek',AI_API_KEY:'not-a-deepseek-key'});
 assert.equal(missing.configured,false);assert.match(missing.configurationIssue,/DEEPSEEK_API_KEY/);
 assert.equal(config({DEEPSEEK_MODEL:'deepseek-v4-pro'}).model,'deepseek-v4-pro');
});

test('DeepSeek invalid thinking, token bounds and blank model remain unconfigured',()=>{
 for(const env of [{DEEPSEEK_THINKING:'maybe'},{DEEPSEEK_MAX_TOKENS:'NaN'},{DEEPSEEK_MAX_TOKENS:'0'},{DEEPSEEK_MAX_TOKENS:'16385'},{DEEPSEEK_MAX_TOKENS:'1.5'},{DEEPSEEK_MODEL:' '}]){
  const c=config(env);assert.equal(c.configured,false);assert.equal(typeof c.configurationIssue,'string');assert.doesNotMatch(c.configurationIssue,new RegExp(KEY));
 }
 assert.equal(config({DEEPSEEK_THINKING:'enabled',DEEPSEEK_MAX_TOKENS:'2048'}).configured,true);
});

test('DeepSeek request contract uses bearer auth, nonstream text, thinking and max_tokens on local fixture only',async t=>{
 let received;
 const base=await upstream(t,async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;received={path:req.url,auth:req.headers.authorization,body:JSON.parse(raw)};output(res,{choices:[{finish_reason:'stop',message:{content:'DeepSeek contract fixture response',reasoning_content:'fixture reasoning must not become final output'}}]});});
 const c={...config({DEEPSEEK_THINKING:'enabled',DEEPSEEK_MAX_TOKENS:'2048'}),base};
 assert.equal(await createProvider(c)({prompt:'contract fixture prompt'},new AbortController().signal),'DeepSeek contract fixture response');
 assert.equal(received.path,'/chat/completions');assert.equal(received.auth,`Bearer ${KEY}`);
 assert.deepEqual(received.body,{model:'deepseek-flash',messages:[{role:'user',content:'contract fixture prompt'}],stream:false,thinking:{type:'enabled'},max_tokens:2048});
});

test('DeepSeek HTTP errors are actionable without copying raw upstream data',async t=>{
 for(const [status,code] of [[400,'DEEPSEEK_PARAMETERS'],[401,'DEEPSEEK_AUTH'],[402,'DEEPSEEK_BALANCE'],[422,'DEEPSEEK_PARAMETERS'],[429,'DEEPSEEK_RATE_LIMIT'],[500,'DEEPSEEK_SERVICE'],[503,'DEEPSEEK_SERVICE'],[504,'DEEPSEEK_HTTP']]){
  await t.test(`HTTP ${status}`,async sub=>{
   const base=await upstream(sub,(_req,res)=>{res.statusCode=status;output(res,{error:{message:KEY}});});
   await assert.rejects(createProvider({...config(),base})({prompt:'fixture'},new AbortController().signal),error=>{assert.equal(error.code,code);assert.match(error.message,new RegExp(String(status)));assert.equal(error.message.includes(KEY),false);return true;});
  });
 }
});

test('DeepSeek malformed, empty, truncated and oversized output is not reported as a completed answer',async t=>{
 for(const [name,response,code] of [
  ['empty',{choices:[{message:{content:''}}]},'UPSTREAM_FORMAT'],
  ['reasoning only',{choices:[{message:{content:null,reasoning_content:'not a final answer'}}]},'UPSTREAM_FORMAT'],
  ['truncated',{choices:[{finish_reason:'length',message:{content:'partial answer'}}]},'UPSTREAM_TRUNCATED'],
  ['oversized',{choices:[{message:{content:'x'.repeat(50001)}}]},'UPSTREAM_LIMIT']
 ])await t.test(name,async sub=>{
  const base=await upstream(sub,(_req,res)=>output(res,response));
  await assert.rejects(createProvider({...config(),base})({prompt:'fixture'},new AbortController().signal),{code});
 });
 const base=await upstream(t,(_req,res)=>res.end('not JSON'));
 await assert.rejects(createProvider({...config(),base})({prompt:'fixture'},new AbortController().signal),{code:'UPSTREAM_FORMAT'});
});

test('DeepSeek requests respect cancellation and timeout',async t=>{
 const base=await upstream(t,()=>{});
 const controller=new AbortController();
 const pending=createProvider({...config(),base,timeout:1000})({prompt:'fixture'},controller.signal);
 controller.abort();await assert.rejects(pending,{name:'AbortError'});
 await assert.rejects(createProvider({...config(),base,timeout:30})({prompt:'fixture'},new AbortController().signal),{name:'TimeoutError'});
});

test('DeepSeek works through HTTP task queue, download and persistence without leaking the key',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'verdict-deepseek-'));assert.equal(dirname(dir),tmpdir());
 const base=await upstream(t,(_req,res)=>output(res,{choices:[{finish_reason:'stop',message:{content:'explicit local DeepSeek fixture'}}]}));
 const c=config();const service=await createServer({dataDir:dir,config:c,provider:createProvider({...c,base})});
 await new Promise(r=>service.server.listen(0,'127.0.0.1',r));
 t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true});});
 const origin=`http://127.0.0.1:${service.server.address().port}`;
 const response=await (await fetch(origin+'/api/config')).json();
 assert.equal(response.provider,'deepseek');assert.equal(response.configured,true);assert.equal(response.model,'deepseek-flash');assert.equal(response.thinking,'disabled');assert.equal(JSON.stringify(response).includes(KEY),false);
 const created=await fetch(origin+'/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'ai',title:'DeepSeek local fixture',prompt:'Verify request path only; not real upstream inference.'})});
 assert.equal(created.status,201);const id=(await created.json()).task.id;
 const end=Date.now()+2000;
 while(service.app.task(id).status!=='completed'){if(Date.now()>end)throw Error('Task did not finish');await new Promise(r=>setTimeout(r,5));}
 assert.equal(await (await fetch(origin+`/api/tasks/${id}/result`)).text(),'explicit local DeepSeek fixture');
 assert.equal((await readFile(join(dir,'workbench.json'),'utf8')).includes(KEY),false);
 assert.equal((await fetch(origin+'/.env')).status,404);
});

test('DeepSeek missing key is visible in public config and blocks AI tasks',async t=>{
 const dir=await mkdtemp(join(tmpdir(),'verdict-deepseek-missing-'));assert.equal(dirname(dir),tmpdir());
 const service=await createServer({dataDir:dir,config:providerConfig({AI_PROVIDER:'deepseek'})});await new Promise(r=>service.server.listen(0,'127.0.0.1',r));
 t.after(async()=>{await service.close();await rm(dir,{recursive:true,force:true});});
 const base=`http://127.0.0.1:${service.server.address().port}`;
 const c=await (await fetch(base+'/api/config')).json();assert.equal(c.provider,'deepseek');assert.equal(c.configured,false);assert.match(c.configurationIssue,/DEEPSEEK_API_KEY/);
 const r=await fetch(base+'/api/tasks',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({mode:'ai',title:'blocked fixture',prompt:'fixture'})});assert.equal(r.status,409);
 assert.equal(service.app.listTasks().length,0);
});
