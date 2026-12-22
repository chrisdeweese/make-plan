// Vercel Authentication must cover All Deployments. Only the hosted adapter needs the Blob SDK.
import { get, put, BlobPreconditionFailedError } from '@vercel/blob';
import { createHash, randomUUID } from 'node:crypto';
import { openSnapshot, isUserError } from './lib/store.mjs';
import { demoSnapshot } from './lib/demo.mjs';
import { isVerified } from './public/rules.js';

class Problem extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
const reject = (status, message) => { throw new Problem(status, message); };
const conflict = () => reject(409, 'This plan changed. Refresh and review the latest version before retrying.');
const unavailable = () => reject(503, 'Plan temporarily unavailable. Retry shortly.');
const obj = o => !!o && typeof o === 'object' && !Array.isArray(o);
const requireInput = (ok, msg = 'Check the plan format and try again.') => { if (!ok) reject(400, msg); };
const agentOps = new Set([
  'task.update', 'check.set', 'note.add', 'attention.raise', 'task.add', 'ws.add', 'milestone.add', 'decision.add',
  'thread.add', 'thread.reply', 'thread.ack', 'task.claim', 'task.heartbeat', 'task.release', 'milestone.check',
  'proposal.create', 'roadmap.propose',
]);
const prefix = process.env.VERCEL_ENV === 'production' ? 'production' : 'preview';
const catalog = 'plans.json';
const maxSize = 3000000;
const bytes = value => Buffer.byteLength(JSON.stringify(value));

// The catalog is the commit point. A new immutable snapshot is written first, then published
// with an ETag precondition. Reads never observe a mixed summary and plan, even on a cold start.
export async function readBlob(key, fetchBlob = get) {
  const options = { access: 'private', useCache: false };
  // Compression turns the catalog's strong ETag into a weak one that ifMatch rejects.
  // Immutable plan snapshots can still use compression.
  if (key === catalog) options.headers = { 'accept-encoding': 'identity' };
  const file = await fetchBlob(`${prefix}/${key}`, options);
  if (!file) return null;
  if (file.statusCode !== 200 || !file.blob.etag) throw new Error('Unexpected storage response');
  return { tag: file.blob.etag, value: await new Response(file.stream).json() };
}
const storage = {
  read: readBlob,
  async write(key, value, tag) {
    const body = JSON.stringify(value);
    if (Buffer.byteLength(body) > maxSize) reject(413, 'This plan is too large. Split it into smaller projects.');
    try {
      await put(`${prefix}/${key}`, body, { access:'private', contentType:'application/json', addRandomSuffix:false,
        ...(tag ? { ifMatch:tag, allowOverwrite:true } : { allowOverwrite:false }) });
      return true;
    } catch (e) {
      if (e instanceof BlobPreconditionFailedError || /already exists/i.test(e.message)) return false;
      throw e;
    }
  }
};
const readIndex = async db => (await db.read(catalog)) ?? { value:[], tag:null };
function summary(p) {
  const ts = p.workstreams.flatMap(w=>w.tasks).filter(t=>t.scope==='in');
  const count = status => ts.filter(t=>t.status===status).length;
  return { id:p.id, version:p.version, name:p.meta.name, pitch:p.meta.pitch, updated:p.updated,
    archived:!!p.meta.archived, running:p.meta.running===true, approved:p.meta.approval.approved,
    tasks:ts.length, done:ts.filter(isVerified).length, doing:count('doing'), blocked:count('blocked'),
    ...((p.meta.proposals??[]).some(q=>!q.resolvedAt)&&{proposals:true}),
    open:p.decisions.filter(d=>!d.answer).length,
    attention:p.meta.attention.length + (p.meta.threads ?? []).filter(t=>t.needsOwner && !t.resolvedAt).length };
}
const build = () => process.env.VERCEL_GIT_COMMIT_SHA || 'hosted';
// Legacy catalog rows counted every done label. Recompute once from the actual core
// before returning state or carrying those counts forward into a new catalog.
async function refreshLegacy(db, index) {
  for (const row of index.value) {
    if (row.running === undefined) Object.assign(row, summary((await readCore(db,row)).project));
  }
}
function state(index, project) {
  return { hosted:true, build:build(), project,
    projects:index.value.map(({key,...row})=>row) };
}
// The catalog points to immutable snapshots. Its tag covers other projects' counts, too.
function stateTag(index, id) {
  const hash = createHash('sha256').update(JSON.stringify([prefix, build(), id, index.tag])).digest('base64url');
  return `W/"${hash}"`;
}

