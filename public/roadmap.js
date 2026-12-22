import { isVerified, isStale, canStart, taskBlock, executionBlock } from './rules.js';

const scopes = { in: 'Build', later: 'Later', cut: 'Cut' };
const statuses = { planned: 'Planned', doing: 'In progress', review: 'In review', blocked: 'Blocked', done: 'Done' };
const results = { untested: 'Untested', pass: 'Pass', fail: 'Fail' };
const groups = { milestone: 'Milestones', capability: 'Capabilities', ws: 'Workstreams' };
const names = { milestone: 'milestone', capability: 'capability', ws: 'workstream', task: 'task' };
const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' })[c]);
const icon = name => `<svg class="i" aria-hidden="true"><use href="/juice/icons.svg#${name}"/></svg>`;
const button = (action, label, id = '', style = 'ghost sm') => `<button type="button" class="btn ${style}" data-rm="${action}" data-id="${esc(id)}">${label}</button>`;
const discuss = id => button('discuss', `${icon('chat')} Discuss`, id);
const count = (n, noun) => `${n} ${noun}${n === 1 ? '' : 's'}`;
const lines = value => value.split('\n').map(s => s.trim()).filter(Boolean);
const options = (pairs, value) => pairs.map(([id, text]) => `<option value="${esc(id)}"${id === value ? ' selected' : ''}>${esc(text)}</option>`).join('');
const pairs = items => items.map(x => [x.id, `${x.id} · ${x.title}`]);
const textOf = c => typeof c === 'string' ? c : c.text;
const inScope = t => !t.scope || t.scope === 'in';
const date = value => Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }) : '';
const exits = m => (m.exit || []).map((text, i) => ({ state: 'untested', ...m.exitChecks?.[i], text }));
const badge = (label, tone = '') => `<span class="badge ${tone}">${esc(label)}</span>`;
function status(t) {
  if (!inScope(t)) return badge(scopes[t.scope]);
  if (isStale(t)) return badge('Claim expired', 'danger');
  if (isVerified(t)) return badge('Verified', 'success');
  if (t.checks.some(c => c.state === 'fail')) return badge('Failed check', 'danger');
  if (t.status === 'done') return badge('Unverified');
  return badge(statuses[t.status], t.status === 'blocked' ? 'danger' : '');
}
function progress(tasks) {
  const active = tasks.filter(inScope);
  const n = active.filter(isVerified).length;
  if (!active.length) return '';
  return `<span class="rm-progress stack gap-1"><span class="label">${n} of ${active.length} verified</span>
    <progress aria-label="Tasks verified" max="100" value="${Math.floor(100 * n / active.length)}"></progress></span>`;
}
function taskRow(t) {
  return `<button type="button" class="item rm-ticket" data-rm="open" data-id="${esc(t.id)}" data-scope="${esc(t.scope)}">
    <span class="label">${esc(t.id)}</span><span class="rm-title">${esc(t.title)}</span>
    ${status(t)}${icon('chevron-right')}</button>`;
}
function empty(title, body, action = '') {
  return `<div class="empty"><svg class="art" aria-hidden="true"><use href="/juice/art.svg#board"/></svg>
    <h2 class="t-lg">${title}</h2><p>${body}</p>${action}</div>`;
}

