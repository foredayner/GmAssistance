// 과거 로그 재생 테스트: 줄 목록 만들기, 결과 통계, 보고서(마크다운) 만들기. (서버 상태에는 의존하지 않는 순수 함수)
const P = require('./profiles');
const { wilson } = require('./adopt');

// text(로그 원문) + roles({이름: 'GM'|'PL'|''}) + alias({로그 이름: 하나로 묶을 이름}) + 범위 → 재생할 줄 [{i, name, role, text}]
// alias: 같은 사람이 다른 이름으로도 말한 경우("윤로이(로이 베커)" → "윤로이"). 역할은 로그에 적힌 원래 이름 기준으로 정하고, 줄의 이름만 바꾼다.
function buildLines(text, roles, from, to, alias) {
  const A = alias && typeof alias === 'object' ? alias : {};
  const canon = (n) => { const t = typeof A[n] === 'string' ? A[n].trim().slice(0, 60) : ''; return t && t !== n ? t : n; };
  const all = P.parseLog(text).map((e, i) => ({ i: i + 1, name: canon(e.name), role: roles[e.name] === 'GM' ? 'GM' : roles[e.name] === 'PL' ? 'PL' : '', text: e.text }));
  const a = Math.max(1, Number(from) || 1), b = Math.min(all.length, Number(to) || all.length);
  return { lines: all.filter((l) => l.role && l.i >= a && l.i <= b), total: all.length };
}

