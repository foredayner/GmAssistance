const HDX = require('./handout');
// 시나리오 검수: 정규화, 근거 문장 원문 대조(환각 방지), 누락·모순 점검. 순수 함수라 테스트하기 쉽다.
const loose = (s) => String(s).replace(/[\s"'“”‘’.,。·\-]/g, '');

// 핸드아웃(PL에게 건넬 문서): 모양을 정리하고 id를 겹치지 않게 만든다
function normHandouts(list) {
  const strs = (x) => (Array.isArray(x) ? x : []).map((v) => String((v && v.text) || v || '').trim()).filter(Boolean).slice(0, 8);
  const used = new Set(), out = [];
  (Array.isArray(list) ? list : []).forEach((h, i) => {
    if (!h || typeof h !== 'object' || !(h.title || h.body)) return;
    let id = String(h.id || '').trim().slice(0, 24) || `h${i + 1}`;
    while (used.has(id)) id += '_';
    used.add(id);
    out.push({
      id, title: String(h.title || '핸드아웃').trim().slice(0, 60), kind: String(h.kind || '기타').trim().slice(0, 10) || '기타',
      scene: String(h.scene || '').trim(), when: String(h.when || '').trim().slice(0, 200), body: String(h.body || '').slice(0, 4000),
      gives: strs(h.gives), hides: strs(h.hides), src: String(h.src || ''), ...(h.draft ? { draft: true } : {}),
      ...(h.meta && Object.keys(HDX.cleanMeta(h.meta)).length ? { meta: HDX.cleanMeta(h.meta) } : {}), ...(HDX.cleanWear(h.wear) !== undefined ? { wear: HDX.cleanWear(h.wear) } : {}),
    });
  });
  return out;
}

function normalize(sc) {
  sc.facts = Array.isArray(sc.facts) ? sc.facts : [];
  sc.secrets = Array.isArray(sc.secrets) ? sc.secrets : [];
  sc.npcs = Array.isArray(sc.npcs) ? sc.npcs : [];
  sc.questions = Array.isArray(sc.questions) ? sc.questions : [];
  sc.scenes = Array.isArray(sc.scenes) ? sc.scenes : [];
  sc.handouts = normHandouts(sc.handouts);
  sc.scenes.forEach((s, i) => {
    s.id = s.id || `s${i + 1}`;
    s.clues = Array.isArray(s.clues) ? s.clues : [];
    s.exits = Array.isArray(s.exits) ? s.exits : [];
    s.red_herrings = Array.isArray(s.red_herrings) ? s.red_herrings : [];
  });
  if (!sc.current_scene && sc.scenes.length) sc.current_scene = sc.scenes[0].id;
  return sc;
}

function walk(node, fn) {
  if (Array.isArray(node)) node.forEach((x) => walk(x, fn));
  else if (node && typeof node === 'object') {
    fn(node);
    Object.values(node).forEach((v) => { if (v && typeof v === 'object') walk(v, fn); });
  }
}
const label = (n) => n.name || n.text || n.condition || n.id || '';

// src(근거 구절)가 원문에 실제로 있는지 대조해 src_ok 를 표시한다.
function verifyQuotes(sc, raw) {
  const issues = [];
  const R = loose(raw || '');
  walk(sc, (n) => {
    if (!('src' in n)) return;
    const q = typeof n.src === 'string' ? n.src.trim() : '';
    if (!q) { n.src_ok = null; return; }
    n.src_ok = R.includes(loose(q));
    if (!n.src_ok) issues.push({ severity: 'high', text: `근거 문장이 원문에 없습니다 — ${label(n)}: “${q.slice(0, 40)}”` });
  });
  return issues;
}

function lint(sc) {
  const issues = [];
  const add = (severity, text) => issues.push({ severity, text });
  const ids = new Set();
  sc.scenes.forEach((s) => {
    if (ids.has(s.id)) add('high', `씬 id가 중복됩니다: ${s.id}`);
    ids.add(s.id);
  });
  if (!ids.has(sc.current_scene)) add('high', `시작 씬(${sc.current_scene})이 씬 목록에 없습니다`);
  if (!sc.goal) add('low', '시나리오 목표(goal)가 비어 있습니다');
  sc.scenes.forEach((s) => {
    const n = s.name || s.id;
    if (!s.description) add('high', `씬 "${n}": 설명이 없습니다`);
    if (!s.default_response) add('low', `씬 "${n}": 기본 응답이 없어 AI가 즉흥으로 정하게 됩니다`);
    s.exits.forEach((e) => { if (!ids.has(e.to)) add('high', `씬 "${n}": 이동 대상 "${e.to}"가 존재하지 않습니다`); });
    s.clues.forEach((c) => { if (typeof c === 'object' && !c.how) add('low', `씬 "${n}": 단서 "${c.text}"의 획득 방법이 없습니다`); });
  });
  sc.secrets.forEach((x) => { if (!x.reveal_when) add('high', `비밀 "${(x.text || '').slice(0, 20)}…": 공개 조건이 없습니다 (스포일러 위험)`); });
  sc.npcs.forEach((p) => { if (!p.voice) add('low', `NPC "${p.name}": 말투(voice)가 없어 대사 톤이 흔들릴 수 있습니다`); });
  const open = sc.questions.filter((q) => !q.answer).length;
  if (open) add('low', `답하지 않은 확인 질문이 ${open}개 있습니다`);
  return issues;
}

// raw 가 있으면 근거 대조까지, 없으면 점검만
function review(sc, raw) {
  const issues = [];
  if (raw && raw.trim()) issues.push(...verifyQuotes(sc, raw));
  issues.push(...lint(sc));
  return issues;
}

module.exports = { normalize, verifyQuotes, lint, review };
