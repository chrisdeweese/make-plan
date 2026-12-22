// The plan site. No dependencies: `plan serve`, then open http://localhost:4747
// One site shows every project on the list. It serves the page, reads and writes each project's plan/ folder, and
// tells open pages when a plan changes (including when an agent or the CLI changes a file directly).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPlan, isUserError } from './lib/store.mjs';
import { HOME, listProjects, planDir } from './lib/projects.mjs';

import { createLocal, createDemo } from './lib/local.mjs';
import { reconcile } from './lib/reality.mjs';
import { isVerified } from './public/rules.js';
import { getThreads } from './lib/threads.mjs';
export const DEFAULT_PORT = 4747;
const PUBLIC = path.join(path.dirname(fileURLToPath(import.meta.url)), 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png', '.ico': 'image/x-icon', '.woff2': 'font/woff2',
};

// Changes whenever the site's own files change, so an open page can reload itself onto the new code.
const PUBLIC_FILES = fs.readdirSync(PUBLIC).filter(f=>/\.(js|css|html)$/.test(f)).map((f) => path.join(PUBLIC, f));
const build = () => PUBLIC_FILES.map((f) => { try { return Math.round(fs.statSync(f).mtimeMs); } catch { return 0; } }).join('.');

const inPlan = (ts) => ts.filter((t) => t.scope === 'in');

// What the list of plans shows for one project. A plan that cannot be read still gets a row that says why.
function inspect(project, selected) {
  const base = { id: project.id, path: project.path, name: path.basename(project.path) };
  if (!fs.existsSync(path.join(planDir(project), 'meta.json'))) return { brief: { ...base, missing: true } };
  try {
    const s = openPlan(planDir(project)).load({ activityLimit: selected ? 300 : 0, withErrors: selected });
    const tasks = inPlan(s.workstreams.flatMap((w) => w.tasks));
    const brief = {
      ...base,
      name: s.meta.name || base.name,
      pitch: s.meta.pitch,
      tasks: tasks.length,
      done: tasks.filter(isVerified).length,
      ...((s.meta.proposals??[]).some(q=>!q.resolvedAt)&&{proposals:true}),
      open: s.decisions.filter((q) => !q.answer).length,
      attention: getThreads(s).filter(t=>t.kind!=='decision'&&t.needsOwner&&!t.resolvedAt).length,
      ...(s.meta.archived && {archived:true}), ...(s.meta.running&&{running:true}), ...(s.meta.demo&&{demo:true}),...(s.meta.draft&&{draft:true}),
      approved: s.meta.approval.approved,
    };
    return { brief, project: selected ? { id: project.id, path: project.path, ...s, errors: s.errors.slice(0, 20) } : null };
  } catch (err) {
    if (isUserError(err) || err instanceof SyntaxError || err.code) return { brief: { ...base, error: err.message } };
    throw err;
  }
}

function state(pid) {
  const rows = listProjects().map(p => inspect(p, p.id === pid));
  return { projects: rows.map(r => r.brief), project: rows.find(r => r.project)?.project ?? null, build: build() };
}

const json = (res, code, body) => {
  res.writeHead(code, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
};

function readBody(req,limit=1e6) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (c) => {
      size += c.length;
      if (size <= limit) chunks.push(c);
      else resolve(null); // drain the rest so the caller receives a 413 instead of a reset
    });
    req.on('end', () => { if (size <= limit) resolve(Buffer.concat(chunks).toString('utf8')); });
    req.on('error', reject);
  });
}

