import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { openPlan, createPlan } from './lib/store.mjs';
import { main } from './mcp.mjs';

const script = fileURLToPath(new URL('./mcp.mjs', import.meta.url));
const folder = fileURLToPath(new URL('./example/plan', import.meta.url));
const plan = openPlan(folder).load();
const host = 'https://plan-example.vercel.app';
const secret = 'test-only-protection-value';
const rpc = (method, params, id) => ({ jsonrpc: '2.0', method, params, id });
const tool = (name, args = {}) => rpc('tools/call', { name: `plan_${name}`, arguments: args });
const text = (reply) => reply.result.content[0].text;
const value = (reply) => {
  assert.ok(!reply.result.isError, text(reply));
  return JSON.parse(text(reply));
};

async function invoke(args, lines = []) {
  const child = spawn(process.execPath, [script, ...args], {
    env: { ...process.env, VERCEL_AUTOMATION_BYPASS_SECRET: secret }, timeout: 10000,
  });
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', (s) => { stdout += s; });
  child.stderr.setEncoding('utf8').on('data', (s) => { stderr += s; });
  child.stdin.end(lines.map((l, id) => typeof l === 'string' ? l : JSON.stringify({ ...l, id: l.id ?? id })).join('\n') + '\n');
  const [status] = await once(child, 'close');
  assert.equal(status, 0, stderr);
  assert.equal(stderr, '');
  assert.ok(!stdout.includes(secret));
  return stdout.trim();
}
async function serve(url, lines) {
  const output = await invoke(['serve', 'test-id', url], lines);
  return output.split('\n').map((line) => JSON.parse(line));
}
async function mock(t, respond) {
  const requests = [];
  const server = createServer(async (req, res) => {
    let raw = '';
    for await (const chunk of req) raw += chunk;
    const body = raw ? JSON.parse(raw) : undefined;
    requests.push({ method: req.method, url: req.url, headers: req.headers, body });
    const data = respond(body, res, requests.length);
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify(data));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => server.close());
  return { url: `http://127.0.0.1:${server.address().port}`, requests };
}
const read = (version = 1) => ({ project: { id: 'test-id', version, errors: [], ...plan } });

test('newline JSON-RPC negotiates MCP, ignores notifications, lists only safe tools and survives malformed input', async () => {
  const responses = await serve('http://127.0.0.1:1', [
    rpc('initialize', { protocolVersion: '2025-06-18' }), JSON.stringify(rpc('notifications/initialized')),
    rpc('ping', {}, 'ping-1'), rpc('tools/list'), '{broken', rpc('missing'), tool('approve'), rpc('ping'),
  ]);
  assert.deepEqual(responses.map((r) => r.id), [0, 'ping-1', 3, null, 5, 6, 7]);
  assert.equal(responses[0].result.protocolVersion, '2025-06-18');
  assert.deepEqual(responses[0].result.capabilities, { tools: {} });
  const { tools } = responses[2].result;
  assert.deepEqual(tools.map((x) => x.name), ['plan_read', 'plan_detail', 'plan_status', 'plan_check', 'plan_milestone_check', 'plan_note', 'plan_ask',
    'plan_claim', 'plan_heartbeat', 'plan_release', 'plan_threads', 'plan_thread_add', 'plan_thread_reply', 'plan_thread_ack',
    'plan_propose_task', 'plan_propose_workstream', 'plan_propose_milestone', 'plan_propose_decision', 'plan_propose', 'plan_propose_roadmap']);
  for (const { inputSchema, annotations } of tools) {
    assert.equal(inputSchema.additionalProperties, false);
    assert.equal(inputSchema.required.includes('version'), !annotations.readOnlyHint);
  }
  assert.deepEqual(responses.slice(3, 6).map((x) => x.error.code), [-32700, -32601, -32602]);
  assert.deepEqual(responses.at(-1).result, {});
});

