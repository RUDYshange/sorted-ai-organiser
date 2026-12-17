/* app.js — UI wiring. All data lives in this browser's localStorage. */
(function () {
  'use strict';

  const STORE_KEY = 'sorted-organiser-v1';
  const SETTINGS_KEY = 'sorted-settings-v1';
  const $ = (id) => document.getElementById(id);
  const today = () => Extract.toISO(new Date());

  // ---------- storage ----------
  function safeGet(key, fallback) {
    try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch (e) { return fallback; }
  }
  function safeSet(key, value) {
    try { localStorage.setItem(key, JSON.stringify(value)); } catch (e) { /* storage full or blocked: keep working in memory */ }
  }

  let state = safeGet(STORE_KEY, { notes: [], actions: [] });
  let settings = safeGet(SETTINGS_KEY, { provider: 'gemini', model: '', baseUrl: '', apiKey: '' });
  let groupBy = 'due';

  function save() { safeSet(STORE_KEY, state); refreshCounts(); }

  // ---------- helpers ----------
  function el(tag, attrs, children) {
    const n = document.createElement(tag);
    for (const [k, v] of Object.entries(attrs || {})) {
      if (k === 'class') n.className = v;
      else if (k === 'text') n.textContent = v;
      else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
      else if (v !== false && v != null) n.setAttribute(k, v === true ? '' : v);
    }
    for (const c of [].concat(children || [])) if (c != null) n.append(c);
    return n;
  }

  function prettyDate(iso) {
    if (!iso) return '';
    const d = Organiser.daysUntil(iso, today());
    if (d === 0) return 'today';
    if (d === 1) return 'tomorrow';
    if (d === -1) return 'yesterday';
    if (d < 0) return Math.abs(d) + ' days overdue';
    if (d < 7) return Extract.parseISODate(iso).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' });
    return Extract.parseISODate(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
  }

  function actionItem(a, opts) {
    const o = opts || {};
    const overdue = a.status === 'open' && a.due && Organiser.daysUntil(a.due, today()) < 0;
    const chips = [];
    if (a.owner) chips.push(el('span', { class: 'chip owner', text: a.owner }));
    if (a.due) chips.push(el('span', { class: 'chip ' + (overdue ? 'overdue' : 'due'), text: prettyDate(a.due) }));
    chips.push(el('span', { class: 'chip ' + a.priority, text: a.priority }));
    if (a.project && o.showProject !== false) chips.push(el('span', { class: 'chip project', text: a.project }));

    const taskSpan = el('div', { class: 'task', text: a.task, title: a.source ? 'From: ' + a.source : '' });
    const li = el('li', { class: 'action' + (a.status === 'done' ? ' done' : '') }, [
      el('input', { type: 'checkbox', checked: a.status === 'done', 'aria-label': 'Mark done', onchange: (e) => toggleDone(a.id, e.target.checked) }),
      el('div', {}, [taskSpan, el('div', { class: 'meta' }, chips)]),
      o.readOnly ? null : el('div', {}, [
        el('button', { class: 'icon-btn', title: 'Edit', text: '✎', onclick: () => editAction(a.id, li) }),
        el('button', { class: 'icon-btn', title: 'Delete', text: '×', onclick: () => deleteAction(a.id) })
      ])
    ]);
    return li;
  }

  function findAction(id) { return state.actions.find((a) => a.id === id); }

  function toggleDone(id, done) {
    const a = findAction(id); if (!a) return;
    a.status = done ? 'done' : 'open';
    a.doneAt = done ? today() : null;
    save(); renderAll();
  }

  function deleteAction(id) {
    state.actions = state.actions.filter((a) => a.id !== id);
    save(); renderAll();
  }

  function editAction(id, li) {
    const a = findAction(id); if (!a) return;
    const task = el('input', { class: 'edit-input', value: a.task });
    const owner = el('input', { class: 'edit-input', value: a.owner || '', placeholder: 'Owner' });
    const due = el('input', { class: 'edit-input', type: 'date', value: a.due || '' });
    const pr = el('select', { class: 'edit-input' }, ['high', 'medium', 'low'].map((p) => el('option', { value: p, selected: a.priority === p, text: p })));
    const form = el('li', { class: 'action' }, [
      el('span', {}),
      el('div', {}, [task, el('div', { class: 'row' }, [owner, due, pr])]),
      el('div', {}, [el('button', { class: 'icon-btn', text: '✓', title: 'Save', onclick: () => {
        a.task = task.value.trim() || a.task; a.owner = owner.value.trim() || null; a.due = due.value || null; a.priority = pr.value;
        save(); renderAll();
      } })])
    ]);
    li.replaceWith(form);
    task.focus();
  }

  // ---------- capture ----------
  async function processNote() {
    const text = $('noteText').value.trim();
    const status = $('processStatus');
    status.className = 'hint';
    if (text.length < 10) { status.textContent = 'Paste some notes first.'; return; }
    const noteDate = $('noteDate').value || today();
    const project = $('noteProject').value.trim() || null;
    const btn = $('processBtn');
    btn.disabled = true;
    let parsed, source = 'offline';
    try {
      if (LLM.isConfigured(settings)) {
        status.textContent = 'Asking the AI model…';
        try {
          parsed = await LLM.extractNotes(settings, text, noteDate);
          source = 'ai';
        } catch (err) {
          status.className = 'hint error';
          status.textContent = 'AI call failed (' + err.message + '). Used the offline parser instead.';
        }
      }
      if (!parsed) parsed = Extract.extract(text, { noteDate, project });
      if (project) parsed.actions.forEach((a) => { a.project = a.project || project; });
      const res = Organiser.addNote(state, parsed, text, { date: noteDate, source });
      state = res.state; save();
      showResult(res.note, source, res.merged);
      if (source === 'ai' || !LLM.isConfigured(settings)) status.textContent = '';
      $('noteText').value = '';
      $('noteDate').value = today();
      renderAll();
    } finally {
      btn.disabled = false;
    }
  }

  function showResult(note, source, merged) {
    $('resultCard').hidden = false;
    $('resultTitle').textContent = note.title;
    $('resultSource').textContent = source === 'ai' ? 'Read by AI model' : 'Read by offline parser';
    $('resultSummary').textContent = note.summary;
    const list = $('resultActions'); list.replaceChildren();
    const mine = state.actions.filter((a) => (a.noteIds || [a.noteId]).includes(note.id));
    if (!mine.length) list.append(el('li', { class: 'hint', text: 'No action items found in this note.' }));
    for (const a of mine) list.append(actionItem(a));
    $('resultMerged').textContent = merged ? merged + ' item' + (merged > 1 ? 's were' : ' was') + ' already on your list, so it was merged instead of added twice.' : '';
  }

  // ---------- tasks ----------
  const BUCKET_LABELS = { overdue: 'Overdue', today: 'Today', week: 'Next 7 days', later: 'Later', someday: 'No date', done: 'Done' };

  function renderTasks() {
    const board = $('taskBoard'); board.replaceChildren();
    const q = $('taskFilter').value.trim().toLowerCase();
    const showDone = $('showDone').checked;
    let list = state.actions.filter((a) => showDone || a.status === 'open');
    if (q) list = list.filter((a) => (a.task + ' ' + (a.owner || '') + ' ' + (a.project || '')).toLowerCase().includes(q));
    list = Organiser.sortByScore(list, today()).concat(list.filter((a) => a.status === 'done'))
      .filter((a, i, arr) => arr.indexOf(a) === i);
    $('tasksEmpty').hidden = list.length > 0;

    const groups = new Map();
    const keyFor = (a) => groupBy === 'project' ? (a.project || 'No project')
      : groupBy === 'owner' ? (a.owner || 'Unassigned')
      : BUCKET_LABELS[Organiser.bucket(a, today())];
    if (groupBy === 'due') for (const k of Object.values(BUCKET_LABELS)) groups.set(k, []);
    for (const a of list) { const k = keyFor(a); if (!groups.has(k)) groups.set(k, []); groups.get(k).push(a); }
    for (const [k, items] of groups) {
      if (!items.length) continue;
      board.append(el('div', { class: 'column' }, [
        el('h4', {}, [el('span', { text: k }), el('span', { text: String(items.length) })]),
        el('ul', { class: 'action-list' }, items.map((a) => actionItem(a, { showProject: groupBy !== 'project' })))
      ]));
    }
  }

  // ---------- plan ----------
  function renderPlan() {
    const out = $('planOut'); out.replaceChildren();
    const plan = Organiser.planDay(state.actions, today(), +$('hours').value || 4);
    if (!plan.focus.length && !plan.chase.length) {
      out.append(el('p', { class: 'empty', text: 'Nothing open. Add some notes, or enjoy the free day.' }));
      return;
    }
    const dateLabel = new Date().toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
    out.append(el('h2', { text: dateLabel }));
    out.append(el('div', { class: 'plan-section' }, [
      el('h3', { text: 'Focus on these ' + plan.focus.length + ' (for your ' + plan.hours + 'h)' }),
      ...plan.focus.map((a, i) => el('div', { class: 'focus-item' }, [
        el('div', { class: 'task', text: (i + 1) + '. ' + a.task }),
        el('div', { class: 'why', text: 'Why: ' + plan.reasons[i] + (a.project ? ' · ' + a.project : '') })
      ]))
    ]));
    if (plan.chase.length) {
      out.append(el('div', { class: 'plan-section' }, [
        el('h3', { text: 'Check in with people' }),
        el('ul', { class: 'action-list' }, plan.chase.map((a) => actionItem(a, { readOnly: true })))
      ]));
    }
    if (plan.later.length) {
      out.append(el('div', { class: 'plan-section' }, [
        el('h3', { text: 'If you finish early' }),
        el('ul', { class: 'action-list' }, plan.later.map((a) => actionItem(a, { readOnly: true })))
      ]));
    }
  }

  // ---------- ask ----------
  async function ask() {
    const q = $('question').value.trim();
    if (!q) return;
    const answer = $('answer'), sources = $('answerSources');
    answer.textContent = 'Thinking…'; sources.textContent = '';
    const found = Organiser.search(state, q, 3);
    if (LLM.isConfigured(settings)) {
      const openList = state.actions.filter((a) => a.status === 'open').map((a) => '- ' + a.task + ' | owner: ' + (a.owner || '?') + ' | due: ' + (a.due || '?') + ' | ' + a.priority + ' | ' + (a.project || '')).join('\n');
      const notes = (found.notes.length ? found.notes : state.notes.slice(-3)).map((n) => '### ' + n.title + ' (' + n.date + ')\n' + n.text).join('\n\n');
      try {
        answer.textContent = await LLM.ask(settings, q, 'Open tasks:\n' + openList + '\n\nRelevant notes:\n' + notes, today());
        sources.textContent = 'Looked at: ' + (found.notes.length ? found.notes : state.notes.slice(-3)).map((n) => n.title).join(', ');
        return;
      } catch (err) {
        sources.textContent = 'AI call failed (' + err.message + '). Showing offline answer.';
      }
    }
    const offline = Organiser.answerOffline(state, q, today());
    if (offline) { answer.textContent = offline; return; }
    if (!found.notes.length && !found.actions.length) { answer.textContent = 'I could not find anything about that in your notes.'; return; }
    const lines = [];
    if (found.actions.length) lines.push('Related tasks:\n' + found.actions.map((a) => '• ' + a.task + (a.owner ? ' — ' + a.owner : '') + (a.due ? ' (due ' + a.due + ')' : '') + (a.status === 'done' ? ' ✓' : '')).join('\n'));
    if (found.notes.length) lines.push('Notes that mention it:\n' + found.notes.map((n) => '• ' + n.title + ' (' + n.date + '): ' + n.summary).join('\n'));
    answer.textContent = lines.join('\n\n');
  }

  // ---------- notes ----------
  function renderNotes() {
    const list = $('notesList'); list.replaceChildren();
    $('notesEmpty').hidden = state.notes.length > 0;
    for (const n of state.notes.slice().reverse()) {
      const items = state.actions.filter((a) => (a.noteIds || [a.noteId]).includes(n.id));
      list.append(el('div', { class: 'card note-card' }, [
        el('div', { class: 'result-head' }, [el('h3', { text: n.title }), el('span', { class: 'source', text: n.date + ' · ' + (n.source === 'ai' ? 'AI' : 'offline') })]),
        el('p', { class: 'summary', text: n.summary }),
        el('ul', { class: 'action-list' }, items.map((a) => actionItem(a))),
        el('details', {}, [el('summary', { text: 'Original text' }), el('pre', { text: n.text })]),
        el('div', { class: 'row' }, [el('button', { class: 'danger', text: 'Delete note and its tasks', onclick: () => {
          state.notes = state.notes.filter((x) => x.id !== n.id);
          state.actions = state.actions.filter((a) => !(a.noteIds || [a.noteId]).every((id) => id === n.id));
          save(); renderAll();
        } })])
      ]));
    }
  }

  // ---------- settings ----------
  function loadSettingsForm() {
    $('provider').value = settings.provider || 'gemini';
    $('model').value = settings.model || '';
    $('baseUrl').value = settings.baseUrl || '';
    $('apiKey').value = settings.apiKey || '';
    toggleBaseUrl();
    refreshMode();
  }
  function toggleBaseUrl() {
    const show = $('provider').value === 'openai';
    $('baseUrl').hidden = !show; $('baseUrlLabel').hidden = !show;
    $('model').placeholder = show ? 'llama-3.3-70b-versatile' : 'gemini-2.5-flash';
  }
  function refreshMode() {
    const on = LLM.isConfigured(settings);
    $('modeBadge').textContent = on ? 'AI mode · ' + (settings.provider === 'openai' ? (settings.model || 'OpenAI-compatible') : (settings.model || 'Gemini')) : 'Offline mode';
    $('modeBadge').classList.toggle('ai', on);
  }

  function refreshCounts() {
    $('openCount').textContent = state.actions.filter((a) => a.status === 'open').length;
  }

  function renderAll() { renderTasks(); renderNotes(); refreshCounts(); if ($('tab-plan').classList.contains('active')) renderPlan(); }

  // ---------- wiring ----------
  document.querySelectorAll('.tabs button').forEach((b) => b.addEventListener('click', () => {
    document.querySelectorAll('.tabs button').forEach((x) => x.classList.toggle('active', x === b));
    document.querySelectorAll('.panel').forEach((p) => p.classList.toggle('active', p.id === 'tab-' + b.dataset.tab));
    if (b.dataset.tab === 'plan') renderPlan();
  }));
  document.querySelectorAll('#groupBy button').forEach((b) => b.addEventListener('click', () => {
    groupBy = b.dataset.group;
    document.querySelectorAll('#groupBy button').forEach((x) => x.classList.toggle('active', x === b));
    renderTasks();
  }));
  $('taskFilter').addEventListener('input', renderTasks);
  $('showDone').addEventListener('change', renderTasks);
  $('processBtn').addEventListener('click', processNote);
  $('planBtn').addEventListener('click', renderPlan);
  $('askBtn').addEventListener('click', ask);
  $('question').addEventListener('keydown', (e) => { if (e.key === 'Enter') ask(); });
  $('provider').addEventListener('change', toggleBaseUrl);
  $('saveSettings').addEventListener('click', () => {
    settings = { provider: $('provider').value, model: $('model').value.trim(), baseUrl: $('baseUrl').value.trim(), apiKey: $('apiKey').value.trim() };
    safeSet(SETTINGS_KEY, settings); refreshMode();
    $('settingsStatus').textContent = LLM.isConfigured(settings) ? 'Saved. New notes will be read by the AI model.' : 'Saved. No key set, so the offline parser is used.';
  });
  $('clearKey').addEventListener('click', () => { settings.apiKey = ''; $('apiKey').value = ''; safeSet(SETTINGS_KEY, settings); refreshMode(); $('settingsStatus').textContent = 'Key removed.'; });
  $('exportBtn').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(state, null, 2)], { type: 'application/json' });
    const a = el('a', { href: URL.createObjectURL(blob), download: 'sorted-export-' + today() + '.json' });
    document.body.append(a); a.click(); a.remove();
  });
  $('importFile').addEventListener('change', async (e) => {
    const f = e.target.files[0]; if (!f) return;
    try {
      const data = JSON.parse(await f.text());
      if (!Array.isArray(data.notes) || !Array.isArray(data.actions)) throw new Error('not an export file');
      state = data; save(); renderAll(); $('settingsStatus').textContent = 'Imported ' + data.notes.length + ' notes.';
    } catch (err) { $('settingsStatus').textContent = 'Import failed: ' + err.message; }
  });
  $('resetBtn').addEventListener('click', () => {
    if (!window.confirm('Delete all notes and tasks from this browser?')) return;
    state = { notes: [], actions: [] }; save(); renderAll(); $('resultCard').hidden = true;
  });

  // samples
  const sel = $('sampleSelect');
  (window.SAMPLES || []).forEach((s, i) => sel.append(el('option', { value: String(i), text: s.name })));
  sel.addEventListener('change', () => {
    const s = (window.SAMPLES || [])[+sel.value];
    if (!s) return;
    $('noteText').value = s.text; $('noteDate').value = s.date; sel.value = '';
  });

  $('noteDate').value = today();
  loadSettingsForm();
  renderAll();
})();