export function start({ port = Number(process.env.PORT) || DEFAULT_PORT, host = process.env.HOST || '127.0.0.1', quiet = false } = {}) {
  // set HOST=0.0.0.0 to open the site from a phone on the same network
  const streams = new Set();
  let timer = null;
  function announce() {
    clearTimeout(timer);
    timer = setTimeout(() => { for (const res of streams) res.write('data: change\n\n'); }, 80);
  }

  // One watcher per plan folder, plus the list itself, so a plan made a minute ago shows up without a restart.
  const watchers = new Map();
  function rewatch() {
    let wanted;
    try { wanted = new Set(listProjects().map(planDir).filter(d => fs.existsSync(d))); } catch { return; }
    for (const [dir, w] of watchers) if (!wanted.has(dir)) { w.close(); watchers.delete(dir); }
    for (const dir of wanted) {
      if (watchers.has(dir)) continue;
      try {
        const w = fs.watch(dir, { recursive: true }, announce);
        w.on('error', () => { w.close(); watchers.delete(dir); });
        watchers.set(dir, w);
      } catch {}
    }
  }
  fs.mkdirSync(HOME, { recursive: true });
  const extra = [];
  function watch(dir, callback) {
    try {
      const watcher = fs.watch(dir, callback);
      watcher.on('error', () => watcher.close()); // polling still works
      extra.push(watcher);
    } catch {}
  }

  const server = http.createServer(async (req, res) => {
    let url;
    try { url = new URL(req.url, 'http://localhost'); }
    catch { return json(res, 400, { error: 'Check the address and try again.' }); }
    try {
      // The site is for this machine. A page on another site that points a made-up name at 127.0.0.1 is turned away.
      const name = String(req.headers.host || '').replace(/:\d+$/, '');
      if (host === '127.0.0.1' && !['localhost', '127.0.0.1', '[::1]'].includes(name)) return json(res, 403, { error: 'Open the site at http://localhost.' });

      const pid = url.searchParams.get('p');
      if (url.pathname === '/api/state' && req.method === 'GET') {
        rewatch(); // a plan folder created after the project was listed gets its watcher here
        return json(res, 200, state(pid));
      }

      if (url.pathname === '/api/events' && req.method === 'GET') {
        res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-store', connection: 'keep-alive' });
        res.write('retry: 2000\n\n');
        streams.add(res);
        req.on('close', () => streams.delete(res));
        return;
      }

      if(req.method==='POST' && req.headers.origin && req.headers.origin!=='http://'+req.headers.host)return json(res,403,{error:'Open Plan on this computer.'});
      if (req.method==='GET' && ['/api/export','/api/reconcile'].includes(url.pathname)) {
        const entry=listProjects().find(p=>p.id===pid);
        if(!entry)return json(res,404,{error:'Project not found.'});
        const p=openPlan(planDir(entry)).load({fullActivity:url.pathname==='/api/export'});
        return json(res,200,url.pathname==='/api/export'?p:reconcile(entry.path,p));
      }
      if(req.method==='POST' && url.pathname==='/api/create'){
        if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))return json(res,415,{error:'Send JSON.'});
        try {
          const raw=await readBody(req, 25000000);
          if(raw===null)return json(res,413,{error:'The file is too large.'});
          const data=JSON.parse(raw);
          const created=data.demo===true?createDemo():createLocal(data.import);
          rewatch();announce();return json(res,200,{id:created.id});
        }catch(e){return json(res,400,{error:e.message});}
      }
      if (url.pathname === '/api/op' && req.method === 'POST') {
        // A JSON content type means another website cannot post here without a preflight, which we never grant.
        if (!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type'] || '')) return json(res, 415, { error: 'Send JSON.' });
        let op;
        try {
          const raw = await readBody(req);
          if (raw === null) return json(res, 413, { error: 'This change exceeds 1 MB. Split it into smaller changes.' });
          op = JSON.parse(raw);
        } catch { return json(res, 400, { error: 'Check the JSON and try again.' }); }
        const project = listProjects().find((p) => p.id === pid);
        if (!project) return json(res, 404, { error: 'That plan is not on the list any more.' });
        try {
          const result = openPlan(planDir(project)).apply({...op,actor:'you'});
          return json(res, 200, { result, state: state(pid) });
        } catch (err) {
          if (isUserError(err)) return json(res, err.message.startsWith('This plan changed')?409:400, { error: err.message });
          throw err;
        }
      }

      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: 'Not found.' });
      if (req.method !== 'GET' && req.method !== 'HEAD') return json(res, 405, { error: 'Method not allowed.' });
      const rel = url.pathname === '/' ? '/index.html' : decodeURIComponent(url.pathname);
      const file = path.join(PUBLIC, path.normalize(rel));
      if (!file.startsWith(PUBLIC + path.sep)) return json(res, 403, { error: 'Not allowed.' });
      fs.readFile(file, (err, data) => {
        if (err) return json(res, 404, { error: 'Not found.' });
        res.writeHead(200, { 'content-type': TYPES[path.extname(file)] || 'application/octet-stream', 'cache-control': 'no-cache' });
        res.end(req.method === 'HEAD' ? undefined : data);
      });
    } catch (err) {
      if (err instanceof URIError) return json(res, 400, { error: 'Check the address and try again.' });
      console.error(err);
      json(res, 500, { error: `The plan server hit an error: ${err.message}` });
    }
  });

  server.on('close', () => { clearTimeout(timer); for (const w of [...watchers.values(), ...extra]) w.close(); for (const res of streams) res.end(); });

  return new Promise((resolve, reject) => {
    server.on('error', (err) => {
      reject(err.code === 'EADDRINUSE' ? new Error(`Port ${port} is in use. The plan site may already be running at http://localhost:${port}. To run a second one: plan serve --port ${port + 1}`) : err);
    });
    server.listen(port, host, () => {
      watch(HOME, () => { rewatch(); announce(); });
      watch(PUBLIC, announce);
      rewatch();
      if (!quiet) console.log(`Plan site: http://localhost:${server.address().port}`);
      resolve(server);
    });
  });
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  start().catch((err) => { console.error(err.message); process.exit(1); });
}