test('overview is compact, detail includes checks, each change maps to exactly one scoped operation', async (t) => {
  let version = 1;
  const { url, requests } = await mock(t, (body) => body ? { result: {}, version: ++version } : read(version));
  const id = 'DATA-01';
  const changes = [
    ['status', { id, agent: 'builder', status: 'doing' }, { op: 'task.update', id, agent: 'builder', patch: { agent: 'builder', status: 'doing' } }],
    ['check', { id, index: 0, state: 'pass', note: 'Ran tests' }, 'check.set'],
    ['claim', { id, agent: 'builder', sessionUrl: 'https://example.org/test' }, 'task.claim'],
    ['heartbeat', { id, agent: 'builder' }, 'task.heartbeat'],
    ['release', { id, agent: 'builder' }, 'task.release'],
    ['milestone_check', { id: 'M1', index: 0, state: 'pass', note: 'Proof' }, 'milestone.check'],
    ['thread_add', { ref: id, text: 'Question', needsOwner: true }, 'thread.add'],
    ['thread_reply', { id: 'thread', text: 'More' }, 'thread.reply'],
    ['thread_ack', { id: 'thread' }, 'thread.ack'],
    ['propose', { title: 'Batch', changes: [{ op: 'task.update', id, patch: { scope: 'later' } }] }, 'proposal.create'],
    ['note', { ref: 'plan', text: 'Verified' }, 'note.add'],
    ['ask', { ref: id, text: 'Which device?' }, 'attention.raise'],
    ['propose_task', { ws: 'UI', title: 'Menu', checks: ['Visible'], deps: [id], size: 'S' }, 'task.add'],
    ['propose_workstream', { id: 'QA', title: 'Testing' }, 'ws.add'],
    ['propose_milestone', { title: 'Release', goal: 'Ship', exit: ['Live'] }, 'milestone.add'],
    ['propose_decision', { title: 'Platform', by: 'M1', options: [{ id: 'a', label: 'Mac' }, { id: 'b', label: 'PC' }], rec: 'a' }, 'decision.add'],
    ['status', { id, agent: '' }, { op: 'task.update', id, patch: { agent: null } }],
  ];
  const lines = changes.flatMap(([name, fields], i) => [i === 1 ? tool('detail', { ref: id }) : tool('read'), tool(name, { version: i + 1, ...fields })]);
  const replies = (await serve(url, lines)).map(value);
  assert.equal(replies[0].workstreams[0].tasks[0].checks, undefined);
  assert.deepEqual(replies[2].item, plan.workstreams[0].tasks[0]);
  assert.equal(requests.length, lines.length);
  for (const req of requests) {
    assert.equal(req.url, '/api/agent?p=test-id');
    assert.ok(!req.headers['x-vercel-protection-bypass']);
  }
  changes.forEach(([, fields, op], i) => {
    assert.equal(requests[2 * i].method, 'GET');
    assert.equal(requests[2 * i].headers['x-plan-activity'], 'recent');
    const post = requests[2 * i + 1];
    assert.equal(post.method, 'POST');
    assert.equal(post.headers['content-type'], 'application/json');
    assert.deepEqual(post.body, { version: i + 1, ...(typeof op === 'string' ? { op, ...fields } : op) });
    assert.equal(replies[2 * i + 1].version, i + 2);
  });
});

test('version must be read; stale writes are never retried; extra fields and injected operations are blocked', async (t) => {
  const { url, requests } = await mock(t, (body, res, n) => {
    if (!body) return read(n === 1 ? 'v1' : 'v2');
    if (n === 2) { res.statusCode = 409; return { error: secret }; }
    return { result: {}, version: 'v3' };
  });
  const change = (version, fields) => tool('note', { version, ref: 'plan', text: 'hello', ...fields });
  const replies = await serve(url, [change('v1'), tool('read'), change(), change('v2'), change('v1', { op: 'plan.approve' }),
    change('v1', { by: 'you' }), tool('status', { version: 'v1', id: 'DATA-01', patch: { scope: 'cut' } }),
    tool('check', { version: 'v1', id: 'DATA-01', index: -1, state: 'pass' }), change('v1'), change('v1'), tool('read'), change('v2'), change('v3')]);
  for (const i of [0, 2, 3, 4, 5, 6, 7, 8, 9, 12]) assert.equal(replies[i].result.isError, true);
  assert.match(text(replies[8]), /409.*Read again/);
  assert.equal(value(replies[11]).version, 'v3');
  assert.deepEqual(requests.map((r) => r.method), ['GET', 'POST', 'GET', 'POST']);
});

test('import uses openPlan defaults and only posts the four plan fields', async (t) => {
  const { url, requests } = await mock(t, () => ({ id: 'fresh' }));
  assert.equal(await invoke(['import', folder, url]), 'fresh');
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, '/api/create');
  assert.equal(requests[0].method, 'POST');
  assert.deepEqual(requests[0].body, { import: plan });
  assert.ok(!requests[0].headers['x-vercel-protection-bypass']);
});

test('import validates raw fields before defaults hide errors, without sending a bad plan', async t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'plan-import-'));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.cpSync(folder, tmp, { recursive: true });
  const ws = structuredClone(plan.workstreams[0]);
  ws.tasks[0].status = 'missing';
  fs.writeFileSync(path.join(tmp, 'workstreams', 'DATA.json'), JSON.stringify(ws));
  const { url, requests } = await mock(t, () => ({ id: 'wrong' }));
  await assert.rejects(main(['import', tmp, url]), /plan validate/);
  assert.equal(requests.length, 0);
});

