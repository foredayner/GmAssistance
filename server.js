// TRPG GM 보조 서버 (의존성 없음, Node 18+)
const http = require('http');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const L = require('./llm');
const R = require('./review');
const P = require('./profiles');
const C = require('./criteria');
const S = require('./saves');
const I = require('./ingest');
const RP = require('./replay');
const CS = require('./cases');
const FIT = require('./fit');
const HD = require('./handout');

const PORT = process.env.PORT || 3000;
const DEBOUNCE_MS = Number(process.env.DEBOUNCE_MS || 2500);
// 롤링 요약 시점: 시나리오(고정·캐시되는 앞부분)를 뺀 "매번 새로 들어가는 부분"(요약+상태+로그)이 COMPACT_DYN을 넘으면 요약한다.
// 시나리오가 커도 요약이 계속 도는 일이 없도록 시나리오는 세지 않는다. 다만 전체가 COMPACT_AT(Haiku 10만 구간 회피)를 넘으면 요약할 만큼(4000토큰) 쌓였을 때 요약한다.
const COMPACT_DYN = Number(process.env.COMPACT_DYN || 30000);
const COMPACT_AT = Number(process.env.COMPACT_AT || 90000);
const KEEP = 10; // 요약 후에도 원문으로 남기는 최근 로그 줄 수
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const SAVE_FILE = path.join(DATA_DIR, 'session.json');
const FLOW = require('./flow');
const FLOWDB = FLOW.create(DATA_DIR); // 대화 흐름 학습(GM 응답 → PL 반응) 기록
const AD = require('./adopt');
const CASES = CS.create(DATA_DIR);
const ADOPT = AD.create(DATA_DIR, () => FIT.cfg().adopt); // 칸별 채택 기록 (적합도의 채택률 계수 · 재생 보고서)
const casesCtxFor = (exclude) => { const c = CASES.context(state, exclude); return { ...c, notes: CASES.activeNotes(), adopt: ADOPT.estimate(c.sit, exclude) }; }; // 사례집·스타일 노트 (data 폴더라 업데이트해도 유지)

const emptyMemory = () => ({ summary: '', npc_attitudes: [], pl_actions: [], open_threads: [], upto: 0 });
const z = () => ({ input: 0, cacheRead: 0, cacheWrite: 0, output: 0, n: 0, ms: 0 }); // n: 호출 수, ms: 응답 시간 합
const emptyUsage = () => ({ read: z(), write: z(), compact: z() });

const state = {
  scenario: JSON.parse(fs.readFileSync(path.join(__dirname, 'sample-scenario.json'), 'utf8')),
  log: [],
  decisions: [], // GM이 채택한 연출 (요약해도 지우지 않는다)
  suggestions: null,
  scenarioRaw: '', // 구조화에 쓴 시나리오 원문 (근거 문장 대조용)
  scenarioIssues: [], // 검수 결과(근거 불일치·누락·모순)
  profiles: P.emptyProfiles(), // 성향표 (PL별·GM)
  sigIdx: 0, // 성향 신호를 이미 읽은 로그 위치
  hand: HD.fresh(), // 핸드아웃 상태 {given, facts, improv, lastOfferAt, seq}
  ledger: [], // 세션 중 GM이 실제로 말해 확정된 사실 장부 {id,text,status:confirmed|pending}
  sceneHint: null, // GM 묘사로 감지된 씬 이동 제안
  placeHint: null, // GM 묘사로 감지된 '시나리오에 없는 새 장소' 제안 {name, desc, from}
  linger: null, // 같은 씬에 오래 머문 정도 {sid, n, noProg, maxProg, level}
  devTurns: 0, // 시나리오 줄기에서 벗어난 상태가 이어진 읽기 횟수
  detectInfo: null, // 마지막 GM 발화 감지 결과(화면 안내줄)
  lastDetect: null, // 취소/강제 반영용 (저장하지 않음)
  reader: null, // 읽기 단계 결과(상황/진행도/단서/반복/분위기)
  memory: emptyMemory(),
  settings: { chaos: 30, auto: true, pinned: false, sceneAuto: 'off', sceneLinked: true, prefetch: 'advance', voiceFix: true, pressure: 'normal', deviation: 'balanced', placeAuto: false },
  qual: { offers: [], streak: {} }, // 겹침 방지용 직전 선택지 / 칸별 연속 미채택 횟수
  pf: null, pfStats: { tried: 0, used: 0, dropped: 0 }, // 미리 만들기
  sceneMoved: null, // 자동 이동한 기록 {from,to,name,at} (되돌리기용, 저장하지 않음)
  lastMoveAt: 0,
  usage: emptyUsage(),
  busy: false,
  lastPrompt: 0, lastDyn: 0, // 직전 읽기의 전체 입력 / 시나리오를 뺀 입력 (토큰)
};

// 기본 샘플의 원문/검수 결과
try { state.scenarioRaw = fs.readFileSync(path.join(__dirname, 'sample-scenario.txt'), 'utf8'); } catch { /* 없으면 생략 */ }
R.normalize(state.scenario);
state.scenarioIssues = R.review(state.scenario, state.scenarioRaw);

// ---------- 저장/복원 ----------
const SAVED = ['scenario', 'log', 'decisions', 'memory', 'settings', 'usage', 'reader', 'suggestions', 'scenarioRaw', 'scenarioIssues', 'ledger', 'profiles', 'sigIdx', 'hand'];
if (process.env.NEW !== '1') {
  try { const d = JSON.parse(fs.readFileSync(SAVE_FILE, 'utf8')); SAVED.forEach((k) => { if (d[k] != null) state[k] = d[k]; }); }
  catch { /* 저장본 없음 */ }
  if (state.suggestions && state.suggestions.partial) state.suggestions = null; // 쓰다 멈춘 선택지는 버린다
}
const cleanMap = (m) => { const o = {}; if (m && typeof m === 'object') for (const [k, v] of Object.entries(m).slice(0, 200)) if (['GM', 'PL', 'ignore'].includes(v)) o[String(k).slice(0, 40)] = v; return o; };
state.settings.speakerMap = cleanMap(state.settings.speakerMap);
state.settings.ingest = I.cfgOf(state.settings.ingest);
HD.ensure(state);
state.profiles = P.migrate(state.profiles); // 옛 축 구성의 저장본이면 PL 성향값 초기화
let saveTimer;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    try {
      fs.mkdirSync(DATA_DIR, { recursive: true });
      fs.writeFileSync(SAVE_FILE, JSON.stringify(Object.fromEntries(SAVED.map((k) => [k, state[k]]))));
    } catch (e) { console.error('저장 실패:', e.message); }
  }, 300);
}

// ---------- SSE ----------
const clients = new Set();
function broadcast(event, data) {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const c of clients) c.write(msg);
}
const SLOT_KO = { safe: '안전', advance: '전진', hint: '힌트', twist: '변주' };
const slotKo = (o) => SLOT_KO[o && o.slot] || (o && o.type) || 'GM'; // 칸 이름(화면에는 안 보이고 로그·결정 기록용). 옛 저장본은 type을 쓴다
// ---------- 설정 탭: options.json 을 화면에서 읽고 쓴다(검증 후 저장, 저장 즉시 반영) ----------
const SETTINGS_SCHEMA = require('./settings-schema');
const OPT_FILE = path.join(__dirname, 'options.json'), OPT_DEF = path.join(__dirname, 'options.default.json');
const optGet = (o, p) => p.split('.').reduce((a, k) => (a == null ? undefined : a[k]), o);
const optSet = (o, p, v) => { const ks = p.split('.'); let a = o; for (const k of ks.slice(0, -1)) { if (typeof a[k] !== 'object' || a[k] == null) a[k] = {}; a = a[k]; } a[ks[ks.length - 1]] = v; };
const readJsonFile = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
function writeOptions(d) { const tmp = OPT_FILE + '.tmp'; fs.writeFileSync(tmp, JSON.stringify(d, null, 2)); fs.renameSync(tmp, OPT_FILE); }
function optItem(p) { for (const g of SETTINGS_SCHEMA.groups()) { const it = g.items.find((x) => x.src === 'opt' && x.path === p); if (it) return it; } return null; }
function coerceOpt(it, v) {
  if (it.type === 'bool') return v === true || v === 'true';
  if (it.type === 'num') { const n = Number(v); if (!Number.isFinite(n)) throw new Error('숫자가 아니에요'); const c = Math.max(it.min, Math.min(it.max, n)); const dp = (String(it.step).split('.')[1] || '').length; return Number(c.toFixed(dp + 1)); }
  if (it.type === 'multi') { const ok = new Set(it.options.map((o) => o.v)); return (Array.isArray(v) ? v : []).map(String).filter((x) => ok.has(x)); }
  throw new Error('지원하지 않는 항목이에요');
}
function settingsPayload() {
  const cur = FIT.cfg(), def = (() => { try { return readJsonFile(OPT_DEF); } catch (e) { return {}; } })();
  return { groups: SETTINGS_SCHEMA.groups().map((g) => ({ ...g, items: g.items.map((it) => it.src === 'state' ? { ...it, value: state.settings[it.path] != null ? state.settings[it.path] : it.def } : { ...it, value: optGet(cur, it.path), def: optGet(def, it.path) }) })) };
}
const publicState = () => { const { lastDetect, casesCtx, partyCtx, ...rest } = state; return { ...rest, hand: HD.view(state), ingest: ingestView(), profiles: P.view(state.profiles), profileMeta: { ...P.META, criteria: C.get() }, mock: L.MOCK, models: { read: L.READ_MODEL, write: L.WRITE_MODEL } }; };
function addUsage(role, u) {
  const t = state.usage[role];
  t.input += u.input; t.cacheRead += u.cacheRead; t.cacheWrite += u.cacheWrite; t.output += u.output;
  t.n = (t.n || 0) + 1; t.ms = (t.ms || 0) + (u.ms || 0);
}
// 사용량 요약: 캐시 적중 비율(캐시에서 읽은 입력 ÷ 전체 입력)과 호출당 평균 응답 시간
function usageStat(t) {
  const total = t.input + t.cacheRead + t.cacheWrite;
  return { n: t.n || 0, input: t.input, cacheRead: t.cacheRead, cacheWrite: t.cacheWrite, output: t.output, total, hit: total ? Math.round(100 * t.cacheRead / total) : null, avgMs: t.n ? Math.round((t.ms || 0) / t.n) : null };
}


// ---------- 핸드아웃 ----------
const wantWiki = (t) => /나무\s*위키|위키|wiki|백과/i.test(String(t || '')); // 요청에 위키 스타일이 있으면 AI가 고르게 두지 않고 위키 틀로 고정
async function genHandoutBody(id, revise) {
  const f = HD.find(state, id); if (!f || HD.BUSY.has(id)) return;
  HD.BUSY.add(id); HD.ERR.delete(id); broadcast('hand', HD.view(state));
  try {
    const h = f.h;
    if (revise ? wantWiki(revise) : wantWiki(h.brief)) h.kind = '위키';
    const r = await L.handoutBody(state, { title: h.title, kind: h.kind, brief: h.brief || (h.gives || []).join(' '), when: h.when, gives: h.gives, hides: h.hides, revise, previous: h.body });
    addUsage('write', r.usage);
    h.body = r.body; if (revise) { if (r.meta && Object.keys(r.meta).length) h.meta = { ...r.meta, ...(h.meta || {}) }; if (r.wear != null && h.wear == null) h.wear = r.wear; } else { if (r.meta && Object.keys(r.meta).length) h.meta = r.meta; else delete h.meta; if (r.wear != null) h.wear = r.wear; else delete h.wear; } // 고쳐 쓸 때는 GM이 정한 칸·낡음을 유지한다
    if (r.title && (!h.title || h.title === '핸드아웃')) h.title = r.title;
    if (r.kind && (!h.kind || h.kind === '기타') && !wantWiki(revise || h.brief)) h.kind = r.kind;
    if (f.origin === 'scn' && !revise) h.draft = true;
    const H = HD.ensure(state); if (r.new_facts && r.new_facts.length) H.facts[id] = r.new_facts; else delete H.facts[id];
  } catch (e) { HD.ERR.set(id, String(e.message || e)); }
  HD.BUSY.delete(id); broadcast('hand', HD.view(state)); save();
}

// ---------- GM 발화 감지 (선택지 채택 / 독자 진행 / 잡담, 새 사실, 씬 이동) ----------
const GM_DEBOUNCE_MS = Number(process.env.GM_DEBOUNCE_MS || 1500);
const CONF_MIN = Number(process.env.CONF_MIN || 0.6); // 이 확신 이상이면 진행으로 반영, 미만이면 보류
const FACT_MIN = Number(process.env.FACT_MIN || 0.7); // 이 확신 이상이면 장부에 확정, 미만이면 확인 필요
const DEGREE_KO = { exact: '거의 그대로', modified: '변형해서', partial: '일부만' };
const uid = () => Math.random().toString(36).slice(2, 8);
let gmPending = [];
let gmTimer = null;
let detectP = Promise.resolve();

function scheduleDetect() {
  clearTimeout(gmTimer);
  gmTimer = setTimeout(() => { detectP = runDetect(); }, GM_DEBOUNCE_MS);
}
async function runDetect() {
  const msgs = gmPending.splice(0);
  if (!msgs.length) return;
  try {
    const r = await L.detectGM(state, msgs);
    addUsage('read', r.usage);
    applyFixes(r.result.fixes, 'detect'); markChecked(r.checked);
    applyDetection(msgs, r.result, false);
    broadcast('usage', state.usage);
  } catch (e) { console.error('감지 실패:', e.message); }
}

