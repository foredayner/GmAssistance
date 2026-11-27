// PL 성향 기준표(criteria.json) 로더 + 점수 계산. AI는 기준 id만 보고하고, 점수는 여기서 계산한다.
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, 'criteria.json');

let cache = null, mtime = 0;
function get() {
  try {
    const m = fs.statSync(FILE).mtimeMs;
    if (!cache || m !== mtime) {
      const raw = JSON.parse(fs.readFileSync(FILE, 'utf8'));
      const byId = {};
      for (const [axis, def] of Object.entries(raw.axes || {})) {
        ['neg', 'pos'].forEach((side) => (def[side] || []).forEach((c) => {
          byId[c.id] = { id: c.id, axis, side: side === 'neg' ? -1 : 1, w: Math.max(1, Math.min(3, Number(c.w) || 1)), text: c.text };
        }));
      }
      cache = { ...raw, byId };
      mtime = m;
    }
  } catch (e) {
    if (!cache) throw new Error('criteria.json을 읽을 수 없어요: ' + e.message);
    console.error('criteria.json 오류, 이전 내용을 계속 사용:', e.message);
  }
  return cache;
}

const strength = (c, opp) => Math.min(3, c.w + (opp ? 1 : 0));
function rate(n) {
  const L = get().learning || [];
  for (const r of L) if (n <= r.upTo) return r.rate;
  return 1;
}

// AI에게 줄 기준 설명 블록 (축 이름은 profiles의 PL_AXES에서)
function promptBlock(axes) {
  const C = get();
  const lines = ['[성향 기준] 아래 id 중에서만 고른다. 괄호는 강도.'];
  for (const a of axes) {
    const def = C.axes[a.key]; if (!def) continue;
    lines.push(`${a.neg}(-) ↔ ${a.pos}(+): ${def.desc}`);
    lines.push(`  ${a.neg}: ` + def.neg.map((c) => `${c.id} ${c.text}(${c.w})`).join(' / '));
    lines.push(`  ${a.pos}: ` + def.pos.map((c) => `${c.id} ${c.text}(${c.w})`).join(' / '));
  }
  lines.push('[규칙]', ...(C.rules || []).map((r, i) => `${i + 1}. ${r}`));
  return lines.join('\n');
}

// 신호 목록 정리: 존재하는 id만, 같은 (줄 키, 축)에서는 가장 강한 것 하나만
function cleanHits(hits, keyOf) {
  const C = get(), best = new Map();
  (hits || []).forEach((h) => {
    const c = C.byId[String(h && h.id || '').trim()];
    if (!c) return;
    const opp = h.opp === true || h.o === true || h.o === 1;
    const s = strength(c, opp);
    const k = keyOf(h) + '|' + c.axis;
    const cur = best.get(k);
    if (!cur || s > cur.s) best.set(k, { ...h, c, s, opp });
  });
  return [...best.values()];
}

const emptyCounts = (axes) => Object.fromEntries(axes.map((a) => [a.key, { neg: 0, pos: 0 }]));
const nOf = (counts, key) => ((counts && counts[key]) ? (counts[key].neg || 0) + (counts[key].pos || 0) : 0);
const confN = (axis) => { const C = get(); return (C.confidenceNByAxis && C.confidenceNByAxis[axis]) || C.confidenceN || 15; };
const confOf = (n, axis) => Math.max(0, Math.min(1, n / confN(axis)));

// ---- 칼만 필터: 축마다 값 x(−100~+100)와 불확실도 P를 같이 추적한다 ----
// 신호가 오면 K = P/(P+R)만큼 신호 방향(±100)으로 이동하고 P가 줄어든다. 신호가 강할수록(s) R이 작아진다. 매 갱신마다 P가 q만큼 커져 성향 변화를 따라간다.
// 저장된 P가 없으면(옛 저장·로그 분석 결과) 근거 횟수로 추정한다.
const KF_DEF = { p0: 2500, r: 90000, q: 10, pow: 0.5 };
const kf = () => ({ ...KF_DEF, ...((get().kalman) || {}) });
function varOf(profile, key) {
  const K = kf(), v = profile.vars && profile.vars[key];
  if (Number.isFinite(v) && v > 0) return Math.min(v, K.p0);
  const n = nOf(profile.counts, key);
  return 1 / (1 / K.p0 + n / (K.r / 4)); // 신호 강도 s=2 정도를 가정한 추정
}
// 이 축을 얼마나 믿을 수 있나(0~1). 적합도에서 호감도에 곱한다. 잠긴 축(GM이 직접 정한 값)은 1
function trust(profile, key) {
  if (profile.locks && profile.locks[key]) return 1;
  const K = kf();
  return Math.pow(Math.max(0, 1 - varOf(profile, key) / K.p0), K.pow);
}

// 진행 중 갱신: 칼만 이득만큼 이동 (잠긴 축은 건드리지 않음)
function applyLive(profile, hits, keyOf, clamp) {
  profile.counts = profile.counts || {};
  const used = [];
  cleanHits(hits, keyOf).forEach((h) => {
    const key = h.c.axis;
    if (profile.locks && profile.locks[key]) return;
    if (!(key in profile.axes)) return;
    const cnt = profile.counts[key] || (profile.counts[key] = { neg: 0, pos: 0 });
    const K = kf();
    profile.vars = profile.vars || {};
    const P = Math.min(K.p0, varOf(profile, key) + K.q);
    const R = K.r / (h.s * h.s);
    const gain = P / (P + R);
    const x = profile.axes[key] || 0, d = gain * (h.c.side * 100 - x);
    const step = Math.abs(d) < 0.3 ? 0 : Math.sign(d) * Math.max(1, Math.round(Math.abs(d))); // 정수 축이라 작은 이동은 최소 1칸
    profile.axes[key] = clamp(x + step);
    profile.vars[key] = Math.round((1 - gain) * P);
    cnt[h.c.side < 0 ? 'neg' : 'pos']++;
    used.push(h);
  });
  return used;
}

// 로그 분석: 모든 신호를 모아 비율로 계산 (적게 모인 축은 평활화로 0 근처에 머무름)
function scoreHits(hits, axes, clamp) {
  const C0 = get(), kOf = (key) => (C0.smoothingByAxis && C0.smoothingByAxis[key] != null ? C0.smoothingByAxis[key] : (C0.smoothing ?? 6));
  const counts = emptyCounts(axes), sum = {};
  axes.forEach((a) => { sum[a.key] = { neg: 0, pos: 0 }; });
  const used = cleanHits(hits, (h) => String(h.n));
  used.forEach((h) => {
    const a = h.c.axis; if (!sum[a]) return;
    const side = h.c.side < 0 ? 'neg' : 'pos';
    sum[a][side] += h.s; counts[a][side]++;
  });
  const out = {}, confidence = {};
  axes.forEach((a) => {
    const { neg, pos } = sum[a.key];
    out[a.key] = clamp((100 * (pos - neg)) / (pos + neg + kOf(a.key)));
    confidence[a.key] = confOf(counts[a.key].neg + counts[a.key].pos, a.key);
  });
  return { axes: out, confidence, counts, used };
}

module.exports = { get, strength, rate, kf, varOf, trust, promptBlock, cleanHits, applyLive, scoreHits, emptyCounts, nOf, confOf, confN };
