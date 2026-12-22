// npm run site:test: disposable local projects and an in-memory hosted dashboard.
// SHOTS=<folder> captures each layout. --bench measures the 2,400-ticket Plan route.
import { spawn } from 'node:child_process';
import http from 'node:http';
import { once } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { endpoint } from '../hosted.mjs';
import { fixture } from './hosted-fixture.mjs';

function findChrome() {
  if (process.env.PLAN_CHROME) return fs.existsSync(process.env.PLAN_CHROME) ? process.env.PLAN_CHROME : null;
  const cache = path.join(os.homedir(), 'Library', 'Caches', 'ms-playwright');
  let builds = [];
  try { builds = fs.readdirSync(cache).map((d) => ({ d, n: Number(/^chromium_headless_shell-(\d+)$/.exec(d)?.[1]) })).filter((b) => b.n > 0).sort((a, b) => b.n - a.n); } catch {}
  for (const { d } of builds) {
    const dir = path.join(cache, d);
    for (const sub of fs.readdirSync(dir)) { const bin = path.join(dir, sub, 'chrome-headless-shell'); if (fs.existsSync(bin)) return bin; }
  }
  for (const name of ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium']) {
    if (fs.existsSync(name)) return name;
  }
  const app = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
  return fs.existsSync(app) ? app : null;
}
const chrome = findChrome();
if (!chrome) {
  console.log('site:test skipped: no Chrome found (set PLAN_CHROME to a chrome or chrome-headless-shell binary)');
  process.exit(process.env.CI || process.env.PLAN_CHROME ? 1 : 0);
}

let failures = 0;
function check(name, ok, detail = '') {
  if (!ok) failures++;
  console.log(`${ok ? 'pass' : 'FAIL'}  ${name}${detail ? ` (${detail})` : ''}`);
  return ok;
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ── Plans to look at ─────────────────────────────────────────────────────
const TMP = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'plan-site-')));
process.env.PLAN_HOME = path.join(TMP, 'home');
const { createPlan, openPlan } = await import('../lib/store.mjs');
const { createLocal } = await import('../lib/local.mjs');
const { demoSnapshot } = await import('../lib/demo.mjs');
const { addProject, planDir } = await import('../lib/projects.mjs');
const { start } = await import('../server.mjs');
const demo = createLocal(demoSnapshot(), true);
const plan = openPlan(planDir(demo));
const server = await start({ host: '127.0.0.1', port: 0, quiet: true });
const at = `http://127.0.0.1:${server.address().port}`;
const hosted = fixture();
const routes = new Map(['state', 'op', 'create'].map(route => [`/api/${route}`, endpoint(route, hosted.db)]));
const responses = [];
const dashboard = http.createServer((req, res) => {
  const handle = routes.get(req.url.split('?')[0]);
  if (!handle) return server.emit('request', req, res);
  res.on('finish', () => responses.push(res.statusCode));
  return handle(req, res);
});
dashboard.listen(0, '127.0.0.1');
await once(dashboard, 'listening');

