/**
 * Wortschatz Trainer: back end for the GitHub Pages app (v3, three files).
 * Lives in the "Wortschatz – Konten & Einstellungen" sheet (Extensions → Apps Script).
 *   Konten file (this one): Players, State
 *   Logs file:              Attempts, Daily
 *   Wortliste file:         one tab per subject area
 * Deploy → Manage deployments → Edit → New version (keeps the same URL).
 */

/* ===== EDIT THESE LINES before deploying ===== */
var ADMIN_NAME = '';            // your player name, e.g. 'Alex'. Only this player can change the word list.
var ALLOWED_NAMES = [];         // everyone allowed to register, e.g. ['Alex', 'Sam']
var WORDS_FILE_ID = '';         // ID of "Wortschatz – Wortliste" (the long part of its URL)
var LOGS_FILE_ID = '';          // ID of "Wortschatz – Logs"
var EXAMPLES_FILE_ID = '';      // ID of "Wortschatz – Beispielsätze" (optional)
/* ============================================== */
var MAX_PLAYERS = 2, TOKEN_DAYS = 180, MAX_FAILS = 5, LOCK_MIN = 15, CHUNK = 45000;

var TABS = {attempts: 'Attempts', daily: 'Daily', players: 'Players', state: 'State'};
var WHERE = {attempts: 'logs', daily: 'logs', players: 'acc', state: 'acc'};
// The number at the start of a word-list tab name is the area's fixed code.
var AREA_CODES = {1: 'everyday', 2: 'elektro', 3: 'mechanik', 4: 'embedded', 5: 'energie', 6: 'informatik', 7: 'statistik', 8: 'mlds', 9: 'sonstiges'};
var POS_IN = {noun: 'n', verb: 'v', adjective: 'adj', adverb: 'adv', preposition: 'prep', conjunction: 'conj', pronoun: 'pron', number: 'num', phrase: 'phr'};
var POS_OUT = {n: 'noun', v: 'verb', adj: 'adjective', adv: 'adverb', prep: 'preposition', conj: 'conjunction', pron: 'pronoun', num: 'number', phr: 'phrase'};
var MODE_NAMES = {1: 'German → English', 2: 'English → German', 3: 'der / die / das', 4: 'Multiple choice DE → EN', 5: 'Multiple choice EN → DE'};

function doGet(e) { return route_((e && e.parameter) || {}); }
function doPost(e) { var b = {}; try { b = JSON.parse(e.postData.contents); } catch (x) {} return route_(b); }
function route_(b) {
  try {
    var f = API[b.action];
    if (!f) return out_({ok: false, error: 'Unknown action'});
    var res = f(b) || {}; res.ok = true; return out_(res);
  } catch (err) { return out_({ok: false, error: String((err && err.message) || err)}); }
}
function out_(o) { return ContentService.createTextOutput(JSON.stringify(o)).setMimeType(ContentService.MimeType.JSON); }

