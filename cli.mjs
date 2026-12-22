#!/usr/bin/env node
// How Claude and build agents start a plan, read it and report against it.
// It writes the project's plan/ folder directly, and an open plan site updates on its own.
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { getThreads } from './public/threads.js';
import { readyTasks, isVerified, isStale, executionBlock } from './public/rules.js';
import { openPlan, createPlan, isUserError, STATUSES, CHECK_STATES } from './lib/store.mjs';
import { FOLDER, addProject, removeProject, listProjects, findProjectRoot, planDir } from './lib/projects.mjs';
import { matchesSite, openSite } from './lib/launcher.mjs';
import { DEFAULT_PORT, start } from './server.mjs';

const USAGE = `plan: one comprehensive plan per project

Start
  start [--demo] [--no-open] [--port N]   open this project, creating a plan only if missing. Does not authorize work.
  launch                                  alias for start
  open [--no-open] [--port N]             open an existing plan in the background (0 picks a free port)
  resume                                  read approval, claims, questions, replies, proposals and next tasks
  install codex|claude|both               install the Plan skill for your agent
  install --dir DIR                       install the skill in a custom directory
  demo                                    start with a separate example project
  init [name]                             start an empty plan in this folder and put it on the list
  serve [--port ${DEFAULT_PORT}]                     run the site that shows every plan
  projects                                every project on the list, with its address on the site
  remove [id]                             take a project off the list. Its plan files stay.

Write
  validate                                what is broken in the plan files, and what is thin
  import <file|->                         import a snapshot into a new project, never overwrite
  export                                  print the full snapshot, including activity, as JSON
  op '<json>'                             any change the site can make, as one operation (or - to read it from stdin)

Review (owner)
  answer <decision> <option> [--note text]  answer a decision, or choose other and give the answer in --note
  signoff <milestone>                     sign off after verifying all tasks and exit checks
  approve [--all]                         approve the plan. --all also accepts recommendations and approves workstreams.
  run | pause                             authorize or pause work on an approved plan
  proposals [id]                          list proposals or inspect one in full
  accept <id> | reject <id>               review a proposal
  review                                  what the owner decided, noted and approved
  resolve <plan|WS|TASK> <number> [--reply text]   mark a note handled

Coordinate
  thread list [ref]                       show discussions, optionally filtered by reference
  thread add <ref> <text> [--title text] [--needs-owner] [--session-url URL]
  thread reply <id> <text> | thread ack <id>
  thread resolve <id> | thread reopen <id>        owner actions
  propose <title> '<changes JSON>'        stage a batch of scope changes for review (or - for stdin)
  roadmap '<snapshot JSON>'               propose a draft for owner review (or - for stdin)

Build
  claim <TASK> --agent name [--session-url URL]
  heartbeat <TASK> --agent name | release <TASK> --agent name
  next [--ms M1]                          tasks that are ready to start
  show <TASK|WS>                          one task in full, or one workstream's tasks
  status <TASK> <${STATUSES.join('|')}> [--agent name] [--note text]
  report <TASK> <status> [--agent name] [--note text]   alias for status
  milestone-check <M1> <number> <state> [--note text]
  check <TASK> <number> <${CHECK_STATES.join('|')}> [--agent name] [--note text]
  log <text> [--by name] [--ref ID]       add a line to the activity feed
  note <plan|WS|TASK> <text> [--by name]  leave a note
  ask <text> [--ref TASK]                 put a question for the owner at the top of the site
  answered [number]                       clear one question, or all of them

Project commands work from anywhere inside a project that has a ${FOLDER}/ folder.
From somewhere else, add --project <id>.
`;

const argv = process.argv.slice(2);
const flags = Object.create(null);
const switches = new Set(['--demo', '--no-open', '--all', '--needs-owner', '--help']);
const args = [];
for (let i = 0; i < argv.length; i++) {
  if (switches.has(argv[i])) flags[argv[i].slice(2)] = true;
  else if (argv[i].startsWith('--')) flags[argv[i].slice(2)] = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
  else args.push(argv[i]);
}
const [cmd, a, b, c] = flags.help ? ['help'] : args;
const by = flags.by || flags.agent || (cmd === 'op' ? 'claude' : 'agent');

class Fail extends Error {}
const site = (p, port = process.env.PORT || DEFAULT_PORT) => `http://localhost:${port}/#/p/${p.id}`;

