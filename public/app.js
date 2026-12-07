const $ = selector => document.querySelector(selector);
const labels = {queued:'排队中',running:'运行中',completed:'已完成',failed:'失败',cancelled:'已取消'};
const state = {tasks:[],reviews:[],config:null,pair:null,detail:null};
const escape = value => String(value ?? '').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
let toastTimer, refreshing=false;
function toast(message,error=false){clearTimeout(toastTimer);const box=$('#toast');box.textContent=message;box.className='toast'+(error?' error':'');box.hidden=false;toastTimer=setTimeout(()=>box.hidden=true,6500);}
async function api(path,options={}){
  const response=await fetch(path,{...options,headers:{'Content-Type':'application/json',...options.headers}});
  const body=await response.json();if(!response.ok)throw new Error(body.error?.message||'请求失败');return body;
}
const post=(path,value)=>api(path,{method:'POST',body:JSON.stringify(value)});
const date=value=>new Intl.DateTimeFormat('zh-CN',{month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit'}).format(new Date(value));
function empty(title,description){return `<div class="empty"><div class="empty-symbol" aria-hidden="true">◇</div><h3>${escape(title)}</h3><p>${escape(description)}</p></div>`;}
function renderTasks(){
  const filter=$('#status-filter').value;const tasks=state.tasks.filter(t=>filter==='all'||t.status===filter);
  $('#task-count').textContent=state.tasks.length;
  const active=state.tasks.filter(t=>['queued','running'].includes(t.status)).length;
  $('#queue-note').textContent=active?`${active} 个任务等待或运行中`:'当前队列空闲';
  $('#task-list').innerHTML=tasks.length?tasks.map(t=>`<article class="task-row"><div><h3 class="task-title">${escape(t.title)}</h3><div class="task-meta"><span class="badge ${escape(t.status)}">${labels[t.status]||'未知状态'}</span><span>${t.source==='manual'?'手动导入':escape(t.model)}</span><time datetime="${escape(t.createdAt)}">${date(t.createdAt)}</time>${t.resultLength?`<span>${t.resultLength.toLocaleString()} 字符</span>`:''}</div>${t.error?`<p class="task-error">${escape(t.error)}</p>`:''}</div><div class="task-actions"><button data-detail="${t.id}">查看详情</button>${['queued','running'].includes(t.status)?`<button data-cancel="${t.id}">取消任务</button>`:''}${t.status==='completed'?`<a class="button quiet" href="/api/tasks/${t.id}/result" download>下载</a>`:''}</div></article>`).join(''):empty(state.tasks.length?'没有匹配的记录':'还没有任务记录',state.tasks.length?'试试切换状态筛选。':'从左侧导入一份真实产出，或配置模型后提交生成任务。这里不会预置虚假的完成记录。');
  const completed=state.tasks.filter(t=>t.status==='completed');
  for(const id of ['task-a','task-b']){const select=$('#'+id),previous=select.value;select.innerHTML='<option value="">选择一份已完成结果</option>'+completed.map(t=>`<option value="${t.id}">${escape(t.title)}</option>`).join('');select.value=previous;}
}
function renderReviews(){
  $('#review-count').textContent=state.reviews.length;
  $('#review-list').innerHTML=state.reviews.length?state.reviews.map(r=>`<article class="review-record"><div><h3>${escape(r.title)}</h3><p class="muted">功能 ${r.functionalVerdict}　视觉 ${r.visualVerdict}　综合 ${r.overallVerdict}　${date(r.createdAt)}</p></div><div class="task-actions"><a class="button" href="/api/reviews/${r.id}/export?format=md" download>Markdown</a><a class="button" href="/api/reviews/${r.id}/export?format=json" download>JSON</a></div></article>`).join(''):empty('尚未保存评审','选择两份同任务的结果，分别记录功能、视觉与综合依据。');
}
async function refresh(silent=false){
  if(refreshing)return;refreshing=true;
  try{const [tasks,reviews]=await Promise.all([api('/api/tasks'),api('/api/reviews')]);state.tasks=tasks.tasks;state.reviews=reviews.reviews;renderTasks();renderReviews();}
  catch(error){if(!silent)toast(error.message,true);}finally{refreshing=false;}
}
function switchTab(name){
  for(const button of document.querySelectorAll('[data-tab]')){const active=button.dataset.tab===name;button.classList.toggle('active',active);if(active)button.setAttribute('aria-current','page');else button.removeAttribute('aria-current');}
  $('#tasks-view').hidden=name!=='tasks';$('#reviews-view').hidden=name!=='reviews';
}
for(const button of document.querySelectorAll('[data-tab]'))button.addEventListener('click',()=>switchTab(button.dataset.tab));
function setMode(){const manual=$('#creation-mode').value==='manual';$('#import-field').hidden=!manual;$('#task-result').required=manual;$('#generation-hint').hidden=manual;$('#create-button').textContent=manual?'导入结果':'加入生成队列';}
$('#creation-mode').addEventListener('change',setMode);
$('#task-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=$('#create-button');button.disabled=true;
  try{const value=Object.fromEntries(new FormData(event.currentTarget));const {task}=await post('/api/tasks',value);$('#task-title').value='';$('#task-result').value='';toast(task.source==='manual'?'真实结果已导入，任务要求已保留便于导入另一份结果。':'任务已加入队列');await refresh();}
  catch(error){toast(error.message,true);}finally{button.disabled=false;}
});
$('#refresh').addEventListener('click',()=>refresh());$('#status-filter').addEventListener('change',renderTasks);
$('#task-list').addEventListener('click',async event=>{
  const detail=event.target.closest('[data-detail]'),cancel=event.target.closest('[data-cancel]');
  try{
    if(cancel){cancel.disabled=true;await post(`/api/tasks/${cancel.dataset.cancel}/cancel`,{});toast('任务已取消');await refresh();}
    if(detail){const {task}=await api(`/api/tasks/${detail.dataset.detail}`);state.detail=task;$('#detail-title').textContent=task.title;$('#detail-meta').textContent=`${labels[task.status]} · ${task.source==='manual'?'手动导入':task.model} · ${date(task.createdAt)}`;$('#detail-prompt').textContent=task.prompt;$('#detail-result-heading').textContent=task.status==='failed'?'错误信息':'结果';$('#detail-result').textContent=task.result||task.error||'尚无结果。';$('#detail-download').hidden=task.status!=='completed';$('#detail-download').href=`/api/tasks/${task.id}/result`;$('#task-dialog').showModal();}
  }catch(error){toast(error.message,true);if(cancel)cancel.disabled=false;}
});
$('#close-dialog').addEventListener('click',()=>$('#task-dialog').close());
$('#reuse-prompt').addEventListener('click',()=>{$('#task-prompt').value=state.detail.prompt;$('#task-dialog').close();switchTab('tasks');$('#task-title').focus();toast('任务要求已复制到新建表单');});
$('#load-pair').addEventListener('click',async()=>{
  const a=$('#task-a').value,b=$('#task-b').value;const note=$('#pair-note');
  try{
    if(!a||!b||a===b)throw new Error('请选择两份不同的已完成结果');
    const [av,bv]=await Promise.all([api(`/api/tasks/${a}`),api(`/api/tasks/${b}`)]);
    if(av.task.prompt.trim()!==bv.task.prompt.trim())throw new Error('两份结果的任务要求不一致，请先核对原始任务要求');
    state.pair={a:av.task,b:bv.task};$('#shared-prompt').textContent=av.task.prompt;$('#result-a').textContent=av.task.result;$('#result-b').textContent=bv.task.result;$('#compare-area').hidden=false;$('#review-form').reset();note.className='pair-note';note.textContent='已载入结果快照。显示为 A/B，不在对比正文中突出模型来源；这不是随机分配的严格盲评。';
  }catch(error){state.pair=null;$('#compare-area').hidden=true;note.className='pair-note error';note.textContent=error.message;}
});
for(const id of ['task-a','task-b'])$('#'+id).addEventListener('change',()=>{state.pair=null;$('#compare-area').hidden=true;$('#pair-note').textContent='选择已改变，请重新载入对比。';});
$('#review-form').addEventListener('submit',async event=>{
  event.preventDefault();if(!state.pair)return;const button=$('#save-review');button.disabled=true;
  try{const values=Object.fromEntries(new FormData(event.currentTarget));await post('/api/reviews',{...values,taskA:state.pair.a.id,taskB:state.pair.b.id});toast('评审与结果快照已保存，可在下方导出');$('#review-form').reset();await refresh();}
  catch(error){toast(error.message,true);}finally{button.disabled=false;}
});
async function init(){
  try{
    state.config=await api('/api/config');
    const box=$('#provider-status'),deepseek=state.config.provider==='deepseek';
    box.classList.toggle('ready',state.config.configured);
    const title=state.config.configured?(deepseek?'DeepSeek API 已配置':state.config.provider==='codex'?'Codex CLI 已登录':'模型服务已配置'):(deepseek?'DeepSeek API 尚未就绪':state.config.provider==='codex'?'Codex CLI 尚未就绪':'模型服务尚未配置');
    const detail=state.config.configured?`${state.config.model}${deepseek?(state.config.thinking==='enabled'?' · 思考模式':' · 非思考模式'):''} · 调用结果以实际返回为准`:state.config.configurationIssue || (state.config.provider==='codex'?'请检查安装路径并在终端完成 codex login。仍可手动导入真实结果做评审。':'现在可以导入真实结果做评审。配置 .env 并重启后即可创建 AI 任务。');
    box.innerHTML=`<strong>${escape(title)}</strong><span>${escape(detail)}</span>`;
    $('#ai-option').disabled=!state.config.configured;setMode();await refresh();
  }
  catch(error){$('#provider-status').textContent='本地服务连接失败，请检查终端。';$('#create-button').disabled=true;toast(error.message,true);}
}
init();setInterval(()=>{if(!document.hidden)refresh(true);},2500);
