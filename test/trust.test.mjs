import test from 'node:test';
import assert from 'node:assert/strict';
import { openSnapshot, isUserError } from '../lib/store.mjs';
import { readyTasks, canStart, isVerified, isStale, LEASE_MS } from '../public/rules.js';

// Entirely in memory. The fixture intentionally omits optional fields.
const seed = () => ({
  meta: { name: 'Test', milestones: [{ id: 'M1', title: 'First', exit: ['Restart'] }, { id: 'M2', title: 'Next' }] },
  workstreams: [
    { id: 'AA', title: 'Core', tasks: [
      { id: 'AA-01', title: 'Store', checks: ['Save'] },
      { id: 'AA-02', title: 'Read', checks: ['Load'], deps: ['AA-01'] },
    ] },
    { id: 'BB', title: 'View', tasks: [
      { id: 'BB-01', title: 'Display', checks: ['Show'], deps: ['AA-02'], milestone: 'M2' },
      { id: 'BB-02', title: 'Theme', checks: ['Contrast'], milestone: 'M2' },
      { id: 'BB-03', title: 'Polish', milestone: 'M2', scope: 'later' },
    ] },
  ],
  decisions: [{ id: 'Q-01', title: 'Storage', ws: ['AA'], options: [{ id: 'a', label: 'One' }, { id: 'b', label: 'Two' }], rec: 'a' }],
});
const task = (p, id = 'AA-01') => p.load().workstreams.flatMap(w => w.tasks).find(t => t.id === id);
const ready = p => readyTasks(p.load()).map(t => t.id);
const start = p => { p.apply({ op: 'plan.approveAll' }); p.apply({ op: 'plan.start' }); return p; };
const pass = (id = 'AA-01') => ({ op: 'check.set', id, index: 0, state: 'pass', note: 'Test succeeded' });
const update = (id, patch) => ({ op: 'task.update', id, patch });
const done = (id = 'AA-01') => update(id, { status: 'done' });
const finish = (p, id) => { p.apply(pass(id)); p.apply(done(id)); };
const reject = (p, op, pattern) => {
  const before = p.load();
  assert.throws(() => p.apply(op), e => isUserError(e) && pattern.test(e.message));
  assert.deepEqual(p.load(), before);
};

test('a draft is valid without a roadmap but publishing requires both milestones and workstreams', () => {
  const p = openSnapshot({ meta: { name: 'Draft', draft: true }, workstreams: [] });
  assert.deepEqual(p.validate().errors, []);
  reject(p, { op: 'plan.publish' }, /milestone/);
  p.apply({ op: 'milestone.add', title: 'First' });
  reject(p, { op: 'plan.approveAll' }, /workstream/);
  p.apply({ op: 'ws.add', id: 'AA', title: 'One' });
  p.apply({ op: 'task.add', ws: 'AA', title: 'Task', capability: 'X' });
  assert.equal(task(p).capability, 'X');
  p.apply(update('AA-01', { capability: 'Y' }));
  assert.equal(task(p).capability, 'Y');
  p.apply({ op: 'plan.publish' });
  assert.equal(p.load().meta.draft, false);
  assert.equal(p.load().meta.approval.approved, false);
  assert.deepEqual(ready(p), []);
});

test('approval is not authorization, and pausing preserves approval', () => {
  const p = openSnapshot(seed());
  const doing = update('AA-01', { status: 'doing' });
  assert.equal(p.load().meta.draft, false);
  reject(p, { op: 'plan.start' }, /Approve/);
  reject(p, doing, /Approve/);
  p.apply({ op: 'plan.approve', approved: true });
  reject(p, { op: 'plan.start' }, /workstream/);
  p.apply({ op: 'plan.approveAll' });
  assert.equal(p.load().decisions[0].answer.option, 'a');
  assert.equal(p.load().meta.running, false);
  assert.deepEqual(ready(p), []);
  reject(p, doing, /Start/);
  reject(p, done(), /Start/);
  p.apply({ op: 'plan.start' });
  assert.deepEqual(ready(p), ['AA-01', 'BB-02']);
  assert.equal(canStart(p.load(), task(p)), true);
  reject(p, update('AA-01', { title: 'Other', status: 'doing' }), /Approve/);
  p.apply(doing);
  p.apply(pass());
  p.apply({ op: 'plan.pause' });
  reject(p, done(), /Start/);
  assert.equal(p.load().meta.approval.approved, true);
  p.apply({ op: 'plan.start' });
  p.apply(done());
  assert.deepEqual(ready(p), ['AA-02', 'BB-02']);
  p.apply({ op: 'ws.update', id: 'AA', patch: { approved: false } });
  assert.equal(p.load().meta.running, false);
  assert.equal(p.load().meta.approval.approved, false);
});

