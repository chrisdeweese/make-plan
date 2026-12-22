#!/usr/bin/env node
// Local stdio adapter. The server owns authorization, validation and atomic version checks.
import { spawnSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { realpathSync, existsSync } from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { getThreads } from './public/threads.js';
import { withLock, recoverLocked } from './lib/files.mjs';
import { FOLDER } from './lib/projects.mjs';
import { readyTasks, isStale, isVerified, executionBlock } from './public/rules.js';
import { openPlan, isUserError, STATUSES, CHECK_STATES, SIZES, SCOPES } from './lib/store.mjs';

const script = fileURLToPath(import.meta.url);
const usage = `Usage:
  node mcp.mjs local /absolute/project/root
  node mcp.mjs install-local codex|claude|json /absolute/project/root
  node mcp.mjs install codex|claude PROJECT_ID https://HOST.vercel.app
  node mcp.mjs serve PROJECT_ID https://HOST.vercel.app
  node mcp.mjs import /path/to/plan https://HOST.vercel.app`;
class Failure extends Error {}
function fail(message) { throw new Failure(message); }
const message = (e) => e instanceof Failure || isUserError(e) ? e.message : 'Plan request failed. Check the deployment and read again.';
const record = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const validVersion = (v) => Number.isSafeInteger(v) || (typeof v === 'string' && v.trim().length > 0);

function projectId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_][a-zA-Z0-9_-]{0,127}$/.test(id)) fail('Expected a project ID.');
  return id;
}
function origin(host) {
  // Match the literal input too: URL alone normalizes aliases for loopback and dot segments.
  if (!/^https:\/\/(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+vercel\.app\/?$/i.test(host) &&
      !/^http:\/\/127\.0\.0\.1(?::\d{1,5})?\/?$/.test(host)) fail('Use an HTTPS *.vercel.app origin or HTTP 127.0.0.1 for tests.');
  try { return new URL(host).origin; } catch { fail('Invalid Plan origin.'); }
}

// Never print child output, HTTP error bodies, request data or credentials on an error path.
function curl(url, body, run) {
  const args = ['curl', url, '--yes', '--', '--silent', '--show-error', '--max-time', '25', '--max-redirs', '0',
    '--write-out', '\\n%{http_code}'];
  if (body !== undefined) args.push('--request', 'POST', '--header', 'Content-Type: application/json', '--data-binary', '@-');
  else args.push('--header', 'X-Plan-Activity: recent');
  const child = run('vercel', args, { input: body, encoding: 'utf8', timeout: 35000, maxBuffer: 16 * 1024 * 1024 });
  if (child.status !== 0) fail('Vercel request failed. Check the Vercel CLI and sign in with vercel login.');
  const match = /\n(\d{3})\s*$/.exec(child.stdout);
  if (!match) fail('Expected an HTTP status from vercel curl. Check the Vercel CLI version.');
  return { status: Number(match[1]), text: child.stdout.slice(0, match.index) };
}
async function request(url, data, run) {
  const body = data === undefined ? undefined : JSON.stringify(data);
  const local = url.startsWith('http://127.0.0.1');
  const secret = !local && process.env.VERCEL_AUTOMATION_BYPASS_SECRET;
  let status, text;
  if (local || secret) {
    const headers = {};
    if (secret) headers['x-vercel-protection-bypass'] = secret;
    if (body !== undefined) headers['content-type'] = 'application/json';
    else headers['x-plan-activity'] = 'recent';
    const response = await fetch(url, { method: body === undefined ? 'GET' : 'POST', headers, body,
      redirect: 'error', signal: AbortSignal.timeout(30000) });
    status = response.status;
    if (response.ok) text = await response.text();
  } else {
    ({ status, text } = curl(url, body, run));
  }
  if (status === 409) fail('409: Stale version. Read again with plan_read or plan_detail and review the changes before retrying.');
  if (status === 401 || status === 403) fail(`HTTP ${status}: Check Vercel sign-in and deployment access.`);
  if (status === 423) fail('This plan is archived. Ask the owner to restore it before editing.');
  if (status < 200 || status >= 300) fail(`Plan returned HTTP ${status}. Check the project and input, then read again.`);
  let result;
  try { result = JSON.parse(text); } catch { fail('Expected JSON from Plan. Check deployment access.'); }
  if (!record(result)) fail('Invalid Plan response.');
  return result;
}

// Use the same closed schemas to advertise and validate tools. Never accept an arbitrary op or patch.
const string = (maxLength = 4000) => ({ type: 'string', minLength: 1, maxLength });
const choice = (values) => ({ type: 'string', enum: values });
const array = (items, minItems = 0) => ({ type: 'array', items, minItems });
const object = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false });
const version = { type: ['integer', 'string'], description: 'Version from the latest plan_read or plan_detail. Read again after each change.' };
const id = string(80);
const title = string(120);
const ref = { ...id, description: 'plan, workstream ID or task ID' };
const option = object({ id: string(20), label: title, detail: string(600) }, ['id', 'label']);

