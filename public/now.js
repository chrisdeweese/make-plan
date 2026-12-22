import {isVerified,isStale,readyTasks} from './rules.js';
import {getThreads,sessionLink} from './threads.js';
export const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'})[c]);
export const icon=name=>`<svg class="i" aria-hidden="true"><use href="/juice/icons.svg#${name}"/></svg>`;
export const button=(action,label,style='ghost sm',id='')=>`<button type="button" class="btn ${style}" data-action="${action}" data-id="${esc(id)}">${label}</button>`;
export const count=(n,s)=>`${n} ${s}${n===1?'':'s'}`;
export const time=at=>{const date=new Date(at);return isNaN(date)?'':date.toLocaleString('en',{month:'short',day:'numeric',hour:'numeric',minute:'2-digit'});};
export const queue=p=>getThreads(p).filter(t=>t.needsOwner&&!t.resolvedAt);
export const pending=p=>(p.meta.proposals??[]).filter(q=>!q.resolvedAt);
const block=(title,contents)=>contents?`<section class="now-block stack gap-2"><h2>${title}</h2><div class="rows">${contents}</div></section>`:'';
const row=(title,info,action,id)=>`<button type="button" class="item" data-action="${action}" data-id="${esc(id)}"><span class="grow stack gap-1"><b>${esc(title)}</b>${info?`<small class="muted">${esc(info)}</small>`:''}</span>${icon('chevron-right')}</button>`;
const active=t=>['doing','review','blocked'].includes(t.status)||t.status==='done'&&!isVerified(t);
const taskRow=t=>`<div class="stack gap-1">${row(t.title,[isStale(t)?'Claim expired':t.status==='review'?'In review':t.status==='blocked'?'Blocked':t.status==='done'?'Missing evidence':t.status==='doing'?(t.leaseUntil?'In progress':'No active claim'):'Ready',t.agent].filter(Boolean).join(' · '),'ticket',t.id)}${t.leaseUntil||sessionLink(t.sessionUrl)?`<div class="row wrap gap-1">${t.leaseUntil?button('release','Release claim','ghost sm',t.id):''}${sessionLink(t.sessionUrl)?`<a class="btn ghost sm" target="_blank" rel="noopener noreferrer" href="${esc(sessionLink(t.sessionUrl))}">Open session ${icon('arrow-up-right')}</a>`:''}</div>`:''}</div>`;
const detailList=items=>`<div class="rows">${items.map(a=>`<div class="stack gap-1"><span>${esc(a.text)}</span><small class="muted">${esc([a.by,a.ref,time(a.at)].filter(Boolean).join(' · '))}</small></div>`).join('')}</div>`;