/* ---------- files and tabs ---------- */
var BOOKS_ = {};
function book_(which) {
  if (BOOKS_[which]) return BOOKS_[which];
  var id = which === 'logs' ? LOGS_FILE_ID : which === 'words' ? WORDS_FILE_ID : which === 'examples' ? EXAMPLES_FILE_ID : '';
  if (which !== 'acc' && !id) throw new Error('Set ' + (which === 'logs' ? 'LOGS_FILE_ID' : which === 'examples' ? 'EXAMPLES_FILE_ID' : 'WORDS_FILE_ID') + ' at the top of the script.');
  return (BOOKS_[which] = which === 'acc' ? SpreadsheetApp.getActive() : SpreadsheetApp.openById(id));
}
function sheet_(k) { var s = book_(WHERE[k]).getSheetByName(TABS[k]); if (!s) throw new Error('Missing tab: ' + TABS[k]); return s; }
function values_(k) { var v = sheet_(k).getDataRange().getValues(); var h = v.shift(); return {h: h, v: v}; }
function col_(h, name) { var i = h.indexOf(name); if (i < 0) throw new Error('Missing column: ' + name); return i; }
function tz_() { return book_('acc').getSpreadsheetTimeZone() || 'Europe/Berlin'; }
function lock_() { var l = LockService.getScriptLock(); l.waitLock(25000); return l; }
function json_(s, d) { try { return s ? JSON.parse(s) : d; } catch (e) { return d; } }
function areaCode_(name) {
  var m = String(name).match(/^\s*(\d+)/);
  if (m && AREA_CODES[m[1]]) return AREA_CODES[m[1]];
  return String(name).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'other';
}
function wordTabs_() { return book_('words').getSheets().filter(function (s) { return !/^(about|info|_)/i.test(s.getName()); }); }
function wordRows_() {
  var out = [];
  wordTabs_().forEach(function (s) {
    var v = s.getDataRange().getValues(), h = v.shift(); if (!h || h.indexOf('id') < 0) return;
    var code = areaCode_(s.getName());
    v.forEach(function (r, i) { out.push({sheet: s, row: i + 2, h: h, r: r, code: code, label: s.getName()}); });
  });
  return out;
}

/* ---------- security helpers ---------- */
function secret_() {
  var p = PropertiesService.getScriptProperties(), s = p.getProperty('WST_SECRET');
  if (!s) { s = Utilities.getUuid() + Utilities.getUuid(); p.setProperty('WST_SECRET', s); }
  return s;
}
function hash_(s) { return Utilities.base64Encode(Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, s, Utilities.Charset.UTF_8)); }
function sig_(s) { return Utilities.base64EncodeWebSafe(Utilities.computeHmacSha256Signature(s, secret_())).replace(/=+$/, ''); }
function ver_(pid) { return PropertiesService.getScriptProperties().getProperty('ver:' + pid) || '1'; }
function token_(pid, exp) { exp = exp || String(Date.now() + TOKEN_DAYS * 864e5); return pid + '.' + exp + '.' + sig_(pid + '.' + exp + '.' + ver_(pid)); }
function auth_(b) {
  var t = String(b.token || ''), parts = t.split('.');
  if (parts.length !== 3) throw new Error('auth');
  if (!parts[0] || Number(parts[1]) < Date.now() || token_(parts[0], parts[1]) !== t) throw new Error('auth');
  return parts[0];
}
function findPlayerRow_(pid) {
  var d = values_('players'), c = col_(d.h, 'player_id');
  for (var i = 0; i < d.v.length; i++) if (String(d.v[i][c]) === pid) return {row: i + 2, r: d.v[i], h: d.h};
  return null;
}
function isAdmin_(pid) { var p = findPlayerRow_(pid); return !!p && !!ADMIN_NAME && String(p.r[col_(p.h, 'name')]).toLowerCase() === ADMIN_NAME.toLowerCase(); }
function requireAdmin_(b) { var pid = auth_(b); if (!isAdmin_(pid)) throw new Error('Only the admin can change the word list.'); return pid; }
/** Text written to a Sheet must never become a formula. */
function safe_(v) { if (typeof v !== 'string') return v; v = v.slice(0, 500); return /^[=+\-@]/.test(v) ? "'" + v : v; }
function failKey_(name) { return 'fail:' + name.toLowerCase(); }
function checkLock_(name) {
  var f = json_(PropertiesService.getScriptProperties().getProperty(failKey_(name)), {n: 0, until: 0});
  if (f.until > Date.now()) throw new Error('Too many wrong PINs. Try again in ' + Math.ceil((f.until - Date.now()) / 60000) + ' minutes.');
  return f;
}
function noteFail_(name, f) {
  f.n = (f.until && f.until <= Date.now() ? 0 : f.n) + 1; f.until = 0;
  if (f.n >= MAX_FAILS) { f.until = Date.now() + LOCK_MIN * 60000; f.n = 0; }
  PropertiesService.getScriptProperties().setProperty(failKey_(name), JSON.stringify(f));
}
function clearFail_(name) { PropertiesService.getScriptProperties().deleteProperty(failKey_(name)); }
function playerList_() {
  var d = values_('players'), h = d.h;
  return d.v.filter(function (r) { return r[col_(h, 'player_id')]; }).map(function (r) {
    var s = json_(r[col_(h, 'settings_json')], {}), sm = json_(r[col_(h, 'summary_json')], {});
    return {id: String(r[col_(h, 'player_id')]), name: String(r[col_(h, 'name')]), settings: {nick: s.nick || '', goal: s.goal, goalDate: s.goalDate, focus: s.focus, areas: s.areas, otherPct: s.otherPct, masteryCount: s.masteryCount, inARow: s.inARow, minDays: s.minDays}, summary: sm};
  });
}

