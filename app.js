{
/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const dayNum = (d = new Date()) => Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);
const dayKey = n => new Date(n * 864e5).toISOString().slice(0, 10);
const keyNum = k => Math.round(Date.parse(k + 'T00:00:00Z') / 864e5);
const fmtDay = n => new Date(n * 864e5).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', timeZone: 'UTC'});
const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
function toast(msg) { const t = $('#toast'); t.textContent = msg; t.classList.remove('hidden'); clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.add('hidden'), 3200); }

const DEF = {nick: '', areas: ['everyday'], shuffle: true, newOrder: 'mixed', articles: 'separate', examples: true, masteryCount: 5, inARow: true, minDays: 2, session: 20, newPerDay: 15,
  modes: {de2en: true, en2de: true, art: true, mc1: true, mc2: true}, answer: 'typed', typos: true, voice: 'claude:buttery', rate: 0.9, autoSpeak: false,
  goal: 300, goalDate: '2027-05-31'};
const INTERVALS = [0, 1, 2, 4, 8, 16, 32, 64];
// word state: [shown, correct, wrong, streak, box, due, lastSeen, streakDays, lastStreakDay, correctDays, lastCorrectDay]
const MODES = {1: 'German → English', 2: 'English → German', 3: 'der / die / das', 4: 'Multiple choice: German → English', 5: 'Multiple choice: English → German'};

let uid = null, tts = null, XLSXlib = null, token = null, sheetUrl = '', isAdmin = false;
let WORDS = [], BYID = {};
const API_URL = () => (window.WST_CONFIG && window.WST_CONFIG.apiUrl) || ls.get('wst-api') || '';
const ls = {get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }, set(k, v) { try { localStorage.setItem(k, v); } catch (e) {} }, del(k) { try { localStorage.removeItem(k); } catch (e) {} },
  getJ(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, setJ(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }};
async function api(action, body = {}) {
  const url = API_URL(); if (!url) throw new Error('No back-end address set.');
  const r = await fetch(url, {method: 'POST', body: JSON.stringify({action, token, ...body}), redirect: 'follow'});
  const j = await r.json();
  if (!j.ok) { const e = new Error(j.error || 'Request failed'); e.auth = j.error === 'auth'; throw e; }
  return j;
}
let state = {}, S = {...DEF}, summary = {}, dayLog = [], dayLogKey = '';
let players = [], names = {};
let view = 'practice';

/* ---------- words ---------- */
let AREAS = [], AREA_LABEL = {}, EX = {}, EX_CREDIT = '';
const LEGACY_AREA = {alltag: 'everyday'};
function setWords(rows, areas) {
  if (!areas) { const seen = [...new Set(rows.map(r => LEGACY_AREA[r[1]] || r[1]))]; areas = seen.map(c => [c, ({everyday: '1 Alltag', elektro: '2 Elektrotechnik'})[c] || c]); }
  if (areas) { AREAS = areas; AREA_LABEL = Object.fromEntries(areas.map(a => [a[0], a[1].replace(/^\s*\d+\s*/, '')])); }
  WORDS = rows.map(r => ({id: r[0], d: LEGACY_AREA[r[1]] || r[1], cat: r[2], pos: r[3], art: r[4], de: r[5], pl: r[6], en: r[7]}));
  BYID = {}; WORDS.forEach((w, i) => { w.i = i; BYID[w.id] = w; });
}
const deFull = w => (w.pos === 'n' && w.art ? w.art + ' ' : '') + w.de;
// word state: [shown, correct, wrong, streak, box, due, lastSeen, streakDays, lastStreakDay, correctDays, lastCorrectDay, artSeen, artCorrect, artStreak]
const ART_SOLID = 3;
const hasArt = w => !!w && w.pos === 'n' && ['der', 'die', 'das'].includes(w.art);
const artTested = w => hasArt(w) && S.articles !== 'off';
const artSolid = s => (s[13] || 0) >= ART_SOLID;
const wordMastered = s => !!s && (S.inARow ? s[3] >= S.masteryCount && s[7] >= S.minDays : s[1] >= S.masteryCount && s[9] >= S.minDays);
const isMastered = (s, id) => wordMastered(s) && !(S.articles === 'separate' && hasArt(BYID[id]) && !artSolid(s));
const masteredCount = () => Object.entries(state).filter(([id, s]) => BYID[id] && isMastered(s, id)).length;

/* ---------- saving: local first, then synced to the Google Sheet ---------- */
let pending = [], syncing = false, syncT = null, online = navigator.onLine, lastSync = 0, dirtyState = false;
const qKey = () => 'wst-q-' + uid, sKey = () => 'wst-s-' + uid;
function saveLocal() { ls.setJ(qKey(), pending); ls.setJ(sKey(), {state, settings: S, summary, dayLog, dayLogKey, at: Date.now()}); }
function markDirty() { dirtyState = true; saveLocal(); clearTimeout(syncT); syncT = setTimeout(flush, 2500); setSync(); }
async function flush() {
  if (!uid || !token) return;
  if (syncing) { clearTimeout(syncT); syncT = setTimeout(flush, 1500); return; }
  if (!pending.length && !dirtyState) return;
  syncing = true; setSync();
  const batch = pending.slice(0, 1000);
  try {
    const res = await api('sync', {attempts: batch, state, settings: S, summary: meDoc().summary});
    pending = pending.slice(batch.length); dirtyState = false; lastSync = Date.now(); online = true;
    if (res.players) setPlayers(res.players);
    saveLocal();
    if (pending.length) { syncing = false; return flush(); }
  } catch (e) {
    online = false;
    if (e.auth) { signOut('Your sign-in expired. Please sign in again.'); return; }
    clearTimeout(syncT); syncT = setTimeout(flush, 20000);
  } finally { syncing = false; setSync(); }
}
function setSync() {
  const el = $('#sync'); if (!el) return;
  el.textContent = syncing ? 'Saving…' : pending.length ? `${pending.length} answer${pending.length === 1 ? '' : 's'} waiting to sync` + (online ? '' : ' (offline)') : lastSync ? 'Saved to Google Sheet' : '';
}
window.addEventListener('online', () => { online = true; flush(); });
window.addEventListener('offline', () => { online = false; setSync(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) flush(); });
function meDoc() {
  const t = dayNum();
  let shown = 0, correct = 0, wrong = 0, seen = 0;
  for (const [id, s] of Object.entries(state)) { if (!BYID[id]) continue; seen++; shown += s[0]; correct += s[1]; wrong += s[2]; }
  const mastered = masteredCount();
  return {settings: S, summary: {...summary, shown, correct, wrong, seen, mastered, points: correct + mastered * 10,
    streak: summary.lastActive >= t - 1 ? summary.streak || 0 : 0, updated: Date.now()}};
}
function setPlayers(list) {
  players = list.map(p => ({...p}));
  players.forEach(p => names[p.id] = p.name);
  if (!players.some(p => p.id === uid)) players.push({id: uid, name: names[uid] || 'You', settings: S, summary: {}});
  updateWho(); if (view === 'progress') drawProgress();
}

/* ---------- recording an answer ---------- */
// res = {word: true|false|null, art: true|false|null}; null = not tested in this question
function record(id, res, mode, ms, given) {
  const t = dayNum();
  if (dayKey(t) !== dayLogKey) { dayLogKey = dayKey(t); dayLog = []; }
  let s = state[id];
  fixLast.prev = s ? s.slice() : null;
  if (!s) {
    s = state[id] = [0, 0, 0, 0, 0, t, 0, 0, 0, 0, 0, 0, 0, 0];
    if (summary.newDay === t) summary.newCount = (summary.newCount || 0) + 1; else { summary.newDay = t; summary.newCount = 1; }
  }
  while (s.length < 14) s.push(0);
  const art = S.articles === 'off' ? null : res.art;
  // what counts for the word's own schedule
  let wordScore = res.word;
  if (mode === 3) wordScore = S.articles === 'part' ? art : null;
  else if (S.articles === 'part' && art === false) wordScore = false;
  s[0]++; s[6] = t;
  if (art !== null && art !== undefined) { s[11]++; if (art) { s[12]++; s[13]++; } else s[13] = 0; }
  if (wordScore === true) {
    s[1]++; s[3]++;
    if (s[8] !== t) { s[7]++; s[8] = t; }
    if (s[10] !== t) { s[9]++; s[10] = t; }
    s[4] = Math.min(s[4] + 1, INTERVALS.length - 1); s[5] = t + INTERVALS[s[4]];
    if (art === false) s[5] = Math.min(s[5], t + 1);          // bring the article back soon
  } else if (wordScore === false) { s[2]++; s[3] = 0; s[7] = 0; s[8] = 0; s[4] = 1; s[5] = t; }
  else s[5] = art ? Math.max(s[5], t + INTERVALS[s[4]]) : t + 1;  // article drill only: reschedule, keep the word's streak
  if (summary.lastActive !== t) { summary.streak = summary.lastActive === t - 1 ? (summary.streak || 0) + 1 : 1; summary.lastActive = t; }
  const okLogged = wordScore === null ? !!art : wordScore;
  const a = [Date.now(), id, mode, okLogged ? 1 : 0, Math.round(ms), String(given ?? '').slice(0, 120), sessionId, res.word === null || res.word === undefined ? '' : res.word ? 1 : 0, art === null || art === undefined ? '' : art ? 1 : 0, cur && cur.hint ? cur.hint : ''];
  dayLog.push(a); pending.push(a);
  markDirty();
  return {score: okLogged, kind: res.word === false || (wordScore === false && art !== false) ? 'bad' : art === false ? 'art' : 'ok'};
}

