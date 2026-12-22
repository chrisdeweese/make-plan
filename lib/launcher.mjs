import { fork } from 'node:child_process';
import { get } from 'node:http';
import { fileURLToPath } from 'node:url';
import { listProjects } from './projects.mjs';
import { start } from '../server.mjs';

const host = '127.0.0.1';
const worker = fileURLToPath(import.meta.url);

// Ask only for the catalog, never a project id or path. Do not follow redirects,
// use an environment proxy, or trust a service from another project registry.
export async function matchesSite(port, project) {
  try {
    const response = await new Promise((resolve, reject) => {
      get({ host, port, path: '/api/state', agent: false, signal: AbortSignal.timeout(2000) }, resolve).on('error', reject);
    });
    if (response.statusCode !== 200 || !response.headers['content-type']?.startsWith('application/json')) {
      response.destroy();
      return false;
    }
    let body = '';
    for await (const chunk of response.setEncoding('utf8')) {
      body += chunk;
      if (body.length > 4_000_000) return false;
    }
    const state = JSON.parse(body);
    if (!state?.build || state.project !== null || !Array.isArray(state.projects)) return false;
    const registry = listProjects();
    const rows = new Map(state.projects.map(row => [row.id, row]));
    const selected = rows.get(project.id);
    return selected?.path === project.path && !selected.error && !selected.missing &&
      rows.size === registry.length && registry.every(p => rows.get(p.id)?.path === p.path);
  } catch { return false; }
}

// Report the actual bound port over IPC, including for --port 0. Keep the
// child attached until verification so a failed startup cannot leave it running.
if (process.argv[1] === worker && process.send) {
  const abort = () => process.exit(1);
  process.once('disconnect', abort);
  try {
    const server = await start({ host, port: Number(process.argv[2]), quiet: true });
    process.once('message', () => {
      process.off('disconnect', abort);
      process.disconnect();
    });
    process.send({ port: server.address().port });
  } catch (err) {
    process.send({ error: err.message }, () => process.exit(1));
  }
}

export async function openSite(project, port) {
  const child = fork(worker, [String(port)], { detached: true, stdio: 'ignore', execArgv: [] });
  let keep = false;
  try {
    const result = await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('Plan server startup timed out.')), 5000);
      child.once('error', reject);
      child.once('exit', () => reject(new Error('Plan server exited before startup.')));
      child.once('message', message => { clearTimeout(timer); resolve(message); });
      timer.unref();
    });
    if (result.error) {
      if (!port || !/in use/.test(result.error)) throw new Error(result.error);
      if (await matchesSite(port, project)) return { port };
      console.error(`Port ${port} is busy and could not be verified. Using a free port.`);
      return openSite(project, 0);
    }
    if (!await matchesSite(result.port, project)) throw new Error('Could not verify the project on the local site.');
    child.send('keep');
    child.unref();
    keep = true;
    return { port: result.port, pid: child.pid };
  } finally {
    if (!keep) child.kill();
  }
}