function openBrowser(url) {
  const [command, ...args] = process.platform === 'darwin' ? ['open', url] :
    process.platform === 'win32' ? ['rundll32.exe', 'url.dll,FileProtocolHandler', url] : ['xdg-open', url];
  const child = spawn(command, args, { detached: true, stdio: 'ignore' });
  child.on('error', () => console.error('Open the address above in your browser.'));
  child.unref();
}

function portNumber() {
  const port = Number(flags.port ?? process.env.PORT ?? DEFAULT_PORT);
  if (flags.port === true || !Number.isInteger(port) || port < 0 || port > 65535) throw new Fail('Choose a port from 0 to 65535.');
  return port;
}

async function launch() {
  let port = portNumber();
  let p;
  if (cmd === 'open' && (flags.demo || a)) throw new Fail('Use plan open [--project <id>] [--no-open] [--port N] for an existing plan.');
  if (cmd === 'demo' || flags.demo) {
    const { createDemo } = await import('./lib/local.mjs');
    p = await createDemo();
  } else if (cmd === 'open' || flags.project || process.env.PLAN_PROJECT || findProjectRoot()) {
    p = project();
    if (!fs.existsSync(path.join(planDir(p), 'meta.json'))) throw new Fail('Project not found. Check plan projects.');
  } else {
    const dir = process.cwd();
    createPlan(path.join(dir, FOLDER), args.slice(1).join(' ') || titled(defaultName(dir)));
    p = addProject(dir);
  }
  if (cmd === 'open') {
    let result;
    try { result = await openSite(p, port); }
    catch (err) { throw new Fail(`${err.message} Try plan serve --port 0 in another terminal.`); }
    const url = `http://127.0.0.1:${result.port}/#/p/${encodeURIComponent(p.id)}`;
    console.log(`Plan site: ${url}`);
    if (result.pid) console.error(`Background server PID ${result.pid}. Stop with: kill ${result.pid}`);
    if (!flags['no-open']) openBrowser(url);
    return;
  }
  try {
    const server = await start({ host: '127.0.0.1', port, quiet: true });
    port = server.address().port;
  } catch (err) {
    // Never send the browser to an unrelated service on an occupied port.
    if (err.code !== 'EADDRINUSE' && !/in use/.test(err.message)) throw new Fail(err.message);
    if (!await matchesSite(port, p)) throw new Fail(`Port ${port} is busy. Try plan launch --port 0.`);
  }
  const url = site(p, port);
  console.log(`Plan site: ${url}`);
  if (!flags['no-open']) openBrowser(url);
}

function jsonInput(raw, label) {
  try { return JSON.parse(raw === '-' ? fs.readFileSync(0, 'utf8') : raw); }
  catch { throw new Fail(`Pass ${label} as JSON or use - to read it from stdin.`); }
}

function printThreads(project, ref) {
  const threads = getThreads(project).filter(t => !ref || t.ref === ref);
  if (!threads.length) console.log('No threads.');
  for (const t of threads) {
    const state = t.resolvedAt ? 'resolved' : t.needsOwner ? 'needs owner' : 'open';
    console.log(`${t.id} ${t.ref} [${state}] ${t.title || ''}`);
    if (t.ackBy) console.log(`  Acknowledged by ${t.ackBy}.`);
    if (t.sessionUrl) console.log(`  Session: ${t.sessionUrl}`);
    for (const m of t.messages) console.log(`  ${m.at || ''} [${m.by}] ${m.text}`);
  }
}

function printProposals(meta, id) {
  const proposals = meta.proposals || [];
  if (id) {
    const item = proposals.find(p => p.id === id);
    if (!item) throw new Fail(`There is no proposal ${id}. Try plan proposals.`);
    console.log(JSON.stringify(item, null, 2));
  } else if (!proposals.length) console.log('No proposals.');
  else for (const p of proposals) console.log(`${p.id} [${p.state || 'pending'}] ${p.title}`);
}

