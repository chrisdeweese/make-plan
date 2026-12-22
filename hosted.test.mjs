import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {once} from 'node:events';
import {spawn} from 'node:child_process';
import {endpoint} from './hosted.mjs';
import {openPlan} from './lib/store.mjs';
import { fixture } from './test/hosted-fixture.mjs';
const code=status=>e=>e.status===status;
test('bad imports and an edit over 3 MB leave the published catalog and all previous history intact', async () => {
  const { create, call } = fixture();
  const input = openPlan('example/plan').load();
  for (const invalid of [
    { ...input, meta: { ...input.meta, approval: { approved: 'false' } } },
    { ...input, meta: { ...input.meta, order: ['UI', 'UI'] } },
    { ...input, decisions: [null] },
    { ...input, activity: [null] },
    { ...input, workstreams: [{ ...input.workstreams[0], tasks: [null] }] },
  ]) await assert.rejects(create({ import: invalid }), code(400));
  input.activity = [];
  input.meta.notes = [{text: 'x'.repeat(2999000 - Buffer.byteLength(JSON.stringify(input))), by:'you'}];
  const id = await create({ import: input });
  await assert.rejects(call('agent', id, { op: 'note.add', ref: 'plan', version: 1, text: '한'.repeat(500) }), code(400));
  const { projects, project } = await call('state', id);
  assert.equal(projects.length, 1);
  assert.equal(project.version, 1);
  assert.deepEqual(project.meta.notes, input.meta.notes);
  assert.deepEqual(project.activity, input.activity);
});

test('the highest deleted task number survives export and import into a new project', async () => {
  const { create, call } = fixture();
  const id = await create();
  const deleted = await call('op', id, { op: 'task.delete', id: 'MAIN-02', version: 1 });
  const copy = await create({ import: deleted.state.project });
  const next = await call('op', copy, { op: 'task.add', ws: 'MAIN', version: 1, title: 'Next' });
  assert.equal(next.result.id, 'MAIN-03');
  assert.equal((await call('state', id)).project.workstreams[0].tasks.length, 1);
});
test('parallel creation keeps both projects; same-version reports conflict instead of overwriting',async()=>{
 const {call,create}=fixture();const [a,b]=await Promise.all([create(),create()]);
 assert.notEqual(a,b);assert.equal((await call('state')).projects.length,2);
 await call('op',a,{op:'plan.approveAll',version:1});
 await call('op',a,{op:'plan.start',version:2});
 const changes=await Promise.allSettled(['doing','blocked'].map(status=>call('agent',a,{version:3,op:'task.update',id:'MAIN-01',patch:{status}})));
 assert.equal(changes.filter(x=>x.status==='fulfilled').length,1);assert.equal(changes.find(x=>x.reason).reason.status,409);
 const list=(await call('state')).projects;assert.equal(list[0].doing+list[0].blocked,1);assert.equal(list[1].version,1);
 assert.equal((await call('agent',b)).project.workstreams[0].tasks[0].status,'planned');
});
test('agent scope, checks, reopening review, archive and restore',async()=>{
 const {call,create}=fixture(); const id=await create();
 for(const op of ['plan.approveAll','decision.answer','task.delete','ws.update','plan.update','plan.archive'])await assert.rejects(call('agent',id,{op,version:1}),code(403));
 await assert.rejects(call('agent',id,{op:'task.update',version:1,id:'MAIN-01',patch:{title:'new'}}),code(403));
 const approved=await call('op',id,{op:'plan.approveAll',version:1});assert(approved.state.project.meta.approval.approved);
 const {result}=await call('agent',id,{op:'task.add',version:2,title:'Three',ws:'MAIN',checks:['works']});
 const staged=(await call('agent',id)).project;
 assert.equal(staged.workstreams[0].tasks.length,2);assert(staged.meta.approval.approved);
 await call('op',id,{op:'proposal.accept',id:result.id,version:3});
 await call('agent',id,{op:'check.set',id:'MAIN-03',index:0,state:'pass',note:'Evidence',version:4});
 const {project}=await call('agent',id);assert(!project.meta.approval.approved);assert.equal(project.workstreams[0].tasks[2].checks[0].note,'Evidence');
 await call('op',id,{op:'plan.archive',version:5,archived:true});
 await assert.rejects(call('agent',id,{op:'attention.raise',text:'Question',version:6}),code(423));
 await call('op',id,{op:'plan.archive',version:6,archived:false});
 const edited=await call('op',id,{op:'plan.update',name:'Revised',pillars:['Pillar: detail'],version:7});assert.equal(edited.state.project.meta.pillars[0].text,'detail');
});
test('existing format imports as a separate plan and rejects path-like identifiers',async()=>{
 const {create,call}=fixture(); const p=openPlan('example/plan').load(); const a=await create({import:p});
 assert.deepEqual((await call('agent',a)).project.workstreams,p.workstreams);
 p.workstreams[0].id='../tmp';await assert.rejects(create({import:p}),code(400));
 assert.equal((await call('state')).projects.length,1);
});
test('stdio agent updates the server, dashboard reflects progress, cross-origin writes fail',async t=>{
 const {create,db,call}=fixture();const id=await create();
 await call('op',id,{op:'plan.approveAll',version:1});
 await call('op',id,{op:'plan.start',version:2});
 const server=http.createServer(endpoint('agent',db));server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>server.close());
 const host='http://127.0.0.1:'+server.address().port;
 assert.equal((await fetch(host+'/api/agent?p='+id,{method:'POST',headers:{origin:'https://example.com','content-type':'application/json'},body:'{}'})).status,403);
 const proc=spawn(process.execPath,['mcp.mjs','serve',id,host]);let output='';proc.stdout.on('data',d=>output+=d);
 proc.stdin.end(['initialize','tools/list','tools/call','tools/call'].map((method,i)=>JSON.stringify({jsonrpc:'2.0',method,id:i+1,params:[{protocolVersion:'2025-06-18'},{},{name:'plan_read',arguments:{}},{name:'plan_status',arguments:{version:3,id:'MAIN-01',status:'doing',agent:'Codex'}}][i]})).join('\n')+'\n');
 assert.equal((await once(proc,'close'))[0],0);const replies=output.trim().split('\n').map(JSON.parse);assert.equal(replies.length,4);assert(replies[1].result.tools.length>=10);assert.equal((await call('state',id)).projects[0].doing,1);
});
test('imports and later edits preserve activity beyond the local 300-entry view',async()=>{
 const {create,call}=fixture(); const p=openPlan('example/plan').load();
 p.activity=Array.from({length:1903},(_,i)=>({at:new Date(1903000-i*1000).toISOString(),by:'agent',ref:'plan',text:String(i)}));
 const id=await create({import:p});const snapshot=(await call('state',id)).project;
 assert.deepEqual(snapshot.activity,p.activity);
 await call('agent',id,{op:'note.add',version:1,ref:'plan',text:'After import'});
 const edited=(await call('agent',id)).project;
 assert.equal(edited.activity.length,1904);assert.deepEqual(edited.activity.slice(1),p.activity);
});