/* ---------- API ---------- */
var API = {
  ping: function () { return {time: new Date().toISOString()}; },

  words: function () {
    var areas = [], seen = {}, words = [];
    wordRows_().forEach(function (x) {
      if (!seen[x.code]) { seen[x.code] = 1; areas.push([x.code, x.label]); }
      var h = x.h, r = x.r, g = function (k) { var i = h.indexOf(k); return i < 0 ? '' : r[i]; };
      if (!g('id') || !g('german') || !g('english') || String(g('active')).toUpperCase() === 'FALSE') return;
      var pos = String(g('type')).toLowerCase().trim();
      words.push({o: Number(g('order')) || 1e9, w: [String(g('id')), x.code, String(g('category')), POS_IN[pos] || pos || 'phr', String(g('article')).toLowerCase().trim(), String(g('german')).trim(), String(g('plural')).trim(), String(g('english')).trim()]});
    });
    var idx = {}; areas.forEach(function (a, i) { idx[a[0]] = i; });
    words.sort(function (a, b) { return idx[a.w[1]] - idx[b.w[1]] || a.o - b.o; });
    return {areas: areas, words: words.map(function (x) { return x.w; }), sheetUrl: book_('words').getUrl()};
  },

  login: function (b) {
    var name = String(b.name || '').trim(), pin = String(b.pin || '').trim();
    if (!name || name.length > 40) throw new Error('Enter a name (up to 40 characters).');
    if (!/^\d{4,8}$/.test(pin)) throw new Error('The PIN must be 4 to 8 digits.');
    var l = lock_();
    try {
      var f = checkLock_(name);
      var d = values_('players'), h = d.h, cn = col_(h, 'name'), cp = col_(h, 'pin_hash'), ci = col_(h, 'player_id');
      var hit = null, count = 0;
      for (var i = 0; i < d.v.length; i++) { if (d.v[i][ci]) count++; if (String(d.v[i][cn]).toLowerCase() === name.toLowerCase()) hit = d.v[i]; }
      var ph = function (pid) { return hash_(secret_() + ':' + pid + ':' + pin); };
      if (hit) {
        if (b.create) throw new Error('That name is already taken. Choose “I already have a player” to sign in.');
        if (String(hit[cp]) !== ph(String(hit[ci]))) { noteFail_(name, f); throw new Error('Wrong PIN.'); }
        clearFail_(name);
        return {player_id: String(hit[ci]), name: String(hit[cn]), token: token_(String(hit[ci])), isAdmin: isAdmin_(String(hit[ci]))};
      }
      if (!b.create) { noteFail_(name, f); throw new Error('No player with that name. Choose “New player” to create one.'); }
      var allowed = ALLOWED_NAMES.map(function (n) { return String(n).toLowerCase(); });
      if (allowed.indexOf(name.toLowerCase()) < 0 || count >= MAX_PLAYERS) throw new Error('New players are closed.');
      var code = PropertiesService.getScriptProperties().getProperty('INVITE_CODE');
      if (!code || String(b.invite || '').trim().toUpperCase() !== code) { noteFail_(name, f); throw new Error('Wrong invite code.'); }
      var pid = 'p' + Utilities.getUuid().replace(/-/g, '').slice(0, 10), now = new Date();
      var row = h.map(function (k) { return ({player_id: pid, name: safe_(name), pin_hash: ph(pid), created: now, updated: now, points: 0, mastered: 0, correct: 0, shown: 0, streak: 0, last_active: '', settings_json: '{}', summary_json: '{}'})[k]; });
      sheet_('players').appendRow(row);
      clearFail_(name);
      return {player_id: pid, name: name, token: token_(pid), created: true, isAdmin: isAdmin_(pid)};
    } finally { l.releaseLock(); }
  },

  logoutAll: function (b) { var pid = auth_(b); PropertiesService.getScriptProperties().setProperty('ver:' + pid, String(Number(ver_(pid)) + 1)); return {done: true}; },

  load: function (b) {
    var pid = auth_(b), p = findPlayerRow_(pid);
    if (!p) throw new Error('auth');
    return {player_id: pid, isAdmin: isAdmin_(pid), name: String(p.r[col_(p.h, 'name')]), settings: json_(p.r[col_(p.h, 'settings_json')], {}), summary: json_(p.r[col_(p.h, 'summary_json')], {}), state: readState_(pid), players: playerList_()};
  },

  sync: function (b) {
    var pid = auth_(b), l = lock_();
    try {
      var p = findPlayerRow_(pid); if (!p) throw new Error('auth');
      var pname = String(p.r[col_(p.h, 'name')]), tz = tz_();
      var atts = Array.isArray(b.attempts) ? b.attempts.slice(0, 2000) : [], added = 0;
      if (atts.length) {
        var A = sheet_('attempts'), last = A.getLastRow(), seen = {};
        ensureAttemptCols_(A);
        if (last > 1) {
          var n = Math.min(3000, last - 1), recent = A.getRange(last - n + 1, 1, n, 5).getValues();
          recent.forEach(function (r) { if (String(r[2]) === pid) seen[new Date(r[0]).getTime() + ':' + r[4]] = 1; });
        }
        var W = wordMap_(), rows = [], perDay = {};
        atts.forEach(function (a) {
          var ts = Number(a[0]), id = String(a[1]); if (!ts || !id || seen[ts + ':' + id] || !W[id] || ts > Date.now() + 864e5) return;
          seen[ts + ':' + id] = 1;
          var dt = new Date(ts), day = Utilities.formatDate(dt, tz, 'yyyy-MM-dd'), w = W[id];
          rows.push([dt, day, pid, safe_(pname), id, safe_(String(w.de)), safe_(String(w.en)), MODE_NAMES[a[2]] || '', a[3] ? true : false, Math.max(0, Math.min(3600, Math.round(Number(a[4]) / 100) / 10)) || 0, safe_(String(a[5] == null ? '' : a[5]).slice(0, 120)), Number(a[6]) || '', tri_(a[7]), tri_(a[8]), safe_(String(a[9] == null ? '' : a[9]).slice(0, 250))]);
          var pd = perDay[day] = perDay[day] || {n: 0, c: 0}; pd.n++; if (a[3]) pd.c++;
        });
        if (rows.length) {
          A.getRange(A.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows);
          A.getRange(A.getLastRow() - rows.length + 1, 1, rows.length, 1).setNumberFormat('yyyy-mm-dd hh:mm:ss');
          added = rows.length;
          updateDaily_(pid, pname, perDay, b.summary && b.summary.mastered);
        }
      } else if (b.summary && typeof b.summary.mastered === 'number') {
        var o = {}; o[Utilities.formatDate(new Date(), tz, 'yyyy-MM-dd')] = {n: 0, c: 0};
        updateDaily_(pid, pname, o, b.summary.mastered, true);
      }
      if (b.state && typeof b.state === 'object') writeState_(pid, b.state);
      var h = p.h, r = p.r.slice();
      if (b.settings) { var sj = JSON.stringify(b.settings); if (sj.length > 5000) throw new Error('Settings too large.'); r[col_(h, 'settings_json')] = sj; }
      if (b.summary) {
        var s = b.summary;
        if (JSON.stringify(s).length > 5000) throw new Error('Summary too large.');
        var dd = values_('daily'), correctTotal = 0, shownTotal = 0;
        dd.v.forEach(function (x) { if (String(x[col_(dd.h, 'player_id')]) === pid) { correctTotal += Number(x[col_(dd.h, 'correct')]) || 0; shownTotal += Number(x[col_(dd.h, 'answers')]) || 0; } });
        s.mastered = Math.max(0, Math.min(Number(s.mastered) || 0, 100000));
        s.correct = correctTotal; s.shown = shownTotal; s.points = correctTotal + s.mastered * 10;
        r[col_(h, 'summary_json')] = JSON.stringify(s);
        r[col_(h, 'points')] = s.points; r[col_(h, 'mastered')] = s.mastered; r[col_(h, 'correct')] = s.correct;
        r[col_(h, 'shown')] = s.shown; r[col_(h, 'streak')] = Number(s.streak) || 0;
        r[col_(h, 'last_active')] = s.lastActive ? Utilities.formatDate(new Date(s.lastActive * 864e5), 'UTC', 'yyyy-MM-dd') : '';
      }
      r[col_(h, 'updated')] = new Date();
      sheet_('players').getRange(p.row, 1, 1, r.length).setValues([r]);
      return {added: added, players: playerList_()};
    } finally { l.releaseLock(); }
  },

  players: function (b) { auth_(b); return {players: playerList_()}; },

  /** Example sentences: {id: [[de, en], [de, en]]}. Square brackets in de mark the word. */
  examples: function () {
    if (!EXAMPLES_FILE_ID) return {examples: {}, credit: ''};
    var s = book_('examples').getSheetByName('Beispiele'); if (!s) return {examples: {}, credit: ''};
    var v = s.getDataRange().getValues(), h = v.shift(), ex = {};
    var g = function (r, k) { var i = h.indexOf(k); return i < 0 ? '' : String(r[i] || '').trim(); };
    v.forEach(function (r) {
      if (!g(r, 'id') || g(r, 'active').toUpperCase() === 'FALSE') return;
      var list = [];
      if (g(r, 'example1_de')) list.push([g(r, 'example1_de'), g(r, 'example1_en')]);
      if (g(r, 'example2_de')) list.push([g(r, 'example2_de'), g(r, 'example2_en')]);
      if (list.length) ex[g(r, 'id')] = list;
    });
    return {examples: ex, credit: 'Tatoeba (tatoeba.org), CC BY 2.0 FR'};
  },

  /** Every logged answer of one player (for the analysis dashboard). */
  analytics: function (b) {
    auth_(b);
    var pid = String(b.player_id || ''), since = Date.now() - Math.min(Number(b.days) || 3650, 3650) * 864e5;
    var A = sheet_('attempts'), v = A.getDataRange().getValues(), h = v.shift(), modes = {};
    Object.keys(MODE_NAMES).forEach(function (m) { modes[MODE_NAMES[m]] = Number(m); });
    var ia = h.indexOf('answer'), is = h.indexOf('session'), iw = h.indexOf('word_ok'), iar = h.indexOf('article_ok'), ih = h.indexOf('hint'), rows = [];
    var tb = function (x) { return x === true || String(x).toUpperCase() === 'TRUE' ? 1 : x === false || String(x).toUpperCase() === 'FALSE' ? 0 : null; };
    v.forEach(function (r) {
      if (String(r[2]) !== pid) return;
      var ts = new Date(r[0]).getTime(); if (!(ts >= since)) return;
      rows.push([ts, String(r[4]), modes[r[7]] || 0, r[8] === true || String(r[8]).toUpperCase() === 'TRUE' ? 1 : 0, Math.round(Number(r[9]) * 1000) || 0, ia >= 0 ? String(r[ia]) : null, is >= 0 ? (Number(r[is]) || 0) : 0, iw >= 0 ? tb(r[iw]) : null, iar >= 0 ? tb(r[iar]) : null, ih >= 0 ? String(r[ih] || '') : null]);
    });
    return {rows: rows, players: playerList_()};
  },

  history: function (b) {
    auth_(b);
    var pid = String(b.player_id || ''), d = values_('daily'), h = d.h, tz = tz_();
    var days = d.v.filter(function (r) { return String(r[col_(h, 'player_id')]) === pid; }).map(function (r) {
      var dt = r[col_(h, 'date')], key = dt instanceof Date ? Utilities.formatDate(dt, tz, 'yyyy-MM-dd') : String(dt);
      return [key, Number(r[col_(h, 'answers')]) || 0, Number(r[col_(h, 'correct')]) || 0, Number(r[col_(h, 'mastered')]) || 0];
    });
    var res = {days: days, recent: recent_(pid, 15)};
    if (b.withState) res.state = readState_(pid);
    return res;
  },

  addWords: function (b) {
    requireAdmin_(b);
    var list = Array.isArray(b.words) ? b.words.slice(0, 2000) : [];
    if (!list.length) return {added: 0};
    var l = lock_();
    try {
      var tabs = {}, have = {}, maxOrd = {};
      wordTabs_().forEach(function (s) { tabs[areaCode_(s.getName())] = s; });
      wordRows_().forEach(function (x) {
        var g = function (k) { var i = x.h.indexOf(k); return i < 0 ? '' : x.r[i]; };
        have[x.code + '|' + String(g('german')).trim()] = 1;
        maxOrd[x.code] = Math.max(maxOrd[x.code] || 0, Number(g('order')) || 0);
      });
      var byTab = {}, ids = [], stamp = Date.now().toString(36), added = 0;
      list.forEach(function (w, i) {
        var code = tabs[w.d] ? w.d : 'everyday', de = String(w.de || '').trim(), en = String(w.en || '').trim();
        if (!tabs[code] || !de || !en || have[code + '|' + de]) return;
        have[code + '|' + de] = 1;
        var id = 'c' + stamp + i; ids.push(id);
        var s = tabs[code], h = s.getRange(1, 1, 1, s.getLastColumn()).getValues()[0];
        var art = ['der', 'die', 'das'].indexOf(String(w.art || '')) >= 0 ? w.art : '';
        maxOrd[code] = (maxOrd[code] || 0) + 1;
        (byTab[code] = byTab[code] || []).push(h.map(function (k) { return ({id: id, category: safe_(String(w.cat || 'My words')), type: POS_OUT[w.pos] || 'phrase', article: art, german: safe_(de), plural: safe_(String(w.pl || '')), english: safe_(en), order: maxOrd[code], active: true})[k]; }));
        added++;
      });
      Object.keys(byTab).forEach(function (c) { var s = tabs[c], rows = byTab[c]; s.getRange(s.getLastRow() + 1, 1, rows.length, rows[0].length).setValues(rows); });
      return {added: added, ids: ids};
    } finally { l.releaseLock(); }
  },

  editWord: function (b) {
    requireAdmin_(b);
    var l = lock_();
    try {
      var rows = wordRows_();
      for (var i = 0; i < rows.length; i++) {
        var x = rows[i], h = x.h, ci = h.indexOf('id');
        if (String(x.r[ci]) !== String(b.id)) continue;
        var r = x.r.slice(), w = b.word || {}, set = function (k, v) { var j = h.indexOf(k); if (j >= 0) r[j] = v; };
        if (b.hide) set('active', false);
        else {
          if (w.de) set('german', safe_(String(w.de))); if (w.en) set('english', safe_(String(w.en)));
          set('article', ['der', 'die', 'das'].indexOf(String(w.art || '')) >= 0 ? w.art : ''); set('plural', safe_(String(w.pl || '')));
          if (w.cat) set('category', safe_(String(w.cat))); if (w.pos && POS_OUT[w.pos]) set('type', POS_OUT[w.pos]);
        }
        x.sheet.getRange(x.row, 1, 1, r.length).setValues([r]);
        return {updated: 1};
      }
      throw new Error('Word not found.');
    } finally { l.releaseLock(); }
  }
};

