// This projection also runs in the store. Reading an old plan never rewrites it.
const list = value => Array.isArray(value) ? value : [];
const titleFor = text => String(text || '').split('\n')[0].slice(0, 100);

export function threadTarget({ meta, workstreams }, ref) {
  if (ref === 'plan') return meta;
  if (typeof ref !== 'string' || !ref) return;
  for (const ws of list(workstreams)) {
    if (ws.id === ref) return ws;
    const task = list(ws.tasks).find(t => t.id === ref);
    if (task) return task;
  }
  return list(meta.milestones).find(m => m.id === ref) || list(meta.capabilities).find(c => c.id === ref);
}

export function sessionLink(value) {
  if (typeof value !== 'string' || !/^https?:\/\//i.test(value)) return;
  try {
    const url = new URL(value);
    if (!url.username && !url.password) return url.href;
  } catch { /* Old links can be malformed. Show the thread without the link. */ }
}

// Array positions change when an unrelated question is cleared. Include the content
// in the key, and reserve occupied keys for the rare identical pair.
function legacyId(kind, ref, item, used) {
  let n = 2166136261;
  for (const c of JSON.stringify([ref, item.at, item.by, item.text])) n = Math.imul(n ^ c.codePointAt(0), 16777619);
  const base = `${kind}-${(n >>> 0).toString(36)}`;
  let id = base;
  for (let i = 2; used.has(id); i++) id = `${base}-${i}`;
  used.add(id);
  return id;
}

function decisionThread(q, saved) {
  const answer = q.answer;
  const messages = [...list(saved?.messages)];
  if (answer) {
    const option = list(q.options).find(o => o.id === answer.option);
    const text = [option?.label, answer.text].filter(Boolean).join('\n') || answer.option || 'Answered';
    messages.push({ by: 'you', text, at: answer.at || null, answer: true });
    messages.sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')));
  }
  messages.unshift({ by: q.actor || 'Agent', text: q.title, at: q.at || null });
  // Decision answers belong to decisions.json, including bulk approvals and changes
  // made outside this page. A discussion can continue after an answer.
  const reopened = answer && saved?.reopenedAt && saved.reopenedAt >= (answer.at || '');
  const resolvedAt = answer && (saved?.resolvedAt || (!reopened && (answer.at || true)));
  return {
    ...saved, id: q.id, kind: 'decision', decision: q, title: q.title,
    ref: q.ref || q.taskId || q.ws?.[0] || 'plan', messages,
    needsOwner: !answer || (!resolvedAt && !!saved?.needsOwner), resolvedAt: resolvedAt || null,
    sessionUrl: sessionLink(q.sessionUrl || saved?.sessionUrl),
  };
}

export function getThreads({ meta = {}, workstreams, decisions }) {
  const rows = new Map();
  for (const t of list(meta.threads)) {
    if (!t?.id) continue;
    const messages = list(t.messages);
    rows.set(t.id, { ...t, kind: t.kind || 'thread', ref: t.ref || 'plan', messages,
      title: t.title || titleFor(messages[0]?.text), needsOwner: !t.resolvedAt && !!t.needsOwner,
      sessionUrl: sessionLink(t.sessionUrl) });
  }
  for (const q of list(decisions)) {
    if (q.id) rows.set(q.id, decisionThread(q, rows.get(q.id)));
  }
  const used = new Set(rows.keys());
  function legacy(kind, ref, item, index) {
    const question = kind === 'question';
    const linked = rows.get(item.threadId);
    const saved = linked?.kind === kind && linked.ref === ref ? linked : null;
    const id = saved?.id || legacyId(kind, ref, item, used);
    const messages = saved ? [...saved.messages] : [{ text: item.text, by: item.by || (question ? 'Agent' : 'you'), at: item.at || null }];
    // A CLI note.resolve may follow a reply on the site. Keep its answer too.
    if (item.reply && !messages.some(m => m.text === item.reply && m.at === (item.resolved || null))) {
      messages.push({ text: item.reply, by: item.resolvedBy || 'Agent', at: item.resolved || null });
    }
    const resolvedAt = item.resolved || saved?.resolvedAt || null;
    rows.set(id, { ...saved, id, ref, kind, title: saved?.title || titleFor(item.text), messages,
      needsOwner: !resolvedAt && (saved?.needsOwner ?? question), resolvedAt,
      sessionUrl: sessionLink(item.sessionUrl || saved?.sessionUrl), legacyIndex: index });
  }
  function notes(ref, target) {
    list(target.notes).forEach((n, i) => legacy('note', ref, n, i));
  }
  notes('plan', meta);
  for (const ws of list(workstreams)) {
    notes(ws.id, ws);
    for (const task of list(ws.tasks)) notes(task.id, task);
  }
  list(meta.attention).forEach((q, i) => legacy('question', q.ref || 'plan', q, i));
  return [...rows.values()];
}

const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pathFor = id => `threads/${encodeURIComponent(id)}`;
const when = iso => {
  const date = new Date(iso);
  return iso && Number.isFinite(+date) ? date.toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) : '';
};
const status = t => t.resolvedAt ? (t.decision ? 'Answered' : 'Resolved') : t.needsOwner ? 'Needs you' : 'Open';

