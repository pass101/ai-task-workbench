import { mkdir, readFile, writeFile, rename } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export class AppError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const reject = (message) => { throw new AppError(400, 'INVALID_INPUT', message); };
export function field(value, name, min, max) {
  if (typeof value !== 'string') reject(`${name}需要填写文本`);
  const text = value.trim();
  if (text.length < min || text.length > max) reject(`${name}需要 ${min}–${max} 个字符`);
  return text;
}
const now = () => new Date().toISOString();

export class JsonStore {
  constructor(directory) { this.directory = directory; this.file = join(directory, 'workbench.json'); this.state = { version: 1, tasks: [], reviews: [] }; this.pending = Promise.resolve(); }
  async init() {
    await mkdir(this.directory, { recursive: true });
    try {
      const saved = JSON.parse(await readFile(this.file, 'utf8'));
      if (saved.version !== 1 || !Array.isArray(saved.tasks) || !Array.isArray(saved.reviews)) throw new Error('Invalid store format');
      this.state = saved;
    } catch (error) { if (error.code !== 'ENOENT') throw new Error('本地数据文件损坏，请保留文件后检查，不会自动覆盖。'); }
    let recovered = false;
    for (const task of this.state.tasks) if (['queued', 'running'].includes(task.status)) {
      task.status = 'failed'; task.error = '上次运行被中断，请重新提交任务。'; task.updatedAt = now(); recovered = true;
    }
    if (recovered) await this.save();
  }
  save() {
    const text = JSON.stringify(this.state, null, 2);
    this.pending = this.pending.then(async () => {
      const temp = `${this.file}.${randomUUID()}.tmp`;
      await writeFile(temp, text, { encoding: 'utf8', mode: 0o600 });
      await rename(temp, this.file);
    });
    return this.pending;
  }
}

export function providerConfig(env = process.env) {
  const kind = (env.AI_PROVIDER || 'manual').trim();
  const deepseek = kind === 'deepseek';
  const key = (deepseek ? env.DEEPSEEK_API_KEY || '' : env.AI_API_KEY || '').trim();
  const model = (deepseek ? env.DEEPSEEK_MODEL || 'deepseek-flash' : env.AI_MODEL || '').trim();
  // A named DeepSeek profile always sends its key to the official HTTPS endpoint.
  // Existing generic API configuration does not override this destination or key.
  const base = deepseek ? 'https://api.deepseek.com' : (env.AI_BASE_URL || 'https://api.openai.com/v1').replace(/\/+$/, '');
  const thinking = (env.DEEPSEEK_THINKING || 'disabled').trim().toLowerCase();
  const maxTokens = Number(env.DEEPSEEK_MAX_TOKENS || 8192);
  const timeout = Number(env.AI_TIMEOUT_MS || 120000);
  let valid = false;
  try { const u = new URL(base); valid = !u.username && !u.password && (u.protocol === 'https:' || (u.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname))); } catch {}
  const codexBin = (env.CODEX_BIN || (process.platform === 'win32' ? 'codex.exe' : 'codex')).trim();
  let configurationIssue = null;
  if (deepseek) {
    if (!key) configurationIssue = '请在本机 .env 填写 DEEPSEEK_API_KEY，然后重启服务。';
    else if (!model) configurationIssue = '请填写有效的 DEEPSEEK_MODEL。';
    else if (!['enabled','disabled'].includes(thinking)) configurationIssue = 'DEEPSEEK_THINKING 应为 enabled 或 disabled。';
    else if (!Number.isInteger(maxTokens) || maxTokens < 1 || maxTokens > 16384) configurationIssue = '本工作台的 DEEPSEEK_MAX_TOKENS 应为 1–16384 的整数。';
  }
  return { kind, key, model, base, codexBin, thinking, maxTokens, configurationIssue, timeout: Number.isFinite(timeout) ? Math.min(Math.max(timeout, 1000), 300000) : 120000, configured: ['openai','deepseek'].includes(kind) && Boolean(key && model && valid) && !configurationIssue };
}

