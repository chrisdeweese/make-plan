// A plan's data layer. The site, the CLI and agents all change a plan through apply(), so every change is
// validated and logged. Local plans replace individual files atomically. Hosted plans publish a snapshot.
//
// A plan is a folder of plain files inside a project:
//   meta.json            name, pitch, pillars, milestones, approval, notes for Claude, questions for the owner
//   workstreams/<ID>.json one area of work and its tasks
//   decisions.json       choices that are the owner's to make, each with a recommendation
//   activity.jsonl       one line per change
import fs from 'node:fs';
import path from 'node:path';
import { commitFiles, recoverFiles, recoverLocked, readActivity, withLock, writeJson } from './files.mjs';
import { transact } from './changes.mjs';
import { DEFAULT_CONCURRENCY, LEASE_MS, isVerified, isStale, executionBlock, taskBlock } from '../public/rules.js';

export const STATUSES = ['planned', 'doing', 'review', 'done', 'blocked'];
export const SCOPES = ['in', 'later', 'cut'];
export const SIZES = ['S', 'M', 'L', 'XL'];
export const CHECK_STATES = ['untested', 'pass', 'fail'];
export const DEFAULT_SIZES = {
  S: 'One small change.',
  M: 'One feature or system.',
  L: 'A system with hard edge cases.',
  XL: 'Too big to build as one task. Split it before building.',
};

const WS_ID = /^[A-Z][A-Z0-9]{1,5}$/;

class Fail extends Error {}
const fail = (msg) => { throw new Fail(msg); };
export const isUserError = (err) => err instanceof Fail;

const text = (v, max = 4000) => String(v ?? '').trim().slice(0, max);
const now = () => new Date().toISOString();
const list = (v) => (Array.isArray(v) ? v : []);

// Match repeated text in order. One old result can vouch for only one check.
function cleanChecks(checks, old = []) {
  const results = new Map();
  for (let i = old.length - 1; i >= 0; i--) {
    const c = old[i];
    if (!results.has(c.text)) results.set(c.text, []);
    results.get(c.text).push(c);
  }
  return list(checks).map(c => text(typeof c === 'string' ? c : c?.text, 400)).filter(Boolean)
    .map(t => results.get(t)?.pop() ?? { text: t, state: 'untested' });
}

// A deep chain can exceed the JS call stack. Only materialize a trail when reporting a loop.
function checkLoops(tasks, errors) {
  const done = new Set();
  const active = new Map();
  const stack = [];
  function enter(id) {
    active.set(id, stack.length);
    stack.push({ id, deps: tasks.get(id).deps, next: 0 });
  }
  for (const id of tasks.keys()) {
    if (done.has(id)) continue;
    enter(id);
    while (stack.length) {
      const frame = stack.at(-1);
      if (frame.next === frame.deps.length) {
        stack.pop();
        active.delete(frame.id);
        done.add(frame.id);
        continue;
      }
      const dep = frame.deps[frame.next++];
      if (dep === frame.id || done.has(dep) || !tasks.has(dep)) continue;
      if (!active.has(dep)) enter(dep);
      else {
        const loop = stack.slice(active.get(dep)).map(f => f.id);
        errors.push(`These tasks need each other in a loop: ${[...loop, dep].join(' → ')}.`);
      }
    }
  }
}

function readJson(file, fallback) {
  let raw;
  try { raw = fs.readFileSync(file, 'utf8'); } catch (err) {
    if (err.code === 'ENOENT' && fallback !== undefined) return fallback;
    if (err.code === 'ENOENT') fail(`${path.basename(file)} is missing from the plan.`);
    throw err;
  }
  try { return JSON.parse(raw); } catch (err) { return fail(`${path.basename(file)} is not valid JSON: ${err.message}`); }
}
const record = v => v !== null && typeof v === 'object' && !Array.isArray(v);
function records(value, at) {
  if (value == null) return [];
  if (!Array.isArray(value) || !value.every(record)) fail(`${at} needs a list of objects. Check the plan file.`);
  return value;
}
function metaFields(m) {
  if (!record(m)) fail('meta.json needs a plan object. Check the file.');
  if (m.approval != null && (!record(m.approval) || (m.approval.approved != null && typeof m.approval.approved !== 'boolean')))
    fail('Check approval in meta.json. Use true or false for approved.');
  if (m.archived != null && typeof m.archived !== 'boolean') fail('Check archived in meta.json. Use true or false.');
  records(m.milestones, 'meta.json milestones');
  for (const key of ['threads','capabilities','history','proposals']) records(m[key], 'meta.json '+key);
  if (m.revision != null && (!Number.isSafeInteger(m.revision) || m.revision < 0)) fail('Check the plan revision.');
  if (m.formatVersion!=null && ![1,2].includes(m.formatVersion)) fail('Update Plan before opening this newer file.');
  for(const thread of m.threads??[])records(thread.messages,'Thread messages');
  records(m.notes, 'meta.json notes');
  records(m.attention, 'meta.json attention');
  if (m.pillars != null && (!Array.isArray(m.pillars) || m.pillars.some(p => !record(p) && typeof p !== 'string')))
    fail('meta.json pillars need a list of titles or objects. Check the file.');
  return m;
}
function wsFields(w, id) {
  if (!record(w)) fail(`${id}.json needs a workstream object. Check the file.`);
  if (w.approved != null && typeof w.approved !== 'boolean') fail(`Check approved in ${id}.json. Use true or false.`);
  if (w.highestDeletedTaskNumber != null && (!Number.isSafeInteger(w.highestDeletedTaskNumber) || w.highestDeletedTaskNumber < 0))
    fail(`Check highestDeletedTaskNumber in ${id}.json. Use a whole number.`);
  records(w.notes, `${id}.json notes`);
  for (const t of records(w.tasks, `${id}.json tasks`)) {
    records(t.notes, `${id}.json task notes`);
    for (const key of ['deps', 'checks']) {
      if (t[key] != null && !Array.isArray(t[key])) fail(`${id}.json task ${key} must be a list. Check the file.`);
    }
  }
  return w;
}
function decisionFields(qs) {
  if (!Array.isArray(qs)) fail('decisions.json needs a list of decisions. Check the file.');
  for (const q of records(qs, 'decisions.json')) records(q.options, 'decisions.json options');
  return qs;
}

