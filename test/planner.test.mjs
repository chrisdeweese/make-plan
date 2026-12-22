import test from 'node:test';
import assert from 'node:assert/strict';
import { generatePlan, inferBrief, respectExclusions, suggestCapabilities } from '../public/planner.js';
import { openSnapshot } from '../lib/store.mjs';

function verify(input) {
  const before = structuredClone(input);
  const raw = generatePlan(input);
  assert.deepEqual(input, before);
  assert.deepEqual(raw, generatePlan(input));
  const store = openSnapshot(raw);
  assert.deepEqual(store.validate(), { errors: [], gaps: [] });
  const plan = store.load();
  assert.deepEqual(plan.decisions, []);
  assert.deepEqual(plan.activity, []);
  assert.equal(plan.meta.approval.approved, false);
  const tasks = plan.workstreams.flatMap(w => w.tasks);
  assert.deepEqual(new Set(tasks.map(t => t.capability)), new Set(plan.meta.capabilities.filter(c => c.scope === 'in').map(c => c.id)));
  assert.ok(plan.workstreams.every(w => !w.approved));
  const seen = new Set();
  for (const t of tasks) {
    assert.equal(t.status, 'planned');
    assert.equal(t.scope, 'in');
    assert.ok(t.deps.every(d => seen.has(d)));
    assert.ok(t.checks.length >= 2 && t.checks.every(c => c.state === 'untested'));
    seen.add(t.id);
  }
  for (const m of plan.meta.milestones) {
    const proof = tasks.filter(t => t.milestone === m.id).flatMap(t => t.checks.map(c => c.text));
    assert.ok(m.exit.length >= 2 && m.exit.every(check => proof.includes(check)));
  }
  return raw;
}

test('plans validate without approval, history or checked work in distinct domains', () => {
  for (const pitch of ['An offline pantry tracker with barcode entry', 'Appointments for tutors', 'A vocabulary quiz',
    'A game for commuters', 'Expense tracking', 'A habit tracker', 'A blog', 'An online store', 'A project planner',
    'A road trip planner', 'A workout log', '星空観察ノート']) verify({ pitch });
});

test('prerequisites survive reordering, parked work creates no tickets or dangling dependencies', () => {
  const pitch = 'An online shop';
  const capabilities = suggestCapabilities(pitch).reverse();
  const all = verify({ pitch, capabilities });
  assert.deepEqual(all.workstreams.map(w => w.tasks[0].capability), ['items', 'cart', 'order']);
  assert.deepEqual(all.workstreams[1].tasks[0].deps, [all.workstreams[0].tasks[0].id]);
  capabilities[1].scope = 'later';
  capabilities[2].scope = 'cut';
  const one = verify({ name: 'Pilot', pitch, capabilities });
  assert.deepEqual(one.meta.capabilities, capabilities);
  assert.equal(one.workstreams.length, 1);
  assert.deepEqual(one.workstreams[0].tasks[0].deps, []);
  capabilities[0].scope = 'later';
  assert.throws(() => generatePlan({ pitch, capabilities }), /Choose Build/);
});

test('only explicit brief answers are filled and exclusions stay out of the plan', () => {
  const pitch = 'A habit tracker for gardeners so they can compare weeks. No reminders.';
  assert.deepEqual(inferBrief(pitch), { who: 'gardeners', problem: '', outcome: 'they can compare weeks', constraints: '', excluded: 'reminders' });
  const p = verify({ pitch });
  assert.ok(p.meta.capabilities.some(c => c.scope === 'cut' && c.title === 'Reminders'));
  assert.doesNotMatch(JSON.stringify(p.workstreams), /reminder/i);
});

test('new actions and supplied examples become concrete ticket checks without borrowed features', () => {
  const pitch = 'A tool for whale researchers to tag calls, map migration and export charts';
  const capabilities = suggestCapabilities(pitch);
  assert.deepEqual(capabilities.map(c => c.title), ['Tag calls', 'Map migration', 'Export charts']);
  const p = verify({ pitch, capabilities, brief: { outcome: 'Two tagged calls appear on the chart' } });
  assert.match(JSON.stringify(p.workstreams), /Two tagged calls/);
  assert.doesNotMatch(JSON.stringify(p.workstreams), /pantry|cart|habit/i);
  const [c] = suggestCapabilities('A pantry tracker');
  c.summary += '\nCheck: Two varieties of apple stay separate.';
  const revised = verify({ pitch: 'A pantry tracker', capabilities: [c] });
  assert.ok(revised.workstreams[0].tasks.at(-1).checks.includes('Two varieties of apple stay separate.'));
  c.title = 'Estimate tune length';
  c.summary = 'Report milliseconds';
  const custom = verify({ pitch, capabilities: [c] });
  assert.doesNotMatch(JSON.stringify(custom.workstreams), /apple|food/);
  assert.match(JSON.stringify(custom.workstreams), /milliseconds/);
});

test('first playable slice follows the stated actions, not a generic round', () => {
  const pitch = 'A cozy city building game for busy adults who want a five-minute break. Place buildings, collect resources and survive the first winter. It should work offline. No multiplayer.';
  const outcome = 'Place a hut, harvest enough wood for a fire and survive one winter.';
  const plan = verify({ pitch, brief: { outcome } });
  const first = plan.meta.milestones[0];
  assert.equal(first.goal, outcome);
  const tasks = plan.workstreams.flatMap(w => w.tasks).filter(t => t.milestone === first.id);
  assert.deepEqual(tasks.map(t => t.title), ['Place a hut', 'Harvest enough wood for a fire', 'Light a fire', 'Survive one winter']);
  assert.deepEqual(tasks.at(-1).deps, [tasks[0].id, tasks[2].id]);
  assert.match(first.exit.join(' '), /hut.*wood.*fire.*winter/i);
  assert.doesNotMatch(JSON.stringify(plan.workstreams), /multiplayer|player controls|playable round/i);
  assert.ok(plan.meta.capabilities.some(c => c.title === 'Multiplayer' && c.scope === 'cut'));
  assert.ok(plan.meta.capabilities.some(c => c.id === 'offline'));
});

test('agent replacements cannot drop or promote an explicit exclusion', () => {
  const pitch = 'A game. No multiplayer.';
  const picks = [{ id: 'solo', title: 'Play solo', summary: 'Play alone', scope: 'in' },
    { id: 'network', title: 'Online multiplayer', summary: 'Invite other players', scope: 'in' }];
  const protectedCaps = respectExclusions(picks, suggestCapabilities(pitch), 'multiplayer');
  assert.equal(picks[1].scope, 'in');
  assert.equal(protectedCaps.find(c => c.id === 'network').scope, 'cut');
  assert.deepEqual(verify({ pitch, capabilities: protectedCaps }).workstreams.map(w => w.title), ['Play solo']);
});

test('explicit steps work for other domains and unfamiliar verbs', () => {
  const pitch = 'A habit tracker. Transcribe voice notes, compare recordings and print a timeline.';
  const plan = verify({ pitch });
  assert.deepEqual(plan.workstreams.map(w => w.title), ['Transcribe voice notes', 'Compare recordings', 'Print a timeline']);
});

test('separate exclusion sentences and agent summaries do not reintroduce unavailable work', () => {
  const pitch = 'An offline game. No multiplayer. No ads.';
  const brief = inferBrief(pitch);
  assert.equal(brief.excluded, 'multiplayer, ads');
  const candidates = [{ id: 'invite', title: 'Invite friends', summary: 'Start a multiplayer session', scope: 'in' }];
  assert.ok(respectExclusions(candidates, [], brief.excluded).every(c => c.scope === 'cut'));
});