// 기록(records)에서 통계: 선택지 채택률 등
function stats(records) {
  const ai = records.filter((r) => r.k === 'ai');
  const det = records.filter((r) => r.k === 'detect');
  const adopted = det.filter((r) => r.kind === 'adopt' && r.applied);
  const own = det.filter((r) => r.kind === 'own');
  const chat = det.filter((r) => r.kind === 'chat');
  const progress = adopted.length + own.length;
  const deg = (d) => adopted.filter((r) => r.degree === d).length;
  const rated = ai.filter((r) => r.rating);
  const cnt = (v) => rated.filter((r) => r.rating === v).length;
  const bySlot = {};
  ['safe', 'advance', 'hint', 'twist'].forEach((k) => { bySlot[k] = { offered: 0, adopted: 0 }; });
  ai.forEach((r) => (r.options || []).forEach((o) => { if (bySlot[o.slot]) bySlot[o.slot].offered++; }));
  adopted.forEach((r) => { if (bySlot[r.slot]) bySlot[r.slot].adopted++; });
  Object.keys(bySlot).forEach((k) => { const b = bySlot[k]; b.ci = b.offered ? wilson(b.adopted, b.offered).map((x) => Math.round(x * 100)) : null; }); // 95% 윌슨 구간(%)
  // 적합도 신뢰도 점검: 제시한 선택지마다 (적합도%, GM이 실제로 쓴 선택지였나)를 모아 구간별 실제 채택률과 Brier score를 낸다
  const BINS = [[0, 40], [40, 50], [50, 60], [60, 70], [70, 100]];
  const cal = BINS.map(([lo, hi]) => ({ lo, hi, n: 0, k: 0, sum: 0 }));
  let bn = 0, bsum = 0, last = null;
  for (const r of records) {
    if (r.k === 'ai') { last = r.options && r.options.length ? r : null; continue; }
    if (r.k !== 'detect' || !last) continue;
    if (!r.applied || (r.kind !== 'adopt' && r.kind !== 'own')) continue;
    last.options.forEach((o, i) => {
      const p = Math.max(0, Math.min(1, (Number(o.fit) || 0) / 100)), y = r.kind === 'adopt' && r.option_index === i ? 1 : 0;
      bn++; bsum += (p - y) * (p - y);
      const c = cal.find((x) => o.fit >= x.lo && o.fit < (x.hi === 100 ? 101 : x.hi)); if (c) { c.n++; c.k += y; c.sum += p; }
    });
    last = null;
  }
  // 호감도 점검: 합산 호감도(pg)가 가장 높은 선택지가 실제로 더 채택됐나, 채택된 선택지의 호감도가 안 쓰인 것보다 높나
  let an = 0, topHit = 0, topChance = 0, ad = [], nad = [], last2 = null;
  for (const r of records) {
    if (r.k === 'ai') { last2 = r.options && r.options.filter((o) => o.pg != null).length >= 2 ? r : null; continue; }
    if (r.k !== 'detect' || !last2 || !r.applied || (r.kind !== 'adopt' && r.kind !== 'own')) continue;
    const L = last2.options, mx = Math.max(...L.map((o) => (o.pg == null ? -999 : o.pg))), tops = L.map((o, i) => (o.pg === mx ? i : -1)).filter((i) => i >= 0);
    if (mx > -999 && tops.length < L.length) { // 전부 같은 값이면 비교할 수 없어 제외
      an++; topChance += tops.length / L.length; if (r.kind === 'adopt' && tops.includes(r.option_index)) topHit++;
    }
    L.forEach((o, i) => { if (o.pg == null) return; (r.kind === 'adopt' && r.option_index === i ? ad : nad).push(o.pg); });
    last2 = null;
  }
  const avg = (a) => (a.length ? Math.round((a.reduce((x, y) => x + y, 0) / a.length) * 10) / 10 : null);
  const affinityCheck = { n: an, topHit, topChance: an ? Math.round(topChance * 10) / 10 : null, adoptedAvg: avg(ad), otherAvg: avg(nad) };
  // 호출 단위 점검: 선택지를 낸 호출마다 다음 GM 진행이 (채택 / 독자 진행 / 반응 없음) 중 무엇이었나. 채택 0 호출의 비율과 어떤 호출에서 많은지
  const calls = []; let pend = null;
  for (const r of records) {
    if (r.k === 'ai') { if (pend) { pend.out = 'none'; calls.push(pend); pend = null; } if (r.options && r.options.length) pend = { r, out: '' }; continue; }
    if (r.k !== 'detect' || !pend || !r.applied) continue;
    if (r.kind === 'adopt') { pend.out = 'adopt'; calls.push(pend); pend = null; }
    else if (r.kind === 'own') { pend.out = 'own'; pend.gap = (Number(r.i) || 0) - (Number(pend.r.i) || 0); calls.push(pend); pend = null; }
  }
  if (pend) { pend.out = 'none'; calls.push(pend); }
  const grp = (keyf) => { const m = {}; calls.forEach((c) => { const k = keyf(c.r); if (k == null) return; const g = m[k] || (m[k] = { n: 0, zero: 0 }); g.n++; if (c.out !== 'adopt') g.zero++; }); return Object.entries(m).map(([k, g]) => ({ k, n: g.n, zero: g.zero, pct: Math.round(100 * g.zero / g.n) })).sort((a, b) => b.n - a.n); };
  const callCheck = {
    n: calls.length, adopt: calls.filter((c) => c.out === 'adopt').length, own: calls.filter((c) => c.out === 'own').length, none: calls.filter((c) => c.out === 'none').length,
    bySit: grp((r) => (r.reader && r.reader.sit) || '?'), byRepeat: grp((r) => { const n = (r.reader && r.reader.repeat) || 0; return n >= 2 ? '반복 2+' : '반복 ' + n; }),
    byProg: grp((r) => { const p = r.reader && r.reader.progress; return p == null ? null : p < 34 ? '진행 0~33' : p < 67 ? '진행 34~66' : '진행 67~100'; }),
    ownGap: calls.filter((c) => c.out === 'own' && c.gap != null).map((c) => c.gap).sort((a, b) => a - b),
  };
  callCheck.zeroPct = calls.length ? Math.round(100 * (callCheck.own + callCheck.none) / calls.length) : null;
  { const g = callCheck.ownGap; callCheck.ownGapMed = g.length ? g[Math.floor(g.length / 2)] : null; delete callCheck.ownGap; }
  const calibration = { n: bn, brier: bn ? Math.round(1000 * bsum / bn) / 1000 : null, base: bn ? Math.round(1000 * (cal.reduce((a, c) => a + c.k, 0) / bn) * (1 - cal.reduce((a, c) => a + c.k, 0) / bn)) / 1000 : null, bins: cal.filter((c) => c.n).map((c) => ({ lo: c.lo, hi: c.hi, n: c.n, k: c.k, pred: Math.round(100 * c.sum / c.n), obs: Math.round(100 * c.k / c.n) })) };
  return {
    bySlot, calibration, affinityCheck, callCheck,
    aiRuns: ai.length, aiWrote: ai.filter((r) => r.options && r.options.length).length, aiErrors: ai.filter((r) => r.error).length,
    gmBursts: det.length, adopted: adopted.length, exact: deg('exact'), modified: deg('modified'), partial: deg('partial'), own: own.length, chat: chat.length,
    adoptRate: progress ? Math.round(100 * adopted.length / progress) : null, // GM이 진행한 장면 중 선택지와 비슷했던 비율
    rated: rated.length, good: cnt('good'), ok: cnt('ok'), bad: cnt('bad'),
  };
}

