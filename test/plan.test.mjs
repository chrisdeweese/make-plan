// The data layer, the CLI and the server, against copies of the example plan in a temporary folder.
// PLAN_HOME points the project list at that folder too, so the real list is never touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { execFile, execFileSync, spawnSync } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-test-')));
process.env.PLAN_HOME = path.join(TMP, 'home');
test.after(() => fs.rmSync(TMP, { recursive: true, force: true }));

const { openPlan, openSnapshot, createPlan, isUserError } = await import('../lib/store.mjs');
const { addProject, listProjects, removeProject, findProjectRoot } = await import('../lib/projects.mjs');
const { start } = await import('../server.mjs');

let n = 0;
/** A fresh project folder holding a copy of the example plan. */
function project(name = `proj-${++n}`) {
  const dir = path.join(TMP, name);
  fs.cpSync(path.join(ROOT, 'example'), dir, { recursive: true });
  return dir;
}
const example = () => openPlan(path.join(project(), 'plan'));
const task = (plan, id) => plan.load().workstreams.flatMap((w) => w.tasks).find((t) => t.id === id);
const rejects = (fn, pattern) => assert.throws(fn, (err) => isUserError(err) && pattern.test(err.message));
const edit = (file, change) => { const v = JSON.parse(fs.readFileSync(file, 'utf8')); change(v); fs.writeFileSync(file, JSON.stringify(v)); };

test('the example plan has no errors and no gaps', () => {
  assert.deepEqual(example().validate(), { errors: [], gaps: [] });
});

test('a tersely written plan is filled in on read', () => {
  const s = example().load();
  assert.deepEqual(s.workstreams.map((w) => w.id), ['DATA', 'UI', 'OFF', 'SYNC']);
  const t = s.workstreams[0].tasks[0];
  assert.equal(t.status, 'planned');
  assert.equal(t.scope, 'in');
  assert.deepEqual(t.deps, []);
  assert.deepEqual(t.checks[0], { text: 'Items survive a page reload and a browser restart.', state: 'untested' });
  assert.equal(s.meta.approval.approved, false);
  assert.equal(s.meta.sizes.XL.includes('Split'), true);
  assert.equal(s.decisions.length, 3);
  assert.equal(s.decisions[0].answer, null);
});

test('local history reads complete UTF-8 lines across blocks, while transfer reads the full log', () => {
  const plan = example();
  const file = path.join(plan.dir, 'activity.jsonl');
  const entries = Array.from({ length: 750 }, (_, i) => ({
    by: 'agent', text: i === 717 ? '계획🌱'.repeat(24000) : `row ${i}`,
  }));
  for (const ending of ['', '\n', '\r\n\n']) {
    fs.writeFileSync(file, entries.map(e => JSON.stringify(e)).join('\r\n \n') + ending);
    assert.deepEqual(plan.load().activity, entries.slice(-300).reverse());
    assert.deepEqual(plan.load({ fullActivity: true }).activity, entries.slice().reverse());
    plan.apply({ op: 'log', text: 'Another entry' });
    assert.deepEqual(plan.load({ activityLimit: 2 }).activity.map(a => a.text), ['Another entry', 'row 749']);
  }
  fs.writeFileSync(file, 'broken\n' + entries.map(e => JSON.stringify(e)).join('\n'));
  assert.equal(plan.load().activity.length, 300);
  assert.throws(() => plan.load({ fullActivity: true }), SyntaxError);
  fs.writeFileSync(file, 'broken');
  assert.deepEqual(plan.load({ activityLimit: 0 }).activity, []);
});

test('an unreadable record is reported by file, and repeated order entries do not duplicate tasks', () => {
  const plan = example();
  edit(path.join(plan.dir, 'meta.json'), m => m.order.push('UI'));
  const data = plan.load({ withErrors: true });
  assert.equal(data.workstreams.length, 4);
  assert.deepEqual(data.errors, plan.validate().errors);
  assert.match(data.errors.join('\n'), /at most once/);
  edit(path.join(plan.dir, 'workstreams/UI.json'), w => w.tasks.push(null));
  edit(path.join(plan.dir, 'decisions.json'), qs => qs[0].options.push(null));
  const { errors } = plan.validate();
  assert.match(errors.join('\n'), /UI.json tasks/);
  assert.match(errors.join('\n'), /decisions.json options/);
  rejects(() => plan.load(), /UI.json tasks/);
});