test('a terse historical done task without proof never unlocks its dependency chain', () => {
  const input = seed();
  const [root, child] = input.workstreams[0].tasks;
  root.status = child.status = 'done';
  child.checks = [{ text: 'Load', state: 'pass', note: 'Logs' }];
  const p = start(openSnapshot(input));
  assert.equal(isVerified(task(p)), false);
  assert.equal(isVerified({ ...child, checks: [] }), false);
  assert.equal(isVerified({ ...child, checks: [{ ...child.checks[0], note: ' ' }] }), false);
  assert.equal(canStart(p.load(), task(p, 'BB-01')), false);
  reject(p, update('BB-01', { status: 'doing' }), /dependencies/);
  reject(p, done('BB-01'), /dependencies/);
  reject(p, done('BB-03'), /in the plan/);
  assert.equal(p.validate().gaps.some(g => /not verified/.test(g)), true);
});

test('done requires at least one real check, all passing with evidence', () => {
  const input = seed();
  input.workstreams[0].tasks[0].checks.push('Reload');
  delete input.workstreams[1].tasks[1].checks;
  const p = start(openSnapshot(input));
  reject(p, done('BB-02'), /at least 1 check/);
  for (const note of ['', ' ', true, {}]) reject(p, { ...pass(), note }, /evidence/);
  p.apply(pass());
  reject(p, done(), /evidence/);
  p.apply({ ...pass(), index: 1 });
  p.apply(done());
  assert.equal(isVerified(task(p)), true);
  p.apply(update('AA-01', { checks: ['Save', { text: 'Revised', state: 'pass', note: 'forged' }] }));
  assert.equal(task(p).status, 'review');
  assert.deepEqual(task(p).checks.map(c => c.state), ['pass', 'untested']);
  assert.equal(p.load().meta.running, false);
  assert.equal(p.load().workstreams[0].approved, false);
});

test('failure invalidates dependent completions and milestone signoff without affecting unrelated work', () => {
  const p = start(openSnapshot(seed()));
  const sign = { op: 'milestone.signoff', id: 'M1' };
  const exit = { op: 'milestone.check', id: 'M1', index: 0, state: 'pass', note: 'Cold start log' };
  reject(p, sign, /Verify/);
  for (const id of ['AA-01', 'AA-02', 'BB-01', 'BB-02']) finish(p, id);
  reject(p, sign, /exit check/);
  reject(p, { ...exit, index: false }, /index/);
  reject(p, { ...exit, note: '' }, /evidence/);
  p.apply(exit);
  p.apply(sign);
  const milestone = () => p.load().meta.milestones[0];
  assert.deepEqual(milestone().exit, ['Restart']);
  assert.deepEqual(milestone().exitChecks, [{ state: 'pass', note: 'Cold start log' }]);
  assert.ok(Date.parse(milestone().signedAt));
  p.apply({ ...exit, state: 'fail' });
  assert.equal(milestone().signedAt, null);
  p.apply(exit);
  p.apply(sign);
  p.apply({ ...pass(), state: 'fail', note: 'Regression' });
  assert.equal(milestone().signedAt, null);
  assert.equal(task(p).checks[0].state, 'fail');
  for (const id of ['AA-01', 'AA-02', 'BB-01']) assert.equal(task(p, id).status, 'review');
  assert.equal(task(p, 'BB-01').checks[0].state, 'untested');
  assert.equal(isVerified(task(p, 'BB-02')), true);
  p.apply({ op: 'milestone.update', id: 'M1', patch: { exit: ['Other', 'Restart', 'Restart'] } });
  assert.deepEqual(milestone().exitChecks.map(c => c.state), ['untested', 'pass', 'untested']);
});