function applyDetection(msgs, d, force) {
  const text = msgs.map((m) => m.text).join(' ');
  const opts = (state.suggestions && !state.suggestions.partial && state.suggestions.options) || []; // 스트리밍 중(순서가 바뀔 수 있음)에는 채택으로 보지 않는다
  const opt = d.kind === 'adopt' ? opts[d.option_index] : null;
  const progress = d.kind === 'adopt' || d.kind === 'own';
  const ld = { d, msgs, applied: false, undo: { decision: null, facts: [], adopted: false, caseId: null } };
  if (progress && (force || d.confidence >= CONF_MIN)) {
    ld.applied = true;
    msgs.forEach((m) => { m.kind = 'pick'; }); // 반복 횟수 기준점(이후 PL 행동부터 다시 셈)
    ld.undo.decision = `[${opt ? slotKo(opt) : 'GM'}] ${text.slice(0, 160)}`; // 선택지 원문이 아니라 GM이 실제로 말한 내용
    state.decisions.push(ld.undo.decision);
    ld.undo.adoptId = noteChoice(opt);
    ld.undo.caseId = saveCase(d, opt, text); // 사례집에 한 쌍 저장 (되돌리면 같이 지워짐)
    if (opt && state.suggestions) {
      state.suggestions.adopted = { index: d.option_index, degree: d.degree || 'modified' };
      ld.undo.adopted = true;
      broadcast('suggestions', state.suggestions);
    }
    state.settings.pinned = false;
    broadcast('settings', state.settings);
  }
  let conf = 0, pend = 0;
  const loose = (x) => String(x).replace(/[\s.,。·"'“”]/g, '');
  (d.new_facts || []).forEach((f) => {
    if (state.ledger.some((x) => loose(x.text) === loose(f.text))) return; // 이미 장부에 있는 사실은 중복 추가하지 않음
    const status = ld.applied && f.confidence >= FACT_MIN ? 'confirmed' : 'pending';
    const item = { id: uid(), text: f.text, status, at: Date.now() };
    state.ledger.push(item); ld.undo.facts.push(item.id);
    if (status === 'confirmed') conf++; else pend++;
  });
  if (ld.applied) applyGmSignals(d, text);
  if (d.kind !== 'chat') { state.lastGm = { type: d.gm_type || 'other', sit: state.reader && state.reader.sit, at: Date.now() }; flowAfterGm(); }
  if (ld.applied && progress && state.reader && state.reader.pending) { ld.undo.pending = state.reader.pending; state.reader.pending = ''; broadcast('reader', state.reader); } // GM이 답했으니 미응답 선언은 해소
  const pct = Math.round(d.confidence * 100);
  let t;
  if (ld.applied && opt) t = `✓ 선택지「${opt.title || 'GM'}」을(를) ${DEGREE_KO[d.degree] || '변형해서'} 사용한 것으로 감지했어요 (확신 ${pct}%)`;
  else if (ld.applied) t = `✓ GM이 직접 진행한 것으로 감지했어요 (확신 ${pct}%)${d.summary ? ' — ' + d.summary : ''}`;
  else if (progress) t = `⚠ 확신이 낮아 반영을 보류했어요 (${pct}%)${d.summary ? ': ' + d.summary : ''}`;
  else t = '진행과 무관한 발화로 판단했어요.';
  if (conf + pend) t += ` · 새 사실 ${conf + pend}건 (확정 ${conf} / 확인 필요 ${pend})`;
  state.lastDetect = ld;
  state.detectInfo = { text: t, applied: ld.applied, kind: d.kind };
  if (d.scene_move && d.scene_move !== state.scenario.current_scene) {
    const sc = state.scenario.scenes.find((x) => x.id === d.scene_move);
    if (sc) handleSceneMove(sc, d, ld.applied);
  } else if (d.new_place) {
    const lo = (t) => String(t).replace(/\s+/g, '').toLowerCase(), pn = lo(d.new_place.name);
    const known = state.scenario.scenes.find((x) => x.id !== state.scenario.current_scene && lo(x.name || '') && (lo(x.name).includes(pn) || pn.includes(lo(x.name)))); // 이미 있는 씬(임시 씬 포함)이면 씬 이동으로 본다
    if (known) handleSceneMove(known, d, ld.applied); else handlePlace(d.new_place, d, ld.applied);
  }
  if (ld.applied && d.gm_type === 'event' && state.linger) state.linger.noProg = 0; // GM이 사건을 진행했으면 오래 머문 카운트를 초기화
  broadcast('detect', state.detectInfo);
  broadcast('ledger', state.ledger);
  save();
}

// 사례집에 "상황 / 고른 선택 / GM의 실제 대처" 한 쌍을 저장한다. 고유명사는 역할로 바꿔 저장.
function saveCase(d, opt, gmText) {
  try {
    if (rpActive() && !rp.opts.learn) return null;
    const c = d.case;
    if (!c || !c.gm) return null;
    const sc = String((state.scenario && state.scenario.title) || '');
    const id = CASES.add({
      scenario: sc, sit: state.reader && state.reader.sit, situation: CS.scrub(state, c.situation || (state.reader && state.reader.situation) || ''),
      chosen: opt ? CS.scrub(state, c.chosen || opt.title) : '', slot: opt && opt.slot, gm: CS.scrub(state, c.gm),
      miss: d.kind === 'own', src: rpActive() ? 'replay' : 'live', from: rpActive() ? rp.logId : 'live',
      key: crypto.createHash('sha1').update(sc + '|' + String(gmText).replace(/\s+/g, ' ').trim().slice(0, 200)).digest('hex'),
    });
    if (id && rpActive()) rp.caseCount = (rp.caseCount || 0) + 1;
    return id;
  } catch (e) { console.error('사례 저장 실패:', e.message); return null; }
}

// 오래 머묾·줄기 이탈 추적: 같은 씬에서 진행도가 오르지 않은 채 PL 행동 선언이 이어진 횟수 → 압박 단계(0·1·2)
function updateLinger(r) {
  const LG = FIT.cfg().linger || {}, sid = state.scenario.current_scene, st = r.state || {};
  if (!state.linger || state.linger.sid !== sid) state.linger = { sid, n: 0, noProg: 0, maxProg: -1, level: 0 };
  const L0 = state.linger;
  if (r.is_action) {
    L0.n++;
    const pg = Number(st.progress) || 0;
    if (L0.maxProg < 0) L0.maxProg = pg;
    else if (pg >= L0.maxProg + (LG.minGain != null ? LG.minGain : 3)) { L0.maxProg = pg; L0.noProg = 0; } else L0.noProg++;
  }
  const mult = { low: 1.5, normal: 1, high: 0.7 }[state.settings.pressure || 'normal'];
  const rep = Number(st.repeat) || 0;
  if (!mult) L0.level = 0;
  else L0.level = (L0.noProg >= (LG.strongAfter || 14) * mult || rep >= Math.round((LG.strongRepeat || 5) * mult)) ? 2
    : (L0.noProg >= (LG.weakAfter || 8) * mult || rep >= Math.round((LG.weakRepeat || 3) * mult)) ? 1 : 0;
  state.devTurns = st.dev && st.dev !== 'none' ? (state.devTurns || 0) + 1 : 0;
  if (state.reader) { state.reader.linger = L0.level; state.reader.lingerTurns = L0.noProg; state.reader.devTurns = state.devTurns; }
}

// 장면 이동 감지 처리: 자동 이동(설정을 켰고, 확신이 높고, 연결된 씬이며, 방금 이동하지 않았을 때) 또는 이동 제안
function handleSceneMove(sc, d, applied) {
  const cur = state.scenario.scenes.find((x) => x.id === state.scenario.current_scene);
  const ex = cur && (cur.exits || []).find((e) => e.to === sc.id);
  const linked = !!ex;
  const hint = { id: sc.id, name: sc.name || sc.id, linked, condition: ex ? ex.condition || '' : '', note: '' };
  const SO = FIT.cfg().scene || {};
  const need = state.settings.sceneLinked !== false;
  const cool = Date.now() - (state.lastMoveAt || 0) < (SO.cooldownSec || 120) * 1000;
  if (state.settings.sceneAuto === 'high' && applied && !rpActive()) {
    if (d.confidence < (SO.autoMin || 0.8)) hint.note = '확신이 낮아 자동 이동하지 않고 제안만 해요';
    else if (need && !linked) hint.note = '시나리오상 연결되지 않은 이동이라 자동 이동하지 않았어요';
    else if (cool) hint.note = '방금 이동해서 자동 이동하지 않고 제안만 해요';
    else { autoMove(hint); return; }
  } else if (!linked) hint.note = '시나리오상 연결되지 않은 이동이에요';
  state.sceneHint = hint; broadcast('scenehint', hint);
}
// 시나리오에 없는 새 장소: 제안 카드를 띄우거나(기본) 설정이 켜져 있으면 바로 임시 씬으로 추가한다
function handlePlace(np, d, applied) {
  const hint = { name: np.name, desc: np.desc || '', from: state.scenario.current_scene, at: Date.now() };
  if (state.settings.placeAuto && applied && !rpActive() && d.confidence >= ((FIT.cfg().scene || {}).autoMin || 0.8)) { addTempScene(hint); return; }
  state.placeHint = hint; broadcast('placehint', hint);
}
function findRejoinId(fromId) { // 임시 씬에서 돌아갈 시나리오의 다음 목표 씬
  const sc = state.scenario, lo = (t) => String(t).replace(/\s+/g, '').toLowerCase();
  const nm = state.reader && state.reader.rejoin ? lo(state.reader.rejoin) : '';
  if (nm) { const f = sc.scenes.find((x) => !x.temp && lo(x.name || '') && (lo(x.name).includes(nm) || nm.includes(lo(x.name)))); if (f && f.id !== fromId) return f.id; }
  const from = sc.scenes.find((x) => x.id === fromId);
  const ex = from && (from.exits || []).find((e) => { const t = sc.scenes.find((x) => x.id === e.to); return t && !t.temp && e.to !== fromId; });
  return ex ? ex.to : null;
}
function addTempScene(h) {
  const sc = state.scenario, fromId = h.from && sc.scenes.some((x) => x.id === h.from) ? h.from : sc.current_scene;
  const used = new Set(sc.scenes.map((x) => x.id)); let n = 1; while (used.has('x' + n)) n++;
  const id = 'x' + n, rejoin = findRejoinId(fromId), exits = [{ to: fromId, condition: '원래 장소로 복귀' }];
  if (rejoin && rejoin !== fromId) exits.push({ to: rejoin, condition: '시나리오의 다음 목표' });
  sc.scenes.push({ id, name: h.name, description: h.desc || '', temp: true, clues: [], exits, default_response: '', red_herrings: [], pacing_hint: '임시 씬(GM이 즉흥으로 만든 장소): 세부는 간단히 정하고, 시나리오의 다음 목표로 이어지게 한다' });
  const text = `임시 장소「${h.name}」` + (h.desc ? `: ${h.desc}` : '');
  const lz = (x) => String(x).replace(/[\s.,。·"'“”]/g, '');
  if (!state.ledger.some((x) => lz(x.text) === lz(text))) state.ledger.push({ id: uid(), text, status: 'confirmed', at: Date.now() });
  sc.current_scene = id; state.lastMoveAt = Date.now(); state.placeHint = null;
  state.sceneMoved = { from: fromId, to: id, name: h.name, at: Date.now() };
  broadcast('scenario', sc); broadcast('placehint', null); broadcast('scenemoved', state.sceneMoved); broadcast('ledger', state.ledger); save();
}
function autoMove(hint) {
  const from = state.scenario.current_scene;
  state.scenario.current_scene = hint.id; state.lastMoveAt = Date.now();
  state.sceneHint = null; state.sceneMoved = { from, to: hint.id, name: hint.name, at: Date.now() };
  broadcast('scenario', state.scenario); broadcast('scenehint', null); broadcast('scenemoved', state.sceneMoved);
}

function undoDetection(ld) {
  if (!ld.applied) return;
  const u = ld.undo;
  if (u.caseId) CASES.remove(u.caseId);
  if (u.adoptId) ADOPT.remove(u.adoptId);
  const di = state.decisions.lastIndexOf(u.decision);
  if (di >= 0) state.decisions.splice(di, 1);
  if (u.adopted && state.suggestions) { delete state.suggestions.adopted; broadcast('suggestions', state.suggestions); }
  state.ledger = state.ledger.filter((f) => !u.facts.includes(f.id));
  ld.msgs.forEach((m) => { delete m.kind; });
  if (u.pending && state.reader && !state.reader.pending) { state.reader.pending = u.pending; broadcast('reader', state.reader); } // 되돌리면 미응답 선언도 복구
  ld.applied = false; ld.undo = { decision: null, facts: [], adopted: false, caseId: null };
  state.detectInfo = { text: '감지를 취소했어요. (선택지·장부 반영을 되돌렸어요)', applied: false, kind: 'undone' };
  broadcast('detect', state.detectInfo); broadcast('ledger', state.ledger); save();
}
function forceDetection(ld) {
  if (ld.applied) return;
  state.ledger = state.ledger.filter((f) => !ld.undo.facts.includes(f.id));
  applyDetection(ld.msgs, { ...ld.d, confidence: 1 }, true);
}

// ---------- 성향 갱신 (읽기 신호 / GM 발화 감지) ----------
// 이름 또는 별칭(예: PC 이름)으로 플레이어 찾기
function findKey(name) {
  const PRO = state.profiles;
  if (PRO.players[name]) return name;
  for (const [k, p] of Object.entries(PRO.players)) if ((p.aliases || []).includes(name)) return k;
  return null;
}

// 읽기 모델이 보고한 기준 id(hits)를 성향표에 반영: 점수 계산은 여기서 (근거 횟수별 학습 속도, 잠긴 축 제외)
function applyHits(hits) {
  const PRO = state.profiles;
  const by = {};
  (hits || []).forEach((h) => {
    const name = String(h.who || '').trim();
    if (!name || name === 'PL') return; // 이름 없는 발언은 누구의 성향인지 알 수 없어 건너뜀
    (by[name] = by[name] || []).push(h);
  });
  let changed = false;
  for (const [name, list] of Object.entries(by)) {
    const key = findKey(name) || name;
    const p = PRO.players[key] || (PRO.players[key] = P.newProfile(name, 'PL', 'auto'));
    const used = C.applyLive(p, list, (h) => h.i, P.clamp);
    p.count += 1; changed = true;
    used.forEach((h) => { if (h.q) p.evidence = [...p.evidence, { text: `[${h.c.id}] ${h.q}`, at: Date.now() }]; });
    p.evidence = p.evidence.slice(-8);
  }
  if (changed) { broadcast('profiles', P.view(PRO)); save(); }
}

function applyGmSignals(d, text) {
  const gm = state.profiles.gm;
  const step = (k, v) => { if (v && !gm.locks[k]) gm.axes[k] = P.clamp(gm.axes[k] + v); };
  if (d.kind === 'adopt') step('fi', d.degree === 'exact' ? -2 : d.degree === 'modified' ? -1 : 0); else step('fi', 2); // 채택=충실, 독자 진행=즉흥
  step('dc', text.length >= 80 ? -1 : text.length <= 20 ? 1 : 0); // 길게 묘사=풍부, 짧게=간결
  step('hu', (d.humor || 0) * 2);
  step('lt', (d.led || 0) * 2);
  gm.count += 1;
  broadcast('profiles', P.view(state.profiles));
}

// ---------- 메시지 입력(손으로 입력 / 사이트 입력 / 로그 재생이 함께 쓰는 통로) ----------
// ---------- 음성 인식 교정: 읽기/감지 AI가 "인식이 틀린 것 같다"고 낸 fixes를 검증해서 로그에 반영 ----------
let msgSeq = 0;
const newMsgId = () => Date.now().toString(36) + (msgSeq++).toString(36);
function editDist(a, b) { // 글자 단위 편집 거리(짧은 문장용)
  if (a === b) return 0;
  const m = a.length, n = b.length; let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) { const cur = [i]; for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); prev = cur; }
  return prev[n];
}
// 고친 문장이 안전한지: 확신, 글자 차이, 길이, 숫자 보존
function fixOK(orig, fixed, conf, VF) {
  if (!fixed || fixed === orig) return '변화 없음';
  if (conf < (VF.minConf != null ? VF.minConf : 0.8)) return '확신 낮음';
  const a = orig.replace(/\s+/g, ''), b = fixed.replace(/\s+/g, '');
  if (!b || a.length > 400) return '범위 밖';
  const ratio = b.length / Math.max(1, a.length);
  if (ratio < 0.6 || ratio > 1.6) return '길이 차이 큼';
  if (editDist(a, b) / Math.max(a.length, b.length) > (VF.maxDist != null ? VF.maxDist : 0.35)) return '글자 차이 큼';
  const dg = (t) => (t.match(/\d+/g) || []).join(',');
  if (dg(orig) !== dg(fixed)) return '숫자가 바뀜';
  return '';
}
function applyFixes(fixes, by, st = state, ev = 'fix') {
  const VF = FIT.cfg().voicefix || {};
  if (VF.enabled === false || st.settings.voiceFix === false) return;
  for (const f of fixes || []) {
    const m = st.log.find((x) => x.id === f.id);
    if (!m || !m.voice || m.noFix || m.fixed) continue;
    const why = fixOK(m.text, f.text, f.conf, VF);
    const fs_ = (st.fixStats = st.fixStats || { applied: 0, rejected: 0 });
    if (why) { fs_.rejected++; continue; }
    m.raw = m.raw || m.text; m.text = f.text; m.fixed = { conf: f.conf, by, at: Date.now() };
    fs_.applied++;
    broadcast(ev, { id: m.id, text: m.text, raw: m.raw, conf: f.conf });
  }
}
function markChecked(ids, st = state) {
  for (const id of ids || []) { const m = st.log.find((x) => x.id === id); if (m) m.vchk = true; }
}

function pushMessage(speaker, name, text, extra, quiet) {
  const m = { speaker, name, text: String(text).trim(), at: Date.now(), ...(extra || {}) };
  state.log.push(m);
  broadcast('message', m);
  if (!quiet) {
    if (speaker === 'PL') state.flowPred = null; // PL이 말했으니 "GM 발언 직후 예측"은 끝
    if (speaker === 'PL' && state.settings.auto && !state.settings.pinned) { schedule(); startPrefetch(m); }
    if (speaker === 'GM') { gmPending.push(m); scheduleDetect(); }
    armStall();
  } else if (speaker === 'GM') gmPending.push(m); // 재생 중에는 타이머 없이 직접 돌린다
  save();
  return m;
}

// ---------- 사이트 입력 (CCFOLIA · Roll20 유저스크립트) ----------
const INGEST_TOKEN_FILE = path.join(DATA_DIR, 'ingest-token.txt');
function loadIngestToken() {
  try { const t = fs.readFileSync(INGEST_TOKEN_FILE, 'utf8').trim(); if (t.length >= 16) return t; } catch (e) { /* 없으면 새로 만든다 */ }
  const t = crypto.randomBytes(12).toString('hex');
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(INGEST_TOKEN_FILE, t); } catch (e) { console.error('토큰 저장 실패:', e.message); }
  return t;
}
const INGEST_TOKEN = loadIngestToken(); // 유저스크립트에만 들어가는 비밀 값: 다른 웹사이트가 이 앱에 글을 밀어 넣지 못하게 한다
const ingest = { site: '', lastAt: 0, count: 0, skipped: 0, skippedBy: {}, recent: new Map(), counts: {} };
function ingestView() {
  const map = state.settings.speakerMap || {};
  const names = Object.keys(map).map((n) => ({ name: n, role: map[n], n: ingest.counts[n] || 0 })).sort((a, b) => b.n - a.n).slice(0, 60);
  return { noGM: names.length > 0 && !names.some((n) => n.role === 'GM'), site: ingest.site, lastAt: ingest.lastAt, count: ingest.count, skipped: ingest.skipped, skippedBy: ingest.skippedBy, names, cfg: state.settings.ingest, scriptUrl: '/ingest/gm-assistant.user.js' };
}

// ---------- 과거 로그 재생 테스트 ----------
// 로그를 줄 단위로 넣으면서 실제 진행과 같은 길(PL 발언 묶음이 끝나면 읽기→선택지, GM 발언 묶음이 끝나면 진행 감지)을 태운다.
// 시작 전에 현재 세션을 복사해 두었다가(snapshot) 끝나면 되돌릴 수 있다.
let rp = null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
function rpActive() { return !!rp && (rp.status === 'running' || rp.status === 'paused'); }
const lineText = (l) => `${l.name}: ${l.text}`.replace(/\s+/g, ' ').slice(0, 160);

async function replayDetect(me, l) {
  clearTimeout(gmTimer);
  const msgs = gmPending.slice();
  const before = state.lastDetect;
  me.thinking = 'GM 발언 분석 중'; try { await (detectP = runDetect()); } finally { me.thinking = ''; }
  const ld = state.lastDetect;
  const opts = (state.suggestions && state.suggestions.options) || [];
  if (ld && ld !== before) {
    const d = ld.d;
    me.records.push({ k: 'detect', i: l.i, text: msgs.map((m) => m.text).join(' ').slice(0, 300), kind: d.kind, option_index: d.option_index, option_title: d.option_index != null && opts[d.option_index] ? opts[d.option_index].title : '', slot: d.option_index != null && opts[d.option_index] ? opts[d.option_index].slot || '' : '', degree: d.degree || '', confidence: d.confidence, applied: ld.applied, scene_move: d.scene_move || null, summary: d.summary || '' });
    if (me.opts.autoScene && state.sceneHint) { // 실제 진행에서는 GM이 누르는 씬 이동 제안을 자동으로 받아들인다
      state.scenario.current_scene = state.sceneHint.id; state.sceneHint = null;
      broadcast('scenario', state.scenario); broadcast('scenehint', null);
    }
  } else me.records.push({ k: 'detect', i: l.i, text: msgs.map((m) => m.text).join(' ').slice(0, 300), kind: 'error', confidence: 0, applied: false, summary: 'AI 감지 실패' });
}

async function replayAI(me, l, pos) {
  clearTimeout(timer);
  while (state.busy) await sleep(50);
  const before = state.suggestions;
  me.thinking = 'AI 선택지 생성 중'; try { await runPipeline(false); } finally { me.thinking = ''; }
  me.aiRuns++;
  const sg = state.suggestions, wrote = !!sg && sg !== before;
  const recent = []; for (let k = pos; k >= 0 && recent.length < 3 && me.lines[k].i > me.lastAiLine; k--) if (me.lines[k].role === 'PL') recent.unshift(lineText(me.lines[k]));
  const next = []; let k = pos + 1; while (k < me.lines.length && me.lines[k].role !== 'GM') k++; for (; k < me.lines.length && me.lines[k].role === 'GM' && next.length < 3; k++) next.push(me.lines[k].text.slice(0, 300));
  const r = state.reader;
  me.records.push({ k: 'ai', i: l.i, scene: state.scenario.current_scene, reason: wrote ? (sg.reason || '') : ((state.reader && state.reader.reason) || ''), kind: (state.reader && state.reader.kind) || '', lines: recent, reader: r ? { situation: r.situation, progress: r.progress, mood: r.mood, repeat: r.repeat, sit: r.sit || '' } : null, options: wrote && sg.options ? sg.options : null, error: wrote && sg.error ? sg.error : '', next_gm: next, rating: '' });
  me.lastAiLine = l.i;
}

async function runReplay(me) {
  let capNote = '';
  try {
    for (let pos = 0; pos < me.lines.length; pos++) {
      while (me.status === 'paused' && !me.stopReq) await sleep(200);
      if (me.stopReq) throw Object.assign(new Error('멈췄어요'), { stopped: true });
      const l = me.lines[pos]; me.pos = pos + 1;
      pushMessage(l.role, l.name, l.text, { replay: true }, true);
      const nx = me.lines[pos + 1];
      if (!nx || nx.role !== l.role) { // 발언 묶음이 끝남
        if (l.role === 'GM') await replayDetect(me, l);
        else { me.plBursts++; if (me.plBursts % me.opts.every === 0) { await replayAI(me, l, pos); if (me.aiRuns >= me.opts.cap && pos + 1 < me.lines.length) { capNote = `AI 호출 상한(${me.opts.cap}회)에 도달해 여기서 멈췄어요`; me.note = capNote; break; } } }
        broadcast('usage', state.usage);
      }
      await sleep(Math.max(me.opts.delay, 400)); // 줄이 한꺼번에 몰려 지나가지 않게 최소 간격
    }
    if (me.opts.flow) { // 끝난 뒤 로그 전체를 훑어 "GM 응답 → PL 반응"을 기록한다
      me.note = (capNote ? capNote + ' · ' : '') + '대화 흐름 분석 중…'; broadcast('usage', state.usage);
      const job = me.job = { stop: !!me.stopReq, done: 0, total: 0 }; // 멈추기 버튼이 이 분석도 멈출 수 있게 연결
      try { const an = await runFlowAnalysis(me.lines, { id: flowLogId(me.lines), label: flowLabel(me.lines) }, job); me.flowId = an.id; me.flowN = FLOW.derive(an, { lowConf: FLOWDB.settings().lowConf }).length; me.note = capNote; }
      catch (e) { if (e.stopped) throw e; me.flowError = String(e.message || e).slice(0, 160); me.note = (capNote ? capNote + ' · ' : '') + '대화 흐름 분석에 실패했어요: ' + me.flowError; }
    }
    me.status = 'done';
  } catch (e) { me.status = e.stopped ? 'stopped' : 'error'; me.error = e.stopped ? '' : String(e.message || e); }
  me.endedAt = Date.now();
}

function replayView(since) {
  if (!rp) return { status: 'none' };
  const sum = (u) => u.input + u.cacheRead + u.cacheWrite;
  const ru = (t) => { const x = usageStat(t); return [sum(t), t.output, x.hit, x.avgMs, x.n]; }; // [입력, 출력, 캐시적중%, 평균ms, 호출수]
  return { status: rp.status, pos: rp.pos, total: rp.lines.length, aiRuns: rp.aiRuns, cap: rp.opts.cap, note: rp.note, thinking: rp.thinking || '', error: rp.error, from: rp.from, to: rp.to, stats: RP.stats(rp.records), usage: { read: ru(state.usage.read), write: ru(state.usage.write) }, elapsed: (rp.endedAt || Date.now()) - rp.startedAt, cases: rp.caseCount || 0, learn: !!rp.opts.learn, recordCount: rp.records.length, records: rp.records.slice(Math.max(0, Number(since) || 0)), restorable: !!rp.snapshot };
}
function replayMeta() {
  return { scenario: state.scenario.title, from: rp.from, to: rp.to, played: rp.pos, models: { read: L.READ_MODEL, write: L.WRITE_MODEL }, cases: rp.caseCount || 0, keepProfiles: rp.opts.keepProfiles, flow: !rp.opts.flow ? '꺼짐' : rp.flowError ? `실패 — ${rp.flowError}` : rp.flowId ? `완료 (GM 발언 덩어리 ${rp.flowN || 0}개 기록)` : '실행되지 않았어요(재생이 중간에 멈춤)', usage: { read: usageStat(state.usage.read), write: usageStat(state.usage.write), compact: usageStat(state.usage.compact) } };
}
function restoreSnapshot(me) {
  if (!me.snapshot) return false;
  SAVED.forEach((k) => { if (me.snapshot[k] !== undefined) state[k] = me.snapshot[k]; });
  state.settings.speakerMap = cleanMap(state.settings.speakerMap); state.settings.ingest = I.cfgOf(state.settings.ingest);
  state.lastDetect = null; state.detectInfo = null; state.sceneHint = null; gmPending = [];
  state.qual = { offers: [], streak: {} }; cancelPrefetch(); // 재생 중 쌓인 직전 선택지 기록은 버린다
  if (state.suggestions && state.suggestions.partial) state.suggestions = null;
  me.snapshot = null;
  broadcast('reset', publicState()); save();
  return true;
}

// ---------- 멈춤 감지: 평소 답장 속도(메시지 간격 중앙값)보다 오래 조용하면 선택지를 한 번 부른다 (AI 호출 외 비용 없음) ----------
let stallTimer = null;
function paceInfo() {
  const O = FIT.cfg().stall || {};
  const maxMs = (O.maxSec || 300) * 1000;
  const msgs = state.log.filter((m) => !m.replay && m.at).slice(-((O.window || 40) + 1));
  const gaps = [];
  for (let i = 1; i < msgs.length; i++) { const g = msgs[i].at - msgs[i - 1].at; if (g >= 1500 && g <= maxMs) gaps.push(g); } // 연달아 쓴 줄(1.5초 미만)과 긴 공백(휴식)은 제외
  gaps.sort((a, b) => a - b);
  const med = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 0;
  return { n: gaps.length, medSec: Math.round(med / 1000) };
}
function stallMs() {
  const O = FIT.cfg().stall || {};
  const { n, medSec } = paceInfo();
  let sec = n >= (O.minGaps || 6) ? medSec * (O.factor || 2.5) : (O.defaultSec || 90);
  const last = state.log[state.log.length - 1];
  if (last && last.speaker === 'GM') sec *= (O.gmExtra || 1.5); // GM이 방금 길게 말하고 있을 수 있어 더 기다린다
  const fp = state.flowPred, FS = FLOWDB.settings();
  if (fp && FS.enabled) { if (fp.pc >= FS.pcMin) sec *= FS.pcStallMul; if (fp.initiated >= FS.initMin) sec *= FS.initStallMul; } // 이 GM은 이런 발언 뒤에 PL이 의논하는 편(더 기다림) / GM이 먼저 끼어드는 편(덜 기다림)
  const pm = FIT.party(state), PC = FIT.cfg().party || {};
  if (pm.mode === 'lead') sec *= (PC.leadStallMul || 1.5); else if (pm.mode === 'follow') sec *= (PC.followStallMul || 0.7); // 주도형은 더 기다리고 호응형은 더 빨리
  return Math.round(Math.max(O.minSec || 30, Math.min(O.maxSec || 300, sec)) * 1000);
}
function armStall() {
  clearTimeout(stallTimer);
  const O = FIT.cfg().stall || {};
  if (O.enabled === false || !state.settings.auto || state.settings.pinned) return;
  stallTimer = setTimeout(fireStall, stallMs());
}
function fireStall() {
  const last = state.log[state.log.length - 1];
  if (!last || last.replay || rpActive() || state.busy || !state.settings.auto || state.settings.pinned) return;
  if (state.suggestions && state.suggestions.at && state.suggestions.at > last.at) return; // 마지막 말에 이미 선택지가 떠 있음
  const { n, medSec } = paceInfo();
  const sec = Math.round((Date.now() - last.at) / 1000);
  const text = n >= ((FIT.cfg().stall || {}).minGaps || 6) ? `대화가 평소(약 ${medSec}초 간격)보다 오래, ${sec}초째 멈췄어요` : `대화가 ${sec}초째 멈췄어요`;
  runPipeline(true, { type: 'stall', text });
}

// ---------- 파이프라인: 읽기(Haiku) → [행동일 때만] 쓰기(Sonnet) ----------
let timer = null;
let pendingForce = false;
let pendingWhy = null; // 호출 이유(수동 새로고침·멈춤 감지). 읽기가 판단한 이유보다 우선한다
function schedule(force) {
  if (force) pendingForce = true;
  clearTimeout(timer);
  timer = setTimeout(() => runPipeline(), DEBOUNCE_MS);
}

// ---------- 대화 흐름 학습 ----------
// GM 발언이 끝난 직후: 이 GM의 이런 발언 뒤에 PL이 보통 무엇을 요구했는지(기록)로 다음을 예측한다
function flowAfterGm() {
  state.flowPred = null;
  const S = FLOWDB.settings();
  if (!S.enabled || rpActive() || !state.lastGm) return;
  const pred = FLOWDB.predict(state.lastGm.type, state.lastGm.sit);
  if (!pred) return;
  state.flowPred = { ...pred, at: Date.now() };
  if (pred.demand >= S.prefetchMin && state.settings.auto && !state.settings.pinned) startPrefetch(null); // PL이 요구할 가능성이 높으면 전진 칸을 미리 만들어 둔다
}
let flowJob = null;
async function runFlowAnalysis(lines, meta, job) {
  const pseudo = { profiles: state.profiles, scenario: state.scenario, log: lines.map((l) => ({ name: l.name, speaker: l.role })) };
  const an = await FLOW.analyze(lines, {
    id: meta.id, label: meta.label, scenario: sceneTitle(), batch: 12, concurrency: 2,
    batchFn: async (items) => { const r = await L.flowBatch(items, FLOWDB.examples()); if (r && r.usage) { addUsage('read', r.usage); broadcast('usage', state.usage); } return r; },
    onProgress: (d, t) => { job.done = d; job.total = t; },
    shouldStop: () => job.stop,
  });
  if (job.stop) throw Object.assign(new Error('멈췄어요'), { stopped: true });
  FLOWDB.put(an, (t) => CS.scrub(pseudo, t));
  return an;
}
const flowLogId = (lines) => crypto.createHash('sha1').update(lines.map((l) => l.text).join('|')).digest('hex').slice(0, 10);
const flowLabel = (lines) => `${sceneTitle() || '로그'} · ${lines.length}줄 · ${new Date().toLocaleDateString('ko-KR')}`;
function flowChunksView(an) {
  const chunks = FLOW.derive(an, { lowConf: FLOWDB.settings().lowConf });
  return chunks.map((c, n) => ({
    id: c.id, type: c.type, typeLabel: FLOW.GM_TYPES[c.type] || c.type, sit: c.sit, text: c.text, initiated: !!c.initiated,
    joins: (c.joins || []).map((j) => ({ gap: j.gap, conf: j.conf, lines: j.lines.map((l) => ({ i: l.i, who: l.who, text: String(l.text).slice(0, 100), tag: l.tag })) })),
    reaction: c.reaction ? { kind: c.reaction.kind, label: FLOW.REACTIONS[c.reaction.kind], lag: c.reaction.lag } : null,
    gap: c.gap, rel: c.rel, relLabel: FLOW.REL_KO[c.rel] || c.rel, conf: c.conf, uncertain: !!c.uncertain, fixed: c.gap != null && an.fixes[c.gap] != null, hasNext: n < chunks.length - 1,
    lines: (c.lines || []).map((l) => ({ i: l.i, who: l.who, text: String(l.text).slice(0, 100), tag: l.tag })),
  }));
}

const expanding = new Map(); // 같은 선택지 본문을 두 번 쓰지 않도록 진행 중인 요청을 공유
async function expandOpt(index) {
  const sg = state.suggestions;
  const o = sg && !sg.partial && sg.options && sg.options[index];
  if (!o) throw new Error('선택지를 찾을 수 없어요.');
  if (!o.lazy) return o;
  const key = (sg.at || 0) + ':' + index;
  if (!expanding.has(key)) expanding.set(key, (async () => {
    try {
      const r = await L.expandBody(state, o);
      addUsage('write', r.usage);
      const cur = state.suggestions && state.suggestions.options && state.suggestions.options[index];
      if (cur && cur.slot === o.slot) {
        cur.narration = String(r.narration).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, (FIT.cfg().quality || {}).maxNarration || 700); delete cur.lazy;
        const q = (state.qual.offers || []).flat().find((x) => x.slot === cur.slot && x.title === cur.title); if (q) q.narration = cur.narration;
        broadcast('suggestions', state.suggestions); save();
      }
      return cur || o;
    } finally { expanding.delete(key); }
  })());
  return expanding.get(key);
}

