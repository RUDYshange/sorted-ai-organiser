// Run with: npm test   (Node 18+; no dependencies)
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const X = require('../src/extract.js');
const O = require('../src/organiser.js');

const sample = (f) => fs.readFileSync(path.join(__dirname, '..', 'samples', f), 'utf8');
const find = (actions, word) => actions.find((a) => a.task.toLowerCase().includes(word));

// ---------- dates ----------
test('relative dates resolve against the note date', () => {
  const ref = X.parseISODate('2027-01-11'); // a Monday
  assert.equal(X.findDueDate('by Wednesday', ref).date, '2027-01-13');
  assert.equal(X.findDueDate('send it tomorrow', ref).date, '2027-01-12');
  assert.equal(X.findDueDate('before Friday', ref).date, '2027-01-15');
  assert.equal(X.findDueDate('next Monday', ref).date, '2027-01-18');
  assert.equal(X.findDueDate('end of month', ref).date, '2027-01-31');
  assert.equal(X.findDueDate('in 3 days', ref).date, '2027-01-14');
});

test('explicit dates: ISO, day-first and written out', () => {
  const ref = X.parseISODate('2027-01-10');
  assert.equal(X.findDueDate('before 2027-01-20', ref).date, '2027-01-20');
  assert.equal(X.findDueDate('demo video: 15/01', ref).date, '2027-01-15');
  assert.equal(X.findDueDate('due on the 22nd of January', ref).date, '2027-01-22');
});

test('a date with no year in December rolls into next year', () => {
  const ref = X.parseISODate('2026-12-17');
  assert.equal(X.findDueDate('by 5 Jan', ref).date, '2027-01-05');
});

test('no date in the text means no due date', () => {
  assert.equal(X.findDueDate('check the nightly load logs', new Date()), null);
});

// ---------- sample 1: structured meeting notes ----------
test('meeting notes: owners, dates, priority and done items', () => {
  const r = X.extract(sample('01-team-meeting.md'), { noteDate: '2027-01-11' });
  assert.equal(r.actions.length, 6);
  const sipho = find(r.actions, 'cost centre');
  assert.deepEqual([sipho.owner, sipho.due], ['Sipho', '2027-01-13']);
  const lerato = find(r.actions, 'demo invite');
  assert.deepEqual([lerato.owner, lerato.due, lerato.priority], ['Lerato', '2027-01-12', 'high']);
  const ayesha = find(r.actions, 'load logs');
  assert.deepEqual([ayesha.owner, ayesha.due, ayesha.priority], ['Ayesha', null, 'high']);
  assert.equal(find(r.actions, 'release notes').owner, 'Me');
  assert.equal(find(r.actions, 'book a room').priority, 'low');
  assert.equal(find(r.actions, 'minutes').status, 'done');
  assert.equal(sipho.project, 'finance-dashboard');
  // metadata lines must not become tasks
  assert.ok(!r.actions.some((a) => /attendees|2027-01-11/i.test(a.task)));
});

// ---------- sample 2: run-on voice transcript ----------
test('voice transcript: splits run-on speech into separate tasks', () => {
  const r = X.extract(sample('02-voice-note-transcript.txt'), { noteDate: '2027-01-12' });
  const tasks = r.actions.map((a) => a.task.toLowerCase());
  assert.ok(find(r.actions, 'unit tests'));
  assert.equal(find(r.actions, 'mr naidoo').due, '2027-01-15');
  const pr = find(r.actions, 'pull request');
  assert.match(pr.task, /\(for Thandi\)/);
  assert.equal(pr.due, '2027-01-13');
  assert.equal(find(r.actions, 'aws').due, '2027-01-31');
  assert.equal(find(r.actions, 'call mom').due, '2027-01-17');
  assert.equal(find(r.actions, 'wethinkcode').due, '2027-01-22');
  // "the gym thing ... not a task" and "study group is moving" are not tasks
  assert.ok(!tasks.some((t) => t.includes('gym') || t.includes('study group')));
});