test('changing a prior answer reopens the affected scope, not unrelated streams', () => {
  const p = start(openSnapshot(seed()));
  finish(p, 'AA-01');
  const answer = { op: 'decision.answer', id: 'Q-01', option: 'a' };
  p.apply(answer);
  assert.equal(p.load().meta.running, true);
  p.apply({ ...answer, option: 'b' });
  assert.deepEqual(p.load().workstreams.map(w => w.approved), [false, true]);
  assert.equal(p.load().meta.running, false);
  assert.equal(p.load().meta.approval.approved, false);
  assert.equal(task(p).status, 'review');
  assert.equal(task(p).checks[0].state, 'untested');
  start(p);
  assert.equal(p.load().decisions[0].answer.option, 'b');
});

test('live claims are exclusive, limited, renewable, releasable and reclaimable after expiry', t => {
  const at = Date.parse('2026-05-01T00:00:00Z');
  t.mock.timers.enable({ apis: ['Date'], now: at });
  const input = seed();
  input.meta.concurrency = 1;
  const p = start(openSnapshot(input));
  const claim = { op: 'task.claim', id: 'AA-01', agent: 'one', sessionUrl: 'https://example.org/session' };
  const heartbeat = { op: 'task.heartbeat', id: 'AA-01', agent: 'one' };
  const release = { ...heartbeat, op: 'task.release' };
  reject(p, { ...claim, sessionUrl: 'javascript:alert(1)' }, /URL/);
  const { leaseUntil } = p.apply(claim);
  assert.equal(task(p).sessionUrl, claim.sessionUrl);
  assert.equal(Date.parse(leaseUntil), at + LEASE_MS);
  assert.deepEqual(ready(p), []);
  reject(p, { ...claim, agent: 'two' }, /claimed/);
  reject(p, { ...claim, id: 'BB-02' }, /concurrency/);
  reject(p, update('BB-02', { status: 'doing' }), /concurrency/);
  reject(p, { ...heartbeat, agent: 'two' }, /lease/);
  reject(p, { ...release, agent: 'two', force: 'true' }, /assigned/);
  reject(p, { ...pass(), agent: 'two' }, /lease/);
  reject(p, update('AA-01', { agent: 'two' }), /lease/);
  t.mock.timers.tick(1000);
  assert.equal(Date.parse(p.apply(heartbeat).leaseUntil), at + LEASE_MS + 1000);
  t.mock.timers.tick(LEASE_MS);
  assert.equal(isStale(task(p)), true);
  assert.deepEqual(ready(p), ['AA-01', 'BB-02']);
  reject(p, heartbeat, /lease/);
  p.apply({ ...claim, agent: 'two', sessionUrl: undefined });
  assert.equal(task(p).sessionUrl, undefined);
  p.apply({ ...release, force: true });
  assert.equal(task(p).status, 'planned');
  p.apply(claim);
  p.apply(release);
  assert.equal(task(p).agent, null);
  p.apply(claim);
  p.apply({ ...pass(), agent: 'one' });
  p.apply({ ...done(), agent: 'one' });
  assert.equal(task(p).leaseUntil, undefined);
  assert.equal(task(p).sessionUrl, undefined);
  assert.equal(isVerified(task(p)), true);
});

test('unrelated legacy validation errors do not prevent taking notes', () => {
  const input = seed();
  input.workstreams[0].tasks[0].deps = ['NO-01'];
  const p = openSnapshot(input);
  assert.match(p.validate().errors.join(' '), /does not exist/);
  p.apply({ op: 'note.add', ref: 'plan', text: 'Review broken dependency' });
  assert.equal(p.load().meta.notes.length, 1);
  reject(p, { op: 'plan.approveAll' }, /does not exist/);
});

test('revising evidence revokes done until it is explicitly confirmed again', () => {
  const p = start(openSnapshot(seed()));
  finish(p, 'AA-01');
  p.apply({ ...pass(), note: 'Different test result' });
  assert.equal(task(p).status, 'review');
  assert.equal(canStart(p.load(), task(p, 'AA-02')), false);
  p.apply(done());
  assert.equal(canStart(p.load(), task(p, 'AA-02')), true);
});

test('a live dependency cannot be parked or moved behind its dependent', () => {
  const p = start(openSnapshot(seed()));
  reject(p, update('AA-01', { scope: 'later' }), /not in the plan/);
  reject(p, update('AA-01', { milestone: 'M2' }), /later milestone/);
  reject(p, { op: 'task.add', ws: 'AA', title: 'Task', deps: ['BB-03'] }, /not in the plan/);
  reject(p, { op: 'plan.update', concurrency: 0 }, /positive whole number/);
  assert.equal(p.load().meta.running, true);
});