// ---------- 선택지 품질: 직전 선택지 기억 · 칸별 연속 미채택 · 비슷함 표시 · 형식 정리 ----------
function bigrams(str) { const t = String(str).replace(/[^\p{L}\p{N}]/gu, ''); const g = new Set(); for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2)); return g; }
function similarity(a, b) { const x = bigrams(a), y = bigrams(b); if (!x.size || !y.size) return 0; let n = 0; x.forEach((k) => { if (y.has(k)) n++; }); return n / Math.min(x.size, y.size); }
function tidyOptions(list) {
  const Q = FIT.cfg().quality || {}, max = Q.maxNarration || 700, th = Q.dupSim || 0.6;
  const prev = (state.qual.offers || []).flat();
  list.forEach((o) => {
    o.narration = String(o.narration || '').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim().slice(0, max);
    if (/^(없음|해당 ?없음|-|—|n\/a)\.?$/i.test(String(o.check || '').trim())) o.check = '';
    const sim = prev.reduce((m, p) => Math.max(m, similarity(o.narration, p.narration)), 0);
    if (sim >= th) o.dup = Math.round(sim * 100);
    if (o.slot === 'twist') { // 변주는 말이 달라도 같은 소재(웃음소리·그림자 등)를 되풀이하기 쉬워서 더 느슨한 기준으로 비교한다
      const tws = state.qual.twists || [], ts = Q.twistSim || 0.4;
      const s2 = tws.reduce((m, p) => Math.max(m, similarity(`${o.title} ${o.narration}`, `${p.title} ${p.narration}`)), 0);
      if (s2 >= ts && !o.dup) o.dup = Math.round(s2 * 100);
    }
  });
  return list;
}
function rememberOffer(list) {
  const Q = FIT.cfg().quality || {};
  state.qual.offers.push(list.map((o) => ({ slot: o.slot, title: o.title, narration: o.narration })));
  state.qual.offers = state.qual.offers.slice(-(Q.offers || 3));
  state.qual.pendingOffer = list.map((o) => o.slot);
  state.qual.pendingDetail = list.map((o) => ({ slot: o.slot, f: o.features || [], a: (o.affinity || []).filter((x) => !x.none).map((x) => [x.name, x.v]) })); // 채택 기록에 함께 저장(호감도가 채택을 예측하는지 점검용)
  const tw = list.find((o) => o.slot === 'twist'); // 최근 변주 소재 기억 (같은 소재 반복 방지)
  if (tw) { state.qual.twists = [...(state.qual.twists || []), { title: tw.title, narration: String(tw.narration || '').slice(0, 200) }].slice(-(Q.twistMemory || 6)); }
}
function noteChoice(opt) { // GM이 칸을 골랐는지 기록: 고른 칸은 0으로, 제안됐지만 안 고른 칸은 +1. 칸별 채택 기록의 id를 돌려준다
  const slots = state.qual.pendingOffer || [], detail = state.qual.pendingDetail || [];
  slots.forEach((k) => { state.qual.streak[k] = opt && opt.slot === k ? 0 : (state.qual.streak[k] || 0) + 1; });
  state.qual.pendingOffer = []; state.qual.pendingDetail = [];
  if (opt && Array.isArray(opt.affinity)) { // 순차 공정성: GM이 실제로 쓴 선택지가 각 PL 취향에 얼마나 맞았는지를 이동평균으로 쌓는다
    const G = FIT.cfg().group || {}, dec = G.fairDecay != null ? G.fairDecay : 0.8;
    const fair = state.qual.fair || (state.qual.fair = {});
    opt.affinity.filter((a) => !a.none && a.known).forEach((a) => { const f = fair[a.name] || (fair[a.name] = { u: a.v, n: 0 }); f.u = f.n ? f.u * dec + a.v * (1 - dec) : a.v; f.n++; });
  }
  try {
    if (rpActive() && !rp.opts.learn) return null;
    return ADOPT.record({ sit: state.reader && state.reader.sit, offered: slots, adopted: opt ? opt.slot : '', src: rpActive() ? 'replay' : 'live', from: rpActive() ? rp.logId : 'live', key: rpActive() ? rp.logId + ':' + rp.pos : '', detail });
  } catch (e) { console.error('채택 기록 실패:', e.message); return null; }
}

