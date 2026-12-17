/*
 * organiser.js — keeps action items from every note in one place and decides
 * what matters most. Pure functions (no DOM, no storage) so they can be tested.
 */
(function (root) {
  'use strict';

  const X = typeof module !== 'undefined' && module.exports ? require('./extract.js') : root.Extract;

  const PRIORITY_WEIGHT = { high: 3, medium: 2, low: 1 };

  function uid() {
    return Math.random().toString(36).slice(2, 10) + Date.now().toString(36).slice(-4);
  }

  function daysUntil(dueISO, todayISO) {
    if (!dueISO) return null;
    return Math.round((X.parseISODate(dueISO) - X.parseISODate(todayISO)) / 86400000);
  }

  // Simple normalised text used to spot the same task appearing in two notes.
  function taskKey(task) {
    return X.words(task).sort().join(' ');
  }

  function similar(a, b) {
    const A = new Set(X.words(a)), B = new Set(X.words(b));
    if (!A.size || !B.size) return false;
    let shared = 0;
    for (const w of A) if (B.has(w)) shared++;
    return shared / Math.min(A.size, B.size) >= 0.8;
  }

  // Adds a parsed note to the store. Tasks that repeat an open task from an
  // earlier note are merged (keeps the earlier one, fills in owner/due if new).
  function addNote(state, parsed, rawText, meta) {
    const now = (meta && meta.date) || X.toISO(new Date());
    const note = {
      id: uid(),
      title: parsed.title || 'Untitled note',
      date: now,
      summary: parsed.summary || '',
      text: rawText,
      source: (meta && meta.source) || 'offline'
    };
    const next = { notes: state.notes.concat([note]), actions: state.actions.slice() };
    let merged = 0;
    for (const a of parsed.actions || []) {
      const clean = X.normaliseAction(a, rawText);
      if (!clean.task) continue;
      const dup = next.actions.find((e) => e.status === 'open' && similar(e.task, clean.task));
      if (dup) {
        dup.owner = dup.owner || clean.owner;
        dup.due = dup.due || clean.due;
        if (PRIORITY_WEIGHT[clean.priority] > PRIORITY_WEIGHT[dup.priority]) dup.priority = clean.priority;
        dup.noteIds = Array.from(new Set((dup.noteIds || [dup.noteId]).concat([note.id])));
        merged++;
        continue;
      }
      next.actions.push(Object.assign({}, clean, {
        id: uid(),
        noteId: note.id,
        noteIds: [note.id],
        project: clean.project || (note.title.split(/\s+/).length <= 6 && !/[,?]/.test(note.title) ? note.title : null),
        createdAt: now,
        doneAt: clean.status === 'done' ? now : null
      }));
    }
    return { state: next, note, merged };
  }

  // Higher score = do it sooner.
  function score(action, todayISO) {
    if (action.status === 'done') return -Infinity;
    let s = PRIORITY_WEIGHT[action.priority] || 2;
    const d = daysUntil(action.due, todayISO);
    if (d !== null) {
      if (d < 0) s += 4 + Math.min(3, -d * 0.5);   // overdue climbs to the top
      else if (d === 0) s += 3.5;
      else if (d === 1) s += 2.5;
      else if (d <= 3) s += 1.5;
      else if (d <= 7) s += 0.5;
    }
    if (action.owner && action.owner !== 'Me' && action.owner !== 'Team') s -= 1; // someone else's task: follow up, don't do
    return Math.round(s * 10) / 10;
  }

  function bucket(action, todayISO) {
    if (action.status === 'done') return 'done';
    const d = daysUntil(action.due, todayISO);
    if (d === null) return 'someday';
    if (d < 0) return 'overdue';
    if (d === 0) return 'today';
    if (d <= 7) return 'week';
    return 'later';
  }

  function sortByScore(actions, todayISO) {
    return actions.slice().sort((a, b) => score(b, todayISO) - score(a, todayISO) ||
      (a.due || '9999').localeCompare(b.due || '9999'));
  }

  // "Plan my day": the top things *I* should do (max 3 focus items), plus the
  // follow-ups to chase with other people, sized to the hours available.
  function planDay(actions, todayISO, hoursAvailable) {
    const hours = hoursAvailable || 4;
    const open = sortByScore(actions.filter((a) => a.status === 'open'), todayISO);
    const mine = open.filter((a) => !a.owner || a.owner === 'Me' || a.owner === 'Team');
    const theirs = open.filter((a) => a.owner && a.owner !== 'Me' && a.owner !== 'Team');
    const focusCount = Math.max(1, Math.min(3, Math.round(hours / 1.5)));
    const focus = mine.slice(0, focusCount);
    const later = mine.slice(focusCount, focusCount + 5);
    const chase = theirs.filter((a) => {
      const d = daysUntil(a.due, todayISO);
      return d !== null && d <= 2;
    }).slice(0, 5);
    const reasons = focus.map((a) => {
      const d = daysUntil(a.due, todayISO);
      if (d !== null && d < 0) return 'overdue by ' + -d + ' day' + (d === -1 ? '' : 's');
      if (d === 0) return 'due today';
      if (d === 1) return 'due tomorrow';
      if (a.priority === 'high') return 'high priority';
      if (d !== null) return 'due in ' + d + ' days';
      return 'no date, but it is your highest-priority open item';
    });
    return { focus, reasons, later, chase, hours };
  }

  // Keyword retrieval over past notes and actions — used offline and to pick
  // which notes to send to the model when it is asked a question.
  function search(state, question, limit) {
    const q = X.words(question);
    if (!q.length) return { notes: [], actions: [] };
    const scoreText = (t) => {
      const ws = X.words(t);
      let s = 0;
      for (const w of q) {
        if (ws.includes(w)) s += 2;
        else if (ws.some((x) => x.startsWith(w.slice(0, 5)) && w.length > 4)) s += 1;
      }
      return s;
    };
    const notes = state.notes
      .map((n) => ({ n, s: scoreText(n.title + ' ' + n.summary + ' ' + n.text) }))
      .filter((r) => r.s > 0).sort((a, b) => b.s - a.s).slice(0, limit || 3).map((r) => r.n);
    const actions = state.actions
      .map((a) => ({ a, s: scoreText(a.task + ' ' + (a.owner || '') + ' ' + (a.project || '')) }))
      .filter((r) => r.s > 0).sort((a, b) => b.s - a.s).slice(0, 8).map((r) => r.a);
    return { notes, actions };
  }

  // Offline answers for common questions; returns null when it can't answer.
  function answerOffline(state, question, todayISO) {
    const q = question.toLowerCase();
    const open = state.actions.filter((a) => a.status === 'open');
    const fmt = (list) => list.length ? list.map((a) => '• ' + a.task + (a.owner ? ' — ' + a.owner : '') + (a.due ? ' (due ' + a.due + ')' : '')).join('\n') : 'Nothing found.';
    const who = /what (?:does|is) ([a-z]+)|([a-z]+)'s tasks|tasks for ([a-z]+)|waiting on ([a-z]+)/i.exec(question);
    if (who) {
      const name = (who[1] || who[2] || who[3] || who[4]).toLowerCase();
      if (!['the', 'my', 'due', 'overdue', 'left'].includes(name)) {
        const list = open.filter((a) => (a.owner || '').toLowerCase().startsWith(name));
        return 'Open items for ' + name.charAt(0).toUpperCase() + name.slice(1) + ':\n' + fmt(list);
      }
    }
    if (/overdue|late|missed/.test(q)) return 'Overdue:\n' + fmt(open.filter((a) => bucket(a, todayISO) === 'overdue'));
    if (/today/.test(q)) return 'Due today:\n' + fmt(open.filter((a) => bucket(a, todayISO) === 'today'));
    if (/this week|week/.test(q)) return 'Due in the next 7 days:\n' + fmt(sortByScore(open.filter((a) => ['today', 'week', 'overdue'].includes(bucket(a, todayISO))), todayISO));
    if (/done|finished|completed/.test(q)) return 'Done:\n' + fmt(state.actions.filter((a) => a.status === 'done'));
    if (/^(?:what|which).*(?:my|i)\b.*(?:tasks|do)|what should i/.test(q)) return 'Your top open items:\n' + fmt(sortByScore(open.filter((a) => !a.owner || a.owner === 'Me'), todayISO).slice(0, 5));
    return null;
  }

  const api = { addNote, score, bucket, sortByScore, planDay, search, answerOffline, daysUntil, similar, taskKey, uid };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Organiser = api;
})(typeof window !== 'undefined' ? window : globalThis);