export function createProvider(config) {
  return async (task, signal) => {
    const deepseek = config.kind === 'deepseek';
    const request = { model: config.model, messages: [{ role: 'user', content: task.prompt }], stream: false };
    if (deepseek) {
      request.thinking = { type: config.thinking };
      request.max_tokens = config.maxTokens;
    }
    const response = await fetch(`${config.base}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.key}` },
      body: JSON.stringify(request),
      signal: AbortSignal.any([signal, AbortSignal.timeout(config.timeout)])
    });
    if (!response.ok) {
      if (deepseek) {
        const errors = {
          400: ['DEEPSEEK_PARAMETERS','DeepSeek 请求参数或模型名无效（HTTP 400），请核对配置。'],
          401: ['DEEPSEEK_AUTH','DeepSeek 密钥认证失败（HTTP 401），请检查本机 DEEPSEEK_API_KEY。'],
          402: ['DEEPSEEK_BALANCE','DeepSeek 账户余额不足（HTTP 402），请到官方平台检查账户。'],
          422: ['DEEPSEEK_PARAMETERS','DeepSeek 参数校验失败（HTTP 422），请核对模型与生成配置。'],
          429: ['DEEPSEEK_RATE_LIMIT','DeepSeek 请求达到限速（HTTP 429），请稍后重试。'],
          500: ['DEEPSEEK_SERVICE','DeepSeek 服务暂时出错（HTTP 500），请稍后重试。'],
          503: ['DEEPSEEK_SERVICE','DeepSeek 服务繁忙（HTTP 503），请稍后重试。']
        };
        const [code,message] = errors[response.status] || ['DEEPSEEK_HTTP',`DeepSeek 返回 HTTP ${response.status}，请检查服务状态与配置。`];
        throw new AppError(502,code,message);
      }
      throw new AppError(502,'UPSTREAM_HTTP',`模型服务返回 HTTP ${response.status}，请检查端点、模型和额度。`);
    }
    let body;
    try { body = await response.json(); } catch { throw new AppError(502,'UPSTREAM_FORMAT','模型服务未返回有效 JSON，请检查接口与服务状态。'); }
    if (body?.choices?.[0]?.finish_reason === 'length') throw new AppError(502,'UPSTREAM_TRUNCATED','模型输出达到长度上限，本次结果未完整返回。请缩小任务或调整输出上限。');
    const content = body?.choices?.[0]?.message?.content;
    if (typeof content !== 'string' || !content.trim()) throw new AppError(502,'UPSTREAM_FORMAT','模型服务未返回文本内容。当前仅支持非流式文本响应。');
    if (content.length > 50000) throw new AppError(502,'UPSTREAM_LIMIT','模型返回超过 50000 字符，请缩小任务。');
    return content;
  };
}