// Plan files may be written tersely: a task needs only an id and a title, and a check may be a plain string.
// Everything is filled in on read, so the rest of the code sees one shape.
const cleanCheck = (c) => (typeof c === 'string' ? { text: c, state: 'untested' } : { ...c, text: String(c?.text ?? ''), state: CHECK_STATES.includes(c?.state) ? c.state : 'untested' });
function cleanTask(t, firstMilestone) {
  return {
    ...t,
    id: String(t.id ?? ''),
    title: String(t.title ?? ''),
    desc: String(t.desc ?? ''),
    milestone: t.milestone ?? firstMilestone ?? null,
    size: SIZES.includes(t.size) ? t.size : 'M',
    deps: list(t.deps).map(String),
    checks: list(t.checks).map(cleanCheck),
    status: STATUSES.includes(t.status) ? t.status : 'planned',
    scope: SCOPES.includes(t.scope) ? t.scope : 'in',
    agent: t.agent ?? null,
    notes: list(t.notes),
  };
}
function cleanMeta(m) {
  return {
    ...m,
    name: String(m.name ?? ''),
    pitch: String(m.pitch ?? ''),
    pillars: list(m.pillars),
    sizes: { ...DEFAULT_SIZES, ...(m.sizes || {}) },
    draft: m.draft === true,
    running: m.running === true,
    concurrency: Number.isSafeInteger(m.concurrency) && m.concurrency > 0 ? m.concurrency : DEFAULT_CONCURRENCY,
    milestones: list(m.milestones).map(x => {
      const exit = list(x.exit).map(String);
      const exitChecks = exit.map((_, i) => {
        const c = x.exitChecks?.[i];
        return { state: CHECK_STATES.includes(c?.state) ? c.state : 'untested', note: typeof c?.note === 'string' ? c.note : '' };
      });
      return { ...x, id: String(x.id ?? ''), title: String(x.title ?? ''), goal: String(x.goal ?? ''), exit, exitChecks, signedAt: x.signedAt ?? null };
    }),
    approval: m.approval?.approved ? { approved: true, at: m.approval.at || null } : { approved: false, at: null },
    notes: list(m.notes),
    order: list(m.order).map(String),
    attention: list(m.attention),
  };
}
const cleanDecision = (q) => ({
  ...q,
  id: String(q.id ?? ''),
  title: String(q.title ?? ''),
  why: String(q.why ?? ''),
  by: q.by ?? null,
  ws: list(q.ws).map(String),
  options: list(q.options).map((o) => ({ id: String(o.id ?? ''), label: String(o.label ?? ''), detail: String(o.detail ?? '') })),
  rec: q.rec ?? null,
  reason: String(q.reason ?? ''),
  answer: q.answer || null,
});

/** Start an empty plan in a folder. Returns false when one is already there. */
export function createPlan(dir, name) {
  const meta = path.join(dir, 'meta.json');
  if (fs.existsSync(meta)) return false;
  fs.mkdirSync(path.join(dir, 'workstreams'), { recursive: true });
  return withLock(dir, () => {
    // A second init may have reached the lock first.
    if (fs.existsSync(meta)) return false;
    const decisions = path.join(dir, 'decisions.json');
    if (!fs.existsSync(decisions)) writeJson(decisions, []);
    const ignore = path.join(dir, '.gitignore');
    if (!fs.existsSync(ignore)) fs.writeFileSync(ignore, '.lock/\n*.tmp\n');
    writeJson(meta, cleanMeta({ name, draft: true }));
    return true;
  });
}

export function openPlan(dir) {
  const META = path.join(dir, 'meta.json');
  const DECISIONS = path.join(dir, 'decisions.json');
  const ACTIVITY = path.join(dir, 'activity.jsonl');
  const WS = path.join(dir, 'workstreams');
  const wsFile = (id) => path.join(WS, `${id}.json`);
  return makeStore({
    dir,
    recover: () => recoverFiles(dir),
    lock: fn => withLock(dir, () => { recoverLocked(dir); return fn(); }),
    commit: batch => commitFiles(dir, batch),
    readMeta: () => readJson(META),
    readDecisions: () => readJson(DECISIONS, []),
    ids() {
      try { return fs.readdirSync(WS).filter(f => f.endsWith('.json')).map(f => f.slice(0, -5)); }
      catch (err) { if (err.code === 'ENOENT') return []; throw err; }
    },
    readWs: id => readJson(wsFile(id)),
    activity: limit => readActivity(ACTIVITY, limit),
  });
}

// A hosted request edits a private copy. The catalog publishes it only after validation.
// Old activity entries are immutable, so only the array itself needs copying.
export function openSnapshot(input) { return snapshotStore(input,false); }
function snapshotStore(input, staged) {
  if (!record(input) || !record(input.meta) || !Array.isArray(input.workstreams))
    fail('Check the plan metadata and workstreams before importing.');
  const data = structuredClone({ meta: input.meta, workstreams: input.workstreams, decisions: input.decisions ?? [] });
  const streams = new Map();
  for (const w of data.workstreams) {
    if (typeof w?.id !== 'string' || !WS_ID.test(w.id) || streams.has(w.id))
      fail('Check for missing or duplicate workstream IDs.');
    streams.set(w.id, w);
  }
  const activity = records(input.activity, 'Activity').slice();
  return makeStore({
    staged,
    lock: fn => fn(),
    commit(batch) {
      data.meta = batch.meta;
      if(batch.decisions) data.decisions = batch.decisions;
      for(const ws of batch.workstreams)streams.set(ws.id,ws);
      for(const e of batch.entries)activity.unshift(e);
    },
    readMeta: () => data.meta,
    saveMeta: m => { data.meta = m; },
    readDecisions: () => data.decisions,
    saveDecisions: qs => { data.decisions = qs; },
    ids: () => [...streams.keys()],
    readWs: id => streams.get(id),
    saveWs: w => streams.set(w.id, w),
    activity: limit => activity.slice(0, limit),
    append: entry => activity.unshift(entry),
  });
}

