// Offline suggestions are examples, not facts about the project. The owner can replace every one.
// A recipe names an optional input capability and one or more tickets, each with two observable checks.
const recipes = new Map();
function recipe(id, title, needs, ...tickets) {
  recipes.set(id, { id, title, summary: tickets[0][1], needs, tickets });
}
recipe('stock', 'Pantry inventory', null,
  ['Food entry', 'Keep a count and an optional use-by date for each food.', 'Add 2 apples without a date. The list shows 2 apples after reopening.', 'Milk bought on 2 dates can have 2 separate use-by dates.'],
  ['Using up food', 'Subtract the amount used from the chosen batch.', 'Use 1 of 2 apples. The pantry shows 1 left.', 'Using the last apple takes it off the list without changing other foods.']);
recipe('expiry', 'Use-by list', 'stock',
  ['Food due first', 'Show what to eat first, with overdue food separate.', 'Milk due today appears before eggs due tomorrow.', 'Undated food never appears as overdue.']);
recipe('scan', 'Barcode entry', 'stock',
  ['Product lookup', 'Look up a scanned food and confirm the name before adding it.', 'Scanning a known barcode fills the product name without changing the count.', 'An unknown barcode leaves manual entry available.']);
recipe('slot', 'Available times', null,
  ['Open hours', 'Show open time slots for a selected day.', 'With 30 minute slots from 9 to 10, show 9 and 9:30 only.', 'A closed day has no bookable times.']);
recipe('book', 'Reservations', 'slot',
  ['Booking confirmation', 'Reserve a time and show who has it.', 'A confirmed time disappears from the open list.', 'Two requests for the same last slot yield only 1 confirmation.'],
  ['Cancellations', 'Release the time when a reservation is cancelled.', 'Cancellation restores the exact slot.', 'A second cancellation cannot undo a newer reservation.']);
recipe('deck', 'Study material', null,
  ['Question cards', 'Pair a practice question with its answer.', 'A new card hides its answer until the learner asks to see it.', 'Editing one answer leaves the rest of the deck alone.']);
recipe('study', 'Practice sessions', 'deck',
  ['Answer review', 'Run a round and offer another try at missed questions.', 'With 2 correct answers out of 3, the score reads 2 of 3.', 'Only the missed question returns for another try.']);
recipe('round', 'Playable round', null,
  ['Player controls', 'Let the player act in a small playable space.', 'One input changes the player state once.', 'Input while paused does not change the round.'],
  ['Round ending', 'Give the player a clear goal and stop play at the result.', 'Reaching the goal ends the round once.', 'After the result, controls cannot change the score.']);
recipe('retry', 'Replay', 'round',
  ['Fresh attempt', 'Start another round without leaving the game.', 'A retry starts at the original position with a clean score.', 'After 3 restarts, each input still fires once.']);
recipe('expense', 'Expense log', null,
  ['Payment entry', 'Record dated expenses with amounts and categories.', 'A payment of 3.05 keeps its cents after reopening.', 'Editing the amount changes the original payment instead of adding one.']);
recipe('budget', 'Spending limits', 'expense',
  ['Category balance', 'Compare spending against a limit for the selected month.', 'Payments of 20 and 35 against a 50 limit show 5 over.', 'A payment in the next month does not change this month’s balance.']);
recipe('habit', 'Daily check-ins', null,
  ['Daily record', 'Mark a habit for a particular day and undo a mistaken entry.', 'Checking the same day twice leaves 1 entry.', 'Undo clears that day without changing yesterday.']);
recipe('history', 'Habit history', 'habit',
  ['Weekly record', 'Show check-ins by habit and day.', 'Monday and Wednesday check-ins show 2 days for the week.', 'A missed Tuesday stays blank after switching weeks and back.']);
recipe('draft', 'Drafts', null,
  ['Private draft', 'Write and revise a piece before sharing it.', 'Reopening a draft shows the latest saved title and body.', 'Readers cannot find the draft in the published list.']);
recipe('publish', 'Publishing', 'draft',
  ['Reader view', 'Publish a chosen revision at a stable address.', 'The address opens the published revision for a reader.', 'Editing the draft leaves the published version unchanged.']);
recipe('items', 'Product listings', null,
  ['Product details', 'Show a product, its price and whether it is available.', 'Changing a price updates both the list and detail views.', 'The last sale marks the product unavailable.']);
recipe('cart', 'Shopping basket', 'items',
  ['Basket totals', 'Choose quantities and review the total before ordering.', '2 items at 4.50 total 9.00.', 'Taking one out recalculates the count and total together.']);
