// 대화 흐름 학습: 로그를 "GM 발언 덩어리"로 나누고, 덩어리마다 "GM의 응답 → PL이 이어서 한 요구/반응"을 기록한다.
// - 연달아 이어진 GM 줄은 규칙으로 한 묶음(run)으로 합친다(AI 호출 없음).
// - GM 묶음 사이에 PL·PC 줄이 끼어 있는 "틈(gap)"만 AI에게 묻는다: 줄마다 역할 태그 + 다음 GM 발언과의 관계(같은 맥락 / 끼어든 요구에 대한 응답 / 새 주제).
// - 같은 맥락이면 두 묶음을 한 덩어리로 합치고 틈의 줄은 "끼어든 말"로만 저장한다. 아니면 덩어리를 끊고 틈의 줄이 앞 덩어리에 대한 PL 반응이 된다.
// 저장: <DATA_DIR>/flow.json(기록·설정), <DATA_DIR>/flow-logs/<id>.json(로그별 분석: 미리보기·고치기용). 업데이트해도 지워지지 않는다.
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const GM_TYPES = { describe: '상황·환경 묘사', npc: 'NPC 대사·연기', roll_call: '판정·행동 요구', clue: '단서·정보 공개', event: '돌발 사건', move: '이동·장면 전환', rule: '룰 설명·진행 안내', other: '기타' };
const REACTIONS = { request: '행동 선언·요청', question: '질문', roll: '판정 결과', pc: 'PC 연기·의논', chat: '잡담·OOC', none: '반응 없음' };
const TAGS = ['request', 'question', 'roll_result', 'pc_rp', 'pc_talk', 'chat'];
const TAG_KO = { request: '요청', question: '질문', roll_result: '판정결과', pc_rp: 'PC연기', pc_talk: 'PC의논', chat: '잡담' };
const RELS = ['continue', 'answers', 'new'];
const REL_KO = { continue: '같은 맥락', answers: '요구에 대한 응답', new: '새 주제', end: '로그 끝' };
const DEMAND = new Set(['request', 'question', 'roll_result']);
const DICE = /(?:^|[\s(])(?:CC|CCB|ＣＣ|CBR)\b|\b\d+[dD]\d+\b|＞\s*\d+\s*＞/;

const DEFAULTS = { enabled: true, minN: 8, lowConf: 0.5, prefetchMin: 0.6, pcStallMul: 1.5, pcMin: 0.5, initMin: 0.4, initStallMul: 0.7 };
const clip = (s, n) => { s = String(s == null ? '' : s).replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const sha = (s) => crypto.createHash('sha1').update(String(s)).digest('hex');
const gmType = (x) => (GM_TYPES[x] ? x : 'other');

// ---------- 1) 규칙: 연달아 이어진 GM 줄을 한 묶음으로, 그 사이의 비-GM 줄을 틈으로 ----------
// lines: [{i, name, role: 'GM'|'PL', text}] (로그 순서). 맨 앞의 PL 줄(첫 GM 발언 전)은 버린다.
function buildRuns(lines) {
  const runs = [], gaps = [];
  let cur = null, gap = null;
  for (const l of lines) {
    if (l.role === 'GM') {
      if (cur && !gap) { cur.lines.push({ i: l.i, name: l.name, text: l.text }); continue; } // 바로 이어진 GM 줄
      if (cur) { gaps.push({ lines: gap || [], relation: '', conf: 0 }); gap = null; }
      cur = { id: runs.length, lines: [{ i: l.i, name: l.name, text: l.text }], type: 'other', sit: 'etc' };
      runs.push(cur);
    } else if (cur) {
      if (!gap) gap = [];
      gap.push({ i: l.i, who: l.name, text: l.text, tag: DICE.test(l.text) ? 'roll_result' : '' });
    }
  }
  if (cur) gaps.push({ lines: gap || [], relation: 'end', conf: 1 }); // 마지막 틈(로그 끝)
  return { runs, gaps };
}
const runText = (r, n) => clip(r.lines.map((x) => x.text).join(' '), n);

// ---------- 2) AI로 틈 판단 (여러 틈을 한 번에) ----------
// batchFn(items) → [{id, prev_type, prev_sit, tags:[{i,tag}], relation, conf}]  (L.flowBatch)
async function analyze(lines, o) {
  const { runs, gaps } = buildRuns(lines);
  const items = runs.map((r, k) => ({
    id: k, prev: runText(r, 420),
    gap: gaps[k].lines.slice(0, 14).map((g) => ({ i: g.i, who: g.who, text: clip(g.text, 120) })),
    next: runs[k + 1] ? runText(runs[k + 1], 320) : '',
  }));
  const size = o.batch || 12, groups = [];
  for (let k = 0; k < items.length; k += size) groups.push(items.slice(k, k + size));
  let done = 0; const results = new Map();
  const conc = o.concurrency || 2; let next = 0, err = null;
  async function worker() {
    while (next < groups.length && !err && !(o.shouldStop && o.shouldStop())) {
      const g = groups[next++];
      try { const r = await o.batchFn(g); (r || []).forEach((x) => results.set(Number(x.id), x)); }
      catch (e) { err = e; return; }
      done += g.length; if (o.onProgress) o.onProgress(done, items.length);
    }
  }
  await Promise.all(Array.from({ length: Math.min(conc, groups.length) }, worker));
  if (err) throw err;
  runs.forEach((r, k) => {
    const x = results.get(k) || {};
    r.type = gmType(x.prev_type); r.sit = x.prev_sit || 'etc';
    const g = gaps[k], tagOf = new Map((Array.isArray(x.tags) ? x.tags : []).map((t) => [Number(t.i), t.tag]));
    g.lines.forEach((l) => { const t = tagOf.get(l.i); l.tag = l.tag === 'roll_result' ? 'roll_result' : (TAGS.includes(t) ? t : 'chat'); l.known = tagOf.has(l.i); });
    if (g.relation !== 'end') {
      g.relation = RELS.includes(x.relation) ? x.relation : 'new';
      g.conf = RELS.includes(x.relation) ? Math.max(0, Math.min(1, Number(x.conf) || 0)) : 0.3; // AI가 답을 못 준 틈은 확신 낮음 → 통계에서 제외
    }
  });
  return { id: o.id || sha(lines.map((l) => l.text).join('|')).slice(0, 10), label: o.label || '', scenario: o.scenario || '', at: Date.now(), runs, gaps, fixes: {} };
}

// ---------- 3) 덩어리 만들기 + 기록 뽑기 ----------
function reactionOf(lines) {
  const di = lines.findIndex((l) => DEMAND.has(l.tag));
  if (di >= 0) { const t = lines[di].tag; return { kind: t === 'roll_result' ? 'roll' : t, lag: di + 1, interj: di, text: lines[di].text }; }
  if (lines.some((l) => l.tag === 'pc_rp' || l.tag === 'pc_talk')) return { kind: 'pc', lag: lines.length, interj: lines.length, text: '' };
  if (lines.length) return { kind: 'chat', lag: lines.length, interj: lines.length, text: '' };
  return { kind: 'none', lag: 0, interj: 0, text: '' };
}
function derive(an, o = {}) {
  const lowConf = o.lowConf != null ? o.lowConf : DEFAULTS.lowConf;
  const last = an.runs.length - 1, chunks = [];
  let cur = null;
  for (let k = 0; k <= last; k++) {
    if (!cur) { cur = { id: chunks.length, runs: [k], inter: [], initiated: false }; chunks.push(cur); }
    const g = an.gaps[k], rel = an.fixes[k] || g.relation;
    if (k < last && rel === 'continue') { cur.runs.push(k + 1); cur.inter.push(...g.lines); (cur.joins = cur.joins || []).push({ gap: k, lines: g.lines, conf: an.fixes[k] ? 1 : g.conf }); continue; }
    cur.reaction = reactionOf(g.lines); cur.gap = k; cur.rel = rel; cur.lines = g.lines;
    cur.conf = an.fixes[k] ? 1 : g.conf; cur.uncertain = !an.fixes[k] && rel !== 'end' && g.conf < lowConf;
    cur.answered = rel === 'answers';
    const demand = g.lines.some((l) => DEMAND.has(l.tag));
    cur = null;
    if (k < last) { const nx = { id: chunks.length, runs: [k + 1], inter: [], initiated: rel === 'new' && !demand }; chunks.push(nx); cur = nx; }
  }
  chunks.forEach((c) => {
    const lr = an.runs[c.runs[c.runs.length - 1]];
    c.type = lr.type; c.sit = lr.sit;
    c.text = c.runs.map((k) => runText(an.runs[k], 200)).join(' / ');
  });
  return chunks;
}
function toRecords(an, chunks, scrub, o = {}) {
  const sc = scrub || ((x) => x);
  return chunks.filter((c) => c.reaction && !(c.rel === 'end' && c.reaction.kind === 'none')).map((c) => ({
    key: `${an.id}:${c.id}`, from: an.id, scenario: an.scenario, gm_type: c.type, sit: c.sit, gm: sc(clip(c.text, 120)),
    reaction: c.reaction.kind, lag: c.reaction.lag, interj: c.reaction.interj, request: sc(clip(c.reaction.text, 80)),
    answered: !!c.answered, initiated: !!c.initiated, conf: Math.round((c.conf || 0) * 100) / 100, uncertain: !!c.uncertain,
  }));
}

// ---------- 4) 통계 · 예측 ----------
const median = (a) => { if (!a.length) return 0; const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
function tally(recs) {
  const n = recs.length, c = { request: 0, question: 0, roll: 0, pc: 0, chat: 0, none: 0 };
  recs.forEach((r) => { c[r.reaction] = (c[r.reaction] || 0) + 1; });
  const frac = (k) => (n ? c[k] / n : 0);
  const init = recs.filter((r) => r.initiated).length;
  return { n, counts: c, dist: Object.fromEntries(Object.keys(c).map((k) => [k, frac(k)])), demand: frac('request') + frac('question') + frac('roll'), pc: frac('pc'), initiated: n ? init / n : 0, lag: median(recs.filter((r) => r.lag).map((r) => r.lag)) };
}
function statsTable(records) {
  const ok = records.filter((r) => !r.uncertain);
  const by = {};
  ok.forEach((r) => { (by[r.gm_type] = by[r.gm_type] || []).push(r); });
  return { total: records.length, used: ok.length, uncertain: records.length - ok.length, rows: Object.entries(by).map(([t, rs]) => ({ type: t, label: GM_TYPES[t] || t, ...tally(rs) })).sort((a, b) => b.n - a.n), all: tally(ok) };
}
// 이 유형(+상황)의 GM 발언 뒤에 PL이 무엇을 할지: 표본이 minN 미만이면 null
function predict(records, type, sit, minN) {
  const ok = records.filter((r) => !r.uncertain && r.gm_type === type);
  const bySit = sit && sit !== 'etc' ? ok.filter((r) => r.sit === sit) : [];
  const use = bySit.length >= minN ? bySit : ok;
  if (use.length < minN) return null;
  return { type, sit: use === bySit ? sit : '', scope: use === bySit ? 'type+sit' : 'type', ...tally(use) };
}

// ---------- 저장소 ----------
function create(dir) {
  const FILE = path.join(dir, 'flow.json'), LOGS = path.join(dir, 'flow-logs');
  let db = null;
  function load() {
    if (db) return db;
    try { db = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { db = null; }
    if (!db || !Array.isArray(db.records)) db = { app: 'gm-assistant', type: 'flow', version: 1, settings: {}, records: [], logs: [] };
    if (!Array.isArray(db.logs)) db.logs = [];
    return db;
  }
  function save() { try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(FILE, JSON.stringify(db)); } catch (e) { console.error('흐름 저장 실패:', e.message); } }
  const logFile = (id) => path.join(LOGS, String(id).replace(/[^\w-]/g, '') + '.json');
  const api = {
    settings() { return { ...DEFAULTS, ...(load().settings || {}) }; },
    setSettings(b) {
      const s = load().settings; const num = (v, lo, hi, d) => { const x = Number(v); return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : d; };
      const cur = api.settings();
      if (b.enabled != null) s.enabled = !!b.enabled;
      if (b.minN != null) s.minN = Math.round(num(b.minN, 3, 100, cur.minN));
      if (b.prefetchMin != null) s.prefetchMin = num(b.prefetchMin, 0.3, 1, cur.prefetchMin);
      save(); return api.settings();
    },
    records() { return load().records; },
    logs() { return load().logs.slice().reverse(); },
    // 분석 결과를 저장하고 기록을 (그 로그 몫만) 교체한다
    put(an, scrub) {
      const d = load();
      fs.mkdirSync(LOGS, { recursive: true }); fs.writeFileSync(logFile(an.id), JSON.stringify(an));
      api.rebuild(an, scrub);
      d.logs = d.logs.filter((x) => x.id !== an.id);
      d.logs.push({ id: an.id, label: an.label, scenario: an.scenario, at: an.at, runs: an.runs.length });
      save();
    },
    rebuild(an, scrub) {
      const d = load(); const chunks = derive(an, { lowConf: api.settings().lowConf });
      d.records = d.records.filter((r) => r.from !== an.id).concat(toRecords(an, chunks, scrub)).slice(-20000);
      save(); return chunks;
    },
    getLog(id) { try { return JSON.parse(fs.readFileSync(logFile(id), 'utf8')); } catch (e) { return null; } },
    saveLog(an) { fs.mkdirSync(LOGS, { recursive: true }); fs.writeFileSync(logFile(an.id), JSON.stringify(an)); },
    removeLog(id) {
      const d = load(); d.logs = d.logs.filter((x) => x.id !== id); d.records = d.records.filter((r) => r.from !== id); save();
      try { fs.unlinkSync(logFile(id)); } catch (e) { /* 없음 */ } return true;
    },
    stats() { return statsTable(load().records); },
    predict(type, sit) { const s = api.settings(); return s.enabled ? predict(load().records, type, sit, s.minN) : null; },
    // 고치기에 쓸 최근 예시(AI 프롬프트 예시용): 사용자가 고친 틈
    examples(max = 4) { const d = load(); return (d.fixExamples || []).slice(-max); },
    addExample(ex) { const d = load(); d.fixExamples = (d.fixExamples || []).concat(ex).slice(-12); save(); },
    clear() { db = { app: 'gm-assistant', type: 'flow', version: 1, settings: load().settings, records: [], logs: [] }; save(); },
  };
  return api;
}

module.exports = { create, buildRuns, analyze, derive, toRecords, statsTable, predict, tally, GM_TYPES, REACTIONS, TAGS, TAG_KO, REL_KO, RELS, DEFAULTS, DICE };
