/*
 * llm.js — optional AI mode.
 *
 * Calls a model straight from the browser with the user's own key, which is
 * stored only in this browser's localStorage (never in the repo). Two options:
 *   - Google Gemini (free tier key from https://aistudio.google.com/apikey)
 *   - Any OpenAI-compatible endpoint (e.g. Groq's free tier, OpenRouter,
 *     or a local model through Ollama / LM Studio)
 * If no key is set, or a call fails, the app falls back to the offline parser.
 */
(function (root) {
  'use strict';

  const EXTRACT_PROMPT = (noteDate, weekday) => `You turn messy notes into structured data.
Today's date for this note is ${noteDate} (${weekday}). Resolve relative dates like "Friday", "tomorrow" or "next week" against it.

Return ONLY JSON with this shape:
{
  "title": "short title, max 8 words",
  "summary": "2-3 sentence summary of what matters",
  "actions": [
    {
      "task": "imperative, starts with a verb, no owner or date in it",
      "owner": "person's first name, 'Me' if the writer will do it, or null",
      "due": "YYYY-MM-DD or null",
      "priority": "high | medium | low",
      "project": "short project name or null",
      "status": "open | done",
      "source": "the exact sentence from the notes this came from"
    }
  ]
}

Rules:
- Only include real commitments or to-dos. Skip discussion, ideas without a commitment, and questions.
- Use null for owner or due when the notes do not say. Never invent a date.
- "high" if the text says urgent/ASAP or it is due within 2 days; "low" if it says nice to have / if time.
- Mark "done" only if the notes say it is already done.

Notes:
"""`;

  const QA_PROMPT = (todayISO) => `You answer questions about the user's own notes and task list. Today is ${todayISO}.
Answer briefly and only from the material below. If the answer is not there, say you could not find it.
Mention which note an answer came from.`;

  function weekdayName(iso) {
    const d = root.Extract.parseISODate(iso) || new Date();
    return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][d.getDay()];
  }

  function parseJSONLoose(text) {
    if (!text) throw new Error('Empty response from model');
    const cleaned = text.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
    try { return JSON.parse(cleaned); } catch (e) {
      const start = cleaned.indexOf('{'), end = cleaned.lastIndexOf('}');
      if (start >= 0 && end > start) return JSON.parse(cleaned.slice(start, end + 1));
      throw new Error('Model did not return valid JSON');
    }
  }

  async function callGemini(settings, system, user, wantJSON) {
    const model = settings.model || 'gemini-2.5-flash';
    const url = 'https://generativelanguage.googleapis.com/v1beta/models/' + encodeURIComponent(model) + ':generateContent';
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: Object.assign({ temperature: 0.1 }, wantJSON ? { responseMimeType: 'application/json' } : {})
    };
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-goog-api-key': settings.apiKey },
      body: JSON.stringify(body)
    });
    if (!res.ok) throw new Error('Gemini error ' + res.status + ': ' + (await res.text()).slice(0, 200));
    const data = await res.json();
    const parts = (((data.candidates || [])[0] || {}).content || {}).parts || [];
    return parts.map((p) => p.text || '').join('');
  }

  async function callOpenAICompatible(settings, system, user, wantJSON) {
    const base = (settings.baseUrl || 'https://api.groq.com/openai/v1').replace(/\/$/, '');
    const body = {
      model: settings.model || 'llama-3.3-70b-versatile',
      temperature: 0.1,
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }]
    };
    if (wantJSON) body.response_format = { type: 'json_object' };
    const headers = { 'Content-Type': 'application/json' };
    if (settings.apiKey) headers.Authorization = 'Bearer ' + settings.apiKey;
    const res = await fetch(base + '/chat/completions', { method: 'POST', headers, body: JSON.stringify(body) });
    if (!res.ok) throw new Error('Model error ' + res.status + ': ' + (await res.text()).slice(0, 200));
    const data = await res.json();
    return ((data.choices || [])[0] || {}).message ? data.choices[0].message.content : '';
  }

  function call(settings, system, user, wantJSON) {
    return settings.provider === 'openai' ? callOpenAICompatible(settings, system, user, wantJSON)
      : callGemini(settings, system, user, wantJSON);
  }

  function isConfigured(settings) {
    if (!settings) return false;
    if (settings.provider === 'openai') return !!(settings.baseUrl || settings.apiKey);
    return !!settings.apiKey;
  }

  async function extractNotes(settings, text, noteDate) {
    const raw = await call(settings, EXTRACT_PROMPT(noteDate, weekdayName(noteDate)), text + '\n"""', true);
    const json = parseJSONLoose(raw);
    if (!Array.isArray(json.actions)) json.actions = [];
    return { title: json.title, summary: json.summary, actions: json.actions };
  }

  async function ask(settings, question, context, todayISO) {
    return call(settings, QA_PROMPT(todayISO), 'Material:\n' + context + '\n\nQuestion: ' + question, false);
  }

  const api = { extractNotes, ask, isConfigured, parseJSONLoose };
  root.LLM = api;
  if (typeof module !== 'undefined' && module.exports) module.exports = api;
})(typeof window !== 'undefined' ? window : globalThis);