test('the bridge can request only recent activity without changing default reads or exports', async t => {
  const { create, db } = fixture();
  const p = openPlan('example/plan').load();
  p.activity = Array.from({ length: 1903 }, (_, i) => ({ ref: 'plan', text: `row ${i}` }));
  const id = await create({ import: p });
  const server = http.createServer(endpoint('agent', db));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/api/agent?p=${id}`;
  const recent = await (await fetch(url, { headers: { 'X-Plan-Activity': 'recent' } })).json();
  const all = await (await fetch(url)).json();
  assert.deepEqual(recent.project, { ...all.project, activity: p.activity.slice(0, 30) });
  assert.deepEqual(all.project.activity, p.activity);
});

test('unchanged dashboard polls skip the snapshot, but another project, edit or build invalidates the tag', async t => {
  const { create, call, db } = fixture();
  const a = await create({ import: { ...openPlan('example/plan').load(), activity: Array(6000).fill({ text: 'keep' }) } });
  const b = await create();
  const server = http.createServer(endpoint('state', db));
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  const reads = t.mock.method(db, 'read');
  const get = (id, tag) => fetch(`http://127.0.0.1:${server.address().port}/api/state?p=${id}`, {
    headers: tag ? { 'If-None-Match': tag } : {},
  });
  const first = await get(a);
  const tag = first.headers.get('etag');
  assert.ok(tag);
  assert.equal((await first.json()).project.activity.length, 6000);
  reads.mock.resetCalls();
  const same = await get(a, tag);
  assert.equal(same.status, 304);
  assert.equal(same.headers.get('cache-control'), 'private, no-store');
  assert.equal(await same.text(), '');
  assert.deepEqual(reads.mock.calls.map(c => c.arguments[0]), ['plans.json']);
  assert.equal((await (await get(b, tag)).json()).project.id, b);
  const oldBuild = process.env.VERCEL_GIT_COMMIT_SHA;
  t.after(() => {
    if (oldBuild === undefined) delete process.env.VERCEL_GIT_COMMIT_SHA;
    else process.env.VERCEL_GIT_COMMIT_SHA = oldBuild;
  });
  process.env.VERCEL_GIT_COMMIT_SHA = 'test-build';
  const updated = await get(a, tag);
  assert.equal((await updated.json()).build, 'test-build');
  await call('agent', b, { op: 'attention.raise', text: 'Check this', version: 1 });
  const other = await get(a, updated.headers.get('etag'));
  assert.equal((await other.json()).projects.find(p => p.id === b).attention, 1);
  await call('agent', a, { op: 'note.add', ref: 'plan', text: 'Check that', version: 1 });
  const changed = await get(a, other.headers.get('etag'));
  assert.equal((await changed.json()).project.version, 2);
});