export class Workbench {
  constructor(store, { configured = false, model = '', provider = null } = {}) {
    this.store = store; this.configured = configured; this.model = model; this.provider = provider;
    this.active = null; this.controller = null; this.closed = false; this.activePromise = null;
  }
  listTasks() { return this.store.state.tasks.map(({ result, ...task }) => ({ ...task, resultLength: result?.length || 0 })); }
  task(id) { const t = this.store.state.tasks.find(x => x.id === id); if (!t) throw new AppError(404, 'NOT_FOUND', '任务不存在'); return t; }
  async create(input) {
    if (this.closed) throw new AppError(503, 'SHUTTING_DOWN', '服务正在退出');
    const title = field(input.title, '任务标题', 1, 80);
    const prompt = field(input.prompt, '任务要求', 1, 8000);
    const mode = input.mode ?? 'ai';
    if (!['ai', 'manual'].includes(mode)) reject('任务来源应为 ai 或 manual');
    if (this.store.state.tasks.length >= 500) throw new AppError(409, 'LIMIT_REACHED', '本地任务已达 500 条，请先备份并整理数据。');
    if (mode === 'ai' && !this.configured) throw new AppError(409, 'PROVIDER_NOT_CONFIGURED', '尚未配置模型服务。可先手动导入真实结果进行评审。');
    if (mode === 'ai' && this.store.state.tasks.filter(t => ['queued','running'].includes(t.status)).length >= 30) throw new AppError(409, 'QUEUE_FULL', '队列已满，请等待现有任务结束');
    const task = { id: randomUUID(), title, prompt, source: mode, model: mode === 'ai' ? this.model : '手动导入', status: mode === 'ai' ? 'queued' : 'completed', result: mode === 'manual' ? field(input.result, '导入结果', 1, 50000) : '', error: '', createdAt: now(), updatedAt: now() };
    this.store.state.tasks.unshift(task); await this.store.save();
    if (mode === 'ai') this.schedule();
    return task;
  }
  schedule() {
    if (this.active || this.closed) return;
    const task = [...this.store.state.tasks].reverse().find(t => t.status === 'queued');
    if (!task) return;
    this.active = task.id; this.controller = new AbortController();
    const controller = this.controller;
    task.status = 'running'; task.updatedAt = now();
    this.activePromise = (async () => {
      try {
        await this.store.save();
        if (task.status !== 'running') return;
        const result = await this.provider(task, controller.signal);
        if (task.status === 'running') { task.status = 'completed'; task.result = result; task.error = ''; }
      } catch (error) {
        if (task.status === 'running') { task.status = 'failed'; task.error = error.name === 'TimeoutError' ? '模型请求超时，请缩小任务或稍后重试。' : error instanceof AppError ? error.message : '模型调用失败，请检查服务配置、网络与额度。'; }
      } finally {
        task.updatedAt = now();
        await this.store.save();
        this.active = null; this.controller = null;
        if (!this.closed) queueMicrotask(() => this.schedule());
      }
    })();
    // Errors writing the local store are not silently reported as success.
    this.activePromise.catch(error => { this.closed = true; console.error('任务数据写入失败，已停止新任务。', error.code || error.name); });
  }
  async cancel(id) {
    const task = this.task(id);
    if (!['queued','running'].includes(task.status)) throw new AppError(409, 'INVALID_STATE', '仅排队中或运行中的任务可取消');
    task.status = 'cancelled'; task.result = ''; task.updatedAt = now();
    if (this.active === id) this.controller?.abort();
    await this.store.save(); return task;
  }
  async review(input) {
    const title = field(input.title, '评审标题', 1, 100);
    if (input.taskA === input.taskB) reject('请选择两份不同结果');
    const a = this.task(input.taskA); const b = this.task(input.taskB);
    if (a.status !== 'completed' || b.status !== 'completed') reject('只有完成的任务可以进行对比评审');
    if (a.prompt.trim() !== b.prompt.trim()) reject('两份结果的任务要求必须相同，请先核对任务要求');
    const review = { id: randomUUID(), title, taskA: a.id, taskB: b.id, prompt: a.prompt, resultA: a.result, resultB: b.result, createdAt: now() };
    for (const dimension of ['functional','visual','overall']) {
      if (!['G','S','B'].includes(input[dimension+'Verdict'])) reject('每个维度都需要选择 G / S / B');
      review[dimension+'Verdict'] = input[dimension+'Verdict'];
      review[dimension+'Reason'] = field(input[dimension+'Reason'], '评审依据', 10, 3000);
    }
    if (this.store.state.reviews.length >= 500) throw new AppError(409, 'LIMIT_REACHED', '本地评审已达 500 条，请先备份并整理数据。');
    this.store.state.reviews.unshift(review); await this.store.save(); return review;
  }
  reviews() { return this.store.state.reviews.map(({ resultA, resultB, ...r }) => r); }
  getReview(id) { const r = this.store.state.reviews.find(x => x.id === id); if (!r) throw new AppError(404, 'NOT_FOUND', '评审不存在'); return r; }
  async close() {
    this.closed = true;
    for (const task of this.store.state.tasks) if (['queued','running'].includes(task.status)) { task.status = 'cancelled'; task.updatedAt = now(); }
    this.controller?.abort();
    await this.activePromise;
    await this.store.save();
  }
}

export function reviewMarkdown(r) {
  return `# ${r.title}\n\n评审时间：${r.createdAt}\n\n口径：A 相对 B；G = A 更好，S = 相当，B = B 更好。\n\n## 任务要求\n\n${r.prompt}\n\n## 判断与依据\n\n### 功能：${r.functionalVerdict}\n${r.functionalReason}\n\n### 视觉：${r.visualVerdict}\n${r.visualReason}\n\n### 综合：${r.overallVerdict}\n${r.overallReason}\n\n## 结果 A\n\n${r.resultA}\n\n## 结果 B\n\n${r.resultB}\n`;
}
