import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { once } from 'node:events';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const example = fileURLToPath(new URL('../example/plan', import.meta.url));
function fixture(t, empty = false) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-agent-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const cwd = path.join(tmp, 'app');
  fs.mkdirSync(cwd);
  if (!empty) fs.cpSync(example, path.join(cwd, 'plan'), { recursive: true });
  const options = { cwd, env: { ...process.env, PLAN_HOME: path.join(tmp, 'home'), PLAN_PROJECT: '' }, timeout: 10000 };
  function run(...args) {
    const r = spawnSync(process.execPath, [cli, ...args], { ...options, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  }
  async function launch(...args) {
    const child = spawn(process.execPath, [cli, ...args, '--port', '0', '--no-open'], options);
    const close = once(child, 'close');
    let errors = '';
    child.stderr.on('data', data => { errors += data; });
    try {
      const output = await Promise.race([once(child.stdout, 'data'), close.then(() => [])]);
      assert.match(String(output[0]), /Plan site: http:\/\/localhost:\d+\/#\/p\/.+/, errors);
    } finally { child.kill(); await close; }
  }
  return { cwd, run, launch, state: () => JSON.parse(run('export')) };
}

test('CLI launch initializes once, never authorizes work, and keeps demo and imports separate', async t => {
  const { cwd, run, launch, state } = fixture(t, true);
  await launch('launch');
  run('note', 'plan', 'Preserve me');
  const before = state();
  assert.equal(before.meta.running, false);
  await launch('start');
  await launch('start', '--demo');
  assert.deepEqual(state(), before);
  const file = path.join(cwd, 'snapshot.json');
  fs.writeFileSync(file, JSON.stringify(before));
  assert.match(run('import', file), /Imported/);
  assert.equal(run('projects').split('\n').length, 3);
  assert.deepEqual(state(), before);
});

test('CLI next requires both approvals and start, and evidence unlocks dependent tasks', t => {
  const { run } = fixture(t);
  assert.doesNotMatch(run('next'), /DATA-01/);
  run('approve', '--all');
  assert.doesNotMatch(run('next'), /DATA-01/);
  run('run');
  assert.match(run('next', '--ms', 'M1'), /^DATA-01/);
  const agent = ['--agent', 'builder'];
  for (const cmd of ['claim', 'heartbeat', 'release', 'claim']) run(cmd, 'DATA-01', ...agent);
  assert.doesNotMatch(run('next'), /DATA-01|DATA-02/);
  for (const n of ['1', '2']) run('check', 'DATA-01', n, 'pass', '--note', 'Ran tests', ...agent);
  run('report', 'DATA-01', 'done', ...agent);
  run('milestone-check', 'M1', '1', 'pass', '--note', 'Ran test');
  assert.match(run('show', 'DATA-01'), /Verified/);
  assert.match(run('next'), /DATA-02/);
  run('pause');
  assert.doesNotMatch(run('next'), /DATA-02/);
});

test('CLI threads include existing decisions and support replies, acknowledgment and owner resolution', t => {
  const { run } = fixture(t);
  assert.match(run('thread', 'list'), /Q-01/);
  run('answer', 'Q-01', 'pwa');
  assert.match(run('review'), /Q-01/);
  const { id } = JSON.parse(run('thread', 'add', 'DATA-01', 'Why?', '--needs-owner'));
  run('thread', 'reply', id, 'Because.', '--by', 'you');
  run('thread', 'ack', id);
  assert.match(run('thread', 'list', 'DATA-01'), /Acknowledged by[\s\S]*Because\./);
  run('thread', 'resolve', id);
  assert.match(run('thread', 'list', 'DATA-01'), /resolved/);
  run('thread', 'reopen', id);
  assert.doesNotMatch(run('thread', 'list', 'DATA-01'), /resolved/);
});

test('CLI proposals stay pending until an explicit review and do not overwrite scope on rejection', t => {
  const { run } = fixture(t);
  const changes = JSON.stringify([{ op: 'task.update', id: 'DATA-01', patch: { title: 'New title' } }]);
  const propose = () => JSON.parse(run('propose', 'Rename', changes)).id;
  const id = propose();
  assert.match(run('proposals', id), /New title/);
  run('reject', id);
  assert.doesNotMatch(run('show', 'DATA-01'), /New title/);
  run('accept', propose());
  assert.match(run('show', 'DATA-01'), /New title/);
  assert.match(run('proposals'), /rejected[\s\S]*accepted/);
});
