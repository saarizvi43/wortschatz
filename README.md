# Wortschatz Trainer: development notes

German vocabulary flashcards for multiple players, with Google Sheets as the back end.
Live at **https://saarizvi43.github.io/wortschatz/**

## Status (29 Nov 2026, security update)
Live and connected to the Sheet. Sign-in, practice, progress, words and settings all work.
Tested end-to-end against a simulated Sheet; live check confirmed the page loads all 2,140 words from the real Sheet.

## How it fits together

```
GitHub Pages (this folder)          Google Apps Script web app           Three Google Sheets
index.html + app.js  ── POST JSON ─▶  Code.gs (bound to Konten file) ──▶  Wortschatz – Wortliste  (one tab per area)
                                                                          Wortschatz – Logs       (Attempts, Daily)
                                                                          Wortschatz – Konten & Einstellungen (Players, State)
                                                                          Wortschatz – Beispielsätze (Beispiele: example sentences, beta)
   │  offline queue in the browser,
   │  synced every few seconds
   └─ sw.js + manifest: installable, works offline
```

| File | Purpose |
|---|---|
| `index.html` | Page layout and styles |
| `app.js` | All app logic: sign-in, sessions, spaced repetition, answer checking, progress charts, word editing, settings, sync |
| `config.js` | Apps Script web app URL (`apiUrl`) |
| `Code.gs` | Reference copy of the Apps Script. The live copy lives in the Sheet (Extensions → Apps Script) |
| `sw.js`, `manifest.webmanifest`, `icon-*.png` | Installable app (PWA) and offline cache |
| `dashboard/` | Separate analysis dashboard (same sign-in): KPIs, generated feedback, daily trend, worst words with wrong answers, confused pairs, der/die/das matrix and noun endings, error types, slow-but-right words, question types, areas, word types, learning curve, fatigue, time of day |

## Back end
- Four Google Sheets: Konten & Einstellungen (the Apps Script lives here), Wortliste, Logs, Beispielsätze. Their links are kept privately by the owner, not in this public repository; the Sheets stay shared as *Restricted*.
- Web app: deployed as *Execute as: Me*, *Who has access: Anyone*. Players never sign in to Google.
- After editing the script: **Deploy → Manage deployments → Edit → New version** (keeps the same URL). A *New deployment* creates a new URL, which must then go into `config.js`.

### Sheet tabs
| File | Tab | Contents |
|---|---|---|
| Wortliste | `1 Alltag` … `9 Hochschule & Sonstiges` | One tab per area: id, category, type, article, german, plural, english, order, active. The leading number is the area's fixed code (1 everyday, 2 elektro, 3 mechanik, 4 embedded, 5 energie, 6 informatik, 7 statistik, 8 mlds, 9 sonstiges); a new tab with a new number becomes a new area. |
| Logs | Attempts | One row per answer: timestamp, date, player, word, mode, correct, seconds, answer (typed text, chosen option, article, or (no answer) / (self: …) / (override)), session (start time of the session), word_ok and article_ok (TRUE/FALSE, empty when not tested), hint (the example sentence shown before answering, if any). Two-step multiple choice answers are logged as `article|option`. Rows before 29 Nov 2026 23:30 have no answer/session. |
| Logs | Daily | One row per player per day: answers, correct, accuracy, mastered |
| Beispielsätze | Beispiele | id, word, example1_de/en, example2_de/en, source, active. `[brackets]` mark the word (highlighted, or a gap before answering in English → German). All everyday words (1,346 of 1,354) from Tatoeba (CC BY 2.0 FR), chosen with spaCy lemmatisation: 4–11 words, mostly known vocabulary, no dark topics. |
| Konten | Players | name, salted PIN hash, settings (JSON), summary (JSON) |
| Konten | State | Per-player word progress as JSON over part1–part5. Don't edit by hand. |

### API actions (`Code.gs`)
`ping`, `words` (areas + words), `login` (name + PIN, `create` for new player), `load`, `sync` (attempts + state + settings + summary), `players`, `history` (daily rows + recent answers), `addWords`, `editWord` (edit or hide), `analytics` (all logged answers of a player for the dashboard).
Auth: the server returns a token `playerId.HMAC(playerId)`; the signing secret is in Script Properties (`WST_SECRET`).

