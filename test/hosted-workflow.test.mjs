import test from 'node:test';
import assert from 'node:assert/strict';
import { fixture } from './hosted-fixture.mjs';

const status = n => err => err.status === n;
test('empty drafts, simulated demo and import are separate create modes', async () => {
  const {create,call} = fixture();
  const id = await create({name:' New ',draft:true,tasks:['not seeded']});
  const {project} = await call('state',id);
  assert.equal(project.meta.name,'New');
  assert.equal(project.meta.draft,true);
  for (const list of [project.workstreams,project.meta.milestones,project.decisions,project.activity]) assert.deepEqual(list,[]);
  const demo = (await call('state',await create({demo:true}))).project;
  assert(demo.meta.demo && demo.meta.running);
  const copy = (await call('state',await create({import:demo,demo:true}))).project;
  assert.equal(copy.meta.running,false);
  assert(!copy.meta.demo);
  assert(!copy.workstreams.some(w=>w.tasks.some(t=>t.leaseUntil)));
  assert(demo.workstreams.some(w=>w.tasks.some(t=>t.leaseUntil)));
  assert.equal(copy.meta.revision,demo.meta.revision);
  assert.equal(copy.version,1);
  assert.notEqual(copy.id,demo.id);
  assert.equal(demo.meta.running,true);
  const proposed = await call('agent',id,{op:'roadmap.propose',version:1,snapshot:demo,actor:'you'});
  const preview = await call('op',id,{op:'plan.preview',version:2,proposalId:proposed.result.id});
  assert(preview.result.after>0);
  assert.equal(preview.state.project.workstreams.length,0);
  const accepted = await call('op',id,{op:'proposal.accept',version:2,id:proposed.result.id});
  assert.equal(accepted.state.project.meta.running,false);
  assert.equal(accepted.state.project.meta.approval.approved,false);
  const approved = await call('op',id,{op:'plan.approveAll',version:3});
  assert.equal(approved.state.project.meta.running,false);
});

test('preview and restore preview never write; one batch advances revision and version independently', async t => {
  const {db,create,call}=fixture();
  const id=await create();
  const before=await call('state',id);
  const writes=t.mock.method(db,'write');
  const changes=[{op:'task.update',id:'MAIN-01',patch:{title:'Edited'}},{op:'task.add',title:'Three',ws:'MAIN'}];
  const preview=await call('op',id,{op:'plan.preview',version:1,changes});
  assert.deepEqual(preview.state,before);
  assert.equal(preview.result.after,3);
  assert.equal(writes.mock.callCount(),0);
  const next=await call('op',id,{op:'plan.apply',version:1,changes,title:'Changes'});
  const p=next.state.project;
  assert.equal(p.version,2);
  assert.equal(p.meta.revision,before.project.meta.revision+1);
  assert.equal(p.workstreams[0].tasks.length,3);
  assert.equal(p.meta.history[0].title,'Changes');
  writes.mock.resetCalls();
  for(const op of ['plan.preview','plan.apply']) await assert.rejects(call('op',id,{op,changes,version:1}),status(409));
  const restoreId=p.meta.history[0].id;
  const restore=await call('op',id,{op:'plan.preview',version:2,restoreId});
  assert.equal(restore.result.after,2);
  assert.equal(writes.mock.callCount(),0);
  const restored=await call('op',id,{op:'history.restore',version:2,id:restoreId});
  assert.equal(restored.state.project.workstreams[0].tasks[0].title,'One');
  assert.equal(restored.state.projects[0].tasks,2);
});

test('agents cannot forge owner actions, force release or resolve threads', async () => {
  const {create,call}=fixture();
  const id=await create();
  for(const op of ['plan.apply','plan.preview','history.restore','plan.start','plan.pause','roadmap.install','proposal.accept','proposal.reject','thread.resolve','thread.reopen','milestone.signoff']) {
    await assert.rejects(call('agent',id,{op,version:1,actor:'you'}),status(403));
  }
  await assert.rejects(call('agent',id,{op:'proposal.create',version:1,changes:[{op:'plan.start',actor:'you'}]}),status(400));
  const question=await call('agent',id,{op:'thread.add',text:'Which one?',actor:'you',by:'you',version:1});
  const thread=question.result.id;
  const waiting=await call('state',id);
  assert.equal(waiting.project.meta.threads[0].messages[0].by,'agent');
  assert.equal(waiting.projects[0].attention,1);
  await call('agent',id,{op:'thread.ack',id:thread,version:2});
  await call('agent',id,{op:'thread.reply',id:thread,text:'More context',version:3});
  const resolved=await call('op',id,{op:'thread.resolve',id:thread,version:4});
  assert.equal(resolved.state.projects[0].attention,0);
  await call('op',id,{op:'plan.approveAll',version:5});
  await call('op',id,{op:'plan.start',version:6});
  const claim={id:'MAIN-01',agent:'Ada'};
  await call('agent',id,{...claim,op:'task.claim',version:7});
  await call('agent',id,{...claim,op:'task.heartbeat',version:8});
  await assert.rejects(call('agent',id,{...claim,op:'task.release',agent:'Other',force:true,version:9}),status(403));
  await call('agent',id,{...claim,op:'task.release',version:9});
  const final=await call('state',id);
  assert.equal(final.projects[0].running,true);
  assert.equal(final.projects[0].updated,final.project.updated);
  assert.equal(final.projects[0].doing,0);
});

test('only verified in-scope tasks count as done', async () => {
  const {create,call}=fixture();
  const id=await create();
  await call('op',id,{op:'task.update',id:'MAIN-01',patch:{checks:['works']},version:1});
  await call('op',id,{op:'plan.approveAll',version:2});
  await call('op',id,{op:'plan.start',version:3});
  const done={op:'task.update',id:'MAIN-01',patch:{status:'done'}};
  await assert.rejects(call('agent',id,{...done,version:4}),status(400));
  await call('agent',id,{op:'check.set',id:'MAIN-01',index:0,state:'pass',note:'Fixture passed',version:4});
  await call('agent',id,{...done,version:5});
  const {project,projects}=await call('state',id);
  assert.equal(projects[0].done,1);
  project.workstreams[0].tasks[0].checks[0].note='';
  const legacy=await create({import:project});
  assert.equal((await call('state',legacy)).projects[0].done,0);
});

test('agents can submit milestone evidence but not owner signoff', async () => {
  const {create,call}=fixture();
  const id=await create();
  await call('op',id,{op:'milestone.update',id:'M1',patch:{exit:['Ready']},version:1});
  const check={op:'milestone.check',id:'M1',index:0,state:'pass',version:2};
  await assert.rejects(call('agent',id,check),status(400));
  await call('agent',id,{...check,note:'Smoke tests passed'});
  const {project}=await call('state',id);
  assert.equal(project.meta.milestones[0].exitChecks[0].note,'Smoke tests passed');
  assert.equal(project.meta.milestones[0].signedAt,null);
});