/* ---------- example sentences ---------- */
const exPlain = s => s.replace(/[\[\]]/g, '');
const exMark = s => esc(s).replace(/\[([^\]]*)\]/g, '<mark>$1</mark>');
const exGap = s => esc(s).replace(/\[([^\]]*)\]/g, (m, x) => '<span class="gap">' + '_'.repeat(Math.max(3, Math.min(12, x.length))) + '</span>');
async function loadExamples() {
  const c = ls.getJ('wst-ex', null); if (c) { EX = c.examples || {}; EX_CREDIT = c.credit || ''; }
  try { const r = await api('examples'); EX = r.examples || {}; EX_CREDIT = r.credit || ''; ls.setJ('wst-ex', {examples: EX, credit: EX_CREDIT}); } catch (e) { /* older script or offline: keep cache */ }
}

/* ---------- settings from older versions ---------- */
function normSettings(o) {
  const s = {...DEF, ...(o || {}), modes: {...DEF.modes, ...((o || {}).modes || {})}};
  if (!Array.isArray(s.areas) || !s.areas.length || (o && !o.areas && o.focus)) s.areas = o && o.focus === 'elektro' ? ['elektro'] : ['everyday'];
  s.areas = s.areas.map(x => LEGACY_AREA[x] || x);
  delete s.focus; delete s.mix;
  return s;
}
const shuffleArr = arr => { for (let i = arr.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [arr[i], arr[j]] = [arr[j], arr[i]]; } return arr; };

/* ---------- session building (spaced repetition + focus mix) ---------- */
let sessionId = Date.now(), queue = [], cur = null, sessionDone = 0, sessionRight = 0, shownAt = 0, answered = false, extra = false;
const otherPct = () => typeof S.otherPct === 'number' ? S.otherPct : (S.areas.length === 1 && S.areas[0] === 'everyday' ? 0 : 20);
const inFocus = w => S.areas.includes(w.d);
const inScope = w => otherPct() > 0 || inFocus(w);
function newLeftToday() { const t = dayNum(); return Math.max(0, S.newPerDay - (summary.newDay === t ? summary.newCount || 0 : 0)); }
function dueWords() { const t = dayNum(); return WORDS.filter(w => state[w.id] && state[w.id][5] <= t && inScope(w)).sort((a, b) => state[a.id][5] - state[b.id][5] || state[a.id][4] - state[b.id][4]); }
function orderPool(list, n) {
  // interleave the chosen areas so several focus areas mix, keeping each area's frequency order
  const by = {}; list.forEach(w => (by[w.d] ||= []).push(w));
  const keys = Object.keys(by), out = [];
  for (let k = 0; out.length < list.length; k++) for (const d of keys) if (by[d][k]) out.push(by[d][k]);
  if (S.newOrder === 'random') return shuffleArr(out).slice(0, n);
  if (S.newOrder === 'mixed') return shuffleArr(out.slice(0, Math.max(n * 5, 100))).slice(0, n);
  return out.slice(0, n);
}
function pickNew(n) {
  const fresh = WORDS.filter(w => !state[w.id]);
  const nOther = Math.round(n * otherPct() / 100);
  const F = orderPool(fresh.filter(inFocus), n), O = nOther ? orderPool(fresh.filter(w => !inFocus(w)), nOther) : [];
  const out = [], r = 1 - otherPct() / 100; let f = 0;
  for (let i = 0; i < n && (F.length || O.length); i++) {
    if (((f / (i + 1)) < r && F.length) || !O.length) { if (!F.length) break; out.push(F.shift()); f++; } else out.push(O.shift());
  }
  return out;
}
function enabledModes(w) {
  const m = [];
  if (S.modes.de2en) m.push(1);
  if (S.modes.en2de) m.push(2);
  if (S.modes.art && artTested(w)) m.push(3);
  if (S.modes.mc1) m.push(4);
  if (S.modes.mc2) m.push(5);
  return m.length ? m : [1];
}
function chooseMode(w) {
  const m = enabledModes(w);
  if (!state[w.id]) { const easy = m.filter(x => x === 1 || x === 4); if (easy.length) return easy[Math.floor(Math.random() * easy.length)]; }
  const s = state[w.id];
  if (artTested(w) && s && (s[11] || 0) > 0 && !s[13]) { const artModes = m.filter(x => x === 3 || x === 5 || x === 4 || x === 2); if (artModes.length) return artModes[Math.floor(Math.random() * artModes.length)]; }
  return m[Math.floor(Math.random() * m.length)];
}
function retryMode(w, mode) {
  const m = enabledModes(w), pref = {1: [2, 5, 4], 2: [1, 4, 5], 3: [3], 4: [5, 1, 2], 5: [4, 2, 1]}[mode] || [1];
  return pref.find(x => m.includes(x)) || mode;
}
function distractors(w, field) {
  const val = x => field === 'de' ? deFull(x) : field === 'bare' ? x.de : x.en;
  const used = new Set([val(w).toLowerCase()]);
  const tiers = [WORDS.filter(x => x.d === w.d && x.pos === w.pos && x.cat === w.cat), WORDS.filter(x => x.d === w.d && x.pos === w.pos), WORDS.filter(x => x.pos === w.pos), WORDS];
  const out = [];
  for (const t of tiers) {
    for (const x of shuffleArr(t.slice())) { const v = val(x); if (out.length >= 3) break; if (x.id !== w.id && !used.has(v.toLowerCase())) { used.add(v.toLowerCase()); out.push(v); } }
    if (out.length >= 3) break;
  }
  return out;
}
function buildSession(more) {
  const size = S.session;
  let list = dueWords().slice(0, size);
  const quota = more ? size : Math.min(newLeftToday(), size - list.length);
  if (quota > 0) list = list.concat(pickNew(quota));
  if (more && list.length < size) {
    const t = dayNum();
    const ahead = WORDS.filter(w => state[w.id] && state[w.id][5] > t && !list.includes(w) && inScope(w)).sort((a, b) => state[a.id][5] - state[b.id][5]);
    list = list.concat(ahead.slice(0, size - list.length));
  }
  if (S.shuffle) shuffleArr(list);
  queue = list.map(w => ({id: w.id, mode: chooseMode(w), retry: 0}));
  sessionDone = 0; sessionRight = 0; extra = !!more; sessionId = Date.now();
}

