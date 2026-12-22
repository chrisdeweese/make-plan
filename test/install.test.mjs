import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';

const cli = path.resolve(import.meta.dirname, '../cli.mjs');
function fixture(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-install-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const cwd = path.join(home, 'project');
  fs.mkdirSync(cwd);
  const env = { PATH: path.dirname(process.execPath) + path.delimiter + process.env.PATH,
    HOME: home, USERPROFILE: home, PLAN_HOME: path.join(home, 'registry') };
  const codex = path.join(home, '.agents/skills/make-plan');
  const claude = path.join(home, '.claude/skills/make-plan');
  function run(command, args, { input, fail = false } = {}) {
    const r = spawnSync(command, args, { env, cwd, input, timeout: 10000, encoding: 'utf8' });
    assert.equal(r.status, fail ? 1 : 0, r.error?.message || r.stderr || r.stdout);
    return fail ? r.stderr : r.stdout;
  }
  const install = (...args) => run(process.execPath, [cli, 'install', ...args]);
  const reject = (...args) => run(process.execPath, [cli, 'install', ...args], { fail: true });
  return { home, cwd, codex, claude, run, install, reject };
}

test('install both is project independent and repeatable without touching sibling skills', t => {
  const { home, cwd, codex, claude, install } = fixture(t);
  const sibling = path.join(path.dirname(codex), 'mine');
  fs.mkdirSync(sibling, { recursive: true });
  fs.writeFileSync(path.join(sibling, 'SKILL.md'), 'keep');
  assert.match(install('both'), /Installed make-plan/);
  for (const target of [codex, claude]) {
    const skill = fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8');
    assert.match(skill, /^---\nname: "make-plan"\ndescription:/);
    assert.ok(skill.includes(path.join(target, 'runtime/cli.mjs')));
    assert.ok(!skill.includes('/absolute/path/'));
    for (const file of ['reference/format.md', 'runtime/public/index.html', 'runtime/server.mjs', 'runtime/public/juice/icons.svg']) {
      assert.ok(fs.statSync(path.join(target, file)).isFile());
    }
    for (const file of ['node_modules', 'hosted.mjs', '.git', 'test', 'api']) {
      assert.ok(!fs.existsSync(path.join(target, 'runtime', file)));
    }
  }
  assert.match(install('codex'), /Updated make-plan/);
  assert.match(install('claude'), /Updated make-plan/);
  assert.equal(fs.readFileSync(path.join(sibling, 'SKILL.md'), 'utf8'), 'keep');
  assert.deepEqual(fs.readdirSync(cwd), []);
  assert.ok(!fs.existsSync(path.join(home, 'registry')));
});

test('custom root, shell quoting and portable runtime: stage and resume after source moves', t => {
  const { home, cwd, run, install } = fixture(t);
  const original = path.join(home, 'original');
  install('--dir', original);
  const root = "other agent's $skills";
  const target = path.join(cwd, root, 'make-plan');
  run(process.execPath, [path.join(original, 'make-plan/runtime/cli.mjs'), 'install', '--dir', root]);
  fs.appendFileSync(path.join(original, 'make-plan/SKILL.md'), '\nUpdated source.\n');
  run(process.execPath, [path.join(original, 'make-plan/runtime/cli.mjs'), 'install', '--dir', root]);
  fs.renameSync(original, original + '-moved');
  const skill = fs.readFileSync(path.join(target, 'SKILL.md'), 'utf8');
  assert.match(skill, /Updated source/);
  const command = skill.match(/^plan\(\) .*$/m)[0];
  const plan = (args, input) => run('/bin/sh', ['-c', command + '\nplan "$@"', 'plan', ...args], { input });
  const format = fs.readFileSync(path.join(target, 'reference/format.md'), 'utf8');
  const snapshot = format.match(/### Staging the first roadmap[\s\S]*?```json\n([\s\S]*?)```/)[1];
  plan(['init', 'Larder']);
  const proposal = JSON.parse(plan(['roadmap', '-'], snapshot));
  const summary = plan(['resume']);
  assert.ok(proposal.id && summary.includes(proposal.id));
  assert.match(summary, /not approved; work not authorized/);
  assert.equal(JSON.parse(plan(['export'])).workstreams.length, 0);
});

test('reject malformed destinations, unrelated skills, symlinks and local changes', t => {
  const { cwd, codex, claude, install, reject } = fixture(t);
  for (const args of [[], ['unknown'], ['--dir'], ['codex', '--dir', cwd]]) assert.match(reject(...args), /Use plan install/);
  fs.mkdirSync(claude, { recursive: true });
  const skill = path.join(claude, 'SKILL.md');
  fs.writeFileSync(skill, 'mine');
  assert.match(reject('both'), /Refusing/);
  assert.equal(fs.readFileSync(skill, 'utf8'), 'mine');
  assert.ok(!fs.existsSync(codex));
  fs.mkdirSync(path.dirname(codex), { recursive: true });
  fs.symlinkSync(claude, codex, 'dir');
  assert.match(reject('codex'), /Refusing/);
  fs.unlinkSync(codex);
  install('codex');
  const extra = path.join(codex, 'notes.txt');
  fs.writeFileSync(extra, 'keep me');
  assert.match(reject('codex'), /Refusing/);
  assert.equal(fs.readFileSync(extra, 'utf8'), 'keep me');
  fs.unlinkSync(extra);
  const local = path.join(codex, 'SKILL.md');
  fs.writeFileSync(local, 'edited');
  assert.match(reject('codex'), /Refusing/);
  assert.equal(fs.readFileSync(local, 'utf8'), 'edited');
});