const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };

function markdown(meta, records) {
  const st = stats(records);
  const out = [];
  out.push(`# 로그 재생 테스트 결과`, '', `- 시나리오: ${meta.scenario || '-'}`, `- 재생 줄: ${meta.from}~${meta.to} (총 ${meta.played}줄 재생)`, `- 모델: 읽기 ${meta.models.read} / 쓰기 ${meta.models.write}`);
  out.push(`- AI 선택지 생성 ${st.aiRuns}회(오류 ${st.aiErrors}회), GM 진행 감지 ${st.gmBursts}회`);
  if (st.adoptRate != null) out.push(`- **선택지 적중률 ${st.adoptRate}%** — GM이 실제로 진행한 ${st.adopted + st.own}장면 중 ${st.adopted}장면이 제시한 선택지와 비슷했어요 (그대로 ${st.exact} / 변형 ${st.modified} / 일부 ${st.partial})`);
  { const sl = ({ safe: '안전', advance: '전진', hint: '힌트', twist: '변주' }); const bs = Object.keys(sl).filter((k) => st.bySlot[k].offered).map((k) => `${sl[k]} ${st.bySlot[k].adopted}/${st.bySlot[k].offered}`); if (bs.length) out.push(`- 칸별 채택(채택/제시): ${bs.join(' · ')}`);
    const ci = Object.keys(sl).filter((k) => st.bySlot[k].ci).map((k) => `${sl[k]} ${st.bySlot[k].ci[0]}~${st.bySlot[k].ci[1]}%`); if (ci.length) out.push(`  - 95% 신뢰구간(윌슨): ${ci.join(' · ')} — 제시 횟수가 적으면 구간이 넓어요`); }
  if (st.callCheck && st.callCheck.n) { const c = st.callCheck, f = (a) => a.filter((x) => x.n >= 2).map((x) => `${x.k} ${x.zero}/${x.n}(${x.pct}%)`).join(' · ');
    out.push(`- **호출 단위 점검**: 선택지를 낸 ${c.n}회 중 채택 0인 호출 ${c.own + c.none}회(${c.zeroPct}%) — 독자 진행 ${c.own}, 반응 없음 ${c.none}, 채택 ${c.adopt}` + (c.ownGapMed != null ? ` · 독자 진행까지 중앙값 ${c.ownGapMed}줄` : ''));
    [['상황 유형별', c.bySit], ['반복별', c.byRepeat], ['진행도별', c.byProg]].forEach(([t, a]) => { const x = f(a); if (x) out.push(`  - 채택 0 비율, ${t}: ${x}`); }); }
  if (st.affinityCheck && st.affinityCheck.n) { const a = st.affinityCheck; out.push(`- PL 호감도 점검: 호감도 최고 선택지가 채택된 비율 ${a.topHit}/${a.n} (무작위면 약 ${a.topChance}), 채택된 선택지 평균 ${a.adoptedAvg} vs 안 쓰인 선택지 평균 ${a.otherAvg}` + (a.n < 30 ? ' (표본이 적어 참고만)' : '')); }
  if (st.calibration && st.calibration.n) {
    const c = st.calibration;
    out.push(`- 적합도 신뢰도 점검: Brier score ${c.brier}${c.base != null ? ` (항상 평균 비율로 찍었을 때 ${c.base}, 낮을수록 좋음)` : ''}`);
    c.bins.forEach((b) => out.push(`  - 적합도 ${b.lo}~${b.hi}% 구간: 제시 ${b.n}개 중 실제 채택 ${b.k}개 (예상 ${b.pred}% / 실제 ${b.obs}%)`));
  }
  if (st.rated) out.push(`- 내가 매긴 평가: 좋음 ${st.good} / 보통 ${st.ok} / 별로 ${st.bad}`);
  if (meta.keepProfiles != null) out.push(`- 성향표: ${meta.keepProfiles ? '재생 전 성향표를 유지한 채 이어서 학습' : '빈 상태에서 시작'}`);
  if (meta.flow) out.push(`- 대화 흐름 학습(GM 응답 → PL 반응): ${meta.flow}`);
  if (meta.cases) out.push(`- 사례집에 새로 쌓인 사례: ${meta.cases}건`);
  if (meta.usage) {
    const k = (n) => `${Math.round(n / 100) / 10}k`;
    const sec = (ms) => `${Math.round(ms / 100) / 10}초`;
    const line = (name, u) => (u && u.n ? `  - ${name} ${u.n}회: 입력 ${k(u.total)} (일반 ${k(u.input)} / 캐시읽기 ${k(u.cacheRead)} / 캐시쓰기 ${k(u.cacheWrite)}${u.hit != null ? `, 캐시 적중 ${u.hit}%` : ''}) · 출력 ${k(u.output)}${u.avgMs != null ? ` · 호출당 평균 ${sec(u.avgMs)}` : ''}` : null);
    out.push('- 토큰·속도:');
    [line('읽기', meta.usage.read), line('쓰기', meta.usage.write), line('요약', meta.usage.compact)].filter(Boolean).forEach((l) => out.push(l));
    const R = meta.usage.read;
    if (R && R.n >= 3 && R.hit != null && R.hit < 50) out.push('  - ⚠ 읽기의 캐시 적중이 낮아요. 시나리오가 아주 짧거나(약 4천 토큰 미만), 호출 간격이 5분을 넘었거나, 연결한 주소(ANTHROPIC_BASE_URL)가 캐시를 지원하지 않을 수 있어요.');
  }
  out.push('');
  for (const r of records) {
    if (r.k === 'ai') {
      out.push(`## [${r.i}줄 직후] AI 선택지 — 씬 ${r.scene}`);
      if (r.reason) out.push(`**호출 이유: ${r.reason}**`, '');
      if (r.lines && r.lines.length) out.push(...r.lines.map((l) => `> ${l}`));
      if (r.reader) out.push('', `읽기: ${clip(r.reader.situation, 120)} (진행도 ${r.reader.progress}%, 분위기 ${r.reader.mood || '-'}, 반복 ${r.reader.repeat})`);
      if (r.error) out.push('', `⚠ 오류: ${r.error}`);
      else if (!r.options || !r.options.length) out.push('', `(선택지 생략: ${({ pc: 'PC끼리 대화', solo: '혼잣말', chat: '잡담/OOC' })[r.kind] || '응답 불필요로 판단'})`);
      (r.options || []).forEach((o, n) => {
        out.push('', `${n + 1}. **${o.title}** (칸 ${({ safe: '안전', advance: '전진', hint: '힌트', twist: '변주' })[o.slot] || o.type || '-'}) 적합도 ${o.fit}%`, `   ${clip(o.narration, 220)}`);
        if (o.steps) out.push(`   - 계산: ${o.steps.map((s) => (s.v != null ? `${s.label} ${s.v}` : `${s.label} ×${s.x}`)).join(' → ')} = ${o.fit}%  (${(o.features || []).join(', ') || '특징 없음'})`);
        if (o.affinity && o.affinity.length) out.push(`   - 호감도: ${o.affinity.map((a) => `${a.name} ${!a.known ? '?' : a.none ? '–' : (a.v > 0 ? '+' : '') + a.v}`).join(', ')}`);
      });
      if (r.next_gm && r.next_gm.length) out.push('', '실제 GM의 다음 진행:', ...r.next_gm.map((t) => `> ${clip(t, 220)}`));
      if (r.rating) out.push('', `평가: ${{ good: '좋음', ok: '보통', bad: '별로' }[r.rating]}`);
      out.push('');
    } else if (r.k === 'detect') {
      out.push(`### [${r.i}줄] GM 발화 감지: ${r.kind}${r.kind === 'adopt' ? `(선택지 ${r.option_index + 1}「${r.option_title || ''}」 ${r.degree || ''})` : ''} 확신 ${Math.round((r.confidence || 0) * 100)}%${r.applied ? '' : ' [보류]'}`, `> ${clip(r.text, 200)}`, '');
    }
  }
  return out.join('\n');
}

module.exports = { buildLines, stats, markdown };