// _hosted is storage-only. Never accept pointers from imports or expose them in exports.
// Old snapshots simply have an inline activity array and no parent link.
async function readCore(db, {key, id, version}) {
  const value = (await db.read(key))?.value;
  if (value?.version !== version || value?.id !== id) unavailable();
  const { _hosted = {}, ...project } = value;
  return { project, segments: _hosted.segments ?? [], previous: _hosted.previous };
}
async function expand(db, project, segments, limit = Infinity) {
  if (!segments.length && project.activity.length <= limit) return project;
  const activity = project.activity.slice(0, limit);
  for (const {key, count} of segments) {
    if (activity.length >= limit) break;
    const rows = (await db.read(key))?.value;
    if (!Array.isArray(rows) || rows.length !== count) unavailable();
    for (const row of rows) {
      if (activity.length >= limit) break;
      activity.push(row);
    }
  }
  return { ...project, activity };
}

// Follow published ancestry only, never a client-provided key or a losing concurrent write.
async function* versions(db, row) {
  let {key, id, version} = row;
  while (key && version > 0) {
    const core = await readCore(db, {key, id, version});
    yield {key, version, ...core};
    key = core.previous;
    version--;
  }
}
// Recovery is read-only. Import the result as a new, paused project to keep the live one intact.
export async function readVersion(db, id, version) {
  const row = (await readIndex(db)).value.find(p => p.id === id);
  if (row && Number.isSafeInteger(version) && version > 0 && version <= row.version) {
    for await (const core of versions(db, row)) {
      if (core.version === version) return expand(db, core.project, core.segments);
    }
  }
  reject(404, 'Plan version not found.');
}

// Supply a point-in-time inventory of private, namespace-relative keys. No listing or deletion
// on the request path. Unlinked versions before the first parent pointer are ambiguous.
export async function retentionReport(db, keys) {
  const published = new Set(), parts = new Set(), legacy = new Map();
  const rows = (await readIndex(db)).value;
  for (const row of rows) {
    for await (const core of versions(db, row)) {
      published.add(core.key);
      for (const segment of core.segments) parts.add(segment.key);
      if (!core.previous && core.version > 1) legacy.set(row.id, core.version);
    }
  }
  const counts = { current: rows.length, older: published.size - rows.length, unpublished: 0,
    unknownLegacy: 0, referencedSegments: parts.size, unreferencedSegments: 0 };
  for (const key of keys) {
    if (published.has(key) || parts.has(key)) continue;
    const match = /^plans\/([^/]+)\/(\d+)-[^/]+\.json$/.exec(key);
    if (match) {
      if (Number(match[2]) <= (legacy.get(match[1]) ?? 0)) counts.unknownLegacy++;
      else counts.unpublished++;
    } else if (/^plans\/[^/]+\/activity\/[^/]+\.json$/.test(key)) counts.unreferencedSegments++;
  }
  return counts;
}

