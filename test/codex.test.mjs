import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkCodexLogin,createCodexProvider } from '../lib/codex.mjs';

const fixture=fileURLToPath(new URL('../fixtures/codex-stub.mjs',import.meta.url));
function stub(binary,args,options){
 assert.equal(binary,'explicit-fixture-binary');assert.equal(options.shell,false);assert.equal(options.windowsHide,true);
 return spawn(process.execPath,[fixture,...args],options);
}
const config={codexBin:'explicit-fixture-binary',timeout:3000,model:''};
test('Codex login status uses subprocess exit code without reading credentials',async()=>{
 assert.equal(await checkCodexLogin(config,{spawnProcess:stub}),true);
 assert.equal(await checkCodexLogin({codexBin:'bad\nbinary'}),false);
});
test('Codex provider fixes read-only flags and sends user prompt via stdin',async()=>{
 const provider=createCodexProvider(config,{spawnProcess:(bin,args,opts)=>{
  assert.deepEqual(args.slice(0,5),['exec','--sandbox','read-only','--skip-git-repo-check','--ephemeral']);
  assert.ok(args.includes('--ignore-user-config'));assert.ok(args.includes('shell_tool'));assert.ok(args.includes('unified_exec'));
  assert.equal(args.at(-1),'-');assert.ok(!args.includes('user task text'));
  return stub(bin,args,opts);
 }});
 assert.equal(await provider({prompt:'user task text'},new AbortController().signal),'explicit child-process fixture response');
});
test('Codex nonzero exit returns bounded error without raw stderr',async()=>{
 const provider=createCodexProvider(config,{spawnProcess:stub});
 await assert.rejects(provider({prompt:'FIXTURE_FAIL'},new AbortController().signal),error=>error.code==='CODEX_FAILED' && /4/.test(error.message) && !error.message.includes('secret'));
});
test('Codex cancellation terminates child process',async()=>{
 const controller=new AbortController();const provider=createCodexProvider(config,{spawnProcess:stub});
 const pending=provider({prompt:'FIXTURE_WAIT'},controller.signal);setTimeout(()=>controller.abort(),80);
 await assert.rejects(pending,{code:'CODEX_CANCELLED'});
});
test('Codex timeout terminates child process',async()=>{
 const provider=createCodexProvider({...config,timeout:80},{spawnProcess:stub});
 await assert.rejects(provider({prompt:'FIXTURE_WAIT'},new AbortController().signal),{code:'CODEX_TIMEOUT'});
});
