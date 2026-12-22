// Changes are simulated on an isolated snapshot. A successful batch is committed once.
import { randomUUID } from 'node:crypto';
import { applyThread } from './threads.mjs';
import * as planner from '../public/planner.js';

const clone = structuredClone;
const equal = (a,b) => JSON.stringify(a) === JSON.stringify(b);
const all = p => p.workstreams.flatMap(w=>w.tasks);
const map = list => new Map(list.map(x=>[x.id,x]));
const text = (v,n=160) => String(v??'').trim().slice(0,n);
const fields = (obj, keys) => Object.fromEntries(keys.filter(k=>k in obj).map(k=>[k,obj[k]]));
const scopeFields = ['name','pitch','brief','pillars','milestones','capabilities','order','draft','concurrency'];
const taskFields = ['id','title','desc','scope','milestone','deps','size','capability'];
const structural = new Set(['plan.update','ws.add','ws.update','milestone.add','milestone.update','task.add','task.update','task.delete','decision.add','capability.scope','capability.add']);
const changesScope = o => structural.has(o.op) && (o.op!=='task.update'||Object.keys(o.patch??{}).some(k=>!['agent','status'].includes(k))) && (o.op!=='ws.update'||Object.keys(o.patch??{}).some(k=>k!=='approved'));
const shape = t => ({...fields(t,taskFields),checks:t.checks.map(c=>c.text)});
const index = p => map(all(p));
const checkScope = (o,fail) => {
  if (!o || !changesScope(o) || o.patch && ['approved','status','agent'].some(k=>k in o.patch)) fail('Only scope edits belong in a proposal.');
};
function reopen(p) {
  p.meta.approval={approved:false,at:null};p.meta.running=false;
}
function difference(a,b) {
  const before=index(a), after=index(b);
  const changes=[];
  for (const [id,t] of after) {
    const old=before.get(id);
    const changed=!old?'Added':old.scope!==t.scope?({in:'Included',later:'Deferred',cut:'Cut'})[t.scope]:!equal(shape(old),shape(t))?'Edited':'';
    if(changed)changes.push({id,title:t.title,change:changed,before:old?shape(old):null,after:shape(t)});
  }
  for(const [id,t] of before) if(!after.has(id)) changes.push({id,title:t.title,change:'Deleted',before:shape(t),after:null});
  const count = p=>all(p).filter(t=>t.scope==='in').length;
  const milestones=p=>p.meta.milestones.filter(m=>all(p).some(t=>t.scope==='in'&&t.milestone===m.id)).length;
  const details=[];
  for(const key of ['name','pitch','pillars','brief','capabilities','milestones','concurrency']) if(!equal(a.meta[key],b.meta[key])) details.push({key,before:a.meta[key],after:b.meta[key]});
  if(!equal(a.decisions,b.decisions)) details.push({key:'decisions',before:a.decisions,after:b.decisions});
  if(!equal(a.workstreams.map(w=>[w.id,w.title,w.summary]),b.workstreams.map(w=>[w.id,w.title,w.summary]))) details.push({key:'workstreams',before:a.workstreams.map(w=>fields(w,['id','title','summary'])),after:b.workstreams.map(w=>fields(w,['id','title','summary']))});
  return {changes,details,before:count(a),after:count(b),milestonesBefore:milestones(a),milestonesAfter:milestones(b),reopens:!!a.meta.approval.approved&&!b.meta.approval.approved};
}
// Reverse deltas avoid recursively embedding full plans, discussions or earlier history.
function checkpoint(before,p,title,by,now) {
  const delta={id:randomUUID(),title,by,at:now(),streams:[]};
  const post=map(p.workstreams);
  const prior=map(before.workstreams);
  for(const [id,w] of post){
    const old=prior.get(id);
    if(!old){delta.streams.push({id,added:true});continue;}
    const tasks=map(old.tasks),newTasks=map(w.tasks);
    const changed=old.tasks.filter(t=>!newTasks.has(t.id)||!equal(shape(t),shape(newTasks.get(t.id))));
    const added=w.tasks.filter(t=>!tasks.has(t.id)).map(t=>t.id);
    if(changed.length||added.length||old.title!==w.title||old.summary!==w.summary)delta.streams.push({id,title:old.title,summary:old.summary,changed,added});
  }
  for(const k of scopeFields)if(!equal(before.meta[k],p.meta[k]))(delta.meta??={})[k]=before.meta[k]??null;
  if(!equal(before.decisions,p.decisions))delta.decisions=before.decisions;
  if(!delta.meta&&!delta.decisions&&!delta.streams.length)return;
  const impact=difference(before,p);
  delta.summary=impact.changes.map(({id,title,change})=>({id,title,change}));
  p.meta.history=[delta,...(before.meta.history??[])];
}
function restore(p,id,fail){
  const h=p.meta.history??[],end=h.findIndex(d=>d.id===id);
  if(end<0)fail('This version is no longer available.');
  const latest=clone(p), live=index(latest);
  for(const d of h.slice(0,end+1)){
    for(const [k,v] of Object.entries(d.meta??{})) {if(!scopeFields.includes(k))continue; if(v==null)delete p.meta[k];else p.meta[k]=clone(v);}
    if(d.decisions)p.decisions=clone(d.decisions);
    for(const w of d.streams){
      const current=p.workstreams.find(s=>s.id===w.id); if(!current)continue;
      current.approved=false;
      if(w.added===true){for(const t of current.tasks)t.scope='cut';continue;}
      current.title=w.title;current.summary=w.summary;
      const changed=map(clone(w.changed));
      current.tasks=current.tasks.map(t=>{if(changed.has(t.id)){const prior=changed.get(t.id);changed.delete(t.id);return prior;} if(w.added.includes(t.id))t.scope='cut';return t;});
      current.tasks.push(...changed.values());
    }
  }
  // Preserve current evidence and discussions on unchanged work; never manufacture a pass.
  const valid=new Set(p.meta.milestones.map(m=>m.id));
  const ids=new Set(all(p).map(t=>t.id));
  for(const t of all(p)){
    const cur=live.get(t.id);
    if(cur){t.notes=cur.notes;
      if(equal(t.checks.map(c=>c.text),cur.checks.map(c=>c.text))&&t.desc===cur.desc&&t.title===cur.title){t.checks=cur.checks;t.status=cur.status;}
      else {t.checks=t.checks.map(c=>({text:c.text,state:'untested'}));t.status='review';} }
    if(!valid.has(t.milestone)&&t.scope!=='in')t.milestone=p.meta.milestones[0]?.id??null;
    if(t.scope!=='in')t.deps=t.deps.filter(d=>ids.has(d)&&valid.has(live.get(d)?.milestone));
    if(t.status==='doing')t.status='planned'; t.agent=null;delete t.leaseUntil;
  }
  for(const m of p.meta.milestones){delete m.signedAt;delete m.exitChecks;}
  reopen(p);
}
function expand(p,cap,fail) {
  const draft=planner.generatePlan({...p.meta,capabilities:[{...cap,scope:'in'}]});
  const stream=draft.workstreams[0],m=draft.meta.milestones[0];
  if(!stream||!m)fail('Add a more specific capability before generating tickets.');
  let i=1;while(p.workstreams.some(w=>w.id==='CP'+i))i++;
  let j=p.meta.milestones.length+1;while(p.meta.milestones.some(m=>m.id==='M'+j))j++;
  const id='CP'+i,ms='M'+j;
  const ids=new Map(stream.tasks.map((t,k)=>[t.id,id+'-'+String(k+1).padStart(2,'0')]));
  p.meta.milestones.push({...m,id:ms});
  p.workstreams.push({...stream,id,approved:false,tasks:stream.tasks.map(t=>({...t,id:ids.get(t.id),capability:cap.id,milestone:ms,deps:(t.deps??[]).map(d=>ids.get(d)).filter(Boolean)}))});
  p.meta.order.push(id);
}
function capability(p,o,fail){
  const caps=p.meta.capabilities??=[];
  let cap=caps.find(c=>c.id===o.id);
  if(o.op==='capability.add'){
    if(!text(o.title))fail('Name this capability.');
    let i=1;while(caps.some(c=>c.id==='C'+i))i++;
    cap={id:'C'+i,title:text(o.title),summary:text(o.summary,600),scope:'in'};caps.push(cap);
  }else{
    if(!cap||!['in','later','cut'].includes(o.scope))fail('Choose an existing capability and scope.');
    cap.scope=o.scope;
  }
  const original=new Map(all(p).map(t=>[t.id,t.scope]));
  const work=all(p).filter(t=>t.capability===cap.id);
  if(!work.length&&cap.scope==='in')expand(p,cap,fail);
  for(const t of work){
    if(cap.scope!=='in' && t.scope==='in')t.parkedByCapability=cap.id;
    if(cap.scope==='in'){
      if(t.parkedByCapability===cap.id)t.scope='in';
      delete t.parkedByCapability;
    }else if(t.parkedByCapability===cap.id)t.scope=cap.scope;
  }
  if(cap.scope!=='in'){
    const parked=new Set(work.map(t=>t.id));let changed=true;
    while(changed){changed=false;for(const t of all(p))if(t.scope==='in'&&t.deps.some(d=>parked.has(d))){t.scope='later';parked.add(t.id);changed=true;}}
  }
  for(const w of p.workstreams)for(const t of w.tasks){
    if(original.get(t.id)===t.scope)continue;
    w.approved=false;
    const m=p.meta.milestones.find(m=>m.id===t.milestone);
    if(m)m.signedAt=null;
    if(t.scope!=='in'&&(t.leaseUntil||t.status==='doing')){
      t.status='planned';t.agent=null;delete t.leaseUntil;delete t.sessionUrl;
    }
  }
  reopen(p);return {id:cap.id};
}

