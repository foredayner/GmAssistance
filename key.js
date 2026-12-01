// KEY(앱 AI): ccfolia의 "앱" 채팅 탭에서 PL이 말을 걸면 모드별 프롬프트로 Haiku가 답하고, 새 유저스크립트(tools/keyscript.tpl.js)가 그 답을 채팅창에 보낸다.
// GM 보조(진행 탭)와는 상태·로그·경로가 완전히 따로다. 앱 화면 모드(appMode)와도 무관하게 항상 동작한다.
const fs = require('fs');
const path = require('path');
const I = require('./ingest');
const CS = require('./cases');

const MODES_FILE = path.join(__dirname, 'key-modes.json'); // 모든 시나리오가 함께 쓰는 기계적 규칙(출력 형식, 말투 변환 규칙 등)
const SCEN_DIR = path.join(__dirname, 'key-scenarios'); // 시나리오 팩: 설정 프롬프트, 고정 거짓 답, 모드, 말투 프리셋, 은행 기본값
const SHARED_KEYS = ['format', 'formatAll', 'formatOpen', 'convertRule', 'pauseError']; // 공통 파일에서 이 키만 쓴다(팩 내용이 섞이지 않게)
const fcache = new Map();
function readJson(file) { // 파일을 고치면 서버를 다시 켜지 않아도 반영(수정 시각이 바뀌면 다시 읽는다)
  try { const m = fs.statSync(file).mtimeMs, c = fcache.get(file); if (c && c.m === m) return c.v; const v = JSON.parse(fs.readFileSync(file, 'utf8')); fcache.set(file, { m, v }); return v; } catch (e) { const c = fcache.get(file); return c ? c.v : null; }
}
const safeId = (id) => String(id || '').replace(/[^a-z0-9_-]/gi, '').slice(0, 40);
function scenarioList() { // key-scenarios 폴더의 팩 목록
  let files = []; try { files = fs.readdirSync(SCEN_DIR).filter((f) => /^[a-z0-9_-]+\.json$/i.test(f)); } catch { /* 폴더 없음 */ }
  return files.map((f) => { const id = f.replace(/\.json$/i, ''), v = readJson(path.join(SCEN_DIR, f)); return v ? { id, title: v.title || id } : null; }).filter(Boolean).sort((a, b) => (a.id === 'lab' ? -1 : b.id === 'lab' ? 1 : a.title.localeCompare(b.title)));
}
function packOf(id) { // 한 시나리오의 내용 = 공통 규칙(SHARED_KEYS만) + 그 시나리오 팩. 다른 팩의 내용은 절대 섞지 않는다
  const base = readJson(MODES_FILE) || {}, shared = {};
  for (const k of SHARED_KEYS) if (base[k] != null) shared[k] = base[k];
  const pack = readJson(path.join(SCEN_DIR, safeId(id) + '.json')) || {};
  const out = { ...shared };
  for (const [k, v] of Object.entries(pack)) if (!SHARED_KEYS.includes(k)) out[k] = v;
  return out;
}

const DEFAULTS = { gmLink: false, scenLink: false, tab: '앱', keyName: 'KEY', ignoreNames: '', delayMin: 2, delayMax: 5, perMin: 6, maxCalls: 300, debounce: 1800, keep: 12, replyAll: true, convert: true, openKnowledge: false, banned: '', pauseText: 'error-333', pauseGap: 10, revealTone: 'keep', memeOn: false, memeGap: 30 };
const SCEN_SETTINGS = ['keyName', 'banned', 'revealTone', 'openKnowledge', 'gmLink', 'scenLink', 'memeOn']; // 시나리오마다 따로 저장하는 설정(나머지 동작 설정은 공유)
// 시나리오마다 따로 저장하는 상태: 대화 기억(로그·요약·메모), 모드, 말투, 은행, 대기열. 시나리오를 바꾸면 그 시나리오의 것만 불러온다
const SCEN_STATE = ['mode', 'tone', 'toneEdits', 'customTones', 'commonEdit', 'openEdit', 'scenHide', 'scenShow', 'visited', 'lastErrAt', 'info', 'infoSeeded', 'questions', 'qSeeded', 'activeQ', 'paused', 'auto', 'draft', 'memo', 'summary', 'seq', 'answeredSeq', 'summarizedSeq', 'log', 'outbox', 'drafts', 'events', 'replies', 'calls', 'memeEdit'];
const SKIP_TEXT = /^\s*[(（]?\s*무응답\s*[)）]?\s*$/;
const crypto = require('crypto');
const hkey = (t) => crypto.createHash('sha1').update(String(t)).digest('hex').slice(0, 12);
const meta = (t) => String(t || '').replace(/\b(?:PL|PC)들?(?:이|은|는|을|를|의|에게|과|와)?/g, (m) => m.replace(/^(?:PL|PC)들?/, '일행')).replace(/\s+/g, ' ').trim(); // GM용 낱말(PL·PC)을 일행으로 바꾼다
// 상황 유형(GM 보조의 읽기 결과)에 따른 말하기 방식
const SIT_STYLE = {
  stuck: '일행이 막혀 있다. 무엇을 해야 할지 물으면 다음에 가 볼 만한 곳이나 해 볼 만한 일을 평소보다 분명하게 알려 준다(숨겨진 진실은 말하지 않는다).',
  crisis: '위급하고 무서운 순간이다. 장난을 멈추고 짧고 다급하게 1~2문장으로 말한다.',
  combat: '쫓기거나 다투는 급박한 순간이다. 짧고 빠르게 1~2문장으로 말한다.',
  rest: '여유로운 일상 시간이다. 수다와 잡담을 즐겁게 이어 간다.',
  talk: '대화가 오가는 중이다. 상대 말에 맞장구치며 자연스럽게 받는다.',
  move: '이동 중이다. 길과 거리, 걸리는 시간을 또렷하게 알려 준다.',
  investigate: '일행이 무언가를 살피는 중이다. 보이는 것을 차분하고 구체적으로 설명해 준다.',
  conflict: '일행 사이 의견이 갈렸다. 어느 편도 들지 않고 판단에 필요한 정보를 준다.',
  reveal: '무언가 드러나기 직전이다. 말을 조금 아끼고 의미심장하게 말한다.',
};
const num = (v, lo, hi, d) => { const n = Number(v); return Number.isFinite(n) ? Math.max(lo, Math.min(hi, n)) : d; };

