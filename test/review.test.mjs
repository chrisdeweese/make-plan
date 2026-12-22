import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {demoSnapshot} from '../lib/demo.mjs';
import {openSnapshot} from '../lib/store.mjs';
import {impactRows} from '../public/impact.js';
import {now,agentIntro,promptFor} from '../public/now.js';
import {reconcile} from '../lib/reality.mjs';

const tickets=p=>p.load().workstreams.flatMap(w=>w.tasks);
test('workstream titles generate unique valid IDs without manual entry',()=>{
  const p=openSnapshot(demoSnapshot());
  const ids=['New team','New theme','新計画','新計画'].map(title=>p.apply({op:'ws.add',title}).id);
  assert.equal(new Set(ids).size,4);
  assert(ids.every(id=>/^[A-Z][A-Z0-9]{1,5}$/.test(id)));
  assert.deepEqual(p.validate().errors,[]);
});
test('scope previews do not change data; restoring a capability preserves individual exclusions',()=>{
  const p=openSnapshot(demoSnapshot()), initial=p.load();
  const changes=[{op:'capability.scope',id:'share',scope:'later'}];
  const preview=p.apply({op:'plan.preview',changes});
  assert.equal(preview.before-preview.after,3);
  assert.match(impactRows(preview),/Before: Build.*After: Later/);
  assert.deepEqual(p.load(),initial);
  p.apply({op:'plan.apply',changes});
  assert.equal(p.load().meta.running,false);
  p.apply({op:'capability.scope',id:'share',scope:'in'});
  assert.deepEqual(tickets(p).map(t=>t.scope),initial.workstreams.flatMap(w=>w.tasks.map(t=>t.scope)));
});
test('shelving active work releases claims and keeps independent finished work intact',()=>{
  const p=openSnapshot(demoSnapshot());
  assert(tickets(p).find(t=>t.id==='OFF-01').leaseUntil);
  p.apply({op:'capability.scope',id:'track',scope:'later'});
  assert(!tickets(p).some(t=>t.leaseUntil));
  assert.deepEqual(p.validate().errors,[]);
  p.apply({op:'history.restore',id:p.load().meta.history[0].id});
  assert.equal(tickets(p).find(t=>t.id==='DATA-01').status,'done');
  assert(!tickets(p).some(t=>t.leaseUntil));
});
test('preview lists only changed fields, with user input escaped',()=>{
  const p=openSnapshot(demoSnapshot());
  const impact=p.apply({op:'plan.preview',changes:[{op:'task.update',id:'UI-01',patch:{title:'<New title>'}}]});
  const html=impactRows(impact);
  assert.match(html,/Before: Home list/);assert.match(html,/After: &lt;New title&gt;/);
  assert.doesNotMatch(html,/<New title>|<pre>|Swipe an item/);
});
test('browser is a review surface, not an agent launcher',()=>{
  const view=agentIntro(null);assert.match(view,/Copy prompt/);assert.doesNotMatch(view,/textarea|Review scope|Start build/);
  const plan=demoSnapshot();assert.match(now(plan),/Simulated activity/);assert.match(now(plan),/Work in progress/);
  const active=plan.workstreams.flatMap(w=>w.tasks).find(t=>t.leaseUntil);
  active.leaseUntil='2000-01-01T00:00:00Z';assert.doesNotMatch(now(plan),/Work in progress|Building ·/);
  assert.match(promptFor(plan,'work'),/check permission/);
  plan.meta.name='untrusted project title';
  assert.doesNotMatch(promptFor(plan,'work'),/untrusted project title/);
});
test('repository findings warn about missing evidence without changing status',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'plan-test-reconcile-'));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const p=demoSnapshot();p.workstreams[0].tasks[0].checks[0].note='';
  const unchanged=structuredClone(p);
  assert(reconcile(dir,p).findings.some(f=>f.id==='DATA-01'&&f.text.includes('evidence')));
  assert.deepEqual(p,unchanged);
});