/* ---------- storage details ---------- */
var ATTEMPT_COLS = ['timestamp', 'date', 'player_id', 'player', 'word_id', 'german', 'english', 'mode', 'correct', 'seconds', 'answer', 'session', 'word_ok', 'article_ok', 'hint'];
function ensureAttemptCols_(A) {
  var h = A.getRange(1, 1, 1, A.getLastColumn()).getValues()[0];
  if (h.length < ATTEMPT_COLS.length) A.getRange(1, h.length + 1, 1, ATTEMPT_COLS.length - h.length).setValues([ATTEMPT_COLS.slice(h.length)]);
}
function tri_(v) { return v === 1 || v === true ? true : v === 0 || v === false ? false : ''; }
function wordMap_() {
  var m = {};
  wordRows_().forEach(function (x) {
    var g = function (k) { var i = x.h.indexOf(k); return i < 0 ? '' : x.r[i]; };
    m[String(g('id'))] = {de: (g('article') ? g('article') + ' ' : '') + g('german'), en: g('english')};
  });
  return m;
}
function readState_(pid) {
  var d = values_('state'), h = d.h;
  for (var i = 0; i < d.v.length; i++) if (String(d.v[i][0]) === pid) {
    var s = ''; for (var k = 1; k <= 5; k++) s += String(d.v[i][col_(h, 'part' + k)] || '');
    return json_(s, {});
  }
  return {};
}
function writeState_(pid, obj) {
  var s = JSON.stringify(obj), parts = [];
  if (s.length > 5 * CHUNK) throw new Error('Progress data is too large for the State tab.');
  for (var k = 0; k < 5; k++) parts.push(s.slice(k * CHUNK, (k + 1) * CHUNK));
  var S = sheet_('state'), d = values_('state'), row = [pid, new Date()].concat(parts);
  for (var i = 0; i < d.v.length; i++) if (String(d.v[i][0]) === pid) { var c = S.getRange(i + 2, 1, 1, row.length); c.setNumberFormat('@'); c.setValues([row]); return; }
  var rg = S.getRange(S.getLastRow() + 1, 1, 1, row.length); rg.setNumberFormat('@'); rg.setValues([row]);
}
function updateDaily_(pid, pname, perDay, mastered, onlyMastered) {
  var S = sheet_('daily'), d = values_('daily'), h = d.h, tz = tz_();
  var cp = col_(h, 'player_id'), cd = col_(h, 'date'), ca = col_(h, 'answers'), cc = col_(h, 'correct'), cr = col_(h, 'accuracy'), cm = col_(h, 'mastered');
  Object.keys(perDay).forEach(function (day) {
    var add = perDay[day], found = -1;
    for (var i = 0; i < d.v.length; i++) {
      var dv = d.v[i][cd], key = dv instanceof Date ? Utilities.formatDate(dv, tz, 'yyyy-MM-dd') : String(dv);
      if (String(d.v[i][cp]) === pid && key === day) { found = i; break; }
    }
    if (found < 0 && onlyMastered) return;
    var r = found >= 0 ? d.v[found].slice() : h.map(function () { return ''; });
    r[cp] = pid; r[col_(h, 'player')] = safe_(pname); r[cd] = day;
    r[ca] = (Number(r[ca]) || 0) + add.n; r[cc] = (Number(r[cc]) || 0) + add.c;
    r[cr] = r[ca] ? Math.round(r[cc] / r[ca] * 100) / 100 : 0;
    if (typeof mastered === 'number') r[cm] = mastered;
    if (found >= 0) { S.getRange(found + 2, 1, 1, r.length).setValues([r]); d.v[found] = r; }
    else { S.appendRow(r); d.v.push(r); S.getRange(S.getLastRow(), cd + 1).setNumberFormat('@').setValue(day); S.getRange(S.getLastRow(), cr + 1).setNumberFormat('0%'); }
  });
}
function recent_(pid, n) {
  var A = sheet_('attempts'), last = A.getLastRow(); if (last < 2) return [];
  var k = Math.min(1500, last - 1), v = A.getRange(last - k + 1, 1, k, 10).getValues(), out = [], modes = {};
  Object.keys(MODE_NAMES).forEach(function (m) { modes[MODE_NAMES[m]] = Number(m); });
  for (var i = v.length - 1; i >= 0 && out.length < n; i--) if (String(v[i][2]) === pid) out.push([new Date(v[i][0]).getTime(), String(v[i][4]), modes[v[i][7]] || 0, v[i][8] === true ? 1 : 0, Math.round(Number(v[i][9]) * 1000)]);
  return out;
}

