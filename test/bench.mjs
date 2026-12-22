// Run with npm run bench. Synthetic plans, warm file cache, no network or real project list.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPlan } from '../lib/store.mjs';
import { fixture } from './hosted-fixture.mjs';
import { service } from '../hosted.mjs';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-bench-'));
const plan = openPlan(dir);
const data = openPlan(fileURLToPath(new URL('../example/plan/', import.meta.url))).load();
const entry = { at: '2026-01-01T00:00:00.000Z', by: 'agent', ref: 'DATA-01', text: 'x'.repeat(80) };

async function measure(label, run) {
  await run();
  const samples = [];
  for (let i = 0; i < 9; i++) {
    const start = performance.now();
    await run();
    samples.push(performance.now() - start);
  }
  console.log(`${label.padEnd(38)} ${samples.sort((a, b) => a - b)[4].toFixed(2)} ms`);
}

try {
  console.log(`Node ${process.version} · median of 9 runs after 1 warmup`);
  fs.cpSync(new URL('../example/plan/', import.meta.url), dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'activity.jsonl'), (JSON.stringify(entry) + '\n').repeat(100000));
  await measure('Local feed, 100,000 entries', () => assert.equal(plan.load().activity.length, 300));

  const tasks = Array.from({ length: 2500 }, (_, i) => ({
    id: `LOAD-${i + 1}`, title: 'Test', milestone: 'M1', desc: 'Test', checks: ['Pass'],
    deps: i === 2499 ? [] : [`LOAD-${i + 2}`],
  }));
  fs.writeFileSync(path.join(dir, 'workstreams/LOAD.json'), JSON.stringify({ id: 'LOAD', title: 'Load', tasks }));
  await measure('Validate chain of 2,500 tasks', () => assert.deepEqual(plan.validate().errors, []));

  const body = { name: 'Build', tasks: Array.from({ length: 200 }, (_, i) => `Task ${i}`) };
  await measure('Hosted create, 200 tasks', () => fixture().create(body));
  const { db, create, call } = fixture();
  data.activity = Array(12000).fill(entry);
  const id = await create({ import: data });
  let version = 1;
  await measure('Hosted edit, 12,000 prior entries', async () => {
    const next = await call('agent', id, { version, op: 'note.add', ref: 'plan', text: 'Reviewed' });
    assert.equal(next.version, ++version);
  });
  const full = await call('agent', id);
  assert.equal(full.project.activity.length, 12010);
  const recent = await service(db, 'agent', 'GET', id, undefined, { recent: true });
  const size = value => Buffer.byteLength(JSON.stringify(value));
  console.log(`Agent read, full / recent              ${size(full)} / ${size(recent)} bytes`);
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
