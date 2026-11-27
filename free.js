// 자유 모드: 시나리오 없이 대화를 곁에서 듣고 흐름 기록·제안·기억·음성 교정을 해 주는 별도 세션 (GM 세션과 로그·기억을 섞지 않는다)
const fs = require('fs');
const path = require('path');
const T = require('./voice-bot/text');

const emptyFlow = () => ({ situation: '', topic: '', mood: '', phase: 'banter', people: {} });
const TRIVIAL = /^[ㅋㅎㅇㅠㅜㅏㅓ.!?~…\s]+$|^(네|응|어|아|오|와|음|그래|오케이|ㅇㅋ|맞아|인정|ok)[.!?~\s]*$/i;
const trivial = (t) => { const n = String(t).replace(/[\s.,!?~…]/g, ''); return n.length <= 2 || TRIVIAL.test(String(t).trim()); };

function create({ dir, L, broadcast, applyFixes, markChecked }) {
  const FILE = path.join(dir, 'free.json');
  const uid = () => Math.random().toString(36).slice(2, 8);
  const empty = () => ({ setup: '', preset: 'chat', glossary: [], flow: emptyFlow(), log: [], notes: { facts: [], decisions: [], todos: [] }, suggestions: [], settings: { auto: true, voiceFix: true, joke: true }, usage: { n: 0, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, ms: 0 } });
  const F = empty();
  try { const d = JSON.parse(fs.readFileSync(FILE, 'utf8')); for (const k of Object.keys(F)) if (d[k] != null) F[k] = d[k]; } catch { /* 저장본 없음 */ }
  F.settings = { auto: true, voiceFix: true, joke: true, ...F.settings };
  F.flow = { ...emptyFlow(), ...(F.flow || {}) };
  F.busy = false;

  let saveTimer;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try { fs.mkdirSync(dir, { recursive: true }); const { busy, ...rest } = F; fs.writeFileSync(FILE, JSON.stringify({ ...rest, log: F.log.slice(-400) })); } catch (e) { console.error('자유 모드 저장 실패:', e.message); }
    }, 300);
  };
  const presets = () => L.freePresets().map((p) => ({ id: p.id, label: p.label }));
  const view = () => ({ ...F, presets: presets(), presetLabel: (presets().find((p) => p.id === F.preset) || {}).label || '' });
  const push = () => { broadcast('fstate', view()); save(); };

  // ----- 호출 시점 조절: 짧은 추임새는 세지 않고, 의미 있는 줄이 쌓이거나 질문이 나왔을 때, 말이 잠깐 끊겼을 때만 부른다 -----
  let timer = null, lull = null, again = false, pending = 0, lastQ = false;
  function addMessage(name, text, extra) {
    let t = String(text || '').trim();
    if (extra && extra.voice) t = T.clean(t, {}); // 음성 인식 환각(자막 문구·시간 표기·반복)은 로그에 넣지 않는다
    if (!t) return false;
    F.log.push({ speaker: 'PL', name: String(name || '').slice(0, 20), text: t.slice(0, 1000), at: Date.now(), ...(extra || {}) });
    if (F.log.length > 600) F.log.splice(0, F.log.length - 600);
    if (!trivial(t)) { pending++; lastQ = /\?|(까|냐|니)[.!]?\s*$/.test(t); }
    push();
    if (F.settings.auto) { clearTimeout(timer); timer = setTimeout(evalRun, 1800); clearTimeout(lull); lull = setTimeout(() => { if (pending >= 1) run(); }, 9000); }
    return true;
  }
  const evalRun = () => { if (pending >= 3 || (pending >= 1 && lastQ)) run(); };

  async function run() {
    clearTimeout(timer); clearTimeout(lull);
    if (F.busy) { again = true; return; }
    if (!F.log.length) return;
    pending = 0; lastQ = false;
    F.busy = true; broadcast('fstate', view());
    try {
      const r = await L.freeRun(F);
      const u = F.usage; u.n++; u.input += r.usage.input; u.cacheRead += r.usage.cacheRead; u.cacheWrite += r.usage.cacheWrite; u.output += r.usage.output; u.ms += r.usage.ms || 0;
      applyFixes(r.fixes, 'free', F, 'ffix'); markChecked(r.checked, F);
      F.suggestions = r.suggestions;
      F.flow = { ...r.flow, people: Object.fromEntries(Object.entries({ ...(F.flow.people || {}), ...r.flow.people }).slice(-6)), at: Date.now() };
      const N = F.notes, has = (a, t) => a.some((x) => x.text === t);
      for (const k of ['facts', 'decisions', 'todos']) for (const t of r.notes[k]) if (!has(N[k], t)) N[k].push({ id: uid(), text: t, ...(k === 'todos' ? { done: false } : {}) });
      for (const id of r.notes.todos_done) { const x = N.todos.find((q) => q.id === id); if (x) x.done = true; }
      for (const k of ['facts', 'decisions']) if (N[k].length > 60) N[k].splice(0, N[k].length - 60);
      if (N.todos.length > 60) N.todos = N.todos.filter((x) => !x.done).concat(N.todos.filter((x) => x.done).slice(-10)).slice(-60);
    } catch (e) { console.error('자유 모드 실패:', e.message); broadcast('ferror', { error: e.message }); }
    F.busy = false; push();
    if (again) { again = false; if (pending >= 1) setTimeout(evalRun, 300); }
  }

  const rd = (req) => new Promise((ok) => { let b = ''; req.on('data', (c) => (b += c)); req.on('end', () => { try { ok(JSON.parse(b || '{}')); } catch { ok({}); } }); });
  const json = (res, code, o) => { res.writeHead(code, { 'content-type': 'application/json' }); res.end(JSON.stringify(o)); };
  const routes = {
    'GET /api/free/state': async (req, res) => json(res, 200, view()),
    'POST /api/free/setup': async (req, res) => { const b = await rd(req); F.setup = String(b.setup || '').slice(0, 6000); push(); json(res, 200, { ok: true }); },
    'POST /api/free/preset': async (req, res) => { const b = await rd(req); if (!presets().some((p) => p.id === b.preset)) return json(res, 400, { error: 'preset' }); F.preset = b.preset; push(); json(res, 200, { ok: true }); },
    'POST /api/free/glossary': async (req, res) => { // 쉼표·줄바꿈으로 나눈 용어 목록(위스퍼 힌트·음성 교정 기준)
      const b = await rd(req); const seen = new Set();
      F.glossary = String(b.text || '').split(/[,\n、]/).map((x) => x.trim().slice(0, 20)).filter((x) => x && !seen.has(x) && seen.add(x)).slice(0, 150);
      push(); json(res, 200, { ok: true, n: F.glossary.length });
    },
    'POST /api/free/flow': async (req, res) => { const b = await rd(req); if (b.reset) F.flow = emptyFlow(); else if (b.situation != null) F.flow.situation = String(b.situation).slice(0, 80); push(); json(res, 200, { ok: true }); },
    'POST /api/free/message': async (req, res) => { const b = await rd(req); if (!addMessage(b.name, b.text)) return json(res, 400, { error: 'empty' }); json(res, 200, { ok: true }); },
    'POST /api/free/run': async (req, res) => { json(res, 200, { ok: true }); run(); },
    'POST /api/free/settings': async (req, res) => { const b = await rd(req); for (const k of ['auto', 'voiceFix', 'joke']) if (b[k] != null) F.settings[k] = !!b[k]; push(); json(res, 200, { ok: true }); },
    'POST /api/free/note': async (req, res) => { // 기억 항목 삭제 / 할 일 체크
      const b = await rd(req); const a = F.notes[b.kind]; if (!a) return json(res, 400, { error: 'kind' });
      const i = a.findIndex((x) => x.id === b.id); if (i < 0) return json(res, 404, { error: 'none' });
      if (b.toggle && b.kind === 'todos') a[i].done = !a[i].done; else a.splice(i, 1);
      push(); json(res, 200, { ok: true });
    },
    'POST /api/free/unfix': async (req, res) => {
      const b = await rd(req); const m = F.log.find((x) => x.id === String(b.id || ''));
      if (!m || !m.fixed) return json(res, 404, { error: '고친 줄이 아니에요' });
      m.text = m.raw; delete m.fixed; delete m.raw; m.noFix = true; push(); json(res, 200, { ok: true });
    },
    'POST /api/free/reset': async (req, res) => { const keep = { setup: F.setup, preset: F.preset, glossary: F.glossary, settings: F.settings }; Object.assign(F, empty(), keep); F.busy = false; pending = 0; clearTimeout(timer); clearTimeout(lull); push(); json(res, 200, { ok: true }); },
  };
  return { F, routes, addMessage };
}
module.exports = { create };
