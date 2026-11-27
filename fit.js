// 선택지 적합도 계산: AI는 base(시나리오 적합도)와 features(특징 태그)만 내고, 나머지는 서버가 계산한다.
// 최종 적합도 = base × 반복 × PL 성향 × 혼돈도 × GM 성향. 설정은 options.json.
const fs = require('fs');
const path = require('path');
const P = require('./profiles');
const C = require('./criteria');
const FILE = path.join(__dirname, 'options.json');

let cache = null, mtime = 0;
function cfg() {
  try {
    const m = fs.statSync(FILE).mtimeMs;
    if (!cache || m !== mtime) { cache = JSON.parse(fs.readFileSync(FILE, 'utf8')); mtime = m; }
  } catch (e) {
    if (!cache) throw new Error('options.json을 읽을 수 없어요: ' + e.message);
    console.error('options.json 오류, 이전 내용을 계속 사용:', e.message);
  }
  return cache;
}

const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n));
const r2 = (n) => Math.round(n * 100) / 100;

// AI 프롬프트용 특징 목록
function featureBlock() {
  return Object.entries(cfg().features).map(([id, f]) => `${id}: ${f.label}`).join('\n');
}

function cleanFeatures(arr) {
  const F = cfg().features;
  return [...new Set((Array.isArray(arr) ? arr : []).map((x) => String(x || '').trim()).filter((x) => F[x]))].slice(0, 4);
}

// PL 한 명의 호감도(-100~100). axesUsed는 이 선택지가 건드리는 축. 근거가 부족하면 known=false
function affinity(profile, feats) {
  const O = cfg(), F = O.features, A = O.affinity || {};
  let sum = 0, norm = 0, m = 0, ct = 0; const used = new Set();
  feats.forEach((f) => {
    const eff = Object.entries((F[f] && F[f].pl) || {}).filter(([, e]) => e);
    if (eff.length) m++;
    eff.forEach(([a, e]) => {
      const t = C.trust(profile, a); // 축을 얼마나 믿을 수 있나(칼만 필터의 불확실도). 근거가 적으면 0에 가깝다
      sum += e * ((profile.axes[a] || 0) / 100) * t; norm += Math.abs(e); ct += Math.abs(e) * t; used.add(a);
    });
  });
  if (!norm) return { v: 0, known: true, none: true, conf: 1 }; // 성향과 무관한 선택지
  let x = sum / norm; // −1 ~ +1: 효과를 가중한 평균 호감
  const mult = 1 + (A.breadth != null ? A.breadth : 0.15) * Math.min(Math.max(m - 1, 0), 2); // 맞는 특징이 여럿이면 조금 더 확실한 신호
  if (x < 0) x *= A.negScale != null ? A.negScale : 0.7; // 한쪽 성향이 낮다는 것이 싫어한다는 뜻은 아니므로 불호는 약하게
  const g = O.affinityScale || 1.6;
  const v = Math.round(clamp(100 * Math.tanh(g * x * mult) / Math.tanh(g), -100, 100)); // 포화 곡선: 극단에서 완만하게
  const conf = ct / norm;
  return { v, known: conf >= (A.knownConf != null ? A.knownConf : 0.2) || [...used].some((a) => profile.locks && profile.locks[a]), none: false, conf: r2(conf) };
}

function gmAffinity(gm, feats) {
  const F = cfg().features; let sum = 0, norm = 0;
  feats.forEach((f) => Object.entries(F[f].gm || {}).forEach(([a, e]) => { sum += e * ((gm.axes[a] || 0) / 100); norm += Math.abs(e); }));
  return norm ? clamp(sum / norm, -1, 1) : 0;
}