// ---------- sample 3: messy personal notes ----------
test('side-project notes: TODOs, ideas and questions', () => {
  const r = X.extract(sample('03-side-project-notes.md'), { noteDate: '2027-01-10' });
  assert.ok(find(r.actions, 'kafka heap'));
  assert.equal(find(r.actions, 'push the cleaned-up repo').due, '2027-01-20');
  assert.equal(find(r.actions, 'linux machine').owner, 'Kagiso');
  assert.equal(find(r.actions, 'demo video').due, '2027-01-15');
  assert.ok(!r.actions.some((a) => /redpanda/i.test(a.task)), 'questions are not tasks');
  assert.ok(!r.actions.some((a) => /^status|docker setup works/i.test(a.task)), 'status lines are not tasks');
  assert.equal(r.actions[0].project, 'streaming data pipeline');
});

// ---------- guarding AI output ----------
test('normaliseAction drops a due date the notes never mentioned', () => {
  const text = 'Ayesha check the nightly load logs for failed rows - urgent';
  const fromModel = { task: 'Check the nightly load logs', owner: 'Ayesha', due: '2027-01-12', priority: 'high', source: text };
  assert.equal(X.normaliseAction(fromModel, text).due, null);
  const withDate = { task: 'Fix mapping', owner: 'Sipho', due: '2027-01-13', source: 'Sipho to fix the mapping by Wednesday' };
  assert.equal(X.normaliseAction(withDate, withDate.source).due, '2027-01-13');
});

test('normaliseAction cleans owner placeholders and bad priorities', () => {
  const a = X.normaliseAction({ task: 'x task', owner: 'N/A', priority: 'URGENT!!' }, '');
  assert.equal(a.owner, null);
  assert.equal(a.priority, 'medium');
});

// ---------- organiser ----------
test('tasks from different notes go into one list and duplicates merge', () => {
  let state = { notes: [], actions: [] };
  const r1 = X.extract('Action items:\n- Sipho to fix the cost centre mapping', { noteDate: '2027-01-11' });
  state = O.addNote(state, r1, 'n1', { date: '2027-01-11' }).state;
  const r2 = X.extract('Sipho will fix the cost centre mapping by Wednesday', { noteDate: '2027-01-11' });
  const res = O.addNote(state, r2, 'Sipho will fix the cost centre mapping by Wednesday', { date: '2027-01-11' });
  assert.equal(res.merged, 1);
  assert.equal(res.state.actions.length, 1);
  assert.equal(res.state.actions[0].due, '2027-01-13', 'later note fills in the missing date');
  assert.equal(res.state.notes.length, 2);
});

test('plan my day: overdue and due-today first, other people go to "check in"', () => {
  let state = { notes: [], actions: [] };
  for (const [f, d] of [['01-team-meeting.md', '2027-01-11'], ['02-voice-note-transcript.txt', '2027-01-12'], ['03-side-project-notes.md', '2027-01-10']]) {
    const text = sample(f);
    state = O.addNote(state, X.extract(text, { noteDate: d }), text, { date: d }).state;
  }
  const plan = O.planDay(state.actions, '2027-01-15', 4);
  assert.ok(plan.focus.length >= 1 && plan.focus.length <= 3);
  assert.ok(plan.focus.every((a) => !a.owner || a.owner === 'Me' || a.owner === 'Team'));
  assert.ok(/overdue|due today/.test(plan.reasons[0]), 'top item is overdue or due today: ' + plan.reasons[0]);
  assert.ok(plan.chase.some((a) => a.owner === 'Sipho'), 'Sipho is overdue on the 15th, so chase him');
});

test('ask my notes (offline): who / overdue questions', () => {
  let state = { notes: [], actions: [] };
  const text = sample('01-team-meeting.md');
  state = O.addNote(state, X.extract(text, { noteDate: '2027-01-11' }), text, { date: '2027-01-11' }).state;
  assert.match(O.answerOffline(state, 'What is Sipho doing?', '2027-01-11'), /cost centre/);
  assert.match(O.answerOffline(state, "What's overdue?", '2027-01-14'), /Sipho|cost centre/);
  const hits = O.search(state, 'nightly load logs');
  assert.ok(hits.actions.some((a) => a.owner === 'Ayesha'));
});
