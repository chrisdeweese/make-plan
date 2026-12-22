import {impactRows} from './impact.js';
import {mountRoadmap} from './roadmap.js';
import {mountThreads} from './threads.js';
import {now,agentIntro,promptFor,queue,pending,button,count,esc,icon,time} from './now.js';
const $=q=>document.querySelector(q),head=$('#head'),root=$('#main'),modal=$('#modal'),note=$('#notice');
let state={},p=null,generation=0,busy=false,cleanup,dirty=false,toastTimer,pollTimer,editing=false,etag='',lastRoute='',events;
const since=new Map();
const encoded=encodeURIComponent;
const parse=()=>{
  const [path,query]=location.hash.substring(2).split('?'),parts=path.split('/').map(decodeURIComponent);
  if(parts[0]!=='p')return {screen:parts[0]||'home'};
  const [,id,screen='now',focus,task]=parts;
  return {id,screen:({progress:'now',decisions:'threads',checks:'plan',ws:'plan',ms:'plan'})[screen]||screen,focus:task||focus,ref:new URLSearchParams(query).get('ref'),filter:new URLSearchParams(query).get('filter')||'all'};
};
const projectLink=(id,to='now')=>`#/p/${encoded(id)}/${to}`;
const go=to=>{const dest=projectLink(p.id,to);if(location.hash===dest)draw();else location.hash=dest;};
const home=()=>location.hash='#/';
const actionItem=(action,label)=>`<button type="button" class="item" data-action="${action}">${label}</button>`;
function toast(text){const el=$('#toast');el.textContent=text;el.showPopover();clearTimeout(toastTimer);toastTimer=setTimeout(()=>el.hidePopover(),4000);}
function warn(text,action='reload',label='Refresh'){note.hidden=false;note.innerHTML=`<div class="row wrap between"><span>${esc(text)}</span>${button(action,label,'secondary sm')}</div>`;}
async function request(url,body,options={}){
  const response=await fetch(url,{cache:'no-store',...(body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{}),...options});
  if(response.status===304)return null;
  let data;try{data=await response.json();}catch{throw Error('Could not read the response. Check the connection and try again.');}
  if(!response.ok){if(response.status===409){dirty=true;warn('This plan changed. Refresh before retrying.');}throw Error(data.error||'This change could not be saved.');}
  if(url.startsWith('/api/state'))etag=response.headers.get('etag')||'';
  return data;
}
const address=(method,id=p?.id)=>`/api/${method}?p=${encoded(id||'')}`;
async function load(force=false){
  if(!force&&(busy||document.hidden))return;
  const path=location.hash,route=parse(),seq=++generation;
  try{
    const next=await request(address('state',route.id||''),null,{headers:!force&&etag?{'If-None-Match':etag}:{}});
    if(!next||seq!==generation||path!==location.hash||busy)return;
    if(!force&&next.build!==state.build&&state.build&&!editing){location.reload();return;}
    if(!force&&JSON.stringify(next)===JSON.stringify(state)){checkRepository();return;}
    if(!force&&(editing||modal.open||document.querySelector('dialog[open],:popover-open:not(#toast)')||document.activeElement?.matches('input,textarea,select')||dirty)){
      if(!p||p.meta.revision!==next.project?.meta?.revision)warn('New activity. Finish your edit before refreshing.');
      return;
    }
    state=next;p=next.project;dirty=false;note.hidden=true;
    if(!events&&!state.hosted&&typeof EventSource!=='undefined'){
      events=new EventSource('/api/events');events.onmessage=()=>{if(!busy)load();};
    }
    if(p&&!since.has(p.id)){
      try{since.set(p.id,Number(localStorage.getItem('seen:'+p.id))||0);}catch{since.set(p.id,0);}
    }
    draw();checkRepository();
  }catch(e){if(seq!==generation)return;warn(e.message);if(!state.projects)root.innerHTML='<h1>Plan is offline</h1><p>Start the server and refresh this page.</p>';}
}
async function send(op,options={}){
  if(busy)throw Error('Wait for the previous change to finish.');
  const id=p.id,path=location.hash;busy=true;generation++;
  try{
    const data=await request(address('op'),{...op,...(state.hosted?{version:p.version}:{expectedRevision:p.meta.revision??0})},options);
    if(location.hash===path&&op.op!=='plan.preview'){
      state={...state,...data.state};p=data.state.project;etag='';note.hidden=true;dirty=false;draw();
    }
    return data.result;
  }catch(e){toast(e.message);throw e;}
  finally{busy=false;if(path!==location.hash)load(true);}
}
async function create(body){
  if(busy)return;busy=true;
  try{const data=await request('/api/create',body);etag='';location.hash=projectLink(data.id);}
  finally{busy=false;}
}
function dialog(title,body,yes='Continue',{danger=false,other='',cancel='Cancel'}={}){
  if(modal.open)modal.close();
  modal.returnValue='';
  modal.innerHTML=`<form method="dialog" class="stack gap-4"><h2 class="t-lg" id="dialog-title">${esc(title)}</h2>${body}<div class="actions wrap"><button class="btn ghost" value="cancel" formnovalidate>${esc(cancel)}</button>${other}${yes?`<button value="yes" class="btn ${danger?'danger':''}">${esc(yes)}</button>`:''}</div></form>`;
  const form=modal.querySelector('form');form.onsubmit=e=>{if(!e.submitter){e.preventDefault();return;}};
  modal.showModal();modal.scrollTop=0;
  return new Promise(resolve=>modal.addEventListener('close',()=>resolve({choice:modal.returnValue,values:Object.fromEntries(new FormData(form))}),{once:true}));
}
const confirm=async(title,body,yes,opts)=>(await dialog(title,body,yes,opts)).choice==='yes';
const field=(name,label,value='',multi=false)=>`<div class="field"><label for="m-${name}">${esc(label)}</label>${multi?`<textarea class="input" rows="3" id="m-${name}" name="${name}">${esc(value)}</textarea>`:`<input class="input" id="m-${name}" required maxlength="120" name="${name}" value="${esc(value)}">`}</div>`;
const code=val=>`<pre>${esc(typeof val==='string'?val:JSON.stringify(val,null,2))}</pre>`;
async function preview(changes,title='Review changes',{proposalId,restoreId}={}){
  let impact;
  try{impact=await send({op:'plan.preview',changes,proposalId,restoreId});}
  catch(error){
    if(!proposalId||dirty)throw error;
    const proposal=pending(p).find(q=>q.id===proposalId);
    if(proposal&&await confirm('Proposal no longer applies',`<p>${esc(proposal.title)}</p><p>${esc(error.message)}</p>`,'Reject proposal'))await send({op:'proposal.reject',id:proposalId});
    return false;
  }
  const before=p.meta.revision;
  const {choice}=await dialog(title,`<div><b>${impact.before} → ${impact.after} tickets in scope</b><p class="muted">${impact.milestonesBefore} → ${impact.milestonesAfter} milestones</p></div>${impact.reopens?'<p>Work pauses until you approve the revised plan and restart it.</p>':''}<div>${impactRows(impact)}</div>`,restoreId?'Restore scope':proposalId?'Accept proposal':'Apply changes',{other:proposalId?'<button class="btn secondary" value="reject">Reject</button>':''});
  if(before!==p.meta.revision)throw Error('The plan changed. Review the changes again.');
  if(choice==='reject'){await send({op:'proposal.reject',id:proposalId});toast('Proposal rejected');return false;}
  if(choice!=='yes')return false;
  await send(restoreId?{op:'history.restore',id:restoreId}:proposalId?{op:'proposal.accept',id:proposalId}:{op:'plan.apply',changes,title});
  toast(restoreId?'Earlier scope restored':'Changes saved');return true;
}
async function importPlan(){
  const {choice,values}=await dialog('Import a plan','<p>Choose a Plan JSON export. This creates a separate project with work paused.</p><div class="field"><label for="plan-file">Plan file</label><input required name="file" id="plan-file" type="file" accept=".json,application/json"></div>','Import');
  if(choice!=='yes')return;
  try{const plan=JSON.parse(await values.file.text());await create({import:plan});}catch(e){toast(e instanceof SyntaxError?'Choose a valid Plan JSON file.':e.message);}
}
async function copyPrompt(kind){
  const prompt=promptFor(p,kind);
  try{await navigator.clipboard.writeText(prompt);toast('Copied. Paste in your coding agent.');}
  catch{await dialog('Paste this in your agent',code(prompt),'',{cancel:'Close'});}
}
const brand=`<a class="brand row gap-2 wordmark" href="#/" aria-label="All plans"><img class="mark" src="/juice/brand/mark.svg" alt="">plan</a>`;
function homeScreen(){
  const list=state.projects.filter(x=>!x.archived),archived=state.projects.filter(x=>x.archived);
  head.innerHTML=brand+'<div class="row wrap gap-2">'+button('import','Import')+(state.projects.length?'<a class="btn secondary sm" href="#/new">New plan</a>':'')+'</div>';
  if(!state.projects.length){root.innerHTML=agentIntro(null,state.hosted);return;}
  const entry=x=>`<a class="plan-row" href="${projectLink(x.id)}"><div class="grow stack gap-1"><h2 class="t-lg">${esc(x.name)}${x.demo?' <span class="muted t-sm">Demo</span>':''}</h2><small class="muted">${esc(x.error||(x.missing?'Folder not found':x.tasks?`${x.done} of ${x.tasks} verified`:x.proposals?'Ready for review':'Draft'))}</small></div>${x.attention+x.open?`<span class="badge">${x.attention+x.open} ${x.attention+x.open===1?'needs':'need'} you</span>`:''}${x.tasks?`<progress class="desktop-only" aria-label="Verified tickets" max="${x.tasks}" value="${x.done}"></progress>`:''}${icon('chevron-right')}</a>`;
  root.innerHTML=`<div class="row between wrap"><h1>Plans</h1>${list.length>4?'<input class="input" aria-label="Find a plan" id="search" placeholder="Find a plan">':''}</div><div id="projects">${list.map(entry).join('')}</div>${archived.length?`<details class="disclosure"><summary>Archived (${archived.length})</summary>${archived.map(entry).join('')}</details>`:''}<div>${button('demo','Explore a demo')}</div>`;
  if($('#search'))$('#search').oninput=e=>{const matches=list.filter(x=>`${x.name} ${x.pitch}`.toLowerCase().includes(e.target.value.toLowerCase()));$('#projects').innerHTML=matches.map(entry).join('')||'<p>No matching projects.</p>';};
}
function draw(){
  if(typeof cleanup==='function')cleanup();cleanup=null;editing=false;
  const route=parse(),screen=route.screen;
  const moved=lastRoute!==location.hash;lastRoute=location.hash;
  const mount=document.createElement('div');mount.className='stack gap-6';root.replaceChildren(mount);
  if(moved)window.scrollTo(0,0);
  document.title=p?`${p.meta.name} · Plan`:'Plan';
  if(screen==='home'){homeScreen();return;}
  if(screen==='new'){head.innerHTML=brand;mount.innerHTML=agentIntro(null,state.hosted);return;}
  if(screen==='setup'&&p){location.replace(projectLink(p.id));return;}
  if(!p){const x=state.projects.find(x=>x.id===route.id);head.innerHTML=brand;root.innerHTML=`<h1>Plan unavailable</h1><p>${esc(x?.error|| (x?.missing?'The project folder moved or was deleted.':'Check the project address.'))}</p><div><a class="btn secondary" href="#/">All plans</a></div>`;return;}
  const n=queue(p).length,actions=p.meta.archived?'':actionItem('brief','Edit brief')+actionItem('copy-prompt','Copy review prompt')+(state.hosted?actionItem('connect','Connect hosted agent'):'')+(!state.hosted?actionItem('reconcile','Check against repository'):'')+actionItem('versions','Version history');
  if(n)document.title=`(${n}) ${document.title}`;
  const tab=(key,label)=>`<a href="${projectLink(p.id,key)}"${key===screen?' aria-current="page"':''}>${label}</a>`;
  head.innerHTML=`<div class="row gap-3">${brand}<span class="truncate project-name">${esc(p.meta.name)}</span></div><nav class="segmented" aria-label="Project">${tab('now','Now')}${tab('plan','Plan')}${tab('threads','Threads'+(n?`<span class="badge">${n}</span>`:''))}</nav><button class="btn ghost icon" aria-label="Project settings" popovertarget="project-menu">${icon('more')}</button><div class="menu project-menu" popover id="project-menu">${actions}${actionItem('export','Export JSON')}${actionItem('archive',p.meta.archived?'Restore plan':'Archive plan')}</div>`;
  if(p.meta.archived&&screen!=='now'){go('now');return;}
  if(!p.meta.archived&&!p.workstreams.length&&!p.meta.milestones.length&&screen==='now'){
    const nav=head.querySelector('nav');if(!queue(p).length&&!p.meta.threads?.length)nav.remove();
    else nav.querySelector('[href$="/plan"]').remove();
  }
  const shared={project:p,send,go,preview};
  if(screen==='threads')cleanup=mountThreads(mount,{...shared,ref:route.ref,threadId:route.focus,filter:route.filter});
  else if(screen==='plan')cleanup=mountRoadmap(mount,{...shared,focus:route.focus});
  else if(screen==='now'){
    if(p.meta.archived)mount.innerHTML=`<h1>${esc(p.meta.name)}</h1><p>Archived. Restore this plan to resume work.</p><div>${button('archive','Restore plan','')}</div>`;
    else mount.innerHTML=now(p,since.get(p.id),state.hosted);
    try{localStorage.setItem('seen:'+p.id,String(Date.now()));}catch{}
  }else go('now');
  if(moved&&screen!=='threads')root.focus({preventScroll:true});
}
const quote=s=>`'${String(s).replaceAll("'","'\\''")}'`;
async function connect(){
  const cmds=['codex','claude'].map(client=>'node mcp.mjs install '+client+' '+quote(p.id)+' '+quote(location.origin));
  await dialog('Connect a hosted agent','<p>Run one command from the Plan checkout with access to this private deployment. Restart the client and ask it to read the plan.</p><b>Codex</b>'+code(cmds[0])+'<b>Claude Code</b>'+code(cmds[1]),'',{cancel:'Close'});
}
async function exportPlan(){
  const raw=state.hosted?(await request(address('state'))).project:await request(address('export'));
  const {meta,workstreams,decisions,activity}=raw;
  const a=document.createElement('a');a.download=p.id+'.json';a.href=URL.createObjectURL(new Blob([JSON.stringify({meta,workstreams,decisions,activity},null,2)],{type:'application/json'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),5000);
}
// Report findings only. Do not infer completion from commits.
const inspections=new Map();
async function checkRepository(){
  const slot=$('#repository-review');
  if(!slot||state.hosted||!p||p.meta.demo||document.hidden)return;
  const id=p.id, revision=p.meta.revision;
  let entry=inspections.get(id);
  if(!entry||entry.revision!==revision||Date.now()-entry.at>300000){
    entry={revision,at:Date.now(),report:request(address('reconcile')).catch(()=>null)};
    inspections.set(id,entry);
  }
  const report=await entry.report;
  if(!slot.isConnected||inspections.get(id)!==entry)return;
  slot.hidden=!report?.findings.length;
  slot.innerHTML=slot.hidden?'':button('reconcile',count(report.findings.length,'repository finding')+' to review','secondary sm');
}
async function reconcile(){
  const r=await request(address('reconcile'));
  inspections.delete(p.id);
  const findings=r.findings.map(x=>`<div class="impact-row">${x.id?button('ticket',esc(x.id),'secondary sm',x.id):''} ${esc(x.text)}</div>`).join('');
  await dialog('Plan and repository',`<p>${r.git?`Checked ${count(r.scanned,'recent commit')} for ticket IDs.`:esc(r.error||'No Git history here. Checked ticket evidence and references only.')} No statuses were changed.</p>${findings||'<p>No discrepancies found by these checks.</p>'}${r.unlinked?.length?`<details class="disclosure"><summary>${count(r.unlinked.length,'commit')} without ticket IDs</summary>${code(r.unlinked.join('\n'))}</details>`:''}<p class="muted t-sm">These are leads for review. An agent must inspect code and run checks to verify implementation.</p>`,'',{cancel:'Close'});
}
async function handle(action,id){
  const menu=$('#project-menu');if(menu?.matches(':popover-open'))menu.hidePopover();
  if(busy)return;
  switch(action){
    case 'reload':return load(true);
    case 'copy-prompt':return copyPrompt(id||'review');
    case 'accept-roadmap':await send({op:'proposal.accept',id});return;
    case 'reject-roadmap':if(await confirm('Decline this roadmap?', '<p>The current plan stays unchanged. Tell your agent what to revise.</p>', 'Decline'))await send({op:'proposal.reject',id});return;
    case 'demo':return create({demo:true});
    case 'import':return importPlan();
    case 'export':return exportPlan();
    case 'thread':return go('threads/'+encoded(id));
    case 'ticket':if(modal.open)modal.close();return go('plan/'+encoded(id));
    case 'plan':return go('plan');
    case 'proposal':return preview(undefined,'Review proposal',{proposalId:id});
    case 'history':if(modal.open)modal.close();return preview(undefined,'Restore scope before this edit?',{restoreId:id});
    case 'versions':return dialog('Version history',p.meta.history?.length?`<p>Choose a change to preview restoring the scope that came before it.</p>${p.meta.history.map(h=>`<button type="button" data-action="history" data-id="${esc(h.id)}" class="item"><span class="grow">${esc(h.title)}<br><small class="muted">${time(h.at)} · ${esc(h.by)}</small></span>${icon('chevron-right')}</button>`).join('')}`:'<p>Changes to scope will appear here.</p>','',{cancel:'Close'});
    case 'archive':{
      const archived=!p.meta.archived;
      if(!archived||await confirm('Archive this plan?','<p>Work will pause. The plan and its history will stay available.</p>','Archive')){await send({op:'plan.archive',archived});if(archived)home();}return;
    }
    case 'brief':{
      const keys={who:'Who is it for?',problem:'What gets in their way?',outcome:'First useful result',constraints:'Constraints',excluded:'Out of scope'};
      const {choice,values}=await dialog('Edit brief',field('name','Name',p.meta.name)+field('pitch','What are you building?',p.meta.pitch,true)+Object.entries(keys).map(([key,label])=>field(key,label,p.meta.brief?.[key]||'',true)).join('')+`<div class="field"><label for="limit">Parallel tasks</label><input class="input" type="number" name="limit" min="1" id="limit" required value="${Number(p.meta.concurrency)||3}"></div>`,'Review changes');
      if(choice==='yes')await preview([{op:'plan.update',name:values.name,pitch:values.pitch,brief:Object.fromEntries(Object.keys(keys).map(k=>[k,values[k]])),concurrency:Number(values.limit)}],'Update brief');return;
    }
    case 'approve':{
      const open=p.decisions.filter(q=>!q.answer),tasks=p.workstreams.flatMap(w=>w.tasks).filter(t=>t.scope==='in');
      const qs=open.map(q=>`<div><b>${esc(q.title)}</b><p>${esc(q.options.find(o=>o.id===q.rec)?.label)}</p><small class="muted">${esc(q.reason)}</small></div>`).join('');
      const {choice}=await dialog('Approve the roadmap?',`<p>Approve ${count(tasks.length,'ticket')} across ${count(new Set(tasks.map(t=>t.milestone)).size,'milestone')}. Agents still need separate permission to work.</p>${qs?`<h3 class="t-md">Also accept ${count(open.length,'recommendation')}</h3>${qs}`:''}${pending(p).length?'<p>Pending proposals are not included.</p>':''}`,qs?'Accept and approve':'Approve plan',{other:qs?'<button class="btn secondary" value="review">Decide individually</button>':''});
      if(choice==='review')go('threads');if(choice==='yes')await send({op:'plan.approveAll'});return;
    }
    case 'start':if(await confirm('Allow agents to take tasks?',`<p>Up to ${p.meta.concurrency} tasks can be assigned at once. This does not launch an agent. Ask your coding agent to begin after allowing work.</p>`,'Allow work'))await send({op:'plan.start'});return;
    case 'pause':await send({op:'plan.pause'});toast('New claims paused. Tell running agents to stop their current work.');return;
    case 'release':if(await confirm(`Release ${id}?`,'<p>This lets another agent claim it. Stop the current agent first to avoid overlapping work.</p>','Release claim'))await send({op:'task.release',id,force:true,agent:'you'});return;
    case 'connect':return connect();
    case 'reconcile':return reconcile();
  }
}
document.addEventListener('click',e=>{const a=e.target.closest('[data-action]');if(a){e.preventDefault();handle(a.dataset.action,a.dataset.id).catch(err=>toast(err.message));}});
root.addEventListener('input',e=>{if(e.target.matches('textarea,input:not([type=radio],[type=checkbox],[type=search])'))editing=true;});
window.addEventListener('hashchange',()=>{if(modal.open)modal.close();etag='';editing=false;load(true);});
document.addEventListener('visibilitychange',()=>{if(!document.hidden)load();});
pollTimer=setInterval(()=>load(),15000);
load(true);