function validate(schema, value, field = 'arguments') {
  const invalid = () => fail(`Invalid ${field}. Check the tool schema.`);
  if (schema === version) { if (!validVersion(value)) invalid(); return; }
  if (schema.oneOf) {
    const variant = schema.oneOf.find(s => s.properties.op.enum.includes(value?.op));
    if (!variant) invalid();
    return validate(variant, value, field);
  }
  switch (schema.type) {
    case 'boolean': if (typeof value !== 'boolean') invalid(); break;
    case 'object':
      if (!record(value)) invalid();
      for (const key of schema.required) if (!Object.hasOwn(value, key)) fail(`Missing ${field}.${key}.`);
      for (const [key, item] of Object.entries(value)) {
        if (!Object.hasOwn(schema.properties, key)) fail(`Unexpected field in ${field}.`);
        validate(schema.properties[key], item, `${field}.${key}`);
      }
      break;
    case 'string':
      if (typeof value !== 'string' || (schema.minLength && !value.trim()) || (schema.maxLength && value.length > schema.maxLength) ||
          (schema.enum && !schema.enum.includes(value)) || (schema.pattern && !new RegExp(schema.pattern).test(value))) invalid();
      break;
    case 'integer': if (!Number.isSafeInteger(value) || value < schema.minimum) invalid(); break;
    case 'array':
      if (!Array.isArray(value) || value.length < schema.minItems) invalid();
      value.forEach((item, i) => validate(schema.items, item, `${field}[${i}]`));
      break;
    default: invalid();
  }
}

const tools = new Map();
function tool(name, description, inputSchema, operation) {
  const annotations = { readOnlyHint: !operation, destructiveHint: false, openWorldHint: false };
  tools.set(name, { definition: { name, description, inputSchema, annotations }, operation });
}
function change(name, description, properties, required, op) {
  tool(name, description, object({ version, ...properties }, ['version', ...required]),
    typeof op === 'string' ? (args) => ({ op, ...args }) : op);
}
tool('plan_read', 'Read an overview, approvals, tasks, open questions and decisions. Get the version before a change.', object({}));
tool('plan_detail', 'Read a task with checks and notes, a workstream, milestone or decision by ID, or use plan for metadata or activity for recent history.',
  object({ ref: id }, ['ref']));
change('plan_status', 'Report task progress. Omit status to assign only; an empty agent clears the assignment.',
  { id, status: choice(STATUSES), agent: { type: 'string', maxLength: 60 } }, ['id'], ({ id, version, ...patch }) => {
    if (!Object.keys(patch).length) fail('Supply status or agent.');
    if (patch.agent === '' || (!('agent' in patch) && ['done', 'planned'].includes(patch.status))) patch.agent = null;
    return { version, op: 'task.update', id, patch, ...(patch.agent && { agent: patch.agent }) };
  });