// ---------- 선택지 미리 만들기 + 스트리밍 ----------
function pfSlot() {
  const mode = state.settings.prefetch || 'advance';
  if (mode === 'off') return null;
  if (mode !== 'auto') return mode;
  try { const c = CASES.context(state, null); const H = c && c.habit; if (H && H.total >= ((FIT.cfg().habit || {}).minCases || 5)) { const top = Object.keys(H.counts).sort((a, b) => H.counts[b] - H.counts[a])[0]; if (top) return top; } } catch (e) { /* 기본값 */ }
  return 'advance';
}
function cancelPrefetch() { if (state.pf && !state.pf.done) { try { state.pf.abort.abort(); } catch (e) { /* 이미 끝남 */ } } state.pf = null; }
function startPrefetch(m) { // m이 null이면 "GM 발언 직후 PL이 요구할 것 같아서" 미리 만드는 경우
  const PF = FIT.cfg().prefetch || {};
  if (PF.enabled === false || L.MOCK || rpActive() || state.busy) return;
  const slot = pfSlot(); if (!slot || (slot === 'twist' && !L.twistOK(state))) return;
  if (m && state.pf && state.pf.predicted && state.pf.slot === slot && !state.pf.abort.signal.aborted && state.log.length - 1 - state.pf.logLen < 3 && state.log.slice(state.pf.logLen).every((x) => x.speaker !== 'GM')) return; // GM 발언 직후 이미 미리 만들어 둔 칸이 있으면 그걸 쓴다
  const t = String((m && m.text) || '').trim();
  if (m && (t.length <= (PF.skipShort != null ? PF.skipShort : 3) || /^[ㅋㅎㅠㅜㅇ.…~!?\s]+$/.test(t))) return; // 짧은 반응·웃음은 미리 만들지 않는다
  const now = Date.now();
  state.pfTimes = (state.pfTimes || []).filter((x) => now - x < 60000);
  if (state.pfTimes.length >= (PF.maxPerMin || 8) || (state.pf && now - state.pf.at < (PF.minGapMs || 1500))) return;
  state.pfTimes.push(now);
  cancelPrefetch();
  const pm = FIT.party(state);
  state.partyCtx = { mode: pm.mode, slots: [slot] };
  state.casesCtx = casesCtxFor(null);
  const pf = { slot, at: now, logLen: state.log.length, predicted: !m, abort: new AbortController(), done: false, cand: null };
  state.pfStats.tried++;
  pf.promise = L.write(state, { slots: [slot], prefetch: true, lazy: !rpActive(), signal: pf.abort.signal }).then((w) => { pf.done = true; pf.cand = (w.raw || [])[0] || null; addUsage('write', w.usage); return pf.cand; }).catch(() => { pf.done = true; return null; });
  state.pf = pf;
}

// 선택지 쓰기: 미리 만든 칸이 쓸 만하면 가져다 쓰고, 나머지 칸은 스트리밍으로 완성되는 대로 화면에 띄운다
const SLOT_ORDER = ['safe', 'advance', 'hint', 'twist'];
const bySlot = (list) => list.slice().sort((a, b) => { const x = SLOT_ORDER.indexOf(a.slot), y = SLOT_ORDER.indexOf(b.slot); return (x < 0 ? 9 : x) - (y < 0 ? 9 : y); });
async function writeFlow(slots, meta) {
  const pf = state.pf; state.pf = null;
  const since = pf ? state.log.slice(pf.logLen) : [];
  let use = !!pf && slots.includes(pf.slot) && (pf.predicted ? since.length <= 3 && since.every((x) => x.speaker !== 'GM') : pf.logLen === state.log.length);
  if (pf && !use) { try { pf.abort.abort(); } catch (e) { /* 끝남 */ } state.pfStats.dropped++; }
  const shown = new Map(); // slot → 부분 선택지
  const emit = () => {
    const list = bySlot([...shown.values()]);
    state.suggestions = { options: list, at: Date.now(), ...meta, partial: true, total: slots.length, pf: use ? { slot: pf.slot, state: 'wait' } : null };
    broadcast('suggestions', state.suggestions);
  };
  const addPart = (c) => { if (!c.slot || shown.has(c.slot)) return; shown.set(c.slot, FIT.finish(state, [c])[0]); emit(); };
  const mainSlots = use ? slots.filter((k) => k !== pf.slot) : slots;
  const jobs = [];
  jobs.push(mainSlots.length ? L.write(state, { slots: mainSlots, lazy: !rpActive(), onOption: addPart }) : Promise.resolve(null));
  if (use) jobs.push(pf.promise.then(async (c) => {
    if (c) { addPart(c); return { cand: c }; }
    const w = await L.write(state, { slots: [pf.slot], lazy: !rpActive(), onOption: addPart }); // 미리 만들기가 실패하면 그 칸만 다시
    addUsage('write', w.usage); return { cand: (w.raw || [])[0] || null };
  }));
  const [main, pre] = await Promise.all(jobs);
  if (main) addUsage('write', main.usage);
  const raw = [...((main && main.raw) || []), ...(pre && pre.cand ? [pre.cand] : [])];
  if (!raw.length) throw new Error('선택지를 만들지 못했어요. 다시 시도해 주세요.');
  const options = bySlot(tidyOptions(FIT.finish(state, raw))); // 칸 순서 고정 (적합도 순 아님)
  if (rp && (rp.status === 'running' || rp.status === 'paused')) options.forEach((o) => { delete o.handout; }); // 재생 중에는 핸드아웃을 만들지 않는다
  else HD.attach(state, options).forEach((id) => genHandoutBody(id)); // 선택지에 붙은 핸드아웃의 본문은 뒤에서 미리 써 둔다
  rememberOffer(options);
  if (use) state.pfStats.used++;
  return { options, pf: pf ? { slot: pf.slot, state: use ? 'used' : 'dropped', tried: state.pfStats.tried, used: state.pfStats.used } : null };
}

const KIND_KO = { act: '행동 선언', ask: '질문', roll: '판정 요청', pc: 'PC끼리 대화', solo: '혼잣말', chat: '잡담/OOC' };
async function runPipeline(forceNow, why) {
  await detectP; // GM 발화 감지가 진행 중이면 끝난 뒤(반복 횟수·장부 반영 후) 읽는다
  if (state.busy) { if (why) pendingWhy = why; return schedule(forceNow); }
  const force = !!forceNow || pendingForce;
  pendingForce = false;
  const wy = why || pendingWhy; pendingWhy = null;
  state.busy = true;
  broadcast('busy', true);
  try {
    const r = await L.read(state);
    addUsage('read', r.usage);
    state.lastPrompt = r.usage.promptTotal; state.lastDyn = r.usage.dyn != null ? r.usage.dyn : r.usage.promptTotal;
    applyFixes(r.fixes, 'read'); markChecked(r.checked);
    applyHits(r.hits);
    state.sigIdx = state.log.length;
    state.reader = { ...r.state, kind: r.kind || '', reason: r.reason || '', at: Date.now() };
    updateLinger(r);
    broadcast('reader', state.reader);
    const pm = FIT.party(state), PCFG = FIT.cfg().party || {};
    const leadSkip = pm.mode === 'lead' && r.kind === 'act' && !force; // 주도형 파티가 스스로 하는 행동 선언에는 GM이 먼저 나서지 않는다
    if ((r.is_action && !leadSkip) || force) {
      const slots = !wy && pm.mode === 'lead' ? (PCFG.leadSlots || ['safe', 'advance']) : ['safe', 'advance', 'hint', ...(L.twistOK(state) ? ['twist'] : [])]; // 변주는 쉬는·막힌 장면에서만(L.twistOK)
      state.partyCtx = { mode: pm.mode, slots };
      state.casesCtx = casesCtxFor(rpActive() ? rp.logId : null);
      const reason = wy ? wy.text : (r.reason || (r.kind ? KIND_KO[r.kind] : '') || 'PL의 행동에 GM의 응답이 필요해요');
      const meta = { reason, why: wy ? wy.type : (r.kind || 'act'), party: pm.mode === 'normal' ? null : { mode: pm.mode, avg: pm.avg, slots: slots.length } };
      const w = await writeFlow(slots, meta);
      state.suggestions = { options: w.options, at: Date.now(), ...meta, pf: w.pf };
      broadcast('suggestions', state.suggestions);
      broadcast('skipped', null);
    } else {
      // PC끼리 대화·혼잣말·잡담 → 쓰기 호출 생략 (이유와 함께 알려 주고, GM이 원하면 [그래도 만들기])
      broadcast('skipped', leadSkip
        ? { at: Date.now(), kind: 'act', reason: `주도형 파티(주도 ${Math.round(-pm.avg)})라 스스로 하는 행동 선언에는 선택지를 만들지 않았어요` }
        : { at: Date.now(), kind: r.kind || 'chat', reason: r.reason || (r.kind ? KIND_KO[r.kind] : '') || '잡담/OOC로 판단했어요' });
    }
  } catch (e) {
    state.suggestions = { error: String(e.message || e), at: Date.now() };
    broadcast('suggestions', state.suggestions);
  }
  state.busy = false;
  broadcast('busy', false);
  broadcast('usage', state.usage);
  save();
  maybeCompact();
}