recipe('order', 'Orders', 'cart',
  ['Order receipt', 'Record an order from the confirmed basket.', 'The receipt matches the quantities and total at confirmation.', 'Retrying the same confirmation cannot create a second order.']);
recipe('jobs', 'Project tickets', null,
  ['Ticket details', 'Record work with a title and a test for completion.', 'Two tickets with the same title get distinct IDs.', 'Changing a test leaves other tickets unchanged.']);
recipe('roadmap', 'Milestones', 'jobs',
  ['Build order', 'Group related tickets by the result they deliver.', 'A prerequisite appears no later than its dependent ticket.', 'A circular dependency names the tickets involved.']);
recipe('route', 'Trip stops', null,
  ['Ordered stops', 'Choose stops and put them in travel order.', 'Moving the last of 3 stops to the start preserves all 3.', 'Deleting a stop leaves the others in order.']);
recipe('map', 'Route map', 'route',
  ['Route preview', 'Draw the journey in stop order.', 'A route from A via B to C shows 2 legs.', 'A missing location identifies the stop instead of drawing a false leg.']);
recipe('training', 'Workout log', null,
  ['Exercise entry', 'Record a session with exercises and sets.', 'A session with 2 sets of 8 keeps both sets after reopening.', 'Editing one set leaves the other unchanged.']);
recipe('progress', 'Training progress', 'training',
  ['Session comparison', 'Compare the same exercise across sessions.', 'Going from 8 to 10 reps shows a gain of 2.', 'An exercise with only 1 result has no invented baseline.']);
recipe('alerts', 'Reminders', null,
  ['Reminder delivery', 'Schedule a reminder and let the recipient cancel it.', 'A reminder fires once at the chosen local time.', 'Cancelling before the due time prevents delivery.']);
recipe('offline', 'Offline use', null,
  ['Offline recovery', 'Keep work available without a connection.', 'After disconnecting, open the last saved example and make a change.', 'Restart offline and confirm the change is still there.']);
recipe('search', 'Search', null,
  ['Matching results', 'Find matching entries and clear the search.', 'A unique phrase returns only the entry that contains it.', 'Clearing a query with no matches restores the full list.']);
recipe('export', 'Export', null,
  ['Exported copy', 'Save a copy of the chosen records outside the project.', 'The copy contains the selected records once each and no others.', 'Names with commas and accented letters survive reopening.']);
recipe('import', 'Import', null,
  ['Import preview', 'Check incoming records before saving them.', 'A preview counts valid records and identifies the bad row.', 'Cancelling the preview leaves existing records unchanged.']);