function threadList(threads, link, filter='all') {
  const total=threads.length;
  const states={all:'All',needs:'Needs me',active:'Active',resolved:'Resolved'};
  if(filter==='needs')threads=threads.filter(t=>t.needsOwner&&!t.resolvedAt);
  if(filter==='active')threads=threads.filter(t=>!t.resolvedAt);
  if(filter==='resolved')threads=threads.filter(t=>t.resolvedAt);
  const priority = t => t.resolvedAt ? 2 : t.needsOwner ? 0 : 1;
  const latest = t => t.messages.at(-1)?.at || '';
  threads.sort((a, b) => priority(a) - priority(b) || String(latest(b)).localeCompare(latest(a)));
  return `<div class="row wrap between"><h1 class="t-xl">Threads</h1>${link('threads?ref=plan', 'New thread', 'btn')}</div>
    ${total?`<div class="row gap-2 wrap" aria-label="Filter threads">${Object.entries(states).map(([key,label])=>`<button class="chip" type="button" aria-pressed="${filter===key}" data-go="threads?filter=${key}">${label}</button>`).join('')}</div>`:''}
    ${threads.length ? `<div class="rows">${threads.map(t => link(pathFor(t.id),
      `<span class="grow stack gap-1"><b>${esc(t.title)}</b>
        <small class="muted">${esc([t.ref === 'plan' ? 'Plan' : t.ref, when(latest(t))].filter(Boolean).join(' · '))}</small></span>
       <span class="badge">${status(t)}</span>`, 'item')).join('')}</div>` :
    '<p class="muted">No threads yet. Start one to ask a question or change direction.</p>'}`;
}

function decisionForm(q, draft) {
  const answer = draft || q.answer;
  const options = [...list(q.options), { id: 'other', label: 'Write my own answer' }];
  const fields = `<form class="stack gap-3" data-form="decision.answer">
    <div class="stack gap-3" role="radiogroup" aria-label="Your answer">
      ${options.map(o => `<label class="option">
        <input type="radio" class="check" name="option" value="${esc(o.id)}" required${answer?.option === o.id ? ' checked' : ''}>
        <span class="grow">${esc(o.label)}${o.id === q.rec ? ' <span class="badge">Recommended</span>' : ''}
          ${o.detail ? `<small class="muted">${esc(o.detail)}</small>` : ''}
          ${o.id === q.rec && q.reason ? `<small>Why: ${esc(q.reason)}</small>` : ''}</span>
      </label>`).join('')}
    </div>
    <div class="field"><label for="th-answer">Your answer or notes</label>
      <textarea name="text" id="th-answer" class="input" maxlength="2000" rows="2">${esc(answer?.text)}</textarea>
    </div>
    <div><button class="btn">Save answer</button></div>
  </form>`;
  return q.answer ? `<details class="disclosure"${draft ? ' open' : ''}><summary>Change answer</summary>${fields}</details>` : fields;
}