// Keep the list in place across detail routes and parent redraws, never across projects.
let lastKey, filters;
export function mountRoadmap(root, { project, focus = '', send, go, preview }) {
  const { meta, workstreams } = project;
  const key = project.id ?? `${location.hash.split('/plan')[0]}:${meta.name}`;
  if (key !== lastKey) {
    filters = { group: 'milestone', query: '', scope: '', status: '' };
    lastKey = key;
  }
  const { milestones = [], capabilities = [] } = meta;
  const lists = { milestone: milestones, capability: capabilities, ws: workstreams };
  const tasks = workstreams.flatMap(w => w.tasks);
  const byId = new Map(tasks.map(t => [t.id, t]));
  const streams = new Map();
  for (const w of workstreams) for (const t of w.tasks) streams.set(t.id, w);
  const current = byId.get(focus);
  const milestone = milestones.find(m => m.id === focus);
  const chosen = new Set();
  const canAdd = milestones.length && workstreams.length;
  const addTask = (id = '') => button('add-task', `${icon('plus')} Add task`, id, 'secondary sm');
  const back = button('back', `${icon('arrow-left')} Plan`);
  const app = document.createElement('div');
  app.className = 'rm-plan stack gap-6';
  const find = selector => app.querySelector(selector);

  function overview() {
    const add = canAdd ? 'task' : !milestones.length ? 'milestone' : 'ws';
    return `<header class="row wrap between"><h1 class="t-xl">Plan</h1><div class="row gap-2">
      ${button('add-' + add, `${icon('plus')} Add ${names[add]}`, '', 'secondary')}
      <button type="button" class="btn ghost icon" aria-label="Add to plan" popovertarget="rm-add">${icon('more')}</button>
      <div class="menu" id="rm-add" popover>${Object.keys(groups).filter(k => k !== add).map(k =>
        `<button type="button" class="item" data-rm="add-${k}">${icon('plus')} Add ${names[k]}</button>`).join('')}</div>
      </div></header>
      <div class="stack gap-3">
        <div class="row wrap between rm-tools">
          <div class="segmented" role="radiogroup" aria-label="Group tasks by">${Object.entries(groups).map(([id, label]) =>
            `<label><input class="sr-only" type="radio" name="rm-group" value="${id}"${filters.group === id ? ' checked' : ''}>${label}</label>`).join('')}</div>
          <label class="grow rm-search"><input class="input" type="search" name="rm-query" aria-label="Search plan" placeholder="Search plan" autocomplete="off" value="${esc(filters.query)}"></label>
        </div>
        <div class="row wrap gap-2 rm-tools">
          <select class="input" name="rm-scope" aria-label="Scope">${options([['','All scopes'], ...Object.entries(scopes)], filters.scope)}</select>
          <select class="input" name="rm-status" aria-label="Status">${options([['','All statuses'], ...Object.entries(statuses), ['verified','Verified'], ['stale','Claim expired'], ['failed','Failed check']], filters.status)}</select>
          <span class="label" aria-live="polite" data-rm-total></span>
        </div>
      </div><div data-rm-bulk hidden></div><div class="stack gap-6" data-rm-list></div>`;
  }

  const fields = x => [x.id, x.title, x.summary, x.goal, ...(x.exit || [])].join(' ').toLowerCase();
  const labels = new Map(Object.values(lists).flat().map(x => [x, fields(x)]));
  const ms = new Map(milestones.map(m => [m.id, m]));
  const caps = new Map(capabilities.map(c => [c.id, c]));

  function showGroups() {
    const { group, scope, status: state, query } = filters;
    const q = query.trim().toLowerCase();
    const matches = t => {
      if (scope && t.scope !== scope) return false;
      if (state === 'verified') { if (!isVerified(t)) return false; }
      else if (state === 'stale') { if (!isStale(t)) return false; }
      else if (state === 'failed') { if (!t.checks.some(c => c.state === 'fail')) return false; }
      else if (state && state !== t.status) return false;
      return !q || [t.id, t.title, t.desc, t.agent, ...t.deps, ...t.checks.flatMap(c => [textOf(c), c.note]),
        labels.get(streams.get(t.id)), labels.get(ms.get(t.milestone)), labels.get(caps.get(t.capability))].join(' ').toLowerCase().includes(q);
    };
    const buckets = new Map(lists[group].map(x => [x.id, { item: x, all: [], visible: [] }]));
    const other = { item: null, all: [], visible: [] };
    let total = 0;
    for (const t of tasks) {
      const b = buckets.get(group === 'ws' ? streams.get(t.id).id : t[group]) || other;
      b.all.push(t);
      if (matches(t)) { b.visible.push(t); total++; }
    }
    const filtered = scope || state || q;
    const sections = [...buckets.values(), other].filter(({ item, visible }) => visible.length || (item && !state &&
      (!scope || (group === 'capability' && item.scope === scope)) && (!q || labels.get(item).includes(q))));
    chosen.clear();
    showBulk();
    find('[data-rm-total]').textContent = filtered ? `${total} ${total === 1 ? 'match' : 'matches'}` : '';
    const first = group === 'capability' ? group : !milestones.length ? 'milestone' : !workstreams.length ? 'ws' : group;
    find('[data-rm-list]').innerHTML = sections.map(({ item, all, visible }) => {
      if (!item) return `<section><h2 class="t-lg">No ${names[group]}</h2>${visible.map(taskRow).join('')}</section>`;
      const { id, title, summary, goal, signedAt } = item;
      const heading = group === 'milestone' ? `<button type="button" class="rm-link" data-rm="open" data-id="${esc(id)}">${esc(title)} ${icon('chevron-right')}</button>` : esc(title);
      const cap = group === 'capability';
      const select = cap ? `<input type="checkbox" class="check" data-rm-cap="${esc(id)}" aria-label="Select ${esc(title)}">` : '';
      const action = group === 'ws' ? button('edit-ws','Edit workstream', id) : cap ?
        `<select class="input rm-disposition" aria-label="Scope for ${esc(title)}" data-rm-scope="${esc(id)}">${options(Object.entries(scopes), item.scope)}</select>` : '';
      const rows = visible.map(taskRow).join('');
      const compact = !filtered && (visible.length > 7 || tasks.length > 24);
      return `<section class="rm-section stack gap-3">
        <div class="row wrap between"><div class="row rm-heading gap-2">${select}<h2 class="t-lg">${heading}</h2>
          ${signedAt ? badge('Signed off','success') : ''}</div>${cap ? action : progress(all)}</div>
        ${goal || summary ? `<p class="muted t-sm">${esc(goal || summary)}</p>` : ''}
        ${visible.length ? (compact ? `<details class="disclosure"><summary>${count(visible.length,'task')}</summary>${rows}</details>` : `<div>${rows}</div>`) : `<p class="muted t-sm">${all.length ? 'No matching tasks.' : 'No tasks yet.'}</p>`}
        ${cap ? `<div>${discuss(id)}</div>` : ''}
        ${group === 'ws' ? `<div class="row wrap gap-1">${action}${discuss(id)}${canAdd ? addTask(id) : ''}</div>` : ''}
      </section>`;
    }).join('') || (filtered ? empty('No matches', 'Try a different search or clear the filters.', button('clear','Clear filters','','secondary')) :
      empty(`No ${groups[group].toLowerCase()} yet`, `Add a ${names[first]} to group tasks.`));
  }

  function showBulk() {
    const bar = find('[data-rm-bulk]');
    bar.hidden = !chosen.size;
    bar.innerHTML = chosen.size ? `<div class="row wrap gap-2 rm-selection"><strong class="t-sm">${chosen.size} selected</strong>
      ${Object.entries(scopes).map(([id, label]) => button('bulk', id === 'later' ? 'Move to later' : label, id, 'secondary sm')).join('')}
      ${button('clear-selection','Clear')}</div>` : '';
  }

  function detailHeader(x, kind) {
    return `<div class="row between wrap gap-1">${back}<div class="row gap-1">${discuss(x.id)}${button('edit-' + kind, `${icon('edit')} Edit ${names[kind]}`, x.id, 'secondary sm')}</div></div>
      <header class="stack gap-3"><h1>${esc(x.title)} <span class="muted t-lg">${esc(x.id)}</span></h1>
      ${x.desc || x.goal ? `<p class="rm-copy">${esc(x.desc || x.goal)}</p>` : ''}</header>`;
  }

  function checksPanel(checks, label, editable) {
    const passed = checks.filter(c => c.state === 'pass' && c.note?.trim()).length;
    return `<section class="stack gap-2"><div class="row between"><h2 class="t-lg">${label}</h2>
      ${checks.length ? `<span class="label">${passed} of ${checks.length} passed</span>` : ''}</div>
      ${checks.length ? `<div class="rows">${checks.map((c, i) => {
        const missing = c.state === 'pass' && !c.note?.trim();
        const info = [c.by, date(c.at)].filter(Boolean).join(' · ');
        return `<div class="row rm-check"><div class="stack gap-2 grow"><p>${esc(textOf(c))}</p>
          <div class="row wrap gap-2">${badge(missing ? 'Needs evidence' : results[c.state] || 'Untested', missing || c.state === 'fail' ? 'danger' : c.state === 'pass' ? 'success' : '')}${info ? `<span class="muted t-sm">${esc(info)}</span>` : ''}</div>
          ${c.note ? `<p class="t-sm muted rm-copy">${esc(c.note)}</p>` : ''}</div>
          ${editable ? button('check', c.state === 'untested' ? 'Report' : 'Update', i, 'secondary sm') : ''}</div>`;
      }).join('')}</div>` : `<p class="muted">${current ? 'Edit the task to add a check.' : 'Edit the milestone to add exit criteria.'}</p>`}</section>`;
  }

  function links(title, ids) {
    return !ids.length ? '' : `<section class="stack gap-2"><h2 class="t-lg">${title}</h2><div>${ids.map(id =>
      byId.has(id) ? taskRow(byId.get(id)) : `<p class="danger t-sm">${esc(id)} is missing. Edit the task to update its dependencies.</p>`).join('')}</div></section>`;
  }

  function ticket(t) {
    const m = ms.get(t.milestone);
    const cap = caps.get(t.capability);
    const leased = t.leaseUntil && (isStale(t) || t.agent !== 'you');
    const canWork = meta.running && inScope(t) && !leased;
    const ready = canStart(project, t);
    const blocked = taskBlock(project, t, false);
    const complete = !blocked && isVerified({ ...t, status: 'done' });
    const note = !inScope(t) ? 'Move this task into scope to work on it.' : leased ? 'Release the claim before updating status or checks.' :
      !meta.running ? 'Choose Allow work in Now to update task status.' : blocked || (t.status === 'planned' && !ready ? taskBlock(project, t) :
      !complete ? 'Pass every check with evidence before marking this task done.' : '');
    const choices = Object.entries(statuses).filter(([s]) => s === t.status || ((s !== 'doing' || ready) && (s !== 'done' || complete)));
    return `${detailHeader(t, 'task')}
      <div class="row wrap gap-2">${m ? button('open', `${icon('flag')} <span class="truncate">${esc(m.title)}</span>`, m.id, 'secondary sm rm-parent') : ''}
        <span class="muted t-sm">${esc([...new Set([cap?.title, streams.get(t.id).title, t.agent])].filter(Boolean).join(' · '))}</span></div>
      <div class="stack gap-2 rm-state"><div class="row wrap gap-3">${status(t)}
        ${canWork ? `<form class="row gap-2" data-rm-status><select class="input" aria-label="Task status" name="status">${options(choices, t.status)}</select>
          <button type="submit" class="btn secondary sm" disabled>Update status</button></form>` : inScope(t) ? button('now', 'View now') : ''}</div>
        ${note ? `<p class="t-sm muted">${esc(note)}</p>` : ''}</div>
      ${checksPanel(t.checks, 'Checks', !leased && inScope(t))}
      ${links('Needs', t.deps)}${links('Unblocks', tasks.filter(x => x.deps.includes(t.id)).map(x => x.id))}
      <div>${button('delete', `${icon('trash')} Delete task`, t.id)}</div>`;
  }

  function milestonePage(m) {
    const all = tasks.filter(t => t.milestone === m.id);
    const active = all.filter(inScope);
    const criteria = exits(m);
    const reason = executionBlock(project, true) || (!active.length ? 'Add a task in scope before signing off.' :
      !active.every(isVerified) ? 'Verify every task in scope before signing off.' : !criteria.length || criteria.some(c => c.state !== 'pass' || !c.note?.trim()) ?
        'Pass every exit check with evidence before signing off.' : '');
    return `${detailHeader(m, 'milestone')}
      <div class="rm-state stack gap-2"><div class="row wrap between">${progress(all)}
        ${m.signedAt ? badge(`Signed off ${date(m.signedAt)}`, 'success') : `<button type="button" class="btn sm" data-rm="signoff"${reason ? ' disabled' : ''}>Sign off</button>`}</div>
        ${!m.signedAt && reason ? `<p class="t-sm muted">${esc(reason)}</p>` : ''}</div>
      ${checksPanel(criteria, 'Exit checks', true)}
      <section class="stack gap-3"><div class="row between"><h2 class="t-lg">Tasks</h2>${canAdd ? addTask() : button('add-ws','Add workstream','','secondary sm')}</div>
        ${all.length ? `<div>${all.map(taskRow).join('')}</div>` : '<p class="muted">No tasks yet.</p>'}</section>`;
  }

  app.innerHTML = `${focus ? current ? ticket(current) : milestone ? milestonePage(milestone) :
    empty('Not in this plan', 'Choose another task or milestone.', back) : overview()}
    <p class="danger t-sm" role="alert" hidden></p><dialog class="dialog rm-dialog" aria-labelledby="rm-dialog-title"></dialog>`;
  root.replaceChildren(app);
  if (!focus) showGroups();
  const dialog = find('dialog');
  let busy = false;
  async function submit(control, perform) {
    if (busy) return;
    const target = dialog.open ? dialog : app;
    const error = target.querySelector('[role="alert"]');
    error.hidden = true;
    control.setAttribute('aria-busy', 'true');
    control.inert = true;
    busy = true;
    try {
      const ok = await perform();
      if (ok !== false && dialog.open) dialog.close();
    } catch (e) {
      error.textContent = e.message || 'The change was not saved. Try again.';
      error.hidden = false;
      error.scrollIntoView({ block: 'nearest' });
    } finally {
      busy = false;
      control.inert = false;
      control.removeAttribute('aria-busy');
    }
  }
  function edit(title, body, label, save) {
    dialog.innerHTML = `<form class="stack"><h2 class="t-lg" id="rm-dialog-title">${esc(title)}</h2>${body}
      <p class="danger t-sm" role="alert" hidden></p><div class="actions">${button('close','Cancel','','secondary')}
      <button type="submit" class="btn">${label}</button></div></form>`;
    const form = dialog.querySelector('form');
    form.onsubmit = e => {
      e.preventDefault();
      const data = Object.fromEntries(new FormData(form));
      submit(form, () => save(data));
    };
    dialog.oncancel = e => { if (busy) e.preventDefault(); };
    dialog.showModal();
    dialog.scrollTop = 0;
    return form;
  }
  function field(name, label, value = '', attrs = '', hint = '', area = false) {
    const common = `class="input" name="${name}" id="rm-${name}" autocomplete="off" ${attrs}`;
    return `<div class="field"><label for="rm-${name}">${label}</label>${area ? `<textarea ${common} rows="2">${esc(value)}</textarea>` :
      `<input type="text" inputmode="text" ${common} value="${esc(value)}">`}${hint ? `<small>${hint}</small>` : ''}</div>`;
  }
  function choice(name, label, pairs, value) {
    return `<div class="field"><label for="rm-${name}">${label}</label><select class="input" name="${name}" id="rm-${name}">${options(pairs, value)}</select></div>`;
  }
  function checkDialog(index) {
    const c = (current?.checks || exits(milestone))[index];
    const form = edit('Report check', `<p>${esc(textOf(c))}</p>
      ${choice('state', 'Result', Object.entries(results), c.state)}
      ${field('note', 'Evidence', c.note, 'maxlength="600"', 'A passing check needs a test result or a link.', true)}`, 'Save result',
      ({ state, note }) => send({ op: current ? 'check.set' : 'milestone.check', id: focus, index, state, note: note.trim() }));
    const { note, state } = form.elements;
    form.oninput = () => note.setCustomValidity(state.value === 'pass' && !note.value.trim() ? 'Add evidence for this check.' : '');
    form.oninput();
  }

  function author(kind, item, defaultWs) {
    const title = `${item ? 'Edit' : 'Add'} ${names[kind]}`;
    const data = item || {};
    const required = `required autofocus pattern=".*\\S.*" maxlength="${kind === 'task' ? 120 : 80}"`;
    let body = field('title', 'Title', data.title, required);
    if (kind === 'task') {
      body += field('desc', 'Description', data.desc, 'maxlength="4000"', '', true);
      body += `<div class="grid rm-fields">
        ${item ? '' : choice('ws', 'Workstream', pairs(workstreams), defaultWs)}
        ${milestones.length ? choice('milestone', 'Milestone', pairs(milestones), data.milestone || milestone?.id) : ''}
        ${capabilities.length ? choice('capability', 'Capability', [['', 'None'], ...capabilities.map(c => [c.id, c.title])], data.capability) : ''}
        ${item ? choice('scope', 'Scope', Object.entries(scopes), data.scope) : ''}
      </div>`;
      body += field('checks', 'Done when', (data.checks || []).map(textOf).join('\n'), '', 'One check per line.', true);
      body += field('deps', 'Needs', data.deps?.join(', '), 'autocapitalize="characters"', 'Separate task IDs with commas.');
    } else if (kind === 'milestone') {
      body += field('goal', 'Goal', data.goal, 'maxlength="300"', '', true);
      body += field('exit', 'Exit criteria', data.exit?.join('\n'), '', 'One check per line.', true);
    } else {
      body += field('summary', 'Summary', data.summary, 'maxlength="600"', '', true);
    }
    edit(title, body, 'Review impact', values => {
      for (const key in values) values[key] = values[key].trim();
      if ('deps' in values) values.deps = [...new Set(values.deps.toUpperCase().split(/[,\s]+/).filter(Boolean))];
      for (const key of ['checks', 'exit']) if (key in values) {
        values[key] = lines(values[key]);
        const limit = key === 'checks' ? 400 : 300;
        if (values[key].some(line => line.length > limit)) throw new Error(`Keep each check to ${limit} characters.`);
      }
      if (!item && !values.capability) delete values.capability;
      if (!item) return preview([{ op: `${kind}.add`, ...values }], title);
      // Omit unchanged fields: even a no-op rewrite of checks can discard evidence.
      const patch = {};
      for (const [key, value] of Object.entries(values)) {
        const old = key === 'checks' ? data.checks.map(textOf) : data[key] ?? '';
        if (JSON.stringify(value) !== JSON.stringify(old)) patch[key] = value;
      }
      if (!Object.keys(patch).length) throw new Error('Nothing changed. Edit a field or cancel.');
      return preview([{ op: `${kind}.update`, id: data.id, patch }], title);
    });
  }

  function changeScope(ids, scope) {
    const ops = capabilities.filter(c => ids.has(c.id) && c.scope !== scope).map(c => ({ op: 'capability.scope', id: c.id, scope }));
    if (!ops.length) throw new Error('These capabilities already have that scope. Choose another scope.');
    return preview(ops, `Change scope: ${scopes[scope]}`);
  }
  app.onclick = e => {
    const el = e.target.closest('button[data-rm]');
    if (!el || busy) return;
    const { rm: action, id } = el.dataset;
    el.closest('[popover]')?.hidePopover();
    switch (action) {
      case 'back': return go('plan');
      case 'now': return go('now');
      case 'open': return go('plan/' + encodeURIComponent(id));
      case 'discuss': return go('threads?ref=' + encodeURIComponent(id));
      case 'clear':
        filters.query = filters.scope = filters.status = '';
        for (const k of ['query', 'scope', 'status']) find(`[name="rm-${k}"]`).value = '';
        showGroups();
        return find('[name="rm-query"]').focus();
      case 'clear-selection':
        chosen.clear();
        for (const box of app.querySelectorAll('[data-rm-cap]')) box.checked = false;
        return showBulk();
      case 'bulk': return submit(el, () => changeScope(chosen, id));
      case 'close': return dialog.close();
      case 'check': return checkDialog(Number(id));
      case 'signoff': return submit(el, () => send({ op: 'milestone.signoff', id: focus }));
      case 'delete': return submit(el, async () => {
        if (await preview([{ op: 'task.delete', id }], `Delete ${id}?`)) go('plan');
      });
      case 'edit-task': return author('task', current);
      case 'edit-milestone': return author('milestone', milestone);
      case 'edit-ws': return author('ws', workstreams.find(w => w.id === id));
      default: if (action.startsWith('add-')) author(action.slice(4), null, id);
    }
  };
  app.oninput = e => {
    if (e.target.name !== 'rm-query') return;
    filters.query = e.target.value;
    showGroups();
  };
  app.onchange = e => {
    const el = e.target;
    if (['rm-group','rm-scope','rm-status'].includes(el.name)) {
      filters[el.name.slice(3)] = el.value;
      showGroups();
    } else if (el.hasAttribute('data-rm-cap')) {
      if (el.checked) chosen.add(el.dataset.rmCap);
      else chosen.delete(el.dataset.rmCap);
      showBulk();
    } else if (el.hasAttribute('data-rm-scope')) {
      const id = el.dataset.rmScope;
      const scope = el.value;
      el.value = capabilities.find(c => c.id === id).scope;
      submit(el, () => changeScope(new Set([id]), scope));
    } else if (el.name === 'status') {
      el.form.querySelector('button').disabled = el.value === current.status;
    }
  };
  const statusForm = find('[data-rm-status]');
  if (statusForm) statusForm.onsubmit = e => {
    e.preventDefault();
    const status = statusForm.elements.status.value;
    if (status !== current.status) submit(statusForm, () => send({ op: 'task.update', id: focus, patch: { status } }));
  };
}
