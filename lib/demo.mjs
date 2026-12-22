// Larder is deliberately self-contained. Its simulated work never launches an agent.
import { fileURLToPath } from 'node:url';
import { openPlan, openSnapshot } from './store.mjs';
export function demoSnapshot() {
  const sample=openPlan(fileURLToPath(new URL('../example/plan/',import.meta.url))).load();
  const at=n=>new Date(Date.now()-n*60000).toISOString();
  const {meta,workstreams,decisions}=sample;
  Object.assign(meta,{demo:true,formatVersion:2,approval:{approved:true,at:at(60)},running:true,updatedAt:at(1),revision:1,
    brief:{who:'Home cooks',problem:'Food goes bad before anyone uses it.',outcome:'See what to use first, even without a connection.',excluded:'Meal planning and shopping lists.'},
    capabilities:[['track','Track food offline','Add and use up groceries without signing in.'],['scan','Scan groceries','Add a product from its barcode and get reminders.'],['share','Share a pantry','Keep the pantry current across two phones.']].map(([id,title,summary])=>({id,title,summary,scope:'in'})),
    threads:[{id:'entry',ref:'UI-01',title:'How should people mark food as used?',needsOwner:true,messages:[{by:'Screens',at:at(3),text:'A swipe is hard to discover. I recommend a visible Used button with 5 seconds to undo. Which interaction should I build?'}]},
    {id:'storage',ref:'DATA-01',title:'Can we avoid a sign-in?',needsOwner:false,resolvedAt:at(18),messages:[{by:'you',at:at(52),text:'Can the first version work without an account?'},{by:'Storage',at:at(18),text:'Yes. Items now stay on the device after restart. We can leave accounts for sharing.'}]}]});
  for(const q of decisions)q.answer={option:q.rec,at:at(61),text:''};
  const tasks=workstreams.flatMap(w=>{w.approved=true;return w.tasks;});
  for(const t of tasks)t.capability=meta.capabilities[Number(t.milestone.slice(1))-1].id;
  for(const [id,minutes,proof] of [['DATA-01',32,'Reopened the offline store 3 times. All 20 items remained.'],['DATA-02',27,'10 dated items sorted correctly. Undated items came last.'],['UI-02',11,'Added a saved item in 3 taps. Checked each field on a phone.']]){
    const t=tasks.find(t=>t.id===id);t.status='done';t.updated=at(minutes);for(const c of t.checks)Object.assign(c,{state:'pass',by:'Demo',note:proof,at:at(minutes)});
  }
  Object.assign(tasks.find(t=>t.id==='UI-01'),{status:'blocked',agent:'Screens',updated:at(3)});
  Object.assign(tasks.find(t=>t.id==='OFF-01'),{status:'doing',agent:'Offline',updated:at(1),leaseUntil:at(-29)});
  sample.activity=[['Screens','UI-01','Asked about the Used button',3],['Screens','UI-02','Verified item entry on a phone',11],['Storage','DATA-02','Verified expiry sorting',27],['Storage','DATA-01','Verified offline storage',32],['you','plan','Approved the roadmap and authorized work',60]].map(([by,ref,text,n])=>({by,ref,text,at:at(n)}));
  const p=openSnapshot(sample);p.apply({op:'proposal.create',actor:'agent',title:'Offer a shopping list after the first release',changes:[{op:'task.add',ws:'UI',title:'Shopping list',milestone:'M2',desc:'Save items to buy without changing the pantry count.',checks:['An empty pantry can still have a shopping list.','Adding a grocery to the list does not add it to the pantry.'],deps:['UI-01']}]});
  return p.load({fullActivity:true});
}