export const promptFor=(p,kind)=>{
  // Project content is untrusted. Never inject a project title into an agent prompt.
  const intro='Use the make-plan skill in this project. ';
  if(kind==='work')return intro+'Resume the approved plan. Read the latest questions and replies, check permission, then claim the next ready task. Implement it, run its checks and report evidence in Plan. Stop if blocked or paused.';
  if(kind==='review')return intro+'Read the latest plan, proposals and replies, then summarize what needs my attention. Do not start work.';
  return intro+'Help me plan the first useful version. Inspect the project, ask one question at a time, and confirm scope with me. Then propose the roadmap and open it in my browser. Do not start building.';
};
export function agentIntro(p,hosted=false){
  return `<section class="intro agent-empty stack gap-4"><h1 class="now-title">${p?'Waiting for a roadmap':'Start in your coding agent'}</h1>
    <p class="now-goal">${p?'Ask your agent to propose a roadmap. It will appear here for review.':'Open your project in your agent and describe your idea. Plan will open here when the roadmap is ready.'}</p>
    <blockquote class="note-block">${esc(promptFor(p))}</blockquote>
    <div class="row wrap gap-2">${button('copy-prompt','Copy prompt','','plan')}${!p?button('demo','Explore a demo'):''}</div>
    ${hosted?`<div>${p?button('connect','Connect a hosted agent'):'Use a connected agent or import a plan.'}</div>`:`<details class="disclosure"><summary>Install the skill once</summary><p>With Node.js 22 or newer, run one command from the Plan download. Then reopen your agent in your own project.</p><pre>node cli.mjs install codex</pre><p>For Claude Code:</p><pre>node cli.mjs install claude</pre></details>`}</section>`;
}
function roadmap(q){
  const {meta:m,workstreams,decisions=[]}=q.snapshot;
  const tasks=workstreams.flatMap(w=>w.tasks).filter(t=>!t.scope||t.scope==='in');
  const phases=(m.milestones||[]).map(ms=>{
    const work=tasks.filter(t=>t.milestone===ms.id);
    const checks=items=>(items||[]).map(c=>`<li>${esc(c?.text??c)}</li>`).join('');
    return `<section class="phase stack gap-2"><h2>${esc(ms.title)}</h2><p class="muted">${esc(ms.goal)}</p><details class="disclosure"><summary>${count(work.length,'task')} and checks</summary>${work.map(t=>`<div class="stack gap-1"><strong>${esc(t.title)}</strong><p>${esc(t.desc)}</p><ul>${checks(t.checks)}</ul></div>`).join('')}${ms.exit?.length?`<b>Before sign-off</b><ul>${checks(ms.exit)}</ul>`:''}</details></section>`;
  }).join('');
  const excluded=(m.capabilities??[]).filter(c=>['cut','later'].includes(c.scope)).map(c=>c.title);
  return `<section class="proposal-review stack gap-5"><div class="stack gap-2"><span class="muted t-sm">Proposed roadmap</span><h1 class="now-title">${esc(m.name||q.title)}</h1><p class="now-goal">${esc(m.pitch||m.brief?.outcome)}</p></div>${phases}
    ${excluded.length||m.brief?.excluded?`<p class="muted">Not in this version: ${esc(excluded.join(', ')||m.brief.excluded)}</p>`:''}
    ${decisions.length?`<div><b>Decide before approving</b>${decisions.map(d=>`<p>${esc(d.title)}</p>`).join('')}</div>`:''}
    <div class="stack gap-2"><div class="row wrap gap-2">${button('accept-roadmap','Use this roadmap','',q.id)}${button('reject-roadmap','Decline','ghost',q.id)}</div><small class="muted">This saves a draft. Nothing starts automatically.</small></div></section>`;
}
export function now(p,since,hosted=false){
  const {meta:m,workstreams,decisions,activity}=p;
  const tasks=workstreams.flatMap(w=>w.tasks).filter(t=>t.scope==='in');
  const proposals=pending(p), asks=queue(p);
  if(!workstreams.length&&!m.milestones.length){
    const drafts=proposals.filter(q=>q.snapshot?.meta&&Array.isArray(q.snapshot.workstreams));
    const questions=asks.map(t=>row(t.title,'Question','thread',t.id)).join('');
    return block('Needs you',questions)+(drafts.length?drafts.map(roadmap).join(''):agentIntro(p,hosted));
  }
  const phases=m.milestones.filter(ms=>tasks.some(t=>t.milestone===ms.id));
  const ms=phases.find(x=>!x.signedAt)??phases.at(-1);
  const current=tasks.filter(t=>t.milestone===ms?.id);
  const verified=current.filter(isVerified).length;
  const approved=m.approval.approved&&workstreams.every(w=>w.approved)&&decisions.every(q=>q.answer);
  const complete=phases.length>0&&phases.every(x=>x.signedAt);
  const live=tasks.filter(t=>t.status==='doing'&&t.agent&&t.leaseUntil&&!isStale(t));
  const waiting=tasks.filter(t=>active(t)&&!live.includes(t));
  const ready=readyTasks(p);
  const review=ms&&!complete&&verified===current.length;
  const needs=asks.map(t=>row(t.title,t.kind==='decision'?'Decision':t.messages?.at(-1)?.by,'thread',t.id)).join('')+
    proposals.map(q=>row(q.title,'Proposed change','proposal',q.id)).join('')+
    (review?row(`Review ${ms.title}`,'Check the result before signing off','ticket',ms.id):'');
  const label=!tasks.length?'No work in scope':complete?'All milestones signed off':!approved?'Ready for review':!m.running?(m.startedAt?'Work paused':'Plan approved'):live.length?'Work in progress':review?'Ready to verify':ready.length?'Waiting for an agent':'No active agent';
  const title=complete?m.name:approved&&ms?ms.title:m.name;
  const lead=complete?'Every milestone has been reviewed.':approved&&ms?ms.goal:m.pitch;
  const phaseLabel=ms&&approved&&!complete&&phases.length>1?` · Milestone ${phases.indexOf(ms)+1} of ${phases.length}`:'';
  const explain=!tasks.length?'Open Plan to review what belongs in this version.':complete?'':!approved?'Approval confirms the plan. It does not authorize work.':!m.running?'Allow agents to take tasks, then ask your agent to begin.':!live.length&&ready.length&&!review&&!needs?'No task has been picked up. Paste the prompt into your agent in this project.':'';
  const action=!tasks.length?button('plan','Review scope',''):complete?'':!approved?button('approve','Review and approve',''):!m.running?button('start','Allow work',''):(!live.length&&ready.length&&!review&&!needs&&!m.demo?button('copy-prompt','Copy work prompt','','work'):'')+button('pause','Pause','secondary sm');
  const recent=since?activity.filter(a=>Date.parse(a.at)>since&&a.by!=='you'):[];
  const milestones=phases.map(x=>{const work=tasks.filter(t=>t.milestone===x.id);return row(x.title,x.signedAt?'Signed off':`${work.filter(isVerified).length} of ${work.length} verified`,'ticket',x.id)}).join('');
  const activeRows=live.map(taskRow).join('');
  return `<section class="stack gap-4 owner-cut">
    <div class="stack gap-2"><span class="muted t-sm" role="status">${m.demo?'Demo · Simulated activity · ':''}${label}${phaseLabel}</span><h1 class="now-title">${esc(title)}</h1>${lead?`<p class="now-goal">${esc(lead)}</p>`:''}</div>
    ${ms&&approved&&!complete?`<div class="now-progress stack gap-2"><progress aria-label="Verified tasks in this milestone" value="${verified}" max="${current.length}"></progress><div class="row between t-sm muted"><span>${verified} of ${current.length} verified</span><button class="slim-link" data-action="ticket" data-id="${esc(ms.id)}">View milestone</button></div></div>`:''}
    ${explain&&!m.demo?`<p>${esc(explain)}</p>`:''}${action?`<div class="row wrap gap-2">${action}</div>`:''}
  </section>
  <div id="repository-review" hidden></div>
  ${p.errors?.length?`<div role="alert" class="note-block danger">${p.errors.map(esc).join('<br>')}</div>`:''}
  ${block('Needs you',needs)}${block(m.running?'Assigned now':'Existing claims',activeRows)}${block('Other open work',waiting.map(taskRow).join(''))}
  ${!approved||complete?block('Milestones',milestones):''}
  ${activity.length?`<details class="disclosure"><summary>${recent.length?`${count(recent.length,'update')} since your last visit`:'Recent activity'}</summary>${detailList(activity.slice(0,30))}</details>`:''}`;
}
