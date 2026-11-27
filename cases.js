// 사례집: "현재 상황 / GM이 고른 칸 / GM의 실제 대처" 쌍을 쌓아 두고, 선택지를 쓸 때 비슷한 상황의 사례를 골라 참고시킨다.
// 같은 자료로 "이 상황 유형에서 GM이 어느 칸을 자주 골랐나"를 집계해 적합도에 작은 가중치로 넣는다(fit.js의 habit 단계).
// 저장 위치: <DATA_DIR>/casebook.json (사례), <DATA_DIR>/style-notes.json (GM 스타일 노트). 둘 다 업데이트해도 지워지지 않는다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const F = require('./fit');

const SLOTS = ['safe', 'advance', 'hint', 'twist'];
const SLOT_KO = { safe: '안전', advance: '전진', hint: '힌트', twist: '변주' };
const MAX_ITEMS = 5000;
const clip = (s, n) => String(s == null ? '' : s).replace(/\s+/g, ' ').trim().slice(0, n);
const uid = () => crypto.randomBytes(4).toString('hex');
const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');

// ---- 상황 태그 목록 (tags.json, 저장 즉시 반영) ----
const TAGS_FILE = path.join(__dirname, 'tags.json');
const DEFAULTS_FILE = path.join(__dirname, 'style-defaults.json');
let tagCache = null, tagMtime = 0;
function situations() {
  try {
    const m = fs.statSync(TAGS_FILE).mtimeMs;
    if (!tagCache || m !== tagMtime) { tagCache = JSON.parse(fs.readFileSync(TAGS_FILE, 'utf8')).situations || {}; tagMtime = m; }
  } catch (e) { if (!tagCache) tagCache = { etc: { label: '기타', hint: '' } }; }
  if (!tagCache.etc) tagCache = { ...tagCache, etc: { label: '기타', hint: '' } };
  return tagCache;
}
const sitLabel = (id) => (situations()[id] || {}).label || id || '기타';
const sitId = (x) => { const s = situations(); const k = String(x || '').trim(); return s[k] ? k : 'etc'; };
// AI 프롬프트용 목록
const sitBlock = () => Object.entries(situations()).map(([id, v]) => `${id}: ${v.label}${v.hint ? ' — ' + v.hint : ''}`).join('\n');

// ---- 고유명사를 역할로 바꾸기 (다른 시나리오에서 이름이 튀어나오는 것을 막는다) ----
function names(state) {
  const out = [];
  const add = (n, role) => String(n || '').split(/[()（）,/]/).map((x) => x.trim()).filter((x) => x.length >= 2).forEach((x) => out.push([x, role]));
  Object.values((state.profiles && state.profiles.players) || {}).forEach((p) => add(p.name, 'PL'));
  (state.log || []).forEach((m) => { if (m.name) add(m.name, m.speaker === 'GM' ? 'GM' : 'PL'); });
  const sc = state.scenario || {};
  (sc.npcs || []).forEach((n) => add(n.name, 'NPC'));
  (sc.scenes || []).forEach((s) => add(s.name, '장소'));
  return out.sort((a, b) => b[0].length - a[0].length);
}
function scrub(state, text) {
  let t = String(text == null ? '' : text);
  for (const [n, role] of names(state)) t = t.split(n).join(role);
  return t;
}