test('registration uses an absolute command, one project and no shell or saved credentials', async () => {
  for (const client of ['codex', 'claude']) {
    let command;
    await main(['install', client, 'abc_123', `${host}/`], (...args) => { command = args; return { status: 0 }; });
    const scope = client === 'claude' ? ['--scope', 'local', '--transport', 'stdio'] : [];
    assert.equal(command[0], client);
    assert.deepEqual(command[1], ['mcp', 'add', ...scope, 'plan-abc_123', '--', process.execPath, script, 'serve', 'abc_123', host]);
    assert.ok(!command[2].shell);
  }
  for (const bad of ['http://abc.vercel.app', 'https://vercel.app', 'https://abc.vercel.app.invalid', 'http://localhost',
    'https://user@abc.vercel.app', 'https://abc.vercel.app:444', 'http://127.1', `${host}/bad`, `${host}?key=x`, `${host}#frag`]) {
    await assert.rejects(main(['install', 'codex', 'abc', bad], assert.fail), /origin/);
  }
  await assert.rejects(main(['install', 'codex', 'abc&extra', host], assert.fail), /project ID/);
});

test('Vercel curl receives the full URL and stdin, bypass fetch prohibits redirects', async (t) => {
  const prev = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  t.after(() => {
    if (prev === undefined) delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
    else process.env.VERCEL_AUTOMATION_BYPASS_SECRET = prev;
  });
  delete process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  const args = ['import', folder, host];
  const result = await main(args, (cmd, argv, options) => {
    assert.equal(cmd, 'vercel');
    assert.deepEqual(argv.slice(0, 6), ['curl', `${host}/api/create`, '--yes', '--', '--silent', '--show-error']);
    assert.ok(argv.includes('@-'));
    assert.ok(!argv.join(' ').includes(plan.meta.name));
    assert.deepEqual(JSON.parse(options.input), { import: plan });
    return { status: 0, stdout: '{"id":"fresh"}\n201' };
  });
  assert.equal(result, 'fresh');
  await assert.rejects(main(args, () => ({ status: 0, stdout: `${secret}\n409` })), /409: Stale/);
  await assert.rejects(main(args, () => ({ status: 1, stderr: secret })), (e) => !e.message.includes(secret));
  process.env.VERCEL_AUTOMATION_BYPASS_SECRET = secret;
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    assert.equal(url, `${host}/api/create`);
    assert.equal(init.redirect, 'error');
    assert.equal(init.headers['x-vercel-protection-bypass'], secret);
    assert.deepEqual(JSON.parse(init.body), { import: plan });
    return Response.json({ id: 'direct' });
  });
  assert.equal(await main(args, assert.fail), 'direct');
});

test('reads refuse redirects and other projects, invalidate old versions and never expose the body', async (t) => {
  const { url, requests } = await mock(t, (_body, res, n) => {
    if (n === 1) return read();
    if (n === 2) return { project: { ...read().project, id: 'another', meta: { ...plan.meta, pitch: secret } } };
    if (n === 3) {
      res.statusCode = 307;
      res.setHeader('location', '/other');
      return {};
    }
    return { error: secret };
  });
  const results = await serve(url, [tool('read'), tool('read'), tool('note', { ref: 'plan', text: 'test', version: 1 }), tool('read')]);
  assert.equal(value(results[0]).id, 'test-id');
  assert.match(text(results[1]), /Wrong project/);
  assert.match(text(results[2]), /fresh plan_read/);
  assert.equal(results[3].result.isError, true);
  assert.deepEqual(requests.map((r) => r.url), Array(3).fill('/api/agent?p=test-id'));
});

function localFixture(t) {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan local-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'plan');
  fs.cpSync(folder, dir, { recursive: true });
  return { root, store: openPlan(dir) };
}
async function local(root, lines) {
  return (await invoke(['local', root], lines)).split('\n').map(line => JSON.parse(line));
}

test('local install targets only the selected project, supports spaces and exports portable client config', async t => {
  const { root } = localFixture(t);
  await assert.rejects(main(['local', '.']), /absolute/);
  const config = JSON.parse(await main(['install-local', 'json', root], assert.fail));
  const [[name, value]] = Object.entries(config.mcpServers);
  assert.deepEqual(value, { command: process.execPath, args: [script, 'local', root] });
  for (const client of ['claude', 'codex']) {
    await main(['install-local', client, root], (cmd, args, options) => {
      assert.equal(options.cwd, root);
      assert.equal(cmd, client);
      assert.deepEqual(args.slice(-6), [name, '--', process.execPath, script, 'local', root]);
      assert.ok(!options.shell);
      return { status: 0 };
    });
  }
});

