import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';

const source = path.resolve(import.meta.dirname, '..');
// Also allow an installed CLI to install the skill for another client.
const docs = fs.existsSync(path.join(source, 'SKILL.md')) ? source : path.dirname(source);
const marker = '.make-plan-install';
const stat = file => fs.lstatSync(file, { throwIfNoEntry: false });

function roots(client, dir) {
  if (client === undefined && typeof dir === 'string' && dir.trim()) return [path.resolve(dir)];
  if (dir === undefined && ['codex', 'claude', 'both'].includes(client)) {
    const codex = path.join(os.homedir(), '.agents', 'skills');
    const claude = path.join(os.homedir(), '.claude', 'skills');
    return client === 'both' ? [codex, claude] : [client === 'codex' ? codex : claude];
  }
  throw new Error('Use plan install codex, claude, both or plan install --dir DIR (a skills directory).');
}

// Fingerprint the entire tree, including extra files and empty directories. Never
// follow links or use paths supplied by an old install manifest for deletion.
function fingerprint(root) {
  const hash = createHash('sha256');
  function visit(dir) {
    for (const name of fs.readdirSync(dir).sort()) {
      if (dir === root && name === marker) continue;
      const file = path.join(dir, name);
      const info = fs.lstatSync(file);
      hash.update(JSON.stringify([path.relative(root, file), info.isDirectory() ? null : info.size]));
      if (info.isDirectory()) visit(file);
      else if (info.isFile()) hash.update(fs.readFileSync(file));
      else throw new Error(`Unexpected link or special file: ${file}`);
    }
  }
  visit(root);
  return `make-plan/v1 ${hash.digest('hex')}\n`;
}

function check(target) {
  const info = stat(target);
  if (!info) return false;
  const file = path.join(target, marker);
  if (!info.isDirectory() || !stat(file)?.isFile() || fs.readFileSync(file, 'utf8') !== fingerprint(target)) {
    throw new Error(`Refusing to overwrite an unrelated or modified skill at ${target}. Move it aside or choose another --dir.`);
  }
  return true;
}

function bundle(stage, target) {
  const runtime = path.join(stage, 'runtime');
  const cli = path.join(target, 'runtime', 'cli.mjs');
  if (/[\r\n`]/.test(cli)) throw new Error('Choose a skills path without line breaks or backticks.');
  const command = `plan() { node '${cli.replaceAll("'", "'\\''")}' "$@"; }`;
  const skill = fs.readFileSync(path.join(docs, 'SKILL.md'), 'utf8');
  if (!/^plan\(\) \{ node .*$/m.test(skill)) throw new Error('Missing Plan command in SKILL.md.');
  fs.mkdirSync(runtime, { recursive: true });
  fs.writeFileSync(path.join(stage, 'SKILL.md'), skill.replace(/^plan\(\) \{ node .*$/m, () => command));
  fs.writeFileSync(path.join(runtime, 'package.json'), '{"private":true,"type":"module"}\n');
  // Only ship local code, site assets and the demo fixture. No hosted SDK,
  // client settings, node_modules, project data or links back to this checkout.
  function copy(from, to, name, types) {
    fs.cpSync(path.join(from, name), path.join(to, name), { recursive: true, filter(file) {
      const info = fs.lstatSync(file);
      if (!info.isFile() && !info.isDirectory()) throw new Error(`Cannot bundle ${file}`);
      return !path.basename(file).startsWith('.') && (info.isDirectory() || types.test(file));
    } });
  }
  copy(docs, stage, 'reference', /\.md$/);
  for (const file of ['cli.mjs', 'server.mjs', 'LICENSE']) copy(source, runtime, file, /./);
  copy(source, runtime, 'lib', /\.mjs$/);
  copy(source, runtime, 'public', /\.(js|css|html|svg|json)$/);
  copy(source, runtime, 'example/plan', /\.json$/);
  fs.writeFileSync(path.join(stage, marker), fingerprint(stage));
}

export async function installSkill(client, dir) {
  const targets = roots(client, dir).map(root => path.join(root, 'make-plan'));
  const installs = [];
  let committed = false;
  try {
    // Stage every client before changing any existing installation.
    for (const target of targets) {
      const root = path.dirname(target);
      if (stat(root)?.isSymbolicLink()) throw new Error(`Use the real skills directory with --dir instead of a link: ${root}`);
      const update = check(target);
      fs.mkdirSync(root, { recursive: true });
      const tmp = fs.mkdtempSync(path.join(root, '.make-plan-'));
      const item = { target, update, tmp, stage: path.join(tmp, 'new'), old: path.join(tmp, 'old') };
      installs.push(item);
      bundle(item.stage, target);
    }
    for (const item of installs) {
      const { target, update, stage, old } = item;
      if (check(target) !== update) throw new Error(`Installation changed at ${target}. Try again.`);
      if (update) fs.renameSync(target, old);
      fs.renameSync(stage, target);
      item.installed = true;
    }
    committed = true;
  } catch (error) {
    for (const { target, installed, stage, old } of installs.reverse()) {
      if (installed) fs.renameSync(target, stage);
      if (stat(old)) fs.renameSync(old, target);
    }
    throw error;
  } finally {
    // Keep a recoverable backup if a rename failed during rollback.
    for (const { tmp, old } of installs) {
      if (committed || !stat(old)) fs.rmSync(tmp, { recursive: true, force: true });
    }
  }
  return installs.map(({ target, update }) => `${update ? 'Updated' : 'Installed'} make-plan at ${target}`).join('\n') +
    '\nRestart your agent in any project and ask: “Use make-plan to plan this project.”';
}
