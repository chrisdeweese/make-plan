import fs from 'node:fs';
import path from 'node:path';
import { hash, randomUUID } from 'node:crypto';

const json = value => JSON.stringify(value, null, 2) + '\n';

function replace(file, data, mode) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(tmp, data, { flag: 'wx', mode, flush: true });
    fs.renameSync(tmp, file);
  } catch (err) {
    if (err.code !== 'EEXIST') fs.rmSync(tmp, { force: true });
    throw err;
  }
}

export function writeJson(file, value) {
  replace(file, json(value));
}

// Atomic rename protects a file. The lock protects the whole read-change-write sequence.
export function withLock(dir, fn) {
  if (!fs.lstatSync(path.resolve(dir)).isDirectory()) throw new Error('Expected a directory, not a link.');
  const lock = path.join(dir, '.lock');
  const owner = path.join(lock, String(process.pid));
  const started = Date.now();
  let delay;
  for (;;) {
    try { fs.mkdirSync(lock); break; } catch (err) {
      if (err.code !== 'EEXIST') throw err;
      const stat = fs.lstatSync(lock, { throwIfNoEntry: false });
      if (!stat) continue;
      if (!stat.isDirectory()) throw new Error('Check the plan lock. It must be a directory.');
      // Never take a lock away from a slow writer. A crashed writer may leave its PID behind.
      try {
        if (Date.now() - stat.mtimeMs > 5000) {
          const [pid] = fs.readdirSync(lock);
          if (/^[1-9]\d*$/.test(pid)) {
            try { process.kill(Number(pid), 0); } catch (e) {
              if (e.code === 'ESRCH') fs.unlinkSync(path.join(lock, pid));
            }
          }
          fs.rmdirSync(lock); // only succeeds for an empty lock
        }
      } catch {}
      if (Date.now() - started > 8000) throw new Error('Another process is updating the plan. Try again.');
      delay ??= new Int32Array(new SharedArrayBuffer(4));
      Atomics.wait(delay, 0, 0, 15);
    }
  }
  try {
    fs.writeFileSync(owner, '');
    return fn();
  } finally {
    fs.rmSync(owner, { force: true });
    fs.rmdirSync(lock);
  }
}

// Find complete, nonblank JSONL rows before decoding so a block boundary can split a UTF-8 character.
function tail(fd, limit, end = fs.fstatSync(fd).size) {
  const parts = [];
  let content = false;
  while (end > 0) {
    const chunk = Buffer.allocUnsafe(Math.min(end, 64 * 1024));
    end -= chunk.length;
    let offset = 0;
    while (offset < chunk.length) {
      const n = fs.readSync(fd, chunk, offset, chunk.length - offset, end + offset);
      if (!n) throw new Error('The activity log changed during the read. Try again.');
      offset += n;
    }
    for (let i = chunk.length - 1; i >= 0; i--) {
      if (chunk[i] === 10) {
        if (content && --limit === 0) {
          parts.push(chunk.subarray(i + 1));
          return Buffer.concat(parts.reverse()).toString('utf8');
        }
        content = false;
      } else if (chunk[i] > 32) content = true;
    }
    parts.push(chunk);
  }
  return Buffer.concat(parts.reverse()).toString('utf8');
}

export function readActivity(file, limit) {
  if (limit === 0) return [];
  let fd;
  try { fd = fs.openSync(file, 'r'); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
  try {
    const raw = limit === Infinity ? fs.readFileSync(fd, 'utf8') : tail(fd, limit);
    return raw.split('\n').filter(line => line.trim()).map(line => JSON.parse(line)).reverse();
  } finally {
    fs.closeSync(fd);
  }
}

// A published journal is a commitment to finish, even if the writer dies before the first rename.
// Never accept target paths from disk. A checked-in or copied journal must not run on a new checkout.
const journal = dir => path.join(dir, '.transaction.tmp');
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });
const digest = data => hash('sha256', data);
const record = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const records = value => Array.isArray(value) && value.every(record);

function regular(file) {
  const info = stat(file);
  if (info && (!info.isFile() || info.nlink !== 1)) throw new Error(`Expected a regular file at ${file}.`);
  return info;
}