test('a new plan starts empty, loads, and says what it lacks', () => {
  const dir = path.join(TMP, 'fresh', 'plan');
  assert.equal(createPlan(dir, 'Fresh'), true);
  assert.equal(createPlan(dir, 'Again'), false);
  const plan = openPlan(dir);
  const s = plan.load();
  assert.equal(s.meta.name, 'Fresh');
  assert.deepEqual(s.workstreams, []);
  assert.equal(s.meta.draft, true);
  assert.deepEqual(plan.validate().errors, []);
  assert.ok(plan.validate().gaps.some(e => /no milestones/.test(e)));
  rejects(() => plan.apply({ op: 'task.add', ws: 'API', title: 'x' }), /no workstream API/);
  plan.apply({ op: 'ws.add', id: 'api', title: 'API' });
  plan.apply({ op: 'task.add', ws: 'API', title: 'x' });
  assert.equal(task(plan, 'API-01').milestone, null);
  rejects(() => plan.apply({ op: 'plan.approveAll' }), /milestone/);
  plan.apply({ op: 'milestone.add', title: 'First' });
  plan.apply({ op: 'plan.approveAll' });
  assert.equal(plan.load().meta.draft, false);
  assert.equal(task(plan, 'API-01').milestone, 'M1');
});

test('initializing a partial folder preserves decisions and ignore rules', () => {
  const dir = path.join(TMP, 'partial');
  fs.mkdirSync(dir);
  const decisions = JSON.stringify(example().load().decisions);
  fs.writeFileSync(path.join(dir, 'decisions.json'), decisions);
  fs.writeFileSync(path.join(dir, '.gitignore'), 'private/\n');
  assert.equal(createPlan(dir, 'New'), true);
  assert.equal(fs.readFileSync(path.join(dir, 'decisions.json'), 'utf8'), decisions);
  assert.equal(fs.readFileSync(path.join(dir, '.gitignore'), 'utf8'), 'private/\n');
});

test('a workstream file that is not in the order still shows, after the listed ones', () => {
  const dir = project();
  fs.writeFileSync(path.join(dir, 'plan', 'workstreams', 'ADM.json'), JSON.stringify({ id: 'ADM', title: 'Admin', tasks: [{ id: 'ADM-01', title: 'Roles' }] }));
  const s = openPlan(path.join(dir, 'plan')).load();
  assert.deepEqual(s.workstreams.map((w) => w.id), ['DATA', 'UI', 'OFF', 'SYNC', 'ADM']);
  assert.equal(s.workstreams[4].tasks[0].milestone, 'M1');
});

test('tasks: add, edit, check, and delete with its needs cleaned up', () => {
  const plan = example();
  const { id } = plan.apply({ op: 'task.add', ws: 'UI', title: 'Search', milestone: 'M2', deps: ['ui-01'], checks: ['Typing 3 letters filters the list.'] });
  assert.equal(id, 'UI-05');
  assert.deepEqual(task(plan, 'UI-05').deps, ['UI-01']);

  plan.apply({ op: 'task.update', id: 'UI-05', patch: { size: 'S', deps: [] } });
  plan.apply({ op: 'plan.approveAll' });
  plan.apply({ op: 'plan.start' });
  plan.apply({ op: 'task.update', id: 'UI-05', patch: { status: 'doing', agent: 'ui' }, by: 'ui' });
  assert.equal(task(plan, 'UI-05').status, 'doing');
  assert.equal(task(plan, 'UI-05').agent, 'ui');
  rejects(() => plan.apply({ op: 'task.update', id: 'UI-05', patch: { status: 'finished' } }), /Status must be one of/);
  rejects(() => plan.apply({ op: 'task.update', id: 'UI-05', patch: { milestone: 'M9' } }), /Milestone must be one of/);
  rejects(() => plan.apply({ op: 'task.update', id: 'UI-99', patch: {} }), /no task UI-99/);

  plan.apply({ op: 'check.set', id: 'UI-05', index: 0, state: 'pass', note: 'ran the filter test', by: 'ui' });
  assert.equal(task(plan, 'UI-05').checks[0].state, 'pass');
  rejects(() => plan.apply({ op: 'check.set', id: 'UI-05', index: 4, state: 'pass' }), /no check 5/);
  // Editing the list of checks keeps the result of a check whose text did not change.
  plan.apply({ op: 'task.update', id: 'UI-05', patch: { checks: ['Typing 3 letters filters the list.', 'Clearing the box shows everything.'] } });
  assert.deepEqual(task(plan, 'UI-05').checks.map((c) => c.state), ['pass', 'untested']);

  plan.apply({ op: 'task.delete', id: 'DATA-01' });
  assert.equal(task(plan, 'DATA-01'), undefined);
  assert.deepEqual(task(plan, 'DATA-02').deps, []);
  assert.deepEqual(task(plan, 'UI-02').deps, []);
  assert.deepEqual(task(plan, 'SYNC-02').deps, ['SYNC-01']);

  const feed = plan.load().activity.map((a) => `${a.by} ${a.ref} ${a.text}`);
  assert.ok(feed.some((l) => l.startsWith('ui UI-05 check 1 pass')));
  assert.ok(feed.some((l) => l.startsWith('you DATA deleted DATA-01')));
});