test('local MCP rejects owner actions even in proposal batches and stages all scope writes', async t => {
  const { root, store } = localFixture(t);
  const propose = change => tool('propose', { version: 0, title: 'Scope', changes: [change] });
  const add = tool('propose_task', { version: 0, ws: 'DATA', title: 'Another task' });
  const replies = await local(root, [add, tool('read'), tool('approve'), propose({ op: 'plan.start' }),
    propose({ op: 'ws.update', id: 'DATA', patch: { approved: true } }),
    propose({ op: 'task.update', id: 'DATA-01', patch: { status: 'done' } }),
    tool('release', { version: 0, id: 'DATA-01', agent: 'x', force: true }),
    add, add, tool('read'), tool('propose', { version: 1, title: 'Move', changes: [{ op: 'task.update', id: 'DATA-02', patch: { title: 'Revised title' } }] })]);
  for (const i of [0, 3, 4, 5, 6, 8]) assert.equal(replies[i].result.isError, true);
  assert.equal(replies[2].error.code, -32602);
  assert.equal(value(replies[1]).version, 0);
  assert.equal(value(replies[7]).version, 1);
  assert.equal(value(replies[10]).version, 2);
  const s = store.load();
  assert.equal(s.meta.proposals.length, 2);
  assert.deepEqual(s.workstreams, plan.workstreams);
});

test('local MCP carries the claim holder through checks and task reports', async t => {
  const { root, store } = localFixture(t);
  store.apply({ op: 'plan.approveAll' });
  store.apply({ op: 'plan.start' });
  const who = { id: 'DATA-01', agent: 'dev' };
  const writes = [['claim', who], ['heartbeat', who], ['release', who], ['claim', who],
    ...[0, 1].map(index => ['check', { ...who, index, state: 'pass', note: 'Ran test' }]), ['status', { ...who, status: 'done' }]];
  const lines = writes.flatMap(([name, args], i) => [tool('read'), tool(name, { ...args, version: 2 + i })]);
  const replies = (await local(root, [...lines, tool('read')])).map(value);
  assert.equal(replies[0].workstreams[0].tasks[0].ready, true);
  assert.equal(replies.at(-1).workstreams[0].tasks[0].verified, true);
});

test('local MCP cannot overwrite a concurrent store change with a previously read revision', async t => {
  const { root, store } = localFixture(t);
  const child = spawn(process.execPath, [script, 'local', root], { timeout: 10000 });
  t.after(() => child.kill());
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  async function send(request, id) {
    child.stdin.write(JSON.stringify({ ...request, id }) + '\n');
    return JSON.parse((await lines.next()).value);
  }
  assert.equal(value(await send(tool('read'), 1)).version, 0);
  store.apply({ op: 'note.add', ref: 'plan', text: 'Someone else' });
  const write = tool('note', { ref: 'plan', text: 'Stale', version: 0 });
  assert.match(text(await send(write, 2)), /409.*Read again/);
  assert.match(text(await send(write, 3)), /fresh plan_read/);
  assert.equal(value(await send(tool('threads'), 4)).threads.some(t => t.title === 'Someone else'), true);
  assert.equal(store.load().meta.notes.length, 1);
  child.stdin.end();
});

test('local roadmap proposals reject injected approval and install only after owner acceptance', async t => {
  const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-draft-')));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'plan');
  createPlan(dir, 'New');
  const store = openPlan(dir);
  const snapshot = {
    meta: { name: 'Draft', pitch: 'A small app', milestones: [{ id: 'M1', title: 'Build', goal: 'Launch', exit: ['Opens'] }] },
    workstreams: [{ id: 'UI', title: 'Screens', tasks: [{ id: 'UI-01', title: 'Home', milestone: 'M1', checks: ['Opens'] }] }],
  };
  const submit = snapshot => tool('propose_roadmap', { version: 0, snapshot });
  const replies = await local(root, [tool('read'), submit({ ...snapshot, meta: { ...snapshot.meta, running: true } }),
    submit(snapshot), tool('read'), tool('accept', { version: 1 })]);
  assert.equal(replies[1].result.isError, true);
  const { id } = value(replies[2]).result;
  assert.equal(value(replies[3]).workstreams.length, 0);
  assert.equal(replies[4].error.code, -32602);
  assert.equal(store.load().workstreams.length, 0);
  store.apply({ op: 'proposal.accept', id });
  const accepted = store.load();
  assert.equal(accepted.workstreams[0].tasks[0].id, 'UI-01');
  assert.equal(accepted.meta.approval.approved, false);
  assert.equal(accepted.meta.running, false);
});
