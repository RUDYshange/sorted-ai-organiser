/*
 * extract.js — offline note parser.
 *
 * Turns messy notes into { title, summary, actions[] } without any AI model.
 * It is used in two ways:
 *   1. As the fallback when no API key is set, so the app always works.
 *   2. As a safety check on the AI output (see dateCueIn / normaliseAction),
 *      so a due date is only kept when the source text actually mentions one.
 *
 * Works in the browser (window.Extract) and in Node (module.exports) so the
 * same code is unit-tested in tests/extract.test.js.
 */
(function (root) {
  'use strict';

  const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
  const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];

  // Words that look like names at the start of a sentence but are not people.
  const NOT_NAMES = new Set([
    'The', 'This', 'That', 'These', 'Those', 'We', 'They', 'It', 'He', 'She', 'You', 'Our', 'Their',
    'Action', 'Actions', 'Todo', 'Next', 'Follow', 'Please', 'Need', 'Needs', 'Must', 'Remember',
    'Note', 'Notes', 'Meeting', 'Agenda', 'Summary', 'Decision', 'Decisions', 'Also', 'And', 'But',
    'So', 'Then', 'If', 'When', 'All', 'Everyone', 'Someone', 'Team', 'Client', 'Lecturer', 'Today',
    'Tomorrow', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday', 'Let',
    'Lets', "Let's", 'Don', "Don't", 'Okay', 'Ok', 'Um', 'Uh', 'Yeah', 'Right', 'Anyway', 'Maybe',
    'Speaker', 'Done', 'Completed', 'Date', 'Time', 'Attendees', 'Present', 'Apologies', 'Status', 'Location', 'Venue', 'Ideas', 'Questions', 'Agenda', 'Subject', 'Re', 'Mr', 'Mrs', 'Ms', 'Dr', 'Who', 'What', 'Why', 'How', 'Where', 'There', 'Here', 'Everything'
  ]);

  // ---------- dates ----------

  function pad(n) { return String(n).padStart(2, '0'); }

  function toISO(d) {
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  function parseISODate(s) {
    const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
    if (!m) return null;
    const d = new Date(+m[1], +m[2] - 1, +m[3]);
    return isNaN(d) ? null : d;
  }

  function addDays(d, n) {
    const r = new Date(d.getFullYear(), d.getMonth(), d.getDate());
    r.setDate(r.getDate() + n);
    return r;
  }

  // Next occurrence of a weekday. "Friday" on a Friday means today;
  // "next Friday" always means at least a week-ish ahead (strictly after today).
  function nextWeekday(ref, dayIndex, strictlyAfter) {
    let diff = (dayIndex - ref.getDay() + 7) % 7;
    if (diff === 0 && strictlyAfter) diff = 7;
    return addDays(ref, diff);
  }

  // Month/day with no year: pick the next time that date comes round,
  // so "5 Jan" written in December means next January.
  function monthDay(ref, month, day, year) {
    if (year) {
      const y = year < 100 ? 2000 + year : year;
      return new Date(y, month, day);
    }
    let d = new Date(ref.getFullYear(), month, day);
    if (d < addDays(ref, -1)) d = new Date(ref.getFullYear() + 1, month, day);
    return d;
  }

  const DATE_PATTERNS = [
    // 2027-01-15
    { re: /\b(\d{4})-(\d{2})-(\d{2})\b/, fn: (m) => new Date(+m[1], +m[2] - 1, +m[3]) },
    // 15/01/2027 or 15/01 (South African day-first order)
    { re: /\b(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?\b/, fn: (m, ref) => monthDay(ref, +m[2] - 1, +m[1], m[3] ? +m[3] : null) },
    // 15 Jan, 15th January 2027
    { re: /\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?(?:,?\s+(\d{4}))?\b/i,
      fn: (m, ref) => monthDay(ref, MONTHS.indexOf(m[2].slice(0, 3).toLowerCase()), +m[1], m[3] ? +m[3] : null) },
    // Jan 15, January 15th 2027
    { re: /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.?\s+(\d{1,2})(?:st|nd|rd|th)?(?:,?\s+(\d{4}))?\b/i,
      fn: (m, ref) => monthDay(ref, MONTHS.indexOf(m[1].slice(0, 3).toLowerCase()), +m[2], m[3] ? +m[3] : null) },
    { re: /\b(today|tonight|eod|end of (?:the )?day|this evening|this afternoon)\b/i, fn: (m, ref) => ref },
    { re: /\btomorrow\b/i, fn: (m, ref) => addDays(ref, 1) },
    { re: /\bday after tomorrow\b/i, fn: (m, ref) => addDays(ref, 2) },
    { re: /\bin (\d{1,2}) days?\b/i, fn: (m, ref) => addDays(ref, +m[1]) },
    { re: /\bin (\d{1,2}) weeks?\b/i, fn: (m, ref) => addDays(ref, 7 * +m[1]) },
    { re: /\bin (a|one) week\b/i, fn: (m, ref) => addDays(ref, 7) },
    { re: /\b(end of (?:the )?week|eow|this week)\b/i, fn: (m, ref) => nextWeekday(ref, 5, false) },
    { re: /\bnext week\b/i, fn: (m, ref) => nextWeekday(ref, 1, true) },
    { re: /\b(end of (?:the )?month|eom|month[- ]end)\b/i, fn: (m, ref) => new Date(ref.getFullYear(), ref.getMonth() + 1, 0) },
    { re: /\bnext (sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i,
      fn: (m, ref) => nextWeekday(ref, WEEKDAYS.indexOf(m[1].toLowerCase()), true) },
    { re: /\b(?:this |on |by |before |until )?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i,
      fn: (m, ref) => nextWeekday(ref, WEEKDAYS.indexOf(m[1].toLowerCase()), false) },
    { re: /\b(sun|mon|tue|tues|wed|thu|thur|thurs|fri|sat)\b\.?/i,
      fn: (m, ref) => {
        const key = m[1].toLowerCase().slice(0, 3);
        const idx = WEEKDAYS.findIndex((w) => w.startsWith(key));
        return nextWeekday(ref, idx, false);
      } }
  ];

  // Returns { date: 'YYYY-MM-DD', match: 'by Friday' } or null.
  function findDueDate(text, refDate) {
    const ref = refDate || new Date();
    let best = null;
    for (const p of DATE_PATTERNS) {
      const m = p.re.exec(text);
      if (!m) continue;
      const d = p.fn(m, ref);
      if (!d || isNaN(d)) continue;
      // Prefer the earliest match in the sentence; ties go to the earlier (more specific) pattern.
      if (!best || m.index < best.index) best = { index: m.index, date: toISO(d), match: m[0] };
    }
    return best ? { date: best.date, match: best.match } : null;
  }

  // True when a sentence mentions any kind of date. Used to reject AI due dates
  // that the notes never gave.
  function dateCueIn(text) {
    return !!findDueDate(text, new Date());
  }

  // ---------- owners ----------

  const NAME = "([A-Z][a-z'\\-]+(?:\\s[A-Z][a-z'\\-]+)?)";
  const OWNER_PATTERNS = [
    new RegExp('@' + "([A-Za-z][A-Za-z'\\-]+)"),
    new RegExp('\\b(?:owner|assigned to|assignee|who)\\s*[:\\-]\\s*' + NAME, 'i'),
    { re: new RegExp('^(?:[-*•]\\s*|\\[[ xX]?\\]\\s*|\\d+[.)]\\s*)?' + NAME + '\\s*[:\\-–]\\s+\\S'), listOnly: true },
    new RegExp('\\b' + NAME + "\\s+(?:will|to|is to|needs to|need to|should|must|has to|is going to|agreed to|offered to|'ll|takes|owns)\\b"),
    new RegExp('\\b' + NAME + '\\s+(?:will|to|should)\\b'),
    new RegExp('\\((' + "[A-Z][a-z'\\-]+" + ')\\)\\s*$')
  ];

  function findOwner(sentence, inList) {
    if (/^\s*(?:[-*•]\s*)?(?:i|i'll|i will|i need to|i must|i should|i have to|me|don't forget|do not forget|remember to)\b/i.test(sentence) ||
        /\b(?:i'll|i will|i'd|i need to|i have to|i must|remind me to|i should|i can)\b/i.test(sentence)) {
      return { owner: 'Me', match: null };
    }
    for (const p of OWNER_PATTERNS) {
      const re = p.re || p;
      if (p.listOnly && !inList) continue;
      const m = re.exec(sentence);
      if (!m) continue;
      const name = m[1].trim();
      const first = name.split(/\s/)[0];
      if (NOT_NAMES.has(first) || NOT_NAMES.has(name)) continue;
      return { owner: name, match: m[0] };
    }
    if (/\b(?:we will|we'll|we need to|we should|team to|everyone to|all to)\b/i.test(sentence)) {
      return { owner: 'Team', match: null };
    }
    return { owner: null, match: null };
  }

  // ---------- actions ----------

  const ACTION_PREFIX = /^\s*(?:[-*•]\s*)?(?:\[\s?\]|\[[xX]\]|action(?: item)?s?\s*[:\-]|ai\s*[:\-]|todo\s*[:\-]?|to-?do\s*[:\-]|next steps?\s*[:\-]|follow[- ]up\s*[:\-]|task\s*[:\-])/i;
  const ACTION_CUES = /\b(?:will|need to|needs to|must|should|has to|have to|to send|to share|to book|to draft|to review|to finish|to update|to fix|to call|to email|to check|to prepare|to submit|to confirm|to schedule|remember to|don't forget|do not forget|remind me|please|let's|follow up|is going to|agreed to|offered to|deadline|due|i'd do|asked if i can)\b/i;
  const SECTION_HEADING = /^\s*(?:#+\s*)?(action items?|actions|next steps|to-?dos?|tasks|follow[- ]ups?)\s*:?\s*$/i;
  const OTHER_HEADING = /^\s*(?:#+\s*)?[A-Z][\w &/-]{1,40}:?\s*$/;
  const DONE_CUE = /^\s*(?:[-*•]\s*)?\[[xX]\]|\b(?:done|completed|finished|sorted|already sent)\b/i;
  const HIGH_CUE = /\b(?:urgent|asap|a\.s\.a\.p|critical|important|high priority|top priority|blocker|blocking|immediately)\b|!!/i;
  const LOW_CUE = /\b(?:low priority|nice to have|if time|when you can|whenever|someday|no rush|maybe)\b/i;
  const NON_ACTION = /\?\s*$|\b(?:discussed|talked about|was mentioned|we spoke|reviewed the|update on|probably|not a task|moving to)\b/i;

  function splitSentences(text) {
    const out = [];
    for (const rawLine of text.replace(/\r/g, '').split('\n')) {
      const line = rawLine.trim();
      if (!line) { out.push({ text: '', blank: true }); continue; }
      // Bullets and short lines stay whole; long prose lines split on sentence ends.
      if (/^\s*(?:[-*•]|\d+[.)]|\[[ xX]?\])/.test(line) || line.length < 120) {
        out.push({ text: line });
      } else {
        const parts = line
          .split(/(?<=[.!?])\s+/)
          .flatMap((p) => p.split(/,?\s+(?=(?:also|oh and|and also|and don't forget|and remind me|and then|so i need to|so i have to|so i should)\b)/i));
        for (const part of parts) {
          let t = part.trim(), prev;
          do { prev = t; t = t.replace(/^(?:okay so|ok so|oh and|and also|and then|so|um+|uh+|oh|and|also)[,\s]+/i, ''); } while (t !== prev);
          if (t) out.push({ text: t });
        }
      }
    }
    return out;
  }

  function cleanTask(sentence, ownerMatch, dueMatch) {
    let t = sentence;
    // "Thandi asked if I can review her PR, I told her I'd do it" -> "Review her PR (for Thandi)"
    const asked = /^(?:.*?\b)?([A-Z][a-z'\-]+)\s+asked (?:if|whether) i (?:can|could)\s+(.+?)(?:,\s*i told .*)?$/i.exec(t);
    if (asked) t = asked[2] + ' (for ' + asked[1] + ')';
    // drop trailing asides
    t = t.replace(/,\s*(?:i think|i told|i guess|it expires|which|because|that's it)\b.*$/i, '');
    t = t.replace(/\s+and i (?:haven't|have not|still|didn't)\b.*$/i, '');
    t = t.replace(/^(?:the main thing is|main thing is|the thing is|basically)\s+(?:that\s+)?/i, '');
    t = t.replace(ACTION_PREFIX, '');
    t = t.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '');
    if (ownerMatch && !/^@/.test(ownerMatch)) {
      // "Thabo will send the deck" -> "send the deck"
      t = t.replace(ownerMatch, (m) => m.replace(/^.*?\b(?:will|to|is to|needs to|need to|should|must|has to|is going to|agreed to|offered to|'ll|takes|owns)\b\s*/i, ''));
      t = t.replace(new RegExp('^\\s*' + ownerMatch.split(/[:\-–]/)[0].trim() + '\\s*[:\\-–]\\s*'), '');
    }
    t = t.replace(/@([A-Za-z][A-Za-z'\-]+)/g, '');
    t = t.replace(/\b(?:owner|assigned to|assignee)\s*[:\-]\s*[A-Z][a-z'\-]+(?:\s[A-Z][a-z'\-]+)?/i, '');
    t = t.replace(/\((?:[A-Z][a-z'\-]+)\)\s*$/, '');
    if (dueMatch) {
      const esc = dueMatch.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      t = t.replace(new RegExp('\\s*(?:\\b(?:by|before|on|for|due|until)\\s+)?(?:the\\s+)?' + esc, 'i'), '');
    }
    t = t.replace(/^\s*(?:need to|needs to|i'll|i will|i need to|i have to|i must|i should|remind me to|remember to|don't forget to|please|we need to|we will|we'll|we should|let's)\s+/i, '');
    t = t.replace(/\b(?:urgent|asap|high priority|low priority|nice to have)\b[:!,\s-]*/gi, '');
    t = t.replace(/\s+/g, ' ').replace(/^[\s,:;\-–]+|[\s,;:\-–.!]+$/g, '').trim();
    const isDue = /^(.+?)\s+is due(?:\s+on)?$/i.exec(t);
    if (isDue) t = 'Submit ' + isDue[1].replace(/^the\s+/i, 'the ');
    if (!t) return sentence.trim();
    return t.charAt(0).toUpperCase() + t.slice(1);
  }

  function priorityFor(sentence, due, refDate) {
    if (HIGH_CUE.test(sentence)) return 'high';
    if (LOW_CUE.test(sentence)) return 'low';
    if (due) {
      const days = Math.round((parseISODate(due) - parseISODate(toISO(refDate))) / 86400000);
      if (days <= 2) return 'high';
    }
    return 'medium';
  }

  function hashtags(text) {
    const tags = [];
    text.replace(/(?:^|\s)#([A-Za-z][\w-]{1,30})/g, (m, t) => { tags.push(t); return m; });
    return tags;
  }

  // ---------- summary ----------

  const STOP = new Set(('a an the and or but if then so to of in on at by for with from is are was were be been it this that ' +
    'we i you he she they them our your their my me us will would should could can just about into over also not no yes ' +
    'have has had do does did done get got need needs going there here what which who when where how all any some').split(' '));

  function words(s) { return (s.toLowerCase().match(/[a-z][a-z'-]{2,}/g) || []).filter((w) => !STOP.has(w)); }

  function summarise(sentences, maxSentences) {
    const pool = sentences.filter((s) => s.text && !SECTION_HEADING.test(s.text) && s.text.length > 25);
    if (!pool.length) return sentences.map((s) => s.text).filter(Boolean).slice(0, 2).join(' ');
    const freq = {};
    for (const s of pool) for (const w of words(s.text)) freq[w] = (freq[w] || 0) + 1;
    const scored = pool.map((s, i) => {
      const ws = words(s.text);
      const score = ws.reduce((a, w) => a + freq[w], 0) / Math.sqrt(ws.length || 1) - (s.isAction ? 0.5 : 0);
      return { i, s, score };
    });
    const top = scored.sort((a, b) => b.score - a.score).slice(0, maxSentences).sort((a, b) => a.i - b.i);
    return top.map((t) => t.s.text.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, '').replace(/[.]?$/, '.')).join(' ');
  }

  function guessTitle(text) {
    const first = text.split('\n').map((l) => l.trim()).find((l) => l.length > 0) || 'Untitled note';
    let t = first.replace(/^#+\s*/, '').replace(/[:\-–]\s*$/, '');
    t = t.replace(/^(?:okay so|ok so|so|um+|uh+|right so)[,\s]+/i, '');
    t = t.charAt(0).toUpperCase() + t.slice(1);
    if (t.length > 70) t = t.split(/\s+/).slice(0, 8).join(' ').replace(/[,.]$/, '');
    return t.length > 70 ? t.slice(0, 67) + '…' : t;
  }

  // ---------- main ----------

  function extract(text, opts) {
    const options = opts || {};
    const ref = options.noteDate ? parseISODate(options.noteDate) || new Date() : new Date();
    const noteTags = hashtags(text || '');
    const titleProject = /(?:project|side project)\s*[:\-–]\s*(.+)$/i.exec(guessTitle(text || ''));
    const project = options.project || noteTags[0] || (titleProject ? titleProject[1].trim() : null);
    const sentences = splitSentences(text || '');
    const actions = [];
    let inActionSection = false;

    sentences.forEach((s, idx) => {
      if (s.blank) { inActionSection = false; return; }
      if (SECTION_HEADING.test(s.text)) { inActionSection = true; s.heading = true; return; }
      if (OTHER_HEADING.test(s.text) && !ACTION_CUES.test(s.text) && idx > 0 && !/^\s*[-*•]/.test(s.text)) {
        inActionSection = false; s.heading = true; return;
      }
      const isBullet = /^\s*(?:[-*•]|\d+[.)]|\[[ xX]?\])/.test(s.text);
      const explicit = ACTION_PREFIX.test(s.text) || (inActionSection && (isBullet || s.text.length < 160));
      const ownerInfo = findOwner(s.text, explicit || inActionSection);
      const cue = ACTION_CUES.test(s.text) || (ownerInfo.owner && ownerInfo.owner !== null && ownerInfo.match);
      if (!explicit && (!cue || NON_ACTION.test(s.text))) return;
      if (!explicit && s.text.length > 220) return;

      const due = findDueDate(s.text, ref);
      const task = cleanTask(s.text, ownerInfo.match, due ? due.match : null);
      if (task.length < 3) return;
      const tags = hashtags(s.text);
      s.isAction = true;
      actions.push({
        task: task.replace(/(?:^|\s)#[A-Za-z][\w-]*/g, '').trim(),
        owner: ownerInfo.owner,
        due: due ? due.date : null,
        priority: priorityFor(s.text, due ? due.date : null, ref),
        project: tags[0] || project,
        status: DONE_CUE.test(s.text) ? 'done' : 'open',
        source: s.text
      });
    });

    const summary = summarise(sentences.filter((s) => !s.heading), options.maxSummarySentences || 3);
    return { title: options.title || guessTitle(text || ''), summary, actions };
  }

  // Cleans up an action from any source (AI or offline) before it is stored.
  // Rule: a due date is only kept if the action text or its source sentence
  // contains a date cue — models sometimes invent dates the notes never gave.
  function normaliseAction(a, fullText) {
    const task = String(a.task || '').trim();
    let due = a.due && /^\d{4}-\d{2}-\d{2}$/.test(a.due) ? a.due : null;
    if (due) {
      const evidence = (a.source || '') + ' ' + task;
      const sourceInNotes = a.source && fullText && fullText.includes(a.source.slice(0, 20));
      if (!dateCueIn(evidence) && !(sourceInNotes && dateCueIn(a.source))) due = null;
    }
    const owner = a.owner && !/^(?:none|null|n\/a|unknown|unassigned|-)$/i.test(String(a.owner).trim()) ? String(a.owner).trim() : null;
    const priority = ['high', 'medium', 'low'].includes(String(a.priority).toLowerCase()) ? String(a.priority).toLowerCase() : 'medium';
    return {
      task,
      owner,
      due,
      priority,
      project: a.project ? String(a.project).trim() : null,
      status: a.status === 'done' ? 'done' : 'open',
      source: a.source ? String(a.source) : ''
    };
  }

  const api = { extract, findDueDate, findOwner, dateCueIn, normaliseAction, toISO, parseISODate, addDays, words };
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
  else root.Extract = api;
})(typeof window !== 'undefined' ? window : globalThis);
