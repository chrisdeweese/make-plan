import test from 'node:test';
import assert from 'node:assert/strict';
import { applyThread, getThreads } from '../lib/threads.mjs';
import { openSnapshot } from '../lib/store.mjs';
import { renderThreadPage, sessionLink, threadTarget } from '../public/threads.js';

const at = '2026-01-03T10:00:00.000Z';
const url = 'https://example.test/s/34';
const project = () => ({
  meta: { name: 'Fixture', milestones: [{ id: 'M1', title: 'First' }], capabilities: [{ id: 'c1', title: 'Search' }] },
  workstreams: [{ id: 'UI', title: 'Screens', tasks: [{ id: 'UI-01', title: 'Filter', sessionUrl: url }] }],
  decisions: [{ id: 'Q-01', title: 'Which input?', why: 'Time to search', ws: ['UI'], by: 'M1',
    options: [{ id: 'a', label: 'Text' }, { id: 'b', label: 'Voice' }], rec: 'a', reason: 'Works offline' }],
});
const thread = (s, id) => getThreads(s.load()).find(t => t.id === id);

test('direct writes mutate only the supplied snapshot, never dispatch nested operations', () => {
  const p = project();
  const log = [];
  const ctx = { fail: assert.fail, by: 'you', now: () => at, log: (...args) => log.push(args), run: assert.fail };
  for (const ref of ['plan', 'UI', 'UI-01', 'M1', 'c1']) {
    assert.ok(threadTarget(p, ref));
    const { id } = applyThread(p, { op: 'thread.add', ref, text: '  Next step  ' }, ctx);
    const saved = p.meta.threads.at(-1);
    assert.equal(saved.id, id);
    assert.deepEqual(saved.messages, [{ by: 'you', at, text: 'Next step' }]);
    assert.equal(saved.needsOwner, false);
    assert.equal(log.at(-1)[1], ref);
  }
  assert.equal(log.length, 5);
  assert.equal(new Set(getThreads(p).map(t => t.id)).size, 6);
});

test('agent replies, acknowledgement, resolution, reopen and session links survive reloading', () => {
  let s = openSnapshot(project());
  const { id } = s.apply({ op: 'thread.add', ref: 'UI-01', text: 'Filter by date.', title: 'Dates' });
  assert.equal(thread(s, id).sessionUrl, url);
  s.apply({ op: 'thread.ack', actor: 'Agent A', id });
  assert.equal(thread(s, id).ackBy, 'Agent A');
  assert.ok(thread(s, id).ackAt);
  s.apply({ op: 'thread.reply', actor: 'Agent A', id, text: 'Which date?' });
  assert.equal(thread(s, id).ackAt, undefined);
  assert.equal(thread(s, id).needsOwner, true);
  s.apply({ op: 'thread.reply', id, text: 'Last updated.' });
  assert.equal(thread(s, id).needsOwner, false);
  s.apply({ op: 'thread.resolve', id });
  assert.ok(thread(s, id).resolvedAt);
  assert.throws(() => s.apply({ op: 'thread.reply', id, text: 'Too late' }), /Reopen/);
  s = openSnapshot(JSON.parse(JSON.stringify(s.load())));
  s.apply({ op: 'thread.reopen', id });
  assert.ok(!thread(s, id).resolvedAt);
  assert.deepEqual(thread(s, id).messages.map(m => m.by), ['you', 'Agent A', 'you']);
  assert.equal(thread(s, id).sessionUrl, url);
});

test('old questions have stable links and are answered atomically, even for identical prompts', () => {
  const p = project();
  const q = { text: 'Which filter?', ref: 'UI-01', by: 'Agent', at };
  p.meta.attention = [{ text: 'Unrelated' }, q, { ...q }];
  const before = structuredClone(p);
  const questions = getThreads(p).filter(t => t.kind === 'question');
  assert.deepEqual(p, before);
  assert.equal(new Set(questions.map(t => t.id)).size, 3);
  const s = openSnapshot(p);
  s.apply({ op: 'attention.clear', index: 0 });
  const id = questions[1].id;
  assert.throws(() => s.apply({ op: 'thread.reply', id, text: '  ' }));
  assert.equal(s.load().meta.attention.length, 2);
  s.apply({ op: 'thread.reply', id, text: 'Date' });
  assert.deepEqual(s.load().meta.attention, [q]);
  assert.equal(thread(s, questions[2].id).needsOwner, true);
  assert.equal(thread(s, id).needsOwner, false);
  assert.deepEqual(thread(s, id).messages.map(m => m.text), ['Which filter?', 'Date']);
  s.apply({ op: 'thread.ack', actor: 'Agent', id });
  assert.equal(s.load().meta.threads.length, 1);
  assert.equal(getThreads(s.load()).filter(t => t.kind === 'question').length, 2);
});

