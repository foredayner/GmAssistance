// 핸드아웃: 시나리오 안의 것(scenario.handouts)과 AI·GM이 즉흥으로 만든 것(state.hand.improv)을 한곳에서 다룬다.
// state.hand = { given: {id: 시각}, improv: [항목], lastOfferAt: 로그 줄 수, seq }
const FIT = require('./fit');

const cfg = () => ({ improv: true, cooldown: 6, ...(FIT.cfg().handout || {}) });
const clip = (s, n) => String(s == null ? '' : s).slice(0, n);
const arr = (x) => (Array.isArray(x) ? x : []);
const KINDS = ['편지', '일기', '메모', '기사', '전단', '문자', '지도', '사진', '공문서', '계약서', '초대장', '영수증', '양피지', '의료기록', '명함', '스크랩', '전보', '위키', '기타'];
const META_KEYS = ['date', 'to', 'from', 'paper', 'sub', 'byline', 'caption', 'contact', 'name', 'time', 'weather', 'org', 'no', 'place', 'shop', 'total', 'doctor', 'notice', 'infobox', 'category'];
// 이미지 틀에 들어가는 칸(날짜·받는 사람 등)과 낡음(0~3)을 걸러 낸다
function cleanMeta(o) { // infobox만 여러 줄(줄마다 "항목: 값")을 허용한다
  const out = {}; if (o && typeof o === 'object') META_KEYS.forEach((k) => { const v = k === 'infobox' ? String(o[k] == null ? '' : o[k]).split('\n').map((x) => clip(x, 80).replace(/\s+/g, ' ').trim()).filter(Boolean).slice(0, 14).join('\n') : clip(o[k], k === 'notice' ? 160 : 80).replace(/\s+/g, ' ').trim(); if (v) out[k] = v; }); return out;
}
const cleanWear = (w) => (w === null || w === '' || w === undefined || isNaN(+w) ? undefined : Math.max(0, Math.min(3, Math.round(+w))));
const BUSY = new Set(); // 본문을 쓰는 중인 id (저장하지 않음)
const ERR = new Map();  // id → 마지막 실패 이유 (저장하지 않음)

function fresh() { return { given: {}, facts: {}, improv: [], lastOfferAt: 0, seq: 0 }; }
function ensure(state) {
  if (!state.hand || typeof state.hand !== 'object') state.hand = fresh();
  const h = state.hand;
  if (!h.given || typeof h.given !== 'object') h.given = {};
  if (!h.facts || typeof h.facts !== 'object') h.facts = {}; // id → 본문을 쓰다 새로 생긴 설정(줄 때 장부에 남긴다)
  if (!Array.isArray(h.improv)) h.improv = [];
  h.lastOfferAt = Number(h.lastOfferAt) || 0; h.seq = Number(h.seq) || 0;
  return h;
}
const scnList = (state) => arr(state.scenario && state.scenario.handouts);
function find(state, id) {
  const a = scnList(state).find((h) => h.id === id); if (a) return { h: a, origin: 'scn' };
  const b = ensure(state).improv.find((h) => h.id === id); if (b) return { h: b, origin: b.origin || 'ai' };
  return null;
}
function status(h) { return BUSY.has(h.id) ? 'wait' : ERR.has(h.id) ? 'error' : h.body ? 'ready' : 'empty'; }
function item(state, h, origin) {
  const H = ensure(state);
  return {
    id: h.id, title: h.title, kind: h.kind || '기타', body: h.body || '', origin, scene: h.scene || '', when: h.when || '', brief: h.brief || '',
    meta: h.meta || {}, wear: h.wear == null ? null : h.wear, gives: arr(h.gives), new_facts: arr(H.facts[h.id]), draft: !!h.draft, given: !!H.given[h.id], givenAt: H.given[h.id] || 0, status: status(h), err: ERR.get(h.id) || '',
  };
}
function view(state) {
  const H = ensure(state);
  return [...scnList(state).map((h) => item(state, h, 'scn')), ...H.improv.map((h) => item(state, h, h.origin || 'ai'))];
}