let compacting = false;
async function maybeCompact() {
  const need = state.lastDyn >= COMPACT_DYN || (state.lastPrompt >= COMPACT_AT && state.lastDyn >= 4000);
  if (compacting || !need) return;
  const end = state.log.length - KEEP;
  if (end - state.memory.upto < 3) return;
  compacting = true;
  try {
    const c = await L.compact(state, state.log.slice(state.memory.upto, end));
    addUsage('compact', c.usage);
    state.memory = { ...c.memory, upto: end };
    state.lastPrompt = 0; state.lastDyn = 0;
    broadcast('memory', state.memory);
    broadcast('usage', state.usage);
    save();
  } catch (e) { console.error('요약 실패:', e.message); }
  compacting = false;
}

// ---------- HTTP ----------
function readBody(req) {
  return new Promise((resolve, reject) => {
    let d = '';
    req.on('data', (c) => (d += c));
    req.on('end', () => { try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(e); } });
  });
}
function readBodyMax(req, max) {
  return new Promise((resolve, reject) => {
    let d = '', n = 0, dead = false;
    req.on('data', (c) => { n += c.length; if (n > max && !dead) { dead = true; reject(new Error('파일이 너무 커요')); } else if (!dead) d += c; });
    req.on('end', () => { if (dead) return; try { resolve(d ? JSON.parse(d) : {}); } catch (e) { reject(new Error('JSON을 읽을 수 없어요')); } });
  });
}
const json = (res, code, obj) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(obj)); };
function resetSession() {
  state.log = []; state.decisions = []; state.suggestions = null; state.reader = null;
  state.memory = emptyMemory(); state.usage = emptyUsage(); state.lastPrompt = 0; state.lastDyn = 0;
  state.sigIdx = 0;
  state.ledger = []; state.sceneHint = null; state.placeHint = null; state.linger = null; state.devTurns = 0; state.detectInfo = null; state.lastDetect = null; gmPending = [];
  state.sceneMoved = null; state.lastMoveAt = 0;
  state.qual = { offers: [], streak: {} }; cancelPrefetch();
  state.flowPred = null; state.lastGm = null;
  state.hand = HD.fresh(); HD.BUSY.clear(); HD.ERR.clear();
}

function applyScenario(sc, raw) {
  state.scenario = R.normalize(sc);
  state.scenarioRaw = String(raw || '');
  state.scenarioIssues = R.review(state.scenario, state.scenarioRaw);
  resetSession(); broadcast('reset', publicState()); save();
}

// ---------- 저장/불러오기: 성향표·세션·시나리오를 한 파일(번들)로 저장, 불러올 때 조각을 골라 적용 ----------
const sceneTitle = () => String((state.scenario && state.scenario.title) || '');
const snapshot = {
  profiles: () => ({ ver: P.PROFILE_VER, gm: state.profiles.gm, players: state.profiles.players }),
  session: () => ({
    scenarioTitle: sceneTitle(), currentScene: state.scenario && state.scenario.current_scene, log: state.log, decisions: state.decisions, memory: state.memory,
    settings: state.settings, usage: state.usage, reader: state.reader, suggestions: state.suggestions, ledger: state.ledger, sigIdx: state.sigIdx, hand: state.hand,
  }),
  scenario: () => ({ scenario: state.scenario, scenarioRaw: state.scenarioRaw, scenarioIssues: state.scenarioIssues }),
};
function saveBundle(name) {
  const data = { profiles: snapshot.profiles(), session: snapshot.session(), scenario: snapshot.scenario() };
  const meta = { players: Object.keys(state.profiles.players), lines: state.log.length, scenario: sceneTitle(), scenes: (state.scenario.scenes || []).length, parts: S.PARTS };
  return S.write(DATA_DIR, 'bundle', name, data, meta);
}
const backupAuto = () => { try { saveBundle(S.AUTO); } catch (e) { console.error('자동백업 실패:', e.message); } };

function prepProfiles(d) {
  const loaded = P.migrate({ ver: d.ver, gm: d.gm, players: d.players });
  const players = {};
  Object.values(loaded.players || {}).forEach((p) => { const s = P.sanitize(p, 'PL'); if (s) players[s.name] = s; });
  return { players, gm: P.sanitize(loaded.gm, 'GM'), clash: Object.keys(players).filter((n) => state.profiles.players[n]) };
}
function doProfiles(prep, mode) {
  if (mode === 'replace') state.profiles = { ver: P.PROFILE_VER, gm: prep.gm || state.profiles.gm, players: prep.players };
  else {
    Object.assign(state.profiles.players, prep.players);
    const gm = prep.gm, hasGm = gm && (gm.count > 0 || Object.values(gm.axes).some((x) => x)); // GM은 저장본에 데이터가 있을 때만 교체
    if (hasGm) state.profiles.gm = gm;
  }
  broadcast('profiles', P.view(state.profiles)); save();
}
function doSession(d) {
  const log = (Array.isArray(d.log) ? d.log : []).filter((m) => m && typeof m.text === 'string' && m.text.trim())
    .map((m) => ({ ...m, speaker: m.speaker === 'GM' ? 'GM' : 'PL', name: String(m.name || '').slice(0, 40), text: m.text, at: Number(m.at) || 0 }));
  state.log = log;
  state.decisions = Array.isArray(d.decisions) ? d.decisions.slice(-500) : [];
  state.memory = { ...emptyMemory(), ...(d.memory && typeof d.memory === 'object' ? d.memory : {}) };
  state.memory.upto = Math.max(0, Math.min(log.length, Number(state.memory.upto) || 0));
  const st = d.settings || {};
  state.settings = { chaos: Math.max(0, Math.min(100, Number(st.chaos ?? 30))), auto: st.auto !== false, pinned: !!st.pinned, speakerMap: cleanMap(st.speakerMap), ingest: I.cfgOf(st.ingest) };
  const u = emptyUsage(); ['read', 'write', 'compact'].forEach((k) => { if (d.usage && d.usage[k]) u[k] = { ...z(), ...d.usage[k] }; });
  state.usage = u;
  state.reader = d.reader && typeof d.reader === 'object' ? d.reader : null;
  state.suggestions = d.suggestions && typeof d.suggestions === 'object' && !d.suggestions.partial ? d.suggestions : null;
  state.ledger = Array.isArray(d.ledger) ? d.ledger : [];
  state.sigIdx = Math.max(0, Math.min(log.length, Number(d.sigIdx) || 0));
  state.hand = d.hand && typeof d.hand === 'object' ? d.hand : HD.fresh(); HD.ensure(state); HD.BUSY.clear(); HD.ERR.clear();
  state.lastPrompt = 0; state.lastDyn = 0; state.sceneHint = null; state.placeHint = null; state.linger = null; state.devTurns = 0; state.detectInfo = null; state.lastDetect = null; gmPending = [];
  if (d.scenarioTitle === sceneTitle() && d.currentScene && state.scenario.scenes.some((sc) => sc.id === d.currentScene)) state.scenario.current_scene = d.currentScene;
  broadcast('reset', publicState()); save();
}

// 선택한 조각을 한꺼번에 적용: 확인이 필요하면 {confirm}만 돌려주고, 확인된 뒤에만 실제로 바꾼다
function loadParts(avail, want, mode, confirmed) {
  const sel = S.PARTS.filter((p) => avail[p] && want.includes(p));
  if (!sel.length) return { error: '불러올 항목을 하나 이상 골라 주세요' };
  const pmode = mode === 'replace' ? 'replace' : 'merge';
  const prep = sel.includes('profiles') ? prepProfiles(avail.profiles) : null;
  if (!confirmed) {
    const msg = [];
    if (sel.includes('scenario')) msg.push('시나리오가 바뀌고 현재 세션이 초기화돼요.');
    if (sel.includes('session')) {
      msg.push('현재 세션이 불러온 세션으로 바뀌어요.');
      const title = avail.session.scenarioTitle, nextTitle = sel.includes('scenario') ? String(avail.scenario.scenario.title || '') : sceneTitle();
      if (title && title !== nextTitle) msg.push(`⚠ 저장된 세션의 시나리오("${title}")가 적용될 시나리오("${nextTitle}")와 달라요. 장부·결정 기록이 맞지 않을 수 있어요.`);
    }
    if (prep && pmode === 'replace') msg.push('현재 성향표 전체가 교체돼요.');
    else if (prep && prep.clash.length) msg.push(`같은 이름의 플레이어(${prep.clash.join(', ')})는 불러온 값으로 바뀌어요.`);
    if (msg.length) return { confirm: msg.join('\n') + '\n직전 상태는 "자동백업"에 남아요. 계속할까요?' };
  }
  backupAuto();
  const done = [];
  if (sel.includes('scenario')) { applyScenario(avail.scenario.scenario, avail.scenario.scenarioRaw); done.push(`시나리오 ${sceneTitle()}`); }
  if (sel.includes('session')) { doSession(avail.session); done.push(`세션 로그 ${state.log.length}줄`); }
  if (prep) { doProfiles(prep, pmode); done.push(`성향표 ${Object.keys(prep.players).length}명`); }
  return { ok: true, message: '불러왔어요: ' + done.join(' · ') };
}

