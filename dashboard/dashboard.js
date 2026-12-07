{
/* ---------- helpers ---------- */
const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'}[c]));
const pct = (a, b) => b ? Math.round(a / b * 100) : 0;
const median = arr => { if (!arr.length) return 0; const s = [...arr].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };
const dayNum = ts => { const d = new Date(ts); return Math.round(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5); };
const fmtDay = n => new Date(n * 864e5).toLocaleDateString('en-GB', {day: 'numeric', month: 'short', timeZone: 'UTC'});
const ls = {getJ(k, d) { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }, setJ(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) {} }};
const deNorm = s => String(s).toLowerCase().normalize('NFC').replace(/ä/g, 'ae').replace(/ö/g, 'oe').replace(/ü/g, 'ue').replace(/ß/g, 'ss').replace(/[^a-z0-9 \-]/g, '').replace(/\s+/g, ' ').trim();
const enNorm = s => String(s).toLowerCase().replace(/\([^)]*\)/g, '').replace(/^(to|the|a|an) /, '').replace(/[^a-z0-9 \-']/g, '').replace(/\s+/g, ' ').trim();
function lev(a, b) {
  if (a === b) return 0; const m = a.length, n = b.length; if (!m || !n) return m || n;
  let p = Array.from({length: n + 1}, (_, j) => j);
  for (let i = 1; i <= m; i++) { const c = [i]; for (let j = 1; j <= n; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; }
  return p[n];
}
const MODES = {1: 'Typed: German → English', 2: 'Typed: English → German', 3: 'der / die / das', 4: 'Multiple choice: German → English', 5: 'Multiple choice: English → German'};
const POSN = {n: 'Nouns', v: 'Verbs', adj: 'Adjectives', adv: 'Adverbs', prep: 'Prepositions', conj: 'Conjunctions', pron: 'Pronouns', num: 'Numbers', phr: 'Phrases'};

/* ---------- data ---------- */
const API_URL = (window.WST_CONFIG && window.WST_CONFIG.apiUrl) || (() => { try { return localStorage.getItem('wst-api'); } catch (e) { return ''; } })();
const session = ls.getJ('wst-session', null);
async function api(action, body = {}) {
  const r = await fetch(API_URL, {method: 'POST', body: JSON.stringify({action, token: session && session.token, ...body})});
  const j = await r.json(); if (!j.ok) throw new Error(j.error || 'Request failed'); return j;
}
let WORDS = [], BYID = {}, AREAS = [], AREA_LABEL = {}, players = [], raw = [];
const byDe = new Map(), byEn = new Map();
function setWords(rows, areas) {
  AREAS = areas || []; AREA_LABEL = Object.fromEntries(AREAS.map(a => [a[0], a[1].replace(/^\s*\d+\s*/, '')]));
  WORDS = rows.map(r => ({id: r[0], d: r[1] === 'alltag' ? 'everyday' : r[1], cat: r[2], pos: r[3], art: r[4], de: r[5], pl: r[6], en: r[7]}));
  BYID = {}; byDe.clear(); byEn.clear();
  WORDS.forEach(w => {
    BYID[w.id] = w;
    byDe.set(deNorm(w.de), w); byDe.set(deNorm((w.art ? w.art + ' ' : '') + w.de), w);
    w.en.split(/[,;\/]| or /).map(enNorm).filter(Boolean).forEach(e => { if (!byEn.has(e)) byEn.set(e, w); });
  });
}
const deFull = w => (w.pos === 'n' && w.art ? w.art + ' ' : '') + w.de;

/* rows: [ts, id, mode, ok, ms, answer|null, session] → objects, with overrides applied */
function prepare(rows) {
  const out = [];
  rows.slice().sort((a, b) => a[0] - b[0]).forEach(r => {
    const o = {ts: r[0], id: r[1], mode: r[2], ok: !!r[3], ms: r[4], ans: r[5], ses: r[6] || 0, wo: r[7] ?? null, ao: r[8] ?? null, hint: r[9] || '', w: BYID[r[1]]};
    if (o.ans === '(override)') { for (let i = out.length - 1; i >= 0 && o.ts - out[i].ts < 15 * 60e3; i--) if (out[i].id === o.id) { out[i].ok = o.ok; if (o.wo !== null) out[i].wo = o.wo; if (o.ao !== null) out[i].ao = o.ao; out[i].overridden = true; break; } return; }
    if (o.w) out.push(o);
  });
  const seen = {}, pos = {};
  let lastSes = null, lastTs = 0, sesKey = 0;
  out.forEach(o => {
    o.n = seen[o.id] = (seen[o.id] || 0) + 1;               // nth exposure (1 = first time)
    const key = o.ses || (o.ts - lastTs > 30 * 60e3 ? ++sesKey : sesKey); // older rows: 30-minute gap starts a session
    if (key !== lastSes) { pos[key] = 0; lastSes = key; }
    o.sesKey = key; o.p = ++pos[key]; lastTs = o.ts;
    o.day = dayNum(o.ts); o.hour = new Date(o.ts).getHours();
  });
  return out;
}

/* ---------- article result of one answer: true / false / null (not tested) ---------- */
function artResult(o) {
  if (o.ao === 0 || o.ao === 1) return o.ao === 1;
  if (o.w.pos !== 'n' || !o.w.art) return null;
  if (o.mode === 3) return o.ok;
  if (o.ans && o.ans.includes('|')) return o.ans.split('|')[0] === o.w.art;
  if (o.mode === 2 && o.ans && !o.ans.startsWith('(')) { const m = deNorm(o.ans).match(/^(der|die|das) /); return m ? m[1] === o.w.art : false; }
  return null;
}
const isMistake = o => !o.ok || o.ao === 0;

/* ---------- error classification ---------- */
function classify(o) {
  if (!isMistake(o)) return null;
  const a = o.ans, w = o.w;
  if (o.wo === 1 && o.ao === 0) { const given = a && a.includes('|') ? a.split('|')[0] : (a && (deNorm(a).match(/^(der|die|das) /) || [])[1]); return {t: given ? 'Right word, wrong article' : 'Right word, article missing', art: given || '(none)'}; }
  if (a && a.includes('|')) {
    const [art, opt] = a.split('|'); const other = o.mode === 4 ? byEn.get(enNorm(opt)) : byDe.get(deNorm(opt));
    return {t: o.wo === 0 || opt !== (o.mode === 4 ? w.en : w.de) ? 'Picked a wrong option' : 'Wrong article', other, art};
  }
  if (a === null || a === undefined) return {t: 'Not recorded (older answers)'};
  if (!a || a === '(no answer)') return {t: 'Skipped (“I don’t know”)'};
  if (a.startsWith('(self')) return {t: 'Self-marked as not known'};
  if (o.mode === 3) return {t: 'Wrong article', art: a};
  if (o.mode === 4 || o.mode === 5) {
    const other = o.mode === 4 ? byEn.get(enNorm(a)) : byDe.get(deNorm(a));
    return {t: 'Picked a wrong option', other};
  }
  if (o.mode === 2) {
    const g = deNorm(a), m = g.match(/^(der|die|das) (.+)$/), art = m ? m[1] : '', word = m ? m[2] : g, target = deNorm(w.de);
    const d = lev(word, target);
    if (w.pos === 'n' && w.art && d <= 1) return {t: art ? 'Right word, wrong article' : 'Right word, article missing', art: art || '(none)'};
    if (d <= 2 || (target.length > 8 && d <= 3)) return {t: 'Spelling (close miss)'};
    const other = byDe.get(word) || byDe.get(g);
    if (other && other.id !== w.id) return {t: 'Gave a different German word', other};
    return {t: 'Did not know the word'};
  }
  if (o.mode === 1) {
    const g = enNorm(a), vars = w.en.split(/[,;\/]| or /).map(enNorm).filter(Boolean);
    if (vars.some(v => lev(g, v) <= 2)) return {t: 'Spelling (close miss)'};
    const other = byEn.get(g);
    if (other && other.id !== w.id) return {t: 'Gave the meaning of a different word', other};
    return {t: 'Did not know the meaning'};
  }
  return {t: 'Other'};
}

/* ---------- charts (drawn at real size) ---------- */
const obs = {};
function draw(id, fn) { const el = $('#' + id); if (!el) return; obs[id]?.disconnect(); obs[id] = new ResizeObserver(() => fn(el)); obs[id].observe(el); fn(el); }
function barChart(id, items, opts = {}) {
  draw(id, el => {
    const sv = el.querySelector('svg'), W = el.clientWidth, H = el.clientHeight; if (!W) return;
    const L = 34, R = 8, T = 10, B = 26, n = items.length || 1, bw = (W - L - R) / n;
    const Y = v => H - B - v / 100 * (H - T - B);
    let g = [0, 50, 100].map(v => `<line x1="${L}" x2="${W - R}" y1="${Y(v)}" y2="${Y(v)}" stroke="var(--rule)"/><text x="${L - 6}" y="${Y(v) + 4}" font-size="12" text-anchor="end" fill="var(--soft)">${v}%</text>`).join('');
    items.forEach((it, i) => {
      const x = L + i * bw, has = it.n > 0, h = has ? H - B - Y(it.acc) : 0, show = W > 420 || i % 2 === 0;
      if (has) g += `<rect x="${x + 3}" y="${Y(it.acc)}" width="${Math.max(2, bw - 6)}" height="${h}" fill="${it.acc < (opts.warnBelow || 0) ? 'var(--brick)' : 'var(--ok)'}" opacity="${it.n < 5 ? 0.45 : 0.9}"><title>${esc(it.label)}: ${it.acc}% of ${it.n}</title></rect>`;
      if (show) g += `<text x="${x + bw / 2}" y="${H - 8}" font-size="12" text-anchor="middle" fill="var(--soft)">${esc(it.label)}</text>`;
      if (has && bw > 26) g += `<text x="${x + bw / 2}" y="${Math.max(T + 10, Y(it.acc) - 4)}" font-size="11" text-anchor="middle" fill="var(--soft)">${it.n}</text>`;
    });
    sv.setAttribute('viewBox', `0 0 ${W} ${H}`); sv.innerHTML = g;
  });
}
function trendChart(days, from, to) {
  draw('fTrend', el => {
    const sv = el.querySelector('svg'), W = el.clientWidth, H = el.clientHeight; if (!W) return;
    const xs = []; for (let d = from; d <= to; d++) xs.push(d);
    const map = {}; days.forEach(d => map[d.day] = d);
    const cnt = xs.map(d => map[d] ? map[d].n : 0), mx = Math.max(10, ...cnt);
    const L = 34, R = 38, T = 10, B = 24, bw = (W - L - R) / xs.length;
    const Y = v => H - B - v / mx * (H - T - B), Ya = v => H - B - v / 100 * (H - T - B), X = i => L + i * bw + bw / 2;
    let g = `<line x1="${L}" x2="${W - R}" y1="${H - B}" y2="${H - B}" stroke="var(--rule)"/><text x="${L - 6}" y="${Y(mx) + 4}" text-anchor="end" font-size="12" fill="var(--soft)">${mx}</text><text x="${W - R + 4}" y="${Ya(100) + 4}" font-size="12" fill="var(--brick)">100%</text><text x="${W - R + 4}" y="${Ya(50) + 4}" font-size="12" fill="var(--brick)">50%</text>`;
    g += cnt.map((c, i) => c ? `<rect x="${L + i * bw + 1}" y="${Y(c)}" width="${Math.max(1, bw - 2)}" height="${H - B - Y(c)}" fill="var(--ink)" opacity=".75"><title>${fmtDay(xs[i])}: ${c} answers, ${map[xs[i]].acc}%</title></rect>` : '').join('');
    const pts = xs.map((d, i) => map[d] ? [X(i), Ya(map[d].acc)] : null).filter(Boolean);
    if (pts.length) g += `<polyline fill="none" stroke="var(--brick)" stroke-width="1.5" points="${pts.join(' ')}"/>` + pts.map(p => `<circle cx="${p[0]}" cy="${p[1]}" r="2.5" fill="var(--brick)"/>`).join('');
    const roll = xs.map((d, i) => { let n = 0, c = 0; for (let k = d - 6; k <= d; k++) if (map[k]) { n += map[k].n; c += map[k].c; } return n ? [X(i), Ya(c / n * 100)] : null; }).filter(Boolean);
    if (roll.length > 1) g += `<polyline fill="none" stroke="var(--ok)" stroke-width="3" points="${roll.join(' ')}"/>`;
    g += `<text x="${L}" y="${H - 6}" font-size="12" fill="var(--soft)">${fmtDay(from)}</text><text x="${W - R}" y="${H - 6}" font-size="12" text-anchor="end" fill="var(--soft)">${fmtDay(to)}</text>`;
    sv.setAttribute('viewBox', `0 0 ${W} ${H}`); sv.innerHTML = g;
  });
}
const bars = (rows, warnBelow = 60) => rows.map(r => `<div class="b"><span>${esc(r.label)}</span><div class="meter ${r.acc < warnBelow ? 'warn' : ''}"><i style="width:${r.acc}%"></i></div><span>${r.acc}% of ${r.n}</span></div>`).join('') || '<p class="empty">No answers yet.</p>';
const group = (rows, key) => { const m = new Map(); rows.forEach(o => { const k = key(o); if (k === undefined) return; const g = m.get(k) || {n: 0, c: 0, ms: []}; g.n++; if (o.ok) g.c++; g.ms.push(o.ms); m.set(k, g); }); return m; };

/* ---------- analysis + render ---------- */
function analyse() {
  const area = $('#area').value;
  const R = prepare(raw).filter(o => !area || o.w.d === area);
  const days = +$('#period').value, now = dayNum(Date.now()), from = now - Math.min(days, 3650) + 1;
  const pl = players.find(p => p.id === $('#who').value) || {};
  $('#title').textContent = `Learning analysis: ${pl.settings && pl.settings.nick || pl.name || 'Player'}`;
  if (!R.length) {
    $('#subtitle').textContent = 'No answers in this period yet.';
    $('#app').hidden = true; $('#msg').innerHTML = '<div class="notice">No answers recorded for this player, period and area yet. Practise a session in the trainer, then come back.</div>';
    return;
  }
  $('#msg').innerHTML = ''; $('#app').hidden = false;
  const N = R.length, C = R.filter(o => o.ok).length, ses = new Set(R.map(o => o.sesKey)).size, act = new Set(R.map(o => o.day)).size, words = new Set(R.map(o => o.id)).size;
  const medS = median(R.map(o => o.ms)) / 1000;
  $('#subtitle').textContent = `${N.toLocaleString('en-GB')} answers from ${fmtDay(R[0].day)} to ${fmtDay(R[R.length - 1].day)}${area ? ' · ' + (AREA_LABEL[area] || area) : ''}`;
  const arts = R.map(artResult).filter(x => x !== null), artAcc = arts.length ? pct(arts.filter(Boolean).length, arts.length) + '%' : '–';
  const sm = pl.summary || {};
  $('#kpis').innerHTML = [[N.toLocaleString('en-GB'), 'answers'], [pct(C, N) + '%', 'correct'], [artAcc, `articles right (${arts.length} tested)`], [words, 'different words'], [sm.mastered || 0, 'words mastered (all time)'], [medS.toFixed(1) + ' s', 'typical answer time'], [act, `active day${act === 1 ? '' : 's'}`], [ses ? Math.round(N / ses) : 0, 'cards per session']].map(([b, s]) => `<div><b>${esc(b)}</b><span>${esc(s)}</span></div>`).join('');

  // trend
  const dm = group(R, o => o.day), dayRows = [...dm].map(([day, g]) => ({day, n: g.n, c: g.c, acc: pct(g.c, g.n)}));
  trendChart(dayRows, Math.max(from, R[0].day - 1), now);

  // per word
  const per = new Map();
  R.forEach(o => { const s = per.get(o.id) || {w: o.w, n: 0, c: 0, hist: [], wrongAns: new Map(), okMs: []}; s.n++; if (o.ok) { s.c++; s.okMs.push(o.ms); } s.hist.push(o.ok); if (!o.ok && o.ans && !o.ans.startsWith('(')) s.wrongAns.set(o.ans, (s.wrongAns.get(o.ans) || 0) + 1); per.set(o.id, s); });
  const worst = [...per.values()].filter(s => s.n >= 2 && s.n - s.c > 0).sort((a, b) => (b.n - b.c) - (a.n - a.c) || (a.c / a.n) - (b.c / b.n)).slice(0, 15);
  $('#worst').innerHTML = worst.length ? `<table class="stack"><thead><tr><th>Word</th><th>Meaning</th><th>Area</th><th class="n">Seen</th><th class="n">Wrong</th><th>Last results</th><th>You answered instead</th></tr></thead><tbody>${worst.map(s => `<tr><td lang="de"><b>${esc(deFull(s.w))}</b></td><td>${esc(s.w.en)}</td><td>${esc(AREA_LABEL[s.w.d] || s.w.d)}</td><td class="n">${s.n}</td><td class="n">${s.n - s.c}</td><td class="dots">${s.hist.slice(-6).map(k => k ? '<span class="y" title="right">●</span>' : '<span class="x" title="wrong">○</span>').join('')}</td><td>${[...s.wrongAns].sort((a, b) => b[1] - a[1]).slice(0, 3).map(([a, k]) => `<span class="chip">${esc(a)}${k > 1 ? ' ×' + k : ''}</span>`).join('') || '<span class="empty">not recorded</span>'}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No word has been missed twice yet.</p>';

  // errors
  const wrong = R.filter(isMistake).map(o => ({o, e: classify(o)}));
  const pairs = new Map();
  wrong.forEach(({o, e}) => { if (e.other && e.other.id !== o.id) { const k = o.id + '>' + e.other.id; const p = pairs.get(k) || {a: o.w, b: e.other, n: 0}; p.n++; pairs.set(k, p); } });
  const topPairs = [...pairs.values()].sort((x, y) => y.n - x.n).slice(0, 12);
  $('#pairs').innerHTML = topPairs.length ? `<table class="stack"><thead><tr><th>Asked</th><th>You gave</th><th class="n">Times</th></tr></thead><tbody>${topPairs.map(p => `<tr><td lang="de"><b>${esc(deFull(p.a))}</b><br><span class="note">${esc(p.a.en)}</span></td><td lang="de">${esc(deFull(p.b))}<br><span class="note">${esc(p.b.en)}</span></td><td class="n">${p.n}</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No mix-ups between two specific words recorded yet. They appear here once your answers are logged (answers before this update were not stored).</p>';

  const ART = ['der', 'die', 'das'], mat = {}; ART.forEach(a => mat[a] = {der: 0, die: 0, das: 0, '(none)': 0});
  R.forEach(o => {
    if (o.w.pos !== 'n' || !ART.includes(o.w.art)) return;
    let given = null;
    if (o.ans && o.ans.includes('|')) given = o.ans.split('|')[0];
    else if (o.mode === 3) given = o.ok ? o.w.art : (ART.includes(o.ans) ? o.ans : null);
    else if (o.mode === 2 && o.ans && !o.ans.startsWith('(')) { const m = deNorm(o.ans).match(/^(der|die|das) /); given = m ? m[1] : (o.ok ? o.w.art : '(none)'); }
    if (given) mat[o.w.art][given]++;
  });
  const matTotal = ART.reduce((s, a) => s + Object.values(mat[a]).reduce((x, y) => x + y, 0), 0);
  $('#matrix').innerHTML = matTotal ? `<table class="matrix"><thead><tr><th>Correct ↓ / chosen →</th>${[...ART, '(none)'].map(a => `<th>${a}</th>`).join('')}<th>Accuracy</th></tr></thead><tbody>${ART.map(a => { const row = mat[a], tot = Object.values(row).reduce((x, y) => x + y, 0); return `<tr><th>${a}</th>${[...ART, '(none)'].map(b => `<td class="${a === b ? 'hit' : row[b] ? 'miss' : ''}" style="--a:${tot ? Math.min(60, row[b] / tot * 120) : 0}">${row[b] || ''}</td>`).join('')}<td>${tot ? pct(row[a], tot) + '%' : '–'}</td></tr>`; }).join('')}</tbody></table>` : '<p class="empty">No article answers recorded yet (der/die/das drill or typed English → German).</p>';

  // noun endings that predict gender
  const ENDINGS = [['-ung', /ung$/], ['-heit/-keit', /(heit|keit)$/], ['-ion', /ion$/], ['-chen/-lein', /(chen|lein)$/], ['-er', /er$/], ['-e', /e$/], ['-ment', /ment$/], ['-ismus', /ismus$/], ['-tät', /tät$/]];
  const endStats = ENDINGS.map(([lab, re]) => { let n = 0, c = 0; R.forEach(o => { const ar = re.test(o.w.de) ? artResult(o) : null; if (ar !== null) { n++; if (ar) c++; } }); return {label: lab, n, c, acc: pct(c, n)}; }).filter(x => x.n >= 3);
  $('#endings').innerHTML = endStats.length ? `<h3 style="margin-top:16px">Articles by noun ending</h3><div class="bars">${bars(endStats, 70)}</div><p class="note">-ung, -heit, -keit, -ion, -tät are always die; -chen, -lein, -ment are das; -ismus is der.</p>` : '';

  const types = new Map(); wrong.forEach(({e}) => types.set(e.t, (types.get(e.t) || 0) + 1));
  const typedWrong = wrong.filter(({o}) => o.mode === 1 || o.mode === 2).length;
  const tl = [...types].sort((a, b) => b[1] - a[1]);
  $('#errTypes').innerHTML = tl.length ? tl.map(([t, n]) => `<div class="b"><span>${esc(t)}</span><div class="meter warn"><i style="width:${pct(n, wrong.length)}%"></i></div><span>${n} (${pct(n, wrong.length)}%)</span></div>`).join('') : '<p class="empty">No mistakes in this period.</p>';
  $('#errNote').textContent = `${wrong.length} wrong answers in total, ${typedWrong} of them typed.`;

  // slow but right
  const allOkMs = R.filter(o => o.ok).map(o => o.ms), medOk = median(allOkMs);
  const slow = [...per.values()].filter(s => s.okMs.length >= 2).map(s => ({...s, m: median(s.okMs)})).filter(s => s.m > Math.max(medOk * 1.8, 6000)).sort((a, b) => b.m - a.m).slice(0, 10);
  $('#slow').innerHTML = slow.length ? `<table class="stack"><thead><tr><th>Word</th><th>Meaning</th><th class="n">Typical time</th><th class="n">Your average</th></tr></thead><tbody>${slow.map(s => `<tr><td lang="de">${esc(deFull(s.w))}</td><td>${esc(s.w.en)}</td><td class="n">${(s.m / 1000).toFixed(1)} s</td><td class="n">${(medOk / 1000).toFixed(1)} s</td></tr>`).join('')}</tbody></table>` : '<p class="empty">No hesitation words: your correct answers are consistently quick.</p>';

  // modes
  const mm = group(R, o => o.mode), modeRows = [...mm].sort((a, b) => a[0] - b[0]).map(([m, g]) => ({m, label: MODES[m] || 'Unknown', n: g.n, acc: pct(g.c, g.n), med: median(g.ms) / 1000}));
  const withH = R.filter(o => o.hint), noH = R.filter(o => !o.hint && o.w && o.hint !== undefined);
  const hintRow = withH.length ? `<p class="note" style="margin-top:12px"><b>With an example sentence before answering:</b> ${withH.length} answers, ${pct(withH.filter(o => o.ok).length, withH.length)}% correct · without: ${noH.length} answers, ${pct(noH.filter(o => o.ok).length, noH.length)}% correct.</p>` : '';
  $('#modes').innerHTML = `<table class="stack"><thead><tr><th>Question type</th><th class="n">Asked</th><th class="n">Correct</th><th class="n">Typical time</th></tr></thead><tbody>${modeRows.map(r => `<tr><td>${esc(r.label)}</td><td class="n">${r.n}</td><td class="n">${r.acc}%</td><td class="n">${r.med.toFixed(1)} s</td></tr>`).join('')}</tbody></table>` + hintRow;

  // areas, pos, categories
  const am = group(R, o => o.w.d);
  $('#areaBars').innerHTML = bars([...am].map(([d, g]) => ({label: AREA_LABEL[d] || d, n: g.n, acc: pct(g.c, g.n)})).sort((a, b) => b.n - a.n));
  const pm = group(R, o => o.w.pos);
  $('#posBars').innerHTML = bars([...pm].map(([p, g]) => ({label: POSN[p] || p, n: g.n, acc: pct(g.c, g.n)})).sort((a, b) => b.n - a.n));
  const cm = group(R, o => o.w.cat + ' · ' + (AREA_LABEL[o.w.d] || o.w.d));
  const cats = [...cm].map(([k, g]) => ({label: k, n: g.n, acc: pct(g.c, g.n)})).filter(x => x.n >= 5).sort((a, b) => a.acc - b.acc).slice(0, 10);
  $('#catBars').innerHTML = cats.length ? bars(cats) : '<p class="empty">Needs at least 5 answers in a category.</p>';

  // learning curve, fatigue, hour
  const curve = [1, 2, 3, 4, 5, 6, 7, 8].map(k => { const s = R.filter(o => k < 8 ? o.n === k : o.n >= 8); return {label: k < 8 ? String(k) : '8+', n: s.length, acc: pct(s.filter(o => o.ok).length, s.length)}; });
  barChart('fCurve', curve, {warnBelow: 50});
  const PB = [[1, 10, '1–10'], [11, 20, '11–20'], [21, 30, '21–30'], [31, 45, '31–45'], [46, 1e9, '46+']];
  const fat = PB.map(([a, b, l]) => { const s = R.filter(o => o.p >= a && o.p <= b); return {label: l, n: s.length, acc: pct(s.filter(o => o.ok).length, s.length)}; });
  barChart('fFatigue', fat, {warnBelow: 50});
  const HB = [[5, 8, '5–8'], [9, 11, '9–11'], [12, 14, '12–14'], [15, 17, '15–17'], [18, 20, '18–20'], [21, 23, '21–23'], [0, 4, '0–4']];
  const hrs = HB.map(([a, b, l]) => { const s = R.filter(o => o.hour >= a && o.hour <= b); return {label: l, n: s.length, acc: pct(s.filter(o => o.ok).length, s.length)}; });
  barChart('fHour', hrs, {warnBelow: 50});

  // feedback
  const tips = [];
  const acc = m => { const r = modeRows.find(x => x.m === m); return r && r.n >= 8 ? r.acc : null; };
  const recog = [acc(1), acc(4)].filter(x => x !== null), recall = acc(2);
  if (recog.length && recall !== null) { const rg = Math.max(...recog); if (rg - recall >= 20) tips.push(['bad', 'You recognise words far better than you can produce them', `${rg}% when recognising, ${recall}% when typing the German word. For your Probevorlesung (trial lecture) you need active recall: raise the share of “English → German” questions in Settings and say each answer aloud.`]); }
  const artErr = (types.get('Right word, wrong article') || 0) + (types.get('Right word, article missing') || 0) + (types.get('Wrong article') || 0);
  if (arts.length >= 15) { const aa = pct(arts.filter(Boolean).length, arts.length); const wordOnly = R.filter(o => o.wo === 1 || (o.wo === null && o.ok)).length; if (aa < 70) tips.push(['bad', `Articles are right only ${aa}% of the time`, `${arts.length} article answers in this period. Words you know but with the wrong article are counted separately (yellow in the trainer); the der/die/das table below shows which way you lean.`]); }
  if (artErr >= 3 && artErr >= wrong.length * 0.2 && !tips.some(t => t[1].startsWith('Articles are right'))) { const weakEnd = endStats.filter(e => e.acc < 70).sort((a, b) => a.acc - b.acc)[0]; tips.push(['bad', `Articles cause ${pct(artErr, wrong.length)}% of your mistakes`, `Learn every noun together with der/die/das.${weakEnd ? ` Weakest group: nouns ending in ${weakEnd.label} (${weakEnd.acc}% correct).` : ''} The ending rules below the article table cover a large share of technical nouns.`]); }
  const spell = types.get('Spelling (close miss)') || 0;
  if (spell >= 3) tips.push(['bad', `${spell} answers were close misses`, 'You knew the word but misspelled it. Look at the German spelling longer before answering, and watch for compound words written as one word.']);
  if (topPairs[0] && topPairs[0].n >= 2) { const p = topPairs[0]; tips.push(['bad', `You mix up “${deFull(p.a)}” and “${deFull(p.b)}”`, `This happened ${p.n} times. Compare the two side by side: ${p.a.de} = ${p.a.en}; ${p.b.de} = ${p.b.en}.`]); }
  const f1 = fat[0], fl = fat.slice(2).filter(x => x.n >= 10);
  if (f1.n >= 10 && fl.length) { const low = fl.reduce((a, b) => a.acc < b.acc ? a : b); if (f1.acc - low.acc >= 12) tips.push(['bad', 'Accuracy drops later in a session', `${f1.acc}% for the first 10 cards, ${low.acc}% at cards ${low.label}. Shorter sessions (15–20 cards) spread over the day will stick better.`]); }
  const leeches = [...per.values()].filter(s => s.n - s.c >= 4);
  if (leeches.length) tips.push(['bad', `${leeches.length} stubborn word${leeches.length === 1 ? '' : 's'}`, `Wrong 4 or more times: ${leeches.slice(0, 5).map(s => s.w.de).join(', ')}${leeches.length > 5 ? '…' : ''}. Repetition alone isn’t working for these. Write a sentence from your own field with each one.`]);
  const after3 = R.filter(o => o.n >= 4); if (after3.length >= 15 && pct(after3.filter(o => o.ok).length, after3.length) >= 85) tips.push(['good', 'Words stick after a few repetitions', `${pct(after3.filter(o => o.ok).length, after3.length)}% correct from the 4th time on. The spaced repetition is working: you could raise “new words per day”.`]);
  const okHours = hrs.filter(h => h.n >= 15); if (okHours.length >= 2) { const best = okHours.reduce((a, b) => a.acc > b.acc ? a : b), worstH = okHours.reduce((a, b) => a.acc < b.acc ? a : b); if (best.acc - worstH.acc >= 12) tips.push(['good', `Your best time is ${best.label} o’clock`, `${best.acc}% correct then, compared with ${worstH.acc}% at ${worstH.label}. Put new words in your best slot and reviews in the weaker one.`]); }
  const weakArea = [...am].map(([d, g]) => ({d, n: g.n, acc: pct(g.c, g.n)})).filter(x => x.n >= 15).sort((a, b) => a.acc - b.acc)[0];
  if (!area && weakArea && weakArea.acc < pct(C, N) - 10) tips.push(['bad', `Weakest area: ${AREA_LABEL[weakArea.d] || weakArea.d}`, `${weakArea.acc}% correct against ${pct(C, N)}% overall. Choose it alone in the Area filter above to see its worst words.`]);
  if (slow.length >= 3) tips.push(['bad', `${slow.length} words are right but slow`, `For example ${slow.slice(0, 3).map(s => s.w.de).join(', ')}. In a lecture you need them instantly. Use multiple choice less and typed recall more for these.`]);
  if (pct(C, N) >= 85 && N >= 50) tips.push(['good', `${pct(C, N)}% correct overall`, 'Strong result for this period. Keep the daily rhythm; if it feels easy, add another focus area in Settings.']);
  if (withH.length >= 10) { const hs = pct(withH.length, N); const hw = [...new Set(withH.map(o => o.id))].filter(id => withH.filter(o => o.id === id).length >= 2).slice(0, 4).map(id => BYID[id].de);
    if (hs >= 30) tips.push(['bad', `You looked at an example in ${hs}% of questions`, `Examples help, but try answering first and use them only when stuck: recall without help is what sticks.${hw.length ? ' Words you needed it for repeatedly: ' + hw.join(', ') + '.' : ''}`]); }
  if (N < 40) tips.unshift(['', 'Early days', `Only ${N} answers so far. The patterns below get reliable after about 100–200 answers.`]);
  if (raw.length && !raw.some(r => r[5] !== null && r[5] !== undefined && r[5] !== '')) tips.push(['', 'Answers before this update were not stored', 'Confusion and error-type analysis uses what you answered, which the log records only from now on. Counts, accuracy and timing include everything.']);
  $('#insights').innerHTML = (tips.length ? tips : [['good', 'No clear weak spots', 'Nothing stands out in this period. Keep going.']]).slice(0, 7).map(([k, b, p]) => `<li class="${k}"><b>${esc(b)}</b><p>${esc(p)}</p></li>`).join('');
  $('#foot').textContent = `Data from the Logs file; refreshed when you change a filter or reload. Faded bars are based on fewer than 5 answers.`;
}

async function load() {
  $('#msg').innerHTML = '<p class="sub">Loading answers…</p>';
  try {
    const r = await api('analytics', {player_id: $('#who').value, days: +$('#period').value});
    raw = r.rows; players = r.players || players; analyse();
  } catch (e) {
    $('#msg').innerHTML = `<div class="notice">${e.message === 'auth' ? 'Your sign-in has expired. Open the trainer, sign in again, then come back.' : 'Could not load the data: ' + esc(e.message) + '. If this says “Unknown action”, the Apps Script still needs the latest version deployed.'}</div>`;
    $('#app').hidden = true;
  }
}
async function boot() {
  if (!session || !session.token || !API_URL) {
    $('#subtitle').textContent = '';
    $('#msg').innerHTML = '<div class="notice">Sign in to the trainer first (on this device), then open the dashboard again. <a href="../">Go to the trainer</a></div>';
    return;
  }
  const cached = ls.getJ('wst-words2', null); if (cached) setWords(cached.words, cached.areas);
  try {
    const [w, p] = await Promise.all([api('words'), api('players')]);
    setWords(w.words, w.areas); ls.setJ('wst-words2', {words: w.words, areas: w.areas}); players = p.players;
  } catch (e) { if (!WORDS.length) { $('#msg').innerHTML = `<div class="notice">Could not reach the Google Sheet: ${esc(e.message)}</div>`; return; } }
  $('#who').innerHTML = players.map(p => `<option value="${esc(p.id)}" ${p.id === session.uid ? 'selected' : ''}>${esc(p.settings && p.settings.nick || p.name)}${p.id === session.uid ? ' (you)' : ''}</option>`).join('');
  $('#area').innerHTML = '<option value="">All areas</option>' + AREAS.map(([c, l]) => `<option value="${esc(c)}">${esc(l)}</option>`).join('');
  $('#who').onchange = load; $('#period').onchange = load; $('#area').onchange = analyse;
  load();
}
boot();
}
