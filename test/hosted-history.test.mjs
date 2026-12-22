import test from 'node:test';
import assert from 'node:assert/strict';
import { service, endpoint, readVersion, retentionReport } from '../hosted.mjs';
import { fixture } from './hosted-fixture.mjs';

const sample = () => ({meta:{name:'Test',draft:true},workstreams:[],activity:
  Array.from({length:4100},(_,i)=>({text:`${i} ${'한'.repeat(290)}`,by:'agent',ref:'plan'}))});
const status = n => e => e.status === n;
const latest = async db => (await db.read('plans.json')).value[0];

test('segmented activity round trips through create, writes and export without reading the tail on agent writes', async t => {
  const {call,create,db}=fixture();
  const input=sample();
  const body=JSON.stringify({import:input});
  assert(Buffer.byteLength(body)>3000000);
  const req={method:'POST',url:'/api/create',headers:{'content-type':'application/json','content-length':String(Buffer.byteLength(body))},body};
  let id;
  await endpoint('create',db)(req,{writeHead(code){assert.equal(code,200);},end(data){id=JSON.parse(data).id;}});
  const {key}=await latest(db);
  const first=(await db.read(key)).value;
  assert(first._hosted.segments.length>1);
  assert(first.activity.length>=30 && first.activity.length<input.activity.length);
  const reads=t.mock.method(db,'read');
  const writes=t.mock.method(db,'write');
  const recent=await service(db,'agent','GET',id,null,{recent:true});
  assert.deepEqual(recent.project.activity,input.activity.slice(0,30));
  await call('agent',id,{op:'note.add',ref:'plan',text:'New',version:1});
  assert.deepEqual(reads.mock.calls.map(c=>c.arguments[0]),['plans.json',key,'plans.json',key]);
  assert.equal(writes.mock.callCount(),2);
  const updated=await call('op',id,{op:'plan.update',name:'Updated',version:2});
  const full=updated.state.project;
  assert.deepEqual(full.activity.slice(2),input.activity);
  assert.equal('_hosted' in full,false);
  assert.deepEqual((await call('agent',id)).project,full);
  assert.deepEqual((await readVersion(db,id,1)).activity,input.activity);
  const copy=await create({import:{...full,_hosted:{segments:[{key:'plans.json'}]}}});
  assert.deepEqual((await call('state',copy)).project.activity,full.activity);
});

test('unpublished writes stay invisible and retention distinguishes them from committed versions', async t => {
  const {create,call,db}=fixture();
  const keys=new Set();
  const original=db.write;
  let fail=false;
  t.mock.method(db,'write',async (key,...args)=>{
    if(fail && key==='plans.json') return false;
    keys.add(key);
    return original(key,...args);
  });
  const id=await create({import:sample()});
  const before=await call('state',id);
  fail=true;
  const save=(name)=>call('op',id,{op:'plan.update',name,version:1});
  await assert.rejects(save('Unpublished'),status(409));
  assert.deepEqual(await call('state',id),before);
  await assert.rejects(readVersion(db,id,2),status(404));
  fail=false;
  await save('Published');
  assert.equal((await readVersion(db,id,2)).meta.name,'Published');
  const report=await retentionReport(db,keys);
  assert.equal(report.current,1);
  assert.equal(report.older,1);
  assert.equal(report.unpublished,1);
  assert(report.referencedSegments>1);
  assert.equal(report.unreferencedSegments,0);
  const recovered=await create({import:await readVersion(db,id,1)});
  assert.deepEqual((await call('state',recovered)).project.activity,before.project.activity);
});

test('legacy inline snapshots migrate on edit; missing segments cannot silently truncate exports', async t => {
  const {create,call,db}=fixture();
  const id=await create();
  const row=await latest(db);
  const old=await db.read(row.key);
  const {_hosted,...legacy}=old.value;
  legacy.activity=[{text:'x'.repeat(2200000)}];
  await db.write(row.key,legacy,old.tag);
  assert.deepEqual((await call('state',id)).project.activity,legacy.activity);
  await call('agent',id,{op:'note.add',ref:'plan',text:'new',version:1});
  const {project}=await service(db,'agent','GET',id,null,{recent:true});
  assert.deepEqual(project.activity.slice(1),legacy.activity);
  const read=db.read;
  t.mock.method(db,'read',key=>key.includes('/activity/')?null:read(key));
  await assert.rejects(call('state',id),status(503));
  await assert.rejects(call('op',id,{op:'plan.update',name:'Fail',version:2}),status(503));
  assert.equal((await latest(db)).version,2);
});

test('a pre-workflow catalog no longer counts done without evidence', async () => {
  const {create,call,db}=fixture();
  const id=await create();
  const catalog=await db.read('plans.json');
  const row=catalog.value[0];
  delete row.running;
  row.done=1;
  await db.write('plans.json',catalog.value,catalog.tag);
  const old=await db.read(row.key);
  delete old.value._hosted;
  delete old.value.meta.running;
  old.value.workstreams[0].tasks[0].status='done';
  await db.write(row.key,old.value,old.tag);
  const before=await db.read('plans.json');
  const {projects}=await call('state');
  assert.equal(projects[0].id,id);
  assert.equal(projects[0].running,false);
  assert.equal(projects[0].done,0);
  assert.deepEqual(await db.read('plans.json'),before);
});