// Entries are newest first. Keep a small hot head for recent agent reads. Seal the rest
// in immutable ~1 MB batches. Later versions reuse the entire tail without reading it.
function splitActivity(project, headBytes) {
  const chunks = [];
  let start = 0, used = 2;
  const rows = project.activity;
  for (let i = 0; i < rows.length; i++) {
    const length = bytes(rows[i]);
    requireInput(length + 2 <= maxSize, 'An activity entry exceeds 3 MB.');
    const limit = chunks.length ? 1000000 : headBytes;
    if (used + length + 1 > limit && (!chunks.length || i > start)) {
      chunks.push(rows.slice(start, i));
      start = i;
      used = 2;
    }
    used += length + 1;
  }
  chunks.push(rows.slice(start));
  return chunks;
}
async function writeCore(db, key, project, previous, segments) {
  const core = { ...project, _hosted: { previous, segments } };
  const size = bytes(core);
  let chunks = [];
  if (size > 2000000 && project.activity.length &&
      (!segments.length || size > maxSize || bytes(project.activity) > 1000000)) {
    const room = maxSize - bytes({...core, activity:[]}) - 1024;
    [core.activity, ...chunks] = splitActivity(project, Math.min(128000, room));
    const fresh = chunks.map(rows => ({key: 'plans/' + project.id + '/activity/' + randomUUID() + '.json', count: rows.length}));
    core._hosted.segments = [...fresh, ...segments];
  }
  requireInput((chunks.length ? bytes(core) : size) <= maxSize, 'Plan data excluding old activity exceeds 3 MB.');
  for (const [i, rows] of chunks.entries()) {
    if (!await db.write(core._hosted.segments[i].key, rows)) conflict();
  }
  if (!await db.write(key,core)) conflict();
}
async function commit(db,index,project,segments=[]) {
  const key = `plans/${project.id}/${project.version}-${randomUUID()}.json`;
  const row = { key, ...summary(project) };
  const previous = index.value.find(p=>p.id===project.id)?.key;
  await writeCore(db,key,project,previous,segments);
  for (let attempt=0; attempt<5; attempt++) {
    const latest = index.value.find(p=>p.id===project.id);
    if ((latest?.version ?? 0) !== project.version-1) conflict();
    const value = [row,...index.value.filter(p=>p.id!==row.id)];
    if (await db.write(catalog,value,index.tag)) return {value};
    // Another project may have changed. Merge only if this project's version still matches.
    index = await readIndex(db);
  }
  conflict();
}