const check = { id, agent: string(60), index: { type: 'integer', minimum: 0 }, state: choice(CHECK_STATES), note: string(600) };
const agent = string(60);
const sessionUrl = { ...string(2000), pattern: '^https?://[^\\s]+$' };
change('plan_check', 'Report one task check by zero-based index. Include evidence in note and the claim holder in agent.', check, ['id', 'index', 'state'], 'check.set');
change('plan_milestone_check', 'Report a milestone exit check by zero-based index. Include evidence in note.', check, ['id', 'index', 'state'], 'milestone.check');
change('plan_note', 'Add a note to the plan, workstream or task.', { ref, text: string() }, ['ref', 'text'], 'note.add');
change('plan_ask', 'Raise a question for the owner, optionally linked to an item.', { ref, text: string(1000) }, ['text'], 'attention.raise');
change('plan_claim', 'Claim one ready task after the owner approves and starts the plan.', { id, agent, sessionUrl }, ['id', 'agent'], 'task.claim');
change('plan_heartbeat', 'Renew your active task claim.', { id, agent }, ['id', 'agent'], 'task.heartbeat');
change('plan_release', 'Release your claim on a task.', { id, agent }, ['id', 'agent'], 'task.release');
tool('plan_threads', 'Read discussions, optionally filtered by reference.', object({ ref }));
change('plan_thread_add', 'Start a discussion. Set needsOwner for a question requiring owner input.',
  { ref, text: string(), title, needsOwner: { type: 'boolean' }, sessionUrl }, ['ref', 'text'], 'thread.add');
change('plan_thread_reply', 'Reply to a discussion using its thread ID.', { id, text: string() }, ['id', 'text'], 'thread.reply');
change('plan_thread_ack', 'Acknowledge a discussion using its thread ID.', { id }, ['id'], 'thread.ack');

// A batch can contain scope edits, never an arbitrary op, approval or build action.
const wsId = { ...string(6), pattern: '^[A-Z][A-Z0-9]{1,5}$' };
const workstream = { title: string(80), summary: string(600) };
const capability = { title, summary: string(600) };
const scope = choice(SCOPES);
const task = { title, desc: string(), milestone: id, size: choice(SIZES), deps: array(id), checks: array(string(400)), capability: id };
const milestone = { title: string(80), goal: string(300), exit: array(string(300), 1) };
const decision = { title, why: string(1000), by: id, ws: array(id), options: array(option, 2), rec: string(20), reason: string(1000) };
const brief = { name: title, pitch: string(), pillars: array(object({ title: string(200), text: string() }, ['title'])) };
const additions = [
  ['task', 'task.add', { ws: wsId, ...task }, ['ws', 'title']],
  ['workstream', 'ws.add', { id: wsId, ...workstream }, ['id', 'title']],
  ['milestone', 'milestone.add', milestone, ['title', 'goal', 'exit']],
  ['decision', 'decision.add', decision, ['title', 'options', 'rec']],
];
for (const [name, op, fields, required] of additions) {
  change('plan_propose_' + name, 'Propose a new ' + name + ' for owner review. Does not change the live plan.', fields, required, op);
}
const edit = (op, fields, required = Object.keys(fields)) => object({ op: choice([op]), ...fields }, ['op', ...required]);
const changes = { oneOf: [
  ...additions.map(([, op, fields, required]) => edit(op, fields, required)),
  edit('task.update', { id, patch: object({ ...task, scope }) }), edit('task.delete', { id }),
  edit('ws.update', { id: wsId, patch: object(workstream) }), edit('milestone.update', { id, patch: object(milestone) }),
  edit('capability.scope', { id, scope }), edit('capability.add', capability, ['title']), edit('plan.update', brief, []),
] };
change('plan_propose', 'Stage a batch of scope edits together for owner review.', { title, changes: array(changes, 1) }, ['title', 'changes'], 'proposal.create');
const draft = object({
  meta: object({ ...brief, brief: object({ who: string(), problem: string(), outcome: string(), constraints: string(), excluded: string() }),
    milestones: array(object({ id, ...milestone }, ['id', 'title', 'goal', 'exit']), 1),
    capabilities: array(object({ id, ...capability, scope }, ['id', 'title'])) }, ['name', 'pitch', 'milestones']),
  workstreams: array(object({ id: wsId, ...workstream, tasks: array(object({ id, ...task }, ['id', 'title', 'milestone', 'checks'])) }, ['id', 'title', 'tasks']), 1),
  decisions: array(object({ id, ...decision }, ['id', 'title', 'options', 'rec'])),
}, ['meta', 'workstreams']);
change('plan_propose_roadmap', 'Stage a complete draft for an empty project. Only the owner can install it.', { snapshot: draft }, ['snapshot'], 'roadmap.propose');