// ── Chrome over the DevTools protocol, with no dependencies ──────────────
const hostedAt = `http://127.0.0.1:${dashboard.address().port}`;
const errors = [];
async function launch(inProcess = false) {
  const profile = fs.mkdtempSync(path.join(TMP, 'chrome-'));
  const proc = spawn(chrome, ['--headless', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--hide-scrollbars', ...(inProcess ? ['--in-process-gpu'] : []), 'about:blank'], { stdio: ['ignore', 'ignore', 'pipe'] });
  let ws, stderr = '', seq = 0, disconnected;
  const pending = new Map();
  const abort = new AbortController();
  const { promise: failed, reject } = Promise.withResolvers();
  function disconnect(message) {
    if (disconnected) return;
    disconnected = new Error(message);
    reject(disconnected);
    abort.abort();
    for (const request of pending.values()) request.reject(disconnected);
    pending.clear();
  }
  const exited = new Promise(resolve => proc.once('close', resolve));
  proc.once('error', err => disconnect(err.message));
  proc.once('exit', (code, signal) => disconnect(`Chrome exited (${signal || code})`));
  async function close() {
    disconnect('Chrome closed');
    ws?.close();
    if (proc.exitCode === null && !proc.signalCode) proc.kill();
    const kill = setTimeout(() => proc.kill('SIGKILL'), 1000);
    await exited;
    clearTimeout(kill);
  }
  async function cdp(method, params = {}) {
    if (disconnected) throw disconnected;
    const id = ++seq;
    const request = Promise.withResolvers();
    pending.set(id, request);
    const timer = setTimeout(() => request.reject(new Error(`${method} timed out after 15 s`)), 15000);
    try {
      ws.send(JSON.stringify({ id, method, params }));
      return await request.promise;
    } finally { clearTimeout(timer); pending.delete(id); }
  }
  async function connect() {
    const port = await new Promise(resolve => proc.stderr.on('data', chunk => {
      stderr = (stderr + chunk).slice(-4096);
      const match = /DevTools listening on ws:\/\/[^/]+:(\d+)\//.exec(stderr);
      if (match) resolve(match[1]);
    }));
    const response = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, { method: 'PUT', signal: abort.signal });
    const target = await response.json();
    if (disconnected) throw disconnected;
    ws = new WebSocket(target.webSocketDebuggerUrl);
    ws.onerror = ws.onclose = () => disconnect('Chrome DevTools disconnected');
    ws.onmessage = event => {
      const { id, method, params, result, error } = JSON.parse(event.data);
      if (id) {
        const req = pending.get(id);
        if (error) req?.reject(new Error(error.message)); else req?.resolve(result);
      } else if (method === 'Inspector.targetCrashed' || method === 'Inspector.detached') disconnect(method);
      else if (method === 'Runtime.exceptionThrown') errors.push(params.exceptionDetails.exception?.description || params.exceptionDetails.text);
      else if (method === 'Runtime.consoleAPICalled' && params.type === 'error') errors.push(params.args.map(a => a.value ?? a.description).join(' '));
      else if (method === 'Log.entryAdded' && params.entry.level === 'error') errors.push(`${params.entry.text} ${params.entry.url || ''}`);
    };
    await once(ws, 'open');
    for (const domain of ['Runtime', 'Log', 'Page']) await cdp(`${domain}.enable`);
    await cdp('Runtime.evaluate', { expression: 'document.readyState' });
  }
  // The debug port can open even when sandbox initialization kills the renderer.
  const timer = setTimeout(() => disconnect('Chrome did not become ready in 15 s'), 15000);
  try {
    await Promise.race([connect(), failed]);
    return { cdp, close };
  } catch (err) {
    await close();
    if (!inProcess && /GPU process|sandbox initialization|targetCrashed/i.test(stderr + err.message)) {
      console.warn(`Chrome startup failed (${err.message}). Retrying with --in-process-gpu.`);
      return launch(true);
    }
    throw new Error(`Chrome startup failed: ${err.message}\n${stderr}`);
  } finally { clearTimeout(timer); }
}

let browser;
const cdp = (...args) => browser.cdp(...args);
const ev = async expression => {
  const r = await cdp('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
async function waitFor(expression, ms = 5000) {
  const end = Date.now() + ms;
  do {
    try { if (await ev(expression)) return; } catch (err) {
      if (!/context was destroyed|Cannot find context/.test(err.message)) throw err;
    }
    await sleep(40);
  } while (Date.now() < end);
  const page = await ev(`location.hash + ': ' + document.body.innerText.slice(0, 300)`);
  throw new Error(`Timed out waiting for ${expression}\n${page}`);
}
const q = selector => `document.querySelector(${JSON.stringify(selector)})`;
const shown = selector => waitFor(`${q(selector)}?.getClientRects().length`);
async function click(selector) {
  await shown(selector);
  await ev(`${q(selector)}.click()`);
}
async function fill(selector, value, event = 'input') {
  await shown(selector);
  await ev(`(el => { el.value = ${JSON.stringify(value)}; el.dispatchEvent(new Event('${event}', {bubbles:true})); })(${q(selector)})`);
}
async function navigate(origin, hash, selector) {
  await cdp('Page.navigate', { url: `${origin}/${hash}` });
  await waitFor(`location.origin === '${origin}' && !!${q('#shell #head .brand')} && !!${q(`#main ${selector}`)}`);
}
async function go(hash, selector) {
  // Hash changes load a snapshot asynchronously. The previous page may share the same heading.
  await ev(`if (location.hash !== ${JSON.stringify(hash)}) {
    document.querySelector('#main').firstElementChild.dataset.outgoing = '1'; location.hash = ${JSON.stringify(hash)};
  }`);
  await waitFor(`location.hash === ${JSON.stringify(hash)} && !${q('#main > [data-outgoing]')} && !!${q(`#main ${selector}`)}`);
}

const shots = process.env.SHOTS;
if (shots) fs.mkdirSync(shots, { recursive: true });
async function viewport(width, scheme) {
  await cdp('Emulation.setDeviceMetricsOverride', { width, height: width === 390 ? 844 : 900, deviceScaleFactor: 1, mobile: width === 390 });
  await cdp('Emulation.setEmulatedMedia', { features: [{ name: 'prefers-color-scheme', value: scheme }] });
}
async function layout(name) {
  await ev('document.fonts.ready.then(() => true)');
  const overflow = await ev('document.documentElement.scrollWidth - innerWidth');
  check(name, overflow <= 0, overflow > 0 ? `horizontal overflow: ${overflow}px` : '');
  if (!shots) return;
  const { cssContentSize: size } = await cdp('Page.getLayoutMetrics');
  const { data } = await cdp('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true,
    clip: { x: 0, y: 0, width: size.width, height: Math.min(size.height, 6000), scale: 1 } });
  fs.writeFileSync(path.join(shots, `${name}.png`), Buffer.from(data, 'base64'));
}
const newThread = '[data-go="threads?ref=plan"]';
const yes = '#modal[open] [value="yes"]';
const demoRoute = `#/p/${demo.id}`;
async function layouts(mode, route) {
  const pages = [
    ['list', '#/', '#projects .plan-row'],
    ['now', `${route}/now`, '.now-progress progress'],
    ['plan', `${route}/plan`, '.rm-ticket'],
    ['ticket', `${route}/plan/UI-01`, '[data-rm="edit-task"]'],
    ['milestone', `${route}/plan/M1`, '[data-rm="signoff"]'],
    ['threads', `${route}/threads`, newThread],
    ['new-thread', `${route}/threads?ref=plan`, '[data-form="thread.add"]'],
    ['question', `${route}/threads/entry`, '[data-form="thread.reply"]'],
  ];
  for (const width of [1280, 390]) for (const scheme of ['light', 'dark']) {
    await viewport(width, scheme);
    for (const [name, hash, selector] of pages) {
      await go(hash, selector);
      const label = `${mode}-${name}-${width}-${scheme}`;
      const tab = hash.startsWith(route) ? `${route}/${hash.split(/[/?]/)[3]}` : null;
      const rendered = await ev(`!!${q('#shell #main h1')}?.innerText.trim() && !${q('#main .skeleton')} &&
        (${tab ? `document.querySelectorAll('#head nav [aria-current="page"]').length === 1 && ${q('#head nav [aria-current="page"]')}.hash === '${tab}'` : `!${q('#head nav')}`})`);
      if (!rendered) throw new Error(`Incorrect heading or project navigation: ${label}`);
      await layout(label);
    }
  }
  await viewport(1280, 'light');
}

async function onboard() {
  await go('#/new', '.agent-empty');
  check('the old new-plan link opens agent instructions without a wizard', !await ev(`!!${q('#main .setup')}`));

  const root = path.join(TMP, 'kitchen');
  const dir = planDir({ path: root });
  createPlan(dir, 'Kitchen test');
  const project = addProject(root);
  const created = openPlan(dir);
  await go(`#/p/${project.id}/now`, '.agent-empty [data-action="copy-prompt"]');
  const blank = created.load();
  check('a new local plan starts empty', blank.meta.draft && !blank.workstreams.length && !blank.meta.milestones.length);

  const milestone = { id: 'M1', title: 'Track fresh groceries', goal: 'See which food expires first.' };
  const tasks = [
    { id: 'UI-01', title: 'Enter an expiry date', milestone: 'M1', checks: [{ text: 'The saved date survives a reload.' }] },
    { id: 'UI-02', title: 'Sort by expiry date', milestone: 'M1', checks: [{ text: 'The earliest date appears first.' }] },
  ];
  const snapshot = {
    meta: { name: blank.meta.name, pitch: milestone.goal, milestones: [milestone] },
    workstreams: [{ id: 'UI', title: 'Pantry', tasks }], decisions: [],
  };
  const proposal = created.apply({ op: 'roadmap.propose', actor: 'agent', title: 'Kitchen roadmap', snapshot });
  const summary = '#main .proposal-review details summary';
  await waitFor(`${q(summary)}?.getClientRects().length`, 8000);
  await click(summary);
  const review = await ev(`${q('#main .proposal-review')}.innerText`);
  check('the agent roadmap arrives live for review without installing tickets', !created.load().workstreams.length &&
    review.includes(milestone.title) && tasks.every(t => review.includes(t.title) && review.includes(t.checks[0].text)));
  await click('#main [data-action="accept-roadmap"]');
  await shown('#main [data-action="approve"]');
  const accepted = created.load();
  check('acceptance installs the proposed tickets without approving or granting work',
    accepted.meta.proposals.some(p => p.id === proposal.id && p.state === 'accepted') &&
    accepted.workstreams[0].tasks.length === tasks.length && tasks.every((t, i) => accepted.workstreams[0].tasks[i].title === t.title) &&
    !accepted.meta.approval.approved && !accepted.meta.running);
  await click('#main [data-action="approve"]');
  await click(yes);
  await shown('#main [data-action="start"]');
  const approved = created.load();
  check('approval leaves the build paused', approved.meta.approval.approved && approved.workstreams.every(w => w.approved) && !approved.meta.running);
  await click('#main [data-action="start"]');
  await shown(yes);
  check('opening the start confirmation does not authorize work', !created.load().meta.running);
  await click(yes);
  await shown('#main [data-action="pause"]');
  const granted = created.load();
  const status = q('#main [role="status"]');
  const progress = q('#main .now-progress progress');
  check('granting permission waits for an agent and claims nothing', granted.meta.running &&
    granted.workstreams.every(w => w.tasks.every(t => t.status === 'planned' && !t.agent && !t.leaseUntil)) &&
    await ev(`${status}?.innerText.includes('Waiting for an agent') && !${status}?.innerText.includes('Work in progress') &&
      !${q('#main [data-action="release"]')} && ${progress}?.value === 0`));

  const agent = { actor: 'agent', agent: 'Kitchen agent', id: tasks[0].id };
  const claim = created.apply({ ...agent, op: 'task.claim' });
  await waitFor(`${status}?.innerText.includes('Work in progress')`, 8000);
  check('a real claim appears live without advancing verified progress', claim.agent === agent.agent && !!claim.leaseUntil &&
    await ev(`!!${q('#main [data-action="release"][data-id="UI-01"]')} && ${progress}?.value === 0`));
  created.apply({ ...agent, op: 'check.set', index: 0, state: 'pass', note: 'Reloaded and confirmed the saved date.' });
  created.apply({ ...agent, op: 'task.update', patch: { status: 'done' } });
  await waitFor(`${progress}?.value === 1`, 8000);
  check('verified work updates live and clears the claim', await ev(`${status}?.innerText.includes('Waiting for an agent') &&
    !${q('#main [data-action="release"]')}`));
  await click('#main [data-action="pause"]');
  await shown('#main [data-action="start"]');
  const paused = created.load();
  check('pause revokes permission and preserves verified work', !paused.meta.running && paused.meta.approval.approved &&
    paused.workstreams[0].tasks[0].status === 'done' && await ev(`${progress}?.value === 1`));
}

async function local() {
  await navigate(at, '#/', '#projects .plan-row');
  await layouts('local', demoRoute);
  await click('#head nav [href$="/threads"]');
  await click(newThread);
  const text = 'Keep expiry dates visible.';
  await fill('[data-form="thread.add"] textarea', text);
  await click('[data-form="thread.add"] button');
  await shown('[data-op="thread.resolve"]');
  const thread = () => plan.load().meta.threads.find(t => t.title === text);
  check('a new thread opens with the saved message', thread()?.messages[0].text === text && await ev(`${q('#main h1')}.textContent === '${text}'`));
  await click('[data-op="thread.resolve"]');
  await shown('[data-op="thread.reopen"]');
  check('resolving a thread is persisted', !!thread()?.resolvedAt);

  await click('#head nav [href$="/now"]');
  await shown('.now-progress progress');
  const before = await ev(`${q('.now-progress progress')}.value`);
  const agent = { id: 'OFF-01', actor: 'agent', agent: 'Offline' };
  for (const index of [0, 1]) plan.apply({ ...agent, op: 'check.set', index, state: 'pass', note: `Offline smoke test ${index + 1} passed.` });
  plan.apply({ ...agent, op: 'task.update', patch: { status: 'done' } });
  await waitFor(`${q('.now-progress progress')}?.value === ${before + 1}`, 8000);
  check('Now counts the verified agent result without reloading', !await ev(`!!${q('[data-action="release"][data-id="OFF-01"]')}`));

  await click('#head nav [href$="/plan"]');
  await click('[name="rm-group"][value="capability"]');
  const select = '[data-rm-scope="share"]';
  const scope = () => plan.load().meta.capabilities.find(c => c.id === 'share').scope;
  await fill(select, 'later', 'change');
  await shown('#modal[open] .impact-row');
  check('preview shows the scope impact without mutating the running plan', scope() === 'in' && plan.load().meta.running);
  await click(yes);
  await waitFor(`${q(select)}?.value === 'later'`);
  check('applying the scope edit pauses work and requires fresh approval', scope() === 'later' && !plan.load().meta.running && !plan.load().meta.approval.approved);
  await onboard();
}

async function hostedFlows() {
  await navigate(hostedAt, '#/', '.intro [data-action="demo"]');
  await click('#main [data-action="demo"]');
  await shown('.now-progress progress');
  const id = await ev('location.hash.split("/")[2]');
  const route = `#/p/${id}`;
  const snapshot = async () => (await hosted.call('agent', id)).project;
  check('the empty hosted portfolio creates a private demo', (await snapshot()).meta.demo);
  await layouts('hosted', route);

  const reads = `performance.getEntriesByType('resource').filter(e => e.name.includes('/api/state')).length`;
  const previous = await ev(reads);
  await ev(`document.dispatchEvent(new Event('visibilitychange'))`);
  await waitFor(`${reads} > ${previous}`);
  check('idle refresh reuses the current snapshot', responses.at(-1) === 304);

  // A concurrent update must not silently overwrite a draft or commit it to a stale version.
  const form = '[data-form="thread.reply"]';
  const draft = 'Use a visible button.';
  const update = 'I tested a keyboard shortcut.';
  await fill(`${form} textarea`, draft);
  await hosted.call('agent', id, { version: (await snapshot()).version, op: 'thread.reply', id: 'entry', text: update });
  await click(`${form} button`);
  await shown('#notice [data-action="reload"]');
  const messages = async () => (await snapshot()).meta.threads.find(t => t.id === 'entry').messages.map(m => m.text);
  check('stale save is rejected and the unsent reply stays in place', responses.includes(409) &&
    await ev(`${q(`${form} textarea`)}.value === '${draft}'`) && !(await messages()).includes(draft));
  await click('#notice [data-action="reload"]');
  await waitFor(`${q('#main')}.innerText.includes('${update}') && ${q(`${form} textarea`)}.value === '${draft}'`);
  await click(`${form} button`);
  await waitFor(`${q('#main')}.innerText.includes('${draft}') && !${q(`${form} textarea`)}.value`);
  check('review and retry retains the agent reply and saves once', (await messages()).slice(-2).join('|') === `${update}|${draft}`);

  await click('#head [popovertarget="project-menu"]');
  await click('#project-menu [data-action="archive"]');
  await click(yes);
  await shown('#main details summary');
  const archived = `#main details .plan-row[href="${route}/now"]`;
  await waitFor(`location.hash === '#/' && !!${q(archived)}`);
  check('archived project moves out of the active list', (await snapshot()).meta.archived && !await ev(`!!${q('#projects .plan-row')}`));
  await click('#main details summary');
  await click(archived);
  await shown('#main [data-action="archive"]');
  check('the archived view has no editing controls', !await ev(`!!${q('#project-menu [data-action="brief"], #main .now-title')}`));
  await click('#main [data-action="archive"]');
  await shown('.now-title');
  check('restoring a hosted project enables edits', !(await snapshot()).meta.archived && await ev(`!!${q('#project-menu [data-action="brief"]')}`));

  await click('#head .brand');
  await click('#head [data-action="import"]');
  await shown('#plan-file');
  const file = path.join(TMP, 'import.json');
  const sample = demoSnapshot();
  sample.meta.name = 'Imported pantry';
  fs.writeFileSync(file, JSON.stringify(sample));
  const { root } = await cdp('DOM.getDocument');
  const { nodeId } = await cdp('DOM.querySelector', { nodeId: root.nodeId, selector: '#plan-file' });
  await cdp('DOM.setFileInputFiles', { nodeId, files: [file] });
  await click(yes);
  await shown('#main [data-action="start"]');
  const importedId = await ev('location.hash.split("/")[2]');
  const imported = (await hosted.call('agent', importedId)).project;
  check('file import creates a separate paused plan', importedId !== id && imported.meta.name === sample.meta.name && !imported.meta.running);
  await go('#/', '#projects .plan-row');
  check('both hosted plans are listed', await ev(`document.querySelectorAll('#projects .plan-row').length === 2`));
}

// Include the new route's snapshot request and force layout only after all tickets render.
async function benchmark() {
  const milestones = Array.from({ length: 150 }, (_, i) => ({ id: 'M' + i, title: 'Milestone', goal: 'Work' }));
  const workstreams = Array.from({ length: 30 }, (_, w) => ({
    id: 'WS' + w, title: 'Workstream', tasks: Array.from({ length: 80 }, (_, i) => ({
      id: `WS${w}-${i}`, title: 'Review task', milestone: 'M' + ((w * 80 + i) % milestones.length),
      updated: '2026-01-01T00:00:00.000Z', status: i % 2 ? 'doing' : 'planned',
    })),
  }));
  const id = await hosted.create({ import: { meta: { name: 'Load test', milestones }, workstreams } });
  const route = `#/p/${id}`;
  await viewport(1280, 'light');
  await navigate(hostedAt, `${route}/now`, '.now-title');
  const samples = [];
  for (let i = 0; i < 10; i++) {
    await go(`${route}/now`, '.now-title');
    const elapsed = await ev(`new Promise(resolve => {
      const main = document.querySelector('#main');
      const observer = new MutationObserver(() => {
        if (main.querySelectorAll('.rm-ticket').length !== 2400 || !main.offsetHeight) return;
        observer.disconnect();
        resolve(performance.now() - start);
      });
      observer.observe(main, { childList:true, subtree:true });
      const start = performance.now();
      location.hash = '${route}/plan';
    })`);
    if (i) samples.push(elapsed);
  }
  console.log(`Plan through layout, 2,400 tickets, median of 9 after 1 warmup: ${samples.sort((a, b) => a - b)[4].toFixed(1)} ms`);
}

try {
  browser = await launch();
  if (process.argv.includes('--bench')) await benchmark();
  else {
    await local();
    await hostedFlows();
  }
} catch (err) {
  check('the test ran to the end', false, err.stack || err.message);
} finally {
  await browser?.close();
  for (const site of [dashboard, server]) { site.close(); site.closeAllConnections(); }
  fs.rmSync(TMP, { recursive: true, force: true, maxRetries: 3 });
}
// Only the one deliberately stale hosted request may log a conflict.
const conflict = errors.findIndex(s => s.includes('409') && s.includes(`${hostedAt}/api/op`));
if (responses.includes(409) && conflict >= 0) errors.splice(conflict, 1);
if (browser) check('no unexpected browser errors', !errors.length, errors.join(' | '));
console.log(failures ? `\n${failures} failed` : '\nAll passed');
process.exit(failures ? 1 : 0);
