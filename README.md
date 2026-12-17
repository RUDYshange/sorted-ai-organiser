# Sorted: an AI organiser for messy notes

Paste in meeting notes, a voice-note transcript or a brain dump. **Sorted** gives you back:

- a **short summary**,
- the **action items**, each with an **owner**, a **due date** and a **priority** where the notes give them,

and keeps every action item from every note on **one board**. You can see what's overdue, what's due this week and what's done, grouped by date, project or person.

On top of that it can:

- **Plan my day.** Tell it how many hours you have and it picks the 1–3 things *you* should do first, explains why each one made the list, and separately lists tasks that belong to other people and are due soon, so you know who to check in with.
- **Ask my notes.** Ask things like *"What is Sipho doing?"*, *"What's overdue?"* or *"What did we say about Kafka?"*.
- **Merge duplicates.** If two notes mention the same task, it's merged into one item, and the later note fills in a missing owner or date.

**Live demo:** `https://rudyshange.github.io/sorted-ai-organiser/` (GitHub Pages)

---

## How to run it

It's a static web app with no build step, server or dependencies.

**Option 1: open the live link** above.

**Option 2: run it locally**

```bash
git clone https://github.com/RUDYshange/sorted-ai-organiser.git
cd sorted-ai-organiser
# either just open index.html in your browser, or serve it:
npx serve .            # or: python -m http.server 5173
```

Then click **Try a sample…** and **Make sense of it**.

**Turning on AI mode (optional, free).** Without a key it uses the built-in offline parser, so it always works. For AI summaries and better answers:

1. Get a free Gemini API key at <https://aistudio.google.com/apikey>. Alternatively, use any OpenAI-compatible endpoint, such as Groq's free tier or a local model through Ollama.
2. Open **Settings**, paste the key and save.

The key is stored only in your browser's `localStorage`. It is never written to the repo or sent anywhere except the model provider.

**Running the tests** (Node 18+, no installs):

```bash
npm test
```

There are 12 tests covering date parsing, the three sample note sets, the AI-output safety check, duplicate merging, the day planner and offline Q&A.

## Test notes

The brief asks for at least three different sets of notes. They're in [`samples/`](samples/) and are deliberately different in shape:

| File | What it tests |
| --- | --- |
| `01-team-meeting.md` | Tidy meeting notes with an "Action items" section, `@mentions`, "X to do Y by Wednesday", a `[x]` done item, a "nice to have", an urgent item with no date, and a `#hashtag` project |
| `02-voice-note-transcript.txt` | One long run-on paragraph with no punctuation discipline: "um", "oh and", "remind me to", "Thandi asked if I can…", things that are *not* tasks ("the gym thing… not a task"), and dates like "the 22nd of January" and "end of month" |
| `03-side-project-notes.md` | Personal notes mixing status, ideas, `TODO:` lines, a question (which must *not* become a task), a day-first date (`15/01`) and an ISO date |

What the offline parser gets from each is pinned down in `tests/extract.test.js`.

## Decisions I made and why

- **Static web app, no backend.** The brief says it must run. A single HTML page with plain JavaScript runs from a double-click, from GitHub Pages, or on any machine, with nothing to install and no server to keep alive. The trade-off is that the API key lives in the browser, which is fine for a personal tool where it's your own key.
- **Works with no AI at all.** I wrote an offline, rule-based parser (`src/extract.js`) first. It means the app never breaks when a free tier runs out or there's no internet. It also gave me a baseline to compare the AI against.
- **Pluggable model.** Gemini's free tier is the default because it's genuinely free and returns JSON reliably. "OpenAI-compatible" covers Groq, OpenRouter and local models, so nobody has to pay.
- **The AI is not trusted blindly.** Everything the model returns goes through `normaliseAction()`. Bad owners like `"None"` or `"N/A"` become empty, priorities are forced into high/medium/low, and **a due date is only kept if the original sentence actually mentions a date**. That rule came out of thinking about how a wrong date silently breaks the "what's due" view.
- **Relative dates are resolved against the note's date, not today.** "Friday" in notes from last Monday means *that* Friday. Dates are written day-first (`15/01`) because that's how we write them in South Africa.
- **Plan my day separates my work from other people's.** If Sipho owns a task, I shouldn't spend my morning on it, but I should check in with him if it's due. Each focus item shows *why* it was picked (overdue, due today, high priority) so the plan can be trusted.
- **Your data stays local.** Notes and tasks are kept in `localStorage`, with JSON export and import, so you can move devices or keep a backup.
- **Small, testable modules.** `extract.js` (parsing), `organiser.js` (merging, scoring, planning, search) and `llm.js` (model calls) have no DOM code, so they run in Node tests. `app.js` is only the UI.

