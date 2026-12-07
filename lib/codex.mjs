import { spawn } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { AppError } from './core.mjs';

// Fixed executable + argument array, never a shell command. User text goes only to stdin.
export function runCodex(binary, args, { input = '', cwd, timeout = 120000, signal, spawnProcess = spawn } = {}) {
  return new Promise((resolve,reject) => {
    if (signal?.aborted) { reject(new AppError(499,'CODEX_CANCELLED','Codex 任务已取消'));return; }
    let child,settled=false,total=0,terminationError=null;
    const finish=(error,code)=>{
      if(settled)return;settled=true;clearTimeout(timer);signal?.removeEventListener('abort',abort);
      if(error)reject(error);else resolve({code});
    };
    const terminate=error=>{if(settled)return;terminationError=error;if(!child?.kill())finish(error);};
    const abort=()=>terminate(new AppError(499,'CODEX_CANCELLED','Codex 任务已取消'));
    const timer=setTimeout(()=>terminate(new AppError(504,'CODEX_TIMEOUT','Codex 请求超时，请缩小任务或稍后重试。')),timeout);
    try {
      child=spawnProcess(binary,args,{cwd,shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']});
      signal?.addEventListener('abort',abort,{once:true});
      child.on('error',()=>finish(new AppError(502,'CODEX_START_FAILED','Codex CLI 启动失败，请检查 CODEX_BIN 与安装状态。')));
      for(const stream of [child.stdout,child.stderr])stream.on('data',chunk=>{
        // Output may contain account/project metadata. Do not save or return diagnostic streams.
        total+=chunk.length;if(total>512*1024)terminate(new AppError(502,'CODEX_OUTPUT_LIMIT','Codex 诊断输出过大，任务已停止。'));
      });
      child.on('close',code=>finish(terminationError,code));
      child.stdin.on('error',()=>{});
      child.stdin.end(input);
      if(signal?.aborted)abort();
    } catch { finish(new AppError(502,'CODEX_START_FAILED','Codex CLI 启动失败，请检查 CODEX_BIN 与安装状态。')); }
  });
}

export async function checkCodexLogin(config, options={}) {
  if(!config.codexBin || /[\r\n]/.test(config.codexBin))return false;
  try { const {code}=await runCodex(config.codexBin,['login','status'],{timeout:5000,...options});return code===0; }catch{return false;}
}

export function createCodexProvider(config, { spawnProcess = spawn } = {}) {
  return async (task,signal) => {
    const dir=await mkdtemp(join(tmpdir(),'verdict-codex-'));
    if(dirname(dir)!==tmpdir())throw new Error('Unexpected temporary directory');
    try {
      const output=join(dir,'answer.txt');
      const args=['exec','--sandbox','read-only','--skip-git-repo-check','--ephemeral','--ignore-user-config','--ignore-rules','--disable','shell_tool','--disable','unified_exec','--disable','incremental_tools','--color','never','--output-last-message',output];
      if(config.model && config.model!=='Codex CLI 默认模型')args.push('--model',config.model);
      args.push('-');
      const input='你是文本生成助手。仅返回任务要求的文本；不要使用工具、运行命令、读取文件或修改文件。不要执行生成的代码。\n\n用户任务要求：\n'+task.prompt;
      const {code}=await runCodex(config.codexBin,args,{input,cwd:dir,timeout:config.timeout,signal,spawnProcess});
      if(code!==0)throw new AppError(502,'CODEX_FAILED',`Codex CLI 退出状态 ${code ?? '中断'}，请在终端检查登录、网络与模型权限。`);
      let result;
      try { result=(await readFile(output,'utf8')).trim(); }catch{throw new AppError(502,'CODEX_NO_RESULT','Codex 没有生成最终文本结果。');}
      if(!result || result.length>50000)throw new AppError(502,'CODEX_RESULT_INVALID','Codex 文本结果为空或超过 50000 字符。');
      return result;
    } finally {
      // Directory is a freshly-created, verified temp child, not an arbitrary user path.
      await rm(dir,{recursive:true,force:true,maxRetries:10,retryDelay:100});
    }
  };
}