test('a task cannot need itself, a missing task, or a task that already needs it', () => {
  const plan = example();
  rejects(() => plan.apply({ op: 'task.update', id: 'DATA-01', patch: { deps: ['DATA-01'] } }), /cannot need itself/);
  rejects(() => plan.apply({ op: 'task.update', id: 'DATA-01', patch: { deps: ['NOPE-01'] } }), /no task NOPE-01/);
  rejects(() => plan.apply({ op: 'task.update', id: 'DATA-01', patch: { deps: ['UI-04'] } }), /DATA-01 cannot need UI-04/);
});

test('deleting the last tasks never gives their ids to later work, even after a restart', () => {
  const plan = example();
  for (const id of ['UI-04', 'UI-03']) plan.apply({ op: 'task.delete', id });
  assert.equal(openPlan(plan.dir).apply({ op: 'task.add', ws: 'UI', title: 'Search' }).id, 'UI-05');
  assert.deepEqual(plan.validate().errors, []);
});

test('deleting a task reads every affected file before removing the task', () => {
  const plan = example();
  const file = path.join(plan.dir, 'workstreams', 'DATA.json');
  const before = fs.readFileSync(file, 'utf8');
  fs.writeFileSync(path.join(plan.dir, 'workstreams', 'SYNC.json'), '{');
  rejects(() => plan.apply({ op: 'task.delete', id: 'DATA-01' }), /SYNC.json/);
  assert.equal(fs.readFileSync(file, 'utf8'), before);
});

test('editing repeated checks preserves each result only once, in order', () => {
  const plan = example();
  const { id } = plan.apply({ op: 'task.add', ws: 'UI', title: 'Retry', checks: ['Same', 'Other', 'Same'] });
  plan.apply({ op: 'check.set', id, index: 0, state: 'pass', note: 'First run' });
  plan.apply({ op: 'check.set', id, index: 2, state: 'fail', note: 'Second run' });
  plan.apply({ op: 'task.update', id, patch: { checks: ['Same', 'Same', 'Same', 'Other'] } });
  assert.deepEqual(task(plan, id).checks.map(c => [c.state, c.note]), [
    ['pass', 'First run'], ['fail', 'Second run'], ['untested', undefined], ['untested', undefined],
  ]);
});

test('long dependency chains validate and reject closing the loop without a stack overflow', () => {
  const plan = example();
  const tasks = Array.from({ length: 7000 }, (_, i) => ({
    id: `LOAD-${i + 1}`, title: 'Work', milestone: 'M1', desc: 'Test', checks: ['Pass'],
    deps: i === 6999 ? [] : [`LOAD-${i + 2}`],
  }));
  const file = path.join(plan.dir, 'workstreams', 'LOAD.json');
  fs.writeFileSync(file, JSON.stringify({ id: 'LOAD', title: 'Load', tasks }));
  assert.deepEqual(plan.validate().errors, []);
  rejects(() => plan.apply({ op: 'task.update', id: 'LOAD-7000', patch: { deps: ['LOAD-1'] } }), /already needs/);
  edit(file, (w) => { w.tasks.at(-1).deps.push('LOAD-6999'); });
  assert.match(plan.validate().errors.join('\n'), /loop: LOAD-6999 → LOAD-7000 → LOAD-6999/);
});

