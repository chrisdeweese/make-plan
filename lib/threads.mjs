import { randomUUID } from 'node:crypto';
import { getThreads, sessionLink, threadTarget } from '../public/threads.js';
export { getThreads };

// The caller owns the writer lock, persistence and activity log. Never dispatch
// nested operations here: a question and its first answer must move together.
export function applyThread(project, o, { fail, by, now, log }) {
  const { meta } = project;
  const action = o.op;
  if (meta.threads != null && !Array.isArray(meta.threads)) fail('Check the list of threads in meta.json.');
  const text = typeof o.text === 'string' ? o.text.trim() : '';
  if (action === 'thread.add' || action === 'thread.reply') {
    if (!text) fail('Write a message first.');
    if (text.length > 4000) fail('Use 4,000 characters or fewer.');
    if (o.needsOwner != null && typeof o.needsOwner !== 'boolean') fail('Set needsOwner to true or false.');
  }
  const at = now();
  if (action === 'thread.add') {
    const ref = o.ref ?? 'plan';
    const item = threadTarget(project, ref);
    if (!item) fail('Item not found. Choose an item in this plan.');
    if (o.title != null && (typeof o.title !== 'string' || o.title.length > 120)) fail('Use a title of 120 characters or fewer.');
    const sessionUrl = sessionLink(o.sessionUrl ?? item.sessionUrl);
    if (o.sessionUrl && (!sessionUrl || sessionUrl.length > 2048)) fail('Use an http or https session link.');
    const id = `th-${randomUUID()}`;
    const title = o.title?.trim() || text.split('\n')[0].slice(0, 100);
    const thread = { id, ref, title, messages: [{ by, at, text }], needsOwner: o.needsOwner ?? by !== 'you' };
    if (sessionUrl) thread.sessionUrl = sessionUrl;
    (meta.threads ??= []).push(thread);
    log(by, ref, `started a thread: ${title}`);
    return { id };
  }

  const current = getThreads(project).find(t => t.id === o.id);
  if (!current) fail('Thread not found. Open the thread list and try again.');
  const { id, ref, kind, title, legacyIndex, decision } = current;
  const note = kind === 'note' && legacyIndex != null ? threadTarget(project, ref)?.notes?.[legacyIndex] : null;
  const t = { id, ref, title, kind, needsOwner: current.needsOwner, ...meta.threads?.find(t => t.id === id) };
  if (current.sessionUrl) t.sessionUrl = current.sessionUrl;
  // Only discussion lives in a decision's thread. Its answer is always projected
  // from the decision, so bulk approval and subsequent edits can't go stale.
  t.messages = decision ? [...(t.messages || [])] : [...current.messages];
  if (!decision && current.resolvedAt) t.resolvedAt = current.resolvedAt;
  let what;
  switch (action) {
    case 'thread.reply':
      if (current.resolvedAt) fail('This thread is resolved. Reopen it to reply.');
      t.messages.push({ text, at, by });
      t.needsOwner = decision && !decision.answer ? true : o.needsOwner ?? by !== 'you';
      delete t.ackAt;
      delete t.ackBy;
      what = `replied: ${text.slice(0, 140)}`;
      break;
    case 'thread.resolve':
      if (decision && !decision.answer) fail('Answer the decision before resolving it.');
      if (current.resolvedAt) return { id };
      t.resolvedAt = at;
      t.resolvedBy = by;
      t.waitingAtClose = current.needsOwner;
      t.needsOwner = false;
      if (note) { note.resolved = at; note.resolvedBy = by; }
      what = 'resolved';
      break;
    case 'thread.reopen':
      if (!current.resolvedAt) return { id };
      delete t.resolvedAt;
      delete t.resolvedBy;
      delete t.ackAt;
      delete t.ackBy;
      t.reopenedAt = at;
      t.needsOwner = t.waitingAtClose ?? (by !== 'you');
      delete t.waitingAtClose;
      // Any legacy reply is already preserved in messages, with its original date.
      if (note) { delete note.resolved; delete note.resolvedBy; delete note.reply; }
      what = 'reopened';
      break;
    case 'thread.ack':
      if (t.ackBy === by) return { id };
      t.ackBy = by;
      t.ackAt = at;
      what = 'acknowledged';
      break;
    default: fail('Choose a thread operation.');
  }
  if (note) note.threadId = id;
  if (kind === 'question' && legacyIndex != null) meta.attention.splice(legacyIndex, 1);
  const threads = meta.threads ??= [];
  const index = threads.findIndex(x => x.id === id);
  if (index < 0) threads.push(t);
  else threads[index] = t;
  log(by, ref, `thread ${id} ${what}`);
  return { id };
}
