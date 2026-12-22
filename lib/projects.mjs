// The list of projects that have a plan. The plans themselves live inside each project, in its plan/ folder, so they
// are committed with the code they describe. This list only remembers where they are, and it stays on this machine.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { withLock, writeJson } from './files.mjs';

// PLAN_HOME points tests at a temporary list, so they never touch the real one.
export const HOME = process.env.PLAN_HOME || path.join(os.homedir(), '.plan');
const FILE = path.join(HOME, 'projects.json');
export const FOLDER = 'plan';

export const planDir = (project) => path.join(project.path, FOLDER);

export function listProjects() {
  try { return JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw new Error(`${FILE} could not be read: ${err.message}`);
  }
}

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'project';

/** Adds a project folder to the list and returns its entry. A folder that is already listed keeps its id. */
export function addProject(dir) {
  const real = fs.realpathSync(dir);
  const known = listProjects().find((p) => p.path === real);
  if (known) return known;
  fs.mkdirSync(HOME, { recursive: true });
  return withLock(HOME, () => {
    const projects = listProjects();
    const existing = projects.find((p) => p.path === real);
    if (existing) return existing;
    const base = slug(path.basename(real));
    let id = base;
    for (let n = 2; projects.some((p) => p.id === id); n++) id = `${base}-${n}`;
    const project = { id, path: real };
    writeJson(FILE, [...projects, project]);
    return project;
  });
}

/** Takes a project off the list, by id or by folder. Its plan files stay where they are. */
export function removeProject(idOrPath) {
  if (!idOrPath || !fs.existsSync(HOME)) return null;
  let real = null;
  try { real = fs.realpathSync(idOrPath); } catch {}
  return withLock(HOME, () => {
    const projects = listProjects();
    const project = projects.find(p => p.id === idOrPath)
      ?? projects.find(p => p.path === real || p.path === path.resolve(idOrPath));
    if (!project) return null;
    writeJson(FILE, projects.filter(p => p !== project));
    return project;
  });
}

/** The nearest folder at or above `from` that holds a plan, the way git finds a repository. */
export function findProjectRoot(from = process.cwd()) {
  let dir = path.resolve(from);
  for (;;) {
    if (fs.existsSync(path.join(dir, FOLDER, 'meta.json'))) return dir;
    const up = path.dirname(dir);
    if (up === dir) return null;
    dir = up;
  }
}
