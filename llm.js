// LLM 모듈: 읽기(READ_MODEL, 기본 Haiku) → 쓰기(WRITE_MODEL, 기본 Haiku) 2단계. 시나리오 구조화·로그 분석은 드물게 한 번 돌리는 작업이라 기본 Sonnet.
// ANTHROPIC_API_KEY 가 없으면 자동으로 목업 모드로 동작한다.
const READ_MODEL = process.env.READ_MODEL || process.env.MODEL || 'claude-haiku-5-5';
const WRITE_MODEL = process.env.WRITE_MODEL || process.env.MODEL || 'claude-haiku-5-5';
const HEAVY_MODEL = process.env.HEAVY_MODEL || 'claude-sonnet-5-5'; // 시나리오 구조화·로그 분석 기본값(품질 우선, 호출이 드묾)
// 키 정리: .bat에서 'set KEY=값 '처럼 뒤에 공백이 붙거나 따옴표·'ANTHROPIC_API_KEY=' 글자까지 같이 복사된 경우를 걸러 준다
function cleanKey(k) { return String(k || '').replace(/^\uFEFF/, '').trim().replace(/^ANTHROPIC_API_KEY\s*=\s*/i, '').replace(/^["'`]+|["'`]+$/g, '').replace(/\s+/g, ''); }
const RAW_KEY = process.env.ANTHROPIC_API_KEY;
const API_KEY = cleanKey(RAW_KEY);
const KEY_CLEANED = !!RAW_KEY && RAW_KEY !== API_KEY; // 공백·따옴표를 지웠음
const keyMask = () => (API_KEY ? `${API_KEY.slice(0, 7)}…${API_KEY.slice(-4)} (${API_KEY.length}자)` : '(없음)');
const MOCK = process.env.MOCK === '1' || !API_KEY;
const BASE = process.env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com';
const TYPES = ['유지', '맥거핀', '복선', '돌발'];
const P = require('./profiles');
const F = require('./fit');
const C = require('./criteria');
const CS = require('./cases');
const HDX = require('./handout');

// ---------- 공통 ----------
// ---------- API 요청: 실패 안내 + 자동 재시도 ----------
// 오류 메시지는 항상 "LLM <상태코드>: ..."로 시작한다(다른 곳에서 이 앞부분으로 오류를 가려낸다). 뒤에 원인과 고치는 법, 마지막에 서버 원문을 붙인다.
function errHint(status, raw) {
  let msg = raw; try { const j = JSON.parse(raw); msg = (j.error && j.error.message) || raw; } catch (e) { /* 원문 그대로 */ }
  const low = String(msg).toLowerCase();
  let why = '';
  if (status === 401) why = 'API 키가 거절됐어요. local-env.bat의 ANTHROPIC_API_KEY를 확인하세요: sk-ant-로 시작하는 키 전체를 앞뒤 공백·따옴표 없이 넣고, 콘솔(console.anthropic.com)에서 삭제·비활성화되지 않은 키인지, 다른 서비스의 키가 아닌지 보세요. 고친 뒤 start.bat을 다시 실행하세요.';
  else if (status === 403) why = '이 키로는 이 요청을 할 수 없어요(권한·조직·지역 제한). 키가 속한 워크스페이스가 이 모델을 쓸 수 있는지 콘솔에서 확인하세요.';
  else if (status === 404) why = '모델 이름을 찾을 수 없어요. READ_MODEL·WRITE_MODEL·HEAVY_MODEL·STRUCT_MODEL·KEY_MODEL 값이 맞는지, 이 키로 쓸 수 있는 모델인지 확인하세요.';
  else if (status === 400 && /credit balance|billing|plans? & billing/.test(low)) why = '크레딧이 부족해요. 콘솔의 Plans & Billing에서 충전하세요.';
  else if (status === 413) why = '요청이 너무 커요. 시나리오·로그를 나눠서 시도하세요.';
  else if (status === 429) why = '요청 한도를 넘었어요(분당 처리량 등). 자동으로 다시 시도했지만 계속 막혔어요. 잠시 뒤 다시 하거나, 시나리오 구조화는 local-env.bat에 set STRUCT_PAR=1을 넣어 동시 처리 수를 줄여 보세요.';
  else if (status === 529 || status >= 500) why = 'Anthropic 서버가 바쁘거나 문제가 있어요. 자동으로 다시 시도했지만 계속 실패했어요. 잠시 뒤 다시 시도하세요.';
  return `${why ? why + ' ' : ''}(원문: ${String(msg).slice(0, 300)})`;
}
const sleepMs = (ms, signal) => new Promise((resolve, reject) => {
  const t = setTimeout(resolve, ms);
  if (signal) signal.addEventListener('abort', () => { clearTimeout(t); const e = new Error('aborted'); e.name = 'AbortError'; reject(e); }, { once: true });
});
const RETRY_STATUS = new Set([429, 500, 502, 503, 529]);
async function post(bodyObj, signal) {
  const body = JSON.stringify(bodyObj);
  for (let n = 0; ; n++) {
    let res;
    try {
      res = await fetch(`${BASE}/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' }, body, signal });
    } catch (e) {
      if (e && e.name === 'AbortError') throw e;
      if (n < 2) { await sleepMs(1500 * (n + 1), signal); continue; }
      const c = e && e.cause && (e.cause.code || e.cause.message);
      throw new Error(`LLM 연결 실패: Anthropic 서버에 연결하지 못했어요. 인터넷·방화벽·VPN·프록시를 확인하세요. (${c || e.message})`);
    }
    if (res.ok) return res;
    const raw = await res.text();
    if (RETRY_STATUS.has(res.status) && n < 3) {
      const ra = Number(res.headers.get('retry-after'));
      await sleepMs(Math.min(20000, ra > 0 ? ra * 1000 : 2000 * (n + 1)), signal); continue;
    }
    const e = new Error(`LLM ${res.status}: ${errHint(res.status, raw)}`); e.status = res.status; throw e;
  }
}
// 키가 맞는지 토큰 비용 없이 확인한다(모델 목록 조회). 시작할 때와 /api/llm-check에서 쓴다.
async function checkKey() {
  if (MOCK) return { ok: false, mock: true, msg: API_KEY ? '목업 모드로 켰어요(MOCK=1).' : 'ANTHROPIC_API_KEY가 없어서 목업 모드예요. local-env.bat에 키를 넣으세요.' };
  try {
    const res = await fetch(`${BASE}/v1/models?limit=1`, { headers: { 'x-api-key': API_KEY, 'anthropic-version': '2023-06-01' }, signal: AbortSignal.timeout(15000) });
    if (res.ok) return { ok: true, msg: '키 확인됨' + (KEY_CLEANED ? ' (키 앞뒤의 공백·따옴표는 자동으로 지웠어요)' : '') };
    return { ok: false, status: res.status, msg: `LLM ${res.status}: ${errHint(res.status, await res.text())}` };
  } catch (e) { return { ok: false, msg: `LLM 연결 실패: ${e.name === 'TimeoutError' ? '15초 안에 응답이 없어요' : (e.cause && (e.cause.code || e.cause.message)) || e.message}` }; }
}

async function call(model, system, user, maxTokens, signal, extra) {
  // system: [{text, cache?}]. cache:true 인 블록까지의 앞부분이 프롬프트 캐시 대상이 된다.
  const sys = system.map((b) => (b.cache
    ? { type: 'text', text: b.text, cache_control: { type: 'ephemeral' } }
    : { type: 'text', text: b.text }));
  const t0 = Date.now();
  const res = await post({ model, max_tokens: maxTokens, system: sys, messages: [{ role: 'user', content: user }], ...(extra || {}) }, signal);
  const data = await res.json();
  const u = data.usage || {};
  const usage = { input: u.input_tokens || 0, cacheRead: u.cache_read_input_tokens || 0, cacheWrite: u.cache_creation_input_tokens || 0, output: u.output_tokens || 0 };
  usage.promptTotal = usage.input + usage.cacheRead + usage.cacheWrite;
  usage.ms = Date.now() - t0; // 응답이 다 오기까지 걸린 시간
  return { text: (data.content || []).map((c) => c.text || '').join(''), usage, stop: data.stop_reason || '' };
}

// 스트리밍 호출: 글자가 오는 대로 onText(누적 전체 글자)를 부르고, 끝나면 call()과 같은 모양으로 돌려준다
const STREAM = process.env.STREAM !== '0';
async function callStream(model, system, user, maxTokens, signal, onText) {
  const sys = system.map((b) => (b.cache ? { type: 'text', text: b.text, cache_control: { type: 'ephemeral' } } : { type: 'text', text: b.text }));
  const t0 = Date.now();
  const res = await post({ model, max_tokens: maxTokens, stream: true, system: sys, messages: [{ role: 'user', content: user }] }, signal);
  const rd = res.body.getReader(), dec = new TextDecoder();
  let buf = '', text = '', stop = '';
  const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, promptTotal: 0 };
  for (;;) {
    const { done, value } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true }).replace(/\r\n/g, '\n');
    let i;
    while ((i = buf.indexOf('\n\n')) >= 0) {
      const ev = buf.slice(0, i); buf = buf.slice(i + 2);
      const line = ev.split('\n').find((l) => l.startsWith('data:'));
      if (!line) continue;
      let j; try { j = JSON.parse(line.slice(5)); } catch (e) { continue; }
      if (j.type === 'message_start' && j.message && j.message.usage) {
        const u = j.message.usage; usage.input = u.input_tokens || 0; usage.cacheRead = u.cache_read_input_tokens || 0; usage.cacheWrite = u.cache_creation_input_tokens || 0; usage.output = u.output_tokens || 0;
      } else if (j.type === 'content_block_delta' && j.delta && j.delta.text) { text += j.delta.text; if (onText) onText(text); }
      else if (j.type === 'message_delta') { if (j.usage && j.usage.output_tokens != null) usage.output = j.usage.output_tokens; if (j.delta && j.delta.stop_reason) stop = j.delta.stop_reason; }
      else if (j.type === 'error') throw new Error('LLM stream: ' + JSON.stringify(j.error || j));
    }
  }
  usage.promptTotal = usage.input + usage.cacheRead + usage.cacheWrite;
  usage.ms = Date.now() - t0;
  return { text, usage, stop };
}
// 스트리밍 중 "options":[ ... ] 에서 끝까지 완성된 선택지 객체들의 글자를 돌려준다
function completedOptions(text) {
  const k = text.indexOf('"options"'); if (k < 0) return [];
  let i = text.indexOf('[', k); if (i < 0) return [];
  const out = []; let depth = 0, inStr = false, start = -1;
  for (i += 1; i < text.length; i++) {
    const c = text[i];
    if (inStr) { if (c === '\\') { i++; continue; } if (c === '"') inStr = false; continue; }
    if (c === '"') { inStr = true; continue; }
    if (c === '{') { if (depth === 0) start = i; depth++; }
    else if (c === '}') { depth--; if (depth === 0 && start >= 0) { out.push(text.slice(start, i + 1)); start = -1; } }
    else if (c === ']' && depth === 0) break;
  }
  return out;
}

// 깨진 JSON을 최대한 살린다: 문자열 안의 이스케이프 안 된 큰따옴표(대사 등)를 \"로 고치고, 끝에 붙은 쉼표를 지우고,
// 첫 객체가 닫히는 곳에서 끊는다(뒤에 붙은 설명 속 중괄호 무시). 닫는 따옴표인지는 다음 글자로 판단한다.
// 답변이 중간에 잘렸으면(닫히지 않은 문자열·괄호) 완성된 부분까지만 남기고 닫아 준다 → truncated=true
function repairJSON(text, start) {
  let out = '', inStr = false, closed = false;
  const stack = [];
  const nextNonSpace = (i) => { let j = i; while (j < text.length && /\s/.test(text[j])) j++; return j; };
  for (let i = start; i < text.length; i++) {
    const c = text[i];
    if (inStr) {
      if (c === '\\') { if (i + 1 < text.length) { out += c + text[i + 1]; i++; } continue; }
      if (c === '"') {
        const j = nextNonSpace(i + 1), nx = text[j];
        let ok = nx === undefined || '}]:'.includes(nx);
        if (nx === ',') { // 쉼표 뒤에 새 키/값이 이어질 때만 닫는 따옴표로 본다 (대사 속 쉼표 "가자", 그리고… 는 안쪽 따옴표)
          const k = nextNonSpace(j + 1);
          ok = k >= text.length || /["{\[\]}\-0-9]/.test(text[k]) || /^(true|false|null)/.test(text.slice(k, k + 5));
        }
        if (ok) { inStr = false; out += c; } else out += '\\"'; // 안쪽 따옴표
        continue;
      }
      out += c === '\n' ? '\\n' : c === '\r' ? '' : c === '\t' ? '\\t' : c; // 문자열 속 줄바꿈도 허용
      continue;
    }
    if (c === '"') { inStr = true; out += c; continue; }
    if (c === ',' && /[}\]]/.test(text[nextNonSpace(i + 1)] || '')) continue; // 끝 쉼표
    if (c === '{' || c === '[') stack.push(c);
    if (c === '}' || c === ']') { stack.pop(); out += c; if (!stack.length) { closed = true; break; } continue; }
    out += c;
  }
  if (closed) return { json: out, truncated: false };
  // 잘린 답변: 열린 문자열을 닫고, 값이 비어 있는 키·끝 쉼표를 정리한 뒤 열린 괄호를 닫는다
  if (inStr) out += '"';
  if (stack[stack.length - 1] === '{') out = out.replace(/([{,])\s*"(?:[^"\\]|\\.)*"\s*$/, (m, d) => (d === '{' ? '{' : '')); // 값 없는 키
  out = out.replace(/:\s*$/, ': null').replace(/,\s*$/, '');
  while (stack.length) out += stack.pop() === '{' ? '}' : ']';
  return { json: out, truncated: true };
}
function extractJSON(text, meta) {
  const s = text.indexOf('{'), e = text.lastIndexOf('}');
  if (s < 0) throw new Error('JSON을 찾지 못했습니다');
  if (e > s) { try { return JSON.parse(text.slice(s, e + 1)); } catch (first) { /* 아래에서 복구 */ } }
  try { const r = repairJSON(text, s); const o = JSON.parse(r.json); if (meta) meta.truncated = r.truncated; return o; }
  catch (e2) { throw new Error(e > s ? 'JSON 문법 오류를 복구하지 못했습니다' : 'JSON을 찾지 못했습니다'); }
}

// AI 호출 + JSON 읽기. 깨지면 "따옴표는 \" 로" 안내를 붙여 1회 다시 묻고, 그래도 안 되면 어느 단계인지와 응답 앞부분을 오류에 담는다
const addUsage = (a, b) => { const o = {}; for (const k of ['input', 'cacheRead', 'cacheWrite', 'output', 'promptTotal', 'ms']) o[k] = (a[k] || 0) + (b[k] || 0); return o; };
async function callJSON(label, model, system, user, maxTokens, signal) {
  let usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, promptTotal: 0, ms: 0 }, lastErr, head = '', salvage = null, max = maxTokens, note = '';
  let attempts = 2;
  for (let attempt = 0; attempt < attempts; attempt++) {
    const u = attempt ? user + '\n\n(' + note + ' JSON 하나만 다시 출력하세요. 문자열 안의 큰따옴표는 \\"로 쓰거나 작은따옴표를 쓰고, 설명이나 코드블록 없이 {로 시작해 }로 끝내세요.)' : user;
    const r = await call(model, system, u, max, signal);
    usage = addUsage(usage, r.usage);
    const cut = r.stop === 'max_tokens';
    try {
      const meta = {}; const o = extractJSON(r.text, meta);
      if (!cut && !meta.truncated) return { o, usage, text: r.text };
      if (!salvage) salvage = { o, text: r.text }; // 잘린 답변에서 살린 부분(다시 받아도 또 잘리면 이걸 쓴다)
      lastErr = new Error('답변이 길어서 중간에 잘렸어요');
    } catch (e) { lastErr = e; }
    head = r.text.slice(0, 200).replace(/\s+/g, ' ');
    if (!String(r.text || '').trim() && attempts < 3) attempts = 3; // AI가 빈 답을 준 경우에는 한 번 더 시도한다
    if (cut) { max = Math.min(Math.round(max * 2), 8000); note = '직전 답변이 길어서 중간에 잘렸습니다. 같은 내용을 더 간결하게(문장을 짧게) 쓰세요.'; }
    else note = '직전 답변은 JSON 문법 오류였습니다.';
  }
  if (salvage) { salvage.o._truncated = true; return { o: salvage.o, usage, text: salvage.text, truncated: true }; }
  throw new Error(`${label} 단계에서 AI 답변을 읽지 못했어요 (${lastErr.message}). 답변 앞부분: "${head}"`);
}
const arr = (a) => (Array.isArray(a) ? a.map(String) : []);
const clamp = (n, lo = 0, hi = 100) => Math.max(lo, Math.min(hi, Math.round(Number(n) || 0)));

// 시나리오는 항상 같은 글자열이어야 캐시가 적중한다 → current_scene(자주 바뀜)은 제외하고 user 쪽으로 보낸다.
// 근거 문장(src)·검수 메타(src_ok)·미해결 질문(questions)은 GM 검수용이라 AI 프롬프트에서 뺀다 → 토큰 절감 + 캐시 안정
const GM_ONLY_KEYS = new Set(['src', 'src_ok', 'questions']);
// 비용 절감: 씬이 많은 시나리오는 지금 씬과 바로 이어진 씬(나가는 길·들어오는 길)만 자세히 보내고, 나머지 씬은 이름·가는 길·한 줄만 보낸다.
// 멀리 있는 인물·핸드아웃도 줄인다. 사실(facts)·비밀(secrets)은 일관성과 안전을 위해 전부 보낸다. 지금 씬이 바뀌면 보내는 글이 달라져 캐시를 한 번 다시 쓴다.
// options.json 의 cost.slim 으로 끌 수 있다.
function slimCfg() { try { return { slim: true, minScenes: 12, indexChars: 28, ...((F.cfg().cost) || {}) }; } catch (e) { return { slim: false }; } }
function slimScenario(sc, k) {
  const scenes = sc.scenes || [], cur = sc.current_scene;
  const near = new Set([cur]);
  const curS = scenes.find((s) => s.id === cur);
  ((curS && curS.exits) || []).forEach((e) => e && e.to && near.add(e.to));
  scenes.forEach((s) => { if ((s.exits || []).some((e) => e && e.to === cur)) near.add(s.id); });
  const cut = (t, n) => { const x = String(t || '').replace(/\s+/g, ' '); return x.length > n ? x.slice(0, n) + '…' : x; };
  return {
    ...sc,
    scenes: scenes.map((s) => (near.has(s.id) ? s : { id: s.id, name: s.name, ...(s.description ? { description: cut(s.description, k.indexChars) } : {}), exits: (s.exits || []).map((e) => ({ to: e.to })) })),
    npcs: (sc.npcs || []).map((n) => (!n.scene || near.has(n.scene) ? n : { id: n.id, name: n.name, scene: n.scene, voice: cut(n.voice, 40) })),
    handouts: (sc.handouts || []).map((h) => (!h.scene || near.has(h.scene) ? h : { id: h.id, title: h.title, kind: h.kind, scene: h.scene })),
  };
}
function scenarioText(sc) {
  const k = slimCfg();
  const src = k.slim && (sc.scenes || []).length >= k.minScenes ? slimScenario(sc, k) : sc;
  const { current_scene, ...rest } = src;
  return (src === sc ? '[시나리오 전체]\n' : '[시나리오 — 지금 씬과 이어진 씬만 자세히, 나머지 씬은 이름·가는 길 위주의 목차]\n') + JSON.stringify(rest, (k2, v) => (GM_ONLY_KEYS.has(k2) || k2 === 'body' || k2 === 'draft' || k2 === 'meta' || k2 === 'wear' ? undefined : v));
}
const txt = (x) => (typeof x === 'string' ? x : (x && x.text) || '');
const curScene = (sc) => sc.scenes.find((s) => s.id === sc.current_scene) || sc.scenes[0];
const logLines = (lines) => lines.map((m) => `[${m.speaker}] ${m.name ? m.name + ': ' : ''}${m.text}`);
const ledgerTexts = (state) => (state.ledger || []).filter((f) => f.status === 'confirmed').map((f) => f.text).slice(-30);
const memoryView = (m) => ({ summary: m.summary, npc_attitudes: m.npc_attitudes, pl_actions: m.pl_actions, open_threads: m.open_threads });

// ---------- 1단계: 읽기 (Haiku) ----------
const READ_BASE = `너는 TRPG 세션의 진행 상황을 읽는 분석기다. GM 전용 도구이며 PL에게는 보이지 않는다.
시나리오 전체, 지금까지의 요약, 이전 상태, 최근 로그를 읽고 JSON 하나만 출력한다.
- kind: 마지막 PL 발화(들)의 종류. act(PL이 스스로 하는 행동을 선언하며 진행함. 예: "서랍을 뒤져봅니다"), ask(GM에게 질문하거나 정보·결과를 요청함. 예: "여기서 뭐가 보이나요?"), roll(판정·규칙 적용을 요청하거나 판정 결과를 알림), pc(PC끼리의 대화·연기·상의), solo(혼잣말·독백·생각·감탄), chat(잡담, 웃음, 잠시 대기, 룰 질문 등 OOC). 판단 기준은 "GM이 응답하지 않으면 장면이 멈추는가"이다. 여러 발화가 섞이면 GM의 응답이 필요한 쪽을 우선하되, 애매하면 pc나 solo로 본다(AI 호출을 아끼기 위해 보수적으로).
- is_action: kind가 act, ask, roll이면 true, 그 외(pc, solo, chat)는 false.
- reason: 위 판단의 이유를 한 줄(40자 이내)로. 누가 무엇을 했고 GM이 왜 응답해야 하는지(또는 왜 필요 없는지)를 쓴다. 예: "알렉이 서랍 조사를 선언해 GM의 묘사와 판정이 필요해요", "PC끼리 의논 중이라 GM 응답이 필요 없어요".
- state.pending: GM이 아직 답하지 않은 PL의 선언·요청·질문을 한 줄(80자 이내)로 쓴다. 그 사이에 낀 PC끼리의 잡담·혼잣말·웃음·감탄은 넣지 않는다. 같은 선언에 대한 판정 요청과 판정 결과(누가 성공/실패했는지)는 이 한 줄에 합친다. 예: "지은비가 '심연과 무저갱' 이미지를 말함 → 로자리가 지능 판정 요청, 로이 실패·영진 보통 성공". prev_state.pending이 있고 그 뒤 로그에 GM의 진행 발화가 없으면 유지·갱신하고, GM이 이미 답했고 새 선언이 없으면 빈 문자열.
- state.situation: 현재 상황 한 줄. state.progress: 시나리오 목표 기준 진행도 0~100.
- state.sit: 현재 상황의 유형 id. 아래 [상황 유형] 목록의 id 중 하나만 쓴다(목록에 없으면 etc).
- state.clues_new: 이번에 새로 찾았거나 새로 드러난 단서의 이름만(최대 5개, 없으면 []). prev_state.clues_found에 이미 있는 것은 다시 쓰지 않는다. 입력 scene_changed가 true이면 현재 씬 기준으로 다시 정리해 이 씬에서 이미 찾은 단서를 모두 쓴다.
- state.missing_clues: 현재 씬에서 아직 못 찾은 단서. prev_state.missing_clues와 같으면 이 필드를 통째로 생략한다(바뀌었거나 scene_changed가 true일 때만 쓴다).
- state.repeat: PL이 같은 장소·행동을 반복한 횟수(마지막 GM 진행 이후).
- state.mood: PL 분위기 한 줄(예: 느긋함, 지루함, 긴장).
- state.dev: PC들의 행동이 시나리오 줄기에서 얼마나 벗어났는지. none(시나리오가 예상하는 진행), minor(씬·장소는 같은데 방법·순서·소품이 시나리오와 다름), major(시나리오에 없는 장소·사건으로 가거나 경로를 건너뜀). 판단은 지금 씬의 exits·clues와 로그 비교로 한다. state.dev_note: 무엇이 달라졌는지 한 줄(60자 이내, none이면 빈 문자열). state.rejoin: major일 때 시나리오에서 PL이 결국 돌아갈 다음 목표 씬 이름(40자 이내, 아니면 빈 문자열).
- state.skipped: dev가 major일 때, 시나리오 경로상 아직 거치지 않았는데 PL이 건너뛴 씬 이름들(최대 3개, 아니면 빈 배열).
- state.where: PC들과 이 장면의 주요 NPC가 지금 어디에 있는지 한 줄(예: "PC들·로저: 1층 응접실, 로자리: 응접실 소파에서 기침 중"). 로그에 이동(올라간다·내려간다·나간다·도착)이 나오면 갱신하고, 불분명하면 prev_state.where를 유지한다. 로그에 없는 위치를 지어내지 않는다.
- hits: new_pl_messages(i는 번호)의 발언마다 아래 [성향 기준]에 해당하는 기준 id를 보고한다. 점수는 계산하지 않는다(서버가 계산). 발언마다 축별로 가장 강한 기준 하나만, 해당 없으면 내지 않는다. 안정↔혼돈은 시나리오·GM의 직전 진행에서 벗어났는지로 판단한다. o는 기회가 있었는데 택한 경우만 true(아니면 생략). q는 근거 발언의 일부를 20자 이내로, 큰따옴표 없이. new_pl_messages가 비어 있으면 [].
- fixes: voice_lines(음성 인식으로 받아 적은 PL 발언 [{id,text}])가 있을 때만 쓴다. 인식이 틀렸다고 확신하는 줄만 {"id":"그 줄 id","text":"고친 전체 문장","conf":0~1}로 낸다. 고치는 것: 시나리오의 인물·장소·용어와 발음이 비슷하게 잘못 받아 적힌 말, 명백한 받아쓰기 오류. 고치지 않는 것: 말의 뜻, 숫자·판정 결과, 말투·문장 다듬기, 없는 말 추가. 고칠 줄이 없으면 [] (대부분 [] 이다).
형식: {"kind":"act","is_action":true,"reason":"","state":{"pending":"","situation":"","progress":0,"clues_new":[],"repeat":0,"mood":"","where":"","dev":"none","dev_note":"","rejoin":"","skipped":[],"sit":"investigate"},"hits":[{"who":"이름","i":0,"id":"E2","o":true,"q":""}],"fixes":[]}`;
const readSystem = () => READ_BASE + '\n\n[상황 유형]\n' + CS.sitBlock() + '\n\n' + C.promptBlock(P.PL_AXES);

// 음성 인식으로 들어온 줄(아직 교정 검사를 안 거친 것)만 AI에게 보여 준다. 최근 10줄 안에서 최대 6개.
function voiceLines(state, speaker) {
  if (state.settings && state.settings.voiceFix === false) return [];
  return state.log.slice(-10).filter((m) => m.voice && m.id && !m.vchk && !m.noFix && m.speaker === speaker).slice(-6).map((m) => ({ id: m.id, text: String(m.text).slice(0, 200) }));
}
function normFixes(a) {
  return (Array.isArray(a) ? a : []).map((f) => ({ id: String((f && f.id) || ''), text: String((f && f.text) || '').replace(/\s+/g, ' ').trim().slice(0, 300), conf: Math.max(0, Math.min(1, Number(f && f.conf) || 0)) })).filter((f) => f.id && f.text).slice(0, 8);
}
function readInput(state) {
  return JSON.stringify({
    current_scene_id: state.scenario.current_scene,
    scene_changed: !(state.reader && state.reader.sc === state.scenario.current_scene),
    prev_state: state.reader ? { pending: state.reader.pending || '', situation: state.reader.situation, progress: state.reader.progress, clues_found: state.reader.clues_found, missing_clues: state.reader.missing_clues || [], where: state.reader.where || '' } : null,
    memory: memoryView(state.memory),
    decisions: state.decisions.slice(-10),
    ledger: ledgerTexts(state),
    ...(voiceLines(state, 'PL').length ? { voice_lines: voiceLines(state, 'PL') } : {}),
    new_pl_messages: state.log.slice(state.sigIdx || 0).filter((m) => m.speaker === 'PL').map((m, i) => ({ i, who: m.name || 'PL', text: m.text })),
    log: logLines(state.log.slice(state.memory.upto)),
  });
}

// 읽기 결과의 단서: AI는 바뀐 것만 돌려주고(clues_new), 서버가 이전 값과 합친다. 씬이 바뀌었으면 AI가 새로 정리한 값을 쓴다. 옛 형식(clues_found 전체)도 받아 준다.
function clueState(state, s) {
  const prev = state.reader || {}, same = prev.sc === state.scenario.current_scene;
  let found;
  if (Array.isArray(s.clues_new)) found = same ? [...new Set([...(prev.clues_found || []), ...arr(s.clues_new)])] : arr(s.clues_new);
  else if (Array.isArray(s.clues_found)) found = arr(s.clues_found);
  else found = same ? (prev.clues_found || []) : [];
  const missing = Array.isArray(s.missing_clues) ? arr(s.missing_clues) : (same ? (prev.missing_clues || []) : []);
  return { clues_found: found, missing_clues: missing.filter((m) => !found.includes(m)), sc: state.scenario.current_scene };
}
async function read(state) {
  if (MOCK) return mockRead(state);
  const { o, usage } = await callJSON('상황 읽기', READ_MODEL, [{ text: readSystem() }, { text: scenarioText(state.scenario), cache: true }], readInput(state), 1500);
  // 요약 시점 판단용: 시나리오(고정 앞부분)를 뺀, 매번 새로 들어가는 부분의 크기. 캐시가 동작하면 캐시 밖 입력이 곧 그 크기다.
  usage.dyn = usage.cacheRead + usage.cacheWrite > 0 ? usage.input : Math.max(0, usage.promptTotal - estTokens(readSystem() + scenarioText(state.scenario)));
  const s = o.state || {};
  const hits = (Array.isArray(o.hits) ? o.hits : []).map((h) => ({
    who: String(h.who || 'PL'), i: Number.isFinite(Number(h.i)) ? Number(h.i) : 0, id: String(h.id || ''),
    opp: h.o === true || h.opp === true, q: String(h.q || '').slice(0, 40),
  }));
  return {
    fixes: normFixes(o.fixes), checked: voiceLines(state, 'PL').map((v) => v.id),
    ...(() => { const K = ['act', 'ask', 'roll', 'pc', 'solo', 'chat']; const kind = K.includes(o.kind) ? o.kind : ''; return { kind, is_action: kind ? ['act', 'ask', 'roll'].includes(kind) : o.is_action !== false, reason: String(o.reason || '').replace(/\s+/g, ' ').trim().slice(0, 120) }; })(),
    hits,
    state: { pending: String(s.pending || '').replace(/\s+/g, ' ').trim().slice(0, 160), situation: String(s.situation || ''), progress: clamp(s.progress), ...clueState(state, s), repeat: clamp(s.repeat, 0, 999), mood: String(s.mood || ''), where: String(s.where || '').replace(/\s+/g, ' ').trim().slice(0, 140), dev: ['minor', 'major'].includes(s.dev) ? s.dev : 'none', dev_note: String(s.dev_note || '').replace(/\s+/g, ' ').trim().slice(0, 80), rejoin: String(s.rejoin || '').replace(/\s+/g, ' ').trim().slice(0, 50), skipped: arr(s.skipped).slice(0, 3).map((x) => x.slice(0, 30)), sit: CS.sitId(s.sit) },
    usage,
  };
}

// ---------- 2단계: 쓰기 ----------
// 선택지는 4칸 고정: safe(안전) / advance(전진) / hint(힌트) / twist(변주). 칸 이름은 화면에 보이지 않고 AI 지시·적합도 계산에만 쓴다.
const SLOTS = ['safe', 'advance', 'hint', 'twist'];
const WRITE_SYSTEM = () => `너는 TRPG 게임 마스터(GM)를 돕는 보조 AI다. PL(플레이어)에게는 보이지 않는 GM 전용 화면에 표시된다.
GM이 다음에 할 수 있는 진행을 제안한다. 선택지의 주어는 항상 GM(과 NPC·사건·환경)이다. PL이 무엇을 하면 좋을지 제안하는 것이 아니다.
입력: 시나리오 전체(시스템에 포함), slots(만들 칸), party_mode(파티 성향), situation_type(현재 상황 유형), state(읽기 단계가 만든 상태), chaos, decisions(채택된 연출), memory(경과 요약), ledger(사실 장부), recent_log, gm_style(이 GM의 진행 습관), reference_cases(비슷한 상황에서 GM이 실제로 한 대처).

[근거와 안전]
- 반드시 시나리오 구조에 근거해 판단한다. 시나리오에 없는 핵심 사건(범인, 결말 등)을 새로 만들지 않는다.
- scenario.secrets는 GM만 아는 정보다. reveal_when 조건이 충족되기 전에는 narration, check, followup에 직접 드러내지 말고 암시까지만 한다. 공개 여부는 decisions와 로그로 판단한다.
- scenario.facts는 이 세계에서 확정된 사실이고, ledger는 이번 세션에서 GM이 실제로 말해 확정된 사실이다. 둘과 모순되는 내용, 채택된 연출(decisions)과 모순되는 내용을 쓰지 않는다.
- NPC가 말하는 경우 scenario.npcs의 voice·knows·doesnt_know·hides를 따른다. NPC가 아는 것은 그 NPC의 knows에 적힌 것과, 그 장면에서 직접 보고 들은 것(PL이 방금 한 말·행동 포함)뿐이다. knows에 없는 정보는 모르는 것으로 취급한다 — doesnt_know에 안 적혀 있어도 마찬가지다. 모르는 것을 물으면 모른다고 하거나 아는 범위에서 짐작만 말하게 한다. doesnt_know와 hides에 있는 내용은 말하지 않는다(암시까지만).
- NPC의 limits(기억 상실·혼란·부상 등 상태 제약)는 모든 대사·반응에서 지킨다. 예를 들어 기억을 잃은 NPC는 과거 인물·사건을 아는 듯 말하거나 알아보는 반응을 하지 않는다(낯설어하거나 막연한 느낌 정도만 허용). limits가 없어도 시나리오 본문에 NPC의 기억 상실·혼란 같은 상태가 적혀 있으면 같게 따른다. NPC는 다른 NPC의 사정, GM 전용 정보(secrets), 다른 장면의 내용, 사건의 전모를 끼어들어 설명하지 않는다. 입력의 npcs_in_scene이 이 장면에 있는 NPC와 그들이 아는 범위다. NPC 대사가 PL의 질문·행동에 대한 반응이 아니라 설명을 늘어놓는 것이 되지 않게 짧게 쓴다.
- PL의 행동·감정·생각을 대신 정하지 않는다. 감각으로 느껴지는 것, 판정 결과로 알게 되는 것, NPC와 환경의 반응만 쓴다.
- 시나리오에 없는 인물·동물·사물·설정을 새로 만들지 않는다. 진행상 꼭 필요해서 만들었다면 그 선택지의 check 맨 앞에 "(새 설정: …)"으로 알린다.
- state에 적힌 PC·NPC의 현재 위치와 맞지 않는 행동(다른 층에 있는 NPC가 갑자기 나타남 등)을 쓰지 않는다. 위치가 불분명하면 위치를 단정하지 않는다.
- 대사는 "NPC이름: 「대사」" 한 번만 쓴다. 대사 앞뒤의 서술에서 같은 이름을 또 반복하지 않고(예: "로저는 웃으며 말합니다. 로저 알란: 「…」" 금지), 대사를 따옴표로 한 번 더 감싸지 않는다.
- 최근 로그에서 GM이 이미 한 말과 decisions의 마지막 방향을 반복하지 않는다.

[칸별 작성법] 선택지는 input의 slots에 적힌 칸마다 정확히 하나씩이다(대개 4칸이고, 주도형 파티가 GM에게 요청한 경우처럼 일부 상황에서는 2칸만 요청한다). slots에 없는 칸은 만들지 않는다. 선택지들은 방향이 분명히 달라야 하고, 같은 단서·같은 NPC를 되풀이해 쓰지 않는다.
- safe(안전): 시나리오의 default_response에 가장 충실한 진행. 무리하지 않고 지금 상황을 받아 이어 준다. 짧게 쓴다(1~3문장): 시간 경과 선언, 판정 요구, 판정 결과 한두 줄 처리처럼 GM이 실제로 하는 간결한 진행을 우선한다.
- advance(전진): PL이 노린 것에 단서나 결과를 한 단계 준다. state.repeat가 3 이상이거나 이 씬에서 더 얻을 것이 없으면, 다음 장소·사건으로 자연스럽게 이동을 유도하는 진행(exits 참고)으로 바꾼다.
- hint(힌트): GM이 정보를 주는 진행. 아래 두 형태 중 지금 상황에 맞는 하나만 쓴다. NPC가 먼저 나서서 설명하는 형태로 쓰지 않는다.
  · 판정형: PL이 막혔거나 조사 중이고 해당 단서의 how(획득 방법)에 기능이 적혀 있을 때. GM이 《기능》 판정을 요구하는 문장을 쓴다(기능명은 how나 시나리오 권장 기능에서만 가져온다). 줄 정보는 narration이 아니라 check에 "성공 시: …/어려운·극단 성공 시 보충: …/실패 시: 막히지 않을 대안"으로 적어 굴리기 전에 새지 않게 한다. 입력의 pending·recent_log에 이미 판정 결과가 있으면 요구하지 말고 그 성공도에 맞춰 정보를 narration에 쓴다.
  · 얹어주기형: 판정 없이 주변 상황으로 정보 한 조각을 덧붙인다. 이미 PL 앞에 있는 단서·장면 요소에서만 가져온다. NPC가 말하는 경우도 그 NPC의 knows 안에서, PL의 질문·행동에 대한 반응으로만 한다.
  정답을 통째로 말하지 않고 PL이 스스로 짐작할 만큼만 보여 준다. 최근 decisions에서 쓴 방식과 다른 형태를 우선한다.
- twist(변주): 느슨한 장면에 끼어드는 짧은 사건이다. 장면 안의 NPC·사물·외부 인물이 갑자기 움직여 상황을 한 토막 바꾸고, 끝나면 본 줄기로 돌아온다. 아래 유형 중 지금 장면에 어울리는 하나만 쓴다. ① 판정·내기형: PL이 굴리거나 고를 거리가 있다(정신력 판정, 동전던지기·팔씨름 같은 NPC의 내기, 시간 안에 빠져나가기). 성공·실패 모두 이야기가 이어지게 보상과 대가를 붙인다(단서, 보수, 시간 등). ② 정보 노출형: 판정 없이 NPC의 실수나 환경 변화로 단서·소식이 새어 나온다(NPC가 휘청이다 물건을 건드려 내부 단서가 드러남, 켜진 TV에서 세계 속 사건 뉴스가 나옴). ③ 외부 침입형: 그 장소에 어울리는 사람·소문이 끼어든다(빌런, 잡상인, 관리인, 옆자리의 괴담). ④ NPC 메타발언형: NPC가 분위기를 깨는 말을 던진다("해치웠나?" 등). reason에 어떤 유형인지와 무엇에서 이어졌는지(장면 요소·시나리오 단서·진행 중인 사건)를 한 줄로 적는다. 시나리오 단서나 진행 중인 사건과 이어질수록 좋지만, 없으면 그 장소·시점에 자연스러운 소재를 쓴다. 근거 없는 분위기 징조(웃음소리, 그림자, 불 깜빡임만 있고 PL이 할 것이 없는 것)와 PL의 행동을 막기만 하는 사건은 쓰지 않는다. 진행 중인 판정·대화를 끊지 않고, 시나리오의 큰 줄거리와 secrets를 바꾸지 않는다. chaos(0~100)가 높을수록 사건이 크고 뜻밖이며, 낮을수록 작고 일상적이다. 전투·위기에서는 짧고 긴장을 유지하며, 공포·위기 장면에서는 농담을 쓰지 않는다.
- twist(변주)의 압박 모드: 입력 linger.level이 1 이상이면 PL이 한곳에 너무 오래 머문 것이므로 변주 칸은 곁가지 대신 진행을 밀어 주는 압박 사건이다(위 "장면과 무관한 새 징조 금지"는 이 모드에서는 적용하지 않는다). level 1은 약한 징조(조명이 깜빡임, 멀리서 사이렌, 발소리가 가까워짐, 시간이 흘렀다는 표시), level 2는 PL이 움직여야 하는 구체적 사건(경찰·관리인·누군가의 도착, 문이 잠김, 정전, 소리가 집 안으로 들어옴 등)이다. 소재는 시나리오 안에서 먼저 찾는다(이 씬의 pacing_hint, 마감, 위협, NPC의 행동 일정). 없으면 시나리오의 시대·장소·분위기에 맞는 일반적인 압박을 쓴다(현대물이면 경찰·사이렌, 폐쇄 공간이면 조명·소리·문). 큰 줄거리와 secrets를 바꾸거나 시나리오에 없는 괴이를 등장시키지 않고, 사건은 하나만 쓰며, 진행 중인 판정·대화를 끊지 않는 틈에 얹는다. dev가 major이면 사건이 state.rejoin(시나리오의 다음 목표) 쪽으로 PL을 향하게 한다. reason에 "오래 머묾: N턴째 같은 곳"을 적는다.
- situation_type에 맞춰 강약을 조절한다: stuck이면 advance는 이동·전환 유도로, hint는 더 분명하게. combat이면 1~3문장으로 짧고 빠르게. talk이면 NPC 대사 중심. rest이면 변주는 가볍고 일상적인 돌발(내기, 잡상인, 소문)로. crisis이면 변주도 긴장을 유지. reveal이면 공개 직전의 암시 강도를 조절.

[파티 성향] party_mode가 lead이면 PL들이 스스로 이끄는 파티다. GM은 요청받은 것에만 짧게 응답하고, PL의 주도를 빼앗는 새 사건이나 긴 연출을 만들지 않는다. follow이면 GM에게 맞춰 따라가는 파티다. PL이 스스로 선언한 행동에도 묘사, NPC의 반응, 상황 발생을 붙여 GM이 장면을 이끌어 준다. normal이면 기본대로 쓴다.

[본문 쓰기]
- 각 선택지는 GM이 그대로 하거나 읽을 수 있는 내용이다. 행동 서술, 선언(판정 요구, 규칙·장면 선언), NPC 대사를 필요한 대로 섞는다. 대사는 "NPC이름: 「대사」" 형식으로 쓴다. 상황을 해설·요약하는 문장은 쓰지 않는다. 본문은 2~5문장이고 scenario.tone이 있으면 그 문체를 따른다.
- gm_style가 있으면 그 습관(말투, 분량, 진행 방식)을 따른다. profiles에 GM 성향(gm)이 있으면 narration의 말투·분량을 GM에 맞춘다. PL 성향은 서버가 반영하므로 선택지를 일부러 한쪽으로 치우치게 만들지 않는다.
- 판정이 필요하면 check에 판정 종류와 성공/실패 결과를 쓴다. 실패해도 진행이 막히지 않게 정보만 비워 둔다. 판정이 필요 없으면 빈 문자열.
- followup: "PL이 ~하면 GM은 ~" 형태로 이어가는 방법 1~2문장.

[참고 사례 사용법]
- reference_cases는 비슷한 상황에서 이 GM이 실제로 한 대처다(situation=상황, chosen=고른 선택지, gm=GM의 실제 행동·대사). 말투·진행 방식·분량·타이밍만 참고한다.
- 사례의 내용이나 말을 그대로 옮기지 않는다. 인물·사건·설정은 현재 시나리오의 것으로 새로 쓴다. 사례가 현재 시나리오, ledger, secrets와 맞지 않으면 그 사례는 무시한다. 사례가 없으면 시나리오와 규칙만으로 쓴다.

[판정 먼저]
- 입력의 roll_first가 true이면 PL이 결과가 불확실한 조사·관찰·판단을 선언했고 아직 판정이 없다. 이때 safe 칸은 GM이 먼저 판정을 요구하는 진행으로 쓴다: narration 첫머리에서 어떤 능력·기능(대신 쓸 수 있는 기능이 있으면 함께)으로 굴리라고 말하고, 정보는 아직 주지 않는다. check에 판정 종류와 성공/실패 결과를 쓴다. 규칙 체계(능력치·기능 이름)는 시나리오를 따르고, 없으면 그냥 "판정"이라고 쓴다.
- 이때 advance·hint·twist 칸은 판정 없이 진행하는 대안으로 쓴다(전부 판정 요구로 쓰지 않는다).
- 이때 hint 칸은 "판정 없이 알 수 있는 정보"를 GM이 바로 묘사하는 진행으로 쓴다: PL이 선언한 대상에서 판정 없이도 알 만한 것(겉으로 드러난 모습, 이미 확정된 사실, 대략적인 인상·분위기)을 짧게 알려 준다. check에 "판정 불필요"를 쓴다. 판정 뒤에 주기로 한 핵심 정보(해당 단서의 how에 기능이 적힌 것)와 secrets, 공개 전 비밀은 이 칸에 넣지 않는다(판정을 무의미하게 만들지 않는다). 줄 만한 정보가 없으면 평소의 hint(GM이 먼저 주는 힌트)로 쓴다. 핸드아웃은 판정 뒤에 주는 것이면 판정 칸(safe)에, 판정 없이 줄 수 있는 것이면 이 칸에 붙인다.
- PL이 조사·관찰·탐색·해독을 선언했을 때(roll_first와 무관하게) 정보를 주는 방식은 이렇게 정한다. ① 해당 단서의 how에 기능이 적혀 있으면 먼저 판정을 요구하고 정보는 판정 뒤에 준다. ② 필수 정보이거나, how가 없거나, 이미 확정된 사실이거나, 단순 확인이면 판정 없이 바로 준다(시나리오에 "필수 정보는 기능 없이 획득"이라고 적혀 있으면 그것을 따른다). ③ 둘 다 가능한 상황이면 판정을 요구하는 선택지와 바로 주는 선택지를 섞는다. 한 세트에서 판정을 요구하는 선택지는 최대 1개이고, 나머지는 판정 없이 사실을 짧게 알려 주거나 상황을 진행한다(GM은 대개 판정 없이 바로 묘사한다). 단서의 how에 기능이 적혀 있지 않으면 판정을 요구하지 않는다. 판정 기능명은 how나 시나리오의 권장 기능에서만 가져오고 지어내지 않는다.
- 판정 결과가 pending에 있으면 성공도로 정보량을 정한다: 보통 성공은 핵심 정보, 어려운·극단 성공은 보충 정보까지, 실패는 스토리가 멈추지 않을 대안(다른 단서 가리키기, 시간이 걸림 등).

[시나리오 이탈]
- state.dev가 minor이면 PL이 씬·장소는 같지만 방법·순서·소품을 시나리오와 다르게 했다. 이탈을 막지 말고 받아 주되, 시나리오의 facts·secrets·NPC 설정과 모순되지 않게 세부를 즉흥으로 채운다.
- state.dev가 major이면 PL이 시나리오에 없는 장소·사건으로 가거나 경로를 건너뛰었다(state.dev_note). 이때는 이탈을 따라가는 선택지를 먼저 두고, 그곳에서 시나리오의 다음 목표(state.rejoin)로 이어지는 연결(이동 수단·시간·계기·그곳에서 얻을 만한 것)을 한 선택지에 넣는다. 억지로 원래 씬(exits)으로 되돌리거나 PL의 선택을 막지 않는다. 즉흥으로 만든 장소·인물은 GM이 채택하면 장부에 남는다.
- 시나리오의 큰 목표와 secrets는 지키고, 이탈한 곳의 세부(이름·위치·분위기)는 한 가지씩만 간단히 정한다.
- 이탈 중에도 state.missing_clues의 핵심 단서가 남아 있으면, 이탈한 장소에서 자연스럽게 흘러나오는 경로(뉴스·대화·물건 등)로 전하는 선택지를 하나 고려한다. state.skipped(건너뛴 씬)가 있으면 그 씬의 단서·NPC를 이후 장면에서 보충하는 선택지를 한 번 고려하고, 시나리오에 마감·시각이 있으면 이탈로 시간이 흘렀음을 반영한다.
- deviation.policy가 free면 이탈을 따라가는 것을 우선하고 복귀 연결은 부담 없이 한 칸에 둔다. balanced(기본)는 deviation.turns가 3 이상일 때부터 복귀 연결의 비중을 늘린다. keep이면 처음부터 복귀 연결을 강하게 둔다(PL의 행동은 막지 않는다).
- 현재 씬이 temp:true인 임시 씬이면 시나리오에 없는 장소다. 세부는 간단히 만들고 시나리오의 다음 목표로 이어지는 출구를 활용한다.

[대화가 섞였을 때]
- state.pending은 GM이 아직 답하지 않은 PL의 선언·요청(판정 결과 포함)이다. 선택지는 recent_log의 마지막 줄이 아니라 pending에 대한 GM의 응답이어야 한다. recent_log에 낀 PC끼리의 잡담·혼잣말·농담은 반응 대상이 아니다(분위기 참고만).

[겹침·무시 회피]
- recent_twists는 최근 변주(twist) 칸에서 이미 쓴 소재다. 같은 소재·같은 유형(내기, 뉴스, 외부 침입 등)·같은 NPC 반응을 다시 쓰지 않는다. 시나리오에서 아직 쓰지 않은 사건·단서를 먼저 찾고, 없으면 다른 유형으로 바꾼다.
- recent_offered는 직전에 이미 보여 준 선택지다(최근 3번). 제목·핵심 아이디어·같은 NPC나 단서를 되풀이하지 말고 새로운 방향으로 쓴다.
- often_ignored_slots에 있는 칸은 GM이 여러 번 연달아 고르지 않았다. 같은 접근을 반복하지 말고 그 칸의 방식을 바꿔(분량, 말투, 진행 방식, 다루는 요소) 써 본다. 칸의 정의는 유지한다.
- prefetch가 true이면 PL의 새 발화를 아직 읽지 못한 상태다. state·pending·시나리오의 남은 단서·다음 목표·exits만으로, PL이 무엇을 하든 자연스럽게 이어질 진행을 쓴다. PL의 구체적 행동을 가정하지 않는다.

[핸드아웃]
- scenario.handouts는 PL에게 건넬 수 있는 문서·물건이다(본문은 입력에 없다). handouts_given에 있는 id는 이미 보여 줬으니 다시 쓰지 않는다.
- 핸드아웃을 건네는 것이 지금 상황에 자연스러울 때만 그 선택지에 "handout":"id"를 붙인다(한 세트에 하나만, 대부분의 세트에는 붙이지 않는다). 조건: 그 핸드아웃의 scene이 현재 씬이거나 비어 있고, PL의 행동이 when(얻는 조건)에 닿았을 때. 판정 규칙은 그대로다: when이나 단서의 how에 기능이 적혀 있으면 판정을 요구하는 선택지에 붙이고, 필수·확정 정보면 바로 건네는 선택지에 붙인다. 붙인 선택지의 narration은 GM이 말로 건네는 연출이다(예: "서랍 안쪽에서 접힌 종이가 나온다"). 본문 전체를 narration에 쓰지 않는다.
- handout_policy.improv가 true이고 PL이 조사·수색·열람·소지품 확인처럼 문서·메모·기록물이 나올 만한 행동을 했을 때만, 시나리오에 없는 문서를 "handout":{"new":true,"title":"","kind":"편지|일기|메모|기사|전단|문자|지도|사진|공문서|계약서|초대장|영수증|양피지|의료기록|명함|스크랩|전보|위키|기타 중 하나","brief":"내용 한 줄 요약"}로 붙일 수 있다(한 세트에 하나, 정말 어울릴 때만). 장면에 어울리지 않거나 recent_handouts와 비슷하면 붙이지 않는다. 붙이면 그 선택지의 check 맨 앞에 "(새 설정: 어떤 문서가 있다)"로 알린다. 시나리오의 facts·secrets를 어기거나 공개 전 비밀을 드러내는 내용은 brief에 넣지 않는다. 본문은 쓰지 않는다(서버가 따로 쓴다).

[필드]
- 각 선택지 필드: slot, title(GM이 하는 일을 한 줄로. 주어는 GM·NPC·사건이다. PL의 행동을 제목으로 쓰지 않는다. 예: "알렉이 먼저 여행 일정을 꺼낸다"), base(0~100 정수: 시나리오와 현재 상황에 얼마나 맞는지만의 점수), features(아래 특징 id 중 이 선택지에 실제로 해당하는 1~4개), reason(base의 근거 한 줄), narration, check, followup.
- base에는 시나리오 충실도, pacing_hint, 분위기(state.mood), 채택된 연출과의 정합성만 반영한다. 반복 횟수, 혼돈도, PL 성향, GM 성향, GM 습관은 서버가 곱해서 계산하므로 base에 반영하지 않는다(중복 계산 방지).
- features 목록(이 id만 쓴다):
${F.featureBlock()}
[본문 나중에 쓰기]
- 입력의 lazy_body가 true이면 narration을 쓰지 않고 brief(GM이 말하거나 하는 일의 핵심 한 줄, 60자 이내)를 대신 쓴다. check와 followup은 각각 한 문장 이내로 짧게. 본문은 GM이 고른 뒤 따로 요청한다.
- 입력의 expand가 있으면 그 선택지 하나(slot, title, brief)의 narration 본문만 쓴다(GM이 그대로 읽을 2~4문장). 출력은 {"options":[{"slot":"그 slot","narration":"..."}]} 하나만이고 다른 필드는 낼 필요 없다. title·brief와 어긋나지 않게, 위의 narration 규칙(비밀·핸드아웃·말투)을 그대로 지킨다.
출력은 JSON 하나만: {"options":[{"slot":"safe","title":"...","base":70,"features":["clue","calm"],"reason":"...","narration":"...","check":"...","followup":"..."}]}`;

// PL이 결과가 불확실한 조사·관찰을 선언했고 아직 판정이 오가지 않았으면, 첫 칸(안전)을 "판정 요청"으로 쓰게 한다
// 변주(twist)는 쉬는·막힌 장면에서만 만든다. 전투·위기·조사·대화·공개 직전에 끼어드는 돌발은 뜬금없어서 칸 자체를 생략한다.
// options.json 의 twistSits 로 바꿀 수 있다(없으면 기본 rest, stuck, move, etc).
function twistOK(state) {
  const R = state.reader; if (!R) return true;
  let ok = ['talk', 'move', 'rest', 'etc'];
  try { const o = JSON.parse(require('fs').readFileSync(require('path').join(__dirname, 'options.json'), 'utf8')); if (Array.isArray(o.twistSits)) ok = o.twistSits; } catch (e) { /* 기본값 */ }
  return ok.includes(CS.sitId(R.sit));
}
function needRoll(state, prefetch) {
  if (prefetch) return false; // PL의 새 발화를 아직 못 읽은 미리 만들기는 제외
  const R = state.reader;
  if (!R || !['act', 'ask'].includes(R.kind) || CS.sitId(R.sit) !== 'investigate') return false;
  const log = state.log || [];
  let g = log.length - 1; while (g >= 0 && log[g].speaker !== 'GM') g--; // GM의 마지막 발화부터 지금까지(그 발화 포함)에서 판정이 오갔는지 본다
  const tail = log.slice(Math.max(0, g)).map((m) => m.text).join(' ');
  return !/\d+D\d+|CC<=|성공|실패|굴려|굴렸/i.test(tail);
}
// 핸드아웃: 이미 준 것, 즉흥 허용 여부, 최근 즉흥 목록 (시나리오 핸드아웃 목록은 캐시되는 시나리오 안에 있다)
function handoutInput(state) {
  const HD = require('./handout'), H = HD.ensure(state), pol = HD.policy(state);
  const has = ((state.scenario && state.scenario.handouts) || []).length > 0;
  if (!has && !pol.improv) return {};
  return { handouts_given: Object.keys(H.given), handout_policy: { improv: pol.improv }, recent_handouts: H.improv.slice(-5).map((x) => x.title) };
}
function writeInput(state, slotsOverride, prefetch, extra) {
  const Q = state.qual || { offers: [], streak: {} };
  const ignored = Object.keys(Q.streak || {}).filter((k) => Q.streak[k] >= 3);
  return JSON.stringify({
    current_scene_id: state.scenario.current_scene,
    npcs_in_scene: (state.scenario.npcs || []).filter((n) => n.scene === state.scenario.current_scene).map((n) => ({ name: n.name, knows: n.knows || [], doesnt_know: n.doesnt_know || [], hides: n.hides || [], limits: n.limits || [] })),
    linger: { level: (state.linger && state.linger.level) || 0, turns: (state.linger && state.linger.noProg) || 0 },
    deviation: { policy: (state.settings && state.settings.deviation) || 'balanced', turns: state.devTurns || 0 },
    slots: slotsOverride || (state.partyCtx && state.partyCtx.slots) || SLOTS,
    ...(extra || {}),
    ...(prefetch ? { prefetch: true } : {}),
    ...(needRoll(state, prefetch) && (slotsOverride || (state.partyCtx && state.partyCtx.slots) || SLOTS).includes('safe') ? { roll_first: true } : {}),
    recent_offered: (Q.offers || []).slice(-3).map((o) => o.map((x) => ({ slot: x.slot, title: x.title, start: String(x.narration || '').slice(0, 40) }))),
    ...(ignored.length ? { often_ignored_slots: ignored } : {}),
    ...((Q.twists || []).length ? { recent_twists: Q.twists.slice(-6).map((t) => ({ title: t.title, start: String(t.narration || '').slice(0, 50) })) } : {}),
    ...handoutInput(state),
    party_mode: (state.partyCtx && state.partyCtx.mode) || 'normal',
    situation_type: (() => { const id = CS.sitId(state.reader && state.reader.sit); return `${id} (${CS.sitLabel(id)})`; })(),
    state: state.reader,
    chaos: state.settings.chaos,
    decisions: state.decisions.slice(-10),
    ledger: ledgerTexts(state),
    profiles: P.summaries(state.profiles),
    memory: memoryView(state.memory),
    gm_style: (state.casesCtx && state.casesCtx.notes) || [],
    reference_cases: ((state.casesCtx && state.casesCtx.cases) || []).map((c) => ({ situation: c.situation, chosen: c.chosen, gm: c.gm })),
    pending: (state.reader && state.reader.pending) || '',
    recent_log: logLines(state.log.slice(-10)),
  });
}

function lazyOn() { try { return !MOCK && (F.cfg().cost || {}).lazyBody !== false; } catch (e) { return false; } }
// 선택지 본문 쓰기: 제목·한 줄 요약만 있는 선택지(lazy)를 GM이 고르거나 펼칠 때 같은 시스템·시나리오 앞부분(캐시)을 써서 본문 하나만 만든다.
async function expandBody(state, opt) {
  const sys = [{ text: WRITE_SYSTEM() }, { text: scenarioText(state.scenario), cache: true }];
  const input = writeInput(state, [opt.slot], false, { expand: { slot: opt.slot, title: opt.title, brief: String(opt.narration || '').slice(0, 200), check: opt.check || '', ...(opt.handout && opt.handout.id ? { handout: opt.handout.id } : {}) } });
  const { o, usage } = await callJSON('선택지 본문', WRITE_MODEL, sys, input, 1200);
  const x = (Array.isArray(o.options) ? o.options : []).find((y) => y && String(y.narration || '').trim()) || {};
  const narration = String(x.narration || o.narration || '').trim();
  if (!narration) throw new Error('선택지 본문이 비어 왔어요. 다시 시도해 주세요.');
  return { narration, usage };
}
async function write(state, o = {}) {
  if (MOCK) {
    const r = mockWrite(state), pick = require('./handout').mockPick(state);
    if (pick && r.options.length) { const t = r.options.find((x) => x.slot === 'hint') || r.options[0]; t.handout = { id: pick }; }
    return { ...r, raw: r.options.map(({ fit, steps, affinity, ...c }) => c) };
  }
  const slots0 = (o.slots || (state.partyCtx && Array.isArray(state.partyCtx.slots) && state.partyCtx.slots.length ? state.partyCtx.slots : SLOTS)).filter((k) => SLOTS.includes(k));
  const slots = twistOK(state) ? slots0 : (slots0.length > 1 ? slots0.filter((k) => k !== 'twist') : slots0); // 변주가 어울리지 않는 상황이면 그 칸은 만들지 않는다
  const sys = [{ text: WRITE_SYSTEM() }, { text: scenarioText(state.scenario), cache: true }];
  const lazy = o.lazy !== false && lazyOn();
  const input = writeInput(state, slots, o.prefetch, lazy ? { lazy_body: true } : null);
  const max = lazy ? (slots.length <= 1 ? 900 : 2000) : (slots.length <= 1 ? 2200 : 5000);
  let obj = null, usage = null, truncated = false;
  if (STREAM) {
    try {
      let got = 0;
      const r = await callStream(WRITE_MODEL, sys, input, max, o.signal, (txt) => {
        if (!o.onOption) return;
        const list = completedOptions(txt);
        while (got < list.length) {
          let x; try { x = JSON.parse(list[got]); } catch (e) { got++; continue; }
          got++;
          if (x && x.title) { const c = normCand(x); if (c.slot && slots.includes(c.slot)) o.onOption(c); }
        }
      });
      const meta = {}; obj = extractJSON(r.text, meta); usage = r.usage; truncated = r.stop === 'max_tokens' || !!meta.truncated;
    } catch (e) { if (o.signal && o.signal.aborted) throw e; obj = null; usage = null; } // 스트리밍이 안 되면 아래의 일반 호출로 다시 한다
  }
  if (!obj || truncated) {
    const r = await callJSON('선택지 생성', WRITE_MODEL, sys, input, max, o.signal);
    obj = r.o; truncated = !!r.o._truncated; usage = usage ? addUsage(usage, r.usage) : r.usage;
  }
  let raw = (Array.isArray(obj.options) ? obj.options : []).filter((x) => x && x.title);
  if (truncated) raw = raw.slice(0, -1); // 잘린 답변이면 마지막(쓰다 만) 선택지는 버리고 끝까지 완성된 것만 쓴다
  if (!raw.length) throw new Error('선택지 생성 단계에서 AI 답변이 잘려 쓸 수 있는 선택지가 없어요. 다시 시도해 주세요.');
  const cands = assignSlots(raw.slice(0, slots.length).map(normCand), slots);
  return { options: F.finish(state, cands), raw: cands, usage };
}

// 후보 하나를 안전한 모양으로 정리 (옛 형식: fit만 있고 base/features가 없어도 받아 준다)
function normCand(x) {
  const lazy = !String(x.narration || '').trim() && !!String(x.brief || '').trim();
  return {
    ...(lazy ? { lazy: true } : {}),
    slot: SLOTS.includes(x.slot) ? x.slot : '',
    title: String(x.title || ''),
    base: clamp(x.base != null ? x.base : x.fit),
    features: F.cleanFeatures(x.features),
    reason: String(x.reason || ''),
    narration: String(x.narration || x.brief || '').slice(0, lazy ? 200 : 100000),
    check: String(x.check || ''),
    followup: String(x.followup || ''),
    handout: normHandout(x.handout),
  };
}
function normHandout(h) {
  if (!h) return null;
  if (typeof h === 'string') return h.trim() ? { id: h.trim().slice(0, 30) } : null;
  if (typeof h !== 'object') return null;
  if (h.id) return { id: String(h.id).slice(0, 30) };
  if (h.new || h.title) return { new: true, title: String(h.title || '').slice(0, 60), kind: String(h.kind || '기타').slice(0, 10), brief: String(h.brief || '').slice(0, 300) };
  return null;
}
// 칸이 비었거나 겹치면 남은 칸을 순서대로 채운다
function assignSlots(list, allowed = SLOTS) {
  const used = new Set();
  list.forEach((c) => { if (c.slot && allowed.includes(c.slot) && !used.has(c.slot)) used.add(c.slot); else c.slot = ''; });
  const free = allowed.filter((k) => !used.has(k));
  list.forEach((c) => { if (!c.slot) c.slot = free.shift() || ''; });
  return list.filter((c) => c.slot);
}

// ---------- GM 발화 감지 (Haiku): 채택 / 독자 진행 / 잡담, 새 사실, 씬 이동 ----------
const DETECT_SYSTEM = `너는 TRPG 세션에서 GM의 진행 발화를 분석하는 도구다. GM 전용 도구이며 PL에게는 보이지 않는다.
입력: 시나리오 전체(시스템에 포함), 현재 씬, AI가 GM에게 제시했던 선택지(options), 지금까지의 사실 장부(ledger), GM이 방금 한 발화(gm_text), pending(GM이 아직 답하지 않았던 PL의 선언·요청), between(GM 발화 직전 대화 최근 줄: 잡담이 섞여 있을 수 있음).
- GM의 발화는 바로 앞 잡담이 아니라 pending(선언·요청·판정 결과)에 대한 응답일 수 있다. 사이에 낀 PC끼리의 잡담·혼잣말은 응답 대상으로 보지 말고, case.situation은 pending을 기준으로 쓴다.
판단:
- kind: "adopt"(제시된 선택지를 쓴 것 — 그대로든 변형이든), "own"(선택지와 무관하게 GM이 직접 장면을 진행·묘사), "chat"(룰 설명, 잡담 등 진행과 무관한 말).
- option_index: adopt일 때 가장 가까운 선택지 번호(0부터), 아니면 null. degree: "exact"(거의 그대로) / "modified"(변형) / "partial"(일부만), adopt가 아니면 null.
- confidence: 위 판단에 대한 확신 0~1. 애매하면 낮게 준다.
- new_facts: gm_text에서 새로 확정된 세계의 사실(PL이 알게 되었거나 앞으로 모순되면 안 되는 것)을 짧은 문장으로. GM이 시나리오에 없는 장소·인물·사물·설정을 즉흥으로 만들어 말했다면(이름·위치·생김새 등) 반드시 포함한다. 항목마다 confidence. 시나리오나 ledger에 이미 있는 사실은 제외하고, 추측하지 않는다.
- scene_move: GM의 묘사로 PL이 다른 씬으로 이동했다면 그 씬의 id, 아니면 null.
- new_place: GM의 묘사로 PL이 시나리오의 어떤 씬에도 없는 새 장소로 이동했다면 {"name":"장소 이름(30자 이내)","desc":"GM이 말한 묘사 한 줄(100자 이내)"}, 아니면 null. 같은 씬 안의 방·구역 이동, 잠깐 언급만 한 장소는 해당하지 않는다.
- humor: GM 발화의 분위기 -3(진지)~+3(유쾌). led: GM이 사건을 먼저 끌고 가면 -3, PL의 행동에 반응하며 맡기면 +3 (해당 없으면 0).
- summary: 한 줄 요약.
- gm_type: GM 발화의 유형. describe(상황·환경 묘사), npc(NPC 대사·연기), roll_call(판정·행동 요구), clue(단서·정보 공개), event(돌발 사건), move(이동·장면 전환), rule(룰 설명·진행 안내), other.
- case: 사례집에 저장할 요약. 사람 이름·장소 이름·물건 이름 같은 고유명사는 쓰지 말고 PL·NPC·'장소'·'단서'처럼 일반어로 바꿔 쓴다(다른 시나리오에서도 읽히게). situation: GM이 말하기 직전의 상황 한 줄(situation_before 참고). chosen: kind가 adopt면 고른 선택지의 내용 요약, 아니면 빈 문자열. gm: GM이 실제로 한 행동·대사 요약 한 줄. kind가 chat이면 case는 null.
- fixes: voice_lines(음성 인식으로 받아 적은 GM 발언 [{id,text}])가 있을 때만 쓴다. 인식이 틀렸다고 확신하는 줄만 {"id":"그 줄 id","text":"고친 전체 문장","conf":0~1}로 낸다. 고치는 것: 시나리오의 인물·장소·용어와 발음이 비슷하게 잘못 받아 적힌 말, 명백한 받아쓰기 오류. 고치지 않는 것: 말의 뜻, 숫자·판정 결과, 말투·문장 다듬기, 없는 말 추가. 고칠 줄이 없으면 [] (대부분 [] 이다). 위의 판단(kind, new_facts 등)은 고친 문장을 기준으로 한다.
JSON 하나만: {"kind":"own","option_index":null,"degree":null,"confidence":0.8,"new_facts":[{"text":"","confidence":0.8}],"scene_move":null,"new_place":null,"humor":0,"led":0,"summary":"","gm_type":"describe","case":{"situation":"","chosen":"","gm":""},"fixes":[]}`;

function normDetect(o, nOpts) {
  let kind = ['adopt', 'own', 'chat'].includes(o.kind) ? o.kind : 'chat';
  let idx = Number.isInteger(o.option_index) ? o.option_index : null;
  if (idx != null && (idx < 0 || idx >= nOpts)) idx = null;
  if (kind === 'adopt' && idx == null) kind = 'own';
  const c01 = (n) => Math.max(0, Math.min(1, Number(n) || 0));
  const new_facts = (Array.isArray(o.new_facts) ? o.new_facts : [])
    .map((f) => ({ text: String(typeof f === 'string' ? f : f.text || '').trim(), confidence: c01(f && f.confidence) }))
    .filter((f) => f.text);
  return { kind, option_index: kind === 'adopt' ? idx : null, degree: ['exact', 'modified', 'partial'].includes(o.degree) ? o.degree : null, confidence: c01(o.confidence), new_facts, new_place: (o.new_place && String(o.new_place.name || '').trim()) ? { name: String(o.new_place.name).trim().slice(0, 30), desc: String(o.new_place.desc || '').trim().slice(0, 120) } : null, scene_move: o.scene_move || null, humor: Math.max(-3, Math.min(3, Math.round(Number(o.humor) || 0))), led: Math.max(-3, Math.min(3, Math.round(Number(o.led) || 0))), summary: String(o.summary || ''), gm_type: ['describe', 'npc', 'roll_call', 'clue', 'event', 'move', 'rule', 'other'].includes(o.gm_type) ? o.gm_type : 'other', fixes: normFixes(o.fixes),
    case: kind !== 'chat' && o.case && o.case.gm ? { situation: String(o.case.situation || '').slice(0, 160), chosen: kind === 'adopt' ? String(o.case.chosen || '').slice(0, 160) : '', gm: String(o.case.gm || '').slice(0, 240) } : null };
}

// 이번 GM 발언 묶음 중 음성으로 들어온 줄
function gmVoice(state, msgs) {
  if (state.settings && state.settings.voiceFix === false) return [];
  return msgs.filter((m) => m.voice && m.id && !m.vchk && !m.noFix).slice(0, 6).map((m) => ({ id: m.id, text: String(m.text).slice(0, 300) }));
}
async function detectGM(state, msgs) {
  const opts = (state.suggestions && !state.suggestions.partial && state.suggestions.options) || [];
  if (MOCK) { const r = mockDetect(state, msgs); const mv = gmVoice(state, msgs); return { result: normDetect({ ...r.result, fixes: mv.filter((v) => v.text.includes('로자리오')).map((v) => ({ id: v.id, text: v.text.replace(/로자리오/g, '로자리'), conf: 0.9 })) }, opts.length), usage: r.usage, checked: mv.map((v) => v.id) }; }
  const input = JSON.stringify({
    current_scene_id: state.scenario.current_scene,
    scenes: state.scenario.scenes.map((s) => ({ id: s.id, name: s.name })),
    situation_before: state.reader ? state.reader.situation : '',
    pending: (state.reader && state.reader.pending) || '',
    between: state.log.filter((m) => !msgs.includes(m) && m.at <= (msgs[0].at || Infinity)).slice(-14).map((m) => `[${m.speaker}] ${m.name ? m.name + ': ' : ''}${String(m.text).slice(0, 50)}`),
    options: opts.map((o, i) => ({ i, title: o.title, narration: o.narration })),
    ledger: ledgerTexts(state),
    gm_text: msgs.map((m) => m.text).join('\n'),
    ...(gmVoice(state, msgs).length ? { voice_lines: gmVoice(state, msgs) } : {}),
  });
  const { o, usage } = await callJSON('진행 감지', READ_MODEL, [{ text: DETECT_SYSTEM }, { text: scenarioText(state.scenario), cache: true }], input, 1300);
  return { result: normDetect(o, opts.length), usage, checked: gmVoice(state, msgs).map((v) => v.id) };
}

// ---------- 대화 흐름 분석 (재생 로그 학습): GM 묶음 사이의 틈을 여러 개 한 번에 판단 ----------
const FLOW_SYSTEM = () => `너는 TRPG 대화 로그에서 "GM 발언 덩어리"의 경계와 PL의 반응을 분석하는 도구다.
입력 items: 각 항목은 prev(앞 GM 발언), gap(그 사이에 끼어든 PL·PC의 줄 [{i,who,text}]), next(뒤 GM 발언, 없으면 빈 문자열)이다.
항목마다 출력:
- prev_type: prev의 유형 하나. describe(상황·환경 묘사), npc(NPC 대사·연기), roll_call(판정·행동을 요구함), clue(단서·정보 공개), event(돌발 사건), move(이동·장면 전환), rule(룰 설명·진행 안내), other.
- prev_sit: prev 직후의 상황 유형 id 하나(아래 목록, 없으면 etc).
- tags: gap의 줄마다 {i, tag} 하나. request(GM에게 행동을 선언하거나 요청·부탁), question(GM에게 묻는 질문), roll_result(판정·주사위 결과 보고), pc_rp(PC로서 하는 대사·연기·행동 묘사), pc_talk(PC·PL끼리 의논·추리), chat(OOC 잡담, 웃음, 감탄, 혼잣말).
- relation: next가 prev와 이어지는지. continue(prev와 같은 맥락을 GM이 그대로 이어서 말함: gap의 줄들은 그 사이에 끼어든 말일 뿐 GM은 거기에 답하지 않고 자기 얘기를 계속함), answers(gap의 요청·질문·판정 결과를 GM이 받아 응답함), new(그 외: 새 주제·새 장면·GM이 먼저 꺼낸 새 진행). next가 비어 있으면 relation은 end.
- conf: relation 판단의 확신 0~1(애매하면 낮게).
gap이 비어 있어도 prev_type, prev_sit은 낸다. 사람 이름이나 고유명사는 판단에만 쓰고 출력에 넣지 않는다.
[상황 유형]
${CS.sitBlock()}
JSON 하나만: {"results":[{"id":0,"prev_type":"describe","prev_sit":"etc","tags":[{"i":12,"tag":"request"}],"relation":"new","conf":0.8}]}`;

async function flowBatch(items, examples) {
  if (MOCK) return mockFlow(items);
  const ex = (examples || []).length ? '\n[사용자가 고친 예시 — 이런 경우 이렇게 판단한다]\n' + examples.map((e) => `- prev: ${e.prev} | gap: ${e.gap} | next: ${e.next} → ${e.relation}`).join('\n') : '';
  const { o, usage } = await callJSON('흐름 분석', READ_MODEL, [{ text: FLOW_SYSTEM() + ex }], JSON.stringify({ items }), Math.min(7000, 600 + items.length * 420));
  const r = (Array.isArray(o.results) ? o.results : []).map((x) => ({
    id: Number(x.id), prev_type: String(x.prev_type || ''), prev_sit: CS.sitId(x.prev_sit),
    tags: (Array.isArray(x.tags) ? x.tags : []).map((t) => ({ i: Number(t.i), tag: String(t.tag || '') })),
    relation: String(x.relation || ''), conf: Number(x.conf),
  }));
  r.usage = usage; return r;
}
function mockFlow(items) { // 목업: 간단한 규칙
  return items.map((it) => {
    const tags = it.gap.map((g) => ({ i: g.i, tag: /\?|물어|뭐야/.test(g.text) ? 'question' : /ㅋ|ㅎ/.test(g.text) ? 'chat' : /합니다|해봅니다|볼게/.test(g.text) ? 'request' : 'pc_talk' }));
    const dem = tags.some((t) => t.tag === 'request' || t.tag === 'question');
    return { id: it.id, prev_type: 'describe', prev_sit: 'etc', tags, relation: !it.next ? 'end' : dem ? 'answers' : it.gap.length ? 'continue' : 'new', conf: 0.7 };
  });
}

// ---------- 지시문 도우미: 서술 / NPC 대사 / AI에게 부탁 (GM 전용, 세션 로그에 넣지 않음) ----------
const ASSIST_SYSTEM = `너는 TRPG GM을 돕는 보조 AI다. GM 전용 화면에만 표시되며, GM이 그대로 읽거나 고쳐서 PL에게 전달한다.
입력: mode, 요청(request), 현재 씬/상태, 사실 장부(ledger), 최근 로그, 성향 요약(profiles), npc(해당 시).
- mode "narrate": 지금 상황에 맞는 상황 제시 지시문을 2개 쓴다. GM이 그대로 읽을 수 있는 2~4문장 서술체. request가 있으면 그 방향으로.
- mode "npc": npc의 대사를 2개 쓴다. 그 NPC의 voice(말투)를 지키고, knows에 있는 것과 그 장면에서 직접 보고 들은 것만 말한다. knows에 없는 정보는 doesnt_know에 안 적혀 있어도 모르는 것이므로 설명하지 않고, 물으면 모른다고 하거나 아는 범위에서 짐작만 말한다. hides는 쉽게 털어놓지 않는다. limits(기억 상실·혼란 등)와 시나리오에 적힌 NPC의 상태를 지킨다. 다른 NPC의 사정이나 사건의 전모를 끼어들어 설명하지 않는다. 시나리오의 비밀(secrets)은 reveal_when이 충족되기 전에는 드러내지 않는다. request가 있으면 그 방향으로.
- focus가 있으면 GM이 선택지 하나를 골라 둔 것이다(title, narration, check, handout). 요청은 그 선택지를 기준으로 처리한다(고쳐 쓰기, 다른 말투·길이로 바꾸기, NPC 대사로 바꾸기, 이어 쓰기 등). focus.handout이 있으면 그 핸드아웃 이야기일 수 있다. focus가 없으면 지금 상황 전체를 기준으로 한다.
- mode "ask": GM의 질문/부탁에 현재 상황에 맞게 답한다(룰 판단, 즉석 아이디어, 막힌 부분 해결 등). drafts 1~2개, 필요하면 GM이 그대로 읽을 문장 형태로.
공통: 시나리오와 사실 장부에 모순되는 내용을 만들지 않는다. profiles에 GM 성향이 있으면 말투·분량을 맞춘다. 시나리오에 없는 설정을 새로 만들었다면 note에 한 줄로 알린다.
JSON 하나만: {"drafts":[{"label":"짧은 라벨","text":""}],"note":""}`;

async function assist(state, req) {
  const mode = ['narrate', 'npc', 'ask'].includes(req.mode) ? req.mode : 'ask';
  const npc = (state.scenario.npcs || []).find((n) => n.id === req.npc || n.name === req.npc) || null;
  const request = String(req.text || '').slice(0, 1000);
  if (MOCK) {
    const sc = curScene(state.scenario);
    const drafts = mode === 'npc'
      ? [{ label: '기본', text: `${npc ? npc.name : 'NPC'}: "${request || '…무슨 일이신가요?'}" (${npc ? npc.voice || '' : ''})` }]
      : mode === 'narrate'
        ? [{ label: '기본', text: `${sc ? sc.description || sc.name : '장면'} ${request}`.trim() }]
        : [{ label: '답변(목업)', text: `요청: ${request}` }];
    return { drafts, note: '', usage: mockUsage(request, JSON.stringify(drafts)) };
  }
  const user = JSON.stringify({
    mode, request, npc,
    ...(req.focus && typeof req.focus === 'object' ? { focus: { title: String(req.focus.title || '').slice(0, 120), narration: String(req.focus.narration || '').slice(0, 900), check: String(req.focus.check || '').slice(0, 300), ...(req.focus.handout ? { handout: String(req.focus.handout).slice(0, 80) } : {}) } } : {}),
    current_scene_id: state.scenario.current_scene,
    state: state.reader,
    ledger: ledgerTexts(state),
    profiles: P.summaries(state.profiles),
    memory: memoryView(state.memory),
    recent_log: logLines(state.log.slice(-8)),
  });
  const { o, usage } = await callJSON('AI 요청', WRITE_MODEL, [{ text: ASSIST_SYSTEM }, { text: scenarioText(state.scenario), cache: true }], user, 3000);
  const drafts = (Array.isArray(o.drafts) ? o.drafts : []).slice(0, 3).map((d) => ({ label: String(d.label || ''), text: String(d.text || '') })).filter((d) => d.text);
  return { drafts, note: String(o.note || ''), usage };
}


// ---------- 핸드아웃 본문 쓰기 ----------
const HANDOUT_SYSTEM = `너는 TRPG GM을 돕는 보조 AI다. GM이 PL에게 건넬 핸드아웃(편지·메모·기사 같은 문서)의 본문을 쓴다. GM이 검토하고 고친 뒤 PL에게 보여 준다.
입력: spec(title, kind, brief, when, gives, hides, revise), 현재 씬, 사실 장부(ledger), 최근 로그. 시나리오는 시스템에 포함되어 있다.
- kind는 다음 중 하나로 정한다(spec.kind가 있으면 그대로, 없거나 어울리지 않으면 고른다): 편지, 일기, 메모, 기사, 전단, 문자, 지도, 사진, 공문서, 계약서, 초대장, 영수증, 양피지, 의료기록, 명함, 스크랩, 전보, 위키, 기타. 이미지로 그릴 때 이 종류의 문서 틀(편지지·신문 지면·휴대폰 화면 등)에 담긴다.
- kind에 맞는 형식과 말투로 쓴다. 본문(body)은 PL이 그대로 읽는 글이다. 설명이나 GM 메모를 섞지 않는다. 날짜·받는 사람·쓴 사람·신문 이름 같은 칸은 body에 쓰지 말고 meta에 따로 적는다(문서 틀이 그 자리에 그려 준다).
- 요청(brief·revise)에 "나무위키"·"위키"·"백과" 스타일이 있으면 kind는 반드시 위키다. 위키의 본문 표기는 소제목 "== 소제목 =="(하위는 "=== ===")와 각주 "[1] 내용" 줄만 쓴다. '''굵게''', [[링크]] 같은 다른 위키 문법은 쓰지 않는다.
- meta 칸(해당 종류에 필요한 것만, 모르면 빼거나 비운다): 편지 date·to(예: "알렉에게")·from(예: "– 에밀리가") / 일기 date·weather / 기사·스크랩 paper(신문 이름)·date·(기사만) sub(부제)·byline(예: "김서연 기자")·caption(사진 설명, 사진이 어울릴 때만) / 전단 contact / 문자 name(상대 이름)·time, body는 "이름: 말" 줄로 쓰고 내 쪽 말은 "나:"로 쓴다 / 공문서 org·no(문서번호)·date·to·from / 계약서 date·from(갑)·to(을), body는 조항 / 초대장 date(일시)·place·from / 영수증 shop·date·total, body는 "품목  수량  금액" 줄 / 양피지 date·from(서명) / 의료기록 org·name(환자)·date·doctor / 명함 name·org·contact, body는 직함 1~3줄 / 전보 date·to·from, body는 전문체 짧은 문장 / 위키(나무위키 같은 인터넷 백과 문서) date(최근 수정 시각)·notice(문서 상단 안내 한 줄, 예: "이 문서는 사실 확인이 필요합니다")·infobox(오른쪽 정보 상자. 줄바꿈으로 구분한 "항목: 값" 3~8줄)·category(분류), title은 문서 제목, body는 "== 개요 ==" "== 상세 =="처럼 소제목 줄과 문단으로 쓰고 각주는 "[1] 내용" 줄을 맨 끝에 둔다(본문 속에는 [1]로 표시) / 사진 caption(사진 아래 손글씨) / 기타 date. 제목은 title에 둔다(편지·일기·메모·문자·영수증은 제목이 그려지지 않는다).
- wear(낡음 0~3, 0 새것·1 보통·2 낡음·3 아주 낡음)는 문서의 나이·보관 상태에 맞게 정한다. 잘 모르겠으면 생략한다.
- 짧게 쓴다. 대개 3~10줄, 길어도 12줄 이내.
- scenario.facts와 ledger에 모순되지 않게 쓴다. gives에 적힌 정보는 PL이 이 글에서 알아낼 수 있게 하되 정답을 통째로 쓰지 않는다. hides와 scenario.secrets 중 공개 조건이 아직 충족되지 않은 것은 드러내지 않는다(암시도 최소).
- 시나리오에 없는 인물·장소·날짜·사건을 새로 넣게 되면 new_facts에 짧은 문장으로 적는다. 불필요하게 새 고유명사를 만들지 않는다.
- spec.revise가 있으면 spec.previous(이전 본문)를 revise 요청대로만 고쳐 쓴다. 요청하지 않은 내용은 그대로 둔다.
JSON 하나만: {"title":"","kind":"","body":"","meta":{},"wear":1,"new_facts":[]}`;

async function handoutBody(state, spec) {
  const sp = {
    title: String(spec.title || '').slice(0, 60), kind: String(spec.kind || '').slice(0, 10), brief: String(spec.brief || '').slice(0, 400),
    when: String(spec.when || '').slice(0, 200), gives: spec.gives || [], hides: spec.hides || [],
    ...(spec.revise ? { revise: String(spec.revise).slice(0, 400), previous: String(spec.previous || '').slice(0, 3000) } : {}),
  };
  if (MOCK) {
    const body = spec.revise ? `${spec.previous || ''}\n(수정: ${spec.revise})` : `〈${sp.title || '핸드아웃'}〉\n(목업) ${sp.brief || '내용 요약 없음'}`;
    return { title: sp.title, kind: sp.kind, body, meta: {}, wear: null, new_facts: [], usage: mockUsage(JSON.stringify(sp), body) };
  }
  const input = JSON.stringify({
    spec: sp, current_scene_id: state.scenario.current_scene, state: state.reader || null, ledger: ledgerTexts(state), recent_log: logLines((state.log || []).slice(-6)),
  });
  const { o, usage } = await callJSON('핸드아웃 본문', WRITE_MODEL, [{ text: HANDOUT_SYSTEM }, { text: scenarioText(state.scenario), cache: true }], input, 1800);
  const body = String(o.body || '').trim();
  if (!body) throw new Error('핸드아웃 본문이 비어 왔어요. 다시 시도해 주세요.');
  return { title: String(o.title || sp.title || '').slice(0, 60), kind: String(o.kind || sp.kind || '').slice(0, 10), body: body.slice(0, 4000), meta: HDX.cleanMeta(o.meta), wear: HDX.cleanWear(o.wear) === undefined ? null : HDX.cleanWear(o.wear), new_facts: (Array.isArray(o.new_facts) ? o.new_facts : []).map((x) => String(x).slice(0, 160)).filter(Boolean).slice(0, 5), usage };
}

// 시나리오를 해석한 직후: 원문에 본문이 없는 핸드아웃은 AI가 초안을 써 둔다(draft 표시). 진행 중에 기다리지 않게 미리 한다.
async function draftHandouts(sc, job) {
  const todo = (sc.handouts || []).filter((h) => !h.body).slice(0, 8);
  const stats = { total: (sc.handouts || []).length, drafted: 0, usage: null };
  if (!todo.length || MOCK) return stats;
  const st = { scenario: sc, reader: null, ledger: [], log: [] };
  for (const h of todo) {
    if (job && job.signal && job.signal.aborted) break;
    try {
      const r = await handoutBody(st, { title: h.title, kind: h.kind, when: h.when, gives: h.gives, hides: h.hides, brief: (h.gives || []).join(' ') });
      h.body = r.body; h.draft = true; stats.drafted++; if (r.meta && Object.keys(r.meta).length) h.meta = r.meta; if (r.wear != null) h.wear = r.wear;
      stats.usage = stats.usage ? addUsage(stats.usage, r.usage) : r.usage;
    } catch (e) { /* 초안을 못 써도 해석은 계속한다(진행 중에 다시 쓸 수 있다) */ }
  }
  return stats;
}

// ---------- 과거 로그 성향 분석 (세션과 무관한 별도 기능) ----------
const ANALYZE_MODEL = process.env.ANALYZE_MODEL || HEAVY_MODEL;
const STRUCT_MODEL = process.env.STRUCT_MODEL || 'claude-haiku-5-5'; // 구조화는 Haiku(빠르고 저렴). 원문 대조 검수가 환각을 걸러 준다
const STRUCT_PAR = Math.max(1, Number(process.env.STRUCT_PAR || 4)); // 조각을 동시에 해석하는 개수
const CHUNK = Number(process.env.ANALYZE_CHUNK || 10000); // PL 분석은 줄마다 신호를 내므로 덩어리를 작게
const SPEAKER_NOTE = '- 발언 앞의 [이름]은 그 발언을 한 캐릭터/화자다. 한 사람이 여러 캐릭터(PC 이름, NPC 여러 명)를 연기할 수 있으니 캐릭터의 성격이 아니라 그것을 연기하는 사람의 성향을 판단한다. (괄호) 안이나 캐릭터 밖 발언은 본인 성향의 좋은 근거다.';
const PL_TEST_BASE = `너는 TRPG 로그에서 플레이어의 성향을 분석하는 도구다. 입력은 한 플레이어의 발언들이다: {"name":"","lines":[{"n":줄번호,"t":"발언","g":"직전 GM 발언(없을 수 있음)"}]}. g는 상황을 이해하기 위한 맥락일 뿐이고, 성향은 t(이 플레이어의 발언)만으로 판단하며 인용도 t에서만 한다.
각 발언을 읽고 아래 [성향 기준]에 해당하는 신호를 보고한다. 점수는 계산하지 않는다(서버가 계산).
- hits: [{"n":줄번호,"id":"기준 id","o":true,"q":"인용"}]. 키 순서는 n, id, o, q로 고정하고, o는 기회가 있었는데 택한 경우만 true(아니면 키 자체를 생략).
- q: 그 줄의 발언 일부를 한 글자도 바꾸지 말고 그대로 30자 이내로 인용. 지어낸 인용 금지. 인용문 안의 큰따옴표(")는 \\"로 이스케이프하고 줄바꿈은 넣지 않는다.
- 줄마다 축별로 가장 강한 기준 하나만 고른다. 해당 없는 줄은 건너뛴다. 줄이 아주 많으면 분명한 줄 위주로 보고한다.
${SPEAKER_NOTE}
JSON 하나만: {"hits":[{"n":1,"id":"E2","q":""}],"summary":"이 사람의 플레이 특징 한 줄"}`;
const plTestSystem = () => PL_TEST_BASE + '\n\n' + C.promptBlock(P.PL_AXES);
const GM_TEST_SYSTEM = `너는 TRPG 로그에서 GM(진행자)의 진행 성향을 분석하는 도구다. 입력은 GM의 발언들이다. 4개 축마다 -100~+100 점수를 매긴다(0은 중립, 근거가 부족하면 0에 가깝게 하고 confidence를 낮춘다).
축: fi 충실(-)↔즉흥(+) / lt 이끌기(-)↔맡기기(+) / dc 묘사 풍부(-)↔묘사 간결(+) / hu 진지(-)↔유쾌(+)
- 충실: 정해진 이야기대로 진행. 즉흥: 상황에 따라 새로 지어내고 변주함.
- 이끌기: GM이 사건과 전개를 먼저 끌고 감. 맡기기: PL의 행동에 반응하며 판을 맡김.
- 묘사 풍부: 장면을 길고 구체적으로 묘사함. 묘사 간결: 짧게 핵심만 전달함.
- 진지/유쾌: 진행의 분위기와 말투.
- evidence: 축마다 최대 2개, 근거가 된 발언을 한 글자도 바꾸지 말고 그대로 인용(40자 이내)하고 why에 이유 한 줄. 지어낸 인용 금지. 인용문 안의 큰따옴표(")는 \\"로 이스케이프하고 줄바꿈은 넣지 않는다.
${SPEAKER_NOTE}
JSON 하나만: {"axes":{"fi":0,"lt":0,"dc":0,"hu":0},"confidence":{"fi":0.5,"lt":0.5,"dc":0.5,"hu":0.5},"evidence":[{"axis":"fi","quote":"","why":""}],"summary":"한 줄"}`;

const looseCmp = (s) => String(s).replace(/[\s"'“”‘’.,。·\-]/g, '');

// 모델이 인용문 속 따옴표를 이스케이프하지 않아 JSON이 깨지는 경우를 위한 복구 파서
function looseAnalysis(text, keys) {
  const nums = (name) => {
    const m = text.match(new RegExp('"' + name + '"\\s*:\\s*\\{([^}]*)\\}'));
    const o = {};
    if (m) for (const k of keys) { const mm = m[1].match(new RegExp('"' + k + '"\\s*:\\s*(-?[0-9.]+)')); if (mm) o[k] = Number(mm[1]); }
    return o;
  };
  const axes = nums('axes');
  if (!Object.keys(axes).length) throw new Error('분석 결과를 해석하지 못했습니다');
  const evidence = [];
  const re = /"axis"\s*:\s*"(\w+)"\s*,\s*"quote"\s*:\s*"([\s\S]*?)"\s*,\s*"why"\s*:\s*"([\s\S]*?)"\s*\}/g;
  let m; while ((m = re.exec(text))) evidence.push({ axis: m[1], quote: m[2].replace(/\\"/g, '"'), why: m[3].replace(/\\"/g, '"') });
  const sm = text.match(/"summary"\s*:\s*"([\s\S]*?)"\s*\}?\s*$/);
  return { axes, confidence: nums('confidence'), evidence, summary: sm ? sm[1] : '' };
}
function parseAnalysis(text, keys) {
  try { return extractJSON(text); } catch (e) { return looseAnalysis(text, keys); }
}

// PL 신호 목록 파서: JSON이 깨져도(인용문 속 따옴표 등) 신호를 최대한 살려 낸다
function parseHits(text) {
  try {
    const o = extractJSON(text);
    return { hits: Array.isArray(o.hits) ? o.hits : [], summary: String(o.summary || '') };
  } catch (e) {
    const hits = [];
    const re = /\{\s*"n"\s*:\s*(\d+)\s*,\s*"id"\s*:\s*"(\w+)"\s*(?:,\s*"o"\s*:\s*(true|false)\s*)?,\s*"q"\s*:\s*"([\s\S]*?)"\s*\}/g;
    let m; while ((m = re.exec(text))) hits.push({ n: Number(m[1]), id: m[2], o: m[3] === 'true', q: m[4].replace(/\\"/g, '"') });
    if (!hits.length && !/"hits"\s*:\s*\[\s*\]/.test(text)) throw new Error('분석 결과를 해석하지 못했습니다');
    const sm = text.match(/"summary"\s*:\s*"([\s\S]*?)"\s*\}?\s*$/);
    return { hits, summary: sm ? sm[1] : '' };
  }
}

// PL: AI는 기준 id별 신호만 보고하고, 점수·확신도는 서버(criteria.js)가 계산
async function analyzePl(name, lines, ctxs) {
  const defs = P.PL_AXES;
  let hits = [], summary = '', usage;
  if (MOCK) {
    hits = P.heuristicHits(lines); summary = '(휴리스틱)'; usage = mockUsage(lines.join('\n'), '{}');
  } else {
    const items = lines.map((t, i) => (ctxs && ctxs[i] ? { n: i + 1, t, g: ctxs[i] } : { n: i + 1, t }));
    const chunks = []; let cur = [], len = 0;
    for (const it of items) { const w = it.t.length + (it.g ? it.g.length : 0); if (len + w > CHUNK && cur.length) { chunks.push(cur); cur = []; len = 0; } cur.push(it); len += w; }
    if (cur.length) chunks.push(cur);
    usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, promptTotal: 0 };
    for (const ch of chunks) {
      const r = await call(ANALYZE_MODEL, [{ text: plTestSystem() }], JSON.stringify({ name, lines: ch }), 6000);
      ['input', 'cacheRead', 'cacheWrite', 'output', 'promptTotal'].forEach((k) => { usage[k] += r.usage[k]; });
      const o = parseHits(r.text);
      hits.push(...o.hits); summary = summary || o.summary;
    }
  }
  // 존재하지 않는 줄 번호는 버리고, 인용이 그 줄에 실제로 있는지 대조
  hits = hits.map((h) => ({ n: Number(h.n), id: h.id, o: h.o === true || h.opp === true, q: String(h.q || '') })).filter((h) => h.n >= 1 && h.n <= lines.length);
  const sc = C.scoreHits(hits, defs, P.clamp);
  const lineOk = (h) => { const ln = looseCmp(lines[h.n - 1]), q = looseCmp(h.q); return !!q && (ln.includes(q) || q.includes(ln)); };
  const best = {};
  sc.used.forEach((h) => { (best[h.c.axis] = best[h.c.axis] || []).push(h); });
  const evidence = [];
  defs.forEach((a) => {
    (best[a.key] || []).sort((x, y) => y.s - x.s || lineOk(y) - lineOk(x)).slice(0, 2)
      .forEach((h) => evidence.push({ axis: a.key, quote: h.q, why: `${h.c.id} ${h.c.text}${h.opp ? ' (기회 있었는데 택함)' : ''}`, verified: lineOk(h) }));
  });
  const unverified = sc.used.filter((h) => !lineOk(h)).length;
  return { axes: sc.axes, confidence: sc.confidence, counts: sc.counts, evidence, summary, hits: sc.used.length, unverified, usage };
}

async function analyzeSpeaker(name, role, lines, ctxs) {
  if (role !== 'GM') return analyzePl(name, lines, ctxs);
  const defs = P.axesOf(role);
  let res;
  if (MOCK) {
    res = { ...P.heuristicScores(lines), usage: mockUsage(lines.join('\n'), '{}') };
  } else {
    // 긴 로그는 덩어리로 나눠 분석하고 글자 수 비중으로 평균
    const chunks = []; let cur = [], len = 0;
    for (const l of lines) { if (len + l.length > CHUNK * 2 && cur.length) { chunks.push(cur); cur = []; len = 0; } cur.push(l); len += l.length; }
    if (cur.length) chunks.push(cur);
    const usage = { input: 0, cacheRead: 0, cacheWrite: 0, output: 0, promptTotal: 0 };
    const sum = {}, csum = {}, evidence = []; let wsum = 0, summary = '';
    for (const ch of chunks) {
      const w = ch.reduce((s, l) => s + l.length, 0);
      const r = await call(ANALYZE_MODEL, [{ text: GM_TEST_SYSTEM }], JSON.stringify({ name, lines: ch }), 1500);
      ['input', 'cacheRead', 'cacheWrite', 'output', 'promptTotal'].forEach((k) => { usage[k] += r.usage[k]; });
      const o = parseAnalysis(r.text, defs.map((a) => a.key));
      defs.forEach((a) => {
        sum[a.key] = (sum[a.key] || 0) + w * (Number(o.axes && o.axes[a.key]) || 0);
        csum[a.key] = (csum[a.key] || 0) + w * (Number(o.confidence && o.confidence[a.key]) || 0);
      });
      wsum += w; summary = summary || String(o.summary || '');
      (Array.isArray(o.evidence) ? o.evidence : []).forEach((e) => evidence.push({ axis: String(e.axis || ''), quote: String(e.quote || ''), why: String(e.why || '') }));
    }
    const axes = {}, confidence = {};
    defs.forEach((a) => { axes[a.key] = P.clamp(sum[a.key] / Math.max(1, wsum)); confidence[a.key] = Math.max(0, Math.min(1, csum[a.key] / Math.max(1, wsum))); });
    res = { axes, confidence, evidence, summary, usage };
  }
  // 인용이 실제 로그에 있는지 대조 (지어낸 인용 방지)
  const all = looseCmp(lines.join('\n'));
  const evidence = res.evidence.slice(0, 10).map((e) => ({ ...e, verified: !!e.quote && all.includes(looseCmp(e.quote)) }));
  return { axes: res.axes, confidence: res.confidence, evidence, summary: res.summary, usage: res.usage };
}

// ---------- 롤링 요약 (Haiku) ----------
const COMPACT_SYSTEM = `너는 TRPG 세션 로그를 요약하는 도구다. 기존 요약과 새 로그를 합쳐 하나의 요약으로 만든다. 사실을 지어내지 않는다.
확정된 연출(decisions)과 찾은 단서는 따로 관리되므로 생략해도 된다. JSON 하나만 출력한다.
형식: {"summary":"진행 경과 10줄 이내","npc_attitudes":["NPC: 태도"],"pl_actions":[{"name":"PL이름","notable":"주요 행동·성향"}],"open_threads":["아직 풀리지 않은 것"]}`;

async function compact(state, lines) {
  if (MOCK) return mockCompact(state, lines);
  const { o, usage } = await callJSON('요약', READ_MODEL, [{ text: COMPACT_SYSTEM }], JSON.stringify({ prev_memory: memoryView(state.memory), new_log: logLines(lines) }), 1500);
  return {
    memory: { summary: String(o.summary || ''), npc_attitudes: arr(o.npc_attitudes), pl_actions: Array.isArray(o.pl_actions) ? o.pl_actions : [], open_threads: arr(o.open_threads) },
    usage,
  };
}

// ---------- 시나리오 구조화 (v2: 근거 문장 · 확인 질문 · NPC · 사실 장부) ----------
const STRUCT_SYSTEM = `너는 TRPG 시나리오를 구조화하는 도구다. 입력 원문을 읽고 아래 JSON 스키마로 변환한다. JSON 하나만 출력한다.
규칙:
- 원문에 없는 내용은 절대 지어내지 않는다. 비어 있으면 빈 문자열/빈 배열로 둔다.
- 각 항목(씬, 단서, 이동 조건, 맥거핀, 비밀, NPC, 사실)의 src에는 근거가 된 원문 구절을 한 글자도 바꾸지 말고 그대로 복사한다(60자 이내). 요약·의역 금지. 근거가 없으면 src는 빈 문자열.
- 모호하거나 빠진 정보, 서로 충돌하는 문장은 추측하지 말고 questions에 GM에게 묻는 질문으로 적는다. severity는 진행에 영향이 크면 high, 아니면 low. 이 입력은 긴 원문의 일부일 수 있어 답이 다른 부분에 있을 수 있다 — 앞뒤가 잘려서 생긴 의문이거나 확신이 없으면 severity를 low로 하고 text에 무엇이 어디서 빠졌는지 구체적으로 적는다(나중에 원문 전체에서 자동으로 확인한다). 이미 이 부분 안에서 답이 나오는 것은 질문으로 만들지 않는다.
- 원문에 "[사이드 노트]" 구역이 있으면 쪽 오른쪽 여백의 글이다. ✏개요는 그 쪽 장면의 요약, ✏주의사항·소제목 아래 글은 진행자(GM)를 위한 메모·제약이다. 해당 쪽의 장면(씬)의 description·default_response·pacing_hint·secrets·questions에 알맞게 반영하고, 본문과 어긋나는 내용은 questions에 적는다.
- secrets는 PL에게 아직 알려지면 안 되는 GM 전용 정보와 공개 조건(reveal_when)이다. 공개 조건이 원문에 없으면 questions에도 넣는다.
- NPC의 knows에는 그 NPC가 원문에서 직접 말하거나 겪었거나 알고 있다고 쓰인 정보를 빠짐없이 짧은 문장으로 적는다(너무 좁게 쓰지 않는다). 원문에 "~는 모른다/모르고 있다/알지 못한다"가 있으면 doesnt_know에, "숨긴다/말하지 않는다"가 있으면 hides에 넣는다. 원문에 근거 없이 NPC가 알 것이라고 추측해 knows를 채우지 않는다.
- NPC의 상태·제약(기억 상실, 정신 이상·혼란, 거짓말하는 중, 말을 못함, 부상, 누구에게 조종당함 등)은 limits에 짧은 문장으로 적는다. 예: "기억 상실: 자기 과거와 알렉에 대한 기억이 없다". 원문에 "기억이 없다"처럼 쓰여 있으면 반드시 넣는다.
- facts는 원문에서 확정된 객관적 사실만 짧은 문장으로 적는다.
- default_response는 PL이 그 장소를 둘러볼 때 시나리오가 정한 기본 응답이다(원문에 없으면 빈 문자열).
- handouts는 PL에게 실제로 건네거나 보여 줄 수 있는 문서·물건(편지, 메모, 일기, 신문 기사, 문자, 전단, 간판, 지도, 사진 등)이다. 원문에 그 문서의 글(전문)이 있으면 body에 한 글자도 바꾸지 말고 그대로 옮기고, 원문에 "편지를 발견한다"처럼 존재만 있고 내용이 없으면 body는 빈 문자열로 둔다(지어내지 않는다). scene은 그 문서가 나오는 씬 id(모르면 빈 문자열), when은 PL이 그것을 얻는 조건·시점, gives는 PL이 그 문서로 알게 되는 것(짧은 문장들), hides는 그 문서에 드러나면 안 되는 비밀이다. 가구 같은 단순 배경 소품은 넣지 않는다.
스키마:
{"title":"","goal":"","tone":"분위기·문체","current_scene":"첫 씬 id","facts":[{"text":"","src":""}],"secrets":[{"text":"","reveal_when":"","src":""}],"npcs":[{"id":"","name":"","scene":"씬id","voice":"말투","knows":[],"doesnt_know":[],"hides":[],"limits":[],"src":""}],"handouts":[{"id":"h1","title":"","kind":"편지","scene":"씬id","when":"","body":"","gives":[],"hides":[],"src":""}],"scenes":[{"id":"짧은영문id","name":"","description":"","src":"","clues":[{"text":"","how":"얻는 방법·판정","src":""}],"exits":[{"to":"씬id","condition":"","src":""}],"default_response":"","red_herrings":[{"text":"","src":""}],"pacing_hint":""}],"questions":[{"id":"q1","about":"대상","text":"","severity":"high","answer":""}]}`;

const STRUCT_MAX = 16000;                                         // 구조화 결과 최대 출력 토큰
const STRUCT_SPLIT_AT = Number(process.env.STRUCT_SPLIT_AT || 10000); // 이 글자 수를 넘으면 나눠서 구조화
const STRUCT_CHUNK = Number(process.env.STRUCT_CHUNK || 8000);        // 나눌 때 한 덩어리 크기

// 원문을 문단 경계에서 size 글자 안팎으로 나눈다(아주 긴 문단은 줄/문장 경계에서 자름)
function splitRaw(raw, size) {
  const out = []; let cur = '';
  const flush = () => { if (cur.trim()) out.push(cur); cur = ''; };
  const add = (piece) => { if (cur && cur.length + piece.length + 2 > size) flush(); cur += (cur ? '\n\n' : '') + piece; };
  for (let p of raw.split(/\n[ \t]*\n/)) {
    while (p.length > size) {
      let cut = p.lastIndexOf('\n', size);
      if (cut < size * 0.5) cut = p.lastIndexOf('. ', size) + 1;
      if (cut < size * 0.5) cut = size;
      add(p.slice(0, cut)); flush(); p = p.slice(cut).trimStart();
    }
    if (p) add(p);
  }
  flush();
  return out;
}

// AI 호출 1회(+JSON이 없으면 1회 재시도). 실패하면 AI가 뭐라고 답했는지 오류에 담는다
async function structureCall(text, ctx, job) {
  const base = ctx ? `${ctx}\n\n[구조화할 원문]\n${text}` : text;
  let lastErr;
  for (let attempt = 0; attempt < 2; attempt++) {
    const user = attempt ? base + '\n\n(반드시 JSON 하나만 출력하세요. 설명·사과·요약 없이 {로 시작해 }로 끝내세요. 길어도 끝까지 출력하세요.)' : base;
    let r;
    try { r = await call(STRUCT_MODEL, [{ text: STRUCT_SYSTEM }], user, STRUCT_MAX, job && job.signal); }
    catch (e) { if (job && job.signal && job.signal.aborted) throw Object.assign(new Error('취소했어요'), { canceled: true }); throw e; }
    if (r.stop === 'max_tokens') throw Object.assign(new Error('해석 결과가 길어서 중간에 잘렸어요'), { truncated: true });
    try { return extractJSON(r.text); } catch (e) {
      const head = r.text.slice(0, 200).replace(/\s+/g, ' ');
      lastErr = new Error(/JSON을 찾지/.test(e.message)
        ? `AI 응답에 JSON이 없어요 (종료 사유: ${r.stop || '알 수 없음'}, 응답 ${r.text.length}자). 응답 앞부분: "${head}"`
        : `AI 응답의 JSON 형식이 올바르지 않아요: ${e.message}`);
    }
  }
  throw lastErr;
}

// 한 덩어리 처리. 결과가 잘리면 절반으로 나눠 다시 시도한다
async function structurePart(text, ctx, depth, job, base) {
  try { return await structureCall(text, ctx, job); } catch (e) {
    if (!e.truncated) throw e;
    if (text.length < 1500 || depth >= 3) throw new Error('이 부분의 해석 결과가 너무 길어 잘려요. 원문을 나눠서 입력해 주세요.');
    if (job && job.onNote) job.onNote('결과가 길어 이 조각을 반으로 나눠 다시 해석 중');
    const keep = String(ctx || '').split('\n').filter((x) => !x.startsWith('[분할 안내]')).join('\n'); // 절반으로 나눈 조각에는 새 번호를 붙이므로 이전 번호 안내는 뺀다
    return structureChunks(splitRaw(text, Math.ceil(text.length / 2) + 200), keep, depth + 1, job, base + '.');
  }
}

// job(선택): { signal, prior:[이미 끝난 조각 결과], onStart(i,total), onPart(i,part), onNote(msg) } — 취소·이어하기용. 맨 위 단계(depth 0)에서만 알린다.
// 조각은 STRUCT_PAR개씩 동시에 해석한다. 동시에 돌 때는 앞 조각의 결과를 볼 수 없으므로, 조각마다 씬 id 접두사(c3_ 등)를 붙이고
// 다른 조각의 씬으로 가는 이동은 이름으로 적게 한 뒤, 합칠 때 이름으로 씬을 합치고 이동 대상을 id로 바꾼다(mergeStruct).
async function structureChunks(chunks, baseCtx, depth, job, base = '') {
  const parts = new Array(chunks.length);
  const top = depth === 0 && job;
  const multi = chunks.length > 1;
  let next = 0;
  const aborted = () => job && job.signal && job.signal.aborted;
  const worker = async () => {
    for (;;) {
      if (aborted()) throw Object.assign(new Error('취소했어요'), { canceled: true });
      const i = next++; if (i >= chunks.length) return;
      if (top && job.prior && job.prior[i]) { parts[i] = job.prior[i]; continue; } // 이전에 끝낸 조각은 건너뛴다
      const tag = base + (i + 1), pre = `c${tag}_`;
      const tail = i ? chunks[i - 1].slice(-300) : '';
      const ctx = [baseCtx,
        multi ? `[분할 안내] 이 입력은 긴 시나리오 원문의 일부(${i + 1}/${chunks.length})다. 이 부분에 있는 내용만 구조화한다(다른 부분은 따로 동시에 처리된다). title·goal·tone은 이 부분에서 알 수 있을 때만 채우고, current_scene은 첫 조각에서만 채운다.` : '',
        multi ? `씬 id는 반드시 "${pre}"로 시작하는 짧은 영문/숫자로 쓴다(예: ${pre}a, ${pre}b). scenes[].name에는 원문의 장면 제목을 그대로 쓴다(앞 조각에서 이어지는 장면이면 같은 제목을 쓴다). 이 부분 밖의 씬으로 가는 이동은 exits.to에 그 씬의 이름(원문 표기)을 쓴다.` : '',
        tail ? `직전 부분의 끝(문맥 참고용, 구조화하지 말 것): …${tail}` : ''].filter(Boolean).join('\n');
      if (top && job.onStart) job.onStart(i, chunks.length);
      const part = await structurePart(chunks[i], ctx, depth, job, tag);
      if (top && job.onPart) job.onPart(i, part);
      parts[i] = part;
    }
  };
  const n = Math.min(STRUCT_PAR, chunks.length);
  const results = await Promise.allSettled(Array.from({ length: n }, worker));
  const bad = results.find((r) => r.status === 'rejected');
  if (bad) throw bad.reason; // 하나라도 실패하면 오류(끝난 조각은 onPart로 이미 저장돼 이어서 할 수 있다)
  return mergeStruct(parts, multi);
}

// 나눠서 만든 조각을 하나로 합친다(씬·NPC는 같은 것끼리 병합, 사실·비밀·질문은 중복 제거)
function mergeStruct(parts, unify) {
  const out = { title: '', goal: '', tone: '', current_scene: '', facts: [], secrets: [], npcs: [], handouts: [], scenes: [], questions: [] };
  const A = (x) => (Array.isArray(x) ? x : []);
  const txt = (x) => String((x && x.text) || '').trim();
  const seen = new Set();
  const addUniq = (dest, x, key) => { const k = dest + ':' + key; if (key && !seen.has(k)) { seen.add(k); out[dest].push(x); } };
  const union = (a, b) => [...new Set([...A(a), ...A(b)])];
  parts.forEach((p) => {
    ['title', 'goal', 'tone'].forEach((k) => { if (!out[k] && p[k]) out[k] = String(p[k]); });
    if (!out.current_scene && p.current_scene) out.current_scene = String(p.current_scene);
    A(p.facts).forEach((f) => addUniq('facts', f, txt(f)));
    A(p.secrets).forEach((s) => addUniq('secrets', s, txt(s)));
    A(p.questions).forEach((q) => addUniq('questions', q, txt(q)));
    A(p.handouts).forEach((h) => {
      const key = String((h && h.title) || '').trim(); if (!key) return;
      const cur = out.handouts.find((x) => String(x.title || '').trim() === key);
      if (!cur) return out.handouts.push(h), undefined;
      ['body', 'scene', 'when', 'kind', 'src'].forEach((k) => { if (!cur[k] && h[k]) cur[k] = h[k]; });
      ['gives', 'hides'].forEach((k) => { cur[k] = union(cur[k], h[k]); });
    });
    A(p.npcs).forEach((n) => {
      const key = String(n.name || n.id || '').trim(); if (!key) return;
      const cur = out.npcs.find((x) => String(x.name || x.id || '').trim() === key);
      if (!cur) return out.npcs.push(n), undefined;
      ['voice', 'scene', 'src'].forEach((k) => { if (!cur[k] && n[k]) cur[k] = n[k]; });
      ['knows', 'doesnt_know', 'hides', 'limits'].forEach((k) => { cur[k] = union(cur[k], n[k]); });
    });
    A(p.scenes).forEach((s) => {
      const cur = out.scenes.find((x) => x.id === s.id); // 같은 id는 이어지는 같은 씬으로 보고 합친다
      if (!cur) return out.scenes.push(s), undefined;
      if (s.description && !String(cur.description || '').includes(s.description)) cur.description = [cur.description, s.description].filter(Boolean).join(' ');
      ['default_response', 'pacing_hint', 'src', 'name'].forEach((k) => { if (!cur[k] && s[k]) cur[k] = s[k]; });
      const key = { clues: txt, red_herrings: txt, exits: (e) => `${e.to}|${e.condition}` };
      Object.entries(key).forEach(([k, f]) => {
        const have = new Set(A(cur[k]).map(f));
        cur[k] = [...A(cur[k]), ...A(s[k]).filter((e) => !have.has(f(e)))];
      });
    });
  });
  out.questions.forEach((q, i) => { q.id = 'q' + (i + 1); });
  if (unify !== false && parts.length > 1) unifyScenes(out);
  if (!out.current_scene && out.scenes[0]) out.current_scene = out.scenes[0].id;
  return out;
}

// 조각마다 따로 만든 씬을 정리: 같은 이름의 씬은 하나로 합치고, 이동 대상(exits.to)·NPC의 씬·current_scene을 최종 id로 맞춘다
const nameKey = (s) => String(s || '').replace(/[\s"'“”‘’.,。·\-:：()（）\[\]「」]/g, '').toLowerCase();
function unifyScenes(out) {
  const A = (x) => (Array.isArray(x) ? x : []);
  const txt = (x) => String((x && x.text) || '').trim();
  const idMap = new Map(), byName = new Map(), scenes = [];
  out.scenes.forEach((s) => {
    const k = nameKey(s.name);
    const cur = k ? byName.get(k) : null;
    if (!cur) { if (k) byName.set(k, s); scenes.push(s); idMap.set(s.id, s.id); return; }
    idMap.set(s.id, cur.id);
    if (s.description && !String(cur.description || '').includes(s.description)) cur.description = [cur.description, s.description].filter(Boolean).join(' ');
    ['default_response', 'pacing_hint', 'src'].forEach((k2) => { if (!cur[k2] && s[k2]) cur[k2] = s[k2]; });
    const key = { clues: txt, red_herrings: txt, exits: (e) => `${e.to}|${e.condition}` };
    Object.entries(key).forEach(([k2, f]) => { const have = new Set(A(cur[k2]).map(f)); cur[k2] = [...A(cur[k2]), ...A(s[k2]).filter((e) => !have.has(f(e)))]; });
  });
  out.scenes = scenes;
  const ids = new Set(scenes.map((s) => s.id));
  const resolve = (to) => {
    const t = String(to || '').trim(); if (!t) return t;
    if (idMap.has(t)) return idMap.get(t);
    if (ids.has(t)) return t;
    const hit = byName.get(nameKey(t)); if (hit) return hit.id;
    const tk = nameKey(t);
    const near = tk.length >= 4 ? scenes.filter((s) => { const k = nameKey(s.name); return k.length >= 4 && (k.includes(tk) || tk.includes(k)); }) : [];
    return near.length === 1 ? near[0].id : t; // 하나로 정해지지 않으면 그대로 두어 검수 단계에서 알린다
  };
  scenes.forEach((s) => A(s.exits).forEach((e) => { e.to = resolve(e.to); }));
  out.npcs.forEach((n) => { if (n.scene) n.scene = resolve(n.scene); });
  if (out.current_scene) out.current_scene = resolve(out.current_scene);
}

// 구조화 전에 원문 정리: 쪽번호만 있는 줄, 점선 목차 줄을 지운다(표지·목차는 시나리오 내용이 아니라 시간만 쓴다)
function cleanRaw(raw) {
  return String(raw).split('\n').filter((l) => {
    const t = l.trim(); if (!t) return true;
    if (/^[·.\s]{3,}$/.test(t) || /^\d{1,3}$/.test(t)) return false;
    if (/·{4,}|\.{6,}/.test(t)) return false;
    return true;
  }).join('\n').replace(/\n{3,}/g, '\n\n');
}
// 거의 목차뿐인 짧은 조각은 건너뛴다
function isNoiseChunk(c) {
  const ls = c.split('\n').map((x) => x.trim()).filter(Boolean);
  if (!ls.length) return true;
  const short = ls.filter((l) => l.length <= 14).length;
  return c.length < 600 && short / ls.length > 0.85 && /목차|차례|contents/i.test(c);
}
// 원문을 몇 조각으로 나누는지. 같은 원문이면 항상 같은 조각이 나와야 이어하기가 맞는다
function structurePlan(raw) {
  const c = cleanRaw(raw);
  const parts = c.length > STRUCT_SPLIT_AT ? splitRaw(c, STRUCT_CHUNK) : [c];
  const keep = parts.filter((p) => !isNoiseChunk(p));
  return keep.length ? keep : parts;
}

async function structureScenario(raw, job) {
  if (MOCK) throw new Error('목업 모드에서는 자동 구조화를 쓸 수 없습니다. ANTHROPIC_API_KEY를 설정하거나 JSON을 직접 입력하세요.');
  // 긴 원문은 나눠서 해석한 뒤 합친다. 짧으면 한 번에.
  return structureChunks(structurePlan(raw), '', 0, job);
}

// ---------- 확인 질문 자동 해소: 조각을 따로 읽어서 생긴 "다른 곳에 답이 있는" 질문을 원문 전체에서 찾아 채운다 ----------
const RESOLVE_SYSTEM = `너는 TRPG 시나리오 구조화 결과의 확인 질문을 원문 발췌에서 직접 해결하는 도구다. 질문마다 원문 발췌(passages)가 주어진다.
- 발췌에 답이 분명히 적혀 있으면 found:true로 answer(한두 문장, 원문 내용 그대로)와 quote를 낸다. quote는 발췌에서 한 글자도 바꾸지 않고 복사한 구절(60자 이내)이다.
- 발췌에 답이 없거나 애매하면 found:false. 추측하거나 일반 상식으로 채우지 않는다.
- 원문 안에서 같은 것을 서로 다르게 적은 경우(예: 나이·성별·이름이 곳곳에서 다름)는 found:false, conflict:true로 두고 conflict_note에 무엇과 무엇이 다른지 한 줄로 적는다.
- kind가 "reveal"인 항목은 그 비밀이 언제·어떤 조건에서 공개되는지가 답이다.
JSON 하나만: {"answers":[{"id":"","found":false,"answer":"","quote":"","conflict":false,"conflict_note":""}]}`;

const bigramsOf = (s) => { const t = String(s).replace(/[^가-힣A-Za-z0-9]/g, ''); const set = new Set(); for (let i = 0; i < t.length - 1; i++) set.add(t.slice(i, i + 2)); return set; };
function passageIndex(raw) { // 줄을 모아 350자쯤 되는 발췌 조각으로 나누고 글자쌍 색인을 만든다
  const out = []; let cur = '';
  for (const l of String(raw).split('\n')) { if (cur && cur.length + l.length > 350) { out.push(cur); cur = ''; } cur += (cur ? '\n' : '') + l; }
  if (cur) out.push(cur);
  const sets = out.map(bigramsOf), df = new Map();
  sets.forEach((st) => st.forEach((b) => df.set(b, (df.get(b) || 0) + 1)));
  return { out, sets, df, n: out.length };
}
function retrieve(ix, query, k = 4) { // 질문과 글자쌍이 많이 겹치는(드문 글자쌍일수록 가중) 발췌 상위 k개
  const q = bigramsOf(query); const sc = ix.sets.map((st, i) => { let v = 0; q.forEach((b) => { if (st.has(b)) v += Math.log(1 + ix.n / (ix.df.get(b) || 1)); }); return [v, i]; });
  return sc.sort((a, b) => b[0] - a[0]).slice(0, k).filter((x) => x[0] > 0).sort((a, b) => a[1] - b[1]).map((x) => ix.out[x[1]].slice(0, 700));
}
async function resolveQuestions(sc, raw, job) {
  const items = [];
  (sc.questions || []).forEach((q) => { if (!q.answer && !q.conflict) items.push({ key: 'q:' + q.id, kind: 'question', about: q.about || '', text: q.text || '', ref: q }); });
  (sc.secrets || []).forEach((x, i) => { if (!x.reveal_when) items.push({ key: 's:' + i, kind: 'reveal', about: '비밀 공개 조건', text: x.text || '', ref: x }); });
  const stats = { total: items.length, resolved: 0, conflicts: 0 };
  if (!items.length || !String(raw || '').trim() || MOCK) return stats;
  const ix = passageIndex(raw), loose = (t) => String(t).replace(/[\s"'“”‘’.,。·\-]/g, ''), allLoose = loose(raw);
  const batches = []; for (let i = 0; i < items.length; i += 6) batches.push(items.slice(i, i + 6));
  let next = 0;
  const worker = async () => {
    for (;;) {
      if (job && job.signal && job.signal.aborted) return;
      const b = batches[next++]; if (!b) return;
      const input = JSON.stringify({ questions: b.map((it) => ({ id: it.key, kind: it.kind, about: it.about, text: it.text.slice(0, 300), passages: retrieve(ix, it.about + ' ' + it.text) })) });
      let o; try { ({ o } = await callJSON('질문 해소', READ_MODEL, [{ text: RESOLVE_SYSTEM }], input, 1800, job && job.signal)); } catch (e) { continue; } // 실패한 묶음은 질문으로 남긴다
      for (const a of Array.isArray(o.answers) ? o.answers : []) {
        const it = b.find((x) => x.key === a.id); if (!it) continue;
        const answer = String(a.answer || '').trim().slice(0, 240), quote = String(a.quote || '').trim().slice(0, 80);
        if (a.conflict && a.conflict_note && it.kind === 'question') { it.ref.conflict = String(a.conflict_note).slice(0, 160); stats.conflicts++; continue; }
        if (!a.found || !answer || !quote || !allLoose.includes(loose(quote))) continue; // 근거 구절이 원문에 실제로 있을 때만 받는다
        if (it.kind === 'question') {
          it.ref.answer = answer; it.ref.auto = { quote };
          sc.facts = (sc.facts || []).filter((f) => f.qid !== it.ref.id);
          sc.facts.push({ text: `[원문 확인] ${it.ref.text} → ${answer}`, qid: it.ref.id, origin: 'src', src: quote });
        } else { it.ref.reveal_when = answer; it.ref.reveal_auto = { quote }; }
        stats.resolved++;
      }
    }
  };
  await Promise.all(Array.from({ length: Math.min(STRUCT_PAR, batches.length) }, worker));
  return stats;
}

// ---------- 목업 (키 없이 흐름 확인용) ----------
const estTokens = (s) => Math.ceil(String(s).length / 2.5);
function mockUsage(inputChars, output) {
  const input = estTokens(inputChars);
  return { input, cacheRead: 0, cacheWrite: 0, output: estTokens(output), promptTotal: input };
}
const EXPLORE = /둘러|조사|찾|살펴|수색|뒤져|확인|본다|봅니다/;
const CHATTY = /ㅋㅋ|ㅎㅎ|ㅠㅠ|잠시|잠깐|자리 ?비|화장실|OOC|ooc|룰이|규칙이/;

function mockRead(state) {
  const scene = curScene(state.scenario);
  const last = [...state.log].reverse().find((m) => m.speaker === 'PL');
  const is_action = !(last && (CHATTY.test(last.text) || last.text.trim().length <= 3));
  let repeat = 0;
  for (let i = state.log.length - 1; i >= 0; i--) {
    const m = state.log[i];
    if (m.speaker === 'GM' && m.kind === 'pick') break;
    if (m.speaker === 'PL' && EXPLORE.test(m.text)) repeat++;
  }
  const s = { pending: is_action && last ? `${last.name || 'PL'}: ${String(last.text).slice(0, 50)}` : '', situation: `${scene.name} · 탐색 반복 ${repeat}회 (목업)`, progress: 20, clues_found: [], missing_clues: (scene.clues || []).map(txt), repeat, mood: repeat > 2 ? '지루함' : '느긋함', sit: repeat > 2 ? 'stuck' : 'investigate' };
  const hits = [];
  state.log.slice(state.sigIdx || 0).filter((m) => m.speaker === 'PL').forEach((m, i) => {
    P.heuristicIds(m.text).forEach((id) => hits.push({ who: m.name || 'PL', i, id, opp: false, q: m.text.slice(0, 20) }));
  });
  const kind = is_action ? 'act' : 'chat';
  const reason = is_action ? `${(last && last.name) || 'PL'}의 행동·질문에 GM의 응답이 필요해요 (목업)` : '잡담이라 GM 응답이 필요 없어요 (목업)';
  const mv = voiceLines(state, 'PL');
  return { kind, reason, is_action, hits, fixes: mv.filter((v) => v.text.includes('로자리오')).map((v) => ({ id: v.id, text: v.text.replace(/로자리오/g, '로자리'), conf: 0.9 })), checked: mv.map((v) => v.id), state: s, usage: { ...mockUsage(scenarioText(state.scenario) + readInput(state), JSON.stringify(s)), dyn: estTokens(readInput(state)) } };
}

function mockWrite(state) {
  const scene = curScene(state.scenario);
  const repeat = state.reader ? state.reader.repeat : 0;
  const chaos = state.settings.chaos;
  const rh = txt(scene.red_herrings && scene.red_herrings[0]) || '눈에 띄는 작은 물건이 있지만 의미는 없다.';
  const exit = scene.exits && scene.exits[0];
  const npc = ((state.scenario.npcs || []).find((n) => n.scene === scene.id) || {}).name || '';
  const pool = [
    { slot: 'safe', title: 'GM이 특이점 없음을 알린다', base: 80, features: ['clue', 'calm'], reason: '시나리오 기본 응답',
      narration: `${scene.default_response || '특별한 것은 보이지 않는다.'} 더 파고들 만한 단서는 보이지 않는다.`,
      check: '판정 불필요. 수색 판정을 요구하면 성공해도 같은 결과를 준다.',
      followup: exit ? `PL이 막막해하면 ${exit.condition} 쪽으로 분위기를 돌려 주세요.` : '다음 장면으로 넘어갈 계기를 주세요.' },
    repeat > 2 && exit
      ? { slot: 'advance', title: 'GM이 다음 장소로 이어지는 기척을 보인다', base: 60, features: ['guided', 'directed'], reason: `이동 유도: ${exit.condition}`,
          narration: '해가 더 기울고 그림자가 길어진다. 멀리서 종소리가 희미하게 들려오고, 오솔길 끝 어딘가에서 불빛이 깜빡인다. 이곳에서 더 얻을 것은 없어 보인다.',
          check: '없음. 불빛을 확인하려 하면 시각 판정 없이 방향을 알려 준다.', followup: 'PL이 그쪽으로 향하면 다음 장면의 묘사로 바로 이어가세요.' }
      : { slot: 'advance', title: 'GM이 눈에 띄는 물건을 발견하게 한다', base: 55, features: ['clue', 'puzzle'], reason: '반복 수색에 대한 작은 보상 (진행에는 영향 없음)',
          narration: `꼼꼼히 살피던 눈에 무언가가 걸린다. ${rh} 오래 방치된 듯 표면이 거칠다.`,
          check: '관찰력 판정 성공 시 발견, 실패 시 놓친다. 어느 쪽이든 본 줄거리에는 영향이 없다.', followup: 'PL이 물건에 집착하면 한두 번 받아 준 뒤 이동을 유도하세요.' },
    { slot: 'hint', title: npc ? `${npc}이(가) 먼저 말을 건다` : '주변의 소리가 PL의 주의를 끈다', base: 50, features: npc ? ['npc', 'guided'] : ['clue', 'guided'], reason: 'GM이 먼저 주는 힌트',
      narration: npc ? `${npc}: 「아직 여기 계셨군요. 해가 지기 전에 움직이는 게 좋을 거예요.」` : '바람이 멎은 순간, 오솔길 쪽에서 낮게 무언가 끌리는 소리가 들린다.',
      check: '없음. 캐묻는다면 정보는 더 주지 않는다.', followup: 'PL이 반응하면 이동 유도로 이어 가세요.' },
    { slot: 'twist', title: 'GM이 돌발 상황을 일으킨다', base: 40, features: ['twist', 'comic'], reason: '분위기 환기용 돌발 상황',
      narration: '갑자기 수풀이 크게 흔들리더니 검은 옷의 인물이 소리 없이 튀어나온다. 그는 당신들을 한 번 훑어보고는 정류장 지붕 위로 사라진다.',
      check: '놀람 반응으로 침착 판정. 실패 시 잠시 행동 불능.', followup: '시나리오와 무관한 분위기 환기용이니, 한 번 쓰고 본 줄거리로 복귀하세요.' },
  ];
  const allowed = (state.partyCtx && state.partyCtx.slots) || SLOTS;
  const options = F.finish(state, pool.filter((c) => allowed.includes(c.slot)));
  return { options, usage: mockUsage(scenarioText(state.scenario) + writeInput(state), JSON.stringify(options)) };
}

function mockCompact(state, lines) {
  const counts = {};
  lines.filter((m) => m.speaker === 'PL').forEach((m) => { const n = m.name || 'PL'; counts[n] = (counts[n] || 0) + 1; });
  const gist = lines.filter((m) => m.speaker === 'PL').slice(0, 3).map((m) => m.text.slice(0, 20)).join(' / ');
  const summary = [state.memory.summary, `- ${lines.length}줄 요약(목업): ${gist}`].filter(Boolean).join('\n');
  const memory = { summary, npc_attitudes: state.memory.npc_attitudes || [], pl_actions: Object.entries(counts).map(([name, n]) => ({ name, notable: `발화 ${n}회` })), open_threads: state.memory.open_threads || [] };
  return { memory, usage: mockUsage(JSON.stringify(lines), summary) };
}

function mockDetect(state, msgs) {
  const text = msgs.map((m) => m.text).join(' ');
  const opts = (state.suggestions && state.suggestions.options) || [];
  const grams = (str) => { const t = String(str).replace(/[^\p{L}\p{N}]/gu, ''); const g = new Set(); for (let i = 0; i < t.length - 1; i++) g.add(t.slice(i, i + 2)); return g; };
  const gt = grams(text);
  let best = -1, bs = 0;
  opts.forEach((o, i) => {
    const go = grams(o.narration); let inter = 0;
    gt.forEach((x) => { if (go.has(x)) inter++; });
    const sc = inter / Math.max(1, Math.min(gt.size, go.size));
    if (sc > bs) { bs = sc; best = i; }
  });
  const cur = state.scenario.current_scene;
  const moved = /도착|들어서|들어갑|입장|도달|이르렀|내려가|올라가/.test(text); // 이동을 암시하는 표현이 있을 때만
  const move = moved && state.scenario.scenes.find((sc) => sc.id !== cur && sc.name && text.includes(sc.name.split(' ')[0]));
  const chat = text.trim().length <= 6 || CHATTY.test(text);
  let r;
  if (chat) r = { kind: 'chat', option_index: null, degree: null, confidence: 0.8 };
  else if (best >= 0 && bs >= 0.5) r = { kind: 'adopt', option_index: best, degree: 'exact', confidence: 0.9 };
  else if (best >= 0 && bs >= 0.25) r = { kind: 'adopt', option_index: best, degree: 'modified', confidence: 0.7 };
  else r = { kind: 'own', option_index: null, degree: null, confidence: 0.7 };
  const cs = chat ? null : { situation: (state.reader && state.reader.situation) || '', chosen: r.kind === 'adopt' && opts[best] ? opts[best].title : '', gm: text.slice(0, 80) };
  return { result: { ...r, new_facts: [], scene_move: move ? move.id : null, humor: /ㅋㅋ|ㅎㅎ|농담/.test(text) ? 2 : 0, led: 0, summary: text.slice(0, 30), case: cs }, usage: mockUsage(JSON.stringify(opts) + text, JSON.stringify(r)) };
}


// ---------- 자유 모드: 시나리오 없이 대화를 곁에서 듣고 돕는다 (호출 한 번으로 흐름 기록·제안·기억·음성 교정) ----------
const fsx = require('fs');
const pathx = require('path');
const jsonCache = {};
function readJson(file) { // 파일을 고치면 서버를 다시 켜지 않아도 반영 (수정 시각이 바뀌면 다시 읽는다)
  const full = pathx.join(__dirname, file);
  try { const m = fsx.statSync(full).mtimeMs; if (!jsonCache[file] || jsonCache[file].m !== m) jsonCache[file] = { m, v: JSON.parse(fsx.readFileSync(full, 'utf8')) }; return jsonCache[file].v; } catch (e) { return (jsonCache[file] && jsonCache[file].v) || {}; }
}
const freePresets = () => readJson('free-presets.json').presets || [];
const freeMemes = () => readJson('memes.json').memes || [];

const FREE_SYSTEM = `너는 사람들의 음성·채팅 대화를 곁에서 듣고 돕는 어시스턴트다. 대화는 음성 인식으로 받아 적은 글자라서 오타·뜻 없는 줄이 섞여 있다(의미 없는 줄은 무시한다).
입력: preset(역할·말투·쓸 수 있는 제안 종류), custom(사용자가 직접 적은 설정), glossary(대화에 나오는 용어·이름), flow(지금까지 기록한 대화 흐름), notes(기억한 것: facts, decisions, todos {id,text,done}), recent_log(최근 대화), prev_titles(방금 낸 제안 제목), joke(드립 후보를 낼지), voice_lines(음성 인식 줄 [{id,text}], 있을 때만).
출력:
- flow: 대화 흐름을 갱신해 전체를 다시 낸다. situation(지금 무슨 상황인지 한 줄), topic(주제 한 줄), mood(분위기 한두 단어), phase(action 진행·행동 중 / lull 말이 끊김 / question 질문·막힘 / debate 의견이 갈림 / banter 잡담 / wrap 마무리), people({이름: 말투·성향 한 줄}, 최대 4명, 새로 알게 된 것만 바꾼다). preset은 시작 힌트일 뿐이고 대화가 다른 방향으로 흘러가면 flow를 따라간다.
- suggestions: phase에 맞는 제안 0~3개. 각 항목 {kind: help|joke, label(종류 한두 글자·단어, preset의 kinds 중에서), title(12자 이내), text(그대로 말하거나 쓸 수 있는 한두 문장), meme(쓴 밈 번호, 없으면 0)}.
  · action: 짧은 콜·판단 1~2개(한 문장, 군더더기 없이).
  · lull: 이어 갈 화제 2~3개(질문 형태도 좋다).
  · question: 질문·막힌 것에 대한 답 후보 2~3개(서로 방향이 다르게).
  · debate: 중재·절충·정리 2개.
  · banter: 맞장구 1개 + 받아칠 한마디.
  · wrap: 정리(결정·할 일 요약) 1개.
  잡담이라 도울 게 없으면 []. prev_titles와 같은 제안은 반복하지 않는다. 말투는 preset.tone과 flow.people의 말투에 맞춘다. 설명조·번역투·"~해보자" 남발 금지, 사람이 실제로 말하는 구어체로 쓴다. 대화에 나온 말을 그대로 되풀이하지 않는다.
- joke: 입력 joke가 true이고 제안이 2개 이상이면 그중 정확히 하나를 kind "joke"로 하고 나머지는 "help". 드립은 [밈 목록]에서 지금 대화에 잘 맞는 것을 골라(meme에 번호) 문구를 그대로 읽지 말고 대화 내용을 넣어 한 줄로 응용한다. 맞는 밈이 없으면 억지로 끼우지 말고 평범한 농담 한 줄(meme 0). 특정인 비하·혐오·불쾌한 농담은 금지, 짧게. 제안이 1개이거나 joke가 false면 모두 "help".
- notes: 이번에 새로 확정된 것만, 사람이 한 말을 인용하지 않는다. facts(나중에 쓸 정보·수치·약속처럼 정말 중요한 사실만, 대부분 비운다), decisions(정한 것), todos(해야 할 일). 이미 있는 내용은 반복하지 않는다. 각각 최대 2개. todos_done은 끝난 할 일의 id 목록.
- fixes: voice_lines에서 인식이 틀렸다고 확신하는 줄만 {id,text(고친 전체 문장),conf 0~1}. glossary·flow·최근 대화의 이름·용어와 발음이 비슷하게 잘못 받아 적힌 말, 명백한 받아쓰기 오류만 고친다. 말의 뜻, 숫자, 말투는 바꾸지 않는다. 대부분 [] 이다.
JSON 하나만: {"flow":{"situation":"","topic":"","mood":"","phase":"banter","people":{}},"suggestions":[{"kind":"help","label":"","title":"","text":"","meme":0}],"notes":{"facts":[],"decisions":[],"todos":[],"todos_done":[]},"fixes":[]}`;

function freeVoice(F) {
  if (F.settings && F.settings.voiceFix === false) return [];
  return F.log.slice(-10).filter((m) => m.voice && m.id && !m.vchk && !m.noFix).slice(-6).map((m) => ({ id: m.id, text: String(m.text).slice(0, 200) }));
}
const PHASES = ['action', 'lull', 'question', 'debate', 'banter', 'wrap'];
async function freeRun(F) {
  const vl = freeVoice(F);
  const preset = freePresets().find((p) => p.id === F.preset) || freePresets()[0] || { label: '대화', role: '', tone: '', kinds: [] };
  const memes = freeMemes();
  const joke = !(F.settings && F.settings.joke === false);
  const memeBlock = '[밈 목록 — 드립에 쓸 후보]\n' + memes.map((m) => `${m.id}. ${m.m} — ${m.u}`).join('\n');
  const presetBlock = `[프리셋] ${preset.label}\n역할: ${preset.role}\n말투: ${preset.tone}\n종류: ${(preset.kinds || []).join(', ')}\n[직접 설정] ${F.setup || '(없음)'}\n[용어] ${(F.glossary || []).join(', ') || '(없음)'}`;
  const input = JSON.stringify({
    flow: F.flow || null,
    notes: { facts: F.notes.facts.map((x) => x.text), decisions: F.notes.decisions.map((x) => x.text), todos: F.notes.todos.map((x) => ({ id: x.id, text: x.text, done: !!x.done })) },
    recent_log: F.log.slice(-12).map((m) => `${m.name || '?'}: ${m.text}`),
    prev_titles: (F.suggestions || []).map((x) => x.title),
    joke,
    ...(vl.length ? { voice_lines: vl } : {}),
  });
  let o, usage;
  if (MOCK) {
    const last = F.log[F.log.length - 1];
    const q = last && /\?/.test(last.text);
    const phase = q ? 'question' : 'banter';
    const sug = last ? [{ kind: 'help', label: q ? '답' : '맞장구', title: '정리', text: '방금 말: ' + String(last.text).slice(0, 30), meme: 0 }, ...(joke ? [{ kind: 'joke', label: '드립', title: '드립', text: 'ㅋㅋ 그건 인정', meme: 1 }] : [])] : [];
    o = { flow: { situation: last ? String(last.text).slice(0, 20) : '', topic: 'T', mood: '가벼움', phase, people: last && last.name ? { [last.name]: '말 많음' } : {} }, suggestions: sug, notes: { facts: last && /는 사실/.test(last.text) ? [last.text] : [], decisions: [], todos: last && /해야/.test(last.text) ? [last.text] : [], todos_done: [] }, fixes: vl.filter((v) => v.text.includes('로자리오')).map((v) => ({ id: v.id, text: v.text.replace(/로자리오/g, '로자리'), conf: 0.9 })) };
    usage = mockUsage(FREE_SYSTEM + memeBlock + presetBlock + input, JSON.stringify(o));
  } else {
    const r = await callJSON('자유 모드', READ_MODEL, [{ text: FREE_SYSTEM }, { text: memeBlock, cache: true }, { text: presetBlock, cache: true }], input, 1400);
    o = r.o; usage = r.usage;
  }
  const strs = (a) => (Array.isArray(a) ? a : []).map((x) => String(typeof x === 'string' ? x : (x && x.text) || '').replace(/\s+/g, ' ').trim().slice(0, 200)).filter(Boolean).slice(0, 3);
  const n = o.notes || {}, f = o.flow || {};
  const people = {};
  if (f.people && typeof f.people === 'object') for (const [k, v] of Object.entries(f.people).slice(0, 4)) people[String(k).slice(0, 20)] = String(v || '').slice(0, 60);
  return {
    flow: { situation: String(f.situation || '').slice(0, 80), topic: String(f.topic || '').slice(0, 60), mood: String(f.mood || '').slice(0, 20), phase: PHASES.includes(f.phase) ? f.phase : 'banter', people },
    suggestions: (Array.isArray(o.suggestions) ? o.suggestions : []).map((x) => ({ kind: x && x.kind === 'joke' ? 'joke' : 'help', label: String((x && x.label) || '').slice(0, 8), title: String((x && x.title) || '').slice(0, 24), text: String((x && x.text) || '').slice(0, 240), meme: Number((x && x.meme) || 0) || 0 })).filter((x) => x.text).slice(0, 3),
    notes: { facts: strs(n.facts), decisions: strs(n.decisions), todos: strs(n.todos), todos_done: (Array.isArray(n.todos_done) ? n.todos_done : []).map(String) },
    fixes: normFixes(o.fixes), checked: vl.map((v) => v.id), usage,
  };
}

// ---------- KEY(앱 AI): ccfolia 채팅에서 PL에게 직접 답하는 캐릭터 ----------
// system: [{text, cache?}], user: 문자열. 글 한 덩어리(채팅에 그대로 보낼 말)를 돌려준다.
const KEY_MODEL = process.env.KEY_MODEL || WRITE_MODEL;
let KEY_THINK_OFF = process.env.KEY_THINKING !== 'on'; // 짧은 채팅 답에는 내부 추론이 필요 없고, 추론이 토큰 상한을 먼저 써 버리면 답이 잘리거나 비어서 끈다. 모델이 이 옵션을 거부하면 자동으로 옵션 없이 호출한다
async function keyCall(system, user, maxTokens) {
  if (KEY_THINK_OFF) {
    try { return await call(KEY_MODEL, system, user, maxTokens, undefined, { thinking: { type: 'disabled' } }); }
    catch (e) { if (/LLM 400/.test(e.message) && /thinking/i.test(e.message)) { KEY_THINK_OFF = false; console.error('KEY: 이 모델이 추론 끄기 옵션을 받지 않아 옵션 없이 호출합니다'); } else throw e; }
  }
  return call(KEY_MODEL, system, user, maxTokens);
}
async function keyRun({ system, user, maxTokens, rewrite }) {
  if (MOCK) {
    if (rewrite) { const t = `[목업 변환] ${String(user).replace(/<\/?변환대상>\n?/g, '').trim()}`; return { text: t, stop: 'end_turn', usage: mockUsage(system.map((b) => b.text).join('') + user, t) }; }
    const lines = String(user).split('\n').filter((l) => /^[^\[].*: /.test(l) && !/\(너\): /.test(l));
    const last = lines.length ? lines[lines.length - 1].replace(/^.*?: /, '') : '';
    const text = /^\s*\(?(ㅋ|ㅎ)+/.test(last) ? '(무응답)' : `[목업 KEY] ${String(last).slice(0, 30)} …라고요? 내가 알아볼게요~`;
    return { text, stop: 'end_turn', usage: mockUsage(system.map((b) => b.text).join('') + user, text) };
  }
  const r = await keyCall(system, user, maxTokens || 1500);
  return { text: r.text, stop: r.stop, usage: r.usage };
}
async function keyCompact(prev, lines) {
  const sys = [{ text: '너는 채팅 기록 요약기다. 이전 요약과 새 대화 줄을 합쳐, 앱 AI(KEY)가 앞으로 대화를 이어 가는 데 필요한 것만 6줄 이내로 요약한다. 참가자들이 KEY에게 물은 것, KEY가 한 약속·답, 참가자의 의심과 행동 방침을 남기고 잡담은 버린다. 게임·시나리오·GM·PL 같은 말은 쓰지 않는다. 요약문만 쓴다.' }];
  const user = `[이전 요약]\n${prev || '(없음)'}\n[새 대화]\n${lines.join('\n')}`;
  if (MOCK) { const t = ((prev ? prev + '\n' : '') + lines.slice(-3).join(' / ')).slice(-600); return { text: t, usage: mockUsage(user, t) }; }
  const r = await call(READ_MODEL, sys, user, 500);
  return { text: r.text.trim(), usage: r.usage };
}

module.exports = { scenarioText, expandBody, lazyOn, call, post, checkKey, keyMask, KEY_CLEANED, keyRun, keyCompact, twistOK, resolveQuestions, passageIndex, retrieve, freeRun, freePresets, freeMemes, flowBatch, read, write, compact, detectGM, assist, handoutBody, draftHandouts, analyzeSpeaker, structureScenario, structurePlan, mergeStruct, MOCK, READ_MODEL, WRITE_MODEL };