// 즉흥 핸드아웃을 새로 만든다 (본문은 서버가 따로 쓴다)
function addImprov(state, o) {
  const H = ensure(state);
  H.seq += 1;
  const it = { id: 'i' + H.seq, title: clip(o.title, 60) || '핸드아웃', kind: clip(o.kind, 10) || '기타', brief: clip(o.brief, 300), body: '', origin: o.origin === 'gm' ? 'gm' : 'ai', at: Date.now(), scene: state.scenario && state.scenario.current_scene || '' };
  H.improv.push(it);
  // 정리: 안 준 AI 제안은 최근 6개만 남긴다 (GM이 요청했거나 이미 준 것은 유지)
  const stale = H.improv.filter((x) => x.origin === 'ai' && !H.given[x.id]);
  stale.slice(0, Math.max(0, stale.length - 6)).forEach((x) => { H.improv.splice(H.improv.indexOf(x), 1); });
  return it;
}

function policy(state) {
  const C = cfg(), H = ensure(state);
  const gap = (state.log || []).length - H.lastOfferAt;
  return { improv: C.improv !== false && (!H.lastOfferAt || gap >= (Number(C.cooldown) || 0)) };
}

// 선택지 후보의 handout 필드를 검증·정리한다. 한 세트에 하나만, 이미 준 것·규칙에 안 맞는 것은 뗀다.
function attach(state, options) {
  const need = []; let used = false;
  arr(options).forEach((o) => {
    const hd = o.handout; delete o.handout;
    if (!hd || used) return;
    if (hd.id) {
      const f = find(state, hd.id);
      if (!f || f.origin !== 'scn' || ensure(state).given[hd.id]) return;
      o.handout = { id: f.h.id, title: f.h.title, kind: f.h.kind, origin: 'scn' }; used = true;
      if (!f.h.body) need.push(f.h.id);
    } else if (hd.new && policy(state).improv) {
      const it = addImprov(state, { title: hd.title, kind: hd.kind, brief: hd.brief, origin: 'ai' });
      ensure(state).lastOfferAt = (state.log || []).length;
      o.handout = { id: it.id, title: it.title, kind: it.kind, origin: 'ai' }; used = true; need.push(it.id);
    }
  });
  return need;
}

// 줬다고 표시: 장부에 남길 문장들을 돌려준다
function give(state, id) {
  const f = find(state, id); if (!f) return null;
  const H = ensure(state); H.given[id] = Date.now();
  const gist = String(f.h.body || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const texts = [`PL에게 핸드아웃〈${f.h.title}〉(${f.h.kind || '문서'})을 보여 줌${gist ? ': ' + gist + (f.h.body.length > 60 ? '…' : '') : ''}`];
  arr(f.h.gives).forEach((g) => texts.push(g));
  arr(H.facts[id]).forEach((g) => texts.push(g));
  return { texts, origin: f.origin };
}

// 즉흥 핸드아웃을 시나리오의 정식 핸드아웃으로 옮긴다
function toScenario(state, id) {
  const H = ensure(state), i = H.improv.findIndex((x) => x.id === id); if (i < 0) return null;
  const it = H.improv[i], sc = state.scenario; sc.handouts = scnList(state);
  let nid = 'h' + (sc.handouts.length + 1); while (sc.handouts.some((h) => h.id === nid)) nid += '_';
  sc.handouts.push({ id: nid, title: it.title, kind: it.kind, scene: it.scene || '', when: '', body: it.body || '', ...(it.meta ? { meta: it.meta } : {}), ...(it.wear != null ? { wear: it.wear } : {}), gives: arr(H.facts[id]), hides: [], src: 'gm' });
  H.improv.splice(i, 1);
  if (H.facts[id]) { H.facts[nid] = H.facts[id]; delete H.facts[id]; }
  if (H.given[id]) { H.given[nid] = H.given[id]; delete H.given[id]; }
  return nid;
}

// 목업 모드: 시험용으로 현재 씬의 안 준 핸드아웃 하나를 고른다
function mockPick(state) {
  const sc = state.scenario, H = ensure(state);
  const h = scnList(state).find((x) => !H.given[x.id] && (!x.scene || x.scene === sc.current_scene));
  return h ? h.id : null;
}

module.exports = { KINDS, META_KEYS, cleanMeta, cleanWear, cfg, fresh, ensure, find, view, item, status, addImprov, policy, attach, give, toScenario, mockPick, BUSY, ERR };