export function transact(source,op,{stage,fail,now}) {
  if(!op||typeof op.op!=='string')fail('Choose an operation.');
  const rev=source.meta.revision??0;
  if(op.expectedRevision!=null&&op.expectedRevision!==rev)fail('This plan changed. Refresh and review the latest version before retrying.');
  const by=text(op.actor??(op.op==='decision.add'?null:op.by),60)||'you';
  let p=clone(source),result={},title='',record=false;
  const log=(by,ref,text)=>p.activity.unshift({at:now(),by,ref,text});
  const run=o=>{const s=stage(p);const value=s.run(o);p=s.load({fullActivity:true});return value;};
  function settle(){const s=stage(p);const {errors}=s.validate();if(errors.length)fail(errors.slice(0,4).join(' '));p=s.load({fullActivity:true});}
  function batch(changes){
    if(!Array.isArray(changes)||!changes.length||changes.length>500)fail('Provide 1 to 500 changes.');
    for(const c of changes){checkScope(c,fail);if(c.op.startsWith('capability.')){result=capability(p,c,fail);log(by,result.id,'updated capability');p=stage(p).load({fullActivity:true});}else result=run({...c,actor:by});}
    settle();
  }
  function roadmap(snapshot){
    if(all(p).length||p.workstreams.length||p.meta.milestones.length)fail('Use a change proposal for an existing roadmap.');
    if(!snapshot?.meta||!Array.isArray(snapshot.workstreams))fail('Supply a complete roadmap.');
    const s=stage({...snapshot,activity:[]}).load();
    if(!all(s).length)fail('The draft needs tickets.');
    for(const w of s.workstreams){w.approved=false;w.notes=[];for(const t of w.tasks){t.status='planned';t.agent=null;t.notes=[];delete t.leaseUntil;t.checks=t.checks.map(c=>({text:c.text,state:'untested'}));}}
    for(const q of s.decisions)q.answer=null;
    for(const m of s.meta.milestones){delete m.exitChecks;delete m.signedAt;}
    Object.assign(p.meta,fields(s.meta,scopeFields),{draft:false});p.workstreams=s.workstreams;p.decisions=s.decisions;reopen(p);settle();
  }
  const find=id=>(p.meta.proposals??[]).find(q=>q.id===id&&!q.resolvedAt)??fail('This proposal is no longer pending.');
  const execute=q=>{if(q.snapshot)roadmap(q.snapshot);else batch(q.changes);};
  if(p.meta.archived&&!(op.op==='plan.archive'&&op.archived===false))fail('Restore this plan before editing.');
  const agent=op.actor==='agent';
  if(op.op==='plan.preview'){
    if(op.proposalId)execute(find(op.proposalId)); else if(op.restoreId){restore(p,op.restoreId,fail);settle();}else batch(op.changes);
    return {preview:true,result:difference(source,p)};
  }
  if(op.op==='proposal.create'||op.op==='roadmap.propose'||agent&&changesScope(op)){
    const changes=op.op==='proposal.create'?op.changes:[op];
    const q={id:randomUUID(),title:text(op.title||op.snapshot?.meta?.name||op.op),by,at:now(),...(op.op==='roadmap.propose'?{snapshot:op.snapshot}:{changes})};
    if(!q.title)fail('Name the proposed change.');
    execute(q);const impact=difference(source,p);p=clone(source);
    (p.meta.proposals??=[]).push(clone(q));log(by,q.id,'proposed: '+q.title);result={id:q.id,impact};
  }else if(op.op==='proposal.accept'||op.op==='proposal.reject'){
    const q=find(op.id);title=q.title;const accept=op.op==='proposal.accept';
    if(accept){execute(q);record=true;}
    const item=find(op.id);item.resolvedAt=now();item.state=accept?'accepted':'rejected';
    log(by,q.id,item.state+': '+title);
  }else if(op.op==='plan.apply'){batch(op.changes);title=text(op.title)||'Updated scope';record=true;}
  else if(op.op==='roadmap.install'){roadmap(op.snapshot);log(by,'plan','created the roadmap');}
  else if(op.op==='history.restore'){restore(p,op.id,fail);settle();title='Restored earlier scope';record=true;log(by,'plan',title);}
  else if(op.op.startsWith('thread.')){result=applyThread(p,op,{fail,by,now,log,run})??{};}
  else if(op.op.startsWith('capability.')){batch([op]);record=true;title='Updated capabilities';}
  else {
    result=run(op)??{};
    record=changesScope(op)||['decision.answer','decision.acceptAll'].includes(op.op);
    title=text(op.title||p.activity[0]?.text||op.op);
    if(record&&!p.meta.draft&&['task.add','task.update','task.delete','milestone.update'].includes(op.op))settle();
  }
  if(record){checkpoint(source,p,title,by,now);if(p.meta.history?.length!==(source.meta.history?.length??0)&&(p.meta.history??[]).length)reopen(p);}
  p.meta.revision=rev+1;p.meta.updatedAt=now();
  return {project:p,result};
}