// The project a command is about: the one named with --project, or the one this folder is inside.
function project({ register = true } = {}) {
  const named = flags.project || process.env.PLAN_PROJECT;
  if (named) {
    const p = listProjects().find((x) => x.id === named);
    if (!p) throw new Fail(`There is no project ${named} on the list. See: plan projects`);
    return p;
  }
  const root = findProjectRoot();
  if (!root) throw new Fail(`There is no plan here. Run plan init in the project's folder, or add --project <id>.`);
  if (!register) return { path: root };
  return addProject(root); // a plan that arrived with a clone goes on the list the first time it is used
}
const plan = () => openPlan(planDir(project()));
const allTasks = (s) => s.workstreams.flatMap((w) => w.tasks);
const line = (t) => `${t.id.padEnd(8)} ${String(t.milestone).padEnd(3)} ${t.size.padEnd(2)} ${t.title}`;
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function resume() {
  const dir = planDir(project({ register: false }));
  // A normal store load would replay a pending transaction, which is a write.
  if (fs.existsSync(path.join(dir, '.transaction.tmp'))) throw new Fail('Pending plan transaction. Run plan validate before resuming.');
  const s = openPlan(dir).load({ activityLimit: 0, withErrors: true });
  const { meta, workstreams } = s;
  const threads = getThreads(s);
  const questions = threads.filter(t => !t.resolvedAt && t.needsOwner);
  const replies = threads.flatMap(t => t.messages.slice(1).map(m => ({ id: t.id, ref: t.ref, ...m })))
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const proposals = (meta.proposals || []).filter(p => !p.resolvedAt && (!p.state || p.state === 'pending'));
  const claims = allTasks(s).filter(t => t.leaseUntil);
  const ready = readyTasks(s);
  const brief = text => String(text).replace(/\s+/g, ' ').trim().slice(0, 160);
  function section(label, items, format) {
    console.log(`${label}: ${items.length}${items.length > 5 ? ' (showing 5)' : ''}`);
    for (const item of items.slice(0, 5)) console.log(`  ${brief(format(item))}`);
  }
  console.log(`${brief(meta.name)}: ${meta.approval.approved ? 'approved' : 'not approved'}; ${meta.running ? 'work allowed' : 'work not authorized'}`);
  const included = allTasks(s).filter(t => t.scope === 'in');
  console.log(`Verified: ${included.filter(isVerified).length} of ${included.length} tasks`);
  const signed = meta.milestones.filter(m => m.signedAt).at(-1);
  if (signed) console.log(`Signed off: ${signed.id} ${brief(signed.title)}`);
  section('Claims', claims, t => `${t.id} ${t.agent} ${isStale(t) ? 'expired' : 'active until'} ${t.leaseUntil}`);
  section('Questions for owner', questions, t => `${t.id} ${t.ref}: ${t.messages.at(-1)?.text || t.title}`);
  section('Recent replies', replies, m => `${m.id} ${m.ref} [${m.by}] ${m.text}`);
  section('Pending proposals', proposals, p => `${p.id} ${p.title}`);
  section('Ready tasks', ready, line);
  const blocked = executionBlock(s);
  if (proposals.length) console.log(`Review: plan proposals ${proposals[0].id} (owner decides).`);
  if (blocked) console.log(`Next: ${blocked} Wait for owner authorization before building. See plan open.`);
  else if (ready.length) console.log(`Next: plan show ${ready[0].id}, then plan claim ${ready[0].id} --agent <name>.`);
  else console.log('Next: check claims, dependencies and milestone checks with plan review or plan open.');
}