/* ---------- one-time setup ---------- */
/** Run once after filling in the lines at the top. Checks all three files and prints the invite code. */
function setup() {
  if (!ADMIN_NAME || !ALLOWED_NAMES.length) throw new Error('Fill in ADMIN_NAME and ALLOWED_NAMES at the top of the script first.');
  ['players', 'state', 'attempts', 'daily'].forEach(function (k) { sheet_(k); });
  var tabs = wordTabs_().map(function (s) { return s.getName() + ' → ' + areaCode_(s.getName()); });
  secret_();
  var p = PropertiesService.getScriptProperties(), code = p.getProperty('INVITE_CODE');
  if (!code) { code = Utilities.getUuid().replace(/-/g, '').slice(0, 6).toUpperCase(); p.setProperty('INVITE_CODE', code); }
  Logger.log('Word-list areas: ' + tabs.join(' | '));
  Logger.log('Admin: ' + ADMIN_NAME + '. Allowed: ' + ALLOWED_NAMES.join(', ') + '. Max players: ' + MAX_PLAYERS + '.');
  Logger.log('INVITE CODE for creating a player: ' + code + '  (keep it private; run newInviteCode() to change it)');
}
function newInviteCode() { PropertiesService.getScriptProperties().deleteProperty('INVITE_CODE'); setup(); }