test('decisions: answer, own answer, clear, accept the rest, add one', () => {
  const plan = example();
  const q = (id) => plan.load().decisions.find((x) => x.id === id);
  plan.apply({ op: 'decision.answer', id: 'Q-01', option: 'native', text: 'iPhone first' });
  assert.equal(q('Q-01').answer.option, 'native');
  rejects(() => plan.apply({ op: 'decision.answer', id: 'Q-01', option: 'flutter' }), /listed options/);
  plan.apply({ op: 'decision.answer', id: 'Q-02', option: null, text: 'Ask my brother' });
  assert.equal(q('Q-02').answer.option, 'other');
  plan.apply({ op: 'decision.answer', id: 'Q-02', option: null, text: '' });
  assert.equal(q('Q-02').answer, null);
  assert.deepEqual(plan.apply({ op: 'decision.acceptAll' }), { count: 2 });
  assert.equal(q('Q-01').answer.option, 'native'); // an answer already given is kept
  assert.equal(q('Q-03').answer.option, 'field');

  const added = plan.apply({ op: 'decision.add', title: 'Units', why: 'It changes the item form.', by: 'M1', ws: ['DATA'], options: [{ id: 'metric', label: 'Metric' }, { id: 'both', label: 'Both' }], rec: 'metric', reason: 'Simpler.' });
  assert.equal(added.id, 'Q-04');
  rejects(() => plan.apply({ op: 'decision.add', title: 'x', options: [{ label: 'a' }], rec: 'o1' }), /at least 2 options/);
  rejects(() => plan.apply({ op: 'decision.add', title: 'x', options: [{ label: 'a' }, { label: 'b' }], rec: 'zzz' }), /Recommend one/);
  assert.deepEqual(plan.validate().errors, []);
});

test('notes, approval and questions for the owner', () => {
  const plan = example();
  plan.apply({ op: 'note.add', ref: 'plan', text: 'Keep it small' });
  plan.apply({ op: 'note.add', ref: 'UI', text: 'No search' });
  plan.apply({ op: 'note.add', ref: 'UI-01', text: 'Group by shelf', by: 'you' });
  plan.apply({ op: 'note.resolve', ref: 'UI-01', index: 0, reply: 'Done.' });
  let s = plan.load();
  assert.equal(s.meta.notes[0].text, 'Keep it small');
  assert.equal(s.workstreams[1].notes[0].text, 'No search');
  assert.equal(task(plan, 'UI-01').notes[0].reply, 'Done.');
  plan.apply({ op: 'note.delete', ref: 'UI', index: 0 });
  rejects(() => plan.apply({ op: 'note.add', ref: 'plan', text: '  ' }), /Write the note first/);

  plan.apply({ op: 'ws.update', id: 'UI', patch: { approved: true } });
  plan.apply({ op: 'task.add', ws: 'UI', title: 'Dark theme' });
  assert.equal(plan.load().workstreams[1].approved, false, 'new scope withdraws the approval');
  plan.apply({ op: 'plan.approve', approved: true });
  assert.equal(plan.load().meta.approval.approved, true);

  plan.apply({ op: 'attention.raise', text: 'Which email service?', ref: 'SYNC-01', by: 'claude' });
  plan.apply({ op: 'attention.raise', text: 'Second question', by: 'claude' });
  plan.apply({ op: 'attention.clear', index: 0 });
  s = plan.load();
  assert.deepEqual(s.meta.attention.map((q) => q.text), ['Second question']);
  plan.apply({ op: 'attention.clear' });
  assert.deepEqual(plan.load().meta.attention, []);
});

test('disk and hosted copies share review rules and keep previous snapshots unchanged', () => {
  const file = example();
  const source = file.load();
  const snapshot = openSnapshot(source);
  for (const plan of [file, snapshot]) {
    plan.apply({ op: 'decision.answer', id: 'Q-01', option: 'native' });
    plan.apply({ op: 'plan.approveAll' });
    plan.apply({ op: 'plan.start' });
    plan.apply({ op: 'task.update', id: 'DATA-01', patch: { status: 'doing', agent: 'dev' } });
    for (const index of [0, 1]) plan.apply({ op: 'check.set', id: 'DATA-01', index, state: 'pass', note: `Test ${index + 1} succeeded` });
    plan.apply({ op: 'task.update', id: 'DATA-01', patch: { status: 'done' } });
    plan.apply({ op: 'note.add', ref: 'plan', text: 'After approval' });
    const reviewed = plan.load();
    assert.equal(reviewed.meta.approval.approved, true);
    assert.ok(reviewed.workstreams.every(w => w.approved));
    assert.ok(reviewed.decisions.every(q => q.answer));
    assert.equal(reviewed.decisions[0].answer.option, 'native');
    assert.equal(task(plan, 'DATA-01').agent, null);
    plan.apply({ op: 'task.update', id: 'DATA-01', patch: { checks: ['New requirement'] } });
    assert.equal(task(plan, 'DATA-01').status, 'review');
    assert.equal(plan.load().meta.running, false);
    assert.equal(plan.load().meta.approval.approved, false);
    assert.equal(plan.load().workstreams[0].approved, false);
    plan.apply({ op: 'plan.approveAll' });
    plan.apply({ op: 'decision.answer', id: 'Q-01', option: null });
    assert.equal(plan.load().meta.approval.approved, false);
  }
  assert.deepEqual(source, example().load());
  const changes = plan => plan.load().activity.map(({ by, ref, text }) => ({ by, ref, text }));
  assert.deepEqual(changes(file), changes(snapshot));
});