const openNotes = (notes = []) => notes.filter((n) => !n.resolved).length;
function overview(project) {
  const { id, version, meta, workstreams, decisions, errors } = project;
  const ready = new Set(readyTasks(project).map(t => t.id));
  return {
    id, version, name: meta.name, archived: !!meta.archived, pitch: meta.pitch, approval: meta.approval, errors,
    openNotes: openNotes(meta.notes), attention: meta.attention, running: !!meta.running, blocked: executionBlock(project),
    capabilities: meta.capabilities, concurrency: meta.concurrency,
    threads: getThreads(project).map(({ id, title, ref, needsOwner, resolvedAt }) => ({ id, title, ref, needsOwner, resolvedAt })),
    proposals: (meta.proposals || []).map(({ id, title, state = 'pending' }) => ({ id, title, state })),
    milestones: meta.milestones.map(({ id, title, goal }) => ({ id, title, goal })),
    decisions: decisions.map(({ id, title, by, rec, answer }) => ({ id, title, by, rec, answer: answer?.option || null })),
    workstreams: workstreams.map(({ id, title, approved, notes, tasks }) => ({
      id, title, approved, openNotes: openNotes(notes),
      tasks: tasks.map(t => ({
        id: t.id, title: t.title, milestone: t.milestone, status: t.status, scope: t.scope, agent: t.agent,
        openNotes: openNotes(t.notes), ready: ready.has(t.id), verified: isVerified(t), stale: isStale(t), leaseUntil: t.leaseUntil,
      })),
    })),
  };
}
function detail({ id, version, meta, workstreams, decisions, activity }, ref) {
  const item = ref === 'plan' ? meta : ref === 'activity' ? activity.slice(0, 30) :
    [...workstreams, ...workstreams.flatMap((w) => w.tasks), ...meta.milestones, ...decisions, ...getThreads({ meta, workstreams, decisions }), ...(meta.proposals || [])].find((v) => v.id === ref);
  if (!item) fail('Unknown reference. Use plan_read to find IDs.');
  return { id, version, ref, item };
}

function localProject(input) {
  if (!path.isAbsolute(input)) fail('Use the absolute project root containing plan/.');
  let root, dir;
  try {
    root = realpathSync(input);
    dir = realpathSync(path.join(root, FOLDER));
  } catch { fail('No local plan found. Run plan init in the project first.'); }
  if (dir !== path.join(root, FOLDER) || !existsSync(path.join(dir, 'meta.json'))) fail('Expected a local plan/ directory with meta.json.');
  // No registry, credentials or ambient project selection. Distinguish clones with equal basenames.
  const name = path.basename(root).toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 36) || 'project';
  const id = name + '-' + createHash('sha256').update(root).digest('hex').slice(0, 8);
  const store = openPlan(dir);
  const send = (operation) => {
    if (!operation) {
      const project = withLock(dir, () => {
        recoverLocked(dir);
        return store.load({ activityLimit: 30, withErrors: true });
      });
      const version = project.meta.revision ?? 0;
      if (!Number.isSafeInteger(version) || version < 0) fail('Invalid local plan revision. Check plan/meta.json.');
      return { project: { ...project, id, version } };
    }
    const { version, ...op } = operation;
    // The store compares expectedRevision inside its write lock. Never check then write separately.
    let result;
    try { result = store.apply({ ...op, actor: 'agent', expectedRevision: version }); }
    catch (err) {
      if (isUserError(err) && /plan changed/i.test(err.message)) fail('409: Stale version. Read again before retrying.');
      throw err;
    }
    return { result, version: version + 1 };
  };
  return { root, id, send };
}

function session(projectId, send) {
  let lastRead;
  return async (tool, args) => {
    validate(tool.definition.inputSchema, args);
    if (!tool.operation) {
      lastRead = undefined;
      const { project } = await send();
      if (project?.id !== projectId || !validVersion(project.version)) fail('Wrong project or missing version in Plan response.');
      const name = tool.definition.name;
      const result = name === 'plan_read' ? overview(project) : name === 'plan_threads'
        ? { id: projectId, version: project.version, threads: getThreads(project).filter(t => !args.ref || t.ref === args.ref) }
        : detail(project, args.ref);
      lastRead = project.version;
      return result;
    }
    if (args.version !== lastRead) fail('Use the version from a fresh plan_read or plan_detail before changing this project.');
    const operation = tool.operation(args);
    // A timeout can still mean the write committed. Never retry or promote a returned version to a read.
    lastRead = undefined;
    const { result, version } = await send(operation);
    if (!validVersion(version) || result === undefined) fail('Unconfirmed change. Read again before retrying.');
    return { result, version };
  };
}