// 4칸 선택지 → 계산 → 적합도 순 정렬
// cands: [{slot,title,base,features,reason,narration,check,followup}]
// ---- 여러 PL의 호감도를 하나로 합친다 ----
// 호출을 부른 PL(읽기 단계의 대기 중 선언 'PL이름: 발언'의 이름, 없으면 마지막 발언자)은 가중을 높이고,
// 나머지 PL은 (평균 + 최소 혼합)으로 합친다. 순차 공정성: 지금까지 GM이 쓴 선택지가 덜 맞았던 PL의 가중을 올린다.
// 누구든 크게 싫어하면(불만) 합산값의 가점을 막는다.
function triggerOf(state, players, lastName) {
  const pend = String((state.reader && state.reader.pending) || '');
  const head = pend.split(/[:：]/)[0].replace(/\s+/g, '');
  if (head) {
    for (const p of players) {
      const names = [p.name, ...(p.aliases || [])].map((n) => String(n || '').replace(/\s+/g, '')).filter(Boolean);
      if (names.some((n) => head === n || head.includes(n) || n.includes(head))) return p.name;
    }
  }
  return lastName;
}
function fairWeights(state, names) {
  const AG = cfg().group || {}, fair = (state.qual && state.qual.fair) || {};
  const have = names.filter((n) => fair[n] && fair[n].n >= (AG.fairMinN != null ? AG.fairMinN : 2));
  const w = {}; names.forEach((n) => { w[n] = 1; });
  if (AG.fair === false || have.length < 2) return w;
  const mean = have.reduce((sum, n) => sum + fair[n].u, 0) / have.length;
  have.forEach((n) => { w[n] = clamp(1 + (AG.fairEta != null ? AG.fairEta : 0.01) * (mean - fair[n].u), 1, AG.fairMax != null ? AG.fairMax : 1.5); });
  return w;
}
function combine(state, aff, lastName, players) {
  const O = cfg(), AG = O.group || {};
  const L = aff.filter((a) => !a.none && a.conf > 0);
  if (!L.length) return null;
  const trig = triggerOf(state, players, lastName);
  const fw = fairWeights(state, L.map((a) => a.name));
  const lam = AG.minBlend != null ? AG.minBlend : 0.3;
  const wt = AG.triggerWeight != null ? AG.triggerWeight : (O.pl.recentWeight || 1.5);
  const t = L.find((a) => a.name === trig), rest = L.filter((a) => a !== t);
  let restV = null, restW = 0;
  if (rest.length) {
    const ws = rest.reduce((sum, a) => sum + fw[a.name], 0), avg = rest.reduce((sum, a) => sum + fw[a.name] * a.v, 0) / ws;
    const mn = Math.min(...rest.map((a) => a.v));
    restV = (1 - lam) * avg + lam * mn; restW = ws;
  }
  let g;
  if (t && restV != null) { const w = wt * fw[t.name]; g = (w * t.v + restW * restV) / (w + restW); }
  else g = t ? t.v : restV;
  const worst = L.reduce((m, a) => (a.v < m.v ? a : m), L[0]);
  const T = AG.miseryAt != null ? AG.miseryAt : -40;
  const misery = AG.misery !== false && worst.v <= T;
  const gRaw = g;
  if (misery && g > 0) g = 0;
  return { g, gRaw, trigger: t ? t.name : '', worst: worst.name, worstV: worst.v, misery, fair: L.some((a) => fw[a.name] > 1.001) ? L.filter((a) => fw[a.name] > 1.001).map((a) => `${a.name} ×${r2(fw[a.name])}`).join(', ') : '' };
}


