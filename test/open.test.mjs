import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const exec = promisify(execFile);
function fixture(t, empty = false) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-open-'));
  const cwd = path.join(tmp, 'private-project');
  const home = path.join(tmp, 'registry');
  fs.mkdirSync(cwd);
  if (!empty) fs.cpSync(new URL('../example/plan', import.meta.url), path.join(cwd, 'plan'), { recursive: true });
  const pids = new Set();
  t.after(() => {
    for (const pid of pids) {
      try { process.kill(pid); } catch (err) { if (err.code !== 'ESRCH') throw err; }
    }
    fs.rmSync(tmp, { recursive: true, force: true });
  });
  const env = { ...process.env, HOME: tmp, PLAN_HOME: home, PLAN_PROJECT: '', HOST: '0.0.0.0' };
  async function run(...args) {
    const result = await exec(process.execPath, [cli, ...args], { cwd, env, timeout: 8000 });
    const pid = result.stderr.match(/Background server PID (\d+)/);
    if (pid) pids.add(Number(pid[1]));
    return result.stdout.trim();
  }
  const open = async (port, ...args) => new URL((await run('open', '--no-open', '--port', String(port), ...args)).replace(/^Plan site: /, ''));
  return { cwd, home, run, open, pids };
}

test('open requires a plan and never creates one', async t => {
  const { cwd, home, open } = fixture(t, true);
  await assert.rejects(open(0), /no plan here/);
  assert.deepEqual(fs.readdirSync(cwd), []);
  assert.equal(fs.existsSync(home), false);
});

test('open detaches on loopback, reports the actual port and reuses a matching server', async t => {
  const { cwd, home, open, pids } = fixture(t);
  const url = await open(0);
  assert.equal(url.hostname, '127.0.0.1');
  assert.ok(Number(url.port) > 0);
  assert.equal(url.hash, '#/p/private-project');
  assert.ok(fs.existsSync(path.join(home, 'projects.json')));
  const state = await (await fetch(new URL('/api/state?p=private-project', url))).json();
  assert.equal(state.project.path, fs.realpathSync(cwd));
  assert.equal(state.project.meta.running, false);
  assert.equal((await open(url.port, '--project', 'private-project')).href, url.href);
  assert.equal(pids.size, 1);
});

test('a busy port sees no project identifiers or redirected requests', async t => {
  const { open } = fixture(t);
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push([req.url, req.headers]);
    res.writeHead(302, { location: '/unexpected' }).end();
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  const url = await open(server.address().port);
  assert.notEqual(Number(url.port), server.address().port);
  assert.deepEqual(seen.map(([route]) => route), ['/api/state']);
  assert.doesNotMatch(JSON.stringify(seen), /private-project/);
  assert.equal((await fetch(url)).status, 200);
});

test('resume reads an unregistered clone without writing plan or registry, and skips journal recovery', async t => {
  const { cwd, home, run } = fixture(t);
  const dir = path.join(cwd, 'plan');
  const modified = () => fs.readdirSync(dir, { recursive: true }).map(name => [name, fs.statSync(path.join(dir, name)).mtimeMs]);
  const before = modified();
  const report = await run('resume');
  assert.match(report, /not approved[\s\S]*Q-01[\s\S]*Ready tasks: 0[\s\S]*owner authorization/);
  assert.deepEqual(modified(), before);
  assert.equal(fs.existsSync(home), false);
  fs.writeFileSync(path.join(dir, '.transaction.tmp'), 'unfinished');
  await assert.rejects(run('resume'), /Pending plan transaction/);
});

test('resume reports owner questions, replies, pending scope and authorized tasks and claims', async t => {
  const { run } = fixture(t);
  await run('approve', '--all');
  await run('run');
  assert.match(await run('resume'), /plan claim DATA-01/);
  await run('claim', 'DATA-01', '--agent', 'builder');
  const { id } = JSON.parse(await run('thread', 'add', 'plan', 'What date?', '--needs-owner'));
  await run('thread', 'reply', id, 'Next Friday.', '--by', 'you');
  await run('ask', 'Use offline mode?');
  const change = JSON.stringify([{ op: 'task.update', id: 'DATA-02', patch: { title: 'New title' } }]);
  await run('propose', 'Rename ticket', change);
  const before = await run('export');
  const report = await run('resume');
  assert.match(report, /approved; work allowed[\s\S]*DATA-01 builder active until/);
  assert.match(report, /Use offline mode\?[\s\S]*Next Friday\.[\s\S]*Rename ticket/);
  assert.equal(await run('export'), before);
});

test('open does not reuse a different registry with the same project id', async t => {
  const first = fixture(t);
  const other = fixture(t);
  const original = await first.open(0);
  const fallback = await other.open(original.port);
  assert.notEqual(fallback.port, original.port);
  const state = await (await fetch(new URL('/api/state', fallback))).json();
  assert.equal(state.projects[0].path, fs.realpathSync(other.cwd));
});
