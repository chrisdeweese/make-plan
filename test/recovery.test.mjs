import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import * as files from '../lib/files.mjs';
import { openPlan } from '../lib/store.mjs';

function scratch(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-recovery-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// Exit without running finally blocks, just as a killed writer would leave the plan and lock.
const writer = `
  import fs from 'node:fs';
  import { openPlan } from '${new URL('../lib/store.mjs', import.meta.url).href}';
  const [dir, op, step] = process.argv.slice(1);
  const plan = openPlan(dir);
  let writes = 0;
  for (const method of ['renameSync', 'writeFileSync']) {
    const original = fs[method];
    fs[method] = (...args) => {
      const result = original(...args);
      if (method === 'renameSync' || typeof args[0] === 'number' && String(args[1]).includes('"ref":')) {
        if (++writes === Number(step)) process.exit(77);
      }
      return result;
    };
  }
  plan.apply(JSON.parse(op));
`;

for (const [op, changed] of [[{ op: 'task.delete', id: 'DATA-01' }, 4], [{ op: 'plan.approveAll' }, 6]]) {
  test(`${op.op}: restart after journal publication, each replacement and the log append`, t => {
    const fixture = scratch(t);
    fs.cpSync(new URL('../example/plan/', import.meta.url), fixture, { recursive: true });
    if (op.op === 'task.delete') openPlan(fixture).apply({ op: 'plan.approveAll' });
    // Separate successful runs get different timestamps and checkpoint IDs.
    function state(dir) {
      const plan = openPlan(dir).load({ fullActivity: true });
      for (const version of plan.meta.history ?? []) delete version.id;
      return JSON.parse(JSON.stringify(plan, (key, value) => value && ['at', 'updatedAt'].includes(key) ? 'time' : value));
    }
    const control = scratch(t);
    fs.cpSync(fixture, control, { recursive: true });
    openPlan(control).apply(op);
    const expected = state(control);
    for (let step = 1; step <= changed + 2; step++) {
      const dir = scratch(t);
      fs.cpSync(fixture, dir, { recursive: true });
      const child = spawnSync(process.execPath, ['--input-type=module', '-e', writer, dir, JSON.stringify(op), String(step)]);
      assert.equal(child.status, 77, `step ${step}: ${child.stderr}`);
      fs.utimesSync(path.join(dir, '.lock'), 0, 0); // skip the stale-lock grace period
      assert.deepEqual(state(dir), expected, `step ${step}`);
      assert.deepEqual(state(dir), expected, 'reopening must not repeat the append');
    }
  });
}

const commit = (dir, changes) => files.withLock(dir, () => files.commitFiles(dir, changes));
function stopAt(t, method, target, fn) {
  const original = fs[method];
  const mock = t.mock.method(fs, method, (...args) => {
    if (target(...args)) throw new Error('interrupted');
    return original(...args);
  });
  try { assert.throws(fn, /interrupted/); } finally { mock.mock.restore(); }
}

test('a failed journal rename leaves the old plan, not a transaction to recover', t => {
  const dir = scratch(t);
  const meta = path.join(dir, 'meta.json');
  fs.writeFileSync(meta, '{}');
  stopAt(t, 'renameSync', () => true, () => commit(dir, { meta: { name: 'new' }, entries: [{ text: 'new' }] }));
  files.recoverFiles(dir);
  assert.deepEqual(fs.readdirSync(dir), ['meta.json']);
  assert.equal(fs.readFileSync(meta, 'utf8'), '{}');
});

test('resume a torn UTF-8 append, then interrupt recovery before journal removal', t => {
  const dir = scratch(t);
  const log = path.join(dir, 'activity.jsonl');
  const old = { text: 'same' };
  fs.writeFileSync(log, JSON.stringify(old)); // missing final newline
  const entries = [old, { text: '계획' }, old];
  stopAt(t, 'writeFileSync', (fd, data) => {
    if (typeof fd !== 'number') return false;
    fs.writeSync(fd, data.subarray(0, data.indexOf('계') + 1));
    return true;
  }, () => commit(dir, { entries }));
  stopAt(t, 'unlinkSync', file => file.endsWith('.transaction.tmp'), () => files.recoverFiles(dir));
  files.withLock(dir, () => files.recoverLocked(dir));
  files.recoverFiles(dir);
  assert.equal(fs.readFileSync(log, 'utf8'), [old, ...entries].map(e => JSON.stringify(e) + '\n').join(''));
  assert.deepEqual(fs.readdirSync(dir), ['activity.jsonl']);
});

test('a copied journal or conflicting edit cannot overwrite local files', t => {
  const dir = scratch(t);
  const meta = path.join(dir, 'meta.json');
  const log = path.join(dir, 'activity.jsonl');
  fs.writeFileSync(meta, '{}');
  stopAt(t, 'renameSync', (_, target) => target === meta, () => commit(dir, { meta: { name: 'new' }, entries: [{ text: 'new' }] }));
  const copy = scratch(t);
  fs.cpSync(dir, copy, { recursive: true });
  assert.throws(() => files.recoverFiles(copy), /transaction/);
  assert.equal(fs.readFileSync(path.join(copy, 'meta.json'), 'utf8'), '{}');
  fs.writeFileSync(meta, '{"name":"edited"}');
  assert.throws(() => files.recoverFiles(dir), /changed/);
  assert.equal(fs.readFileSync(meta, 'utf8'), '{"name":"edited"}');
  fs.writeFileSync(meta, '{}');
  fs.writeFileSync(log, 'unrelated');
  assert.throws(() => files.recoverFiles(dir), /activity/);
  assert.equal(fs.readFileSync(meta, 'utf8'), '{}');
  assert.equal(fs.readFileSync(log, 'utf8'), 'unrelated');
});

test('unsafe targets and malformed prior data fail before publishing any changes', t => {
  const dir = scratch(t);
  const outside = scratch(t);
  const changes = { meta: { name: 'new' }, decisions: [], workstreams: [{ id: 'AA' }], entries: [{ text: 'new' }] };
  for (const id of ['../escape', '/AA', ['AA'], 'AA/BB', 'AA\\BB']) {
    assert.throws(() => commit(dir, { ...changes, workstreams: [{ id }] }), /workstream/);
  }
  for (const name of ['workstreams', 'activity.jsonl', '.transaction.tmp', '.lock']) {
    const link = path.join(dir, name);
    fs.symlinkSync(outside, link);
    assert.throws(() => name === '.transaction.tmp' ? files.recoverFiles(dir) : commit(dir, changes));
    fs.unlinkSync(link);
  }
  for (const name of ['decisions.json', 'activity.jsonl']) {
    const file = path.join(dir, name);
    fs.writeFileSync(file, 'broken');
    assert.throws(() => commit(dir, changes));
    assert.equal(fs.readFileSync(file, 'utf8'), 'broken');
    fs.unlinkSync(file);
  }
  assert.deepEqual(fs.readdirSync(outside), []);
  assert.deepEqual(fs.readdirSync(dir), []);
});

test('appending to a large log reads only its tail and keeps its original inode', t => {
  const dir = scratch(t);
  const log = path.join(dir, 'activity.jsonl');
  fs.writeFileSync(log, '{"text":"before"}\n'.repeat(100000));
  const before = fs.statSync(log);
  const read = t.mock.method(fs, 'readSync');
  const readAll = t.mock.method(fs, 'readFileSync');
  commit(dir, { entries: [{ text: 'after' }] });
  assert.equal(readAll.mock.callCount(), 0);
  assert.ok(read.mock.calls.reduce((sum, call) => sum + call.result, 0) <= 65536);
  assert.equal(fs.statSync(log).ino, before.ino);
  assert.equal(fs.statSync(log).size, before.size + Buffer.byteLength('{"text":"after"}\n'));
});

test('the next writer recovers under its lock before reading the plan', t => {
  const dir = scratch(t);
  fs.cpSync(new URL('../example/plan/', import.meta.url), dir, { recursive: true });
  const plan = openPlan(dir);
  stopAt(t, 'renameSync', (_, target) => target === path.join(dir, 'meta.json'), () => {
    plan.apply({ op: 'plan.update', name: 'Recovered name' });
  });
  const journal = path.join(dir, '.transaction.tmp');
  const saved = fs.readFileSync(journal);
  fs.appendFileSync(journal, 'damaged');
  assert.throws(() => plan.apply({ op: 'log', text: 'blocked' }), /transaction/);
  fs.writeFileSync(journal, saved);
  plan.apply({ op: 'log', text: 'next' });
  const { meta, activity } = plan.load();
  assert.equal(meta.name, 'Recovered name');
  assert.deepEqual(activity.map(e => e.text), ['next', 'edited the brief']);
  assert.equal(fs.existsSync(journal), false);
});