function composer(action, draft, label, secondary) {
  const hint = action === 'thread.add' ? 'What should change?' : label === 'Answer' ? 'Your answer' : 'Write a reply';
  return `<form class="composer" data-form="${action}">
    <textarea name="text" aria-label="${hint}" rows="2" maxlength="4000" required placeholder="${hint}">${esc(draft?.text)}</textarea>
    <div class="row"><span class="grow"></span><button class="btn${secondary ? ' secondary' : ''}">${label}</button></div>
  </form>`;
}

function conversation(t, drafts) {
  const q = t.decision;
  const showFirst = !q && t.messages[0]?.text !== t.title;
  const messages = t.messages.filter((m, i) => i || showFirst);
  const ask = !q && t.needsOwner;
  const canAck = !t.resolvedAt && t.ackBy !== 'you' && t.messages.at(-1)?.by !== 'you';
  return `${q?.why ? `<p class="th-body">${esc(q.why)}</p>` : ''}
    ${q ? decisionForm(q, drafts['decision.answer']) : ''}
    ${messages.length ? `<div class="thread">${messages.map(m => `<article class="msg stack gap-1${m.by === 'you' ? ' user' : ''}">
      <small class="muted">${esc([m.answer ? 'Your answer' : m.by === 'you' ? 'You' : m.by, when(m.at)].filter(Boolean).join(' · '))}</small>
      <p class="th-body">${esc(m.text)}</p></article>`).join('')}</div>` : ''}
    ${t.ackBy ? `<small class="muted">${esc(t.ackBy === 'you' ? 'You' : t.ackBy)} acknowledged this${t.ackAt ? ` · ${esc(when(t.ackAt))}` : ''}</small>` : ''}
    ${t.resolvedAt ? '' : composer('thread.reply', drafts['thread.reply'], ask ? 'Answer' : 'Reply', !!q)}
    ${canAck || !q || q.answer ? `<div class="row wrap gap-2">
      ${canAck ? '<button data-op="thread.ack" class="btn secondary sm">Acknowledge</button>' : ''}
      ${t.resolvedAt ? '<button data-op="thread.reopen" class="btn secondary sm">Reopen</button>' :
        q && !q.answer ? '' : '<button data-op="thread.resolve" class="btn ghost sm">Resolve</button>'}
    </div>` : ''}`;
}

export function renderThreadPage({ project, threadId, ref, filter }, drafts = {}) {
  const link = (path, label, cls = '') => `<a href="#/p/${esc(encodeURIComponent(project.id))}/${esc(path)}" class="${cls}" data-go="${esc(path)}">${label}</a>`;
  const threads = getThreads(project);
  if (!threadId && !ref) return threadList(threads, link, filter);
  const t = threads.find(row => row.id === threadId);
  if (threadId && !t) return `<h1 class="t-xl">Thread not found</h1><div>${link('threads', 'View threads')}</div>`;
  const target = t?.ref || ref;
  const item = threadTarget(project, target);
  if (!t && !item) return `<h1 class="t-xl">Item not found</h1><div>${link('plan', 'Open plan')}</div>`;
  const session = t?.sessionUrl || sessionLink(item?.sessionUrl);
  const detail = list(project.meta.milestones).includes(item) || list(project.workstreams).some(ws => list(ws.tasks).includes(item));
  const label = target === 'plan' ? 'Plan' : [target, item?.title].filter(Boolean).join(' · ');
  const work = link(detail ? `plan/${encodeURIComponent(target)}` : 'plan', esc(label));
  const first = t?.messages[0];
  const source = first && !t.decision && first.text === t.title ? [first.by === 'you' ? 'You' : first.by, when(first.at)] : [];
  return `<div class="row wrap between">${link('threads', 'All threads')}${t ? `<span class="badge">${status(t)}</span>` : ''}</div>
    <header class="stack gap-2"><h1 class="t-xl">${esc(t?.title || 'New thread')}</h1>
      <div class="row wrap muted t-sm">${work}${session ? `<a href="${esc(session)}" target="_blank" rel="noopener noreferrer">Open session</a>` : ''}
        ${esc(source.filter(Boolean).join(' · '))}${t?.decision?.by ? `Needed by ${esc(t.decision.by)}` : ''}</div>
    </header>
    ${t ? conversation(t, drafts) : composer('thread.add', drafts['thread.add'], 'Start thread')}`;
}

