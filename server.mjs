import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join, resolve } from 'node:path';
import { AppError, JsonStore, Workbench, createProvider, providerConfig, reviewMarkdown } from './lib/core.mjs';
import { checkCodexLogin, createCodexProvider } from './lib/codex.mjs';

const ROOT = dirname(fileURLToPath(import.meta.url));
const assets = new Map([['/', ['index.html','text/html; charset=utf-8']], ['/app.js',['app.js','text/javascript; charset=utf-8']], ['/style.css',['style.css','text/css; charset=utf-8']], ['/favicon.svg',['favicon.svg','image/svg+xml']]]);
function json(response, status, value) { response.writeHead(status, { 'Content-Type':'application/json; charset=utf-8', 'Cache-Control':'no-store' }); response.end(JSON.stringify(value)); }
async function body(request) {
  if (!(request.headers['content-type'] || '').startsWith('application/json')) throw new AppError(415, 'JSON_REQUIRED', '请使用 application/json');
  let size = 0; const chunks = [];
  for await (const chunk of request) { size += chunk.length; if (size > 256 * 1024) throw new AppError(413, 'BODY_TOO_LARGE', '请求内容过大'); chunks.push(chunk); }
  try { const result = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!result || Array.isArray(result) || typeof result !== 'object') throw new Error(); return result; } catch { throw new AppError(400,'INVALID_JSON','JSON 格式不正确'); }
}

export async function createServer({ dataDir = join(ROOT,'.data'), config = providerConfig(), provider = null } = {}) {
  config = { ...config };
  if (config.kind === 'codex') {
    config.configured = await checkCodexLogin(config);
    config.model = config.model || 'Codex CLI 默认模型';
  }
  const store = new JsonStore(dataDir); await store.init();
  const app = new Workbench(store, { configured:config.configured, model:config.model, provider: provider || (config.configured ? config.kind === 'codex' ? createCodexProvider(config) : createProvider(config) : null) });
  const server = http.createServer(async (req,res) => {
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self'; connect-src 'self'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'");
    try {
      const port = server.address()?.port;
      const allowedHosts = new Set([`127.0.0.1:${port}`,`localhost:${port}`]);
      if (!allowedHosts.has(req.headers.host)) throw new AppError(403,'HOST_REJECTED','请通过本机地址访问');
      if (req.headers.origin && !new Set([`http://127.0.0.1:${port}`,`http://localhost:${port}`]).has(req.headers.origin)) throw new AppError(403,'ORIGIN_REJECTED','请求来源不匹配');
      const url = new URL(req.url,`http://${req.headers.host}`);
      const path = url.pathname;
      if (req.method === 'GET' && assets.has(path)) {
        const [name,type] = assets.get(path); const content = await readFile(join(ROOT,'public',name));
        res.writeHead(200,{'Content-Type':type,'Cache-Control':'no-cache'});res.end(content);return;
      }
      if (path === '/api/config' && req.method === 'GET') return json(res,200,{ configured:config.configured, provider:config.kind || 'manual', model:config.configured ? config.model : null, configurationIssue:config.configurationIssue || null, thinking:config.kind === 'deepseek' ? config.thinking : null, mode:config.configured ? 'ai' : 'manual', limits:{ prompt:8000,result:50000,queue:30 }, localOnly:true });
      if (path === '/api/tasks' && req.method === 'GET') return json(res,200,{tasks:app.listTasks()});
      if (path === '/api/tasks' && req.method === 'POST') return json(res,201,{task:await app.create(await body(req))});
      let match = path.match(/^\/api\/tasks\/([a-f0-9-]+)(?:\/(cancel|result))?$/);
      if (match) {
        const task = app.task(match[1]);
        if (req.method === 'POST' && match[2] === 'cancel') { await body(req); return json(res,200,{task:await app.cancel(task.id)}); }
        if (req.method === 'GET' && match[2] === 'result') {
          if (task.status !== 'completed') throw new AppError(409,'RESULT_NOT_READY','任务尚无可下载结果');
          res.writeHead(200,{'Content-Type':'text/plain; charset=utf-8','Content-Disposition':`attachment; filename="task-${task.id}.txt"`,'Cache-Control':'no-store'});res.end(task.result);return;
        }
        if (req.method === 'GET' && !match[2]) return json(res,200,{task});
      }
      if (path === '/api/reviews' && req.method === 'GET') return json(res,200,{reviews:app.reviews()});
      if (path === '/api/reviews' && req.method === 'POST') return json(res,201,{review:await app.review(await body(req))});
      match = path.match(/^\/api\/reviews\/([a-f0-9-]+)\/export$/);
      if (match && req.method === 'GET') {
        const review = app.getReview(match[1]); const format = url.searchParams.get('format') || 'md';
        if (!['md','json'].includes(format)) throw new AppError(400,'INVALID_FORMAT','导出格式应为 md 或 json');
        res.writeHead(200,{'Content-Type':format === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8','Content-Disposition':`attachment; filename="review-${review.id}.${format}"`,'Cache-Control':'no-store'});
        res.end(format === 'json' ? JSON.stringify(review,null,2) : reviewMarkdown(review));return;
      }
      throw new AppError(404,'NOT_FOUND','页面或接口不存在');
    } catch(error) { if (!res.headersSent) json(res,error.status || 500,{error:{code:error.code || 'INTERNAL_ERROR',message:error instanceof AppError ? error.message : '本地服务发生错误，请检查终端和数据目录。'}}); else res.end(); }
  });
  server.requestTimeout = 15000;
  return { server, app, store, async close() { await app.close(); await new Promise((resolve,reject) => server.close(error => error ? reject(error) : resolve())); } };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4328);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('PORT 应为 1–65535');
  const service = await createServer();
  service.server.listen(port,'127.0.0.1',() => console.log(`AI 任务工作台：http://127.0.0.1:${port}（仅本机）`));
  for (const signal of ['SIGINT','SIGTERM']) process.once(signal,async () => { await service.close(); process.exit(0); });
}