function initial(body) {
  if ('import' in body) {
    const input = body.import;
    requireInput(obj(input?.meta));
    requireInput(input.meta.running == null || typeof input.meta.running === 'boolean', 'Check the running flag.');
    const plan = openSnapshot({ ...input, meta: { ...input.meta, running: false } });
    const copy = plan.load({ fullActivity: true });
    delete copy.meta.demo;
    for (const w of copy.workstreams) for (const t of w.tasks) if (t.leaseUntil) {
      delete t.leaseUntil; delete t.sessionUrl; t.agent = null;
      if (t.status === 'doing') t.status = 'planned';
    }
    return openSnapshot(copy);
  }
  if (body.demo === true) {
    const demo = demoSnapshot();
    return openSnapshot({ ...demo, meta: { ...demo.meta, demo: true } });
  }
  requireInput(typeof body.name === 'string' && body.name.trim(), 'Give the project a name.');
  const name = body.name.trim().slice(0, 120);
  if (body.draft === true) return openSnapshot({ meta: { name, draft:true }, workstreams: [] });
  requireInput(Array.isArray(body.tasks ?? []) && (body.tasks?.length || 0) <= 200, 'Start with at most 200 tasks.');
  const plan = openSnapshot({ meta: { name }, workstreams: [] });
  plan.apply({ op: 'plan.update', pitch: body.pitch });
  plan.apply({ op: 'milestone.add', title: body.milestone?.trim() || 'First release', goal: body.pitch });
  plan.apply({ op: 'ws.add', id: 'MAIN', title: body.workstream?.trim() || 'Core work' });
  for (const title of body.tasks ?? []) {
    requireInput(typeof title === 'string');
    plan.apply({ op: 'task.add', ws: 'MAIN', title });
  }
  return plan;
}
function apply(plan,body,agent){
  const actor = agent ? 'agent' : 'you';
  if (agent) {
    if (!agentOps.has(body.op) || body.force) reject(403,'Owner action required.');
    if (body.op==='task.update' && (!obj(body.patch) || Object.keys(body.patch).some(k=>!['status','agent'].includes(k)))) reject(403,'Owner action required.');
  }
  return plan.apply({ ...body, actor });
}
function modify(current,body,agent){
  try {
    if (current?.meta.archived && !(body.op==='plan.archive' && body.archived===false)) reject(423,'Restore this plan before editing.');
    const plan = current ? openSnapshot(current) : initial(body);
    const result = current ? apply(plan, body, agent) : {};
    if (current && body.op === 'plan.preview') return {project:current,result};
    const data = plan.load({ fullActivity: true, withErrors: true });
    requireInput(!data.errors.length, data.errors.slice(0, 3).join(' '));
    const project={...data,id:current?.id ?? randomUUID(),version:(current?.version ?? 0)+1,updated:new Date().toISOString()};
    return {project,result};
  } catch(err) {
    if (isUserError(err)) reject(400,err.message);
    if (err instanceof TypeError || err instanceof SyntaxError) reject(400,'Check the plan fields and try again.');
    throw err;
  }
}
export async function service(db,route,method,id,body,options = {}) {
  const agent=route==='agent';
  const read=method==='GET';
  if (!(agent && ['GET','POST'].includes(method) || (read && route==='state') || (method==='POST' && ['create','op'].includes(route)))) reject(405,'Method not allowed.');
  if (!read) requireInput(obj(body),'Send a JSON object.');
  const index=await readIndex(db);
  if (route === 'state' && options.setTag) {
    const tag = stateTag(index, id);
    options.setTag(tag);
    if (options.ifNoneMatch === tag) return null;
  }
  if (!agent) await refreshLegacy(db,index);
  if (route==='create') {
    const {project}=modify(null,body,false);
    await commit(db,index,project); return {id:project.id};
  }
  const row=index.value.find(p=>p.id===id);
  if (!row && route==='state') return state(index,null);
  if (!row) reject(404,'Plan not found.');
  if (!read && body.version!==row.version) conflict();
  const {project:current, segments} = await readCore(db,row);
  if (read) {
    const project = await expand(db,current,segments,agent && options.recent ? 30 : Infinity);
    return agent ? {project} : state(index,project);
  }
  const {project,result}=modify(current,body,agent);
  // Expand only when returning full state, before publishing so a failed read can't mask a write.
  const full = agent ? null : await expand(db,project,segments);
  if (body.op==='plan.preview') return {result,state:state(index,full)};
  const next=await commit(db,index,project,segments);
  return agent ? {result,version:project.version} : {result,state:state(next,full)};
}
export function endpoint(route,db=storage){
  return async function handler(req,res){
    const reply=(status,data)=>{res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'private, no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));};
    try {
      if (db===storage && (process.env.VERCEL!=='1' || !process.env.BLOB_STORE_ID)) reject(503,'Private storage is not connected.');
      const h=req.headers;
      if (h['sec-fetch-site'] && h['sec-fetch-site']!=='same-origin' && h['sec-fetch-site']!=='none') reject(403,'Open Plan directly.');
      if (h.origin && h.origin!==`https://${h.host}` && !(db!==storage && h.origin===`http://${h.host}`)) reject(403,'Wrong origin.');
      if (route==='op' && !h.origin) reject(403,'Owner actions require the dashboard.');
      const id=new URL(req.url,'http://localhost').searchParams.get('p');
      let body;
      if (req.method==='POST') {
        if (!/^application\/json(?:\s*;|$)/i.test(h['content-type']||'')) reject(415,'Send JSON.');
        if (route!=='create' && Number(h['content-length'])>maxSize) reject(413,'Plan exceeds 3 MB.');
        body=req.body;
        if (body===undefined) { const chunks=[]; let size=0; for await (const chunk of req) { size+=chunk.length; if(route!=='create' && size>maxSize) reject(413,'Plan exceeds 3 MB.'); chunks.push(chunk); } body=Buffer.concat(chunks).toString(); }
        if (typeof body==='string' || Buffer.isBuffer(body)) { try {body=JSON.parse(body);} catch {reject(400,'Send valid JSON.');} }
      }
      const result = await service(db, route, req.method, id, body, {
        ifNoneMatch: h['if-none-match'],
        setTag: tag => res.setHeader('ETag', tag),
        recent: h['x-plan-activity'] === 'recent',
      });
      if (result === null) return reply(304);
      reply(200, result);
    } catch(err){
      if (err instanceof Problem) return reply(err.status,{error:err.message});
      console.error('Plan request failed',route,err.name,err.code ?? err.statusCode);
      reply(500,{error:'Could not access private storage. Refresh and try again.'});
    }
  };
}