## How I used AI to build it

I built this with an AI coding assistant (Claude, by Anthropic). I gave it the brief, my requirements and my target stack, and worked through it in short loops:

1. **Plan.** I had it propose an architecture, and chose a static app with an offline fallback over a Python backend so it would be easy to run and host for free.
2. **Write.** The assistant wrote the first versions of the parser, the organiser logic, the UI and the model prompt.
3. **Run and check.** After every change we ran the parser on the three sample notes and read the output line by line, rather than trusting it.
4. **Test.** I asked for unit tests that pin down the expected tasks, owners and dates for each sample, plus tests for the edge cases that broke along the way.
5. **Drive the real UI.** We used a headless browser to load the samples, check the board, plan and Q&A screens, and confirm there were no console errors. AI mode was tested against a mocked Gemini response.

## One place the AI got it wrong, and what I did about it

The first version of the offline parser looked right in code, but running it on the meeting notes produced nonsense tasks:

```
- task: "Date: 2027-01-11"            owner: "Date"
- task: "Lerato, Sipho, Ayesha, me"   owner: "Attendees"
```

Its owner rule treated any `Word: something` line as "this person owns this task". That's right for `Sipho: fix the mapping`, but wrong for `Date:` and `Attendees:` header lines. The same run showed that the voice transcript came back as one giant task, because the sentence splitter only split before capital letters, and spoken transcripts are mostly lowercase.

**What I did:**

- Limited the `Name:` owner rule to lines inside an action section or explicit to-do lines.
- Added a list of metadata words (Date, Attendees, Status, Agenda…) that can never be owners.
- Rewrote the splitter to also break on spoken joiners like "also", "oh and" and "remind me to", and to strip filler words.
- Turned each of these failures into a test (`metadata lines must not become tasks`, `splits run-on speech into separate tasks`), so they can't come back.

A smaller one: the assistant set up the test command as `node --test tests/`, which fails on Node 22. I changed it to a glob that works on every platform.

The lesson I took from it: AI-written code that *reads* well still has to be run on real, messy input before you trust it.

## What I'd improve with more time

- **Voice input.** Record a voice note in the browser and transcribe it (for example with Whisper), instead of pasting a transcript.
- **Calendar and reminders.** Export due items to Google Calendar or an `.ics` file, and send a morning email with the day plan.
- **Sync.** Optional sign-in, so tasks follow you across devices instead of living in one browser.
- **Smarter Q&A.** Use embeddings for "Ask my notes" instead of keyword matching, so it finds notes that mean the same thing in different words.
- **Learn from edits.** When I correct an owner or a date, remember the correction to improve the next extraction.
- **A small evaluation set.** Twenty or so labelled notes, so the offline parser and each AI model can be scored side by side.

## Project layout

```
index.html          the app (open this)
styles.css
src/extract.js      offline note parser + AI-output safety checks
src/organiser.js    merging, priority scoring, day planner, search
src/llm.js          Gemini / OpenAI-compatible calls and prompts
src/app.js          UI
src/samples.js      generated from samples/ (npm run samples)
samples/            the three test note sets
tests/              node:test unit tests
```

---

Built by **Edmond Itumeleng Shange**. [GitHub](https://github.com/RUDYshange) · itumelengshange016@gmail.com