function defaultName(dir) {
  try { const n = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).name; if (n) return n; } catch {}
  return path.basename(dir);
}
const titled = (s) => s.replace(/^@[^/]+\//, '').split(/[-_\s]+/).filter(Boolean).map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');

try {
  switch (cmd) {
    case 'install': {
      if (args.length > 2 || Object.keys(flags).some(key => key !== 'dir'))
        throw new Fail('Use plan install codex|claude|both or plan install --dir DIR.');
      try {
        const { installSkill } = await import('./lib/install.mjs');
        console.log(await installSkill(a, flags.dir));
      } catch (err) { throw new Fail(err.message); }
      break;
    }
    case 'resume':
      resume();
      break;
    case 'open':
    case 'start':
    case 'launch':
    case 'demo':
      await launch();
      break;
    case 'init': {
      const dir = process.cwd();
      const made = createPlan(path.join(dir, FOLDER), args.slice(1).join(' ') || titled(defaultName(dir)));
      const p = addProject(dir);
      console.log(made ? `Started an empty plan in ${FOLDER}/.` : `This folder already has a plan in ${FOLDER}/. It is on the list.`);
      console.log(`Site: ${site(p)}  (plan serve, if it is not running)`);
      break;
    }
    case 'serve': {
      try { await start({ port: portNumber() }); } catch (err) { throw new Fail(err.message); }
      break;
    }
    case 'projects': {
      const projects = listProjects();
      if (!projects.length) console.log('No projects yet. Run plan init in a project folder.');
      for (const p of projects) console.log(`${p.id.padEnd(20)} ${site(p)}  ${p.path}${fs.existsSync(path.join(planDir(p), 'meta.json')) ? '' : '  (folder not found)'}`);
      break;
    }
    case 'remove': {
      const p = removeProject(a || findProjectRoot() || '');
      if (!p) throw new Fail(a ? `There is no project ${a} on the list.` : 'Name the project to take off the list: plan remove <id>');
      console.log(`${p.id} is off the list. Its plan files are still in ${planDir(p)}.`);
      break;
    }
    case 'validate': {
      const { errors, gaps } = plan().validate();
      if (errors.length) console.log(`ERRORS  ${errors.length}\n${errors.map((e) => `  ${e}`).join('\n')}\n`);
      if (gaps.length) console.log(`GAPS  ${gaps.length}\n${gaps.map((e) => `  ${e}`).join('\n')}\n`);
      console.log(errors.length ? `${plural(errors.length, 'error')} to fix before the plan works.` : `No errors.${gaps.length ? ` ${plural(gaps.length, 'gap')} to fill or accept.` : ' No gaps.'}`);
      if (errors.length) process.exitCode = 1;
      break;
    }
    case 'import': {
      if (!a) throw new Fail('Use plan import <file> or plan import - to read a snapshot from stdin.');
      const { createLocal } = await import('./lib/local.mjs');
      try {
        const p = createLocal(jsonInput(a === '-' ? a : fs.readFileSync(a, 'utf8'), 'a plan snapshot'));
        console.log(`Imported ${p.id}. Site: ${site(p)}`);
      } catch (err) { throw new Fail(err.message); }
      break;
    }
    case 'export':
      console.log(JSON.stringify(plan().load({ fullActivity: true }), null, 2));
      break;
    case 'op': {
      const raw = a === '-' ? fs.readFileSync(0, 'utf8') : a;
      let op;
      try { op = JSON.parse(raw); } catch { throw new Fail(`Pass the operation as JSON: plan op '{"op":"task.add","ws":"API","title":"..."}'`); }
      // A decision's "by" names a milestone. Its author is a separate field.
      const result = plan().apply(op?.op === 'decision.add' ? { actor: by, ...op } : { by, ...op });
      console.log(JSON.stringify(result));
      break;
    }
    case 'answer':
      if (!a || !b || (b === 'other' && typeof flags.note !== 'string')) throw new Fail('Use plan answer <decision> <option> [--note text].');
      plan().apply({ op: 'decision.answer', id: a, option: b, text: typeof flags.note === 'string' ? flags.note : '' });
      console.log(`Answered ${a}.`);
      break;
    case 'signoff':
      if (!a) throw new Fail('Name the milestone: plan signoff M1');
      plan().apply({ op: 'milestone.signoff', id: a });
      console.log(`Signed off ${a}.`);
      break;
    case 'approve':
      plan().apply(flags.all ? { op: 'plan.approveAll' } : { op: 'plan.approve', approved: true });
      console.log('Plan approved. Use plan run to authorize work.');
      break;
    case 'run':
    case 'pause':
      plan().apply({ op: cmd === 'run' ? 'plan.start' : 'plan.pause' });
      console.log(cmd === 'run' ? 'Work authorized.' : 'Work paused.');
      break;
    case 'proposals':
      printProposals(plan().load({ activityLimit: 0 }).meta, a);
      break;
    case 'accept':
    case 'reject':
      if (!a) throw new Fail(`Name the proposal: plan ${cmd} <id>`);
      plan().apply({ op: `proposal.${cmd}`, id: a });
      console.log(`Proposal ${a} ${cmd}ed.`);
      break;
    case 'review': {
      const p = project();
      const s = openPlan(planDir(p)).load();
      const ap = s.meta.approval;
      console.log(`${s.meta.name}  ${site(p)}`);
      console.log(`PLAN  ${ap.approved ? `approved ${ap.at}` : 'not approved yet'}`);
      console.log(`BUILD  ${s.meta.running ? 'running' : 'not running'}`);
      if (s.meta.proposals?.length) printProposals(s.meta);
      if (s.meta.threads?.length) printThreads(s);
      const approved = s.workstreams.filter((w) => w.approved).map((w) => w.id);
      console.log(`WORKSTREAMS APPROVED  ${approved.length} of ${s.workstreams.length}${approved.length ? `: ${approved.join(' ')}` : ''}`);

      const answered = s.decisions.filter((q) => q.answer);
      console.log(`\nDECISIONS  ${answered.length} of ${s.decisions.length} answered`);
      for (const q of answered) {
        const { option, text } = q.answer;
        const label = option === 'other' ? 'OWN ANSWER' : q.options.find((o) => o.id === option)?.label ?? option;
        const flag = option === q.rec ? '' : '   << differs from the recommendation';
        console.log(`  ${q.id} ${q.title}: ${label}${flag}${text ? `\n        notes: ${text}` : ''}`);
      }
      const open = s.decisions.filter((q) => !q.answer);
      if (open.length) console.log(`  open: ${open.map((q) => `${q.id}${q.by ? ` (by ${q.by})` : ''}`).join(', ')}`);

      const notes = [];
      const collect = (ref, list = []) => list.forEach((n, i) => { if (!n.resolved) notes.push(`  ${ref} #${i + 1} [${n.by}] ${n.text}`); });
      collect('plan', s.meta.notes);
      for (const w of s.workstreams) { collect(w.id, w.notes); for (const t of w.tasks) collect(t.id, t.notes); }
      console.log(`\nOPEN NOTES  ${notes.length}`);
      notes.forEach((n) => console.log(n));

      const moved = allTasks(s).filter((t) => t.scope !== 'in');
      if (moved.length) { console.log('\nOUT OF THE PLAN'); moved.forEach((t) => console.log(`  ${t.id} ${t.title}: ${t.scope}`)); }

      if (s.meta.attention.length) { console.log(`\nQUESTIONS WAITING ON THE OWNER  ${s.meta.attention.length}`); s.meta.attention.forEach((q, i) => console.log(`  #${i + 1} ${q.ref ? `${q.ref} ` : ''}${q.text}`)); }

      const edits = s.activity.filter((x) => x.by === 'you').slice(0, 60);
      console.log(`\nLATEST EDITS BY THE OWNER  ${edits.length}`);
      edits.forEach((x) => console.log(`  ${String(x.at ?? '').slice(0, 16)} ${String(x.ref).padEnd(8)} ${x.text}`));
      break;
    }
    case 'claim':
    case 'heartbeat':
    case 'release': {
      const agent = flags.agent ?? b;
      if (!a || typeof agent !== 'string' || !agent.trim()) throw new Fail(`Use plan ${cmd} <task> --agent <name>.`);
      const op = { op: `task.${cmd}`, id: a, agent, actor: 'agent' };
      if (cmd === 'claim' && flags['session-url']) op.sessionUrl = flags['session-url'];
      console.log(JSON.stringify(plan().apply(op)));
      break;
    }
    case 'threads':
    case 'thread': {
      if (cmd === 'threads' || !a || a === 'list') {
        printThreads(plan().load({ activityLimit: 0 }), cmd === 'threads' ? a : b);
        break;
      }
      const op = { op: `thread.${a}`, by };
      if (a === 'add') {
        op.ref = b;
        op.text = c;
        if (flags.title) op.title = flags.title;
        if (flags['needs-owner']) op.needsOwner = true;
        if (flags['session-url']) op.sessionUrl = flags['session-url'];
      } else if (['reply', 'ack', 'resolve', 'reopen'].includes(a)) {
        if (a === 'resolve' || a === 'reopen') op.by = 'you';
        op.id = b;
        if (a === 'reply') op.text = c;
      } else throw new Fail('Choose plan thread list, add, reply, ack, resolve or reopen.');
      console.log(JSON.stringify(plan().apply(op)));
      break;
    }
    case 'propose':
    case 'roadmap': {
      const op = cmd === 'propose'
        ? { op: 'proposal.create', title: a, changes: jsonInput(b, 'an array of changes') }
        : { op: 'roadmap.propose', snapshot: jsonInput(a, 'the draft') };
      console.log(JSON.stringify(plan().apply({ ...op, actor: 'agent' })));
      break;
    }
    case 'next': {
      const s = plan().load({ activityLimit: 0, withErrors: true });
      const blocked = executionBlock(s);
      if (blocked) {
        console.log(`No task is ready. ${blocked}${!s.meta.running && s.meta.approval.approved ? ' Only the owner can authorize work with plan run.' : ''}`);
        break;
      }
      const ready = readyTasks(s).filter(t => flags.ms === undefined || t.milestone === flags.ms);
      console.log(ready.length ? ready.map(line).join('\n') : 'No task is ready. Check dependencies, active claims and the milestone.');
      break;
    }
    case 'show': {
      const s = plan().load({ activityLimit: 0 });
      const ws = s.workstreams.find((w) => w.id === a);
      if (ws) {
        console.log(`${ws.id}  ${ws.title}${ws.approved ? '  (approved)' : ''}\n${ws.summary}\n`);
        ws.tasks.forEach((t) => console.log(`${line(t)}  [${t.scope === 'in' ? t.status : t.scope}]`));
        break;
      }
      const t = allTasks(s).find((x) => x.id === a);
      if (!t) throw new Fail(a ? `There is no task or workstream ${a}.` : 'Name a task or a workstream: plan show API-01');
      console.log(`${line(t)}\nstatus ${t.status} · scope ${t.scope}${t.agent ? ` · agent ${t.agent}` : ''}\n\n${t.desc}\n\nDone when:`);
      t.checks.forEach((ch, i) => console.log(`  ${i + 1}. [${ch.state}] ${ch.text}${ch.note ? `\n       ${ch.note}` : ''}`));
      if (t.leaseUntil) console.log(`Claim: ${isStale(t) ? 'expired' : 'active'} until ${t.leaseUntil}`);
      if (t.status === 'done') console.log(isVerified(t) ? 'Verified.' : 'Missing evidence.');
      if (t.deps.length) console.log(`\nNeeds: ${t.deps.join(', ')}`);
      t.notes.forEach((n, i) => console.log(`\nNote #${i + 1} [${n.by}]${n.resolved ? ' (handled)' : ''}: ${n.text}`));
      break;
    }
    case 'report':
    case 'status': {
      if (!a || !b) throw new Fail(`Use plan ${cmd} <task> <status>.`);
      const patch = { status: b };
      if (typeof flags.agent === 'string') patch.agent = flags.agent;
      if (b === 'done' || b === 'planned') patch.agent = null;
      const p = plan();
      p.apply({ op: 'task.update', id: a, patch, by, actor: 'agent', agent: flags.agent || by });
      if (typeof flags.note === 'string') p.apply({ op: 'note.add', ref: a, text: flags.note, by });
      console.log(`${a} is ${b}.`);
      break;
    }
    case 'milestone-check':
    case 'check':
      plan().apply({ op: cmd === 'check' ? 'check.set' : 'milestone.check', id: a, index: Number(b) - 1, state: c,
        note: typeof flags.note === 'string' ? flags.note : '', by, actor: 'agent', agent: flags.agent || by });
      console.log(`${a} check ${b}: ${c}.`);
      break;
    case 'log':
      plan().apply({ op: 'log', text: a, ref: flags.ref, by });
      break;
    case 'note':
      plan().apply({ op: 'note.add', ref: a, text: b, by });
      break;
    case 'ask':
      plan().apply({ op: 'attention.raise', text: a, ref: flags.ref, by });
      console.log('Shown at the top of the site.');
      break;
    case 'answered':
      plan().apply({ op: 'attention.clear', index: a ? Number(a) - 1 : null, by });
      break;
    case 'resolve':
      plan().apply({ op: 'note.resolve', ref: a, index: Number(b) - 1, reply: typeof flags.reply === 'string' ? flags.reply : '', by });
      console.log(`Note ${b} on ${a} marked handled.`);
      break;
    default:
      console.log(USAGE);
      process.exitCode = cmd && cmd !== 'help' && !flags.help ? 1 : 0;
  }
} catch (err) {
  console.error(isUserError(err) || err instanceof Fail ? err.message : err.stack || err.message);
  process.exit(1);
}