test('notes on all three levels coexist with CLI resolution and retain previous replies', () => {
  const p = project();
  for (const owner of [p.meta, p.workstreams[0], p.workstreams[0].tasks[0]]) owner.notes = [{ text: 'Filter by date', by: 'you', at }];
  const s = openSnapshot(p);
  const notes = getThreads(s.load()).filter(t => t.kind === 'note');
  assert.equal(notes.length, 3);
  for (const { id, ref } of notes) {
    s.apply({ op: 'thread.reply', id, actor: 'Builder', text: 'On it' });
    s.apply({ op: 'note.resolve', ref, index: 0, reply: 'Added' });
    assert.ok(thread(s, id).resolvedAt);
    s.apply({ op: 'thread.reopen', id });
    assert.ok(!threadTarget(s.load(), ref).notes[0].resolved);
    s.apply({ op: 'thread.resolve', id });
    assert.ok(threadTarget(s.load(), ref).notes[0].resolved);
    assert.deepEqual(thread(s, id).messages.map(m => m.text), ['Filter by date', 'On it', 'Added']);
  }
  assert.equal(getThreads(s.load()).filter(t => t.kind === 'note').length, 3);
});

test('decision replies do not answer or dismiss a decision; current answers and recommendations stay live', () => {
  const s = openSnapshot(project());
  const id = 'Q-01';
  s.apply({ op: 'thread.reply', id, text: 'How much storage?' });
  assert.throws(() => s.apply({ op: 'thread.resolve', id }), /Answer/);
  assert.equal(thread(s, id).needsOwner, true);
  assert.equal(thread(s, id).decision.reason, 'Works offline');
  s.apply({ op: 'decision.answer', id, option: 'other', text: 'Both' });
  assert.equal(thread(s, id).needsOwner, false);
  assert.ok(thread(s, id).resolvedAt);
  assert.equal(thread(s, id).messages.at(-1).text, 'Both');
  s.apply({ op: 'thread.reopen', id });
  assert.ok(!thread(s, id).resolvedAt);
  s.apply({ op: 'thread.reply', id, actor: 'Agent', text: 'I will add both.' });
  assert.equal(thread(s, id).decision.answer.text, 'Both');
  s.apply({ op: 'decision.answer', id, option: null });
  assert.equal(thread(s, id).needsOwner, true);
  s.apply({ op: 'decision.acceptAll' });
  assert.deepEqual(thread(s, id).messages.filter(m => m.answer).map(m => m.text), ['Text']);
  assert.equal(getThreads(s.load()).length, 1);
});

test('reject unsafe links, missing targets and invalid changes before committing', () => {
  const s = openSnapshot(project());
  const before = s.load();
  for (const link of ['javascript:alert(1)', '//example.test', 'data:text/html,Hi', 'https://name:pass@example.test/']) {
    assert.equal(sessionLink(link), undefined);
    assert.throws(() => s.apply({ op: 'thread.add', text: 'Test', sessionUrl: link }));
  }
  for (const patch of [{ ref: 'gone' }, { text: ' ' }, { text: 'x'.repeat(4001) }, { needsOwner: 'false' }, { op: 'thread.resolve', id: 'gone' }]) {
    assert.throws(() => s.apply({ op: 'thread.add', text: 'Test', ...patch }));
  }
  assert.deepEqual(s.load(), before);
});

test('rendering keeps only valid work and session links and escapes all supplied text', () => {
  const p = { ...project(), id: 'a/b' };
  p.meta.attention = [{ ref: 'UI-01', text: '<script>bad()</script>', sessionUrl: 'javascript:alert(1)' }];
  const q = getThreads(p).find(t => t.kind === 'question');
  const page = options => renderThreadPage({ project: p, ...options });
  assert.ok(page().includes(`href="#/p/a%2Fb/threads/${q.id}"`));
  const view = page({ threadId: q.id });
  assert.ok(view.includes('href="#/p/a%2Fb/plan/UI-01"'));
  assert.ok(view.includes(`href="${url}"`));
  assert.doesNotMatch(view, /<script>|javascript:/);
  assert.match(view, /&lt;script&gt;/);
  assert.match(view, />Answer<\/button>/);
  assert.match(page({ ref: 'M1' }), /plan\/M1/);
  assert.match(page({ ref: 'c1' }), /Start thread/);
  assert.doesNotMatch(page({ ref: 'gone' }), /<form/);
});

test('decision drafts are distinct from discussion drafts, with recommendations and one primary save', () => {
  const html = renderThreadPage({ project: project(), threadId: 'Q-01' }, {
    'decision.answer': { option: 'b', text: 'Use a mic' },
    'thread.reply': { text: 'Question about audio </textarea>' },
  });
  assert.match(html, /Recommended/);
  assert.match(html, /Works offline/);
  assert.match(html, /value="b" required checked/);
  assert.match(html, /Use a mic<\/textarea>/);
  assert.match(html, /audio &lt;\/textarea&gt;/);
  assert.equal(html.match(/<button class="btn">/g).length, 1);
  assert.doesNotMatch(html, /thread.resolve/);
});

test('acknowledging a question does not answer it, and reopening a dismissed question restores attention', () => {
  const s = openSnapshot({ ...project(), meta: { attention: [{ text: 'Which font?', by: 'Builder' }] } });
  const id = getThreads(s.load()).find(t => t.kind === 'question').id;
  s.apply({ op: 'thread.ack', id });
  assert.equal(thread(s, id).needsOwner, true);
  assert.equal(thread(s, id).ackBy, 'you');
  s.apply({ op: 'thread.resolve', id });
  assert.equal(thread(s, id).needsOwner, false);
  s.apply({ op: 'thread.reopen', id });
  assert.equal(thread(s, id).needsOwner, true);
  assert.equal(thread(s, id).ackAt, undefined);
  assert.equal(thread(s, id).messages.length, 1);
});