const protocols = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const content = (text) => ({ content: [{ type: 'text', text }] });
async function respond(rpc, call) {
  const id = rpc?.id;
  const error = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
  const ok = (result) => ({ jsonrpc: '2.0', id, result });
  if (!record(rpc) || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string' ||
      !(id === undefined || typeof id === 'string' || Number.isSafeInteger(id))) {
    return { ...error(-32600, 'Invalid request'), id: null };
  }
  if (id === undefined) return; // Notifications do not trigger actions or responses.
  const { params } = rpc;
  switch (rpc.method) {
    case 'initialize':
      return ok({ protocolVersion: protocols.includes(params?.protocolVersion) ? params.protocolVersion : protocols[0],
        capabilities: { tools: {} }, serverInfo: { name: 'plan', version: '1.0.0' },
        instructions: 'Read before every change. Use only the version just read. Claim a ready task before working. Scope changes are proposals. Only the owner may approve, answer decisions or start the build.' });
    case 'ping': return ok({});
    case 'tools/list': return ok({ tools: Array.from(tools.values(), (t) => t.definition) });
    case 'tools/call': {
      const tool = tools.get(params?.name);
      if (!tool) return error(-32602, 'Unknown tool');
      try {
        const value = await call(tool, params.arguments === undefined ? {} : params.arguments);
        return ok(content(JSON.stringify(value)));
      } catch (e) { return ok({ ...content(message(e)), isError: true }); }
    }
    default: return error(-32601, 'Method not found');
  }
}
async function serve(call) {
  const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
  // Process requests in order so two writes cannot consume the same read.
  for await (const line of lines) {
    if (!line.trim()) continue;
    let rpc, response;
    try { rpc = JSON.parse(line); }
    catch { response = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
    response ??= await respond(rpc, call);
    if (response) process.stdout.write(JSON.stringify(response) + '\n');
  }
}

export async function main(args, run = spawnSync) {
  const [cmd, a, b, c] = args;
  if (cmd === 'local' && args.length === 2) {
    const { id, send } = localProject(a);
    return serve(session(id, send));
  }
  if (cmd === 'serve' && args.length === 3) {
    const id = projectId(a);
    const url = `${origin(b)}/api/agent?p=${encodeURIComponent(id)}`;
    return serve(session(id, operation => request(url, operation, run)));
  }
  const local = cmd === 'install-local';
  if ((local && args.length === 3 || cmd === 'install' && args.length === 4) && ['codex', 'claude', 'json'].includes(a)) {
    const project = local ? localProject(b) : { id: projectId(b) };
    const name = 'plan-' + project.id;
    const argv = local ? [script, 'local', project.root] : [script, 'serve', project.id, origin(c)];
    if (a === 'json') return JSON.stringify({ mcpServers: { [name]: { command: process.execPath, args: argv } } }, null, 2);
    const scope = a === 'claude' ? ['--scope', 'local', '--transport', 'stdio'] : [];
    const command = ['mcp', 'add', ...scope, name, '--', process.execPath, ...argv];
    const child = run(a, command, { stdio: 'ignore', timeout: 30000, ...(local && { cwd: project.root }) });
    if (child.status !== 0) fail(`Could not register ${name}. Check ${a} mcp list and the CLI installation.`);
    return `Registered ${name} with ${a}.`;
  }
  if (cmd === 'import' && args.length === 3) {
    const url = `${origin(b)}/api/create`;
    let data;
    try { data = openPlan(a).load({ fullActivity: true, withErrors: true }); } catch { fail('Could not load this plan. Check the folder and its JSON files.'); }
    if (data.errors.length) fail('The plan has errors. Run plan validate in the project and fix them before importing.');
    const { meta, workstreams, decisions, activity } = data;
    const { id } = await request(url, { import: { meta, workstreams, decisions, activity } }, run);
    return projectId(id);
  }
  if (['help', '--help', '-h'].includes(cmd)) return usage;
  fail(usage);
}
if (process.argv[1] && realpathSync(process.argv[1]) === script) {
  try {
    const output = await main(process.argv.slice(2));
    if (output) console.log(output);
  } catch (e) {
    console.error(message(e));
    process.exitCode = 1;
  }
}