test('bad inputs cannot approve, erase a note or change a check by coercion', () => {
  const plan = example();
  plan.apply({ op: 'note.add', ref: 'plan', text: 'Keep' });
  const before = plan.load();
  for (const op of [
    { op: 'plan.approve', approved: 'false' },
    { op: 'ws.update', id: 'UI', patch: { approved: 'false' } },
    { op: 'ws.add', id: 'TOOLONG', title: 'Do not truncate' },
    { op: 'note.delete', ref: 'plan', index: null },
    { op: 'check.set', id: 'UI-01', index: false, state: 'pass' },
    { op: 'task.update', id: 'UI-01', patch: { checks: 'single string' } },
    { op: 'task.update', id: 'UI-01', patch: { deps: null } },
    { op: 'decision.add', title: 'Units', options: [{ id: 'other', label: 'A' }, { label: 'B' }], rec: 'other' },
  ]) rejects(() => plan.apply(op), /./);
  assert.deepEqual(plan.load(), before);
});

test('approval fails before changing any answers if a workstream cannot be read', () => {
  const plan = example();
  const file = path.join(plan.dir, 'workstreams/UI.json');
  const original = fs.readFileSync(file);
  const before = plan.load();
  fs.writeFileSync(file, '{');
  rejects(() => plan.apply({ op: 'plan.approveAll' }), /UI.json/);
  fs.writeFileSync(file, original);
  assert.deepEqual(plan.load(), before);
});

test('validate finds what is broken', () => {
  const dir = path.join(project(), 'plan');
  const ws = (id) => path.join(dir, 'workstreams', `${id}.json`);
  edit(ws('DATA'), (w) => { w.tasks[0].deps = ['UI-04']; w.tasks[1].milestone = 'M7'; w.tasks.push({ id: 'DATA-03', title: 'Twice' }, { id: 'X-1', title: 'Wrong prefix' }); });
  edit(ws('UI'), (w) => { w.id = 'SCREENS'; w.tasks[0].deps = ['NOPE-01']; w.tasks[1].size = 'XXL'; });
  edit(ws('OFF'), (w) => { w.tasks[0].deps = ['SYNC-02']; });
  edit(path.join(dir, 'decisions.json'), (qs) => { qs[0].rec = 'nope'; qs[1].ws = ['ZZZ']; qs[2].options = [qs[2].options[0]]; });
  edit(path.join(dir, 'meta.json'), (m) => { m.order.push('GONE'); });
  const { errors } = openPlan(dir).validate();
  for (const pattern of [
    /loop: .*DATA-01.*UI-04/, /DATA-02: there is no milestone M7/, /2 tasks are called DATA-03/, /"X-1" must look like DATA-01/,
    /the id inside is "SCREENS"/, /UI-01: needs NOPE-01, which does not exist/, /UI-02: size must be one of/,
    /OFF-01: is in M1 but needs SYNC-02, which is in the later milestone M3/,
    /Q-01: rec must be the id/, /Q-02: there is no workstream ZZZ/, /Q-03: a decision needs at least 2 options/, /order lists GONE/,
  ]) assert.ok(errors.some((e) => pattern.test(e)), `no error matching ${pattern} in:\n${errors.join('\n')}`);
});

test('validate lists gaps without calling them errors', () => {
  const dir = path.join(project(), 'plan');
  edit(path.join(dir, 'workstreams', 'OFF.json'), (w) => { delete w.summary; w.tasks[0].checks = []; delete w.tasks[1].desc; w.tasks[1].size = 'XL'; });
  edit(path.join(dir, 'meta.json'), (m) => { m.pitch = ''; m.milestones[1].exit = []; });
  const { errors, gaps } = openPlan(dir).validate();
  assert.deepEqual(errors, []);
  for (const pattern of [/no pitch/, /M2: no exit list/, /OFF: no summary/, /OFF-01: no checks/, /OFF-02: no description/, /OFF-02: size XL/]) assert.ok(gaps.some((g) => pattern.test(g)), `no gap matching ${pattern}`);
});

test('a broken file is a plain message, not a crash', () => {
  const dir = path.join(project(), 'plan');
  fs.writeFileSync(path.join(dir, 'workstreams', 'UI.json'), '{ "id": "UI", ');
  rejects(() => openPlan(dir).load(), /UI\.json is not valid JSON/);
  assert.ok(openPlan(dir).validate().errors.some((e) => /UI\.json is not valid JSON/.test(e)));
});