function create(dir) {
  const CASE_FILE = path.join(dir, 'casebook.json');
  const NOTE_FILE = path.join(dir, 'style-notes.json');
  let book = null, notes = null;

  function load() {
    if (book) return book;
    try { book = JSON.parse(fs.readFileSync(CASE_FILE, 'utf8')); } catch (e) { book = null; }
    if (!book || !Array.isArray(book.items)) book = { app: 'gm-assistant', type: 'casebook', version: 1, settings: {}, items: [] };
    if (!book.settings) book.settings = {};
    return book;
  }
  function save() {
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(CASE_FILE + '.tmp', JSON.stringify(book)); fs.renameSync(CASE_FILE + '.tmp', CASE_FILE); }
    catch (e) { console.error('사례집 저장 실패:', e.message); }
  }

  // ---- 설정 (options.json 기본값 + 사례집 파일의 덮어쓰기) ----
  function settings() {
    const O = F.cfg().cases || {};
    const s = load().settings;
    return { inject: clampInt(s.inject != null ? s.inject : O.inject, 0, 6, 3), scope: (s.scope || O.scope) === 'this' ? 'this' : 'all' };
  }
  const clampInt = (v, lo, hi, d) => { const n = Math.round(Number(v)); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };
  function setSettings(p) {
    const s = load().settings;
    if (p.inject != null) s.inject = clampInt(p.inject, 0, 6, 3);
    if (p.scope != null) s.scope = p.scope === 'this' ? 'this' : 'all';
    save(); return settings();
  }

  // ---- 사례 ----
  // item: {scenario, sit, situation, chosen, slot, gm, src:'live'|'replay', from, miss, key}
  function add(item) {
    const b = load();
    const gm = clip(item.gm, 200), situation = clip(item.situation, 120);
    if (!gm || !situation) return null;
    const key = item.key ? String(item.key) : sha((item.scenario || '') + '|' + gm);
    if (b.items.some((x) => x.key === key)) return null; // 같은 장면을 다시 재생했을 때 중복 저장 방지
    const it = {
      id: uid(), key, scenario: clip(item.scenario, 60), sit: sitId(item.sit), situation, chosen: clip(item.chosen, 140),
      slot: SLOTS.includes(item.slot) ? item.slot : '', gm, miss: !!item.miss, src: item.src === 'replay' ? 'replay' : 'live', from: String(item.from || 'live'), on: true, at: Date.now(),
    };
    b.items.push(it);
    if (b.items.length > MAX_ITEMS) b.items.splice(0, b.items.length - MAX_ITEMS);
    save();
    return it.id;
  }
  function remove(id) { const b = load(), n = b.items.length; b.items = b.items.filter((x) => x.id !== id); if (b.items.length !== n) save(); return b.items.length !== n; }
  function patch(id, p) {
    const it = load().items.find((x) => x.id === id);
    if (!it) return false;
    if (p.on != null) it.on = !!p.on;
    if (p.sit != null) it.sit = sitId(p.sit);
    if (p.situation != null) it.situation = clip(p.situation, 120) || it.situation;
    if (p.gm != null) it.gm = clip(p.gm, 200) || it.gm;
    if (p.chosen != null) it.chosen = clip(p.chosen, 140);
    save(); return true;
  }
  const list = () => load().items.slice().reverse(); // 최근 것이 먼저

  // ---- 선택지를 쓸 때 쓸 자료: 참고 사례 + GM 습관 통계 ----
  // exclude: 이 출처(from)의 사례는 빼 둔다(같은 로그를 재생하면서 정답을 미리 보는 것을 막기 위해)
  function context(state, exclude) {
    const sit = sitId(state.reader && state.reader.sit);
    const st = settings(), title = String((state.scenario && state.scenario.title) || '');
    const pool = load().items.filter((x) => x.on && x.sit === sit && (!exclude || x.from !== exclude));
    const counts = Object.fromEntries(SLOTS.map((k) => [k, 0]));
    pool.forEach((x) => { if (x.slot) counts[x.slot]++; });
    const total = SLOTS.reduce((s, k) => s + counts[k], 0);
    let cand = pool.filter((x) => st.scope === 'all' || x.scenario === title);
    cand.sort((a, b) => (b.scenario === title) - (a.scenario === title) || b.at - a.at);
    const seen = new Set(), cases = [];
    for (const x of cand) { if (cases.length >= st.inject) break; if (seen.has(x.gm)) continue; seen.add(x.gm); cases.push({ situation: x.situation, chosen: x.chosen, gm: x.gm, slot: x.slot }); }
    return { sit, label: sitLabel(sit), cases, habit: { sit, label: sitLabel(sit), counts, total, n: pool.length } };
  }

  // ---- GM 스타일 노트 ----
  function loadNotes() {
    if (notes) return notes;
    try { notes = JSON.parse(fs.readFileSync(NOTE_FILE, 'utf8')); } catch (e) { notes = null; }
    if (!notes || !Array.isArray(notes.notes)) {
      let def = [];
      try { def = JSON.parse(fs.readFileSync(DEFAULTS_FILE, 'utf8')).notes || []; } catch (e) { /* 기본값 없음 */ }
      notes = { notes: def.map((t) => ({ id: uid(), text: String(t), on: true })) };
    }
    return notes;
  }
  const getNotes = () => loadNotes().notes.map((n) => ({ ...n }));
  function setNotes(list) {
    const out = (Array.isArray(list) ? list : []).map((n) => ({ id: String(n.id || uid()), text: clip(n.text, 300), on: n.on !== false })).filter((n) => n.text).slice(0, 40);
    loadNotes().notes = out;
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(NOTE_FILE, JSON.stringify(notes)); } catch (e) { console.error('스타일 노트 저장 실패:', e.message); }
    return getNotes();
  }
  const activeNotes = () => loadNotes().notes.filter((n) => n.on).map((n) => n.text);

  // ---- 내보내기 / 가져오기 (폴더를 실수로 지워도 파일 하나로 복구) ----
  const exportAll = () => ({ app: 'gm-assistant', type: 'casebook', version: 1, exportedAt: new Date().toISOString(), settings: load().settings, items: load().items, notes: loadNotes().notes });
  function importAll(d) {
    if (!d || d.type !== 'casebook' || !Array.isArray(d.items)) throw new Error('사례집 파일이 아니에요');
    const b = load(), have = new Set(b.items.map((x) => x.key));
    let added = 0;
    for (const x of d.items) {
      if (!x || !x.gm || !x.situation) continue;
      const key = x.key || sha((x.scenario || '') + '|' + x.gm);
      if (have.has(key)) continue;
      have.add(key);
      b.items.push({ id: uid(), key, scenario: clip(x.scenario, 60), sit: sitId(x.sit), situation: clip(x.situation, 120), chosen: clip(x.chosen, 140), slot: SLOTS.includes(x.slot) ? x.slot : '', gm: clip(x.gm, 200), miss: !!x.miss, src: x.src === 'replay' ? 'replay' : 'live', from: String(x.from || 'live'), on: x.on !== false, at: Number(x.at) || Date.now() });
      added++;
    }
    b.items.sort((a, c) => a.at - c.at);
    if (b.items.length > MAX_ITEMS) b.items.splice(0, b.items.length - MAX_ITEMS);
    save();
    let noteAdded = 0;
    if (Array.isArray(d.notes)) {
      const cur = getNotes(), texts = new Set(cur.map((n) => n.text));
      d.notes.forEach((n) => { const t = clip(n && n.text, 300); if (t && !texts.has(t)) { cur.push({ id: uid(), text: t, on: n.on !== false }); texts.add(t); noteAdded++; } });
      if (noteAdded) setNotes(cur);
    }
    return { added, skipped: d.items.length - added, noteAdded };
  }

  return { situations, add, remove, patch, list, context, settings, setSettings, getNotes, setNotes, activeNotes, exportAll, importAll, load };
}

module.exports = { create, situations, sitLabel, sitId, sitBlock, scrub, SLOTS, SLOT_KO };