function makeStore(io) {
  const readMeta = () => cleanMeta(metaFields(io.readMeta()));
  // An unlisted workstream still counts. A repeated id must not double the task count.
  function order(meta) {
    const remaining = new Set(io.ids().sort());
    return [...meta.order.filter(id => remaining.delete(id)), ...remaining];
  }
  function cleanWs(w, id, meta) {
    return { ...w, id, title: String(w.title ?? id), summary: String(w.summary ?? ''), approved: !!w.approved, notes: list(w.notes), tasks: list(w.tasks).map((t) => cleanTask(t, meta.milestones[0]?.id)) };
  }
  const readWs = (id, meta) => cleanWs(wsFields(io.readWs(id), id), id, meta);
  const readDecisions = () => decisionFields(io.readDecisions()).map(cleanDecision);

  function load({ fullActivity = false, activityLimit = 300, withErrors = false } = {}) {
    const raw = metaFields(io.readMeta());
    const meta = cleanMeta(raw);
    const ids = order(meta);
    const streams = new Map(ids.map(id => [id, wsFields(io.readWs(id), id)]));
    const decisions = decisionFields(io.readDecisions());
    const activity = records(io.activity(fullActivity ? Infinity : activityLimit), 'Activity');
    const data = { meta, workstreams: ids.map(id => cleanWs(streams.get(id), id, meta)), decisions: decisions.map(cleanDecision), activity };
    // Report errors against exactly the same raw data, without another trip to disk.
    if (withErrors) data.errors = validate({
      readMeta: () => raw, ids: () => ids, readWs: id => streams.get(id), readDecisions: () => decisions,
    }).errors;
    return data;
  }

  function log(by, ref, what) {
    io.append({ at: now(), by, ref, text: what });
  }

  function run(o) {
    if (!record(o) || ('patch' in o && !record(o.patch))) fail('Check the operation and its fields. Send a JSON object.');
    const fields = o.patch ?? o;
    for (const key of ['checks', 'deps', 'pillars', 'exit']) {
      if (key in fields && !Array.isArray(fields[key])) fail(`Use a list for ${key}. Send an empty list to clear it.`);
    }
    if (['check.set', 'milestone.check', 'note.resolve', 'note.delete'].includes(o.op) || (o.op === 'attention.clear' && o.index != null)) {
      if (!Number.isSafeInteger(o.index) || o.index < 0) fail('Use a whole number for the index, starting at 0.');
    }
    const by = text(o.actor ?? (o.op === 'decision.add' ? null : o.by), 60) || 'you';
    const meta = readMeta();
    const ids = order(meta);
    const saveMeta = () => io.saveMeta(meta);
    const loadWs = (id) => (ids.includes(id) ? readWs(id, meta) : fail(`There is no workstream ${id}.`));
    const saveWs = io.saveWs;
    const project = () => ({ meta, workstreams: ids.map(loadWs), decisions: readDecisions() });
    const publish = () => {
      if (!meta.milestones.length) fail('Add a milestone before publishing the plan.');
      if (!ids.length) fail('Add a workstream before publishing the plan.');
      const { errors } = validate();
      if (errors.length) fail(errors[0]);
      meta.draft = false;
    };
    const approve = (approved, actor = by) => {
      if (typeof approved !== 'boolean') fail('Choose whether to approve the plan.');
      if (approved) publish();
      else meta.running = false;
      meta.approval = { approved, at: approved ? now() : null };
      saveMeta();
      log(actor, 'plan', approved ? 'plan approved' : 'plan reopened');
      return {};
    };
    const reopen = () => { if (meta.approval.approved || meta.running) approve(false, 'review'); };
    const release = task => {
      task.agent = null;
      delete task.leaseUntil;
      delete task.sessionUrl;
    };
    const requireOwner = task => {
      if (task.leaseUntil && (isStale(task) || task.agent !== (o.agent ?? o.by ?? by)))
        fail(`${task.id} has a lease for ${task.agent}. Claim it after expiry or release it first.`);
    };
    const evidence = state => {
      const note = typeof o.note === 'string' ? text(o.note, 600) : '';
      if (state === 'pass' && !note) fail('Add a note with evidence for a passing check.');
      return note;
    };
    const unsign = id => {
      const m = meta.milestones.find(m => m.id === id);
      if (m?.signedAt) { m.signedAt = null; saveMeta(); }
    };
    // A changed prerequisite also invalidates work built on top of it. Walk
    // downstream iteratively, retaining the actual new result on the root.
    const invalidate = (roots, reset = false) => {
      const all = ids.map(loadWs);
      const children = new Map();
      const affected = new Set(roots);
      for (const w of all) for (const t of w.tasks) for (const dep of t.deps) {
        if (!children.has(dep)) children.set(dep, []);
        children.get(dep).push(t.id);
      }
      for (const id of affected) for (const next of children.get(id) ?? []) affected.add(next);
      for (const w of all) {
        let changed = false;
        for (const t of w.tasks) {
          if (!affected.has(t.id)) continue;
          unsign(t.milestone);
          if (reset || !roots.has(t.id)) {
            if (t.checks.some(c => c.state !== 'untested')) {
              t.checks = cleanChecks(t.checks);
              changed = true;
            }
          }
          if (t.status === 'done' || (t.status === 'doing' && (reset || !roots.has(t.id)))) {
            t.status = 'review';
            release(t);
            t.updated = now();
            changed = true;
            log(by, t.id, 'reopened for verification');
          }
        }
        if (changed) saveWs(w);
      }
    };
    const reopenDecision = q => {
      const roots = new Set();
      for (const id of q.ws.length ? q.ws : ids) {
        const w = loadWs(id);
        for (const t of w.tasks) roots.add(t.id);
        if (w.approved) { w.approved = false; saveWs(w); }
      }
      invalidate(roots, true);
      reopen();
    };
    const acceptRecommendations = () => {
      const decisions = readDecisions();
      const open = decisions.filter(q => !q.answer);
      for (const q of open) {
        if (!q.rec || !q.options.some(option => option.id === q.rec)) fail(`Check the recommended option for ${q.id} before approving.`);
        q.answer = { option: q.rec, text: '', at: now() };
      }
      if (open.length) {
        io.saveDecisions(decisions);
        log(by, 'plan', `accepted the recommended option for ${open.length} open decisions`);
      }
      return { count: open.length };
    };
    const findTask = (id) => {
      const ws = loadWs(String(id).split('-')[0]);
      const task = ws.tasks.find((t) => t.id === id) || fail(`There is no task ${id}.`);
      return { ws, task };
    };
    const everyTask = () => ids.flatMap((id) => readWs(id, meta).tasks);
    const pick = (v, options, name) => (options.includes(v) ? v : fail(`${name} must be one of: ${options.join(', ')}.`));
    const milestone = v => {
      if (meta.draft && !meta.milestones.length && v == null) return null;
      return meta.milestones.length ? pick(v, meta.milestones.map(m => m.id), 'Milestone') : fail('This plan has no milestones yet. Add one first.');
    };
    const cleanDeps = (deps, self) => {
      const out = [...new Set(list(deps).map((d) => text(d, 20).toUpperCase()).filter(Boolean))];
      if (!out.length) return out;
      const known = new Map(everyTask().map((t) => [t.id, t.deps]));
      for (const d of out) {
        if (d === self) fail('A task cannot need itself.');
        if (!known.has(d)) fail(`There is no task ${d}. Check the id.`);
      }
      // A loop of needs would leave every task in it waiting forever.
      if (self) {
        const seen = new Set();
        for (const root of out) {
          const pending = [root];
          while (pending.length) {
            const id = pending.pop();
            if (id === self) fail(`${self} cannot need ${root}: ${root} already needs ${self}, directly or through other tasks.`);
            if (seen.has(id)) continue;
            seen.add(id);
            for (const dep of known.get(id) || []) pending.push(dep);
          }
        }
      }
      return out;
    };
    // Notes hang off the plan, a workstream or a task.
    const noteTarget = (ref) => {
      if (ref === 'plan') return { obj: meta, save: saveMeta };
      if (ids.includes(ref)) { const ws = loadWs(ref); return { obj: ws, save: () => saveWs(ws) }; }
      const { ws, task } = findTask(ref);
      return { obj: task, save: () => saveWs(ws) };
    };

    switch (o.op) {
      case 'plan.publish': {
        publish();
        saveMeta(); log(by, 'plan', 'published for review'); return {};
      }
      case 'plan.start': {
        const reason = executionBlock({ ...project(), errors: validate().errors }, true);
        if (reason) fail(reason);
        if (!meta.running) {
          meta.running = true;
          meta.startedAt ||= now();
          saveMeta(); log(by, 'plan', 'started work');
        }
        return {};
      }
      case 'plan.pause': {
        if (meta.running) { meta.running = false; saveMeta(); log(by, 'plan', 'paused work'); }
        return {};
      }
      case 'plan.update': {
        const previous = JSON.stringify(meta);
        if ('concurrency' in o) {
          if (!Number.isSafeInteger(o.concurrency) || o.concurrency < 1) fail('Use a positive whole number for concurrency.');
          meta.concurrency = o.concurrency;
        }
        if ('name' in o) meta.name = text(o.name, 120) || fail('A plan needs a name.');
        if ('pitch' in o) meta.pitch = text(o.pitch);
        if ('brief' in o) {
          if(!record(o.brief))fail('Check the brief fields.');
          meta.brief=Object.fromEntries(['who','problem','outcome','constraints','excluded'].map(k=>[k,text(o.brief[k])]));
        }
        if ('pillars' in o) meta.pillars = list(o.pillars).map((p) => {
          if (typeof p !== 'string') return { title: text(p?.title, 200), text: text(p?.text) };
          const i = p.indexOf(': ');
          return { title: text(i < 0 ? p : p.slice(0, i), 200), text: i < 0 ? '' : text(p.slice(i + 2)) };
        }).filter(p => p.title);
        if (previous === JSON.stringify(meta)) return {};
        saveMeta(); log(by, 'plan', 'edited the brief'); reopen(); return {};
      }
      case 'plan.archive': {
        if (typeof o.archived !== 'boolean') fail('Choose archive or restore.');
        meta.archived = o.archived;
        if (meta.archived) meta.running = false;
        saveMeta(); log(by, 'plan', o.archived ? 'archived' : 'restored'); return {};
      }
      case 'milestone.add': {
        let n = meta.milestones.length + 1;
        while (meta.milestones.some(m => m.id === 'M' + n)) n++;
        const id = 'M' + n;
        const title = text(o.title, 80) || fail('A milestone needs a title.');
        const exit = list(o.exit).map(x => text(x, 300)).filter(Boolean);
        meta.milestones.push({ id, title, goal: text(o.goal, 300), exit, exitChecks: exit.map(() => ({ state: 'untested', note: '' })), signedAt: null });
        saveMeta(); log(by, id, 'milestone added: ' + title); reopen(); return { id };
      }
      case 'task.claim':
      case 'task.heartbeat':
      case 'task.release': {
        const { ws, task } = findTask(o.id);
        const agent = typeof o.agent === 'string' && text(o.agent);
        if (!agent || agent.length > 60) fail('Name the agent using 1 to 60 characters.');
        if (o.op === 'task.release') {
          if (!task.agent) fail(`${task.id} is not assigned.`);
          if (o.force === true && o.actor === 'agent') fail('Only the owner can force release a task.');
          if (task.agent !== agent && o.force !== true) fail(`${task.id} is assigned to ${task.agent}. Only that agent can release it.`);
          log(by, task.id, `${o.force === true ? 'force released' : 'released'} ${task.agent}`);
          release(task);
          if (task.status === 'doing') task.status = 'planned';
        } else {
          const claim = o.op === 'task.claim';
          if (claim && task.leaseUntil && !isStale(task)) fail(`${task.id} is already claimed by ${task.agent}.`);
          if (!claim && (task.agent !== agent || !task.leaseUntil || isStale(task) || task.status !== 'doing'))
            fail(`${agent} has no active lease for ${task.id}. Claim it first.`);
          const reason = taskBlock(project(), task, claim);
          if (reason) fail(reason);
          if (claim) {
            const url = o.sessionUrl ?? '';
            if (typeof url !== 'string' || url.length > 2048 || url && (!/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url)))
              fail('Use an http or https session URL.');
            release(task);
            if (url) task.sessionUrl = url;
            task.agent = agent;
            task.status = 'doing';
          }
          task.leaseUntil = new Date(Date.now() + LEASE_MS).toISOString();
          log(by, task.id, claim ? `claimed by ${agent}` : `lease renewed by ${agent}`);
        }
        task.updated = now();
        saveWs(ws);
        return { id: task.id, agent: task.agent, leaseUntil: task.leaseUntil ?? null };
      }
      case 'task.update': {
        const { ws, task } = findTask(o.id);
        const p = o.patch || {};
        const changes = [];
        const oldStatus = task.status;
        const oldMilestone = task.milestone;
        let scopeChanged = false;
        let reset = false;
        if ('status' in p || 'agent' in p) requireOwner(task);
        if (task.leaseUntil && 'agent' in p && p.agent !== task.agent && !(p.status && p.status !== 'doing' && !p.agent))
          fail(`Release ${task.id} before changing agents.`);
        const set = (key, value, label) => {
          if (JSON.stringify(task[key]) === JSON.stringify(value)) return;
          if (key !== 'agent' && key !== 'status') scopeChanged = true;
          if (['title', 'desc', 'deps', 'milestone', 'scope'].includes(key)) reset = true;
          changes.push(label || `${key} ${task[key] ?? 'none'} → ${value ?? 'none'}`);
          task[key] = value;
        };
        if ('title' in p) set('title', text(p.title, 120) || fail('A task needs a title.'), 'title edited');
        if ('desc' in p) set('desc', text(p.desc), 'description edited');
        if ('milestone' in p) set('milestone', milestone(p.milestone));
        if ('size' in p) set('size', pick(p.size, SIZES, 'Size'));
        if ('capability' in p) set('capability', text(p.capability, 120));
        if ('status' in p) set('status', pick(p.status, STATUSES, 'Status'));
        if ('scope' in p) { set('scope', pick(p.scope, SCOPES, 'Scope')); delete task.parkedByCapability; }
        if (p.status === 'done' || p.status === 'planned') set('agent', null);
        else if ('agent' in p) set('agent', text(p.agent, 60) || null);
        if ('deps' in p) set('deps', cleanDeps(p.deps, task.id), 'needs edited');
        if ('checks' in p) set('checks', cleanChecks(p.checks, task.checks), 'checks edited');
        if (p.status === 'doing' || p.status === 'done') {
          if (scopeChanged && oldStatus !== p.status) fail('Approve the edited task before starting or completing it.');
          if (!scopeChanged) {
            const reason = taskBlock(project(), task, p.status === 'doing' && oldStatus !== 'doing');
            if (reason) fail(reason);
            if (p.status === 'done' && !isVerified(task)) fail('Pass every check with evidence before marking the task done. Add at least 1 check.');
          }
        }
        if (!changes.length) return { id: task.id };
        task.updated = now();
        if (task.leaseUntil && task.status !== 'doing') release(task);
        if (scopeChanged) {
          ws.approved = false;
          if (task.status === 'doing') { task.status = 'planned'; release(task); }
        }
        saveWs(ws);
        log(by, task.id, changes.join(', '));
        if (scopeChanged || oldStatus === 'done' && task.status !== 'done') {
          unsign(oldMilestone);
          invalidate(new Set([task.id]), reset);
        }
        if (scopeChanged) reopen();
        return { id: task.id };
      }
      case 'task.add': {
        const ws = loadWs(o.ws);
        const last = ws.tasks.reduce((n, t) => Math.max(n, Number(t.id.split('-')[1]) || 0), ws.highestDeletedTaskNumber ?? 0);
        const n = last + 1;
        if (!Number.isSafeInteger(n) || n < 1) fail('Check the task numbers in this workstream before adding a task.');
        const task = {
          id: `${ws.id}-${String(n).padStart(2, '0')}`,
          title: text(o.title, 120) || fail('A task needs a title.'),
          desc: text(o.desc),
          ...(o.capability ? { capability: text(o.capability, 120) } : {}),
          milestone: milestone(o.milestone || meta.milestones[0]?.id),
          size: pick(o.size || 'M', SIZES, 'Size'),
          deps: cleanDeps(o.deps),
          checks: cleanChecks(o.checks),
          status: 'planned', scope: 'in', agent: null, notes: [], updated: now(),
        };
        ws.tasks.push(task);
        ws.approved = false; // new scope has not been approved
        saveWs(ws);
        unsign(task.milestone);
        log(by, task.id, `added: ${task.title}`);
        reopen();
        return { id: task.id };
      }
      case 'task.delete': {
        const { ws, task } = findTask(o.id);
        // Keep the highest retired number even when the workstream becomes empty.
        ws.highestDeletedTaskNumber = Math.max(ws.highestDeletedTaskNumber ?? 0, Number(task.id.split('-')[1]));
        ws.tasks = ws.tasks.filter((t) => t !== task);
        const all = ids.map(id => id === ws.id ? ws : readWs(id, meta));
        const affected = new Set();
        for (const other of all) {
          let touched = other === ws;
          for (const t of other.tasks) if (t.deps.includes(task.id)) {
            t.deps = t.deps.filter(d => d !== task.id);
            affected.add(t.id);
            touched = true;
          }
          if (touched) { other.approved = false; saveWs(other); }
        }
        unsign(task.milestone);
        if (affected.size) invalidate(affected, true);
        log(by, ws.id, `deleted ${task.id}: ${task.title}`);
        reopen();
        return {};
      }
      case 'ws.add': {
        let id = text(o.id).toUpperCase();
        if (!id) {
          const base = text(o.title, 80).toUpperCase().replace(/[^A-Z]/g, '').slice(0, 4).padEnd(2, 'W');
          id = base;
          for (let n = 2; ids.includes(id) || meta.milestones.some(m => m.id === id); n++) {
            id = base.slice(0, 6 - String(n).length) + n;
          }
        }
        if (!WS_ID.test(id)) fail('A workstream id is 2 to 6 capital letters or digits, starting with a letter: API, UI, DATA.');
        if (ids.includes(id)) fail(`There is already a workstream ${id}.`);
        saveWs({ id, title: text(o.title, 80) || fail('A workstream needs a title.'), summary: text(o.summary, 600), approved: false, notes: [], tasks: [] });
        meta.order = [...ids, id];
        saveMeta();
        log(by, id, `workstream added: ${text(o.title, 80)}`);
        reopen();
        return { id };
      }
      case 'ws.update': {
        const ws = loadWs(o.id);
        const p = o.patch || {};
        if ('approved' in p && typeof p.approved !== 'boolean') fail('Choose whether to approve this workstream.');
        const previous = ws.approved;
        const title = 'title' in p ? text(p.title, 80) || fail('A workstream needs a title.') : ws.title;
        const summary = 'summary' in p ? text(p.summary, 600) : ws.summary;
        const edited = title !== ws.title || summary !== ws.summary;
        ws.title = title;
        ws.summary = summary;
        ws.approved = edited ? false : p.approved ?? previous;
        if (!edited && previous === ws.approved) return {};
        saveWs(ws);
        if (edited) {
          for (const task of ws.tasks) unsign(task.milestone);
          log(by, ws.id, 'edited the workstream');
        }
        if (previous !== ws.approved) log(by, ws.id, ws.approved ? 'approved' : 'approval withdrawn');
        if (edited || !ws.approved) reopen();
        return {};
      }
      case 'check.set': {
        const { ws, task } = findTask(o.id);
        const check = task.checks[o.index] || fail(`${task.id} has no check ${o.index + 1}.`);
        requireOwner(task);
        const state = pick(o.state, CHECK_STATES, 'Check state');
        const note = evidence(state) || undefined;
        const revised = check.state !== state || check.note !== note;
        check.state = state;
        check.note = note;
        check.at = now();
        check.by = by;
        saveWs(ws);
        log(by, task.id, `check ${o.index + 1} ${check.state}: ${check.text}`);
        if (task.status === 'done' && (revised || !isVerified(task))) invalidate(new Set([task.id]));
        return {};
      }
      case 'note.add': {
        const body = text(o.text, 4000) || fail('Write the note first.');
        const { obj, save } = noteTarget(o.ref);
        (obj.notes ||= []).push({ at: now(), by, text: body });
        save();
        log(by, o.ref, `note: ${body.slice(0, 140)}`);
        return {};
      }
      case 'note.resolve': {
        const { obj, save } = noteTarget(o.ref);
        const note = obj.notes[o.index] || fail('There is no such note.');
        note.resolved = now();
        if (o.reply) note.reply = text(o.reply, 2000);
        save();
        log(by, o.ref, 'marked a note handled');
        return {};
      }
      case 'note.delete': {
        const { obj, save } = noteTarget(o.ref);
        if (!obj.notes[o.index]) fail('There is no such note.');
        obj.notes.splice(o.index, 1);
        save();
        log(by, o.ref, 'deleted a note');
        return {};
      }
      case 'decision.add': {
        const decisions = readDecisions();
        const n = Math.max(0, ...decisions.map((q) => Number(String(q.id).split('-')[1]) || 0)) + 1;
        const options = records(o.options, 'Decision options').map((x, i) => ({ id: text(x.id, 20) || `o${i + 1}`, label: text(x.label, 120), detail: text(x.detail, 600) })).filter((x) => x.label);
        if (options.length < 2) fail('A decision needs at least 2 options.');
        if (options.some(x => x.id === 'other')) fail('The site adds "other" for custom answers. Choose a different option id.');
        if (new Set(options.map((x) => x.id)).size !== options.length) fail('Each option needs its own id.');
        const q = {
          id: `Q-${String(n).padStart(2, '0')}`,
          title: text(o.title, 120) || fail('A decision needs a title.'),
          why: text(o.why, 1000),
          by: o.by ? milestone(o.by) : meta.milestones[0]?.id ?? null,
          ws: list(o.ws).map((w) => (ids.includes(w) ? w : fail(`There is no workstream ${w}.`))),
          options,
          rec: options.some((x) => x.id === o.rec) ? o.rec : fail('Recommend one of the options: set rec to its id.'),
          reason: text(o.reason, 1000),
          answer: null,
        };
        decisions.push(q);
        io.saveDecisions(decisions);
        log(by, q.id, `decision added: ${q.title}`);
        reopenDecision(q);
        return { id: q.id };
      }
      case 'decision.answer': {
        const decisions = readDecisions();
        const q = decisions.find((x) => x.id === o.id) || fail(`There is no decision ${o.id}.`);
        const option = o.option == null ? null : String(o.option);
        if (option && option !== 'other' && !q.options.some((x) => x.id === option)) fail('Pick one of the listed options.');
        const detail = text(o.text, 2000);
        if (option === 'other' && !detail) fail('Write your answer before choosing other.');
        const answer = option || detail ? { option: option || 'other', text: detail, at: now() } : null;
        if (q.answer?.option === answer?.option && (q.answer?.text ?? '') === detail) return {};
        const changed = !!q.answer || meta.approval.approved;
        q.answer = answer;
        io.saveDecisions(decisions);
        const label = !q.answer ? 'cleared' : q.answer.option === 'other' ? `own answer: ${detail.slice(0, 100)}` : q.options.find((x) => x.id === option).label;
        log(by, q.id, `${q.title}: ${label}`);
        if (changed) reopenDecision(q);
        return {};
      }
      case 'decision.acceptAll': return acceptRecommendations();
      case 'plan.approve': return approve(o.approved);
      case 'plan.approveAll': {
        const pending = ids.map(loadWs).filter(w => !w.approved);
        acceptRecommendations();
        for (const w of pending) {
          w.approved = true;
          saveWs(w);
          log(by, w.id, 'approved');
        }
        return approve(true);
      }
      // Questions for the owner. They show at the top of the site until answered.
      case 'attention.raise': {
        const body = text(o.text, 1000) || fail('Write the question first.');
        meta.attention.push({ at: now(), by, ref: text(o.ref, 20) || null, text: body });
        saveMeta();
        log(by, text(o.ref, 20) || 'plan', `needs you: ${body.slice(0, 140)}`);
        return {};
      }
      case 'attention.clear': {
        if (o.index == null) meta.attention = [];
        else if (meta.attention[o.index]) meta.attention.splice(o.index, 1);
        else fail('There is no such question.');
        saveMeta();
        log(by, 'plan', o.index == null ? 'cleared owner questions' : 'marked a question answered');
        return {};
      }
      case 'milestone.check': {
        const m = meta.milestones.find(x => x.id === o.id) || fail(`There is no milestone ${o.id}.`);
        if (!m.exitChecks[o.index]) fail(`${m.id} has no exit check ${o.index + 1}.`);
        const state = pick(o.state, CHECK_STATES, 'Check state');
        const note = evidence(state);
        if (m.exitChecks[o.index].state !== state || m.exitChecks[o.index].note !== note) m.signedAt = null;
        m.exitChecks[o.index] = { state, note };
        saveMeta(); log(by, m.id, `exit check ${o.index + 1} ${state}: ${m.exit[o.index]}`); return {};
      }
      case 'milestone.signoff': {
        const m = meta.milestones.find(x => x.id === o.id) || fail(`There is no milestone ${o.id}.`);
        const data = project();
        const reason = executionBlock(data, true);
        if (reason) fail(reason);
        const tasks = data.workstreams.flatMap(w => w.tasks).filter(t => t.milestone === m.id && t.scope === 'in');
        if (!tasks.length || !tasks.every(isVerified)) fail(`Verify every in-scope task in ${m.id} before signing off.`);
        if (!m.exit.length || !m.exitChecks.every(c => c.state === 'pass' && c.note.trim()))
          fail('Pass every exit check with evidence before signing off. Add at least 1 exit check.');
        m.signedAt = now();
        saveMeta(); log(by, m.id, 'signed off'); return { signedAt: m.signedAt };
      }
      case 'milestone.update': {
        const m = meta.milestones.find((x) => x.id === o.id) || fail(`There is no milestone ${o.id}.`);
        const previous = JSON.stringify(m);
        const p = o.patch || {};
        if ('title' in p) m.title = text(p.title, 80) || fail('A milestone needs a title.');
        if ('goal' in p) m.goal = text(p.goal, 300) || fail('A milestone needs a goal.');
        if ('exit' in p) {
          const old = m.exit.map((text, i) => ({ text, ...m.exitChecks[i] }));
          m.exit = p.exit.map(e => text(e, 300)).filter(Boolean);
          m.exitChecks = cleanChecks(m.exit, old).map(({ state, note = '' }) => ({ state, note }));
        }
        if (JSON.stringify(m) === previous) return {};
        m.signedAt = null;
        saveMeta();
        log(by, 'plan', `${m.id} edited`);
        reopen();
        return {};
      }
      case 'log': {
        log(by, text(o.ref, 20) || 'plan', text(o.text, 600) || fail('Write the log line first.'));
        return {};
      }
      default:
        return fail(`Unknown operation: ${o.op}`);
    }
  }

  // Reads the files as they were written, before anything is filled in, and says what is broken (errors) and
  // what is thin (gaps). Errors stop a plan from working. Gaps are where a comprehensive plan would say more.
  function validate(source = io) {
    const errors = [];
    const gaps = [];
    let meta;
    try { meta = metaFields(source.readMeta()); } catch (err) { if (!isUserError(err)) throw err; return { errors: [err.message], gaps }; }
    if (!text(meta.name)) errors.push('meta.json: the plan needs a name.');
    for (const flag of ['running', 'draft']) if (meta[flag] != null && typeof meta[flag] !== 'boolean')
      errors.push(`meta.json: use true or false for ${flag}.`);
    if (meta.concurrency != null && (!Number.isSafeInteger(meta.concurrency) || meta.concurrency < 1))
      errors.push('meta.json: use a positive whole number for concurrency.');
    if (meta.draft === true && meta.approval?.approved) errors.push('meta.json: a draft cannot already be approved.');
    if (meta.running === true && (!meta.approval?.approved || meta.archived)) errors.push('meta.json: only an approved, active plan can run.');
    if (!text(meta.pitch)) gaps.push('meta.json: no pitch. Say what is being built, and for whom, in 1 or 2 sentences.');
    if (!list(meta.pillars).length) gaps.push('meta.json: no pillars. List the 3 to 5 things this project must get right.');

    const milestones = list(meta.milestones);
    const msIndex = new Map();
    if (!milestones.length) (meta.draft === true ? gaps : errors).push('meta.json: no milestones. Add 1 before publishing.');
    milestones.forEach((m, i) => {
      if (!text(m.id)) return errors.push(`meta.json: milestone ${i + 1} has no id.`);
      if (msIndex.has(m.id)) errors.push(`meta.json: 2 milestones are called ${m.id}.`);
      msIndex.set(m.id, i);
      if (!text(m.title)) errors.push(`${m.id}: the milestone needs a title.`);
      if (!text(m.goal)) gaps.push(`${m.id}: no goal.`);
      if (!list(m.exit).length) gaps.push(`${m.id}: no exit list. Say what the owner can check when this milestone is done.`);
      if (m.exit != null && (!Array.isArray(m.exit) || m.exit.some(e => typeof e !== 'string' || !e.trim())))
        errors.push(`${m.id}: use a list of nonempty exit criteria.`);
      if (m.exitChecks != null && (!Array.isArray(m.exitChecks) || m.exitChecks.length !== list(m.exit).length ||
        m.exitChecks.some(c => !CHECK_STATES.includes(c?.state) || c.note != null && typeof c.note !== 'string')))
        errors.push(`${m.id}: each exit criterion needs a matching check.`);
      if (m.signedAt != null && (!Number.isFinite(Date.parse(m.signedAt)) || !list(m.exitChecks).length ||
        !list(m.exitChecks).every(c => c?.state === 'pass' && text(c.note)))) errors.push(`${m.id}: signoff needs a date and passing exit checks with evidence.`);
    });

    const files = source.ids().slice().sort();
    const fileIds = new Set(files);
    if (meta.order != null && (!Array.isArray(meta.order) || new Set(meta.order).size !== meta.order.length))
      errors.push('meta.json: order must list each workstream at most once.');
    for (const id of list(meta.order)) if (!fileIds.has(id)) errors.push(`meta.json: order lists ${id}, but workstreams/${id}.json does not exist.`);
    if (!files.length) (meta.draft === true ? gaps : errors).push('No workstreams yet. Add workstreams/<ID>.json.');

    const tasks = new Map();
    const wsIds = new Set();
    for (const id of files) {
      const at = `workstreams/${id}.json`;
      let w;
      try { w = wsFields(source.readWs(id), id); } catch (err) { if (!isUserError(err)) throw err; errors.push(err.message); continue; }
      wsIds.add(id);
      if (!WS_ID.test(id)) errors.push(`${at}: a workstream id is 2 to 6 capital letters or digits, starting with a letter.`);
      if (w.id !== id) errors.push(`${at}: the id inside is ${JSON.stringify(w.id)}. It must match the file name, ${id}.`);
      if (!text(w.title)) errors.push(`${at}: the workstream needs a title.`);
      if (meta.running === true && !w.approved) errors.push(`${id}: approve the workstream before starting.`);
      if (!text(w.summary)) gaps.push(`${id}: no summary.`);
      if (!list(w.tasks).length) gaps.push(`${id}: no tasks.`);
      for (const t of list(w.tasks)) {
        const tid = String(t.id ?? '');
        if (!tid.startsWith(`${id}-`) || !/^\d+$/.test(tid.slice(id.length + 1))) { errors.push(`${at}: task id ${JSON.stringify(t.id)} must look like ${id}-01.`); continue; }
        if (tasks.has(tid)) { errors.push(`${at}: 2 tasks are called ${tid}.`); continue; }
        tasks.set(tid, { ...t, deps: list(t.deps).map(String) });
        if (!text(t.title)) errors.push(`${tid}: the task needs a title.`);
        if (t.milestone == null && milestones.length) gaps.push(`${tid}: no milestone, so it lands in ${milestones[0].id}.`);
        else if (t.milestone != null && !msIndex.has(t.milestone)) errors.push(`${tid}: there is no milestone ${t.milestone}.`);
        if (t.size != null && !SIZES.includes(t.size)) errors.push(`${tid}: size must be one of ${SIZES.join(', ')}.`);
        if (t.status != null && !STATUSES.includes(t.status)) errors.push(`${tid}: status must be one of ${STATUSES.join(', ')}.`);
        if (t.scope != null && !SCOPES.includes(t.scope)) errors.push(`${tid}: scope must be one of ${SCOPES.join(', ')}.`);
        for (const c of list(t.checks)) {
          if (!text(typeof c === 'string' ? c : c?.text)) errors.push(`${tid}: a check has no text.`);
          if (c?.state != null && !CHECK_STATES.includes(c.state)) errors.push(`${tid}: check state must be one of ${CHECK_STATES.join(', ')}.`);
        }
        if (t.leaseUntil != null && (!Number.isFinite(Date.parse(t.leaseUntil)) || !text(t.agent) || t.status !== 'doing'))
          errors.push(`${tid}: a lease needs an expiry date, agent and doing status.`);
        if (t.status === 'done' && !isVerified(t)) gaps.push(`${tid}: done but not verified. Pass every check with evidence.`);
        if (!text(t.desc)) gaps.push(`${tid}: no description.`);
        if (!list(t.checks).length) gaps.push(`${tid}: no checks. Say what proves it is done.`);
        if (t.size === 'XL' && (t.scope ?? 'in') === 'in') gaps.push(`${tid}: size XL. Split it into smaller tasks before building.`);
      }
    }

    const msOf = (t) => msIndex.get(t.milestone ?? milestones[0]?.id) ?? 0;
    for (const [tid, t] of tasks) {
      for (const d of t.deps) {
        if (d === tid) errors.push(`${tid}: a task cannot need itself.`);
        else if (!tasks.has(d)) errors.push(`${tid}: needs ${d}, which does not exist.`);
        else if ((t.scope ?? 'in') === 'in' && (tasks.get(d).scope ?? 'in') !== 'in') errors.push(`${tid}: needs ${d}, which is not in the plan (scope ${tasks.get(d).scope}).`);
        else if (msOf(tasks.get(d)) > msOf(t)) errors.push(`${tid}: is in ${t.milestone ?? milestones[0]?.id} but needs ${d}, which is in the later milestone ${tasks.get(d).milestone}.`);
      }
    }
    checkLoops(tasks, errors);
    const used = new Set();
    for (const task of tasks.values()) used.add(task.milestone ?? milestones[0]?.id);
    for (const m of milestones) {
      if (m.id && !used.has(m.id)) gaps.push(`${m.id}: no tasks.`);
      if (m.signedAt) {
        const work = [...tasks.values()].filter(t => (t.milestone ?? milestones[0]?.id) === m.id && (t.scope ?? 'in') === 'in');
        if (!work.length || !work.every(isVerified)) errors.push(`${m.id}: signoff needs verified tasks.`);
      }
    }

    let decisions = [];
    try { decisions = decisionFields(source.readDecisions()); } catch (err) { if (!isUserError(err)) throw err; errors.push(err.message); }
    const seen = new Set();
    decisions.forEach((q, i) => {
      const id = text(q.id) || `decision ${i + 1}`;
      if (!text(q.id)) errors.push(`decisions.json: decision ${i + 1} has no id.`);
      if (seen.has(q.id)) errors.push(`decisions.json: 2 decisions are called ${q.id}.`);
      seen.add(q.id);
      if (!text(q.title)) errors.push(`${id}: the decision needs a title.`);
      if (meta.running === true && !q.answer) errors.push(`${id}: answer the decision before starting.`);
      const options = list(q.options);
      if (options.length < 2) errors.push(`${id}: a decision needs at least 2 options.`);
      if (new Set(options.map((o) => o.id)).size !== options.length || options.some((o) => !text(o.id))) errors.push(`${id}: each option needs its own id.`);
      if (options.some((o) => o.id === 'other')) errors.push(`${id}: do not call an option "other". The site adds that choice itself.`);
      if (!options.some((o) => o.id === q.rec)) errors.push(`${id}: rec must be the id of the recommended option.`);
      if (q.by != null && !msIndex.has(q.by)) errors.push(`${id}: there is no milestone ${q.by}.`);
      for (const w of list(q.ws)) if (!wsIds.has(w)) errors.push(`${id}: there is no workstream ${w}.`);
      if (q.answer && q.answer.option !== 'other' && !options.some((o) => o.id === q.answer.option)) errors.push(`${id}: the answer picks an option that is not listed.`);
      if (!text(q.why)) gaps.push(`${id}: no "why". Say what this choice changes.`);
      if (!text(q.reason)) gaps.push(`${id}: no reason for the recommendation.`);
      if (options.some((o) => !text(o.label))) errors.push(`${id}: an option has no label.`);
      if (q.by == null && milestones.length) gaps.push(`${id}: no milestone it is needed by.`);
    });

    return { errors, gaps };
  }

  if (io.staged) return { run, load, validate: () => validate() };
  function apply(op) {
    return io.lock(() => {
      const source=load({activityLimit:0});
      const {project,result,preview}=transact(source,op,{stage:data=>snapshotStore(data,true),fail,now});
      if(preview)return result;
      project.meta.formatVersion=2;
      const old=new Map(source.workstreams.map(w=>[w.id,JSON.stringify(w)]));
      const workstreams=project.workstreams.filter(w=>old.get(w.id)!==JSON.stringify(w));
      const decisions=JSON.stringify(source.decisions)===JSON.stringify(project.decisions)?undefined:project.decisions;
      io.commit({meta:project.meta,decisions,workstreams,entries:project.activity.slice().reverse()});
      return result;
    });
  }
  return { dir: io.dir, load: options=>{io.recover?.();return load(options);}, validate: () => {io.recover?.();return validate();}, apply };
}