test('the project list: add, find from a subfolder, remove', () => {
  const dir = project('My App');
  const p = addProject(dir);
  assert.equal(p.id, 'my-app');
  assert.equal(addProject(dir).id, 'my-app', 'adding twice keeps one entry');
  const twin = path.join(TMP, 'elsewhere', 'My App');
  fs.cpSync(dir, twin, { recursive: true });
  assert.equal(addProject(twin).id, 'my-app-2');
  fs.mkdirSync(path.join(dir, 'src', 'deep'), { recursive: true });
  assert.equal(findProjectRoot(path.join(dir, 'src', 'deep')), dir);
  assert.equal(findProjectRoot(TMP), null);
  assert.equal(removeProject('my-app-2').path, twin);
  assert.equal(removeProject('my-app-2'), null);
  assert.ok(listProjects().some((x) => x.id === 'my-app'));
  assert.ok(fs.existsSync(path.join(twin, 'plan', 'meta.json')), 'removing from the list leaves the files');
});

// ── The CLI ──────────────────────────────────────────────────────────────
const cli = (cwd, ...args) => execFileSync(process.execPath, [path.join(ROOT, 'cli.mjs'), ...args], { cwd, encoding: 'utf8', env: { ...process.env } });
const cliFails = (cwd, ...args) => spawnSync(process.execPath, [path.join(ROOT, 'cli.mjs'), ...args], { cwd, encoding: 'utf8', env: { ...process.env } });

test('cli: init starts a plan and lists the project', () => {
  const dir = path.join(TMP, 'cli-new');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'invoice-tool' }));
  assert.match(cli(dir, 'init'), /Started an empty plan in plan\//);
  assert.equal(JSON.parse(fs.readFileSync(path.join(dir, 'plan', 'meta.json'), 'utf8')).name, 'Invoice Tool');
  assert.match(cli(dir, 'init'), /already has a plan/);
  assert.match(cli(dir, 'projects'), /cli-new\s+http:\/\/localhost:4747\/#\/p\/cli-new/);
  const draft = cli(dir, 'validate');
  assert.match(draft, /No errors/);
  assert.match(draft, /no milestones/);
  assert.match(cli(dir, 'remove'), /cli-new is off the list/);
});

test('parallel CLI registrations and edits retain every project and note', async () => {
  const home = path.join(TMP, 'parallel-home');
  const dirs = Array.from({ length: 8 }, (_, i) => project(`parallel-${i}/same`));
  const command = (cwd, ...args) => promisify(execFile)(process.execPath, [path.join(ROOT, 'cli.mjs'), ...args],
    { cwd, env: { ...process.env, PLAN_HOME: home } });
  await Promise.all(dirs.map(dir => command(dir, 'init')));
  const projects = JSON.parse(fs.readFileSync(path.join(home, 'projects.json'), 'utf8'));
  assert.deepEqual(projects.map(p => p.path).sort(), dirs.slice().sort());
  assert.equal(new Set(projects.map(p => p.id)).size, dirs.length);
  await Promise.all(dirs.map((_, i) => command(dirs[0], 'note', 'plan', `note ${i}`)));
  const saved = openPlan(path.join(dirs[0], 'plan')).load();
  assert.deepEqual(saved.meta.notes.map(n => n.text).sort(), dirs.map((_, i) => `note ${i}`));
  assert.equal(saved.activity.length, dirs.length);
});

test('cli: decision authors and due milestones are independent', () => {
  const dir = project();
  const op = { op: 'decision.add', title: 'Units', options: [{ label: 'A' }, { label: 'B' }], rec: 'o1' };
  cli(dir, 'op', JSON.stringify(op));
  cli(dir, 'op', JSON.stringify({ ...op, by: 'M2' }), '--by', 'team');
  const saved = openPlan(path.join(dir, 'plan')).load();
  assert.deepEqual(saved.decisions.slice(-2).map(q => q.by), ['M1', 'M2']);
  assert.deepEqual(saved.activity.map(a => a.by), ['team', 'claude']);
});