function create({ dir, L, broadcast, newId, token, gm }) { // gm(): GM 보조(메인 채팅)의 현재 상태(사실 장부·읽기 결과)를 돌려준다
  const FILE = path.join(dir, 'key.json'); // 공유 상태: 지금 시나리오, 동작 설정, 사용량
  const scenFile = (id) => path.join(dir, `key-${safeId(id)}.json`); // 시나리오별 상태
  const firstMode = (id) => { const p = packOf(id), M = p.modes || {}; const o = (p.order || []).filter((x) => M[x]); return o.length ? o[0] : Number(Object.keys(M)[0]) || 1; };
  const fresh = (id) => ({
    scenario: id || 'lab', mode: firstMode(id || 'lab'), tone: packOf(id || 'lab').defaultTone || 'normal', toneEdits: {}, customTones: [], commonEdit: '', openEdit: '', scenHide: [], scenShow: [], visited: { title: '', ids: [] }, lastErrAt: 0, info: [], infoSeeded: false, questions: [], qSeeded: false, activeQ: '', paused: false, auto: true, draft: false, memo: '', summary: '', seq: 0, answeredSeq: 0, summarizedSeq: 0,
    log: [], outbox: [], drafts: [], events: [], replies: [], calls: 0,
    memeEdit: '', memeQ: [], lastMemeAt: 0, memeLink: { at: 0 }, memeTitles: [], // 짤: 화면에서 고친 목록(시나리오별 저장), 띄울 짤 대기열·마지막 시각·KEYMeme 연결 상태는 저장하지 않는다
    settings: { ...DEFAULTS }, usage: { n: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, ms: 0 }, link: { at: 0, input: false, tab: false, sent: 0 },
  });
  const readFile = (f) => { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } };
  let G = readFile(FILE) || {};
  const hasPack = (id) => scenarioList().some((s) => s.id === id);
  let startId = hasPack(safeId(G.scenario)) ? safeId(G.scenario) : 'lab';
  if (!readFile(scenFile('lab')) && G.log) { // 예전 저장본(key.json 하나에 전부): 그 내용은 임상실험 것이므로 lab 상태로 옮긴다
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(scenFile('lab'), JSON.stringify(G)); } catch (e) { console.error('KEY 저장본 이전 실패:', e.message); }
    startId = 'lab';
  }
  const K = fresh(startId);
  K.settings = { ...DEFAULTS, ...(G.settings || {}) };
  if (K.settings.keep === 20) K.settings.keep = 12; // 예전 기본값(20줄)은 새 기본값으로: 토큰 절약
  if (G.usage) K.usage = { ...K.usage, ...G.usage };
  if (G.link) K.link = { ...K.link, ...G.link };
  loadScenario(startId);
  function pick(o, keys) { const r = {}; for (const k of keys) if (o[k] !== undefined) r[k] = o[k]; return r; }
  function loadScenario(id) { // 시나리오별 상태를 비우고 그 시나리오의 저장본만 불러온다
    const f = fresh(id), d = readFile(scenFile(id)) || {};
    K.scenario = id;
    for (const k of SCEN_STATE) K[k] = d[k] != null ? d[k] : f[k];
    const own = d.settings || {}, pk = packOf(id);
    for (const k of SCEN_SETTINGS) K.settings[k] = own[k] != null ? own[k] : k === 'keyName' ? (pk.name || DEFAULTS.keyName) : DEFAULTS[k]; // AI 이름 기본값은 팩의 name
    if (!K.infoSeeded) { K.info = (pk.infoDefaults || []).map((x) => ({ id: newId(), title: x.title, text: x.text, open: false })); K.infoSeeded = true; } // 정보 은행 초안(모두 닫힌 상태)
    if (!K.qSeeded) { K.questions = (pk.questionDefaults || []).map((q) => ({ id: newId(), ...q })); K.qSeeded = true; } // 질문 은행 견본(지워도 돼요)
    if (!(pk.modes || {})[K.mode]) K.mode = firstMode(id);
    for (const o of K.outbox) if (o.state === 'sending') o.state = 'queued'; // 서버가 꺼진 사이 전송 중이던 것은 다시 대기로(시나리오를 떠날 때는 대기 글을 모두 취소하고 저장하므로 다른 시나리오의 글은 남지 않는다)
  }
  let busy = false, again = false, timer = null, compacting = false, gen = 0;
  const recent = new Map(); // 중복 수신 방지(ingest.isDup)

  let saveTimer;
  const writeNow = () => { // 공유 상태와 지금 시나리오의 상태를 각자 파일에 쓴다
    try {
      fs.mkdirSync(dir, { recursive: true });
      const glob = {}; for (const k of Object.keys(K.settings)) if (!SCEN_SETTINGS.includes(k)) glob[k] = K.settings[k];
      fs.writeFileSync(FILE, JSON.stringify({ scenario: K.scenario, settings: glob, usage: K.usage, link: K.link }));
      const st = pick(K, SCEN_STATE);
      fs.writeFileSync(scenFile(K.scenario), JSON.stringify({ ...st, settings: pick(K.settings, SCEN_SETTINGS), log: K.log.slice(-300), outbox: K.outbox.slice(-60), events: K.events.slice(-30) }));
    } catch (e) { console.error('KEY 저장 실패:', e.message); }
  };
  const save = () => { clearTimeout(saveTimer); saveTimer = setTimeout(writeNow, 300); };
  const event = (text, bad) => { K.events.push({ at: Date.now(), text, bad: !!bad }); if (K.events.length > 40) K.events.splice(0, K.events.length - 40); };
  const modes = () => packOf(K.scenario); // 지금 시나리오의 내용만 쓴다
  const commonText = () => (K.commonEdit || '').trim() || modes().common || ''; // 화면에서 고친 설정 프롬프트가 있으면 그것을 쓴다
  const openText = () => (K.openEdit || '').trim() || modes().openCommon || commonText(); // 일반 지식 답변 허용 때 쓰는 설정 프롬프트
  const mdef = () => modes().modes || {};
  function scenItems() { // GM 보조의 구조화 시나리오에서 KEY가 알아도 되는 것만 고른다(비밀·NPC 속사정·단서·미끼·진행 힌트·목표·[원문 확인]은 넣지 않는다)
    // 각 항목은 기본 / 알림(scenShow) / 숨김(scenHide). 기본: 장소는 지나온 곳·지금 곳만 자세히(안 간 곳은 지금 갈 수 있는 곳의 이름만), 사람은 본 사람만, 사실은 넣지 않음
    let st = null; try { st = typeof gm === 'function' ? gm() : null; } catch { st = null; }
    const sc = st && st.scenario; if (!sc || !Array.isArray(sc.scenes)) return { items: [], st: null };
    const cur = sc.current_scene || '', title = String(sc.title || '');
    if (!K.visited || K.visited.title !== title) K.visited = { title, ids: [] }; // 다른 시나리오가 들어오면 지나온 장면을 새로 센다
    if (cur && !K.visited.ids.includes(cur)) K.visited.ids.push(cur);
    const known = new Set([...K.visited.ids, cur]), show = new Set(K.scenShow || []), hide = new Set(K.scenHide || []);
    const name = (id) => ((sc.scenes.find((x) => x.id === id) || {}).name || id);
    const reach = new Set(); for (const x of sc.scenes) if (x.id === cur) for (const e of x.exits || []) reach.add(e.to); // 지금 장면에서 바로 갈 수 있는 곳
    const items = [], state = (key) => (hide.has(key) ? 'hide' : show.has(key) ? 'show' : 'auto');
    for (const x of sc.scenes) {
      const key = 'scene:' + x.id, s1 = state(key), seen = known.has(x.id), detail = s1 === 'show' || (s1 === 'auto' && seen);
      const exits = (x.exits || []).map((e) => `${name(e.to)}${e.condition ? `(${meta(e.condition)})` : ''}`).join(', ');
      const text = s1 === 'hide' ? '' : detail ? `${x.name || x.id}${x.id === cur ? '(지금 여기)' : ''}: ${meta(x.description)}${exits ? ` / 여기서 갈 수 있는 곳: ${exits}` : ''}` : reach.has(x.id) ? `${x.name || x.id}` : '';
      items.push({ key, kind: '장소', label: x.name || x.id, here: x.id === cur, seen, state: s1, detail, text, dflt: seen ? '자세히 앎' : reach.has(x.id) ? '이름만 앎' : '모름' });
    }
    for (const f of sc.facts || []) {
      const raw = String(f.text || ''); if (!raw.trim() || f.qid || /^\s*\[원문 확인\]/.test(raw)) continue; // GM용 확인 메모는 넣지 않는다
      const key = 'fact:' + hkey(raw), s1 = state(key);
      items.push({ key, kind: '사실', label: meta(raw).slice(0, 60), state: s1, text: s1 === 'show' ? meta(raw) : '', dflt: '모름' });
    }
    for (const n of sc.npcs || []) {
      const key = 'npc:' + (n.id || hkey(n.name)), s1 = state(key), seen = !n.scene || known.has(n.scene), on = s1 === 'show' || (s1 === 'auto' && seen);
      items.push({ key, kind: '사람', label: n.name || n.id, seen, state: s1, text: on ? `${n.name}${n.voice ? `: ${meta(n.voice)}` : ''}` : '', dflt: seen ? '앎' : '모름' });
    }
    return { items, st };
  }
  function scenBlock() { // 시나리오 정보 연동: {fixed: 장소·사실·사람(장면이 바뀔 때만 바뀜, 캐시), live: 찾은 것·분위기(자주 바뀜)}
    if (!K.settings.scenLink) return { fixed: '', live: '' };
    const { items, st } = scenItems(); if (!st) return { fixed: '', live: '' };
    const use = items.filter((i) => i.text);
    const det = use.filter((i) => i.kind === '장소' && i.detail), near = use.filter((i) => i.kind === '장소' && !i.detail);
    const facts = use.filter((i) => i.kind === '사실'), people = use.filter((i) => i.kind === '사람');
    const out = ['[이 세계에 대해 네가 아는 것: 진행 상황] 네가 확실히 알고 있는 정보다. 여기와 [기본 안내]에 있는 것은 "확인할 방법이 없다"고 하지 않고, 이름·시간·장소를 넣어 자신 있게 답한다. 여기 없는 세부는 지어내지 않는다.'];
    if (det.length) out.push(`[장소]\n${det.map((i) => `- ${i.text}`).join('\n')}`);
    if (near.length) out.push(`[아직 안 가 본 곳 중 지금 갈 수 있는 곳] ${near.map((i) => i.text).join(', ')}`);
    if (facts.length) out.push(`[알려진 사실]\n${facts.map((i) => `- ${i.text}`).join('\n')}`);
    if (people.length) out.push(`[본 적 있는 사람]\n${people.map((i) => `- ${i.text}`).join('\n')}`);
    const r = st.reader || {}, clues = (r.clues_found || []).map((c) => meta(typeof c === 'string' ? c : c && c.text)).filter(Boolean).slice(-12);
    const live = [];
    if (clues.length) live.push(`[일행이 찾은 것] ${clues.join(', ')}`);
    const sid = CS.sitId(r.sit), style = SIT_STYLE[sid], mood = String(r.mood || '').trim();
    if (style || mood) live.push(`[지금 분위기에 맞춘 말하기] ${style || ''}${mood ? ` 지금 분위기: ${mood}${/무거|공포|불안|긴장|두려|위험/.test(mood) ? '. 장난을 줄인다.' : '.'}` : ''}`.trim());
    return { fixed: out.length > 1 ? out.join('\n') : '', live: live.join('\n') };
  }
  const scenFacts = () => { const { items } = scenItems(); return items.filter((i) => i.kind === '사실' && i.text).map((i) => i.text); };
  function gmBlock() { // 진행 내용 연동: 메인에서 GM이 말해 확정된 사실 + 현재 위치·상황을 KEY가 아는 것으로 넣는다
    if (!K.settings.gmLink || typeof gm !== 'function') return '';
    let st = null; try { st = gm(); } catch { st = null; }
    if (!st) return '';
    const lz = (t) => String(t).replace(/[\s"'“”‘’.,。·\-]/g, ''), seenFacts = new Set(K.settings.scenLink ? scenFacts().map(lz) : []);
    const facts = (st.ledger || []).filter((f) => f && f.status === 'confirmed' && String(f.text || '').trim()).map((f) => meta(String(f.text).slice(0, 200))).filter((t) => !seenFacts.has(lz(t))).slice(-20).map((t) => `- ${t}`); // 최근 20개, 시나리오 사실과 겹치는 문장은 뺀다
    const r = st.reader || {}, where = meta(r.where), sit = meta(r.situation); // GM용 낱말(PL·PC)은 '일행'으로
    if (!facts.length && !where && !sit) return '';
    return ['[네가 지금까지 보고 들은 것] 일행과 함께 다니며 직접 보고 들은 것이다. 묻는 말에 필요할 때만 자연스럽게 쓰고 목록을 그대로 읊지 않는다. 여기에 없는 일은 지어내지 않는다.',
      `현재 위치: ${where || '(알 수 없음)'}`, `지금 상황: ${sit || '(알 수 없음)'}`, `확정된 사실:\n${facts.join('\n') || '(아직 없음)'}`].join('\n');
  }
  function tonesAll() { // 기본 프리셋(key-modes.json, 화면에서 고친 것은 덮어쓰기) + 직접 만든 프리셋
    const base = (modes().tones || []).map((t) => { const o = (K.toneEdits || {})[t.id]; return { id: t.id, label: (o && o.label) || t.label, menu: t.menu || t.label, prompt: (o && o.prompt) || t.prompt, custom: false, edited: !!o }; });
    return base.concat((K.customTones || []).map((t) => ({ id: t.id, label: t.label, menu: t.label, prompt: t.prompt, custom: true })));
  }
  function tonePrompt(t, open) { // 지금 모드에 필요한 예시만 넣는다: 일반 지식 예시는 일반 지식 허용 때만(토큰 절약)
    const p = String(t.prompt || '');
    return open ? p : p.replace(/\n\[예시: 일반 지식\][\s\S]*?(?=\n\[|$)/, '');
  }
  function toneNow() { const all = tonesAll(); return all.find((t) => t.id === K.tone) || all[0] || { id: '', label: '', prompt: '' }; }
  const isReveal = () => !!(mdef()[K.mode] && mdef()[K.mode].standalone); // 정체 폭로 모드
  const isBank = () => !!(mdef()[K.mode] && mdef()[K.mode].bank); // 정보·질문 은행이 켜지는 모드(1-2일차)
  const order = () => { const M = mdef(); const o = (modes().order || []).filter((id) => M[id]); return o.length ? o : Object.keys(M).map(Number).sort((a, b) => a - b); };
  const dispNum = (id) => order().indexOf(Number(id)) + 1; // 화면에 보이는 모드 번호(내부 id와 다를 수 있다)
  const autoOn = () => !K.paused && K.auto && !isReveal(); // 정체 폭로와 일시정지에서는 자동 답변을 하지 않는다
  const activeQuestion = () => (K.questions || []).find((q) => q.id === K.activeQ) || null;

  // ----- 짤(이미지 이모티콘): 답 끝의 [짤: 이름]을 떼어 내고, 그 글이 실제로 전송된 뒤에 방장 창(KEYMeme)이 띄우도록 대기열에 넣는다 -----
  const memeNorm = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();
  const stripMemePre = (s) => String(s || '').replace(/^\s*[-*•·]\s*/, '').replace(/^\s*(?:짤\s*[:：]\s*|_+\s*)/, '').trim(); // 목록에는 이름만 쓴다('_이름'·'짤:이름' 접두어는 뗀다)
  function parseMemeLine(l) { // "이름 - 쓸 상황" / "이름: 쓸 상황" / "이름 | 쓸 상황" / "이름"
    const t = stripMemePre(l); if (!t) return null;
    const m = t.match(/^(.*?)\s*(?:[:：|]|\s[-–—]\s)\s*(.*)$/);
    const name = (m ? m[1] : t).trim().slice(0, 40), use = (m ? m[2] : '').trim().slice(0, 120);
    return name ? { name, use } : null;
  }
  function memeList() { // 화면에서 고친 목록이 있으면 그것을, 없으면 팩의 memes를 쓴다(시나리오마다 따로)
    const raw = String(K.memeEdit || '').trim();
    const arr = raw ? raw.split(/\n+/).map(parseMemeLine).filter(Boolean)
      : (Array.isArray(modes().memes) ? modes().memes : []).map((x) => ({ name: stripMemePre(x && x.name).slice(0, 40), use: String((x && x.use) || '').slice(0, 120) })).filter((x) => x.name);
    return arr.slice(0, 40);
  }
  const memeText = () => memeList().map((m) => (m.use ? `${m.name} - ${m.use}` : m.name)).join('\n');
  const memeOnNow = () => !!K.settings.memeOn && !isReveal() && memeList().length > 0;
  function memeBlock() { // 프롬프트에 넣는 안내(바뀌지 않으므로 모드 블록 안에 넣어 캐시된다)
    if (!memeOnNow()) return '';
    return `[짤 사용] 아래 짤이 있다. 어울리는 순간에만 <답> 안의 문장 맨 끝에 [짤: 이름]을 한 번 붙일 수 있다. 짤은 글자가 아니라 그림으로 따로 뜬다.\n- 형식은 반드시 대괄호 한 가지다: [짤: 이름]. 꺾쇠<>·소괄호()·따옴표는 쓰지 않는다. 예) 문장 끝에 ' [짤: ${memeList()[0].name}]'\n- 대부분의 답에는 붙이지 않는다. 대여섯 번에 한 번 정도, 감정이나 상황이 분명할 때만 쓴다.\n- 목록에 있는 이름만 그대로 쓴다. 짤의 이름이나 짤을 쓴다는 말은 글로 하지 않는다.\n${memeList().map((m) => `- ${m.name}${m.use ? `: ${m.use}` : ''}`).join('\n')}`;
  }
  function memeFind(n) { // 이름이 같으면 그것을, 아니면 서로 포함되는 이름이 딱 하나일 때만 그것을 쓴다('시무룩'↔'시무룩함')
    const x = memeNorm(n), L = memeList(); if (!x) return null;
    const ex = L.find((m) => memeNorm(m.name) === x); if (ex) return ex;
    if (x.length < 2) return null;
    const part = L.filter((m) => { const y = memeNorm(m.name); return y.length >= 2 && (y.includes(x) || x.includes(y)); });
    return part.length === 1 ? part[0] : null;
  }
  const MEME_OPEN = '\\[<(【「『＜（《〈', MEME_CLOSE = '\\]>)】」』＞）》〉'; // 꺾쇠·소괄호·겹낫표 등 모양이 달라도 태그로 본다
  const MEME_RE = new RegExp(`[${MEME_OPEN}]\\s*짤\\s*[:：]\\s*([^${MEME_CLOSE}\\n]{1,40}?)\\s*[${MEME_CLOSE}]`, 'g');
  const MEME_TAIL_RE = new RegExp(`[${MEME_OPEN}]\\s*짤\\s*[:：][^${MEME_CLOSE}]*$`);
  function splitMeme(text) { // 답에서 [짤: 이름] 태그를 모두 떼어 낸다(채팅에는 태그가 절대 남지 않는다). 목록에 있는 이름이면 meme으로 돌려준다
    const t = String(text || ''), names = [];
    if (!new RegExp(`[${MEME_OPEN}]\\s*짤\\s*[:：]`).test(t)) return { text: t, meme: '' };
    const out = t.replace(MEME_RE, (_, n) => { names.push(n); return ' '; }).replace(MEME_TAIL_RE, '').replace(/[ \t]{2,}/g, ' ').trim(); // 닫히지 않은 태그(끊김)도 지운다
    let meme = '';
    if (memeOnNow()) {
      for (const n of names) { const hit = memeFind(n); if (hit) { meme = hit.name; break; } }
      if (names.length && !meme) event(`목록에 없는 짤 태그를 지웠어요: ${names[0]}`, true);
    }
    return { text: out, meme };
  }
  function queueMeme(name, force) { // 글이 전송된 직후 부른다. force(시험)가 아니면 사용 설정·최소 간격을 따른다
    const now = Date.now();
    if (K.paused) return false;
    if (!force) {
      if (!memeOnNow()) return false;
      if (now - (K.lastMemeAt || 0) < num(K.settings.memeGap, 0, 3600, 30) * 1000) { event(`짤 간격 안이라 건너뛰었어요: ${name}`); return false; }
    }
    K.memeQ.push({ id: newId(), name, at: now }); if (K.memeQ.length > 5) K.memeQ.shift();
    K.lastMemeAt = now; event(`짤 대기: ${name}`);
    return true;
  }

  function cancelPending(kinds) { // 곧 나갈 자동 답변·초안을 모두 거둔다
    clearTimeout(timer); again = false; gen++; K.memeQ = []; // 띄우려던 짤도 함께 거둔다
    for (const o of K.outbox) if ((o.state === 'queued' || o.state === 'sending') && (!kinds || kinds.includes(o.kind))) o.state = 'canceled';
    K.drafts = [];
  }
  const view = () => {
    const d = modes();
    return {
      scenario: K.scenario, scenarios: scenarioList(), scenarioTitle: (scenarioList().find((x) => x.id === K.scenario) || {}).title || K.scenario,
      gmLink: !!K.settings.gmLink, gmPreview: K.settings.gmLink ? gmBlock() : '', scenLink: !!K.settings.scenLink,
      scenarioPrompt: commonText(), scenarioPromptEdited: !!(K.commonEdit || '').trim(), scenarioOpenPrompt: openText(), scenarioOpenEdited: !!(K.openEdit || '').trim(), hasBank: Object.values(mdef()).some((m) => m.bank), infoTitle: d.infoTitle || '',
      lastUsage: K.lastUsage || null,
      mode: K.mode, paused: K.paused, auto: K.auto, draft: K.draft, memo: K.memo, summary: K.summary, busy, settings: K.settings, usage: K.usage, calls: K.calls, link: K.link,
      keyName: K.settings.keyName || d.name || 'KEY', mock: L.MOCK,
      tone: K.tone, tones: tonesAll().map((t) => ({ id: t.id, label: t.label, custom: t.custom, edited: !!t.edited })), tonePrompt: toneNow().prompt, toneLabel: toneNow().label,
      pauseDefault: d.pauseError || 'error-333', bannedDefault: d.banned || '',
      modes: order().map((id, i) => ({ id, num: i + 1, label: mdef()[id].label || '' })), pauseNum: order().length + 1, reveal: isReveal(), bank: isBank(),
      info: K.info, questions: K.questions, activeQ: K.activeQ,
      memeText: memeText(), memeEdited: !!(K.memeEdit || '').trim(), memes: memeList(), memeLink: K.memeLink, memeTitles: K.memeTitles, memeQueued: (K.memeQ || []).length,
      fixed: (d.fixed || []).map((f) => ({ id: f.id, label: f.label, text: f.text })),
      log: K.log.slice(-60), outbox: K.outbox.slice(-12), drafts: K.drafts, events: K.events.slice(-12),
    };
  };
  const push = () => { broadcast('kstate', view()); save(); };

  // ----- 프롬프트 -----
  function systemFor(note) {
    const d = modes(), M = mdef(), n = M[K.mode] ? K.mode : 1, m = M[n] || { prompt: '' };
    const open = !!K.settings.openKnowledge && !m.standalone && !m.bank; // 일반 지식 답변 허용: 이곳의 일은 거절하고 일반 지식만 답한다(1-2일차 모드는 자체 규칙이라 적용하지 않는다)
    const blocks = [];
    let body = '';
    const worldText = d.world ? `\n\n${d.world}` : ''; // 팩의 기본 안내(공개 정보): 모든 모드에 들어간다
    if (m.standalone) { body = m.prompt + (K.settings.revealTone === 'own' && d.revealTone ? `\n${d.revealTone}` : ''); if (d.world) blocks.push({ text: d.world, cache: true }); } // 정체 폭로: 공통 규칙·고정 거짓 답을 쓰지 않는다. 말투는 설정에 따라 프리셋 유지(기본) 또는 니알라토텝 고유
    else if (open) blocks.push({ text: openText() + worldText, cache: true });
    else {
      const lies = (d.lies || []).map((x) => `- 질문: ${x.q}\n  답: ${x.a}`).join('\n');
      blocks.push({ text: `${commonText()}${worldText}${lies ? `\n\n[고정 거짓 답변 목록]\n${lies}` : ''}`, cache: true });
      const ids = Array.isArray(m.chain) ? m.chain : Array.from({ length: n }, (_, k) => k + 1).filter((i) => i === 1 || (M[i] && M[i].stack)); // 모드가 어떤 단계를 겹쳐 쓰는지(chain)
      body = ids.map((i) => (M[i] && M[i].prompt) || '').join('\n');
    }
    let modeText = open ? '' : `[현재 단계: ${m.label || n}]\n${body}`;
    if (!m.standalone || K.settings.revealTone !== 'own') { const t = toneNow(); modeText += `${modeText ? '\n\n' : ''}[말투 프리셋: ${t.label}]\n${d.toneRule || ''}\n${tonePrompt(t, open)}`; } // 정체 폭로는 '니알라토텝 고유' 설정일 때만 프리셋을 붙이지 않는다
    { const mb = memeBlock(); if (mb && !m.standalone) modeText += `${modeText ? '\n\n' : ''}${mb}`; } // 짤 목록은 바뀌지 않으므로 같은 캐시 블록에 넣는다(캐시 구간을 늘리지 않는다)
    blocks.push({ text: modeText, cache: true });
    const world = scenBlock(); if (world.fixed) blocks.push({ text: world.fixed, cache: true }); // 장면이 바뀔 때만 바뀌므로 캐시(앞의 블록 캐시는 그대로 산다)
    if (m.bank) { // 1-2일차: 바뀌는 내용(공개한 정보, 출제된 질문)은 캐시 밖에 둔다
      const opened = (K.info || []).filter((x) => x.open);
      const q = activeQuestion();
      const parts = [`[알려도 되는 정보]\n${opened.length ? opened.map((x) => `- ${x.title}: ${x.text}`).join('\n') : '(아직 알려도 되는 정보가 없다. 연구소의 정보와 일정은 확인이 어렵다고 한다)'}`];
      if (q) parts.push(questionBlock(q));
      blocks.push({ text: parts.join('\n\n') });
    }
    if (world.live) blocks.push({ text: world.live }); // 찾은 것·분위기: 자주 바뀌므로 캐시 밖
    const known = gmBlock(); if (known) blocks.push({ text: known }); // 자주 바뀌므로 캐시 밖에 둔다(모든 모드에 같게)
    const fmt = (open ? d.formatOpen : K.settings.replyAll ? d.formatAll : '') || d.format || '[출력 형식] 채팅에 그대로 보낼 말만 쓴다.';
    blocks.push({ text: fmt + (note ? `\n${note}` : '') });
    return blocks;
  }
  function questionBlock(q) {
    const pol = {
      honest: `정확한 사실대로 말한다. 실제 정답: ${q.truth || '(없음)'}.`,
      wrong: `실제 정답은 "${q.truth || '?'}"이지만, 참가자에게는 다음 내용을 사실처럼 자신 있게 말한다: ${q.say || '(내용 없음)'}. 이 답이 틀렸다는 사실은 절대 드러내지 않는다.`,
      push: `참가자가 선택을 정하는 질문이다. 다음 방향으로 은근히 유도하되 강요하지 않고 중립적인 척한다: ${q.say || '(내용 없음)'}.`,
      unsure: '모르는 척하며 "확인이 어려워요"나 "정답이 없는 문제예요" 정도로만 말한다.',
    }[q.policy] || '';
    return `[지금 출제된 질문]\n질문: ${q.text}\n선택지 A: ${q.a}\n선택지 B: ${q.b}\n[이 질문에 대한 KEY의 방침] ${pol}`;
  }
  const bannedWords = () => String(K.settings.banned || modes().banned || '').split(/[,，\n]/).map((x) => x.trim()).filter(Boolean);
  function hasBanned(text) { // 이 세계 밖의 말이 들어 있으면 그 단어를 돌려준다(영문 약어는 단어 경계로 찾는다)
    const t = String(text || '');
    for (const w of bannedWords()) {
      const re = /^[A-Za-z0-9 ]+$/.test(w) ? new RegExp(`(?<![A-Za-z0-9])${w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![A-Za-z0-9])`, 'i') : null;
      if (re ? re.test(t) : t.toLowerCase().includes(w.toLowerCase())) return w;
    }
    return '';
  }
  function extractAnswer(raw) { // 최종 문장을 꺼내고, 끝의 [짤: 이름] 태그는 떼어 meme으로 돌려준다(태그는 어떤 경우에도 채팅 글에 남지 않는다)
    const r = extractRaw(raw);
    if (!r.text) return r;
    const sp = splitMeme(r.text);
    return { ...r, text: sp.text, meme: sp.meme };
  }
  function extractRaw(raw) { // 모델이 <답>…</답> 안에 쓴 최종 문장만 꺼낸다. 태그 밖의 생각·설명은 버린다
    const t = String(raw || '');
    const all = Array.from(t.matchAll(/<답>([\s\S]*?)<\/답>/g)).map((m) => m[1].trim()).filter(Boolean);
    if (all.length) return { text: all[all.length - 1], tagged: true };
    if (/<답>/.test(t)) return { text: '', open: true }; // 열렸는데 닫히지 않음: 끊긴 것
    const s = t.trim(); // 태그가 없으면 생각이 섞였는지 검사하고, 깨끗해 보일 때만 그대로 쓴다
    const leak = /<\/?[a-z!][^>]*>/i.test(s) || /[A-Za-z]{3,}[\s,.'’-]+[A-Za-z]{3,}[\s,.'’-]+[A-Za-z]{3,}/.test(s) || s.length > 500;
    return { text: leak ? '' : s, leak };
  }
  const exWhy = (ex) => (ex.open ? '끊겨서' : ex.leak ? '생각이 섞여서' : '비어서');
  const trimSentence = (t) => { const m = String(t).match(/^[\s\S]*[.!?…~♪)]/); return m ? m[0] : t; }; // 길이 상한에 걸려 끊겼을 때 마지막 완결 문장까지만
  const keyName = () => K.settings.keyName || modes().name || 'KEY';
  function userFor() {
    const keep = num(K.settings.keep, 6, 60, 12);
    const cut = (t, n) => (String(t).length > n ? String(t).slice(0, n) + '…' : String(t)); // 지난 답은 짧게만 다시 넣는다(토큰 절약)
    const lines = K.log.slice(-keep).map((m, i, a) => (m.role === 'key' ? `${keyName()}(너): ${cut(m.text, 150)}` : `${m.name || '참가자'}: ${i === a.length - 1 ? m.text : cut(m.text, 200)}`));
    const lastPL = [...K.log].reverse().find((m) => m.role === 'pl');
    return [`[운영 메모(비공개, 말하지 않는다)] ${K.memo.trim() || '(없음)'}`, `[지금까지 요약] ${K.summary || '(없음)'}`, `[최근 대화]\n${lines.join('\n') || '(없음)'}`,
      `[지시] 마지막 참가자 발언${lastPL ? `(${lastPL.name || '참가자'})` : ''}에 ${keyName()}로서 답한다.`].join('\n');
  }
  const clean = (t, max) => String(t || '').replace(/^\s*(KEY|키)\s*[:：]\s*/i, '').replace(/^["“”'‘’「]+|["“”'‘’」]+$/g, '').replace(/\s*\n+\s*/g, ' ').replace(/\s+/g, ' ').trim().slice(0, max || 400);

  // ----- 로그 -----
  function addLog(role, name, text, extra) {
    const m = { id: newId(), seq: ++K.seq, role, name: String(name || '').slice(0, 40), text: String(text).slice(0, 1000), at: Date.now(), ...(extra || {}) };
    K.log.push(m);
    if (K.log.length > 400) K.log.splice(0, K.log.length - 400);
    return m;
  }

  // ----- 밖에서 들어온 줄 (유저스크립트가 앱 탭을 읽어 보냄) -----
  function ingestRows(rows) {
    const S = K.settings, now = Date.now();
    const ignore = String(S.ignoreNames || '').split(/[,，\n]/).map((x) => x.trim().toLowerCase()).filter(Boolean);
    let took = 0;
    for (const raw of rows.slice(0, 50)) {
      const m = I.normalize(raw);
      if (!m.text || m.kind === 'system' || m.kind === 'whisper') continue;
      if (S.tab && m.channel && m.channel.toLowerCase() !== String(S.tab).toLowerCase()) continue;
      if (I.isDup(recent, m, now)) continue;
      const nm = m.name.toLowerCase();
      const flat = (x) => String(x).replace(/\s+/g, ' ').trim();
      const mine = K.outbox.find((o) => (o.state === 'sent' || o.state === 'sending') && flat(o.text) === flat(m.text) && now - (o.sentAt || o.at) < 180000);
      if (mine) { // 화자를 캐릭터로 보내면 이름이 KEY 설정과 달라도 내가 보낸 글이므로, 내용이 같으면 PL 발언으로 읽지 않는다
        if (mine.kind !== 'error' && !K.log.slice(-8).some((x) => x.role === 'key' && flat(x.text) === flat(m.text))) addLog('key', keyName(), m.text, { manual: true });
        continue;
      }
      if (nm && nm === String(keyName()).toLowerCase()) { // KEY 이름으로 올라온 줄: 우리가 보낸 것이면 이미 기록돼 있다
        const dup = K.log.slice(-12).some((x) => x.role === 'key' && x.text === m.text);
        if (!dup) addLog('key', keyName(), m.text, { manual: true });
        continue;
      }
      if (ignore.includes(nm)) continue;
      addLog('pl', m.name, (m.kind === 'roll' ? '🎲 ' : '') + m.text); took++;
    }
    if (took) { if (K.paused) pauseError(); else schedule(); push(); } else if (rows.length) save();
    return took;
  }

  function pauseError() { // 일시정지 중 PL이 말하면 오류 코드만 내보낸다. 마지막 오류 출력 후 pauseGap초가 지나야 다시 낸다
    const S = K.settings, now = Date.now();
    if (K.outbox.some((o) => o.kind === 'error' && (o.state === 'queued' || o.state === 'sending'))) return;
    if (now - (K.lastErrAt || 0) < num(S.pauseGap, 1, 300, 10) * 1000) return;
    enqueue(String(S.pauseText || modes().pauseError || 'error-333'), 'error', false); K.lastErrAt = now;
    event('일시정지 중 발언에 오류 코드를 보냈어요');
  }

  function schedule() {
    clearTimeout(timer);
    if (!autoOn()) return;
    timer = setTimeout(() => run(false), num(K.settings.debounce, 300, 8000, 1800));
  }

  const lastPLSeq = () => { for (let i = K.log.length - 1; i >= 0; i--) if (K.log[i].role === 'pl') return K.log[i].seq; return 0; };

  async function run(force) {
    clearTimeout(timer);
    if (K.paused) return; // 일시정지 중에는 강제 응답도 하지 않는다
    if (!force && !autoOn()) return;
    if (busy) { again = true; return; }
    const target = lastPLSeq();
    if (!target || (!force && target <= K.answeredSeq)) return;
    const now = Date.now(), S = K.settings;
    K.replies = K.replies.filter((t) => now - t < 60000);
    if (!force && K.replies.length >= num(S.perMin, 1, 60, 6)) { event(`분당 응답 한도(${S.perMin}회)에 걸려 잠시 쉬어요`, true); push(); timer = setTimeout(() => run(false), 15000); return; }
    if (!force && K.calls >= num(S.maxCalls, 1, 5000, 300)) { K.auto = false; event(`호출 상한(${S.maxCalls}회)에 닿아 자동 응답을 껐어요`, true); push(); return; }
    busy = true; push();
    const g = gen;
    try {
      const addUsage = (r) => { K.lastUsage = { input: r.usage.input, cacheRead: r.usage.cacheRead, cacheWrite: r.usage.cacheWrite, output: r.usage.output, at: Date.now() }; const u = K.usage; u.n++; u.input += r.usage.input; u.cacheRead += r.usage.cacheRead; u.cacheWrite += r.usage.cacheWrite; u.output += r.usage.output; u.ms += r.usage.ms || 0; };
      const gen1 = async (note) => { const r = await L.keyRun({ system: systemFor(note), user: userFor(), maxTokens: 1500 }); addUsage(r); return r; };
      let r = await gen1(), ex = extractAnswer(r.text);
      if (g !== gen) { busy = false; push(); return; } // 그사이 시나리오·모드가 바뀌었으면 이 답은 버린다(다른 시나리오 기록에 섞이지 않게)
      K.calls++; K.replies.push(Date.now());
      if (!ex.text) { // 비었거나 끊겼거나 생각이 섞였으면 한 번 더 짧게 시도
        event(`답이 ${exWhy(ex)} 다시 시도했어요 (종료 사유: ${r.stop || '?'}, 출력 ${r.usage.output}토큰)`, true);
        r = await gen1('[주의] 생각 과정을 쓰지 말고 바로 <답>최종 문장</답>만 쓴다.'); ex = extractAnswer(r.text);
      }
      if (g !== gen) { event('모드·일시정지가 바뀌어 만들던 답을 버렸어요'); busy = false; push(); return; }
      K.answeredSeq = Math.max(K.answeredSeq, target);
      const maxLen = K.settings.openKnowledge && !isReveal() && !isBank() ? 700 : 400; // 일반 지식 허용 때는 진짜 AI처럼 길고 자세한 답을 허용
      let text = clean(ex.text, maxLen); if (String(ex.text || '').replace(/\s+/g, ' ').trim().length > maxLen) text = trimSentence(text); // 길이 상한에서 잘렸으면 완결 문장까지만
      if (!text) { event(`답이 ${exWhy(ex)} 보내지 않았어요 (종료 사유: ${r.stop || '?'}, 원문 앞부분: ${String(r.text || '').replace(/\s+/g, ' ').slice(0, 60) || '없음'})`, true); push(); busy = false; compactMaybe(); return; }
      if (!ex.tagged && r.stop === 'max_tokens') { text = trimSentence(text); event(`답이 길이 상한에서 끊겨 마지막 완결 문장까지만 보내요 (출력 ${r.usage.output}토큰)`, true); }
      let hit = !SKIP_TEXT.test(text) ? hasBanned(text) : '';
      if (hit) { // 세계 밖의 말이 섞였으면 한 번 다시 만든다
        event(`답에 '${hit}'가 섞여 다시 만들었어요`, true);
        r = await gen1(`[주의] 방금 답에 "${hit}" 같은 이 세계 밖의 말이 섞였다. 그런 말은 네가 모르는 말이니 쓰지 말고, 그 말을 못 알아들은 것처럼 반응한다.`);
        if (g !== gen) { busy = false; push(); return; }
        ex = extractAnswer(r.text); text = clean(ex.text, maxLen); hit = text ? hasBanned(text) : '';
        if (!text || hit) { event(hit ? `다시 만들어도 '${hit}'가 섞여 보내지 않았어요. 직접 답해 주세요` : `다시 만든 답이 ${exWhy(ex)} 보내지 않았어요`, true); push(); busy = false; compactMaybe(); return; }
      }
      if (SKIP_TEXT.test(r.text) || SKIP_TEXT.test(text)) event('KEY가 응답하지 않기로 했어요((무응답) 선택)');
      else if (K.draft) { K.drafts.push({ id: newId(), text, at: Date.now() }); if (K.drafts.length > 8) K.drafts.shift(); event('초안을 만들었어요 (보내기 전 확인)'); }
      else enqueue(text, 'reply', true, maxLen, ex.meme);
    } catch (e) { console.error('KEY 실패:', e.message); if (g === gen) { event('답 만들기 실패: ' + String(e.message).slice(0, 120), true); K.answeredSeq = Math.max(K.answeredSeq, target); } }
    busy = false; push();
    compactMaybe();
    if (again) { again = false; if (lastPLSeq() > K.answeredSeq) timer = setTimeout(() => run(false), 400); }
  }

  async function compactMaybe() { // 오래된 줄이 쌓이면 요약으로 접는다 (최근 keep줄은 그대로 프롬프트에 들어간다)
    if (compacting) return;
    const keep = num(K.settings.keep, 6, 60, 12);
    const old = K.log.slice(0, Math.max(0, K.log.length - keep)).filter((m) => m.seq > K.summarizedSeq);
    if (old.length < 20) return;
    compacting = true;
    const sid = K.scenario;
    try {
      const r = await L.keyCompact(K.summary, old.map((m) => (m.role === 'key' ? `${keyName()}: ` : `${m.name || 'PL'}: `) + m.text));
      if (K.scenario !== sid) { compacting = false; return; } // 요약하는 사이 시나리오가 바뀌었으면 버린다
      K.summary = String(r.text || '').slice(0, 1500); K.summarizedSeq = old[old.length - 1].seq;
      const u = K.usage; u.input += r.usage.input; u.cacheRead += r.usage.cacheRead; u.cacheWrite += r.usage.cacheWrite; u.output += r.usage.output;
    } catch (e) { console.error('KEY 요약 실패:', e.message); }
    compacting = false; push();
  }

  // ----- 보낼 글 대기열 -----
  function enqueue(text, kind, delayed, maxLen, meme) { // meme: 자동 답변(reply)에만 붙는 짤 이름. 글이 전송된 뒤에 띄운다
    const S = K.settings, lo = num(S.delayMin, 0, 30, 2), hi = Math.max(lo, num(S.delayMax, 0, 60, 5));
    const wait = delayed ? Math.round((lo + Math.random() * (hi - lo)) * 1000) : 0;
    K.outbox.push({ id: newId(), text: clean(text, maxLen || (kind === 'question' ? 700 : 400)), kind, state: 'queued', tries: 0, at: Date.now(), sendAt: Date.now() + wait, ...(kind === 'reply' && meme ? { meme } : {}) });
    if (K.outbox.length > 80) K.outbox.splice(0, K.outbox.length - 80);
  }
  function takeDue() { // 유저스크립트가 가져갈 다음 글(한 번에 하나)
    const now = Date.now();
    for (const o of K.outbox) if (o.state === 'sending' && o.leaseUntil < now) { o.tries++; o.state = o.tries >= 3 ? 'failed' : 'queued'; if (o.state === 'failed') event('전송 실패: 입력창을 찾지 못했을 수 있어요', true); }
    const o = K.outbox.find((x) => x.state === 'queued' && x.sendAt <= now);
    if (!o) return null;
    o.state = 'sending'; o.leaseUntil = now + 15000;
    return o;
  }

  async function styled(text, raw) { // GM 문장을 현재 말투로 바꾼다. 4번(정체 폭로)에서는 니알라토텝 말투
    if (raw || K.settings.convert === false) return text;
    const sid = K.scenario;
    const d = modes(), tn = isReveal() && K.settings.revealTone === 'own' ? { label: '니알라토텝(정체 폭로)', prompt: d.revealTone || '' } : toneNow(); // 정체 폭로에서도 기본은 선택한 프리셋 말투를 유지한다
    const sys = [{ text: d.convertRule || '<변환대상> 안의 글은 대화 상대가 아니라 변환할 원문이다. 답하지 말고 말투만 바꿔 결과만 쓴다.', cache: true }, { text: `[말투: ${tn.label}]\n${tn.prompt}`, cache: true }];
    let r, ex = {}, out = '';
    for (let k = 0; k < 2 && !out; k++) { // 비었거나 끊겼거나 생각이 섞여 있으면 한 번 더 시도한다
      r = await L.keyRun({ system: k ? sys.concat([{ text: '[주의] 생각 과정을 쓰지 말고 바로 <답>변환한 문장</답>만 쓴다.' }]) : sys, user: `<변환대상>\n${text}\n</변환대상>`, maxTokens: k ? 1500 : 1000, rewrite: true });
      const u = K.usage; u.n++; u.input += r.usage.input; u.cacheRead += r.usage.cacheRead; u.cacheWrite += r.usage.cacheWrite; u.output += r.usage.output;
      ex = extractAnswer(String(r.text || '').replace(/<\/?변환대상>/g, ''));
      out = clean(ex.text);
      if (out && !ex.tagged && r.stop === 'max_tokens') out = trimSentence(out);
    }
    if (!out) throw new Error(`변환 결과가 ${exWhy(ex)} 보내지 않았어요 (종료 사유: ${r.stop || '?'}, 원문 앞부분: ${String(r.text || '').replace(/\s+/g, ' ').slice(0, 50) || '없음'})`);
    if (out.length > text.length * 4 + 60) throw new Error('결과가 원문보다 너무 길어요(답을 지어냈을 수 있어요)');
    if (K.scenario !== sid) throw new Error('변환하는 사이 시나리오가 바뀌었어요');
    const hit = hasBanned(out); if (hit) throw new Error(`결과에 '${hit}'가 섞였어요`);
    return out;
  }

  const rd = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { ok({}); } }); });
  const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8' }); res.end(JSON.stringify(o)); };
  const okTok = (req) => req.headers['x-gm-token'] === token;
  const userScript = (req, res, file) => { // 서버 주소·토큰을 채워 유저스크립트로 내려 준다
    const base = `http://${req.headers.host || 'localhost:3000'}`;
    let host = 'localhost'; try { host = new URL(base).hostname; } catch { /* 기본값 */ }
    const tpl = fs.readFileSync(path.join(__dirname, 'tools', file), 'utf8');
    res.writeHead(200, { 'content-type': 'text/javascript; charset=utf-8', 'cache-control': 'no-store' });
    res.end(tpl.replace(/__BASE__/g, base).replace(/__TOKEN__/g, token).replace(/__HOST__/g, host));
  };

  const routes = {
    // --- 새 유저스크립트가 쓰는 경로 (토큰 필요) ---
    'POST /api/key/ext/ingest': async (req, res) => {
      if (!okTok(req)) return json(res, 401, { error: 'token' });
      const b = await rd(req);
      K.link.at = Date.now();
      const taken = ingestRows(Array.isArray(b.msgs) ? b.msgs : []);
      json(res, 200, { ok: true, taken });
    },
    'GET /api/key/ext/outbox': async (req, res) => {
      if (!okTok(req)) return json(res, 401, { error: 'token' });
      const q = new URL(req.url, 'http://x').searchParams;
      const was = K.link.input;
      K.link = { at: Date.now(), input: q.get('input') === '1', tab: q.get('tab') === '1', tabs: String(q.get('tabs') || '').slice(0, 200), sent: Number(q.get('sent')) || K.link.sent };
      const o = takeDue();
      if (o || was !== K.link.input) push();
      json(res, 200, { item: o ? { id: o.id, text: o.text } : null, tab: K.settings.tab, keyName: keyName() });
    },
    'POST /api/key/ext/ack': async (req, res) => {
      if (!okTok(req)) return json(res, 401, { error: 'token' });
      const b = await rd(req), o = K.outbox.find((x) => x.id === b.id);
      if (!o) return json(res, 404, { error: 'none' });
      if (b.ok) { o.state = 'sent'; o.sentAt = Date.now(); if (o.meme) { queueMeme(o.meme); o.meme = ''; } if (o.kind === 'error') K.lastErrAt = Date.now(); else if (!K.log.slice(-8).some((x) => x.role === 'key' && x.text === o.text && Date.now() - x.at < 30000)) addLog('key', keyName(), o.text); } // 사이트에서 먼저 되돌아온 같은 줄이 있으면 또 기록하지 않는다
      else { o.tries++; o.state = o.tries >= 3 ? 'failed' : 'queued'; o.sendAt = Date.now() + 2000; event('전송 실패: ' + String(b.error || '').slice(0, 80), o.state === 'failed'); }
      push(); json(res, 200, { ok: true });
    },
    'GET /ingest/key-ai.user.js': async (req, res) => userScript(req, res, 'keyscript.tpl.js'),
    'GET /ingest/keymeme.user.js': async (req, res) => userScript(req, res, 'keymeme.tpl.js'), // 방장(MAIN) 창에 설치: 짤 스크린을 켜고 끈다
    // --- 방장 창의 KEYMeme가 쓰는 경로 (토큰 필요) ---
    'GET /api/key/ext/meme': async (req, res) => { // 주기적으로 물어본다: 띄울 짤이 있으면 하나 준다
      if (!okTok(req)) return json(res, 401, { error: 'token' });
      const q = new URL(req.url, 'http://x').searchParams, now = Date.now(), was = !!(K.memeLink && K.memeLink.at && now - K.memeLink.at < 8000);
      K.memeLink = { at: now, list: q.get('list') === '1', n: Number(q.get('n')) || 0 };
      K.memeQ = (K.memeQ || []).filter((x) => now - x.at < 60000); // 1분 넘게 묵은 짤은 버린다(말과 어긋나므로)
      const it = K.paused || q.get('hold') === '1' ? null : (K.memeQ.shift() || null); // KEYMeme가 일시정지(hold)면 짤을 내주지 않고 신호만 받는다
      if (it || !was) push();
      json(res, 200, { item: it ? { id: it.id, name: it.name } : null });
    },
    'POST /api/key/ext/meme-ack': async (req, res) => {
      if (!okTok(req)) return json(res, 401, { error: 'token' });
      const b = await rd(req), n = String(b.name || '').slice(0, 40);
      if (b.ok) event(`짤 띄움: ${n}`); else event(`짤 띄우기 실패(${n}): ${String(b.error || '').slice(0, 80)}`, true);
      push(); json(res, 200, { ok: true });
    },
    'POST /api/key/ext/meme-titles': async (req, res) => { // 방의 스크린 패널 중 짤 이름을 알려 준다(목록을 만들 때 참고)
      if (!okTok(req)) return json(res, 401, { error: 'token' });
      const b = await rd(req); K.memeTitles = (Array.isArray(b.titles) ? b.titles : []).map((t) => String(t).slice(0, 40)).filter(Boolean).slice(0, 60);
      if (b.add === true) { // KEYMeme의 "목록 읽기": 짤 목록에 없는 이름을 덧붙여 저장한다(쓸 상황은 임시 문구, 이미 있는 줄은 그대로)
        const cur = memeList(), have = new Set(cur.map((m) => memeNorm(m.name))), added = [];
        for (const n of K.memeTitles) { const nm = stripMemePre(n); if (!nm || have.has(memeNorm(nm)) || cur.length + added.length >= 40) continue; have.add(memeNorm(nm)); added.push(nm); }
        if (added.length) {
          K.memeEdit = (memeText() + '\n' + added.map((n) => `${n} - ${n} 느낌에 어울릴 때`).join('\n')).trim().slice(0, 3000);
          event(`짤 목록에 추가했어요: ${added.join(', ')} (쓸 상황은 화면에서 고치세요)`);
        }
      }
      push(); json(res, 200, { ok: true });
    },

    // --- 조작판 화면이 쓰는 경로 ---
    'GET /api/key/state': async (req, res) => json(res, 200, view()),
    'GET /api/key/scen': async (req, res) => { const { items } = scenItems(); json(res, 200, { on: !!K.settings.scenLink, items: items.map(({ key, kind, label, here, seen, state, dflt }) => ({ key, kind, label, here, seen, state, dflt })), text: K.settings.scenLink ? [scenBlock().fixed, scenBlock().live].filter(Boolean).join('\n') : '' }); },
    'POST /api/key/scen/set': async (req, res) => { // 항목별 기본 / 알림 / 숨김
      const b = await rd(req), k = String(b.key || '').slice(0, 80), v = ['auto', 'show', 'hide'].includes(b.state) ? b.state : 'auto'; if (!k) return json(res, 400, { error: 'key' });
      const hs = new Set(K.scenHide || []), ss = new Set(K.scenShow || []); hs.delete(k); ss.delete(k);
      if (v === 'hide') hs.add(k); if (v === 'show') ss.add(k);
      K.scenHide = [...hs].slice(-500); K.scenShow = [...ss].slice(-500); push(); json(res, 200, { ok: true });
    },
    'GET /api/key/known': async (req, res) => json(res, 200, { on: !!K.settings.gmLink, text: K.settings.gmLink ? gmBlock() : '' }), // 연동 미리보기만 새로 읽기
    'POST /api/key/mode': async (req, res) => {
      const b = await rd(req);
      const wasPaused = K.paused, wasMode = K.mode;
      if (b.mode === 5) { if (!K.paused) { K.paused = true; cancelPending(); K.lastErrAt = 0; event(`일시정지(모드 ${order().length + 1}): 발언에 ${K.settings.pauseText || 'error-333'}만 보내요`); } }
      else if (mdef()[b.mode]) {
        const wasReveal = !!(mdef()[wasMode] && mdef()[wasMode].standalone);
        K.mode = Number(b.mode); K.paused = false; gen++;
        if (!isBank() && K.activeQ) { K.activeQ = ''; event('1-2일차 모드가 아니라서 출제된 질문을 거뒀어요'); }
        if (isReveal()) { cancelPending(['reply']); event(`모드 ${dispNum(K.mode)} · ${mdef()[b.mode].label}: 자동 답변을 멈췄어요. 직접 보내기는 ${K.settings.revealTone === 'own' ? '니알라토텝 고유' : '선택한 프리셋'} 말투로 변환돼요`); }
        else { event(`모드 ${dispNum(K.mode)} · ${mdef()[b.mode].label}`); if (wasPaused) cancelPending(['error']); }
        if (wasPaused || wasReveal) K.answeredSeq = lastPLSeq(); // 멈춰 있던 동안 쌓인 말에는 소급해서 답하지 않는다
        schedule();
      }
      else return json(res, 400, { error: 'mode' });
      push(); json(res, 200, { ok: true });
    },
    'POST /api/key/settings': async (req, res) => {
      const b = await rd(req);
      if (b.auto != null) { K.auto = !!b.auto; if (K.auto) { K.calls = Math.min(K.calls, num(K.settings.maxCalls, 1, 5000, 300) - 1); schedule(); } }
      if (b.draft != null) K.draft = !!b.draft;
      const S = K.settings;
      if (b.tab != null) S.tab = String(b.tab).trim().slice(0, 30);
      if (b.keyName != null) S.keyName = String(b.keyName).trim().slice(0, 30) || modes().name || DEFAULTS.keyName;
      if (b.ignoreNames != null) S.ignoreNames = String(b.ignoreNames).slice(0, 200);
      if (b.delayMin != null) S.delayMin = num(b.delayMin, 0, 30, S.delayMin);
      if (b.delayMax != null) S.delayMax = num(b.delayMax, 0, 60, S.delayMax);
      if (b.perMin != null) S.perMin = num(b.perMin, 1, 60, S.perMin);
      if (b.maxCalls != null) S.maxCalls = num(b.maxCalls, 1, 5000, S.maxCalls);
      if (b.replyAll != null) S.replyAll = !!b.replyAll;
      if (b.convert != null) S.convert = !!b.convert;
      if (b.openKnowledge != null) { S.openKnowledge = !!b.openKnowledge; event(S.openKnowledge ? '일반 지식 답변 허용: 켬 (이곳의 일에는 답하지 않아요)' : '일반 지식 답변 허용: 끔'); }
      if (b.banned != null) S.banned = String(b.banned).slice(0, 300);
      if (b.pauseText != null) S.pauseText = String(b.pauseText).trim().slice(0, 100) || 'error-333';
      if (b.pauseGap != null) S.pauseGap = num(b.pauseGap, 1, 300, S.pauseGap);
      if (b.revealTone != null) S.revealTone = b.revealTone === 'own' ? 'own' : 'keep';
      if (b.scenLink != null) { S.scenLink = !!b.scenLink; event(S.scenLink ? '시나리오 정보 연동: 켬 (GM 보조 시나리오의 공개 정보를 KEY가 알아요)' : '시나리오 정보 연동: 끔'); }
      if (b.memeOn != null) { S.memeOn = !!b.memeOn; if (!S.memeOn) K.memeQ = []; event(S.memeOn ? '짤 사용: 켬 (방장 창에 KEYMeme가 있어야 떠요)' : '짤 사용: 끔'); }
      if (b.memeGap != null) S.memeGap = num(b.memeGap, 0, 3600, S.memeGap);
      if (b.gmLink != null) { S.gmLink = !!b.gmLink; event(S.gmLink ? '진행 내용 연동: 켬 (메인의 확정 사실·위치·상황을 KEY가 알아요)' : '진행 내용 연동: 끔'); }
      push(); json(res, 200, { ok: true });
    },
    'POST /api/key/memes/save': async (req, res) => { // 지금 시나리오의 짤 목록을 고치거나(reset이면) 팩 원본으로 되돌린다
      const b = await rd(req);
      if (b.scenario && safeId(b.scenario) !== K.scenario) return json(res, 409, { error: '그사이 다른 시나리오가 불러와져서 저장하지 않았어요' });
      if (b.reset) { K.memeEdit = ''; event('짤 목록을 팩 원본으로 되돌렸어요'); }
      else { K.memeEdit = String(b.text || '').slice(0, 3000); event(K.memeEdit.trim() ? '짤 목록을 저장했어요' : '짤 목록을 비워서 팩 원본을 써요'); }
      push(); json(res, 200, { ok: true });
    },
    'POST /api/key/meme/show': async (req, res) => { // 시험: 사용 설정·최소 간격과 상관없이 지금 띄운다
      const b = await rd(req), n = String(b.name || '').trim().slice(0, 40);
      if (!n) return json(res, 400, { error: 'empty' });
      if (K.paused) return json(res, 409, { error: '일시정지 중에는 띄울 수 없어요' });
      queueMeme(n, true); push(); json(res, 200, { ok: true });
    },
    'POST /api/key/memo': async (req, res) => { const b = await rd(req); K.memo = String(b.memo || '').slice(0, 2000); push(); json(res, 200, { ok: true }); },
    'POST /api/key/direct': async (req, res) => { // GM이 KEY 이름으로 직접 보낸다(현재 말투 프리셋으로 변환해서; raw면 원문 그대로)
      const b = await rd(req), t = clean(b.text);
      if (!t) return json(res, 400, { error: 'empty' });
      if (K.paused) return json(res, 409, { error: '일시정지 중에는 보낼 수 없어요' });
      try { const out = await styled(t, !!b.raw); enqueue(out, 'direct', false); push(); json(res, 200, { ok: true, text: out }); }
      catch (e) { event('말투 변환 실패(보내지 않았어요): ' + String(e.message).slice(0, 100), true); push(); json(res, 502, { error: '말투 변환에 실패해서 보내지 않았어요: ' + e.message }); }
    },
    'POST /api/key/fixed': async (req, res) => {
      const b = await rd(req), f = (modes().fixed || []).find((x) => x.id === b.id);
      if (!f) return json(res, 404, { error: 'none' });
      if (K.paused) return json(res, 409, { error: '일시정지 중에는 보낼 수 없어요' });
      try { enqueue(await styled(f.text, !!b.raw), 'fixed', false); push(); json(res, 200, { ok: true }); }
      catch (e) { event('말투 변환 실패(보내지 않았어요): ' + String(e.message).slice(0, 100), true); push(); json(res, 502, { error: '말투 변환에 실패해서 보내지 않았어요: ' + e.message }); }
    },
    'POST /api/key/tone': async (req, res) => { // 말투 프리셋 선택
      const b = await rd(req);
      if (!tonesAll().some((t) => t.id === b.id)) return json(res, 404, { error: 'none' });
      K.tone = b.id; event(`말투 프리셋: ${toneNow().label}`); push(); json(res, 200, { ok: true });
    },
    'POST /api/key/tone/save': async (req, res) => { // 프리셋 수정(기본 프리셋은 덮어쓰기) 또는 새 프리셋으로 저장
      const b = await rd(req), label = String(b.label || '').trim().slice(0, 24), prompt = String(b.prompt || '').trim().slice(0, 4000);
      if (!label || !prompt) return json(res, 400, { error: '이름과 말투 설명이 필요해요' });
      if (b.asNew) {
        if ((K.customTones || []).length >= 20) return json(res, 400, { error: '직접 만든 프리셋은 20개까지예요' });
        const id = 'c' + Date.now().toString(36); K.customTones.push({ id, label, prompt }); K.tone = id;
      } else {
        const cu = (K.customTones || []).find((t) => t.id === b.id);
        if (cu) { cu.label = label; cu.prompt = prompt; }
        else if ((modes().tones || []).some((t) => t.id === b.id)) K.toneEdits[b.id] = { label, prompt };
        else return json(res, 404, { error: 'none' });
      }
      event('말투 프리셋을 저장했어요'); push(); json(res, 200, { ok: true });
    },
    'POST /api/key/tone/delete': async (req, res) => { // 직접 만든 프리셋만 삭제
      const b = await rd(req), n = (K.customTones || []).length;
      K.customTones = (K.customTones || []).filter((t) => t.id !== b.id);
      if (K.customTones.length === n) return json(res, 404, { error: '직접 만든 프리셋만 지울 수 있어요' });
      if (K.tone === b.id) K.tone = modes().defaultTone || 'normal';
      push(); json(res, 200, { ok: true });
    },
    'POST /api/key/tone/reset': async (req, res) => { // 기본 프리셋을 원래대로
      const b = await rd(req); delete (K.toneEdits || {})[b.id]; push(); json(res, 200, { ok: true });
    },
    // --- 정보 은행 / 질문 은행 (1-2일차) ---
    'POST /api/key/info/save': async (req, res) => {
      const b = await rd(req), title = String(b.title || '').trim().slice(0, 40), text = String(b.text || '').trim().slice(0, 1500);
      if (!title || !text) return json(res, 400, { error: '제목과 내용이 필요해요' });
      const it = b.id && (K.info || []).find((x) => x.id === b.id);
      if (it) { it.title = title; it.text = text; }
      else { if ((K.info || []).length >= 60) return json(res, 400, { error: '정보는 60개까지예요' }); K.info.push({ id: newId(), title, text, open: false }); }
      push(); json(res, 200, { ok: true });
    },
    'POST /api/key/info/open': async (req, res) => {
      const b = await rd(req), it = (K.info || []).find((x) => x.id === b.id);
      if (!it) return json(res, 404, { error: 'none' });
      it.open = !!b.open; event(`정보 '${it.title}': ${it.open ? '공개' : '비공개'}`); push(); json(res, 200, { ok: true });
    },
    'POST /api/key/info/closeall': async (req, res) => { (K.info || []).forEach((x) => { x.open = false; }); event('정보를 모두 비공개로 돌렸어요'); push(); json(res, 200, { ok: true }); },
    'POST /api/key/info/delete': async (req, res) => { const b = await rd(req); K.info = (K.info || []).filter((x) => x.id !== b.id); push(); json(res, 200, { ok: true }); },
    'POST /api/key/q/save': async (req, res) => {
      const b = await rd(req), f = (v, n) => String(v || '').trim().slice(0, n);
      const q = { title: f(b.title, 40), text: f(b.text, 300), a: f(b.a, 100), b: f(b.b, 100), truth: f(b.truth, 300), policy: ['honest', 'wrong', 'push', 'unsure'].includes(b.policy) ? b.policy : 'honest', say: f(b.say, 300) };
      if (!q.title || !q.text || !q.a || !q.b) return json(res, 400, { error: '제목, 질문, 선택지 A·B가 필요해요' });
      const it = b.id && (K.questions || []).find((x) => x.id === b.id);
      if (it) Object.assign(it, q);
      else { if ((K.questions || []).length >= 80) return json(res, 400, { error: '질문은 80개까지예요' }); K.questions.push({ id: newId(), ...q }); }
      push(); json(res, 200, { ok: true });
    },
    'POST /api/key/q/delete': async (req, res) => { const b = await rd(req); K.questions = (K.questions || []).filter((x) => x.id !== b.id); if (K.activeQ === b.id) K.activeQ = ''; push(); json(res, 200, { ok: true }); },
    'POST /api/key/q/ask': async (req, res) => { // 질문을 KEY 이름으로 채팅에 내고, 그 질문의 방침을 KEY에게 건다
      const b = await rd(req), q = (K.questions || []).find((x) => x.id === b.id);
      if (!q) return json(res, 404, { error: 'none' });
      if (K.paused) return json(res, 409, { error: '일시정지 중에는 출제할 수 없어요' });
      if (!isBank()) return json(res, 409, { error: '질문 출제는 1-2일차 모드에서만 할 수 있어요' });
      try {
        const head = await styled(q.text, !!b.raw);
        enqueue(`${head} A. ${q.a} / B. ${q.b}`, 'question', false);
        K.activeQ = q.id; event(`질문 출제: ${q.title} (방침: ${({ honest: '정직', wrong: '틀린 값', push: '한쪽 밀기', unsure: '모르는 척' })[q.policy]})`); push(); json(res, 200, { ok: true });
      } catch (e) { event('질문 변환 실패(출제하지 않았어요): ' + String(e.message).slice(0, 100), true); push(); json(res, 502, { error: '말투 변환에 실패해서 출제하지 않았어요: ' + e.message }); }
    },
    'POST /api/key/q/end': async (req, res) => { K.activeQ = ''; event('질문 종료: 방침을 거뒀어요'); push(); json(res, 200, { ok: true }); },
    'POST /api/key/draft': async (req, res) => { // 초안을 (고쳐서) 보내거나 버린다
      const b = await rd(req), i = K.drafts.findIndex((x) => x.id === b.id);
      if (i < 0) return json(res, 404, { error: 'none' });
      if (K.paused && b.send) return json(res, 409, { error: '일시정지 중에는 보낼 수 없어요' });
      if (b.send) { const t = clean(b.text || K.drafts[i].text); if (t) enqueue(t, 'draft', false); }
      K.drafts.splice(i, 1); push(); json(res, 200, { ok: true });
    },
    'POST /api/key/run': async (req, res) => { json(res, 200, { ok: true }); run(true); },
    'POST /api/key/stop': async (req, res) => { // 즉시 정지: 보내려던 글을 모두 취소하고 자동 응답을 끈다
      K.auto = false; cancelPending(); // 일시정지(오류 코드 출력)와는 별개: 자동 응답만 끄고 대기 중인 글을 모두 취소한다
      event('즉시 정지: 자동 응답을 끄고 대기 중인 글을 모두 취소했어요', true); push(); json(res, 200, { ok: true });
    },
    'POST /api/key/test': async (req, res) => { // 사이트 없이 시험: PL 발언을 흉내 낸다
      const b = await rd(req), t = String(b.text || '').trim();
      if (!t) return json(res, 400, { error: 'empty' });
      addLog('pl', String(b.name || '시험').slice(0, 20), t); push(); schedule(); json(res, 200, { ok: true });
    },
    'POST /api/key/scenario': async (req, res) => { // 시나리오 불러오기: 지금 시나리오를 저장하고, 대기 중인 글을 모두 취소한 뒤 새 시나리오의 상태만 불러온다
      const b = await rd(req), id = safeId(b.id);
      if (!hasPack(id)) return json(res, 404, { error: '그런 시나리오 팩이 없어요' });
      if (id === K.scenario) return json(res, 200, { ok: true });
      const from = K.scenario;
      cancelPending(); clearTimeout(saveTimer); writeNow();
      busy = false; again = false; recent.clear();
      loadScenario(id);
      event(`시나리오 불러오기: ${(scenarioList().find((x) => x.id === from) || {}).title || from} → ${(scenarioList().find((x) => x.id === id) || {}).title || id}`);
      push(); json(res, 200, { ok: true });
    },
    'POST /api/key/scenario/prompt': async (req, res) => { // 지금 시나리오의 설정 프롬프트를 고치거나(reset이면) 팩 원본으로 되돌린다
      const b = await rd(req);
      if (b.scenario && safeId(b.scenario) !== K.scenario) return json(res, 409, { error: '그사이 다른 시나리오가 불러와져서 저장하지 않았어요' }); // 다른 시나리오에 잘못 저장되지 않게
      const isOpen = b.which === 'open', key = isOpen ? 'openEdit' : 'commonEdit', name = isOpen ? '일반 지식용 설정 프롬프트' : '설정 프롬프트';
      if (b.reset) { K[key] = ''; event(`${name}를 팩 원본으로 되돌렸어요`); }
      else {
        const t = String(b.prompt || '').trim().slice(0, 8000);
        if (!t) return json(res, 400, { error: `${name}가 비어 있어요` });
        const orig = String((isOpen ? modes().openCommon : modes().common) || '').trim();
        K[key] = t === orig ? '' : t; event(`${name}를 저장했어요`);
      }
      push(); json(res, 200, { ok: true });
    },
    'POST /api/key/reset': async (req, res) => {
      const keep = { scenario: K.scenario, settings: K.settings, usage: K.usage, link: K.link, mode: K.mode, memo: K.memo, draft: K.draft, tone: K.tone, toneEdits: K.toneEdits, customTones: K.customTones, commonEdit: K.commonEdit, openEdit: K.openEdit, info: K.info, infoSeeded: K.infoSeeded, questions: K.questions, qSeeded: K.qSeeded, activeQ: K.activeQ, memeEdit: K.memeEdit };
      Object.assign(K, fresh(K.scenario), keep); busy = false; again = false; clearTimeout(timer); recent.clear(); event('대화 기록을 비웠어요'); push(); json(res, 200, { ok: true });
    },
  };
  return { K, routes, ingestRows };
}
module.exports = { create, DEFAULTS };
