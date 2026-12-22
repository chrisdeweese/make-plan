import {esc} from './now.js';

const names={desc:'Description',deps:'Needs',scope:'Scope',checks:'Checks',title:'Title',brief:'Brief',who:'Audience',outcome:'First result',excluded:'Out of scope',pitch:'Idea',concurrency:'Parallel tasks',exit:'Exit checks',exitChecks:'Results',rec:'Recommendation',ws:'Workstreams',signedAt:'Signed off'};
const label=k=>Object.hasOwn(names,k)?names[k]:k.charAt(0).toUpperCase()+k.slice(1);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const value=(k,v)=>{
  if(v==null||v==='')return '<span class="muted">None</span>';
  if(Array.isArray(v))return v.length?`<ul>${v.map(x=>`<li>${value(k,x)}</li>`).join('')}</ul>`:'None';
  if(typeof v==='object')return Object.entries(v).filter(([,x])=>x!=null&&x!=='').map(([key,x])=>`<div><strong>${esc(label(key))}:</strong> ${value(key,x)}</div>`).join('');
  if(k==='scope')return v==='in'?'Build':v==='later'?'Later':v==='cut'?'Cut':esc(v);
  return esc(v);
};
function compare(k,a,b){
  if(same(a,b))return '';
  if(Array.isArray(a)&&Array.isArray(b)&&[...a,...b].every(x=>x?.id)){
    const old=new Map(a.map(x=>[x.id,x])), next=new Map(b.map(x=>[x.id,x]));
    const rows=[...new Set([...old.keys(),...next.keys()])].map(id=>{
      const from=old.get(id),to=next.get(id);
      return same(from,to)?'':`<div><b>${!from?'Added: ':!to?'Removed: ':''}${esc((to||from).title||id)}</b>${compare(k,from,to)}</div>`;
    }).join('');
    return rows||`<p>New order: ${b.map(x=>esc(x.title||x.id)).join(' · ')}</p>`;
  }
  if((a==null||typeof a==='object'&&!Array.isArray(a))&&(b==null||typeof b==='object'&&!Array.isArray(b))&&(a||b)){
    return [...new Set([...Object.keys(a||{}),...Object.keys(b||{})])].filter(key=>key!=='id').map(key=>compare(key,a?.[key],b?.[key])).join('');
  }
  return `<div><b>${esc(label(k))}</b>${a!==undefined?`<div class="muted">Before: ${value(k,a)}</div>`:''}${b!==undefined?`<div>After: ${value(k,b)}</div>`:''}</div>`;
}
export function impactRows(impact){
  const row=(title,body)=>`<details class="impact-row"><summary>${esc(title)}</summary><div class="stack gap-2">${body}</div></details>`;
  return impact.changes.map(c=>row(`${c.change} · ${c.id} ${c.title}`,compare('ticket',c.before,c.after))).join('')+
    impact.details.map(d=>row(label(d.key),compare(d.key,d.before,d.after))).join('');
}