function finish(state, cands) {
  const O = cfg();
  const players = Object.values((state.profiles && state.profiles.players) || {});
  const gm = (state.profiles && state.profiles.gm) || { axes: {} };
  const over = Math.max(0, ((state.reader && state.reader.repeat) || 0) - 1);
  const chaos = clamp(Number(state.settings && state.settings.chaos) || 0, 0, 100);
  const lastPL = [...(state.log || [])].reverse().find((m) => m.speaker === 'PL' && m.name);
  const lastName = lastPL ? lastPL.name : '';

  const scored = cands.map((c) => {
    const feats = c.features;
    const aff = players.map((p) => ({ name: p.name, ...affinity(p, feats) }));
    const known = aff.filter((a) => a.known && !a.none);
    const steps = [{ id: 'base', label: '시나리오', v: c.base, note: c.reason || '' }];
    let fit = c.base;

    // 1) 반복
    let rx = 1, rnote = over ? '' : '반복 없음';
    if (over) {
      const R = O.repeat;
      const expl = players.length ? players.reduce((s, p) => s + Math.max(0, -(p.axes.ob || 0)) / 100, 0) / players.length : 0;
      if (R.decaySlots.includes(c.slot)) {
        const b = clamp(R.decayBase + R.decayExplorerBonus * expl, 0.1, 0.99);
        rx = Math.max(R.decayFloor, Math.pow(b, over));
        rnote = `같은 곳 ${over + 1}회째 · 안전안 감점 (탐색형 비중 ${Math.round(expl * 100)}%)`;
      } else if (R.boostSlots.includes(c.slot)) {
        rx = Math.min(R.boostCap, Math.pow(R.boostStep, over));
        rnote = `같은 곳 ${over + 1}회째 · 전진안(이동 유도) 가점`;
      } else rnote = `같은 곳 ${over + 1}회째 · 이 칸은 영향 없음`;
    }
    steps.push({ id: 'repeat', label: '반복', x: r2(rx), note: rnote });
    fit *= rx;

    // 2) PL 성향: PL별 호감도(축 확실도 반영)를 호출 PL 가중 + (평균·최소 혼합)으로 합친다 (반복이 늘수록 영향력 증가)
    let px = 1, pnote = '';
    const cmb = known.length ? combine(state, aff, lastName, players) : null;
    if (!cmb) pnote = players.length ? '근거가 부족해 반영 안 함(?)' : 'PL 성향 데이터 없음';
    else {
      const power = O.pl.power * (1 + O.pl.powerPerRepeat * Math.min(over, O.pl.powerRepeatCap));
      px = clamp(1 + power * (cmb.g / 100), O.pl.min, O.pl.max);
      pnote = `합산 호감도 ${cmb.g >= 0 ? '+' : ''}${Math.round(cmb.g)}` + (cmb.trigger ? ` · 호출 ${cmb.trigger} 가중` : '') + ` · 가장 낮음 ${cmb.worst} ${cmb.worstV >= 0 ? '+' : ''}${cmb.worstV}` + (cmb.misery ? ' · 불만이 있어 가점 없음' : '') + (cmb.fair ? ` · 공정성 보정 ${cmb.fair}` : '');
    }
    steps.push({ id: 'pl', label: 'PL 성향', x: r2(px), note: pnote });
    fit *= px;

    // 3) 혼돈도 (돌발형에만, 파티가 혼돈형일수록 영향 증가)
    let cx = 1, cnote = '해당 없음';
    if (c.slot === 'twist' || feats.includes('twist')) {
      const party = players.length ? players.reduce((s, p) => s + (p.axes.st || 0) / 100, 0) / players.length : 0;
      cx = clamp(1 + ((chaos - 50) / 50) * O.chaos.swing * (1 + O.chaos.partyWeight * party), O.chaos.min, O.chaos.max);
      cnote = `혼돈도 ${chaos}` + (players.length ? ` · 파티 ${party >= 0 ? '혼돈' : '안정'}쪽 ${Math.round(Math.abs(party) * 100)}` : '');
    }
    steps.push({ id: 'chaos', label: '혼돈도', x: r2(cx), note: cnote });
    fit *= cx;

    // 4) GM 성향
    const g = gmAffinity(gm, feats);
    const gx = 1 + O.gm.power * g;
    steps.push({ id: 'gm', label: 'GM 성향', x: r2(gx), note: g ? `GM 성향과 ${g > 0 ? '맞음' : '어긋남'}` : 'GM 성향 데이터 없음/중립' });
    fit *= gx;

    // 5) GM 채택률: 같은 상황 유형에서 이 칸을 보여 줬을 때 GM이 실제로 쓴 비율(경험적 베이즈 수축 + 오래된 기록 할인).
    //    기록이 부족하면 예전 방식(사례집에서 GM이 고른 칸의 비율)으로 대신한다.
    const A = state.casesCtx && state.casesCtx.adopt;
    const H = state.casesCtx && state.casesCtx.habit, HC = O.habit || { power: 0.1, minCases: 5 };
    let hx = 1, hnote = '기록 없음', hlabel = 'GM 채택률';
    if (A && A.ok && c.slot && A.rate[c.slot]) {
      const AC = O.adopt || {}, pw = AC.power != null ? AC.power : A.power;
      const r = A.rate[c.slot], rel = A.mean > 0 ? r.p / A.mean : 1;
      hx = clamp(1 + pw * clamp(rel - 1, -1, 1), 1 - pw, 1 + pw);
      hnote = `'${(H && H.label) || A.sit}' 상황 채택률 ${Math.round(r.p * 100)}% (전체 평균 ${Math.round(A.mean * 100)}%, 이 칸 제시 ${r.offered}회 중 ${r.adopted}회 · 기록 ${A.n}건)`;
    } else if (H && c.slot) {
      hlabel = 'GM 습관';
      if (H.total < HC.minCases) hnote = `'${H.label}' 사례 ${H.total}/${HC.minCases}건 (부족해 반영 안 함)`;
      else {
        const k = H.counts[c.slot] || 0, share = k / H.total;
        hx = clamp(1 + HC.power * clamp((share - 0.25) / 0.25, -1, 1), 1 - HC.power, 1 + HC.power);
        hnote = `'${H.label}' 상황에서 GM이 이 칸을 ${H.total}번 중 ${k}번(${Math.round(share * 100)}%) 선택`;
      }
    }
    steps.push({ id: 'habit', label: hlabel, x: r2(hx), note: hnote });
    fit *= hx;

    return { ...c, fit: Math.round(clamp(fit, O.minFit, O.maxFit)), affinity: aff.map((a) => ({ name: a.name, v: a.v, known: !!a.known, none: !!a.none })), pg: cmb ? Math.round(cmb.g) : null, steps };
  }).sort((a, b) => b.fit - a.fit);

  return scored; // 이미 적합도 순
}

// 파티 성향: 주도(ld 음수) ↔ 호응(ld 양수)의 평균. 근거가 있는 PL만 계산(최근 발언 PL 가중)
function party(state) {
  const O = cfg(), PC = O.party || {};
  const none = { mode: 'normal', avg: 0, n: 0 };
  if (PC.enabled === false) return none;
  const players = Object.values((state.profiles && state.profiles.players) || {});
  const lastPL = [...(state.log || [])].reverse().find((m) => m.speaker === 'PL' && m.name);
  const lastName = lastPL ? lastPL.name : '';
  let ws = 0, as = 0, n = 0;
  players.forEach((p) => {
    const v = (p.axes && p.axes.ld) || 0;
    const known = C.nOf(p.counts, 'ld') >= O.minEvidence || Math.abs(v) >= P.T || (p.locks && p.locks.ld);
    if (!known) return;
    const w = p.name === lastName ? O.pl.recentWeight : 1;
    ws += w; as += w * v; n++;
  });
  if (!n) return none;
  const avg = as / ws, th = PC.threshold || 25;
  return { mode: avg <= -th ? 'lead' : avg >= th ? 'follow' : 'normal', avg: Math.round(avg), n };
}

module.exports = { cfg, featureBlock, cleanFeatures, finish, affinity, party };