/** Run once: moves the old Attempts and Daily tabs from this file into the Logs file, then removes the old Words, Attempts and Daily tabs here. */
function migrate() {
  var acc = book_('acc'), logs = book_('logs');
  ['Attempts', 'Daily'].forEach(function (name) {
    var src = acc.getSheetByName(name); if (!src) return;
    var dst = logs.getSheetByName(name), v = src.getDataRange().getValues(); v.shift();
    if (dst.getLastRow() > 1) throw new Error('The Logs file already has data in ' + name + '. Nothing was moved.');
    if (v.length) {
      dst.getRange(2, 1, v.length, v[0].length).setValues(v);
      if (name === 'Attempts') dst.getRange(2, 1, v.length, 1).setNumberFormat('yyyy-mm-dd hh:mm:ss');
      if (name === 'Daily') { dst.getRange(2, 3, v.length, 1).setNumberFormat('@'); dst.getRange(2, 6, v.length, 1).setNumberFormat('0%'); }
    }
    Logger.log('Moved ' + v.length + ' rows of ' + name + ' to the Logs file.');
  });
  ['Words', 'Attempts', 'Daily'].forEach(function (name) { var s = acc.getSheetByName(name); if (s) acc.deleteSheet(s); });
  var about = acc.getSheetByName('About');
  if (about) {
    about.clear();
    about.getRange(1, 1, 4, 1).setValues([['Wortschatz Trainer: accounts and settings'], ['Players: accounts, settings and summaries (PINs stored only as hashes). State: each player’s per-word progress as JSON; do not edit by hand.'], ['The word list is in “Wortschatz – Wortliste”, the answer logs are in “Wortschatz – Logs”.'], ['The Apps Script attached to this file connects all three to the app.']]);
  }
  Logger.log('Done. This file now holds only Players, State and About.');
}