/* ---------- answer checking ---------- */
const deNorm = s => String(s).toLowerCase().normalize('NFC').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9 \-]/g, '').replace(/\s+/g, ' ').trim();
const enNorm = s => String(s).toLowerCase().replace(/\([^)]*\)/g, '').replace(/^(to|the|a|an) /, '').replace(/[^a-z0-9 \-']/g, '').replace(/\s+/g, ' ').trim();
function lev(a, b) {
  if (a === b) return 0; const m = a.length, n = b.length; if (!m || !n) return m || n;
  let p = Array.from({length: n + 1}, (_, j) => j);
  for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
  return p[n];
}
function checkEn(given, w) {
  const g = enNorm(given); if (!g) return {ok: false};
  const vars = w.en.split(/[,;\/]| or /).map(enNorm).filter(Boolean);
  vars.push(enNorm(w.en));
  for (const v of vars) {
    if (g === v) return {ok: true};
    if (S.typos && v.length > 4 && lev(g, v) <= 1) return {ok: true, note: 'Small typo, counted as correct.'};
    if (g.length >= 4 && (v.includes(g) && g.length >= v.length * 0.6 || g.includes(v) && v.length >= 4)) return {ok: true};
  }
  return {ok: false};
}
function checkDe(given, w) {
  const g = deNorm(given); if (!g) return {word: false, art: artTested(w) ? false : null};
  let art = '', word = g;
  const m = g.match(/^(der|die|das) (.+)$/); if (m) { art = m[1]; word = m[2]; }
  const target = deNorm(w.de), d = lev(word, target);
  const wordOk = d === 0 || (S.typos && target.length >= 6 && d === 1);
  const typo = wordOk && d === 1 ? 'Small typo in the word, counted as correct. ' : '';
  if (!artTested(w)) return {word: wordOk, art: null, note: wordOk ? typo : d <= 2 ? 'Close. Check the spelling.' : ''};
  const artOk = art === w.art;
  if (!wordOk) return {word: false, art: art ? artOk : false, note: d <= 2 ? 'Close. Check the spelling.' : ''};
  return {word: true, art: artOk, note: typo + (artOk ? '' : art ? `Wrong article: it is “${w.art} ${w.de}”.` : `The article is missing: it is “${w.art} ${w.de}”.`)};
}

/* ---------- speech ---------- */
async function speak(text) {
  if (!text) return;
  const v = S.voice || 'claude:buttery';
  if (v.startsWith('claude:') && tts) {
    try { await tts.speak(text, {voice: v.slice(7), language: 'de', rate: S.rate}); return; } catch (e) { if (e && e.code === 'not_granted') tts = null; }
  }
  if ('speechSynthesis' in window) {
    try {
      const u = new SpeechSynthesisUtterance(text); u.lang = 'de-DE'; u.rate = S.rate;
      const vs = speechSynthesis.getVoices();
      const pick = v.startsWith('device:') ? vs.find(x => x.name === v.slice(7)) : vs.find(x => /^de/i.test(x.lang));
      if (pick) u.voice = pick;
      speechSynthesis.cancel(); speechSynthesis.speak(u);
    } catch (e) { toast('No German voice is available on this device.'); }
  } else toast('No German voice is available on this device.');
}
const speakBtn = (text, label = 'Listen') => `<button class="speak" data-speak="${esc(text)}" aria-label="Pronounce ${esc(text)}">🔊 ${label}</button>`;

/* ---------- PRACTICE ---------- */
function renderPractice() {
  const due = dueWords().length, left = newLeftToday(), mastered = masteredCount();
  const goalPct = Math.min(100, pct(mastered, S.goal));
  const side = `<div class="stack-gap">
    <div class="kpis"><div><b>${due}</b><span>reviews due</span></div><div><b>${left}</b><span>new words left today</span></div></div>
    <div class="panel"><h3>Goal: ${S.goal} words mastered</h3>
      <div class="meter ok"><i style="width:${goalPct}%"></i></div>
      <p class="small muted" style="margin-top:8px">${mastered} mastered (${goalPct}%) · target ${esc(new Date(S.goalDate).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', year: 'numeric'}))}. A word counts as mastered after ${S.masteryCount} correct answers${S.inARow ? ' in a row' : ''}${S.minDays > 1 ? `, spread over at least ${S.minDays} days` : ''}.</p></div>
    <div class="panel"><h3>This session</h3><p class="muted" id="sessInfo"></p></div>
  </div>`;
  $('#view').innerHTML = `<div class="grid2"><section id="cardArea"></section>${side}</div>`;
  if (answered) { cur = null; answered = false; }
  if (!queue.length && !cur) buildSession(false);
  nextCard(true);
}
function sessInfo() { const el = $('#sessInfo'); if (el) el.textContent = `${sessionDone} answered, ${sessionRight} correct${sessionDone ? ` (${pct(sessionRight, sessionDone)}%)` : ''}. ${queue.length} card${queue.length === 1 ? '' : 's'} to go.`; }
function nextCard(keep) {
  if (!keep || !cur) cur = queue.shift() || null;
  answered = false;
  const area = $('#cardArea'); if (!area) return;
  sessInfo();
  if (!cur) {
    area.innerHTML = `<div class="card"><div class="mode"><span>Done</span></div>
      <div class="prompt">${sessionDone ? 'Session complete' : 'Nothing due right now'}</div>
      <p class="hint">${sessionDone ? `${sessionRight} of ${sessionDone} correct.` : 'Your reviews are done and today’s new words are used up.'} Come back later, or keep going with extra cards.</p>
      <div class="answer row"><button id="again">Start another session</button><button class="ghost" id="more">Practise extra cards</button></div></div>`;
    $('#again').onclick = () => { buildSession(false); nextCard(); if (!cur) toast('Nothing due. Try “Practise extra cards”.'); };
    $('#more').onclick = () => { buildSession(true); nextCard(); };
    return;
  }
  const w = BYID[cur.id]; if (!w) { cur = null; return nextCard(); }
  const s = state[w.id];
  const tag = !s ? '<span class="chip">new word</span>' : isMastered(s, w.id) ? '<span class="chip ok">mastered</span>' : `<span class="chip">box ${s[4]}</span>`;
  const dom = AREA_LABEL[w.d] || w.d;
  let prompt = '', hint = '', answer = '';
  const typed = S.answer === 'typed';
  if (cur.mode === 1) {
    prompt = esc(deFull(w)); hint = `${esc(w.cat)} · ${dom}`;
    answer = typed ? inputBlock('Type the English meaning') : revealBlock();
  } else if (cur.mode === 2) {
    prompt = esc(w.en); hint = `${esc(w.cat)} · ${dom}${w.pos === 'n' ? ' · noun: include der/die/das' : ''}`;
    answer = typed ? inputBlock(w.pos === 'n' ? 'e.g. der Widerstand' : 'Type the German word') + umlauts() : revealBlock();
  } else if (cur.mode === 4 || cur.mode === 5) {
    const de2en = cur.mode === 4, two = artTested(w);
    cur.two = two; cur.right = de2en ? w.en : two ? w.de : deFull(w);
    prompt = esc(de2en ? (two ? w.de : deFull(w)) : w.en);
    hint = `${esc(w.cat)} · ${dom} · ${two ? 'choose the article and the ' + (de2en ? 'meaning' : 'word') : 'choose the ' + (de2en ? 'English meaning' : 'German word')}`;
    cur.opts = cur.opts || shuffleArr([cur.right, ...distractors(w, de2en ? 'en' : two ? 'bare' : 'de')]);
    answer = (two ? `<div class="arts arts-sm" role="group" aria-label="Article">${['der', 'die', 'das'].map(x => `<button class="ghost${cur.pickArt === x ? ' sel' : ''}" data-pickart="${x}">${x}</button>`).join('')}</div>` : '') +
      `<div class="mc" role="group" aria-label="${de2en ? 'Meaning' : 'Word'}">${cur.opts.map((o, i) => `<button class="ghost${cur.pickOpt === i ? ' sel' : ''}" data-mc="${i}" lang="${de2en ? 'en' : 'de'}"><span class="k">${i + 1}</span>${esc(o)}</button>`).join('')}</div>` +
      (two ? '<p class="small muted" style="margin:8px 0 0">Pick both; it checks as soon as you have.</p>' : '');
  } else {
    prompt = esc(w.de); hint = `Which article? · ${esc(w.en)}`;
    answer = `<div class="arts">${['der', 'die', 'das'].map((a, i) => `<button class="ghost" data-art="${a}">${a}<span class="small muted" style="display:block;font-size:12px">key ${i + 1}</span></button>`).join('')}</div>`;
  }
  const sayFirst = cur.mode === 1 ? deFull(w) : cur.mode === 4 ? (artTested(w) ? w.de : deFull(w)) : cur.mode === 3 ? w.de : '';
  area.innerHTML = `<div class="card flip"><div class="mode"><span>${MODES[cur.mode]}</span><span>${tag}</span></div>
    <div class="prompt" lang="${cur.mode === 2 || cur.mode === 5 ? 'en' : 'de'}">${prompt}</div><div class="hint">${hint}</div>
    ${s ? `<div class="seen">Seen ${s[0]}× before · right ${s[1]}× · wrong ${s[2]}×</div>` : ''}
    ${s && s[2] >= 2 && s[2] >= s[1] ? `<div class="warn" role="note">⚠ Tricky word: you got it wrong ${s[2]} of ${s[0]} times. Take your time.</div>` : ''}
    ${sayFirst || (S.examples && EX[w.id]) ? `<div class="row" style="margin-bottom:14px">${sayFirst ? speakBtn(sayFirst) : ''}${S.examples && EX[w.id] ? `<button class="speak" id="hintBtn" ${cur.hint ? 'disabled' : ''}>💬 Example sentence</button>` : ''}</div>` : ''}
    <div id="hint">${cur.hint ? hintHTML(w) : ''}</div>
    <div class="answer" id="ans">${answer}</div><div id="fb"></div></div>`;
  shownAt = performance.now();
  const inp = $('#inp'); if (inp) inp.focus();
  if (S.autoSpeak && sayFirst) speak(sayFirst);
}
function hintHTML(w) {
  const ex = EX[w.id] && EX[w.id][cur.hintIdx || 0]; if (!ex) return '';
  const enPrompt = cur.mode === 2 || cur.mode === 5;
  return `<div class="exbox hintbox" lang="de"><span class="exlab">Example</span><div>${enPrompt ? exGap(ex[0]) : exMark(ex[0])}</div>${enPrompt && ex[1] ? `<div class="exen" lang="en">${esc(ex[1])}</div>` : ''}</div>`;
}
function showHint() {
  const w = BYID[cur.id]; if (!w || !EX[w.id] || answered) return;
  cur.hintIdx = Math.floor(Math.random() * EX[w.id].length);
  cur.hint = exPlain(EX[w.id][cur.hintIdx][0]);
  $('#hint').innerHTML = hintHTML(w); const b = $('#hintBtn'); if (b) b.disabled = true;
  const i = $('#inp'); if (i) i.focus();
}
function examplesHTML(w) {
  const list = EX[w.id]; if (!list) return '';
  return `<div class="exbox" lang="de"><span class="exlab">Examples</span>${list.map(([de, en]) => `<div class="exrow"><div>${exMark(de)} <button class="speak sm" data-speak="${esc(exPlain(de))}" aria-label="Read sentence aloud">🔊</button></div>${en ? `<div class="exen" lang="en">${esc(en)}</div>` : ''}</div>`).join('')}<div class="credit">${esc(EX_CREDIT || 'Tatoeba (tatoeba.org), CC BY 2.0 FR')}</div></div>`;
}
const inputBlock = ph => `<form id="af" class="row" autocomplete="off"><input id="inp" placeholder="${esc(ph)}" autocapitalize="off" spellcheck="false" style="flex:1 1 220px"><button type="submit">Check</button><button type="button" class="ghost" id="dunno">I don’t know</button></form>`;
const revealBlock = () => `<div class="row"><button id="reveal">Show answer</button></div>`;
const umlauts = () => `<div class="umlauts">${['ä', 'ö', 'ü', 'ß'].map(c => `<button type="button" data-ch="${c}" aria-label="Insert ${c}">${c}</button>`).join('')}</div>`;

function answerMC(i) {
  if (answered) return;
  if (cur.two) { cur.pickOpt = i; document.querySelectorAll('[data-mc]').forEach(b => b.classList.toggle('sel', +b.dataset.mc === i)); return resolveTwo(); }
  const pick = cur.opts[i], right = cur.right;
  document.querySelectorAll('[data-mc]').forEach(btn => { const o = cur.opts[+btn.dataset.mc]; btn.classList.toggle('right', o === right); btn.classList.toggle('wrongpick', +btn.dataset.mc === i && o !== right); });
  finish({word: pick === right, art: null}, {given: pick});
}
function pickArt(x) {
  if (answered) return;
  cur.pickArt = x; document.querySelectorAll('[data-pickart]').forEach(b => b.classList.toggle('sel', b.dataset.pickart === x));
  resolveTwo();
}
function resolveTwo() {
  if (cur.pickArt === undefined || cur.pickOpt === undefined) return;
  const w = BYID[cur.id], pick = cur.opts[cur.pickOpt], wordOk = pick === cur.right, artOk = cur.pickArt === w.art;
  document.querySelectorAll('[data-mc]').forEach(btn => { const o = cur.opts[+btn.dataset.mc]; btn.classList.remove('sel'); btn.classList.toggle('right', o === cur.right); btn.classList.toggle('wrongpick', +btn.dataset.mc === cur.pickOpt && !wordOk); });
  document.querySelectorAll('[data-pickart]').forEach(btn => { btn.classList.remove('sel'); btn.classList.toggle('right', btn.dataset.pickart === w.art); btn.classList.toggle('artwrong', btn.dataset.pickart === cur.pickArt && !artOk); });
  finish({word: wordOk, art: artOk}, {given: cur.pickArt + '|' + pick, note: artOk ? '' : `The article is “${w.art}”.`});
}
function finish(res, info) {
  if (answered) return; answered = true;
  const w = BYID[cur.id], ms = performance.now() - shownAt;
  const r = record(w.id, res, cur.mode, ms, info && info.given !== undefined ? info.given : '');
  sessionDone++; if (r.score) sessionRight++;
  if (cur.retry < 1) {
    if (res.word === false || (cur.mode === 3 && res.art === false)) queue.splice(Math.min(3, queue.length), 0, {id: cur.id, mode: retryMode(w, cur.mode), retry: cur.retry + 1});
    else if (res.art === false && S.modes.art) queue.splice(Math.min(4, queue.length), 0, {id: cur.id, mode: 3, retry: cur.retry + 1});
  }
  showFeedback(r.kind, info || {}, w);
}
function showFeedback(kind, info, w) {
  const s = state[w.id];
  const head = {ok: 'Correct', bad: 'Not quite', art: cur.mode === 3 ? 'Wrong article' : 'Right word, wrong article'}[kind];
  const artNote = kind === 'art' && cur.mode !== 3 ? (S.articles === 'part' ? 'Articles count as part of the answer, so this counts as wrong.' : 'The word counts as known. The article will come back for practice.') : '';
  const shown = info.given && info.given.includes('|') ? info.given.replace('|', ' · ') : info.given;
  const line = `<b class="big" lang="de">${esc(deFull(w))}</b>${w.pl ? `<span class="muted">Plural: die ${esc(w.pl)}</span><br>` : ''}<span>${esc(w.en)}</span>`;
  const card = document.querySelector('#cardArea .card'); if (card) { card.classList.remove('res-ok', 'res-bad', 'res-art'); card.classList.add('res-' + kind); }
  $('#fb').innerHTML = `<div class="fb ${kind}" role="status">
    <div style="margin-bottom:6px;font-weight:700">${head}${shown ? ` <span class="muted" style="font-weight:400">· you answered “${esc(shown)}”</span>` : ''}</div>
    ${info.note || artNote ? `<p class="small">${esc([info.note, artNote].filter(Boolean).join(' '))}</p>` : ''}${line}
    <div class="row" style="margin-top:12px">${speakBtn(deFull(w))}<button id="next" class="accent">Next (Enter)</button>
    <button class="ghost" id="flipres">${kind === 'ok' ? 'Count as wrong' : 'I was right'}</button></div>
    ${kind !== 'bad' ? examplesHTML(w) : ''}
    <p class="small muted" style="margin:8px 0 0">Seen ${s[0]}× · correct ${s[1]}× · streak ${s[3]}${hasArt(w) && s[11] ? ` · article right ${s[12]} of ${s[11]}` : ''}${isMastered(s, w.id) ? ' · mastered' : wordMastered(s) && artTested(w) && S.articles === 'separate' ? ' · word mastered, article not yet' : ''}</p></div>`;
  const ans = $('#ans'); if (ans) ans.querySelectorAll('button,input').forEach(e => e.disabled = true);
  $('#next').focus();
  sessInfo();
  if (S.autoSpeak && cur.mode !== 1) speak(deFull(w));
  $('#flipres').onclick = () => { const toOk = kind !== 'ok'; fixLast(toOk); toast(toOk ? 'Changed to correct.' : 'Changed to wrong.'); showFeedback(toOk ? 'ok' : 'bad', {...info, note: ''}, w); };
}
function fixLast(ok) {
  // restore the word's state from before the answer and replay it with the corrected result
  const last = dayLog[dayLog.length - 1]; if (!last || !fixLast.prev && !state[last[1]]) return;
  const id = last[1], w = BYID[id];
  const wasOk = !!last[3];
  if (fixLast.prev) state[id] = fixLast.prev.slice(); else { delete state[id]; summary.newCount = Math.max(0, (summary.newCount || 1) - 1); }
  dayLog.pop(); const pi = pending.findIndex(a => a[0] === last[0] && a[1] === id); const inQueue = pi >= 0; if (inQueue) pending.splice(pi, 1);
  const prevSaved = fixLast.prev;
  const res = ok ? {word: last[2] === 3 ? null : true, art: last[8] === '' ? null : true} : {word: last[2] === 3 ? null : false, art: last[8] === '' ? null : last[2] === 3 ? false : !!last[8]};
  const shownAtSave = shownAt; shownAt = performance.now() - last[4];
  const r = record(id, res, last[2], last[4], inQueue ? last[5] : '(override)');
  fixLast.prev = prevSaved; shownAt = shownAtSave;
  if (!inQueue) { const n = dayLog[dayLog.length - 1]; n[0] = last[0] + 1; }
  if (r.score && !wasOk) { sessionRight++; queue = queue.filter(q => !(q.id === id && q.retry)); }
  if (!r.score && wasOk) sessionRight--;
}
document.addEventListener('submit', e => {
  if (e.target.id !== 'af') return; e.preventDefault();
  const v = $('#inp').value.trim(); if (!v) return;
  const w = BYID[cur.id];
  if (cur.mode === 1) { const r = checkEn(v, w); finish({word: r.ok, art: null}, {given: v, note: r.note}); }
  else { const r = checkDe(v, w); finish({word: r.word, art: r.art}, {given: v, note: r.note}); }
});
document.addEventListener('click', e => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.speak !== undefined) return speak(b.dataset.speak);
  if (b.dataset.ch) { const i = $('#inp'); if (i) { const p = i.selectionStart ?? i.value.length; i.value = i.value.slice(0, p) + b.dataset.ch + i.value.slice(i.selectionEnd ?? p); i.focus(); i.setSelectionRange(p + 1, p + 1); } return; }
  if (b.dataset.art) { const w = BYID[cur.id]; b.classList.add(b.dataset.art === w.art ? 'right' : 'artwrong'); return finish({word: null, art: b.dataset.art === w.art}, {given: b.dataset.art}); }
  if (b.dataset.pickart) return pickArt(b.dataset.pickart);
  if (b.dataset.mc !== undefined) return answerMC(+b.dataset.mc);
  if (b.id === 'dunno') return finish({word: false, art: null}, {given: '(no answer)'});
  if (b.id === 'reveal') { const w = BYID[cur.id]; $('#ans').innerHTML = `<div class="fb"><b class="big" lang="${cur.mode === 2 ? 'de' : 'en'}">${esc(cur.mode === 2 ? deFull(w) : w.en)}</b></div><div class="row" style="margin-top:12px"><button id="knew" class="accent">I knew it</button><button class="ghost" id="didnt">I didn’t</button></div>`; $('#knew').focus(); if (cur.mode === 2) speak(deFull(w)); return; }
  if (b.id === 'knew') { $('#ans').innerHTML = ''; return finish({word: true, art: null}, {given: '(self: knew)'}); }
  if (b.id === 'didnt') { $('#ans').innerHTML = ''; return finish({word: false, art: null}, {given: '(self: did not know)'}); }
  if (b.id === 'hintBtn') return showHint();
  if (b.id === 'next') { cur = null; return nextCard(); }
});
document.addEventListener('keydown', e => {
  if (view !== 'practice' || !cur) return;
  if (e.key === 'Enter' && answered && document.activeElement?.id !== 'flipres') { e.preventDefault(); cur = null; nextCard(); return; }
  if (!answered && (cur.mode === 4 || cur.mode === 5) && ['1', '2', '3', '4'].includes(e.key) && cur.opts && cur.opts[+e.key - 1] !== undefined) { answerMC(+e.key - 1); return; }
  if (!answered && cur.mode === 3 && ['1', '2', '3'].includes(e.key)) { const b = document.querySelector(`[data-art="${['der', 'die', 'das'][+e.key - 1]}"]`); if (b) b.click(); }
});