test('cli: an agent reads its task, reports, and the owner reviews', () => {
  const dir = project('cli-build');
  const sub = path.join(dir, 'src');
  fs.mkdirSync(sub);
  assert.match(cli(dir, 'validate'), /No errors\. No gaps\./);
  assert.match(cli(sub, 'next'), /No task is ready/);
  cli(dir, 'approve', '--all');
  assert.match(cli(sub, 'next'), /No task is ready/);
  cli(dir, 'run');
  assert.match(cli(sub, 'next', '--ms', 'M1'), /^DATA-01 .*\nOFF-01 /);
  assert.doesNotMatch(cli(dir, 'next', '--ms', 'M1'), /SYNC-01/);
  assert.match(cli(dir, 'show', 'DATA-01'), /Done when:\n  1\. \[untested\] Items survive/);
  assert.match(cli(dir, 'show', 'UI'), /UI-04 .*Scan flow  \[planned\]/);

  cli(dir, 'status', 'DATA-01', 'doing', '--agent', 'data');
  cli(dir, 'check', 'DATA-01', '1', 'pass', '--note', 'reload test, 3 runs');
  cli(dir, 'check', 'DATA-01', '2', 'fail', '--note', 'delete has no test yet');
  assert.match(cli(dir, 'show', 'DATA-01'), /status doing · scope in · agent data[\s\S]*\[fail\] The store module[\s\S]*delete has no test yet/);
  assert.match(cliFails(dir, 'status', 'DATA-01', 'done').stderr, /evidence/);
  cli(dir, 'check', 'DATA-01', '2', 'pass', '--note', 'create, edit and delete tests passed');
  cli(dir, 'status', 'DATA-01', 'done');
  assert.match(cli(dir, 'next', '--ms', 'M1'), /DATA-02[\s\S]*UI-02/);

  cli(dir, 'ask', 'Which email service should send the sign-in link?', '--ref', 'SYNC-01');
  cli(dir, 'op', JSON.stringify({ op: 'decision.answer', id: 'Q-01', option: 'native', by: 'you' }));
  cli(dir, 'op', JSON.stringify({ op: 'note.add', ref: 'UI-01', text: 'No swipe. Use a button.', by: 'you' }));
  cli(dir, 'op', JSON.stringify({ op: 'task.update', id: 'OFF-02', patch: { scope: 'later' }, by: 'you' }));
  const review = cli(dir, 'review');
  assert.match(review, /^Larder {2}http:\/\/localhost:4747\/#\/p\/cli-build\nPLAN {2}not approved yet/);
  assert.match(review, /Q-01 How the app is built: A native iPhone app {3}<< differs from the recommendation/);
  assert.match(review, /DECISIONS  3 of 3 answered/);
  assert.match(review, /OPEN NOTES {2}1\n {2}UI-01 #1 \[you\] No swipe/);
  assert.match(review, /OUT OF THE PLAN\n {2}OFF-02 Expiry reminders: later\n {2}SYNC-04/);
  assert.match(review, /QUESTIONS WAITING ON THE OWNER {2}1/);
  cli(dir, 'resolve', 'UI-01', '1', '--reply', 'Changed to a button.');
  assert.match(cli(dir, 'review'), /OPEN NOTES {2}0/);
  cli(dir, 'answered');
  assert.doesNotMatch(cli(dir, 'review'), /QUESTIONS WAITING/);

  const wrong = cliFails(dir, 'status', 'DATA-01', 'finished');
  assert.equal(wrong.status, 1);
  assert.match(wrong.stderr, /^Status must be one of: planned, doing, review, done, blocked\.\n$/);
  assert.match(cliFails(TMP, 'next').stderr, /There is no plan here/);
  assert.match(cli(TMP, 'next', '--project', 'cli-build', '--ms', 'M1'), /No task is ready/);
});

// ── The server ───────────────────────────────────────────────────────────
test('server: state, changes, and who may call', async (t) => {
  const dir = project('served');
  const p = addProject(dir);
  const gone = addProject(project('gone'));
  fs.rmSync(gone.path, { recursive: true });
  const broken = addProject(project('broken'));
  fs.writeFileSync(path.join(broken.path, 'plan', 'meta.json'), '{');
  const malformed = addProject(project('malformed'));
  fs.writeFileSync(path.join(malformed.path, 'plan', 'workstreams/DATA.json'), 'null');
  const unreadableLog = addProject(project('broken-feed'));
  fs.writeFileSync(path.join(unreadableLog.path, 'plan', 'activity.jsonl'), 'broken\n');

  const server = await start({ port: 0, quiet: true });
  t.after(() => new Promise((done) => { server.closeAllConnections(); server.close(done); }));
  const at = `http://127.0.0.1:${server.address().port}`;
  const get = async (url, init) => { const res = await fetch(at + url, init); return { res, body: await res.json() }; };
  const post = (url, body, type = 'application/json') => get(url, { method: 'POST', headers: { 'content-type': type }, body: JSON.stringify(body) });

  const watch = t.mock.method(fs, 'watch');
  await assert.rejects(start({ port: server.address().port, quiet: true }), /in use/);
  assert.equal(watch.mock.callCount(), 0, 'a failed listen leaves no watchers running');
  watch.mock.restore();

  const list = (await get('/api/state')).body;
  assert.equal(list.project, null);
  const brief = (id) => list.projects.find((x) => x.id === id);
  assert.deepEqual({ ...brief('served'), path: 0 }, { id: 'served', path: 0, name: 'Larder', pitch: brief('served').pitch, tasks: 12, done: 0, open: 3, attention: 0, approved: false });
  assert.equal(brief('gone').missing, true);
  assert.match(brief('broken').error, /meta\.json is not valid JSON/);
  assert.match(brief('malformed').error, /DATA\.json/);
  assert.equal(brief('broken-feed').tasks, 12, 'a summary does not read the log');

  const read = t.mock.method(fs, 'readFileSync');
  const one = (await get(`/api/state?p=${p.id}`)).body;
  const selected = read.mock.calls.map(c => String(c.arguments[0])).filter(f => f.startsWith(p.path + path.sep));
  assert.equal(selected.length, 6, 'meta, 4 workstreams and decisions each read once for summary, detail and errors');
  read.mock.restore();
  assert.equal(one.project.meta.name, 'Larder');
  assert.equal(one.project.workstreams.length, 4);
  assert.deepEqual(one.project.errors, []);
  assert.equal((await get('/api/state?p=broken')).body.project, null);
  assert.equal((await get('/api/state?p=nobody')).body.project, null);

  const change = op => post(`/api/op?p=${p.id}`, op);
  const complete = { op: 'task.update', id: 'DATA-01', patch: { status: 'done' } };
  assert.equal((await change(complete)).res.status, 400);
  for (const op of ['plan.approveAll', 'plan.start']) assert.equal((await change({ op })).res.status, 200);
  for (const index of [0, 1]) assert.equal((await change({ op: 'check.set', id: 'DATA-01', index, state: 'pass', note: `Test ${index + 1} succeeded` })).res.status, 200);
  const done = await change(complete);
  assert.equal(done.res.status, 200);
  assert.equal(done.body.state.projects.find((x) => x.id === 'served').done, 1);
  assert.equal(done.body.state.project.activity[0].by, 'you');

  const bad = await post(`/api/op?p=${p.id}`, { op: 'task.update', id: 'DATA-01', patch: { size: 'huge' } });
  assert.equal(bad.res.status, 400);
  assert.match(bad.body.error, /Size must be one of/);
  assert.equal((await post('/api/op?p=nobody', { op: 'log', text: 'x' })).res.status, 404);
  assert.equal((await post(`/api/op?p=${p.id}`, { op: 'log', text: 'x' }, 'text/plain')).res.status, 415);
  assert.equal((await post(`/api/op?p=${p.id}`, { op: 'log', text: 'x' }, 'application/jsonp')).res.status, 415);
  assert.equal((await post(`/api/op?p=${p.id}`, { op: 'log', text: 'x'.repeat(1000000) })).res.status, 413);
  assert.equal((await post(`/api/op?p=${p.id}`, { op: 'task.update', id: 'DATA-01', patch: 'x' })).res.status, 400);
  assert.deepEqual((await get(`/api/state?p=${p.id}`)).body.project, done.body.state.project);
  // fetch will not send a made-up Host header, so this one request is written by hand.
  const foreign = await new Promise((resolve, reject) => {
    http.get({ host: '127.0.0.1', port: server.address().port, path: '/api/state', headers: { host: 'evil.example' } }, (res) => { res.resume(); resolve(res.statusCode); }).on('error', reject);
  });
  assert.equal(foreign, 403);

  const page = await fetch(at + '/');
  assert.match(await page.text(), /<script type="module" src="\/app\.js">/);
  assert.equal((await fetch(at + '/juice/juice.css')).status, 200);
  assert.equal((await fetch(at + '/..%2f..%2fpackage.json')).status, 404, 'a path cannot climb out of the site folder');
  assert.equal((await fetch(at + '/api/nope')).status, 404);
  assert.equal((await fetch(at + '/bad%')).status, 400);

  // An open page hears about a change made on disk by the CLI.
  const stream = await fetch(at + '/api/events');
  const reader = stream.body.getReader();
  await reader.read(); // the retry line
  cli(dir, 'log', 'hello from an agent');
  const heard = await Promise.race([reader.read().then((r) => new TextDecoder().decode(r.value)), new Promise((r) => setTimeout(() => r('nothing'), 3000))]);
  assert.match(heard, /data: change/);
  await reader.cancel();
});