// ---------- 시나리오 구조화 작업 (진행도·취소·이어하기) ----------
// 긴 원문은 조각별로 오래 걸리므로 백그라운드 작업으로 돌리고, 화면은 상태를 주기적으로 물어본다.
// 끝난 조각은 파일에 남겨 두어, 오류·취소·재시작 뒤에도 같은 원문이면 이어서 할 수 있다.
const STRUCT_FILE = path.join(DATA_DIR, 'struct-job.json');
const rawHash = (raw) => crypto.createHash('sha1').update(String(raw)).digest('hex');
let sj = null; // {hash, status:running|done|error|canceled|paused, total, parts[], partMs[], startedAt, curStart, cur, note, error, ctl, result}
try {
  const o = JSON.parse(fs.readFileSync(STRUCT_FILE, 'utf8'));
  if (o && o.hash && Array.isArray(o.parts)) sj = { hash: o.hash, status: 'paused', total: o.total || o.parts.length, parts: o.parts, partMs: [], startedAt: 0, curStart: 0, cur: null, note: '', error: '서버가 다시 시작되어 중단됐어요. 이어서 할 수 있어요.', ctl: null, result: null };
} catch (e) { /* 없으면 무시 */ }
function persistStruct() {
  try { fs.mkdirSync(DATA_DIR, { recursive: true }); fs.writeFileSync(STRUCT_FILE, JSON.stringify({ hash: sj.hash, total: sj.total, parts: sj.parts })); } catch (e) { console.error('구조화 상태 저장 실패:', e.message); }
}
function structView() {
  if (!sj) return { status: 'none' };
  const now = Date.now(), running = sj.status === 'running';
  const done = sj.parts.filter(Boolean).length, ms = sj.partMs, avg = ms.length ? ms.reduce((a, b) => a + b, 0) / ms.length : 0;
  const curEl = running && sj.curStart ? now - sj.curStart : 0;
  let eta = null;
  if (running && avg) eta = Math.round(Math.max(0, total0(done)) * avg + Math.max(avg - curEl, avg * 0.25));
  function total0(d) { return Math.max(0, sj.total - d - 1); } // 지금 돌고 있는 조각 말고 남은 조각 수
  return { status: sj.status, total: sj.total, done, current: running ? sj.cur : null, elapsed: sj.startedAt ? (sj.finishedAt || now) - sj.startedAt : 0, curElapsed: curEl, eta, note: running ? sj.note : '', error: sj.error || '', resumable: !running && sj.status !== 'done' && done > 0 };
}
function startStruct(raw, resume) {
  if (sj && sj.status === 'running') return { error: '이미 해석 중이에요. 끝나거나 취소한 뒤에 다시 시도하세요.' };
  const hash = rawHash(raw), chunks = L.structurePlan(raw);
  const prior = resume && sj && sj.hash === hash && sj.total === chunks.length ? sj.parts.slice() : [];
  const ctl = new AbortController();
  sj = { hash, status: 'running', total: chunks.length, parts: prior, partMs: [], startedAt: Date.now(), finishedAt: 0, curStart: 0, cur: prior.filter(Boolean).length + 1, note: '', error: '', ctl, result: null };
  const me = sj;
  const job = {
    signal: ctl.signal, prior,
    onStart: (i) => { me.cur = i + 1; me.curStart = Date.now(); me.note = ''; },
    onPart: (i, part) => { me.partMs.push(Date.now() - me.curStart); me.parts[i] = part; me.curStart = 0; persistStruct(); },
    onNote: (m) => { me.note = m; },
  };
  me.promise = L.structureScenario(raw, job).then(async (merged) => {
    const sc = R.normalize(merged);
    me.note = '조각을 따로 읽어 생긴 확인 질문을 원문 전체에서 찾아보는 중';
    try { me.resolve = await L.resolveQuestions(sc, raw, { signal: ctl.signal }); } catch (e) { /* 실패해도 해석 결과는 그대로 쓴다 */ }
    if ((sc.handouts || []).length) {
      me.note = '핸드아웃 초안을 쓰는 중';
      const lz = (t) => String(t).replace(/[\s"'“”‘’.,。·\-]/g, ''), allL = lz(raw);
      sc.handouts.forEach((h) => { if (h.body && !allL.includes(lz(h.body).slice(0, 40))) h.draft = true; }); // 원문에서 못 찾는 본문은 초안 표시
      try { const hs = await L.draftHandouts(sc, { signal: ctl.signal }); if (hs.usage) addUsage('write', hs.usage); me.handouts = { total: hs.total, drafted: hs.drafted }; } catch (e) { /* 초안 실패는 무시: 진행 중에 다시 쓸 수 있다 */ }
    }
    me.note = '';
    me.result = { scenario: sc, issues: R.review(sc, raw), raw, resolve: me.resolve || null, handouts: me.handouts || null };
    me.status = 'done'; me.finishedAt = Date.now();
    try { fs.unlinkSync(STRUCT_FILE); } catch (e) { /* 없으면 무시 */ }
  }).catch((e) => {
    me.status = e.canceled ? 'canceled' : 'error'; me.finishedAt = Date.now(); me.curStart = 0;
    me.error = e.canceled ? '취소했어요.' : String(e.message || e);
    if (me.parts.filter(Boolean).length) persistStruct();
  });
  return { ok: true, resumed: prior.filter(Boolean).length };
}
function structPartial() { // 끝난 조각까지 합친 초안
  if (!sj || !sj.parts.filter(Boolean).length) return null;
  const sc = R.normalize(L.mergeStruct(sj.parts.filter(Boolean)));
  return { scenario: sc, issues: [] };
}

let appMode = 'gm'; // 지금 화면의 모드: 음성 봇/외부 입력이 어디로 들어갈지 정한다 (gm | free | log)
const FREE = require('./free').create({ dir: DATA_DIR, L, broadcast, applyFixes, markChecked, newMsgId });
const KEY = require('./key').create({ dir: DATA_DIR, L, broadcast, newId: newMsgId, token: INGEST_TOKEN, gm: () => state }); // KEY(앱 AI): ccfolia 앱 탭에서 PL에게 직접 답한다(진행 탭과 별개)
const routes = {
  ...FREE.routes,
  ...KEY.routes,
  'POST /api/mode': async (req, res) => { const b = await readBody(req); if (['gm', 'free', 'log', 'key'].includes(b.mode)) { appMode = b.mode; broadcast('mode', { mode: appMode }); } json(res, 200, { mode: appMode }); },
  'GET /api/mode': async (req, res) => json(res, 200, { mode: appMode }),
  'GET /api/llm-check': async (req, res) => json(res, 200, { ...(await L.checkKey()), key: L.MOCK ? '' : L.keyMask() }), // 키가 맞는지 확인(토큰 비용 없음)
  'GET /api/saves/list': async (req, res) => json(res, 200, { items: S.list(DATA_DIR) }),

  'POST /api/saves/save': async (req, res) => {
    const b = await readBody(req);
    const name = S.safeName(b.name);
    if (!name) return json(res, 400, { error: '저장 이름을 입력해 주세요' });
    if (!b.confirm && S.exists(DATA_DIR, 'bundle', name)) return json(res, 200, { confirm: `"${name}" 저장본이 이미 있어요. 덮어쓸까요?` });
    json(res, 200, { ok: true, name: saveBundle(name), message: `저장했어요: "${name}" (성향표 · 세션 · 시나리오)` });
  },

  // kind: 'bundle'(기본) 또는 이전 개별 저장 종류. parts: 적용할 조각 ['profiles','session','scenario']
  'POST /api/saves/load': async (req, res) => {
    const b = await readBody(req);
    const kind = b.kind || 'bundle';
    const o = S.read(DATA_DIR, kind, b.name);
    S.validateFile(o);
    const avail = S.partData(o.type, o);
    json(res, 200, loadParts(avail, Array.isArray(b.parts) ? b.parts : S.PARTS, b.mode, !!b.confirm));
  },

  'POST /api/saves/delete': async (req, res) => {
    const b = await readBody(req);
    S.remove(DATA_DIR, b.kind || 'bundle', b.name);
    json(res, 200, { ok: true });
  },

  // 파일 올리기: 검증 후 저장 목록에 추가만 한다(바로 적용하지 않음). 개별 파일은 개별 파일 그대로 보관
  'POST /api/saves/upload': async (req, res) => {
    const b = await readBodyMax(req, S.MAX_FILE + 4096);
    let kind;
    try { kind = S.validateFile(b.file); } catch (e) { return json(res, 400, { error: e.message }); }
    const base = S.safeName(b.file.name) || S.safeName(String(b.filename || '').replace(/\.json$/i, '')) || '업로드';
    const name = S.uniqueName(DATA_DIR, kind, base);
    S.writeFile(DATA_DIR, kind, name, b.file);
    json(res, 200, { ok: true, name, message: `올렸어요: "${name}" — 목록에서 [불러오기]로 적용하세요` });
  },

  'GET /api/saves/download': async (req, res) => {
    const u = new URL(req.url, 'http://x');
    const kind = u.searchParams.get('kind') || 'bundle', name = u.searchParams.get('name');
    let buf; try { buf = S.readRaw(DATA_DIR, kind, name); } catch (e) { return json(res, 404, { error: e.message }); }
    const fn = encodeURIComponent(`${S.KIND_LABEL[kind]}-${S.safeName(name)}.json`);
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename*=UTF-8''${fn}` });
    res.end(buf);
  },

  'GET /api/state': async (req, res) => json(res, 200, publicState()),

  // ----- 사례집 / GM 스타일 노트 -----
  'GET /api/cases': async (req, res) => {
    const sit = Object.entries(CASES.situations()).map(([id, v]) => ({ id, label: v.label }));
    json(res, 200, { items: CASES.list(), settings: CASES.settings(), situations: sit, notes: CASES.getNotes(), slotKo: CS.SLOT_KO, scenario: sceneTitle() });
  },
  'POST /api/cases/patch': async (req, res) => { const b = await readBody(req); json(res, 200, { ok: CASES.patch(String(b.id), b) }); },
  'POST /api/cases/delete': async (req, res) => { const b = await readBody(req); json(res, 200, { ok: CASES.remove(String(b.id)) }); },
  'POST /api/cases/bulk': async (req, res) => { // 보이는 목록 전체를 켜기/끄기/삭제
    const b = await readBody(req); const ids = (Array.isArray(b.ids) ? b.ids : []).map(String).slice(0, 5000); let n = 0;
    ids.forEach((id) => { if (b.action === 'delete' ? CASES.remove(id) : CASES.patch(id, { on: b.action === 'on' })) n++; });
    json(res, 200, { ok: true, n });
  },
  'POST /api/cases/settings': async (req, res) => json(res, 200, CASES.setSettings(await readBody(req))),
  'POST /api/cases/notes': async (req, res) => { const b = await readBody(req); json(res, 200, { notes: CASES.setNotes(b.notes) }); },
  // ----- 대화 흐름 학습 (GM 응답 → PL 반응) -----
  'GET /api/flow': async (req, res) => json(res, 200, { settings: FLOWDB.settings(), stats: FLOWDB.stats(), logs: FLOWDB.logs(), job: flowJob, reactions: FLOW.REACTIONS, tagKo: FLOW.TAG_KO, relKo: FLOW.REL_KO, pred: state.flowPred || null }),
  'POST /api/flow/settings': async (req, res) => { const b = await readBody(req); json(res, 200, FLOWDB.setSettings(b)); },
  'POST /api/flow/analyze': async (req, res) => { // 재생 없이 로그에서 흐름만 학습
    const b = await readBody(req);
    if (flowJob && flowJob.status === 'running') return json(res, 409, { error: '이미 분석 중이에요' });
    const { lines } = RP.buildLines(b.text || '', b.roles || {}, b.from, b.to, b.alias);
    if (!lines.some((l) => l.role === 'GM')) return json(res, 400, { error: 'GM으로 지정한 화자의 줄이 없어요. 화자 나누기에서 GM을 지정해 주세요.' });
    const runs = FLOW.buildRuns(lines).runs.length;
    const job = flowJob = { status: 'running', done: 0, total: runs, calls: Math.ceil(runs / 12), startedAt: Date.now(), error: '', id: flowLogId(lines), stop: false };
    runFlowAnalysis(lines, { id: job.id, label: flowLabel(lines) }, job).then(() => { job.status = 'done'; }).catch((e) => { job.status = e.stopped ? 'stopped' : 'error'; job.error = e.stopped ? '' : String(e.message || e); });
    json(res, 200, { ok: true, runs, calls: job.calls, id: job.id });
  },
  'POST /api/flow/stop': async (req, res) => { if (flowJob) flowJob.stop = true; json(res, 200, { ok: true }); },
  'GET /api/flow/job': async (req, res) => json(res, 200, flowJob || { status: 'none' }),
  'GET /api/flow/log': async (req, res) => {
    const an = FLOWDB.getLog(new URL(req.url, 'http://x').searchParams.get('id') || '');
    if (!an) return json(res, 404, { error: '분석 기록이 없어요' });
    json(res, 200, { id: an.id, label: an.label, chunks: flowChunksView(an), relKo: FLOW.REL_KO, tagKo: FLOW.TAG_KO });
  },
  'POST /api/flow/fix': async (req, res) => { // 틈의 판단 고치기(같은 맥락으로 합치기 / 끊기). 고친 내용은 다음 분석의 예시로 쓰인다
    const b = await readBody(req); const an = FLOWDB.getLog(String(b.id || ''));
    if (!an) return json(res, 404, { error: '분석 기록이 없어요' });
    const k = Number(b.gap), rel = String(b.relation || '');
    if (!Number.isInteger(k) || !an.gaps[k]) return json(res, 400, { error: 'gap' });
    if (FLOW.RELS.includes(rel)) {
      an.fixes[k] = rel;
      const g = an.gaps[k], txt = (r) => (r ? r.lines.map((x) => x.text).join(' ').replace(/\s+/g, ' ').slice(0, 100) : '');
      FLOWDB.addExample({ prev: txt(an.runs[k]), gap: g.lines.map((l) => l.text).join(' | ').slice(0, 120), next: txt(an.runs[k + 1]), relation: rel });
    } else delete an.fixes[k];
    FLOWDB.saveLog(an);
    const pseudo = { profiles: state.profiles, scenario: state.scenario, log: [] };
    an.runs.forEach((r) => r.lines.forEach((l) => pseudo.log.push({ name: l.name, speaker: 'GM' }))); an.gaps.forEach((g) => g.lines.forEach((l) => pseudo.log.push({ name: l.who, speaker: 'PL' })));
    FLOWDB.rebuild(an, (t) => CS.scrub(pseudo, t));
    json(res, 200, { ok: true, chunks: flowChunksView(an), stats: FLOWDB.stats() });
  },
  'POST /api/flow/delete': async (req, res) => { const b = await readBody(req); FLOWDB.removeLog(String(b.id || '')); json(res, 200, { ok: true, stats: FLOWDB.stats(), logs: FLOWDB.logs() }); },
  'GET /api/cases/export': async (req, res) => {
    const name = `casebook-${new Date().toISOString().slice(0, 10)}.json`;
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` });
    res.end(JSON.stringify(CASES.exportAll(), null, 1));
  },
  'POST /api/cases/import': async (req, res) => {
    const b = await readBodyMax(req, 20 * 1024 * 1024);
    try { json(res, 200, { ok: true, ...CASES.importAll(b.file) }); } catch (e) { json(res, 400, { error: e.message }); }
  },

  'POST /api/message': async (req, res) => {
    const { speaker = 'PL', name = '', text = '', voice = false } = await readBody(req);
    if (!text.trim()) return json(res, 400, { error: 'empty' });
    if (appMode === 'free') { FREE.addMessage(name, text, voice === true ? { voice: true, id: newMsgId() } : undefined); return json(res, 200, { ok: true }); } // 자유 모드면 자유 세션으로
    if (appMode === 'log') return json(res, 409, { error: '로그 분석 화면에서는 입력을 받지 않아요' });
    if (rpActive()) return json(res, 409, { error: '로그 재생 중에는 입력할 수 없어요' });
    pushMessage(speaker, name, text, voice === true ? { voice: true, id: newMsgId() } : undefined); // 음성 인식으로 온 줄만 교정 대상
    json(res, 200, { ok: true });
  },

  // 음성 교정 되돌리기: 원문으로 복원하고 이 줄은 다시 고치지 않는다
  'POST /api/log/unfix': async (req, res) => {
    const b = await readBody(req);
    const m = state.log.find((x) => x.id === String(b.id || ''));
    if (!m || !m.fixed) return json(res, 404, { error: '고친 줄이 아니에요' });
    m.text = m.raw; delete m.fixed; m.noFix = true;
    broadcast('fix', { id: m.id, text: m.text, raw: '', conf: 0 }); save();
    json(res, 200, { ok: true });
  },

  // 지시문 도우미 (세션 로그와 분리; 결과는 GM만 봄)
  'POST /api/assist': async (req, res) => {
    const b = await readBody(req);
    if (!state.scenario) return json(res, 400, { error: '시나리오가 없어요' });
    try {
      const r = await L.assist(state, b);
      addUsage('write', r.usage); broadcast('usage', state.usage); save();
      json(res, 200, { drafts: r.drafts, note: r.note });
    } catch (e) { json(res, 500, { error: String(e.message || e) }); }
  },

  'POST /api/refresh': async (req, res) => { clearTimeout(timer); runPipeline(true, { type: 'manual', text: 'GM이 직접 요청했어요' }); json(res, 200, { ok: true }); },

  'GET /api/options': async (req, res) => json(res, 200, settingsPayload()),
  'POST /api/options': async (req, res) => { // 한 항목 저장 {path, value}
    const { path: p, value } = await readBody(req);
    const it = optItem(String(p || '')); if (!it) return json(res, 400, { error: '알 수 없는 항목이에요' });
    let v; try { v = coerceOpt(it, value); } catch (e) { return json(res, 400, { error: e.message }); }
    const d = readJsonFile(OPT_FILE); optSet(d, it.path, v);
    if (optGet(d, 'linger.weakAfter') > optGet(d, 'linger.strongAfter')) return json(res, 400, { error: '약한 압박 시작은 강한 압박 시작보다 클 수 없어요' });
    if (optGet(d, 'stall.minSec') > optGet(d, 'stall.maxSec')) return json(res, 400, { error: '최소 대기가 최대 대기보다 클 수 없어요' });
    if (optGet(d, 'pl.min') > optGet(d, 'pl.max') || optGet(d, 'chaos.min') > optGet(d, 'chaos.max')) return json(res, 400, { error: '최소값이 최대값보다 클 수 없어요' });
    writeOptions(d); json(res, 200, settingsPayload());
  },
  'POST /api/options/reset': async (req, res) => { // {path} 한 항목 / {all:true} 설정 탭에 있는 파일 항목 전부를 기본값으로
    const b = await readBody(req); let def; try { def = readJsonFile(OPT_DEF); } catch (e) { return json(res, 500, { error: '기본값 파일(options.default.json)이 없어요' }); }
    const d = readJsonFile(OPT_FILE); const paths = b.all ? SETTINGS_SCHEMA.groups().flatMap((g) => g.items.filter((x) => x.src === 'opt').map((x) => x.path)) : [String(b.path || '')];
    for (const p of paths) { if (!optItem(p)) return json(res, 400, { error: '알 수 없는 항목이에요' }); const dv = optGet(def, p); if (dv !== undefined) optSet(d, p, dv); }
    writeOptions(d); json(res, 200, settingsPayload());
  },
  'POST /api/settings': async (req, res) => {
    const b = await readBody(req);
    if (b.chaos != null) state.settings.chaos = Math.max(0, Math.min(100, Number(b.chaos)));
    if (b.auto != null) state.settings.auto = !!b.auto;
    if (b.pinned != null) state.settings.pinned = !!b.pinned;
    if (b.sceneAuto != null) state.settings.sceneAuto = b.sceneAuto === 'high' ? 'high' : 'off';
    if (b.voiceFix != null) state.settings.voiceFix = !!b.voiceFix;
    if (b.prefetch != null) state.settings.prefetch = ['advance', 'safe', 'auto', 'off'].includes(b.prefetch) ? b.prefetch : 'advance';
    if (b.sceneLinked != null) state.settings.sceneLinked = !!b.sceneLinked;
    if (b.pressure != null) state.settings.pressure = ['off', 'low', 'normal', 'high'].includes(b.pressure) ? b.pressure : 'normal';
    if (b.deviation != null) state.settings.deviation = ['free', 'balanced', 'keep'].includes(b.deviation) ? b.deviation : 'balanced';
    if (b.placeAuto != null) state.settings.placeAuto = !!b.placeAuto;
    broadcast('settings', state.settings); save();
    json(res, 200, state.settings);
  },

  'POST /api/expand': async (req, res) => { // 제목·한 줄만 있는 선택지의 본문 쓰기
    const { index } = await readBody(req);
    try { const o = await expandOpt(index); json(res, 200, { ok: true, narration: o.narration }); } catch (e) { json(res, 500, { error: e.message }); }
  },
  'POST /api/pick': async (req, res) => {
    const { index } = await readBody(req);
    let o = state.suggestions && !state.suggestions.partial && state.suggestions.options && state.suggestions.options[index];
    if (!o) return json(res, 400, { error: 'no such option' });
    if (o.lazy) { try { o = await expandOpt(index); } catch (e) { return json(res, 500, { error: e.message }); } }
    state.decisions.push(`[${slotKo(o)}] ${o.narration}`);
    noteChoice(o);
    try {
      const sc = String((state.scenario && state.scenario.title) || '');
      CASES.add({ scenario: sc, sit: state.reader && state.reader.sit, situation: CS.scrub(state, (state.reader && state.reader.situation) || ''), chosen: CS.scrub(state, o.title), slot: o.slot,
        gm: CS.scrub(state, o.narration), src: 'live', from: 'live', key: crypto.createHash('sha1').update(sc + '|pick|' + o.narration.slice(0, 200)).digest('hex') });
    } catch (e) { console.error('사례 저장 실패:', e.message); }
    const m = { speaker: 'GM', kind: 'pick', name: `채택·${slotKo(o)}`, text: o.narration, at: Date.now() };
    state.log.push(m);
    state.settings.pinned = false;
    if (state.suggestions) { state.suggestions.adopted = { index, degree: 'exact' }; broadcast('suggestions', state.suggestions); }
    broadcast('message', m); broadcast('settings', state.settings); save();
    json(res, 200, { ok: true });
  },

  'POST /api/scene': async (req, res) => {
    const { id } = await readBody(req);
    if (!state.scenario.scenes.some((s) => s.id === id)) return json(res, 400, { error: 'no such scene' });
    state.scenario.current_scene = id; state.lastMoveAt = Date.now();
    state.sceneHint = null; broadcast('scenehint', null);
    state.sceneMoved = null; broadcast('scenemoved', null);
    broadcast('scenario', state.scenario); save();
    json(res, 200, { ok: true });
  },
  'POST /api/scene/undo': async (req, res) => { // 자동 이동 되돌리기(dismiss면 알림만 닫기)
    const { dismiss } = await readBody(req);
    const m = state.sceneMoved;
    if (m && !dismiss && state.scenario.scenes.some((s) => s.id === m.from)) { state.scenario.current_scene = m.from; state.lastMoveAt = 0; broadcast('scenario', state.scenario); }
    state.sceneMoved = null; broadcast('scenemoved', null); save();
    json(res, 200, { ok: true });
  },

  // ----- 사이트 입력 -----
  'POST /api/ingest': async (req, res) => {
    if (req.headers['x-gm-token'] !== INGEST_TOKEN) return json(res, 401, { error: 'token' });
    if (rpActive()) return json(res, 409, { error: '로그 재생 중' });
    const b = await readBody(req);
    const cfg = I.cfgOf(state.settings.ingest), map = state.settings.speakerMap;
    const npcNames = new Set((state.scenario.npcs || []).map((n) => n.name));
    const now = Date.now(); let taken = 0, fresh = false;
    ingest.site = String(b.site || ingest.site).slice(0, 20); ingest.lastAt = now;
    for (const raw of (Array.isArray(b.msgs) ? b.msgs : []).slice(0, 100)) {
      const m = I.normalize(raw);
      const why = I.skipReason(m, cfg);
      if (why) { ingest.skipped++; ingest.skippedBy[why] = (ingest.skippedBy[why] || 0) + 1; continue; }
      if (I.isDup(ingest.recent, m, now)) continue;
      if (!map[m.name]) { map[m.name] = I.guessRole(m.name, npcNames); fresh = true; } // 처음 보는 화자: 이름 모양으로 추정해 두고 화면에서 고칠 수 있게 한다
      ingest.counts[m.name] = (ingest.counts[m.name] || 0) + 1;
      if (map[m.name] === 'ignore') { ingest.skipped++; continue; }
      const noGM = !Object.values(map).includes('GM'); // GM 이름을 아직 모르면 PL로 잘못 읽은 GM 발언 때문에 AI를 부르지 않도록 자동 호출을 미룬다
      pushMessage(map[m.name], m.name, (m.kind === 'roll' ? '🎲 ' : '') + m.text, { via: ingest.site }, noGM);
      taken++; ingest.count++;
    }
    broadcast('ingest', ingestView()); if (fresh) save();
    json(res, 200, { ok: true, taken });
  },
  'POST /api/ingest/status': async (req, res) => json(res, 200, ingestView()),
  'POST /api/ingest/settings': async (req, res) => {
    const b = await readBody(req);
    state.settings.ingest = I.cfgOf({ ...state.settings.ingest, ...b });
    broadcast('ingest', ingestView()); save();
    json(res, 200, ingestView());
  },
  // 화자 역할 지정. remap이면 이미 들어온 그 이름의 로그 줄도 같이 바꾼다
  'POST /api/ingest/role': async (req, res) => {
    const { name, role, remap } = await readBody(req);
    if (!name || !['GM', 'PL', 'ignore'].includes(role)) return json(res, 400, { error: '이름과 역할(GM/PL/ignore)이 필요해요' });
    state.settings.speakerMap[String(name).slice(0, 40)] = role;
    if (remap && role !== 'ignore') { state.log.forEach((m) => { if (m.name === name) m.speaker = role; }); broadcast('reset', publicState()); }
    broadcast('ingest', ingestView()); save();
    json(res, 200, ingestView());
  },
  'GET /ingest/gm-assistant.user.js': async (req, res) => {
    const base = `http://${req.headers.host || 'localhost:' + PORT}`;
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    const q = new URL(req.url, 'http://x').searchParams;
    const fv = q.has('foundry') ? q.get('foundry') : I.cfgOf(state.settings.ingest).foundry;
    res.end(I.userscript(base, INGEST_TOKEN, fv));
  },

  // ----- 과거 로그 재생 -----
  'POST /api/replay/start': async (req, res) => {
    const b = await readBody(req);
    if (rpActive()) return json(res, 409, { error: '이미 재생 중이에요' });
    const { lines, total } = RP.buildLines(b.text || '', b.roles || {}, b.from, b.to, b.alias);
    if (!lines.length) return json(res, 400, { error: '재생할 줄이 없어요. 화자 역할(GM/PL)을 지정했는지 확인하세요.' });
    if (!lines.some((l) => l.role === 'GM')) return json(res, 400, { error: '⚠ GM으로 지정한 화자가 없어요(또는 고른 범위에 GM 줄이 없어요). GM의 이름을 GM으로 골라 주세요.' });
    if (!b.confirmed) return json(res, 200, { confirm: `현재 세션(로그·장부${b.keepProfiles === false ? '·성향표' : ''})이 재생 내용으로 바뀌어요${b.keepProfiles === false ? '' : '(성향표는 지금 것을 유지한 채 이어서 배워요)'}. 시작 전에 "자동백업"을 만들고, 끝난 뒤 원래대로 복원할 수 있어요. ${lines.length}줄을 재생할까요?` });
    // 이전 재생을 아직 정리(복원/유지)하지 않았다면 그 재생 전 세션이 진짜 "원래 세션"이라 그대로 이어서 쓴다
    const pending = rp && rp.snapshot;
    if (!pending) backupAuto();
    const snapshot = pending || JSON.parse(JSON.stringify(Object.fromEntries(SAVED.map((k) => [k, state[k]]))));
    const sc = state.scenario.scenes;
    resetSession();
    const keepProfiles = b.keepProfiles !== false; // 기본: 현재 성향표를 그대로 두고 그 위에서 이어서 배운다
    if (!keepProfiles) state.profiles = P.emptyProfiles();
    state.scenario.current_scene = (sc.some((x) => x.id === b.scene) ? b.scene : sc[0] && sc[0].id) || state.scenario.current_scene;
    const num = (v, d, lo, hi) => Math.max(lo, Math.min(hi, Number.isFinite(Number(v)) && v !== '' && v != null ? Number(v) : d));
    rp = { status: 'running', lines, total, pos: 0, from: lines[0].i, to: lines[lines.length - 1].i, records: [], snapshot, plBursts: 0, aiRuns: 0, lastAiLine: 0, note: '', error: '', startedAt: Date.now(), endedAt: 0, stopReq: false,
      opts: { every: Math.round(num(b.every, 1, 1, 50)), delay: Math.round(num(b.delay, 0, 0, 5000)), cap: Math.round(num(b.cap, 40, 1, 500)), autoScene: b.autoScene !== false, learn: b.learn !== false, flow: b.flow !== false, keepProfiles },
      logId: 'replay:' + crypto.createHash('sha1').update(String(b.text || '')).digest('hex').slice(0, 10), caseCount: 0 };
    broadcast('reset', publicState());
    runReplay(rp);
    json(res, 200, replayView(0));
  },
  'POST /api/replay/status': async (req, res) => { const { since } = await readBody(req); json(res, 200, replayView(since)); },
  'POST /api/replay/pause': async (req, res) => { if (rp && rp.status === 'running') rp.status = 'paused'; json(res, 200, replayView(rp ? rp.records.length : 0)); },
  'POST /api/replay/resume': async (req, res) => { if (rp && rp.status === 'paused') rp.status = 'running'; json(res, 200, replayView(rp ? rp.records.length : 0)); },
  'POST /api/replay/stop': async (req, res) => { if (rpActive()) { rp.stopReq = true; if (rp.job) rp.job.stop = true; if (rp.status === 'paused') rp.status = 'running'; } json(res, 200, { ok: true }); },
  // 끝난 뒤 정리: restore=true면 재생 전 세션으로 되돌린다(결과 기록은 남는다)
  'POST /api/replay/finish': async (req, res) => {
    const { restore } = await readBody(req);
    if (!rp) return json(res, 400, { error: '재생 기록이 없어요' });
    if (rpActive()) return json(res, 409, { error: '아직 재생 중이에요. 먼저 멈추세요.' });
    let restored = false;
    if (restore) restored = restoreSnapshot(rp); else rp.snapshot = null;
    json(res, 200, { ok: true, restored });
  },
  'POST /api/replay/rate': async (req, res) => {
    const { idx, rating } = await readBody(req);
    const r = rp && rp.records[Number(idx)];
    if (!r || r.k !== 'ai') return json(res, 400, { error: '평가할 수 없는 항목이에요' });
    r.rating = ['good', 'ok', 'bad'].includes(rating) ? rating : '';
    json(res, 200, { ok: true, stats: RP.stats(rp.records) });
  },
  'GET /api/replay/export': async (req, res) => {
    if (!rp) { res.writeHead(404); return res.end('no replay'); }
    const fmt = new URL(req.url, 'http://x').searchParams.get('fmt') === 'json' ? 'json' : 'md';
    const name = `replay-${new Date().toISOString().slice(0, 16).replace(/[:T]/g, '')}.${fmt}`;
    res.writeHead(200, { 'content-type': fmt === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8', 'content-disposition': `attachment; filename="${name}"` });
    res.end(fmt === 'json' ? JSON.stringify({ meta: replayMeta(), stats: RP.stats(rp.records), records: rp.records }, null, 1) : RP.markdown(replayMeta(), rp.records));
  },

  'POST /api/scenario': async (req, res) => {
    const b = await readBody(req);
    if (!b.scenario || !Array.isArray(b.scenario.scenes) || !b.scenario.scenes.length) return json(res, 400, { error: '씬이 없습니다' });
    applyScenario(b.scenario, b.raw);
    json(res, 200, { ok: true });
  },

  // 백그라운드로 시작(진행도는 /api/structure/status). resume=true면 같은 원문의 끝난 조각을 재사용
  'POST /api/structure/start': async (req, res) => {
    const { raw, resume } = await readBody(req);
    if (!String(raw || '').trim()) return json(res, 400, { error: '원문이 비어 있어요' });
    const r = startStruct(String(raw), !!resume);
    json(res, r.error ? 409 : 200, r.error ? r : { ...r, ...structView() });
  },
  'POST /api/structure/status': async (req, res) => json(res, 200, structView()),
  // 새 시나리오: 시나리오·원문·로그·장부·성향표·진행 설정을 모두 처음 상태로. 직전 상태는 자동백업에 남긴다
  'POST /api/new-scenario': async (req, res) => {
    if (rpActive()) return json(res, 409, { error: '로그 재생 중에는 새로 시작할 수 없어요' });
    backupAuto();
    if (sj && sj.status === 'running') { try { sj.ctl.abort(); } catch (e) { /* 이미 끝남 */ } }
    sj = null;
    state.scenario = { title: '', goal: '', tone: '', current_scene: '', facts: [], secrets: [], npcs: [], scenes: [], questions: [] };
    state.scenarioRaw = ''; state.scenarioIssues = [];
    state.profiles = P.emptyProfiles(); // 성향표도 비움
    const fv = I.cfgOf(state.settings.ingest).foundry; // Foundry 주소만은 기기 설정이라 남긴다
    state.settings = { chaos: 30, auto: true, pinned: false, sceneAuto: 'off', sceneLinked: true, prefetch: 'advance', voiceFix: true, pressure: 'normal', deviation: 'balanced', placeAuto: false, speakerMap: {}, ingest: I.cfgOf({ foundry: fv }) };
    resetSession(); broadcast('reset', publicState()); save();
    json(res, 200, { ok: true });
  },
  // ---- 핸드아웃 ----
  'POST /api/handout/make': async (req, res) => { // GM이 직접 요청: 종류·내용을 한 줄로 적으면 AI가 본문을 쓴다
    const b = await readBody(req);
    const brief = String(b.brief || '').trim();
    if (!brief && !b.title) return json(res, 400, { error: '어떤 핸드아웃인지 적어 주세요 (예: 신문 기사, 사건 3일 뒤, 짧게)' });
    const it = HD.addImprov(state, { title: b.title || '', kind: b.kind || (wantWiki(brief) ? '위키' : ''), brief, origin: 'gm' });
    if (!b.title) it.title = '';
    json(res, 200, { ok: true, id: it.id }); genHandoutBody(it.id);
  },
  'POST /api/handout/body': async (req, res) => { // 본문 (다시) 쓰기. revise가 있으면 그 요청대로 고쳐 쓴다
    const b = await readBody(req);
    if (!HD.find(state, String(b.id))) return json(res, 404, { error: '핸드아웃을 찾을 수 없어요' });
    json(res, 200, { ok: true }); genHandoutBody(String(b.id), b.revise ? String(b.revise).slice(0, 400) : '');
  },
  'POST /api/handout/edit': async (req, res) => {
    const b = await readBody(req), f = HD.find(state, String(b.id));
    if (!f) return json(res, 404, { error: '핸드아웃을 찾을 수 없어요' });
    if (b.title != null) f.h.title = String(b.title).slice(0, 60);
    if (b.kind != null) f.h.kind = String(b.kind).slice(0, 10);
    if (b.meta && typeof b.meta === 'object') { const mt = HD.cleanMeta(b.meta); if (Object.keys(mt).length) f.h.meta = mt; else delete f.h.meta; }
    if ('wear' in b) { const w = HD.cleanWear(b.wear); if (w === undefined) delete f.h.wear; else f.h.wear = w; }
    if (b.body != null) { f.h.body = String(b.body).slice(0, 4000); if (f.origin === 'scn') f.h.draft = false; HD.ERR.delete(f.h.id); }
    broadcast('hand', HD.view(state)); save(); json(res, 200, { ok: true });
  },
  'POST /api/handout/give': async (req, res) => { // 줬음 → 장부에 "PL이 안 정보"로 남기고 선택지에서 뺀다 (undo: 되돌리기)
    const b = await readBody(req), id = String(b.id), H = HD.ensure(state);
    if (b.undo) { delete H.given[id]; broadcast('hand', HD.view(state)); save(); return json(res, 200, { ok: true }); }
    const g = HD.give(state, id);
    if (!g) return json(res, 404, { error: '핸드아웃을 찾을 수 없어요' });
    const lz = (t) => String(t).replace(/[\s"'“”‘’.,。·\-]/g, '');
    g.texts.forEach((t) => { if (!state.ledger.some((x) => lz(x.text) === lz(t))) state.ledger.push({ id: uid(), text: t, status: 'confirmed', at: Date.now() }); });
    broadcast('ledger', state.ledger); broadcast('hand', HD.view(state)); save(); json(res, 200, { ok: true });
  },
  'POST /api/handout/add': async (req, res) => { // 즉흥 핸드아웃을 시나리오의 정식 핸드아웃으로
    const b = await readBody(req), nid = HD.toScenario(state, String(b.id));
    if (!nid) return json(res, 404, { error: '시나리오에 추가할 수 있는 즉흥 핸드아웃이 아니에요' });
    broadcast('scenario', state.scenario); broadcast('hand', HD.view(state)); save(); json(res, 200, { ok: true, id: nid });
  },
  'POST /api/handout/delete': async (req, res) => {
    const b = await readBody(req), H = HD.ensure(state), i = H.improv.findIndex((x) => x.id === String(b.id));
    if (i < 0) return json(res, 404, { error: '지울 수 있는 즉흥 핸드아웃이 아니에요' });
    H.improv.splice(i, 1); delete H.given[String(b.id)]; broadcast('hand', HD.view(state)); save(); json(res, 200, { ok: true });
  },

  'POST /api/structure/cancel': async (req, res) => {
    if (sj && sj.status === 'running') sj.ctl.abort();
    json(res, 200, { ok: true });
  },
  // 끝난 결과(done) 또는 partial=true면 끝난 조각까지 합친 초안. 원문(raw)은 근거 대조용
  'POST /api/structure/result': async (req, res) => {
    const { partial, raw } = await readBody(req);
    if (sj && sj.status === 'done' && sj.result) return json(res, 200, sj.result);
    if (partial) {
      const p = structPartial(); if (!p) return json(res, 404, { error: '끝난 조각이 없어요' });
      p.issues = R.review(p.scenario, raw || ''); return json(res, 200, p);
    }
    json(res, 404, { error: '결과가 아직 없어요' });
  },
  // 이전 방식(끝날 때까지 기다림)도 그대로 지원
  'POST /api/structure': async (req, res) => {
    const { raw } = await readBody(req);
    const r = startStruct(String(raw || ''), false);
    if (r.error) return json(res, 409, r);
    await sj.promise;
    if (sj.status === 'done') return json(res, 200, sj.result);
    json(res, 500, { error: sj.error });
  },

  // 확인 질문·비밀 공개 조건을 원문 전체에서 찾아 채운다. scenario를 주면 그 초안에, 없으면 적용 중인 시나리오에 제자리로 적용(세션은 그대로)
  'POST /api/structure/resolve': async (req, res) => {
    const b = await readBody(req);
    const sc = b.scenario ? R.normalize(b.scenario) : state.scenario;
    const raw = String(b.raw != null ? b.raw : state.scenarioRaw || '');
    if (!raw.trim()) return json(res, 400, { error: '원문이 없어서 찾을 수 없어요' });
    const stats = await L.resolveQuestions(sc, raw, {});
    const issues = R.review(sc, raw);
    if (!b.scenario) { state.scenarioIssues = issues; broadcast('scenario', state.scenario); broadcast('issues', issues); save(); }
    json(res, 200, { scenario: sc, issues, stats });
  },

  // GM이 JSON을 직접 고친 뒤 다시 검수할 때
  'POST /api/review': async (req, res) => {
    const { scenario, raw } = await readBody(req);
    if (!scenario) return json(res, 400, { error: 'no scenario' });
    R.normalize(scenario);
    json(res, 200, { scenario, issues: R.review(scenario, raw || '') });
  },

  // 확인 질문에 GM이 답하면 사실 장부에 "GM 확인" 항목으로 들어간다
  'POST /api/answer': async (req, res) => {
    const { id, answer } = await readBody(req);
    const q = (state.scenario.questions || []).find((x) => x.id === id);
    if (!q) return json(res, 400, { error: 'no such question' });
    q.answer = String(answer || '').trim();
    state.scenario.facts = (state.scenario.facts || []).filter((f) => f.qid !== id);
    if (q.answer) state.scenario.facts.push({ text: `[GM 확인] ${q.text} → ${q.answer}`, qid: id, origin: 'gm' });
    state.scenarioIssues = R.review(state.scenario, state.scenarioRaw);
    broadcast('scenario', state.scenario); broadcast('issues', state.scenarioIssues); save();
    json(res, 200, { ok: true });
  },

  // GM이 자동 요약을 직접 고칠 때
  'POST /api/memory': async (req, res) => {
    const { summary } = await readBody(req);
    state.memory.summary = String(summary || '');
    broadcast('memory', state.memory); save();
    json(res, 200, { ok: true });
  },

  // 감지 결과 정정: undo(취소) / force(보류된 감지를 그대로 반영)
  'POST /api/detect': async (req, res) => {
    const { action } = await readBody(req);
    const ld = state.lastDetect;
    if (!ld) return json(res, 400, { error: '되돌릴 감지가 없습니다' });
    if (action === 'undo') undoDetection(ld); else if (action === 'force') forceDetection(ld);
    json(res, 200, { ok: true });
  },

  // 사실 장부 편집: add / confirm / delete
  'POST /api/ledger': async (req, res) => {
    const { id, action, text } = await readBody(req);
    if (action === 'add') {
      if (!String(text || '').trim()) return json(res, 400, { error: 'empty' });
      state.ledger.push({ id: uid(), text: String(text).trim(), status: 'confirmed', at: Date.now() });
    } else {
      const i = state.ledger.findIndex((x) => x.id === id);
      if (i < 0) return json(res, 400, { error: 'no such fact' });
      if (action === 'delete') state.ledger.splice(i, 1); else if (action === 'confirm') state.ledger[i].status = 'confirmed';
    }
    broadcast('ledger', state.ledger); save();
    json(res, 200, { ok: true });
  },

  'POST /api/place': async (req, res) => { // 새 장소 제안 처리: add(임시 씬으로 추가·이동) / dismiss
    const { action } = await readBody(req);
    if (action === 'add' && state.placeHint) addTempScene(state.placeHint);
    else { state.placeHint = null; broadcast('placehint', null); }
    json(res, 200, { ok: true });
  },
  'POST /api/scenehint': async (req, res) => { state.sceneHint = null; broadcast('scenehint', null); json(res, 200, { ok: true }); },

  // ----- 성향표 -----
  'POST /api/profile': async (req, res) => {
    const b = await readBody(req);
    const PRO = state.profiles;
    if (b.action === 'add') {
      const name = String(b.name || '').trim();
      if (!name) return json(res, 400, { error: 'empty' });
      if (!PRO.players[name]) PRO.players[name] = P.newProfile(name, 'PL', 'gm');
    } else {
      const p = b.who === 'GM' ? PRO.gm : PRO.players[b.who];
      if (!p) return json(res, 400, { error: 'no such profile' });
      if (b.action === 'delete') { if (b.who === 'GM') return json(res, 400, { error: 'GM은 삭제할 수 없어요' }); delete PRO.players[b.who]; }
      else if (b.action === 'reset') { const f = P.newProfile(p.name, p.role); p.axes = f.axes; p.counts = f.counts; p.vars = {}; p.count = 0; p.evidence = []; }
      else if (b.action === 'axis') {
        if (!P.axesOf(p.role).some((a) => a.key === b.axis)) return json(res, 400, { error: 'bad axis' });
        p.axes[b.axis] = P.clamp(b.value); p.origin = 'gm';
      } else if (b.action === 'lock') p.locks[b.axis] = !!b.lock;
      else if (b.action === 'aliases') p.aliases = [...new Set(String(b.list || '').split(/[,，、]/).map((x) => x.trim()).filter((x) => x && x !== p.name))];
    }
    broadcast('profiles', P.view(PRO)); save();
    json(res, 200, { ok: true });
  },

  // ----- 과거 로그 성향 테스트 (세션과 무관) -----
  'POST /api/log/parse': async (req, res) => {
    const { text } = await readBody(req);
    const entries = P.parseLog(text || '');
    const m = new Map();
    entries.forEach((e) => { const s = m.get(e.name) || { name: e.name, lines: 0, chars: 0 }; s.lines++; s.chars += e.text.length; m.set(e.name, s); });
    const speakers = [...m.values()].sort((a, b) => b.lines - a.lines);
    json(res, 200, { speakers, total: entries.length });
  },

  // groups: [{id, name, role, speakers:[로그상 이름들]}] — 한 사람이 여러 이름으로 말한 경우를 묶어서 분석
  'POST /api/log/analyze': async (req, res) => {
    const { text, groups } = await readBody(req);
    const entries = P.parseLog(text || '');
    const by = {};
    entries.forEach((e, idx) => { e.idx = idx; (by[e.name] = by[e.name] || []).push(e); });
    const gmSpeakers = new Set();
    (groups || []).filter((g) => g.role === 'GM').forEach((g) => (g.speakers || []).forEach((n) => gmSpeakers.add(n)));
    // 각 발언의 맥락: 직전 GM 발언(GM 칸이 없으면 직전의 다른 화자 발언). 성향 판단은 본인 발언만, 맥락은 참고용.
    const ctxOf = (e, mine) => {
      for (let j = e.idx - 1; j >= Math.max(0, e.idx - 30); j--) {
        const q = entries[j];
        if (gmSpeakers.size ? gmSpeakers.has(q.name) : !mine.has(q.name)) return q.text.replace(/\s+/g, ' ').slice(0, 100);
      }
      return '';
    };
    const results = [];
    for (const g of groups || []) {
      const role = g.role === 'GM' ? 'GM' : 'PL';
      const sp = (g.speakers || []).filter((n) => by[n]);
      const multi = sp.length > 1, mine = new Set(sp);
      const own = sp.flatMap((n) => by[n]).sort((x, y) => x.idx - y.idx); // 로그 순서대로
      const lines = own.map((e) => (multi ? `[${e.name}] ${e.text}` : e.text));
      const ctxs = role === 'GM' ? null : own.map((e) => ctxOf(e, mine));
      if (!lines.length) continue;
      try {
        const r = await L.analyzeSpeaker(g.name, role, lines, ctxs);
        addUsage('read', r.usage);
        const types = role === 'GM' ? P.GM_TYPES : P.PL_TYPES;
        results.push({ id: g.id, name: g.name, role, aliases: sp.filter((n) => n !== g.name), lines: lines.length, axes: r.axes, confidence: r.confidence, counts: r.counts || null, hits: r.hits || 0, unverified: r.unverified || 0, evidence: r.evidence, summary: r.summary, type: P.codeOf(P.axesOf(role), types, r.axes) });
      } catch (e) { results.push({ id: g.id, name: g.name, role, error: String(e.message || e) }); }
    }
    broadcast('usage', state.usage);
    json(res, 200, { results });
  },

  // 검토한 결과를 성향표에 적용 (잠긴 축·확신 낮은 축은 건드리지 않음)
  'POST /api/profiles-import': async (req, res) => {
    const { items } = await readBody(req);
    const PRO = state.profiles;
    (items || []).forEach((it) => {
      const role = it.role === 'GM' ? 'GM' : 'PL';
      let p;
      if (role === 'GM') p = PRO.gm;
      else { const key = findKey(it.name) || it.name; p = PRO.players[key] || (PRO.players[key] = P.newProfile(it.name, 'PL', 'log')); }
      P.axesOf(role).forEach((a) => {
        if (p.locks[a.key]) return;
        if (((it.confidence || {})[a.key] || 0) < 0.3) return;
        p.axes[a.key] = P.clamp((it.axes || {})[a.key]);
        const c = (it.counts || {})[a.key]; // 로그에서 센 근거 횟수를 초기 근거로 (이후 진행 중 갱신은 이 횟수에 따라 느려짐)
        if (role !== 'GM' && c) { p.counts = p.counts || {}; p.counts[a.key] = { neg: Math.max(0, Number(c.neg) || 0), pos: Math.max(0, Number(c.pos) || 0) }; if (p.vars) delete p.vars[a.key]; } // 불확실도는 새 근거 횟수로 다시 추정
      });
      p.aliases = [...new Set([...(p.aliases || []), ...(it.aliases || []).filter((n) => n && n !== p.name)])];
      p.count = Math.max(p.count, Math.min(20, it.lines || 0));
      p.origin = 'log';
      p.evidence = (it.evidence || []).filter((e) => e.verified).slice(0, 6).map((e) => ({ text: `[로그] ${e.quote}`, at: Date.now() }));
    });
    broadcast('profiles', P.view(PRO)); save();
    json(res, 200, { ok: true });
  },

  'POST /api/reset-log': async (req, res) => { resetSession(); broadcast('reset', publicState()); save(); json(res, 200, { ok: true }); },
};

const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8' };

http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (req.method === 'GET' && url.pathname === '/api/events') {
    res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', connection: 'keep-alive' });
    res.write('retry: 2000\n\n');
    clients.add(res);
    req.on('close', () => clients.delete(res));
    return;
  }
  if (url.pathname === '/favicon.ico') { res.writeHead(204); return res.end(); }
  if (url.pathname === '/api/ingest' || url.pathname.startsWith('/api/key/ext/')) { // 다른 사이트(CCFOLIA/Roll20)의 페이지에서 보내는 요청: 토큰이 맞아야만 받는다
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Headers', 'content-type, x-gm-token');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Private-Network', 'true');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
  }
  const h = routes[`${req.method} ${url.pathname}`];
  if (h) {
    try { return await h(req, res); } catch (e) { return json(res, 500, { error: String(e.message || e) }); }
  }
  const p = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = path.join(__dirname, 'public', path.normalize(p).replace(/^(\.\.[/\\])+/, ''));
  if (!file.startsWith(path.join(__dirname, 'public'))) { res.writeHead(403); return res.end(); }
  fs.readFile(file, (err, data) => {
    if (err) { res.writeHead(404); return res.end('not found'); }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}).listen(PORT, () => {
  console.log(`GM 보조: http://localhost:${PORT}  (${L.MOCK ? '목업 모드' : `읽기 ${L.READ_MODEL} / 쓰기 ${L.WRITE_MODEL}`}, 요약 기준 ${COMPACT_DYN}토큰(시나리오 제외))`);
  if (!L.MOCK) { // 키가 맞는지 시작할 때 한 번 확인(토큰 비용 없음). 틀리면 분석을 돌리기 전에 여기서 바로 알 수 있다
    console.log(`API 키: ${L.keyMask()}` + (L.KEY_CLEANED ? ' — 키 앞뒤의 공백·따옴표를 자동으로 지웠어요' : ''));
    L.checkKey().then((r) => { console.log(r.ok ? 'API 키 확인됨' : '⚠ API 키 점검 실패 — ' + r.msg); }).catch(() => {});
  }
});