function syncDirectory(dir) {
  if (process.platform === 'win32') return; // Node cannot fsync a directory handle there.
  const fd = fs.openSync(dir, 'r');
  try { fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
}

function seal(dir, body) {
  const info = fs.lstatSync(dir, { bigint: true });
  if (!info.isDirectory()) throw new Error('The plan must be a directory, not a link.');
  return digest(`plan-v1:${info.dev}:${info.ino}:${body}`);
}

function targets(dir, { meta, decisions, workstreams, entries }) {
  if (!records(entries) || !records(workstreams)) throw new Error('Check the workstreams and activity in the plan transaction.');
  const out = [];
  if (meta !== undefined) out.push([path.join(dir, 'meta.json'), meta, record]);
  if (decisions !== undefined) out.push([path.join(dir, 'decisions.json'), decisions, records]);
  const ws = path.join(dir, 'workstreams');
  const folder = workstreams.length && stat(ws);
  if (folder && !folder.isDirectory()) throw new Error('Expected a workstreams directory, not a link.');
  const seen = new Set();
  for (const w of workstreams) {
    if (typeof w.id !== 'string' || !/^[A-Z][A-Z0-9]{1,5}$/.test(w.id) || seen.has(w.id))
      throw new Error('Check for invalid or duplicate workstream IDs in the plan transaction.');
    seen.add(w.id);
    out.push([path.join(ws, `${w.id}.json`), w, v => record(v) && (v.id == null || v.id === w.id) && (v.tasks == null || records(v.tasks))]);
  }
  return out;
}

// Compare the raw prefix, not parsed entries: a crash can split a UTF-8 character, and two
// legitimate entries can be identical. Never truncate an unexpected or independently edited log.
function activity(file, entries, offset) {
  const info = regular(file);
  const size = info?.size ?? 0;
  if (offset === undefined) offset = size;
  if (!Number.isSafeInteger(offset) || offset < 0 || offset > size) throw new Error('Check the activity log size before recovery.');
  const fd = info && fs.openSync(file, 'r');
  try {
    const last = offset ? tail(fd, 1, offset) : '';
    if (last.trim() && !record(JSON.parse(last))) throw new Error('Check the last entry in activity.jsonl.');
    const separator = offset && !last.endsWith('\n') ? '\n' : '';
    const data = Buffer.from(separator + entries.map(e => JSON.stringify(e) + '\n').join(''));
    const written = size - offset;
    if (written) {
      if (written > data.length) throw new Error('The activity log grew during recovery. Check activity.jsonl.');
      const prefix = Buffer.alloc(written);
      if (fs.readSync(fd, prefix, 0, written, offset) !== written || !prefix.equals(data.subarray(0, written)))
        throw new Error('The activity log changed. Check activity.jsonl before recovery.');
    }
    return { offset, anchor: digest(last), rest: data.subarray(written), size };
  } finally { if (info) fs.closeSync(fd); }
}

function appendBytes(file, { size, rest }) {
  const { O_APPEND, O_CREAT, O_WRONLY, O_NOFOLLOW } = fs.constants;
  const fd = fs.openSync(file, O_APPEND | O_CREAT | O_WRONLY | O_NOFOLLOW);
  try {
    const info = fs.fstatSync(fd);
    if (!info.isFile() || info.size !== size || info.nlink !== 1) throw new Error('The activity log changed during the update.');
    if (rest.length) fs.writeFileSync(fd, rest);
    fs.fsyncSync(fd);
  } finally { fs.closeSync(fd); }
}

export function appendActivity(file, entry) {
  appendBytes(file, activity(file, [entry]));
}

function publish(dir, changes, prior) {
  const pending = [];
  const before = [];
  for (const [file, value, valid] of targets(dir, changes)) {
    const raw = regular(file) ? fs.readFileSync(file, 'utf8') : null;
    if (!valid(value) || (raw !== null && !valid(JSON.parse(raw)))) throw new Error(`Check the data in ${file}.`);
    const current = raw === null ? null : digest(raw);
    const next = json(value);
    if (raw !== next) {
      if (prior && current !== prior.before[before.length]) throw new Error(`${file} changed. Check it before recovery.`);
      pending.push([file, next]);
    }
    before.push(current);
  }
  const log = path.join(dir, 'activity.jsonl');
  const append = changes.entries.length ? activity(log, changes.entries, prior?.offset) : null;
  if (prior) {
    if (append && append.anchor !== prior.anchor) throw new Error('Check the original activity log before recovery.');
  } else {
    if (!pending.length && !append) return;
    const body = JSON.stringify({ changes, before, offset: append?.offset, anchor: append?.anchor });
    replace(journal(dir), seal(dir, body) + '\n' + body, 0o600);
    syncDirectory(dir);
  }

  const ws = path.join(dir, 'workstreams');
  if (changes.workstreams.length && !stat(ws)) fs.mkdirSync(ws);
  for (const [file, next] of pending) replace(file, next);
  if (append) appendBytes(log, append);
  if (changes.workstreams.length) syncDirectory(ws);
  syncDirectory(dir);
  fs.unlinkSync(journal(dir));
  syncDirectory(dir);
}

// The caller holds withLock from recovery through reading, editing and committing.
export function commitFiles(dir, { meta, decisions, workstreams = [], entries = [] }) {
  if (stat(journal(dir))) throw new Error('Recover the pending plan transaction before writing.');
  publish(dir, { meta, decisions, workstreams, entries });
}

export function recoverLocked(dir) {
  const file = journal(dir);
  const info = regular(file);
  if (!info) return;
  if (process.getuid && ((info.mode & 0o077) || info.uid !== process.getuid())) throw new Error('Untrusted plan transaction. Check .transaction.tmp.');
  const raw = fs.readFileSync(file, 'utf8');
  const end = raw.indexOf('\n');
  const body = raw.slice(end + 1);
  if (end < 0 || raw.slice(0, end) !== seal(dir, body)) throw new Error('Invalid or copied plan transaction. Check .transaction.tmp.');
  const prior = JSON.parse(body);
  publish(dir, prior.changes, prior);
}

export function recoverFiles(dir) {
  if (stat(journal(dir))) withLock(dir, () => recoverLocked(dir));
}
