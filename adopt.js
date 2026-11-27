// 칸별 채택 기록: "선택지를 보여 줬을 때 GM이 어느 칸을 실제로 썼나"를 쌓아 두고, 적합도의 '채택률' 계수와 재생 보고서의 신뢰도 점검에 쓴다.
// 추정은 경험적 베이즈(베타-이항 수축): 전체 칸 평균 → 칸 전체 비율 → (상황 유형 × 칸) 비율 순으로 사전분포를 이어 받고,
// 오래된 기록은 호출마다 gamma를 곱해 비중을 줄인다. 저장 위치: <DATA_DIR>/adoption.json (업데이트해도 지워지지 않는다).
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const SLOTS = ['safe', 'advance', 'hint', 'twist'];
const MAX_EVENTS = 3000;
const DEF = { power: 0.2, gamma: 0.98, kGlobal: 8, kSit: 6, minEvents: 8 };
const uid = () => crypto.randomBytes(4).toString('hex');

// Wilson 구간 (소표본 비율의 신뢰구간)
function wilson(k, n, z) {
  if (!n) return [0, 1];
  z = z || 1.96;
  const p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), m = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n));
  return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)];
}

function create(dir, getCfg) {
  const FILE = path.join(dir, 'adoption.json');
  let book = null;
  const conf = () => ({ ...DEF, ...((getCfg && getCfg()) || {}) });
  function load() {
    if (book) return book;
    try { book = JSON.parse(fs.readFileSync(FILE, 'utf8')); } catch (e) { book = null; }
    if (!book || !Array.isArray(book.events)) book = { app: 'gm-assistant', type: 'adoption', version: 1, events: [] };
    return book;
  }
  function save() {
    try { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(FILE + '.tmp', JSON.stringify(book)); fs.renameSync(FILE + '.tmp', FILE); }
    catch (e) { console.error('채택 기록 저장 실패:', e.message); }
  }
  // ev: {sit, offered:[slot...], adopted:slot|'', src, from, key?}
  function record(ev) {
    const offered = (ev.offered || []).filter((k) => SLOTS.includes(k));
    if (!offered.length) return null;
    const b = load();
    const e = { id: uid(), at: Date.now(), sit: String(ev.sit || 'etc'), offered: [...new Set(offered)], adopted: SLOTS.includes(ev.adopted) ? ev.adopted : '', src: ev.src === 'replay' ? 'replay' : 'live', from: String(ev.from || 'live'), key: ev.key ? String(ev.key) : '' };
    if (Array.isArray(ev.detail) && ev.detail.length) e.detail = ev.detail.slice(0, 6).map((d) => ({ slot: d.slot, f: (d.f || []).slice(0, 6), a: (d.a || []).slice(0, 6).map((x) => [String(x[0]).slice(0, 30), Math.round(Number(x[1]) || 0)]) })); // 선택지별 특징·PL 호감도(나중에 효과표를 학습할 때 쓴다)
    if (e.key) { const i = b.events.findIndex((x) => x.key === e.key); if (i >= 0) b.events.splice(i, 1); } // 같은 장면을 다시 재생하면 새 결과로 바꾼다
    b.events.push(e);
    if (b.events.length > MAX_EVENTS) b.events.splice(0, b.events.length - MAX_EVENTS);
    save();
    return e.id;
  }
  function remove(id) { const b = load(), n = b.events.length; b.events = b.events.filter((x) => x.id !== id); if (b.events.length !== n) save(); return b.events.length !== n; }
  function clear() { load().events = []; save(); }

  // 상황 유형(sit)에서 칸별 채택률 추정. exclude: 이 출처의 기록은 뺀다(같은 로그를 재생하며 정답을 미리 보는 것을 막는다)
  function estimate(sit, exclude) {
    const C = conf();
    const ev = load().events.filter((x) => !exclude || x.from !== exclude);
    const n = ev.length;
    const tot = { off: 0, ad: 0 }, G = {}, S = {};
    SLOTS.forEach((k) => { G[k] = { off: 0, ad: 0 }; S[k] = { off: 0, ad: 0 }; });
    ev.forEach((x, i) => {
      const w = Math.pow(C.gamma, n - 1 - i); // 최근일수록 1에 가깝다
      x.offered.forEach((k) => { G[k].off += w; tot.off += w; if (x.sit === sit) S[k].off += w; });
      if (x.adopted && x.offered.includes(x.adopted)) { G[x.adopted].ad += w; tot.ad += w; if (x.sit === sit) S[x.adopted].ad += w; }
    });
    const m0 = tot.off > 0 ? tot.ad / tot.off : 0.15; // 모든 칸의 평균 채택률
    const rate = {};
    SLOTS.forEach((k) => {
      const g = (G[k].ad + C.kGlobal * m0) / (G[k].off + C.kGlobal); // 칸 전체 비율 (평균으로 수축)
      const s = (S[k].ad + C.kSit * g) / (S[k].off + C.kSit); // 이 상황의 칸 비율 (칸 전체 비율로 수축)
      rate[k] = { p: s, global: g, offered: Math.round(S[k].off * 10) / 10, adopted: Math.round(S[k].ad * 10) / 10, gOffered: Math.round(G[k].off * 10) / 10 };
    });
    return { sit, n, mean: m0, rate, ok: n >= C.minEvents, power: C.power };
  }
  const events = () => load().events.slice();
  return { record, remove, clear, estimate, events, SLOTS };
}

module.exports = { create, wilson, SLOTS };