## Security
- Registration: only names in `ALLOWED_NAMES` (top of Code.gs, set in the live script only), at most `MAX_PLAYERS` (2), and an invite code from Script Properties (`INVITE_CODE`; `setup()` creates it and prints it to the log, `newInviteCode()` replaces it).
- Admin: only the player named `ADMIN_NAME` can add, edit, hide or import words (checked on the server; buttons hidden for others).
- PINs: salted SHA-256 hash; 5 wrong PINs lock a name for 15 minutes.
- Sign-ins: signed tokens that expire after 180 days; "Sign out on all devices" in Settings revokes all of a player's tokens.
- All user text is written to the Sheet as plain text (a leading `= + - @` is escaped), so it can never become a formula.
- Points are calculated on the server from the Daily tab, not taken from the app.
- Since v3 the script opens the two other files by ID, so it needs access to Google Sheets in general (no longer `@OnlyCurrentDoc`); the code only opens the three configured files. Settings and summary payloads are size-capped.
- Not protected: the owner of the Sheet can read every player's answers.

## Learning logic (app.js)
- Word state per player: `[shown, correct, wrong, streak, box, due, lastSeen, streakDays, lastStreakDay, correctDays, lastCorrectDay]`.
- Spaced repetition: boxes with intervals 0, 1, 2, 4, 8, 16, 32, 64 days; a wrong answer goes back to box 1, due today, and is retried in the same session.
- Mastered = N correct (default 5), in a row or in total, spread over at least M days (default 2). Set in Settings; re-scored live.
- New words come in list order. `otherPct` (Settings → 'Words from the other area', 0–50 %) sets how many come from the other domain; default 0 % for Everyday focus, 20 % for Fach focus. At 0 % other-domain words are also left out of reviews.
- Modes: 1 typed DE→EN, 2 typed EN→DE (with article), 3 der/die/das, 4 multiple choice DE→EN, 5 multiple choice EN→DE (3 distractors from the same area, type and category where possible).
- Order: `shuffle` shuffles each session; `newOrder` = mixed (random among the next ~100 most common, default), order, or random. Several focus areas are interleaved.
- Articles: setting `articles` = separate (default: right word + wrong article counts as known, article tracked in state[11..13] and re-practised; a noun is mastered when its article was also right 3× in a row), part (wrong article = wrong), off. Multiple choice for nouns is two-step (article row + options without articles) in both directions. Result colours: green right, red wrong, yellow article-only mistake.
- Example sentences (setting `examples`): a “💬 Example sentence” button before answering (German with the word highlighted; in English → German the word is a gap and the English translation is shown). After a correct answer both sentences are shown with audio; after a wrong one none (the word comes back later). Credit line: Tatoeba, CC BY 2.0 FR.
- Cards show how often a word was seen; ⚠ warning when wrong ≥ 2 times and at least as often as right.
- Points = correct answers + 10 × mastered words.

## Word list
3,020 entries over 9 areas (Alltag 1,354 · Elektrotechnik 378 · Maschinenbau 256 · Regelung/Digital/Embedded 284 · Energie 185 · Informatik 158 · Mathe/Statistik 186 · ML & Data Science 126 · Hochschule 93). Everyday words roughly by frequency; ordering is a judgement, not corpus-derived.
Articles and plurals were written by hand and may contain errors: fix them in the Words tab or via Edit in the app.

## Ideas / to do
- Extend Tatoeba sentences to all everyday words (script: match by lemma with spaCy de_core_news_sm, pick 2 per word); Fach sentences written by hand (option A); fill-in-the-gap mode
- Lecture-language area (Bildungssprache) built from the user's own lecture notes
- Link from the Rizverse home page
- Moved from `Rizverse/wortschatz/` to its own repository on 2026-12-07; the old address redirects here
- Example sentences per word
- Two-device conflict: word state is last-writer-wins if the same player practises on two devices at the same moment