// Retain unsent text across server refreshes and route changes, not across browser
// sessions. Key the two composers on a decision separately, even during a save.
const drafts = new Map();
const pending = new Set();
let active;

export function mountThreads(root, options) {
  const { project, ref, threadId, send, go } = options;
  const key = JSON.stringify([project.id, threadId || '', ref || '']);
  const samePage = active?.key === key;
  const values = drafts.get(key) || {};
  root.innerHTML = `<section class="th-page stack gap-6">
    ${renderThreadPage(options, values)}
    <p class="danger t-sm" role="alert" tabindex="-1" hidden></p>
    <p class="sr-only" role="status"></p>
  </section>`;
  const page = root.firstElementChild;
  const error = page.querySelector('[role=alert]');
  const status = page.querySelector('[role=status]');
  const heading = page.querySelector('h1');
  heading.tabIndex = -1;
  const view = { key, page, root, options, focus: samePage ? active.focus : null };
  active = view;

  function busy(on) {
    page.setAttribute('aria-busy', String(on));
    for (const el of page.querySelectorAll('button, textarea, input')) el.disabled = on;
    status.textContent = on ? 'Saving' : '';
  }
  function report(text) {
    error.textContent = text;
    error.hidden = false;
    error.focus();
  }
  async function save(op) {
    if (pending.has(key)) return;
    pending.add(key);
    error.hidden = true;
    busy(true);
    let result;
    try {
      result = await send(op);
    } catch (err) {
      if (active?.key === key && active.page.isConnected) {
        active.busy(false);
        active.report(err?.message || 'The change did not save. Try again.');
      }
      return;
    } finally {
      pending.delete(key);
    }
    delete values[op.op];
    if (!Object.keys(values).length) drafts.delete(key);
    if (active?.key !== key || !active.page.isConnected) return;
    active.busy(false);
    if (op.op === 'thread.add') return go(result?.id ? pathFor(result.id) : 'threads');
    // The parent may have rendered the new data while the request was pending.
    // Redraw against that snapshot only after clearing the submitted draft.
    active.focus = null;
    mountThreads(active.root, active.options);
    const target = op.op === 'thread.reply' && active.page.querySelector('.composer textarea');
    (target || active.page.querySelector('h1')).focus();
    active.page.querySelector('[role=status]').textContent = 'Saved';
  }
  Object.assign(view, { busy, report });
  page.onclick = event => {
    const nav = event.target.closest('[data-go]');
    if (nav && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey && event.button === 0) {
      event.preventDefault();
      go(nav.dataset.go);
    }
    const button = event.target.closest('[data-op]');
    if (button) save({ op: button.dataset.op, id: threadId });
  };
  page.onfocusin = event => {
    const el = event.target;
    view.focus = el.tagName === 'TEXTAREA' ? el : null;
  };
  for (const form of page.querySelectorAll('form')) {
    const op = form.dataset.form;
    const field = form.elements.text;
    const read = () => ({ text: field.value, option: form.elements.option?.value });
    form.oninput = () => {
      field.setCustomValidity('');
      values[op] = read();
      drafts.set(key, values);
    };
    form.onkeydown = event => {
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.isComposing) {
        event.preventDefault();
        form.requestSubmit();
      }
    };
    form.onsubmit = event => {
      event.preventDefault();
      event.stopPropagation();
      const { text, option } = read();
      if (!text.trim() && (!option || option === 'other')) {
        field.setCustomValidity(option ? 'Write your answer first.' : 'Write a message first.');
        field.reportValidity();
        return;
      }
      if (op === 'decision.answer') save({ op, id: threadId, option, text });
      else if (op === 'thread.add') save({ op, ref, text });
      else save({ op, id: threadId, text });
    };
  }
  busy(pending.has(key));
  if (pending.has(key)) return;
  if (view.focus) {
    const prev = view.focus;
    const next = page.querySelector(`form[data-form="${prev.form?.dataset.form}"] textarea`);
    if (next) {
      next.focus({ preventScroll: true });
      next.setSelectionRange(prev.selectionStart, prev.selectionEnd);
    }
  } else if (!samePage) {
    (ref && !threadId ? page.querySelector('textarea') : heading)?.focus({ preventScroll: true });
  }
}