/* ---------- PROGRESS ---------- */
let progUnsub = null, progPid = null, progDays = [], progState = {}, progToday = null;
async function renderProgress() {
  progPid = progPid || uid;
  const opts = players.map(p => `<option value="${esc(p.id)}" ${p.id === progPid ? 'selected' : ''}>${esc(nameOf(p.id))}${p.id === uid ? ' (you)' : ''}</option>`).join('');
  $('#view').innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:14px"><h2 style="margin:0">Progress</h2><a class="btn" style="text-decoration:none;display:inline-flex;align-items:center" href="dashboard/">Open analysis dashboard</a>
    <div style="min-width:220px"><label for="pp">Show</label><select id="pp">${opts}</select></div></div>
    <div id="kp"></div>
    <div class="grid2" style="margin-top:18px">
      <div class="panel"><h3>Mastered words over time</h3><div class="fig" id="f1"><svg></svg></div><div class="legend"><span><i style="background:var(--ok)"></i>Mastered</span><span><i style="background:var(--brick)"></i>Target line</span></div></div>
      <div class="panel"><h3>Leaderboard</h3><div id="lb"></div><p class="small muted" style="margin:10px 0 0">Points: 1 per correct answer, 10 per mastered word.</p></div>
    </div>
    <div class="panel" style="margin-top:18px"><h3>Last 30 days: answers and accuracy</h3><div class="fig" id="f2"><svg></svg></div><div class="legend"><span><i style="background:var(--ink);height:8px"></i>Answers per day</span><span><i style="background:var(--brick)"></i>Accuracy %</span></div></div>
    <div class="grid2" style="margin-top:18px">
      <div class="panel"><h3>Mastery by category</h3><div class="bars" id="cats"></div></div>
      <div class="panel"><h3>Hardest words</h3><div id="hard"></div></div>
    </div>
    <div class="panel" style="margin-top:18px"><h3>Latest answers (refreshes every 30 seconds)</h3><div id="live" class="scroll"></div></div>`;
  $('#pp').onchange = e => { progPid = e.target.value; loadProgress(); };
  loadProgress();
}
async function loadProgress() {
  if (progUnsub) { progUnsub(); progUnsub = null; }
  const pid = progPid;
  progState = pid === uid ? state : {}; progToday = null;
  if (pid !== uid) progDays = [];
  drawProgress();
  const pull = async () => {
    try {
      const r = await api('history', {player_id: pid, withState: pid !== uid});
      if (pid !== progPid) return;
      progDays = r.days.map(d => ({n: keyNum(d[0]), a: null, cnt: d[1], ok: d[2], m: d[3]}));
      if (pid !== uid) { progState = r.state || {}; progToday = {a: r.recent.slice().reverse(), m: (players.find(p => p.id === pid)?.summary || {}).mastered || 0}; }
      const pl = await api('players'); setPlayers(pl.players);
    } catch (e) { if (e.auth) return signOut('Please sign in again.'); }
    drawProgress();
  };
  pull();
  const t = setInterval(pull, 30000); progUnsub = () => clearInterval(t);
}
function drawProgress() {
  if (view !== 'progress' || !$('#kp')) return;
  const t = dayNum(), pid = progPid;
  const days = progDays.filter(d => d.n !== t).map(d => ({...d}));
  const srvToday = progDays.find(d => d.n === t);
  const today = pid === uid ? {a: dayLog, m: masteredCount()} : (progToday || {a: [], m: 0});
  days.push(pid === uid ? {n: t, a: dayLog, cnt: Math.max(dayLog.length, srvToday ? srvToday.cnt : 0), ok: dayLog.length >= (srvToday ? srvToday.cnt : 0) ? dayLog.filter(a => a[3]).length : srvToday.ok, m: today.m} : {n: t, a: today.a, cnt: srvToday ? srvToday.cnt : 0, ok: srvToday ? srvToday.ok : 0, m: srvToday ? srvToday.m : today.m});
  days.sort((a, b) => a.n - b.n);
  const p = players.find(x => x.id === pid) || {}; const ps = (pid === uid ? {settings: S} : p).settings || DEF;
  const mastered = pid === uid ? masteredCount() : (p.summary || {}).mastered || 0;
  const wkD = days.filter(d => d.n > t - 7); const wk = {length: wkD.reduce((x, d) => x + (d.cnt || 0), 0)}; const wkOk = wkD.reduce((x, d) => x + (d.ok || 0), 0);
  const sm = pid === uid ? meDoc().summary : p.summary || {};
  $('#kp').innerHTML = `<div class="kpis"><div><b>${mastered} / ${ps.goal}</b><span>words mastered</span></div><div><b>${sm.seen || 0}</b><span>words seen</span></div><div><b>${wk.length ? pct(wkOk, wk.length) + '%' : '–'}</b><span>accuracy, last 7 days (${wk.length} answers)</span></div><div><b>${sm.streak || 0} day${sm.streak === 1 ? '' : 's'}</b><span>practice streak</span></div><div><b>${sm.points || 0}</b><span>points</span></div></div>`;
  // leaderboard
  const rows = players.map(x => ({id: x.id, ...(x.id === uid ? meDoc().summary : x.summary || {})})).sort((a, b) => (b.points || 0) - (a.points || 0));
  $('#lb').innerHTML = `<table class="stack"><thead><tr><th>Name</th><th class="n">Points</th><th class="n">Mastered</th><th class="n">Streak</th><th>Last active</th></tr></thead><tbody>${rows.map((r, i) => `<tr><td>${i === 0 && rows.length > 1 ? '🏆 ' : ''}${esc(nameOf(r.id))}</td><td class="n">${r.points || 0}</td><td class="n">${r.mastered || 0}</td><td class="n">${r.lastActive >= t - 1 ? r.streak || 0 : 0}</td><td>${r.lastActive ? (r.lastActive === t ? 'today' : fmtDay(r.lastActive)) : '–'}</td></tr>`).join('')}</tbody></table>`;
  // categories + hardest
  const st = progState; const byCat = {};
  const pAreas = (normSettings(ps).areas); WORDS.forEach(w => { if (!pAreas.includes(w.d) && !st[w.id]) return; const c = byCat[w.cat] ||= {n: 0, m: 0, seen: 0}; c.n++; if (st[w.id]) c.seen++; if (isMasteredFor(st[w.id], ps)) c.m++; });
  $('#cats').innerHTML = Object.entries(byCat).sort((a, b) => b[1].seen - a[1].seen).slice(0, 14).map(([c, v]) => `<div class="b"><span>${esc(c)}</span><div class="meter ok"><i style="width:${pct(v.m, v.n)}%"></i></div><span>${v.m} / ${v.n}</span></div>`).join('') || '<p class="muted">No answers yet.</p>';
  const hard = Object.entries(st).filter(([id, s]) => BYID[id] && s[2] > 0).sort((a, b) => (b[1][2] - b[1][1] * 0.5) - (a[1][2] - a[1][1] * 0.5)).slice(0, 10);
  $('#hard').innerHTML = hard.length ? `<table class="stack"><thead><tr><th>Word</th><th>Meaning</th><th class="n">Wrong</th><th class="n">Right</th></tr></thead><tbody>${hard.map(([id, s]) => `<tr><td lang="de">${esc(deFull(BYID[id]))}</td><td>${esc(BYID[id].en)}</td><td class="n">${s[2]}</td><td class="n">${s[1]}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No mistakes recorded yet.</p>';
  const live = (today.a || []).slice(-15).reverse();
  $('#live').innerHTML = live.length ? `<table class="stack"><thead><tr><th>Time</th><th>Word</th><th>Mode</th><th>Result</th><th class="n">Seconds</th></tr></thead><tbody>${live.map(a => `<tr><td>${new Date(a[0]).toLocaleTimeString('en-GB', {hour: '2-digit', minute: '2-digit', second: '2-digit'})}</td><td lang="de">${esc(BYID[a[1]] ? deFull(BYID[a[1]]) : a[1])}</td><td>${MODES[a[2]] || ''}</td><td>${a[3] ? '<span class="chip ok">correct</span>' : '<span class="chip bad">wrong</span>'}</td><td class="n">${(a[4] / 1000).toFixed(1)}</td></tr>`).join('')}</tbody></table>` : '<p class="muted">No answers yet today.</p>';
  chart1(days, ps, mastered); chart2(days);
}
function isMasteredFor(s, ps) { return !!s && (ps.inARow ? s[3] >= ps.masteryCount && s[7] >= ps.minDays : s[1] >= ps.masteryCount && s[9] >= ps.minDays); }
const charts = {};
function onSize(id, fn) { const el = $('#' + id); if (!el) return; charts[id]?.disconnect(); charts[id] = new ResizeObserver(fn); charts[id].observe(el); fn(); }
function chart1(days, ps, mastered) {
  onSize('f1', () => {
    const box = $('#f1'); if (!box) return; const sv = box.querySelector('svg'); const W = box.clientWidth, H = box.clientHeight; if (!W) return;
    const t = dayNum(), start = days.length ? Math.min(days[0].n, t) : t, end = Math.max(keyNum(ps.goalDate), t + 1);
    const pts = days.map(d => [d.n, d.m]); if (pts.length) pts[pts.length - 1][1] = mastered;
    const yMax = Math.max(ps.goal, ...pts.map(p => p[1]), 10);
    const L = 40, R = 12, T = 12, B = 26;
    const X = n => L + (n - start) / (end - start) * (W - L - R), Y = v => H - B - v / yMax * (H - T - B);
    const ticks = [0, Math.round(yMax / 2), yMax];
    let g = ticks.map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--rule)"/><text x="${L - 6}" y="${Y(v) + 4}" text-anchor="end" font-size="12" fill="var(--soft)">${v}</text>`).join('');
    g += `<line x1="${X(start)}" y1="${Y(0)}" x2="${X(keyNum(ps.goalDate))}" y2="${Y(ps.goal)}" stroke="var(--brick)" stroke-width="2" stroke-dasharray="5 4"/>`;
    if (pts.length) g += `<polyline fill="none" stroke="var(--ok)" stroke-width="3" points="${pts.map(p => X(p[0]) + ',' + Y(p[1])).join(' ')}"/><circle cx="${X(pts[pts.length - 1][0])}" cy="${Y(pts[pts.length - 1][1])}" r="4" fill="var(--ok)"/>`;
    g += `<text x="${L}" y="${H - 6}" font-size="12" fill="var(--soft)">${fmtDay(start)}</text><text x="${W - R}" y="${H - 6}" font-size="12" fill="var(--soft)" text-anchor="end">${W < 360 ? '' : 'Target '}${fmtDay(keyNum(ps.goalDate))}</text>`;
    sv.setAttribute('viewBox', `0 0 ${W} ${H}`); sv.innerHTML = g;
  });
}
function chart2(days) {
  onSize('f2', () => {
    const box = $('#f2'); if (!box) return; const sv = box.querySelector('svg'); const W = box.clientWidth, H = box.clientHeight; if (!W) return;
    const t = dayNum(), map = {}; days.forEach(d => map[d.n] = d);
    const xs = Array.from({length: 30}, (_, i) => t - 29 + i);
    const cnt = xs.map(n => (map[n] || {}).cnt || 0), acc = xs.map(n => { const d = map[n]; return d && d.cnt ? pct(d.ok || 0, d.cnt) : null; });
    const mx = Math.max(10, ...cnt), L = 36, R = 36, T = 10, B = 24, bw = (W - L - R) / 30;
    const Y = v => H - B - v / mx * (H - T - B), Ya = v => H - B - v / 100 * (H - T - B);
    let g = `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="var(--rule)"/><text x="${L - 6}" y="${Y(mx) + 4}" text-anchor="end" font-size="12" fill="var(--soft)">${mx}</text><text x="${W - R + 6}" y="${Ya(100) + 4}" font-size="12" fill="var(--brick)">100%</text>`;
    g += cnt.map((c, i) => c ? `<rect x="${L + i * bw + 2}" y="${Y(c)}" width="${Math.max(1, bw - 4)}" height="${H - B - Y(c)}" fill="var(--ink)" opacity=".8"><title>${fmtDay(xs[i])}: ${c} answers</title></rect>` : '').join('');
    const ap = acc.map((a, i) => a === null ? null : [L + i * bw + bw / 2, Ya(a)]).filter(Boolean);
    if (ap.length) g += `<polyline fill="none" stroke="var(--brick)" stroke-width="2.5" points="${ap.join(' ')}"/>` + ap.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="3" fill="var(--brick)"/>`).join('');
    g += `<text x="${L}" y="${H - 6}" font-size="12" fill="var(--soft)">${fmtDay(xs[0])}</text><text x="${W - R}" y="${H - 6}" text-anchor="end" font-size="12" fill="var(--soft)">today</text>`;
    sv.setAttribute('viewBox', `0 0 ${W} ${H}`); sv.innerHTML = g;
  });
}

/* ---------- WORDS ---------- */
let wq = {q: '', d: '', cat: '', st: '', n: 100}, editing = null;
function renderWords() {
  const cats = [...new Set(WORDS.filter(w => !wq.d || w.d === wq.d).map(w => w.cat))].sort();
  $('#view').innerHTML = `<div class="row" style="justify-content:space-between;margin-bottom:12px"><h2 style="margin:0">Words <span class="muted" style="font-size:18px;font-weight:400">${WORDS.length.toLocaleString('en-GB')} in the list</span></h2>
    <div class="row">${isAdmin ? '<button class="ghost" id="addW">Add a word</button><button class="ghost" id="imp">Import Excel/CSV</button>' : ''}${isAdmin && sheetUrl ? `<a class="btn" style="text-decoration:none;display:inline-flex;align-items:center" href="${esc(sheetUrl)}" target="_blank" rel="noopener">Open Google Sheet</a>` : ''}<input type="file" id="impf" accept=".csv,.xlsx,.xls" class="hidden"></div></div>
    <div id="wform"></div>
    <div class="panel" style="margin-bottom:14px"><div class="form">
      <div><label for="wq">Search</label><input id="wq" value="${esc(wq.q)}" placeholder="German or English"></div>
      <div><label for="wd">Area</label><select id="wd"><option value="">All</option>${AREAS.map(([c, l]) => `<option value="${esc(c)}" ${wq.d === c ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
      <div><label for="wc">Category</label><select id="wc"><option value="">All</option>${cats.map(c => `<option ${c === wq.cat ? 'selected' : ''}>${esc(c)}</option>`).join('')}</select></div>
      <div><label for="ws">My status</label><select id="ws">${[['', 'All'], ['new', 'Not seen yet'], ['learning', 'Learning'], ['mastered', 'Mastered'], ['hard', 'Got wrong at least once'], ['article', 'Article not solid yet']].map(([v, l]) => `<option value="${v}" ${v === wq.st ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    </div></div>
    <div class="panel"><div id="wlist"></div></div>`;
  $('#wq').oninput = e => { wq.q = e.target.value; wq.n = 100; drawWordList(); };
  $('#wd').onchange = e => { wq.d = e.target.value; wq.cat = ''; wq.n = 100; renderWords(); };
  $('#wc').onchange = e => { wq.cat = e.target.value; wq.n = 100; drawWordList(); };
  $('#ws').onchange = e => { wq.st = e.target.value; wq.n = 100; drawWordList(); };
  if (isAdmin) { $('#addW').onclick = () => { editing = null; drawForm({}); }; $('#imp').onclick = () => $('#impf').click(); }
  $('#impf').onchange = e => importFile(e.target.files[0]);
  drawWordList();
}
function drawWordList() {
  const q = deNorm(wq.q), qe = wq.q.toLowerCase().trim();
  const list = WORDS.filter(w => (!wq.d || w.d === wq.d) && (!wq.cat || w.cat === wq.cat) && (!q || deNorm(w.de).includes(q) || w.en.toLowerCase().includes(qe)) && (() => {
    const s = state[w.id];
    return !wq.st || (wq.st === 'new' && !s) || (wq.st === 'mastered' && isMastered(s, w.id)) || (wq.st === 'learning' && s && !isMastered(s, w.id)) || (wq.st === 'article' && s && hasArt(w) && (s[11] || 0) > 0 && !artSolid(s)) || (wq.st === 'hard' && s && s[2] > 0);
  })());
  const shown = list.slice(0, wq.n);
  $('#wlist').innerHTML = `<p class="small muted">${list.length.toLocaleString('en-GB')} words match.</p><div class="scroll"><table class="stack"><thead><tr><th>German</th><th>Plural</th><th>English</th><th>Category</th><th class="n">Seen</th><th class="n">Correct</th><th>Status</th><th></th></tr></thead><tbody>${shown.map(w => {
    const s = state[w.id];
    return `<tr><td lang="de"><b>${esc(deFull(w))}</b></td><td lang="de">${w.pl ? 'die ' + esc(w.pl) : ''}</td><td>${esc(w.en)}</td><td>${esc(w.cat)}</td><td class="n">${s ? s[0] : 0}</td><td class="n">${s ? s[1] : 0}</td><td>${!s ? '<span class="chip">new</span>' : isMastered(s, w.id) ? '<span class="chip ok">mastered</span>' : `<span class="chip">streak ${s[3]}</span>`}</td><td class="row" style="gap:4px;flex-wrap:nowrap">${speakBtn(deFull(w), '')}${isAdmin ? `<button class="ghost" data-edit="${esc(w.id)}" aria-label="Edit ${esc(w.de)}">Edit</button>` : ''}</td></tr>`;
  }).join('')}</tbody></table></div>${list.length > wq.n ? `<div class="row" style="margin-top:12px"><button class="ghost" id="moreW">Show 100 more</button></div>` : ''}`;
  $('#wlist').querySelectorAll('[data-edit]').forEach(b => b.onclick = () => { editing = b.dataset.edit; drawForm(BYID[editing]); window.scrollTo({top: 0, behavior: 'smooth'}); });
  if ($('#moreW')) $('#moreW').onclick = () => { wq.n += 100; drawWordList(); };
}
function drawForm(w) {
  const cats = [...new Set(WORDS.map(x => x.cat))].sort();
  $('#wform').innerHTML = `<form class="panel" id="wf" style="margin-bottom:14px"><h3>${editing ? 'Edit word' : 'Add a word'}</h3><div class="form">
    <div><label for="f_de">German (without article)</label><input id="f_de" required value="${esc(w.de || '')}" lang="de"></div>
    <div><label for="f_pos">Type</label><select id="f_pos">${[['n', 'Noun'], ['v', 'Verb'], ['adj', 'Adjective'], ['adv', 'Adverb'], ['phr', 'Phrase'], ['prep', 'Preposition'], ['conj', 'Conjunction'], ['pron', 'Pronoun'], ['num', 'Number']].map(([v, l]) => `<option value="${v}" ${w.pos === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div><label for="f_art">Article (nouns)</label><select id="f_art"><option value="">–</option>${['der', 'die', 'das'].map(a => `<option ${w.art === a ? 'selected' : ''}>${a}</option>`).join('')}</select></div>
    <div><label for="f_pl">Plural (nouns)</label><input id="f_pl" value="${esc(w.pl || '')}" lang="de"></div>
    <div><label for="f_en">English</label><input id="f_en" required value="${esc(w.en || '')}"></div>
    <div><label for="f_cat">Category</label><input id="f_cat" list="catlist" value="${esc(w.cat || '')}"><datalist id="catlist">${cats.map(c => `<option value="${esc(c)}">`).join('')}</datalist></div>
    <div><label for="f_d">Area</label><select id="f_d" ${editing ? 'disabled' : ''}>${AREAS.map(([c, l]) => `<option value="${esc(c)}" ${(w.d || wq.d) === c ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select>${editing ? '<span class="small muted">To move a word to another area, cut and paste its row between tabs in the Sheet.</span>' : ''}</div>
  </div><div class="row" style="margin-top:14px"><button type="submit">Save</button><button type="button" class="ghost" id="fcancel">Cancel</button>${editing ? '<button type="button" class="ghost" id="fhide">Remove from list</button>' : ''}</div>
  <p class="small muted" style="margin:10px 0 0">Changes go straight into the Words tab of the Google Sheet, for both players.</p></form>`;
  $('#fcancel').onclick = () => { $('#wform').innerHTML = ''; };
  if ($('#fhide')) $('#fhide').onclick = async () => { try { await api('editWord', {id: editing, hide: true}); await reloadWords(); $('#wform').innerHTML = ''; toast('Removed from the list.'); } catch (e) { toast('Could not save: ' + e.message); } };
  $('#wf').onsubmit = async e => {
    e.preventDefault();
    const v = {de: $('#f_de').value.trim(), pos: $('#f_pos').value, art: $('#f_pos').value === 'n' ? $('#f_art').value : '', pl: $('#f_pl').value.trim(), en: $('#f_en').value.trim(), cat: $('#f_cat').value.trim() || 'My words', d: $('#f_d').value};
    if (!v.de || !v.en) return;
    if (v.pos === 'n' && !v.art) { toast('Pick der, die or das for a noun.'); return; }
    try {
      if (editing) await api('editWord', {id: editing, word: v});
      else { if (WORDS.some(x => x.de === v.de && x.d === v.d)) { toast('That word is already in the list.'); return; } await api('addWords', {words: [v]}); }
      await reloadWords(); $('#wform').innerHTML = ''; toast(editing ? 'Saved to the Google Sheet.' : 'Added. It will come up as a new word.');
    } catch (e) { toast('Could not save: ' + e.message); }
  };
}
async function reloadWords() {
  const r = await api('words'); setWords(r.words, r.areas); sheetUrl = r.sheetUrl || sheetUrl; ls.setJ('wst-words2', {words: r.words, areas: r.areas});
  if (view === 'words') drawWordList();
}
async function loadXLSX() {
  if (XLSXlib) return XLSXlib;
  await new Promise((res, rej) => { const s = document.createElement('script'); s.src = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js'; s.onload = res; s.onerror = rej; document.head.appendChild(s); });
  return XLSXlib = window.XLSX;
}
async function importFile(f) {
  if (!f) return;
  try {
    const X = await loadXLSX();
    const wb = X.read(await f.arrayBuffer());
    const sheet = ['Add words', 'Words'].find(n => wb.SheetNames.includes(n)) || wb.SheetNames[0];
    const rows = X.utils.sheet_to_json(wb.Sheets[sheet], {defval: ''});
    const POSMAP = {noun: 'n', verb: 'v', adjective: 'adj', adverb: 'adv', phrase: 'phr', preposition: 'prep', conjunction: 'conj', pronoun: 'pron', number: 'num'};
    const key = (r, ...k) => { for (const x of Object.keys(r)) if (k.includes(x.toLowerCase().trim())) return String(r[x]).trim(); return ''; };
    const items = [];
    let skipped = 0;
    rows.forEach((r, i) => {
      let de = key(r, 'de', 'german', 'deutsch', 'wort'); const en = key(r, 'en', 'english', 'englisch', 'meaning');
      let art = key(r, 'article', 'artikel', 'art').toLowerCase();
      const m = de.match(/^(der|die|das)\s+(.+)$/i); if (m) { art = m[1].toLowerCase(); de = m[2]; }
      if (!de || !en) { skipped++; return; }
      const rawPos = key(r, 'pos', 'type', 'wortart').toLowerCase(); const pos = POSMAP[rawPos] || rawPos || (art ? 'n' : 'phr');
      const dRaw = key(r, 'area', 'domain', 'bereich').toLowerCase(); const hit = AREAS.find(([c, l]) => c === dRaw || l.toLowerCase() === dRaw || l.toLowerCase().replace(/^\d+\s*/, '') === dRaw) || (/elek/.test(dRaw) && AREAS.find(a => a[0] === 'elektro'));
      const d = hit ? hit[0] : (wq.d || 'everyday');
      items.push({de, en, pos, art: ['der', 'die', 'das'].includes(art) ? art : '', pl: key(r, 'plural'), cat: key(r, 'category', 'kategorie') || 'Imported', d});
    });
    const res = await api('addWords', {words: items});
    await reloadWords();
    const sk = skipped + items.length - res.added;
    toast(`Imported ${res.added} word${res.added === 1 ? '' : 's'}${sk ? `, skipped ${sk} (duplicates or missing columns)` : ''}.`);
  } catch (e) { toast('Could not read that file. Use columns: German, English, Article, Plural, Category, Domain.'); }
}
/* ---------- SETTINGS ---------- */
function renderSettings() {
  const devVoices = ('speechSynthesis' in window) ? speechSynthesis.getVoices().filter(v => /^de/i.test(v.lang)) : [];
  const vopts = [].concat(devVoices.map(v => [`device:${v.name}`, `Device: ${v.name}`]));
  if (!vopts.length) vopts.push(['device:', 'Device default']);
  const ck = (id, val, lbl) => `<div class="check"><input type="checkbox" id="${id}" ${val ? 'checked' : ''}><label for="${id}">${lbl}</label></div>`;
  $('#view').innerHTML = `<h2>Settings</h2><p class="muted">These are yours only, saved to the Google Sheet. Each player has their own.</p>
  <form id="sf" class="stack-gap">
    <div class="panel"><h3>You</h3><div class="form">
      <div><label for="s_nick">Display name (sign-in name: ${esc(names[uid] || '')})</label><input id="s_nick" value="${esc(S.nick)}" placeholder="${esc(names[uid] || '')}"></div>
      <div style="grid-column:1/-1"><label>Focus areas (pick one or more)</label><div class="areas">${AREAS.map(([c, l]) => `<label class="check" style="margin:0"><input type="checkbox" name="area" value="${esc(c)}" ${S.areas.includes(c) ? 'checked' : ''}> ${esc(l)} <span class="small muted">(${WORDS.filter(w => w.d === c).length})</span></label>`).join('')}</div></div>
      <div><label for="s_mix">Words from the other area: <b id="mixv">${otherPct()}%</b></label><input type="range" id="s_mix" min="0" max="50" step="5" value="${otherPct()}" style="padding:0"><span class="small muted">0% = only your focus, also in reviews</span></div>
    </div></div>
    <div class="panel"><h3>Mastery</h3><div class="form">
      <div><label for="s_mc">Correct answers to master a word</label><input type="number" id="s_mc" min="1" max="20" value="${S.masteryCount}"></div>
      <div><label for="s_md">Spread over at least … days</label><input type="number" id="s_md" min="1" max="10" value="${S.minDays}"></div>
      ${ck('s_row', S.inARow, 'Must be in a row (a wrong answer resets the count)')}
    </div><p class="small muted" style="margin:10px 0 0">Changing these re-scores every word straight away. Your answer history stays the same.</p></div>
    <div class="panel"><h3>Sessions</h3><div class="form">
      <div><label for="s_ss">Cards per session</label><input type="number" id="s_ss" min="5" max="100" value="${S.session}"></div>
      <div><label for="s_np">New words per day</label><input type="number" id="s_np" min="0" max="100" value="${S.newPerDay}"></div>
      <div><label for="s_ans">Answer style</label><select id="s_ans"><option value="typed" ${S.answer === 'typed' ? 'selected' : ''}>Type the answer</option><option value="self" ${S.answer === 'self' ? 'selected' : ''}>Show answer, then mark yourself</option></select></div>
      <div><label for="s_no">New words come</label><select id="s_no">${[['mixed', 'Mixed: random among the next most common'], ['order', 'Strictly in frequency order'], ['random', 'Completely random']].map(([v, l]) => `<option value="${v}" ${S.newOrder === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
      ${ck('s_sh', S.shuffle, 'Shuffle the cards in each session')}
      ${ck('s_ex', S.examples, 'Offer an example sentence before answering (beta)')}
      <div><label for="s_art">Articles (der / die / das)</label><select id="s_art">${[['separate', 'Scored separately (recommended)'], ['part', 'Part of the answer: wrong article = wrong'], ['off', 'Not tested']].map(([v, l]) => `<option value="${v}" ${S.articles === v ? 'selected' : ''}>${l}</option>`).join('')}</select><span class="small muted">Scored separately: a right word with a wrong article counts as known; the article gets its own practice. A noun is mastered once its article was also right ${ART_SOLID} times in a row.</span></div>
      <div style="grid-column:1/-1"><label>Question types</label></div>
      ${ck('s_m1', S.modes.de2en, 'Type: German → English')}${ck('s_m2', S.modes.en2de, 'Type: English → German (with article)')}${ck('s_m4', S.modes.mc1, 'Multiple choice: German → English')}${ck('s_m5', S.modes.mc2, 'Multiple choice: English → German')}${ck('s_m3', S.modes.art, 'der / die / das drill (articles only)')}${ck('s_ty', S.typos, 'Accept one-letter typos')}
    </div></div>
    <div class="panel"><h3>Pronunciation</h3><div class="form">
      <div><label for="s_v">Voice</label><select id="s_v">${vopts.map(([v, l]) => `<option value="${esc(v)}" ${v === S.voice ? 'selected' : ''}>${esc(l)}</option>`).join('')}</select></div>
      <div><label for="s_r">Speed: <b id="rv">${S.rate}</b></label><input type="range" id="s_r" min="0.7" max="1.3" step="0.05" value="${S.rate}" style="padding:0"></div>
      ${ck('s_as', S.autoSpeak, 'Read German words aloud automatically')}
      <div><label>&nbsp;</label><button type="button" class="ghost" id="vtest">Test: der Wirkungsgrad</button></div>
    </div><p class="small muted" style="margin:10px 0 0">Uses your device’s German voice. Best free voices: Microsoft “Katja/Conrad Online (Natural)” in Edge, “Google Deutsch” in Chrome, “Anna (Enhanced)” on iPhone/Mac.</p></div>
    <div class="panel"><h3>Goal</h3><div class="form">
      <div><label for="s_g">Words to master</label><input type="number" id="s_g" min="10" max="5000" value="${S.goal}"></div>
      <div><label for="s_gd">By</label><input type="date" id="s_gd" value="${esc(S.goalDate)}"></div>
    </div></div>
    <div class="row"><button type="submit" class="accent">Save settings</button><button type="button" class="ghost" id="sreset">Reset to defaults</button><button type="button" class="ghost" id="sout">Sign out</button><button type="button" class="ghost" id="soutAll">Sign out on all devices</button></div>
  </form>`;
  $('#s_mix').oninput = e => $('#mixv').textContent = e.target.value + '%';

  $('#s_r').oninput = e => $('#rv').textContent = e.target.value;
  $('#vtest').onclick = () => { const old = S.voice, oldR = S.rate; S.voice = $('#s_v').value; S.rate = +$('#s_r').value; speak('der Wirkungsgrad'); S.voice = old; S.rate = oldR; };
  $('#sout').onclick = async () => { await flush(); signOut(pending.length ? `Signed out. ${pending.length} answers could not be synced and were kept on this device.` : 'Signed out.'); };
  $('#soutAll').onclick = async () => { await flush(); try { await api('logoutAll'); signOut('Signed out on all devices. Sign in again here.'); } catch (e) { toast('Could not reach the Sheet: ' + e.message); } };
  $('#sreset').onclick = () => { S = normSettings({nick: S.nick, areas: S.areas}); delete S.otherPct; renderSettings(); toast('Defaults restored. Press Save to keep them.'); };
  $('#sf').onsubmit = e => {
    e.preventDefault();
    const num = (id, lo, hi, d) => { const v = Math.round(+$('#' + id).value); return isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d; };
    const areas = [...document.querySelectorAll('input[name=area]:checked')].map(x => x.value);
    if (!areas.length) { toast('Pick at least one focus area.'); return; }
    S = {...S, nick: $('#s_nick').value.trim().slice(0, 40), areas, otherPct: +$('#s_mix').value, newOrder: $('#s_no').value, shuffle: $('#s_sh').checked, articles: $('#s_art').value, examples: $('#s_ex').checked,
      masteryCount: num('s_mc', 1, 20, 5), minDays: num('s_md', 1, 10, 2), inARow: $('#s_row').checked,
      session: num('s_ss', 5, 100, 20), newPerDay: num('s_np', 0, 100, 15), answer: $('#s_ans').value,
      modes: {de2en: $('#s_m1').checked, en2de: $('#s_m2').checked, art: $('#s_m3').checked, mc1: $('#s_m4').checked, mc2: $('#s_m5').checked}, typos: $('#s_ty').checked,
      voice: $('#s_v').value, rate: +$('#s_r').value, autoSpeak: $('#s_as').checked, goal: num('s_g', 10, 5000, 300), goalDate: $('#s_gd').value || DEF.goalDate};
    if (!Object.values(S.modes).some(Boolean)) S.modes.mc1 = true;
    queue = []; cur = null;
    markDirty(); flush(); updateWho(); toast('Settings saved.');
  };
}
if ('speechSynthesis' in window) speechSynthesis.onvoiceschanged = () => { if (view === 'settings' && !$('#sf')?.matches(':focus-within')) renderSettings(); };

/* ---------- routing, sign-in, boot ---------- */
const nameOf = id => (id === uid ? S.nick : (players.find(p => p.id === id)?.settings || {}).nick) || names[id] || 'Player';
function updateWho() { $('#who').innerHTML = uid ? `${esc(nameOf(uid))} · <span id="sync"></span>` : ''; setSync(); }
function route() {
  const h = (location.hash || '#practice').slice(1);
  view = ['practice', 'progress', 'words', 'settings'].includes(h) ? h : 'practice';
  document.querySelectorAll('#tabs a').forEach(a => a.classList.toggle('on', a.dataset.v === view));
  if (!uid) return;
  if (view !== 'progress' && progUnsub) { progUnsub(); progUnsub = null; }
  ({practice: renderPractice, progress: renderProgress, words: renderWords, settings: renderSettings})[view]();
}
window.addEventListener('hashchange', route);
function signOut(msg) {
  ls.del('wst-session'); token = null; uid = null; isAdmin = false; state = {}; dayLog = []; pending = []; players = [];
  S = {...DEF}; summary = {}; queue = []; cur = null;
  $('#tabs').classList.add('hidden'); updateWho(); showLogin(msg);
}
function showLogin(msg) {
  $('#tabs').classList.add('hidden');
  const needUrl = !(window.WST_CONFIG && window.WST_CONFIG.apiUrl);
  $('#view').innerHTML = `<div class="panel" style="max-width:520px">
    <h2>Sign in</h2>${msg ? `<p class="notice">${esc(msg)}</p>` : ''}
    <form id="lf" class="stack-gap">
      ${needUrl ? `<div><label for="l_url">Back-end address (Apps Script web app URL)</label><input id="l_url" value="${esc(ls.get('wst-api') || '')}" placeholder="https://script.google.com/macros/s/…/exec" required></div>` : ''}
      <div class="row" role="radiogroup" aria-label="Account"><label class="check" style="margin:0"><input type="radio" name="mode" value="old" checked> I already have a player</label><label class="check" style="margin:0"><input type="radio" name="mode" value="new"> New player</label></div>
      <div><label for="l_name">Name</label><input id="l_name" autocomplete="username" required maxlength="40"></div>
      <div id="invWrap" class="hidden"><label for="l_inv">Invite code (from the admin)</label><input id="l_inv" autocomplete="off" autocapitalize="characters" maxlength="12"></div>
      <div><label for="l_pin">PIN (4–8 digits)</label><input id="l_pin" type="password" inputmode="numeric" pattern="[0-9]{4,8}" autocomplete="current-password" required></div>
      <button type="submit" class="accent" id="lgo">Continue</button>
      <p class="small muted" style="margin:0">Your progress is saved to the Google Sheet, so you can sign in on any device. The PIN is stored only as a hash.</p>
    </form></div>`;
  document.querySelectorAll('input[name=mode]').forEach(r => r.onchange = () => $('#invWrap').classList.toggle('hidden', document.querySelector('input[name=mode]:checked').value !== 'new'));
  $('#lf').onsubmit = async e => {
    e.preventDefault();
    if (needUrl) ls.set('wst-api', $('#l_url').value.trim());
    const create = document.querySelector('input[name=mode]:checked').value === 'new';
    $('#lgo').disabled = true; $('#lgo').textContent = 'Connecting…';
    try {
      const r = await api('login', {name: $('#l_name').value.trim(), pin: $('#l_pin').value.trim(), create, invite: create ? $('#l_inv').value.trim() : ''});
      ls.setJ('wst-session', {token: r.token, uid: r.player_id, name: r.name, isAdmin: !!r.isAdmin});
      await start(r.token, r.player_id, r.name, r.created, r.isAdmin);
    } catch (err) {
      $('#lgo').disabled = false; $('#lgo').textContent = 'Continue';
      toast(err.message === 'Failed to fetch' ? 'Could not reach the back end. Check the address and your connection.' : err.message);
    }
  };
}
async function start(tk, pid, name, isNew, adm) {
  token = tk; uid = pid; names[uid] = name; isAdmin = !!adm;
  // instant start from this device's copy, then refresh from the Sheet
  const local = ls.getJ('wst-s-' + uid, null);
  pending = ls.getJ('wst-q-' + uid, []);
  if (local) { state = local.state || {}; S = normSettings(local.settings); summary = local.summary || {}; if (local.dayLogKey === dayKey(dayNum())) { dayLog = local.dayLog || []; dayLogKey = local.dayLogKey; } }
  if (!dayLogKey) dayLogKey = dayKey(dayNum());
  { const c = ls.getJ('wst-ex', null); if (c) { EX = c.examples || {}; EX_CREDIT = c.credit || ''; } }
  const cached = ls.getJ('wst-words2', null);
  if (cached) setWords(cached.words, cached.areas);
  $('#tabs').classList.remove('hidden'); updateWho();
  try {
    const [w, me] = await Promise.all([api('words'), api('load')]);
    setWords(w.words, w.areas); ls.setJ('wst-words2', {words: w.words, areas: w.areas}); sheetUrl = w.sheetUrl || '';
    const fresh = !local || (me.summary && me.summary.updated > (local.summary || {}).updated) || !pending.length;
    if (fresh && !pending.length) {
      state = me.state || {}; for (const k in state) state[k] = [...state[k]];
      S = normSettings(me.settings); summary = {...(me.summary || {})};
    }
    loadExamples().then(() => { if (view === 'practice' && cur && !answered) nextCard(true); });
    names[uid] = me.name; isAdmin = !!me.isAdmin; ls.setJ('wst-session', {token, uid, name: me.name, isAdmin}); setPlayers(me.players); online = true;
    saveLocal();
    if (pending.length) flush();
  } catch (e) {
    if (e.auth) return signOut('Please sign in again.');
    online = false;
    if (!WORDS.length) { $('#view').innerHTML = '<div class="notice">Could not reach the Google Sheet, and this device has no saved copy yet. Check your connection and reload.</div>'; return; }
    toast('Offline: answers are kept on this device and synced later.');
    if (!players.length) setPlayers([]);
  }
  if (isNew) { location.hash = '#settings'; toast('Welcome! Choose your focus areas first.'); }
  updateWho(); route();
}
async function boot() {
  if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('sw.js').catch(() => {});
  const sess = ls.getJ('wst-session', null);
  if (sess && sess.token && API_URL()) start(sess.token, sess.uid, sess.name, false, sess.isAdmin);
  else showLogin();
}
boot();
}