const domains = [
  [/\b(pantr(?:y|ies)|fridge|food waste|grocer(?:y|ies))\b/i, 'stock expiry'],
  [/\b(bookings?|book (?:an? |the )?(?:room|time|class|slot|appointment)|appointments?|reservations?|time slots?)\b/i, 'slot book'],
  [/\b(flash ?cards?|quizz?es|quiz|spaced repetition|vocabulary)\b/i, 'deck study'],
  [/\b(video game|game|platformer|roguelike)\b/i, 'round retry'],
  [/\b(budget(?:ing)?|expenses?|spending tracker)\b/i, 'expense budget'],
  [/\b(habits?|daily check-?ins?)\b/i, 'habit history'],
  [/\b(blog|newsletters?|publishing platform)\b/i, 'draft publish'],
  [/\b(online (?:shop|store)|marketplace|e-?commerce|shopping cart|storefront)\b/i, 'items cart order'],
  [/\b(project (?:management|planner|tracker)|issue tracker|roadmaps?|kanban|task manager)\b/i, 'jobs roadmap'],
  [/\b(itinerar(?:y|ies)|trip planner|road trip|route planner|plan trips)\b/i, 'route map'],
  [/\b(workouts?|weightlifting|gym log)\b/i, 'training progress'],
];
const extras = [
  [/\bbarcodes?\b/i, 'scan'], [/\b(remind(?:s|ers?)?|notifications?|alerts?)\b/i, 'alerts'],
  [/\b(offline|no internet|without (?:a connection|internet))\b/i, 'offline'],
  [/\bsearch(?:es|able|ing)?\b/i, 'search'], [/\bexport(?:s|ing)?\b/i, 'export'], [/\bimport(?:s|ing)?\b/i, 'import'],
];
const clean = value => String(value ?? '').trim();
const upper = s => s.charAt(0).toUpperCase() + s.slice(1);
const compact = s => clean(s).replace(/\s+/g, ' ').replace(/[.!?]+$/, '');
const tidyTitle = s => upper(compact(s).slice(0, 72));
const negative = /\b(?:without|excluding|except|no|not|never|skip|avoid|don['’]t (?:include|want|need))\s+(?!internet\b|a connection\b)([^.;\n]+)/i;

// Capture only explicit wording. Missing answers stay blank, including when the interview is skipped.
export function inferBrief(pitch) {
  const s = clean(pitch);
  const part = re => compact(s.match(re)?.[1]);
  return {
    who: part(/\b(?:for|lets?|helps?)\s+([^.,:;\n]+?)(?=\s+(?:who|that|to|so|with|without|track|find|manage|see|save|create|share|book|scan|plan|build|learn|can|keep)\b|[.,:;\n]|$)/i),
    problem: part(/\b(?:because|who|struggle to|tired of|problem:|instead of)\s+([^.;\n]+)/i),
    outcome: part(/\b(?:so (?:that )?|goal: |outcome: |in order to )([^.;\n]+)/i),
    constraints: part(/\b((?:must |needs? to (?:work|run)|only on )[^.;\n]+|offline(?:[- ]first)?|iOS(?: only)?|Android(?: only)?|local[- ]only|no internet)\b/i),
    excluded: [...s.matchAll(new RegExp(negative.source, 'gi'))].map(m => compact(m[1])).join(', '),
  };
}

export function suggestName(pitch) {
  const start = compact(pitch).replace(/^(?:i (?:want|need) (?:to )?)?(?:(?:build|create|make) )?(?:an? |the )?/i, '');
  const noun = start.split(/[:,.\n]|\s+(?:for|that|to|with|so|where|which)\s+/i)[0];
  if (/^(tool|app|platform|system|website)$/i.test(noun)) return tidyTitle(actions(start)[0] || start);
  return tidyTitle(start.split(/[:,.\n]|\s+(?:for|that|to|with|so|where|which)\s+/i)[0].split(' ').slice(0, 5).join(' ')) || 'New project';
}

// Extract the first working example before looking for a product category. Keep unfamiliar verbs
// in lists and after cues like "that" rather than limiting the owner's actions to a verb dictionary.
function actions(text, outcome = false) {
  const results = [];
  const verb = /^(?:add|archive|assign|book|browse|build|calculate|capture|choose|collect|compare|convert|create|deliver|detect|distribute|draft|draw|edit|export|filter|find|generate|group|harvest|identify|import|invite|learn|log|map|match|measure|merge|monitor|organize|place|plan|play|predict|print|publish|rank|read|record|remind|report|reserve|review|route|run|save|scan|schedule|search|see|send|share|show|sort|spot|store|survive|sync|tag|take|test|track|translate|upload|use|watch|write)s?\b/i;
  const sentences = clean(text).split(/[.!?;\n]+\s*/);
  for (const [i, raw] of sentences.entries()) {
    const sentence = raw.replace(/^[-* ]+/, '').split(/\b(?:so that|because|in order to|so (?:they|we|I) can)\b/i)[0];
    const lead = sentence.replace(/^.*?\bfor\s+[^,:]+?\s+to\s+/i, '')
      .replace(/^.*?\b(?:that|which|where|can|used to|want to|need to|able to|allows? [^,:]+? to)\s+/i, '')
      .replace(/^(?:lets?|helps?)\s+\S+\s+(?:to\s+)?/i, '').replace(/^[^:]+?:\s*/, '')
      .replace(/^(?:the )?(?:user|player|owner|they|i|we)\s+(?:should |must |can )?/i, '');
    if (/^(?:it |this |must |only |no |never |not |without |offline\b|local[- ]only|works? offline|do not |should |built (?:on|with|for) )/i.test(lead)) continue;
    const parts = lead.split(/(?:[,]+|\s+(?:and then|then|and)\s+)\s*(?:and |then )?/i);
    if (!outcome && i === 0 && lead === sentence && !verb.test(lead) && (parts.length === 1 || /^(?:an?|the|my) /i.test(lead))) continue;
    for (const part of parts.map(compact).filter(Boolean)) {
      if (!/\s/.test(part) && results.length && !verb.test(part)) results[results.length - 1] += ' and ' + part;
      else if (part.length > 1 && !/^(?:no|except|never|without|not)\b/i.test(part)) results.push(part);
    }
  }
  return results;
}
const custom = (s, i) => ({ id: 'idea-' + (i + 1), title: tidyTitle(s), summary: upper(compact(s)), scope: 'in' });
const words = s => new Set(clean(s).toLowerCase().match(/[\p{L}\d]+/gu)?.filter(w => w.length > 2 && !['and','the','for','with','from','one','first','our','new'].includes(w)).map(w => w.replace(/s$/, '')));
function related(a, b) {
  const left = words(a);
  return [...words(b)].some(w => left.has(w));
}
const actionFamily = s => {
  if (/^place\b.*\b(?:hut|buildings?|structure|house)\b/i.test(s)) return 'construction';
  if (/^(?:gather|harvest|collect)\b.*\b(?:resources?|wood|timber|logs?)\b/i.test(s)) return 'supplies';
  if (/^survive\b.*\bwinter\b/i.test(s)) return 'winter';
  return '';
};
function equivalent(a, b) {
  if (compact(a).toLowerCase() === compact(b).toLowerCase()) return true;
  if (actionFamily(a) && actionFamily(a) === actionFamily(b)) return true;
  const [v, ...rest] = a.toLowerCase().split(' ');
  const [other, ...tail] = b.toLowerCase().split(' ');
  return v === other && related(rest.join(' '), tail.join(' '));
}

// Both offline and opt-in suggestions respect exclusions the owner has already named.
export function respectExclusions(candidates, previous, excluded) {
  const cuts = previous.filter(c => c.scope === 'cut');
  const terms = clean(excluded).replace(/^(?:no|exclude|without)\s+/i, '').split(/[,;\n]|\band\b/i)
    .map(compact).filter(t => t && !/^(none|nothing|n\/a|not sure)$/i.test(t));
  const result = candidates.map(c => ({ ...c }));
  for (const cut of cuts) {
    const i = result.findIndex(c => c.id === cut.id || compact(c.title).toLowerCase() === compact(cut.title).toLowerCase());
    if (i < 0) result.push({ ...cut });
    else result[i] = { ...cut };
  }
  for (const term of terms) {
    const tokens = words(term);
    const hit = result.filter(c => {
      const label = words(c.title);
      const detail = words(c.summary);
      if (tokens.size && [...tokens].every(w => detail.has(w)) && !negative.test(c.summary)) return true;
      return compact(c.title).toLowerCase() === term.toLowerCase() || (tokens.size && [...tokens].every(w => label.has(w)));
    });
    if (hit.length) for (const c of hit) c.scope = 'cut';
    else {
      let n = result.length;
      while (result.some(c => c.id === 'idea-' + (n + 1))) n++;
      result.push({ ...custom(term, n), scope: 'cut' });
    }
  }
  return result;
}

export function suggestCapabilities(pitch, brief = {}) {
  const text = clean(pitch).replace(new RegExp(negative.source, 'gi'), '');
  const inferred = inferBrief(pitch);
  const outcome = clean(brief.outcome ?? inferred.outcome);
  const excluded = clean(brief.excluded ?? inferred.excluded);
  const scopes = [];
  const candidates = [...actions(outcome, true), ...actions(text)];
  for (const action of candidates) {
    const same = scopes.find(c => equivalent(c.title, action));
    if (same) {
      if (actionFamily(action) && !same.summary.toLowerCase().includes(action.toLowerCase())) same.summary = upper(compact(action)) + '. First example: ' + same.title + '.';
    } else scopes.push(custom(action, scopes.length));
  }
  const domain = domains.find(([re]) => re.test(text));
  const ids = !scopes.length && domain ? domain[1].split(' ') : [];
  const source = [text, outcome, clean(brief.constraints)].join(' ');
  for (const [re, id] of extras) {
    if (re.test(source) && !scopes.some(c => re.test(c.title)) && (id !== 'scan' || ids.includes('stock'))) ids.push(id);
  }
  for (const id of ids) {
    const { title, summary } = recipes.get(id);
    const blocked = extras.some(([re, key]) => key === id && re.test(excluded));
    scopes.push({ id, title, summary, scope: blocked ? 'cut' : 'in' });
  }
  if (!scopes.some(c => c.scope === 'in')) scopes.unshift(custom(text || outcome || pitch, scopes.length));
  return respectExclusions(scopes, [], excluded);
}

function ownerTicket(cap, brief) {
  const target = cap.title;
  const proof = cap.summary !== target ? cap.summary : target;
  const family = actionFamily(target);
  if (family === 'construction') {
    const piece = /hut/i.test(target) ? 'hut' : 'building';
    return [[target, 'Preview a site, then confirm the ' + piece + ' on open ground.',
      'Confirm an open site. Exactly 1 ' + piece + ' appears at the selected position.',
      'Try the same site twice. The second placement is blocked without charging twice.']];
  }
  if (family === 'supplies') {
    const wood = /wood|timber|logs?\b/i.test(target);
    const material = wood ? 'wood' : 'resources';
    const tickets = [[target, 'Move ' + material + ' from a harvest site into the settlement stock.',
      'Gather 2 units of ' + material + '. The stock rises by 2 and the site loses 2.',
      'An exhausted site gives no more ' + material + '.']];
    if (/fire/i.test(target)) tickets.push(['Light a fire', 'Spend the required ' + material + ' to light a fire.',
      'With exactly enough ' + material + ', the fire lights and the stock drops to 0.',
      'With 1 unit short, the fire stays out and the stock is unchanged.']);
    return tickets;
  }
  if (family === 'winter') {
    const warmth = /fire/i.test(brief.outcome) ? 'a lit fire' : 'enough supplies';
    return [[target, 'Advance from the first frost to spring and resolve survival once.',
      'Start winter with ' + warmth + '. The settlement reaches spring and records 1 winter survived.',
      'Run out of supplies before spring. The loss names the shortage and does not award survival.']];
  }
  if (/^export\w*\b/i.test(target)) return [[target, 'Write the selected material to a separate file.',
    target + ' with 2 selected entries. Both appear exactly once in the reopened file.',
    'Cancel the export. No partial file replaces a previous copy.']];
  if (/^import\w*\b/i.test(target)) return [[target, 'Preview incoming content before applying it.',
    target + ' with 1 valid entry and 1 unreadable entry. The preview tells them apart.',
    'Cancelling leaves the original collection untouched.']];
  if (/^tag\w*\b/i.test(target)) return [[target, 'Attach and remove labels on individual selections.',
    target + ' with 2 different labels. Filtering by either label returns the corresponding selection.',
    'Removing one label leaves the other selection and its label intact.']];
  const examples = [
    [/^scan/i, 'Try an unreadable code. Manual entry stays available without adding a blank item.'],
    [/^(?:map|plot)/i, 'Plot 2 known points. Each appears at its reference position and a missing value creates no point.'],
    [/^(?:assign|book|reserve)/i, 'Try the same slot twice. A conflict keeps the first assignment and identifies what needs to change.'],
    [/^(?:place|add|create|build|draw)/i, 'Confirm once, then cancel a second attempt. Only the original is present.'],
    [/\b(?:compare|diff|rank|sort)\w*\b/i, 'Compare 2 equal inputs, then change one. Only the changed value affects the result.'],
    [/\b(?:convert|transform|translate|render|generate)\w*\b/i, 'Compare a known input with its expected output. An empty input cannot overwrite the last result.'],
    [/\b(?:match|find|filter|detect|identify|locate)\w*\b/i, 'Try a known match and a near miss. Only the known match appears.'],
    [/\b(?:send|invite|share|publish|notify)\w*\b/i, 'Try 2 recipients. Only the chosen one receives a copy, even on retry.'],
    [/\b(?:sync|save|store|record|track|log|collect)\w*\b/i, 'Record 2 distinct examples and reopen them. Updating one leaves the other unchanged.'],
    [/\b(?:measure|count|calculate|estimate|forecast)\w*\b/i, 'Compare with a hand calculation for a known example and a zero value. Both agree in the chosen units.'],
  ];
  const edge = examples.find(([re]) => re.test(target))?.[1] || `Repeat “${target}” with one required input missing. The result identifies what is missing instead of reporting completion.`;
  const audience = brief.who ? ` for ${brief.who}` : '';
  return [[target, `Build “${target}”${audience}. ${cap.summary !== target ? cap.summary : ''}`.trim(),
    `Show this result${audience}: ${compact(proof)}.`, edge]];
}

export function generatePlan({ name, pitch, brief = {}, capabilities }) {
  pitch = clean(pitch);
  if (!pitch) throw new Error('Describe the idea before making tickets.');
  const inferred = inferBrief(pitch);
  brief = Object.fromEntries(Object.keys(inferred).map(key => [key, clean(brief[key] ?? inferred[key])]));
  const caps = (capabilities ?? suggestCapabilities(pitch, brief)).map((c, i) => ({
    id: clean(c.id) || `idea-${i + 1}`, title: clean(c.title), summary: clean(c.summary) || clean(c.title), scope: c.scope ?? 'in',
  }));
  if (caps.some(c => !c.title || !['in', 'later', 'cut'].includes(c.scope)) || new Set(caps.map(c => c.id)).size !== caps.length)
    throw new Error('Check each capability has a title, a scope and its own ID.');
  const build = caps.filter(c => c.scope === 'in');
  if (!build.length) throw new Error('Choose Build for at least 1 capability.');
  const ready = new Map();
  for (const c of build) {
    const recipe = recipes.get(c.id);
    // Never attach canned tests to an action the owner has replaced.
    if (recipe?.title === c.title && recipe.summary === c.summary.split('\nCheck: ')[0]) ready.set(c.id, recipe);
  }
  const first = actions(brief.outcome, true);
  const path = first.map(action => build.find(c => equivalent(c.title, action)));
  const includesOutcome = path.length > 0 && path.every((c, i) => c && c === build[i]);
  const workstreams = [];
  const built = new Map();
  function schedule(cap) {
    if (built.has(cap.id)) return built.get(cap.id);
    const spec = ready.get(cap.id);
    const family = actionFamily(cap.title);
    const inputs = family === 'winter' ? build.filter(c => ['construction', 'supplies'].includes(actionFamily(c.title))) : [];
    if (ready.has(spec?.needs)) inputs.push(build.find(c => c.id === spec.needs));
    const deps = inputs.map(c => schedule(c).id);
    const id = `W${String(workstreams.length + 1).padStart(2, '0')}`;
    const tasks = [];
    const [summary, ...proofs] = cap.summary.split('\nCheck: ');
    for (const [title, desc, ...checks] of spec?.tickets ?? ownerTicket({ ...cap, summary }, brief)) {
      const prev = tasks.at(-1);
      tasks.push({ id: `${id}-${String(tasks.length + 1).padStart(2, '0')}`, capability: cap.id,
        title, desc, checks, deps: prev ? [prev.id] : deps, size: 'M', scope: 'in', status: 'planned' });
    }
    for (const proof of proofs.map(clean).filter(Boolean)) tasks.at(-1).checks.push(proof);
    workstreams.push({ id, title: cap.title, summary: summary || cap.title, tasks });
    built.set(cap.id, tasks.at(-1));
    return tasks.at(-1);
  }
  build.forEach(schedule);
  if (brief.outcome && !includesOutcome) {
    const matching = workstreams.findLast(w => related(w.title, brief.outcome));
    if (matching) matching.tasks.at(-1).checks.push('Check the first result: ' + compact(brief.outcome) + '.');
  }

  // Only now assign milestones. Keep the first usable result small and keep later slices to 4 exit checks.
  const milestones = [];
  for (let i = 0; i < workstreams.length;) {
    const firstSlice = !i && includesOutcome && path.every((c, j) => workstreams[j]?.tasks[0].capability === c.id);
    const group = workstreams.slice(i, i + (firstSlice ? path.length : 1));
    i += group.length;
    if (!firstSlice && i > 1 && workstreams[i] && group[0].tasks.length === 1 && workstreams[i].tasks.length === 1 &&
      workstreams[i].tasks[0].deps.includes(group[0].tasks[0].id)) group.push(workstreams[i++]);
    const id = `M${milestones.length + 1}`;
    const tasks = group.flatMap(w => w.tasks);
    for (const t of tasks) t.milestone = id;
    const exit = tasks.length > 2 ? [...tasks.slice(0, 3).map(t => t.checks[0]), tasks.at(-1).checks[tasks.length === 3 ? 1 : 0]] : tasks.flatMap(t => t.checks.slice(0, 2));
    milestones.push({ id, title: group.at(-1).title,
      goal: firstSlice ? brief.outcome : group.map(w => compact(w.summary) + '.').join(' '), exit });
  }
  const pillars = [['Who it helps', brief.who], ['Problem', brief.problem], ['First result', brief.outcome],
    ['Limits', brief.constraints], ['Out of scope', brief.excluded]].filter(([, text]) => text).map(([title, text]) => ({ title, text }));
  for (const w of workstreams) if (pillars.length < 3) pillars.push({ title: w.title, text: w.summary });
  const meta = { name: clean(name) || suggestName(pitch), pitch, brief, capabilities: caps,
    pillars, milestones, order: workstreams.map(w => w.id) };
  return { meta, workstreams, decisions: [], activity: [] };
}
