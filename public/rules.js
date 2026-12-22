// Keep the CLI, browser and store on the same rules. A historical "done" label
// by itself isn't proof, and a paused plan isn't permission to take more work.
export const DEFAULT_CONCURRENCY = 3;
export const LEASE_MS = 30 * 60 * 1000;

const present = value => typeof value === 'string' && !!value.trim();
export function isVerified(task) {
  return task?.status === 'done' && Array.isArray(task.checks) && task.checks.length > 0 &&
    task.checks.every(c => c?.state === 'pass' && present(c.text) && present(c.note));
}

const expired = (task, at) => task?.leaseUntil != null && !(Date.parse(task.leaseUntil) > at);
export const isStale = task => expired(task, Date.now());

export function executionBlock({ meta, workstreams, decisions = [], errors = [] }, startingPlan = false) {
  if (meta.archived) return 'Restore the plan before starting.';
  if (meta.draft || meta.approval?.approved !== true) return 'Approve the plan before starting.';
  if (!meta.milestones?.length || !workstreams.length) return 'Add a milestone and a workstream before starting.';
  if (workstreams.some(w => w.approved !== true)) return 'Approve every workstream before starting.';
  if (decisions.some(q => !q.answer)) return 'Answer the open decisions before starting.';
  if (errors.length) return 'Fix the plan errors before starting.';
  if (!startingPlan && meta.running !== true) return 'Start the plan before working on tasks.';
  return '';
}

// Resolve the whole dependency chain once per queue. A missing, cyclic, parked,
// later or unverified prerequisite cannot unlock work through an old done task.
function queue(project) {
  const tasks = project.workstreams.flatMap(w => w.tasks ?? []);
  const byId = new Map(tasks.map(t => [t.id, t]));
  const milestones = new Map(project.meta.milestones.map((m, i) => [m.id, i]));
  const position = t => t.milestone == null ? 0 : milestones.get(t.milestone);
  const waiting = new Map();
  const need = new Map();
  const eligible = new Set();
  const verified = [];
  const at = Date.now();
  let active = 0;
  for (const t of tasks) {
    if ((t.scope ?? 'in') !== 'in' || position(t) == null) continue;
    if (t.status === 'doing' && !expired(t, at)) active++;
    const deps = t.deps ?? [];
    need.set(t, deps.length);
    if (!deps.length) {
      eligible.add(t);
      if (isVerified(t)) verified.push(t);
    }
    for (const id of deps) {
      if (!waiting.has(id)) waiting.set(id, []);
      waiting.get(id).push(t);
    }
  }
  for (const dep of verified) {
    for (const t of waiting.get(dep.id) ?? []) {
      if (position(dep) > position(t)) continue;
      need.set(t, need.get(t) - 1);
      if (need.get(t) === 0) {
        eligible.add(t);
        if (isVerified(t)) verified.push(t);
      }
    }
  }
  const full = active >= (project.meta.concurrency ?? DEFAULT_CONCURRENCY);
  const block = (id, starting) => {
    const t = byId.get(id);
    if (byId.size !== tasks.length) return 'Resolve duplicate task IDs before starting.';
    if (!t || (t.scope ?? 'in') !== 'in') return 'Choose a task in the plan.';
    if (!eligible.has(t)) return `Check the milestone and verify all dependencies before working on ${id}.`;
    if (starting) {
      if ((t.status ?? 'planned') !== 'planned' && !(t.status === 'doing' && expired(t, at))) return `${id} is not ready to start.`;
      if (t.leaseUntil && !expired(t, at)) return `${id} is already claimed.`;
      if (full) return 'The concurrency limit is reached. Finish or release another task first.';
    }
    return '';
  };
  return { tasks, block };
}

export function taskBlock(project, task, starting = true) {
  return executionBlock(project) || queue(project).block(task.id, starting);
}

export function canStart(project, task) {
  return !taskBlock(project, task);
}

export function readyTasks(project) {
  if (executionBlock(project)) return [];
  const { tasks, block } = queue(project);
  return tasks.filter(t => !block(t.id, true));
}
