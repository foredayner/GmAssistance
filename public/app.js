const $ = (id) => document.getElementById(id);
let S = null; // 서버 상태
let D = { sc: null, issues: [], raw: '' }; // 구조화 초안(아직 적용 전)

const api = (path, body) => fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

// ---------- 진행 탭 ----------
// 음성 교정 표시: ✎ 를 누르면 원문과 되돌리기가 나온다
function fixMark(d, m, unfixPath = 'log/unfix') {
  const b = el('button', 'ghost small', '✎'); b.title = '음성 인식 교정됨 — 원문 보기';
  b.onclick = () => {
    if (d.querySelector('.fixinfo')) { d.querySelector('.fixinfo').remove(); return; }
    const i = el('div', 'muted small fixinfo', '원문: ' + m.raw + ' ');
    const u = el('button', 'ghost small', '되돌리기'); u.onclick = () => api(unfixPath, { id: m.id });
    i.appendChild(u); d.appendChild(i);
  };
  d.appendChild(b);
}
function addMsg(m) {
  const d = el('div', 'msg' + (m.speaker === 'GM' ? ' gm' : ''));
  d.appendChild(el('span', 'who', `${m.speaker}${m.name ? '·' + m.name : ''}`));
  d.appendChild(document.createTextNode(m.text));
  d.dataset.id = m.id || '';
  if (m.fixed || m.raw) fixMark(d, m);
  $('log').appendChild(d);
  $('log').scrollTop = 1e9;
}

function renderReader(r) {
  if (!r) { $('situation').textContent = 'PL이 행동하면 선택지가 여기에 나타납니다.'; return; }
  const parts = [r.situation, `진행도 ${r.progress}%`];
  if (r.mood) parts.push('분위기 ' + r.mood);
  if (r.repeat) parts.push(`반복 ${r.repeat}회`);
  if (r.missing_clues && r.missing_clues.length) parts.push('남은 단서: ' + r.missing_clues.join(', '));
  if (r.dev && r.dev !== 'none') parts.push(`⚠ 줄기 ${r.dev === 'major' ? '이탈' : '변주'} 중${r.dev_note ? ': ' + r.dev_note : ''}${r.rejoin ? ' (복귀 목표: ' + r.rejoin + ')' : ''}${r.devTurns > 1 ? ` ${r.devTurns}턴째` : ''}${r.skipped && r.skipped.length ? ' · 건너뜀: ' + r.skipped.join(', ') : ''}`);
  if (r.linger) parts.push(r.linger === 2 ? `⏳ 너무 오래 머묾(${r.lingerTurns}턴) — 4번에 압박 사건` : `⏳ 오래 머무는 중(${r.lingerTurns}턴) — 4번에 약한 징조`);
  $('situation').textContent = parts.join(' · ');
}

// ---------- 핸드아웃 ----------
const SEL = { idx: -1, at: 0 };             // 선택한 선택지 (AI 요청의 기준이 되고, 핸드아웃 카드도 이걸 따라간다)
const HV = { id: '', pin: false };         // 지금 카드에 띄운 핸드아웃
const handList = () => (S && S.hand) || [];
const handById = (id) => handList().find((h) => h.id === id);
function syncSel(sg) { // 선택지가 새로 바뀌면 선택을 풀고 (고정하지 않았으면) 카드도 닫는다
  const key = sg && sg.at || 0;
  if (SEL.at !== key) { SEL.at = key; SEL.idx = -1; if (!HV.pin) HV.id = ''; renderAskFocus(); renderHandCard(); }
}
function selectOpt(i) {
  const o = ((S.suggestions && S.suggestions.options) || [])[i]; if (!o) return;
  SEL.idx = SEL.idx === i ? -1 : i;
  if (SEL.idx >= 0 && o.handout) HV.id = o.handout.id; else if (!HV.pin) HV.id = '';
  renderAskFocus(); renderHandCard(); renderCards(S.suggestions);
}
function renderAskFocus() {
  const box = $('afocus'), o = SEL.idx >= 0 ? ((S.suggestions && S.suggestions.options) || [])[SEL.idx] : null;
  box.textContent = ''; box.classList.toggle('hidden', !o);
  if (!o) return;
  box.appendChild(el('span', null, '선택: ' + (o.title || '(제목 없음)')));
  const x = el('button', 'ghost', '✕'); x.onclick = () => { SEL.idx = -1; renderAskFocus(); renderCards(S.suggestions); }; box.appendChild(x);
}
function focusOf() { // AI 요청에 같이 보낼 선택지 정보
  const o = SEL.idx >= 0 ? ((S.suggestions && S.suggestions.options) || [])[SEL.idx] : null; if (!o) return undefined;
  const h = o.handout && handById(o.handout.id);
  return { title: o.title, narration: o.narration, check: o.check, ...(h ? { handout: `${h.title} (${h.kind})` + (h.body ? ': ' + h.body.slice(0, 300) : '') } : {}) };
}
const handApi = (path, body) => api(path, body);
function renderHandCard() {
  const box = $('hcard'), h = HV.id && handById(HV.id);
  box.textContent = ''; box.classList.toggle('hidden', !h);
  if (!h) return;
  box.appendChild(Handout.card(h, { api: handApi, pinned: HV.pin, onPin: () => { HV.pin = !HV.pin; renderHandCard(); }, onClose: () => { HV.id = ''; HV.pin = false; renderHandCard(); }, refresh: renderHandCard }));
}
function renderHandList() {
  const L = handList(), w = $('hlistwrap');
  w.classList.toggle('hidden', !L.length);
  $('hcount').textContent = L.length ? `${L.filter((x) => !x.given).length}/${L.length}` : '';
  const box = $('hlist'); box.textContent = '';
  L.forEach((h) => {
    const r = el('div', 'hrow' + (h.given ? ' given' : ''));
    r.appendChild(el('span', 'hr-t', (h.given ? '✓ ' : '') + (h.title || '핸드아웃')));
    r.appendChild(el('span', 'tag', h.kind || '기타'));
    if (h.origin !== 'scn') r.appendChild(el('span', 'tag', h.origin === 'gm' ? '직접' : 'AI'));
    if (h.status === 'wait') r.appendChild(el('span', 'tag', '작성 중'));
    else if (h.status === 'empty') r.appendChild(el('span', 'tag warn', '본문 없음'));
    const v = el('button', 'ghost', '보기'); v.onclick = () => { HV.id = h.id; renderHandCard(); $('hcard').scrollIntoView({ block: 'nearest' }); }; r.appendChild(v);
    box.appendChild(r);
  });
}
function renderHand() { renderHandCard(); renderHandList(); renderCards(S.suggestions); }
function handoutRow(ref) { // 선택지에 붙은 핸드아웃: 보기 / 글 복사 / 이미지 복사를 한 번에
  const h = handById(ref.id) || { id: ref.id, title: ref.title, kind: ref.kind, status: 'wait', body: '' };
  const row = el('div', 'hdrow');
  row.appendChild(el('span', 'tag hd', `📄 핸드아웃 〈${h.title || ref.title}〉 · ${h.kind || ref.kind}`));
  if (h.given) { row.appendChild(el('span', 'tag ok', '✓ 줬음')); return row; }
  if (h.origin && h.origin !== 'scn') row.appendChild(el('span', 'tag', '새 설정'));
  const ready = h.status === 'ready';
  const view = el('button', 'ghost', '보기'); view.onclick = (e) => { e.stopPropagation(); HV.id = h.id; renderHandCard(); };
  const cpt = el('button', null, ready ? '글 복사' : '작성 중…'); cpt.disabled = !ready;
  cpt.onclick = async (e) => { e.stopPropagation(); try { await Handout.copyText(h); cpt.textContent = '복사됨'; } catch (er) { cpt.textContent = '복사 실패'; } };
  const cpi = el('button', null, ready ? '🖼 이미지 복사' : '작성 중…'); cpi.disabled = !ready;
  cpi.onclick = async (e) => { e.stopPropagation(); try { await Handout.copyImage(h); cpi.textContent = '복사됨'; } catch (er) { cpi.textContent = '복사 실패'; cpi.title = String(er.message || er); } };
  row.append(view, cpt, cpi);
  return row;
}

function renderCards(sg) {
  const box = $('cards'); box.textContent = '';
  if (!sg) return;
  if (sg.error) { box.appendChild(el('div', 'err', '오류: ' + sg.error)); return; }
  const ad = sg.adopted;
  syncSel(sg);
  (sg.options || []).forEach((o, i) => {
    const c = el('div', 'card' + (i === 0 ? ' top' : '') + (ad && ad.index === i ? ' adopted' : '') + (ad && ad.index !== i ? ' dim' : '') + (SEL.idx === i ? ' sel' : ''));
    c.onclick = (e) => { if (e.target.closest('button, input, textarea, details, summary')) return; selectOpt(i); };
    const row = el('div', 'row');
    if (ad && ad.index === i) row.appendChild(el('span', 'tag ok', '✓ 사용됨'));
    row.appendChild(el('span', 'fit', o.fit + '%'));
    if (o.dup) row.appendChild(el('span', 'tag', `최근 선택지와 비슷 ${o.dup}%`));
    c.appendChild(row);
    const bar = el('div', 'bar'); const fill = el('i'); fill.style.width = o.fit + '%'; bar.appendChild(fill); c.appendChild(bar);
    if (o.title) c.appendChild(el('div', 'ctitle', o.title));
    c.appendChild(el('div', 'narr' + (o.lazy ? ' lazy' : ''), o.narration));
    if (o.lazy) { const ex = el('button', 'ghost', '본문 쓰기 ✍'); ex.onclick = async (e) => { e.stopPropagation(); ex.disabled = true; ex.textContent = '쓰는 중…'; try { await api('expand', { index: i }); } catch (er) { ex.disabled = false; ex.textContent = '다시 시도'; } }; c.appendChild(ex); }
    if (o.check) { const k = el('div', 'extra'); k.appendChild(el('b', null, '판정 ')); k.appendChild(document.createTextNode(o.check)); c.appendChild(k); }
    if (o.followup) { const k = el('div', 'extra'); k.appendChild(el('b', null, '이어가기 ')); k.appendChild(document.createTextNode(o.followup)); c.appendChild(k); }
    c.appendChild(el('div', 'reason', '근거: ' + o.reason));
    if (o.handout) c.appendChild(handoutRow(o.handout));
    if (o.affinity && o.affinity.length) c.appendChild(affChips(o.affinity));
    const pick = el('button', null, '채택'); pick.onclick = () => api('pick', { index: i });
    if (sg.partial) pick.disabled = true; // 다 만들어진 뒤 순서가 바뀔 수 있어 그때까지 채택을 막는다
    const copy = el('button', 'ghost', '복사'); copy.onclick = async () => { let t = o.narration; if (o.lazy) { try { const r = await api('expand', { index: i }); if (!r.narration) return; t = r.narration; } catch (er) { return; } } navigator.clipboard && navigator.clipboard.writeText(t); };
    const actions = el('div'); actions.style.marginTop = '6px'; actions.append(pick, copy); c.appendChild(actions);
    box.appendChild(c);
  });
  if (sg.partial) for (let k = (sg.options || []).length; k < (sg.total || 4); k++) { const c = el('div', 'card wait'); c.appendChild(el('div', 'narr', '✍ 작성 중…')); box.appendChild(c); }
}

// PL별 호감도 칩: 빨강=호감(♥), 파랑=비호감(♡), 회색=중립, 점선 ?=근거 부족
function affChips(list) {
  const box = el('div', 'chips');
  list.forEach((a) => {
    let cls = 'chip', mark = '', tip = a.name;
    if (!a.known) { cls += ' unk'; mark = '?'; tip += ': 성향 근거가 아직 부족해요'; }
    else if (a.none || Math.abs(a.v) < 15) { cls += ' mid'; mark = '–'; tip += ': 영향 없음/중립'; }
    else if (a.v > 0) { cls += ' fav'; mark = '♥'.repeat(a.v >= 70 ? 3 : a.v >= 40 ? 2 : 1); tip += ': 호감 +' + a.v; }
    else { cls += ' unfav'; mark = '♡'.repeat(a.v <= -70 ? 3 : a.v <= -40 ? 2 : 1); tip += ': 비호감 ' + a.v; }
    const c = el('span', cls); c.title = tip;
    if (a.known && !a.none && Math.abs(a.v) >= 15) c.style.setProperty('--a', (0.12 + Math.abs(a.v) / 100 * 0.3).toFixed(2));
    c.appendChild(el('b', null, a.name)); c.appendChild(document.createTextNode(' ' + mark));
    box.appendChild(c);
  });
  return box;
}


function renderDetect(di) {
  const box = $('detectnote'); box.textContent = '';
  if (!di) return;
  box.appendChild(el('span', null, di.text));
  if (di.applied) { const b = el('button', 'ghost', '취소'); b.onclick = () => api('detect', { action: 'undo' }); box.appendChild(b); }
  else if (di.kind === 'adopt' || di.kind === 'own') { const b = el('button', 'ghost', '그대로 반영'); b.onclick = () => api('detect', { action: 'force' }); box.appendChild(b); }
}

function renderSceneHint(h) {
  const box = $('scenehint'); box.textContent = '';
  if (!h) return;
  box.appendChild(el('span', null, `📍 GM 묘사로 보아 「${h.name}」(으)로 이동한 것 같아요.` + (h.condition ? ` (이동 조건: ${h.condition})` : '') + (h.note ? ` ⚠ ${h.note}` : '')));
  const go = el('button', null, '씬 전환'); go.onclick = () => api('scene', { id: h.id });
  const no = el('button', 'ghost', '무시'); no.onclick = () => api('scenehint', {});
  box.append(go, no);
}
function renderPlaceHint(h) {
  const box = $('placehint'); box.textContent = '';
  if (!h) return;
  box.appendChild(el('span', null, `📍 「${h.name}」은(는) 시나리오에 없는 장소예요${h.desc ? ' — ' + h.desc : ''}. 임시 씬으로 추가하고 이동할까요? (원래 장소·시나리오의 다음 목표로 돌아가는 출구가 자동으로 붙어요)`));
  const go = el('button', null, '추가·이동'); go.onclick = () => api('place', { action: 'add' });
  const no = el('button', 'ghost', '무시'); no.onclick = () => api('place', { action: 'dismiss' });
  box.append(go, no);
}
function renderSceneMoved(m) {
  const box = $('scenemoved'); box.textContent = '';
  if (!m) return;
  box.appendChild(el('span', null, `📍 「${m.name}」(으)로 자동 이동했어요.`));
  const un = el('button', 'ghost', '되돌리기'); un.onclick = () => api('scene/undo', {});
  const ok = el('button', 'ghost', '확인'); ok.onclick = () => api('scene/undo', { dismiss: true });
  box.append(un, ok);
}

function renderLedger(list) {
  const box = $('ledger'); box.textContent = '';
  (list || []).forEach((f) => {
    const pending = f.status === 'pending';
    const d = el('div', 'fact' + (pending ? ' pending' : ''));
    d.appendChild(el('span', null, (pending ? '❓ ' : '• ') + f.text));
    if (pending) { const ok = el('button', 'ghost', '확정'); ok.onclick = () => api('ledger', { id: f.id, action: 'confirm' }); d.appendChild(ok); }
    const x = el('button', 'ghost', pending ? '버리기' : '✕'); x.onclick = () => api('ledger', { id: f.id, action: 'delete' }); d.appendChild(x);
    box.appendChild(d);
  });
  if (!(list || []).length) box.appendChild(el('div', 'muted', '아직 없어요'));
}

const WHY_TAG = { act: '행동 선언', ask: '질문', roll: '판정 요청', stall: '멈춤 감지', manual: '직접 요청', pc: 'PC끼리 대화', solo: '혼잣말', chat: '잡담' };
// 지금 선택지를 부른 이유 (선택지 영역 맨 위)
function renderWhy(sg) {
  const w = $('why');
  const has = sg && !sg.error && sg.reason;
  w.classList.toggle('hidden', !has);
  w.className = 'why' + (has ? ' ' + (sg.why === 'stall' ? 'stall' : sg.why === 'manual' ? 'manual' : '') : ' hidden');
  w.textContent = '';
  if (has) {
    const pt = sg.party ? ` · ${sg.party.mode === 'lead' ? '주도형' : '호응형'} 파티(${sg.party.avg > 0 ? '호응' : '주도'} ${Math.abs(sg.party.avg)})${sg.party.slots < 4 ? ' · ' + sg.party.slots + '칸만' : ''}` : '';
    const pf = sg.pf && sg.pf.state === 'used' ? ` · ⚡ ${sg.pf.slot === 'advance' ? '전진' : sg.pf.slot === 'safe' ? '안전' : sg.pf.slot} 칸 미리 만든 것 사용 (적중 ${sg.pf.used}/${sg.pf.tried})` : sg.pf && sg.pf.state === 'dropped' ? ` · 미리 만든 칸은 버렸어요 (적중 ${sg.pf.used}/${sg.pf.tried})` : '';
    w.appendChild(el('small', null, '이 선택지를 부른 이유 · ' + (WHY_TAG[sg.why] || '자동') + pt + pf)); w.appendChild(document.createTextNode(sg.reason));
  }
}
// 호출을 건너뛴 경우: 이유를 알려 주고 [그래도 만들기]를 보여 준다
function renderSkipped(s) {
  $('skipnote').textContent = s ? `선택지를 새로 만들지 않았어요 — ${(WHY_TAG[s.kind] || '')}${s.reason ? ': ' + s.reason : ''}` : '';
  $('forcebtn').classList.toggle('hidden', !s);
}

function renderUsage(u) {
  if (!u) return;
  const inp = (x) => x.input + x.cacheRead + x.cacheWrite;
  const fmt = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));
  const det = (x) => { const t = inp(x); const bits = []; if (t) bits.push('캐시 ' + Math.round(100 * x.cacheRead / t) + '%'); if (x.n && x.ms) bits.push((x.ms / x.n / 1000).toFixed(1) + '초'); return bits.length ? ` (${bits.join(' · ')})` : ''; }; // 캐시 적중 비율 · 호출당 평균 응답 시간
  $('usage').textContent = `읽기 ${fmt(inp(u.read))}↑${fmt(u.read.output)}↓${det(u.read)} · 쓰기 ${fmt(inp(u.write))}↑${fmt(u.write.output)}↓${det(u.write)}`;
}

function renderMemory(m) {
  $('memtext').value = m.summary || '';
  const ex = [];
  if (m.upto) ex.push(`요약된 로그 ${m.upto}줄`);
  if (m.npc_attitudes && m.npc_attitudes.length) ex.push('NPC: ' + m.npc_attitudes.join('; '));
  if (m.pl_actions && m.pl_actions.length) ex.push('PL: ' + m.pl_actions.map((p) => `${p.name}(${p.notable})`).join('; '));
  if (m.open_threads && m.open_threads.length) ex.push('미해결: ' + m.open_threads.join('; '));
  $('memextra').textContent = ex.join(' · ');
}

function renderScenario() {
  const sc = S.scenario;
  $('stitle').textContent = sc.title || '(제목 없음)';
  $('sgoal').textContent = sc.goal || '';
  const sel = $('scene'); sel.textContent = '';
  sc.scenes.forEach((s) => { const o = el('option', null, s.name || s.id); o.value = s.id; if (s.id === sc.current_scene) o.selected = true; sel.appendChild(o); });
  const cur = sc.scenes.find((s) => s.id === sc.current_scene);
  $('sdesc').textContent = cur ? cur.description : '';
}

function renderSettings() {
  $('chaos').value = S.settings.chaos; $('chaosv').textContent = S.settings.chaos;
  $('auto').checked = S.settings.auto; $('pinned').checked = S.settings.pinned;
  $('prefetch').value = S.settings.prefetch || 'advance'; $('sceneauto').value = S.settings.sceneAuto || 'off'; $('scenelinked').checked = S.settings.sceneLinked !== false; $('placeauto').checked = !!S.settings.placeAuto; $('pressure').value = S.settings.pressure || 'normal'; $('deviation').value = S.settings.deviation || 'balanced'; $('voicefix').checked = S.settings.voiceFix !== false;
}

// ---------- 시나리오 탭 (검수 화면) ----------
const txt = (x) => (typeof x === 'string' ? x : (x && x.text) || '');

function applyAnswerLocal(sc, id, answer) {
  const q = (sc.questions || []).find((x) => x.id === id); if (!q) return;
  q.answer = answer.trim();
  sc.facts = (sc.facts || []).filter((f) => f.qid !== id);
  if (q.answer) sc.facts.push({ text: `[GM 확인] ${q.text} → ${q.answer}`, qid: id, origin: 'gm' });
}
async function saveAnswer(id, answer) {
  if (D.sc) { applyAnswerLocal(D.sc, id, answer); $('sjson').value = JSON.stringify(D.sc, null, 2); renderReview(); }
  else await api('answer', { id, answer });
}

function srcBadge(n) {
  if (!n || typeof n !== 'object') return null;
  if (n.src_ok === true) return el('span', 'ok', '✓');
  if (n.src_ok === false) return el('span', 'bad', '⚠ 근거 불일치');
  return null;
}
function row(kind, node, text) {
  const t = text != null ? text : txt(node);
  const d = el('div', 'rv-item');
  d.appendChild(el('span', 'k', kind));
  d.appendChild(document.createTextNode(t + ' '));
  const b = srcBadge(node); if (b) d.appendChild(b);
  if (node && typeof node === 'object' && node.src) {
    const dt = el('details'); dt.appendChild(el('summary', null, '원문 근거'));
    dt.appendChild(el('div', 'src', '“' + node.src + '”')); d.appendChild(dt);
  }
  return d;
}
const sec = (box, title) => box.appendChild(el('div', 'rv-sec', title));

function openQuestions(sc) { return (sc.questions || []).filter((q) => !q.answer).length; }

function renderReview() {
  const sc = D.sc || S.scenario;
  const issues = D.sc ? D.issues : (S.scenarioIssues || []);
  const box = $('review'); box.textContent = '';
  box.appendChild(el('div', 'rv-head', D.sc ? '📝 초안 (아직 적용되지 않았어요)' : '✅ 현재 적용된 시나리오'));

  const qs = sc.questions || [];
  if (qs.length) {
    sec(box, `확인이 필요해요 (${openQuestions(sc)}개 미답변)`);
    qs.forEach((q) => {
      const c = el('div', 'rv-card q');
      const h = el('div');
      h.appendChild(el('span', 'sev ' + (q.severity === 'high' ? 'high' : 'low'), q.severity === 'high' ? '중요' : '참고'));
      h.appendChild(el('b', null, q.about || ''));
      c.appendChild(h);
      c.appendChild(el('div', null, q.text));
      if (q.auto) c.appendChild(el('div', 'muted small auto', '📖 원문 근거로 자동 채움: "' + q.auto.quote + '" — 틀리면 수정하세요'));
      if (q.conflict && !q.answer) c.appendChild(el('div', 'muted small', '⚠ 원문 안에서 서로 다르게 적혀 있어요: ' + q.conflict));
      const inp = el('input'); inp.value = q.answer || ''; inp.placeholder = 'GM의 결정/설명을 입력 → 사실 장부에 기록돼요';
      const btn = el('button', 'ghost', q.answer ? '수정' : '저장'); btn.onclick = () => saveAnswer(q.id, inp.value);
      c.append(inp, btn);
      box.appendChild(c);
    });
  }

  const real = issues.filter((i) => !/확인 질문이/.test(i.text));
  sec(box, `점검 결과 (${real.length}건)`);
  if (!real.length) box.appendChild(el('div', 'ok', '발견된 문제가 없어요.'));
  real.forEach((i) => {
    const d = el('div', 'rv-item');
    d.appendChild(el('span', 'sev ' + i.severity, i.severity === 'high' ? '중요' : '참고'));
    d.appendChild(document.createTextNode(i.text));
    box.appendChild(d);
  });

  sec(box, `씬 (${sc.scenes.length})`);
  sc.scenes.forEach((s) => {
    const c = el('div', 'rv-card');
    c.appendChild(el('h4', null, `${s.name || s.id}${s.id === sc.current_scene ? ' · 시작 씬' : ''}`));
    c.appendChild(row('설명', s, s.description));
    (s.clues || []).forEach((x) => c.appendChild(row('단서', x, typeof x === 'string' ? x : `${x.text}${x.how ? ' — 획득: ' + x.how : ''}`)));
    (s.exits || []).forEach((x) => c.appendChild(row('이동', x, `→ ${x.to}: ${x.condition}`)));
    if (s.default_response) c.appendChild(row('기본 응답', s.default_response));
    (s.red_herrings || []).forEach((x) => c.appendChild(row('맥거핀', x)));
    if (s.pacing_hint) c.appendChild(row('페이싱', s.pacing_hint));
    box.appendChild(c);
  });

  if ((sc.npcs || []).length) {
    sec(box, `NPC (${sc.npcs.length})`);
    sc.npcs.forEach((p) => {
      const c = el('div', 'rv-card');
      c.appendChild(el('h4', null, p.name || p.id));
      c.appendChild(row('말투', p, p.voice || '(없음)'));
      if ((p.knows || []).length) c.appendChild(row('아는 것', p.knows.join(' / ')));
      if ((p.doesnt_know || []).length) c.appendChild(row('모르는 것', p.doesnt_know.join(' / ')));
      if ((p.hides || []).length) c.appendChild(row('숨기는 것', p.hides.join(' / ')));
      if ((p.limits || []).length) c.appendChild(row('상태·제약', p.limits.join(' / ')));
      box.appendChild(c);
    });
  }

  if ((sc.handouts || []).length) {
    sec(box, `핸드아웃 (${sc.handouts.length}) — PL에게 건넬 문서·물건`);
    sc.handouts.forEach((h) => {
      const c = el('div', 'rv-card'); const sn = (sc.scenes.find((x) => x.id === h.scene) || {}).name;
      const hh = el('div', 'rv-h'); hh.appendChild(el('b', null, '📄 ' + (h.title || '핸드아웃'))); hh.appendChild(el('span', 'tag', h.kind || '기타'));
      if (sn) hh.appendChild(el('span', 'tag', sn));
      hh.appendChild(el('span', 'tag ' + (h.body ? (h.draft ? 'warn' : 'ok') : 'warn'), h.body ? (h.draft ? '초안(확인 필요)' : '원문 본문') : '본문 없음'));
      c.appendChild(hh);
      if (h.when) c.appendChild(el('div', 'muted small', '얻는 조건: ' + h.when));
      if (h.body) c.appendChild(el('div', 'small hbody', h.body.length > 160 ? h.body.slice(0, 160) + '…' : h.body));
      (h.gives || []).forEach((g) => c.appendChild(el('div', 'muted small', '알게 되는 것: ' + g)));
      box.appendChild(c);
    });
    box.appendChild(el('div', 'muted small', '본문은 진행 탭의 핸드아웃 카드에서 고치거나 다시 쓸 수 있어요.'));
  }
  if ((sc.secrets || []).length) {
    sec(box, `GM 전용 비밀 (${sc.secrets.length})`);
    sc.secrets.forEach((x) => {
      const c = el('div', 'rv-card');
      c.appendChild(row('비밀', x));
      c.appendChild(row('공개 조건', x.reveal_when || '(없음)'));
      box.appendChild(c);
    });
  }

  sec(box, `사실 장부 (${(sc.facts || []).length}) — AI가 모순 없이 쓰는 확정 사실`);
  (sc.facts || []).forEach((f) => box.appendChild(row(f.origin === 'gm' ? 'GM' : '시나리오', f)));

  const bar = $('applybar'); bar.textContent = '';
  if (D.sc) {
    const ap = el('button', null, '이 해석으로 적용 (세션 초기화)');
    ap.onclick = async () => {
      const r = await api('scenario', { scenario: D.sc, raw: D.raw });
      if (r.error) { $('smsg').className = 'err'; $('smsg').textContent = r.error; return; }
      D = { sc: null, issues: [], raw: '' };
      $('smsg').className = 'muted'; $('smsg').textContent = '적용했어요.';
    };
    const dis = el('button', 'ghost', '초안 버리기'); dis.onclick = () => { D = { sc: null, issues: [], raw: '' }; syncJson(); renderReview(); updateTabBadge(); };
    bar.append(ap, dis);
  }
  updateTabBadge();
}

function updateTabBadge() {
  const sc = D.sc || (S && S.scenario);
  const n = sc ? openQuestions(sc) : 0;
  $('tabscn').textContent = n ? `시나리오 · 질문 ${n}` : '시나리오';
}
function syncJson() { $('sjson').value = JSON.stringify(D.sc || S.scenario, null, 2); }

function renderAll() {
  $('mode').textContent = S.mock ? '목업 모드 (API 키 없음)' : `읽기 ${S.models.read} · 쓰기 ${S.models.write}`;
  $('log').textContent = ''; S.log.forEach(addMsg);
  renderScenario(); renderSettings(); renderReader(S.reader); renderCards(S.suggestions); renderHandCard(); renderHandList(); renderWhy(S.suggestions);
  renderSkipped(null); renderUsage(S.usage); renderMemory(S.memory);
  renderDetect(S.detectInfo); renderLedger(S.ledger); renderSceneHint(S.sceneHint); renderPlaceHint(S.placeHint); renderSceneMoved(S.sceneMoved);
  if (!$('raw').value) $('raw').value = S.scenarioRaw || '';
  syncJson(); renderReview(); renderProfiles(); renderIngest();
}

async function init() {
  S = await (await fetch('/api/state')).json();
  renderAll();
  showHome();
  const es = new EventSource('/api/events');
  const on = (name, fn) => es.addEventListener(name, (e) => fn(JSON.parse(e.data)));
  on('message', (m) => { S.log.push(m); addMsg(m); });
  on('fstate', (f) => { FS = f; if (MODE === 'free') renderFree(); });
  on('kstate', (k) => { KS = k; if (MODE === 'key') renderKey(); });
  on('ffix', (f) => { if (!FS) return; const m = FS.log.find((x) => x.id === f.id); if (m) { m.text = f.text; m.raw = f.raw; m.fixed = { conf: f.conf }; if (MODE === 'free') renderFree(); } });
  on('fix', (f) => {
    const m = S.log.find((x) => x.id === f.id); if (!m) return;
    m.text = f.text; if (f.raw) { m.raw = f.raw; m.fixed = { conf: f.conf }; } else { delete m.raw; delete m.fixed; }
    $('log').textContent = ''; S.log.forEach(addMsg);
  });
  on('reader', (r) => { S.reader = r; renderReader(r); kKnown(); kScen(); });
  on('suggestions', (s) => { S.suggestions = s; renderCards(s); renderWhy(s); });
  on('skipped', renderSkipped);
  on('detect', (di) => { S.detectInfo = di; renderDetect(di); });
  on('ledger', (l) => { S.ledger = l; renderLedger(l); kKnown(); });
  on('scenario', () => { kScen(); });
  on('hand', (v) => { S.hand = v; renderHand(); });
  on('scenehint', (h) => { S.sceneHint = h; renderSceneHint(h); });
  on('placehint', (h) => { S.placeHint = h; renderPlaceHint(h); });
  on('scenemoved', (m) => { S.sceneMoved = m; renderSceneMoved(m); });
  on('busy', (b) => { $('busy').hidden = !b; });
  on('usage', (u) => { S.usage = u; renderUsage(u); });
  on('memory', (m) => { S.memory = m; renderMemory(m); if (m.upto) $('memwrap').open = true; });
  on('profiles', (p) => { S.profiles = p; renderProfiles(); });
  on('settings', (s) => { S.settings = s; renderSettings(); });
  on('scenario', (sc) => { S.scenario = sc; renderScenario(); if (!D.sc) { syncJson(); renderReview(); } });
  on('issues', (i) => { S.scenarioIssues = i; if (!D.sc) renderReview(); });
  on('ingest', (g) => { S.ingest = g; renderIngest(); });
  on('reset', (st) => { S = st; HV.id = ''; HV.pin = false; SEL.idx = -1; $('raw').value = S.scenarioRaw || ''; renderAll(); });
}

// ---------- 지시문 도우미 ----------
function renderAssistNpcs() {
  const sel = $('anpc'); const npcs = (S.scenario && S.scenario.npcs) || [];
  sel.replaceChildren(...npcs.map((n) => { const o = document.createElement('option'); o.value = n.id || n.name; o.textContent = n.name; return o; }));
}
$('amode').onchange = () => { $('anpc').classList.toggle('hidden', $('amode').value !== 'npc'); if ($('amode').value === 'npc') renderAssistNpcs(); $('atext').placeholder = $('amode').value === 'handout' ? '예: 신문 기사, 사건 3일 뒤, 짧게' : '요청/방향 (비워도 됨) 예: 좀 더 긴장감 있게'; };
$('arun').onclick = async () => {
  const mode = $('amode').value;
  if ((mode === 'ask' || mode === 'handout') && !$('atext').value.trim()) { $('amsg').textContent = mode === 'handout' ? '어떤 핸드아웃인지 적어 주세요. 예: 신문 기사, 사건 3일 뒤, 짧게' : '부탁할 내용을 적어 주세요.'; return; }
  if (mode === 'handout') {
    $('amsg').className = 'muted'; $('amsg').textContent = '핸드아웃을 만드는 중… 아래 카드에 나타나요'; $('adrafts').replaceChildren();
    const r = await api('handout/make', { brief: $('atext').value });
    if (r.error) { $('amsg').className = 'err'; $('amsg').textContent = r.error; return; }
    HV.id = r.id; $('amsg').textContent = ''; renderHandCard(); $('hcard').scrollIntoView({ block: 'nearest' }); return;
  }
  $('amsg').textContent = '만드는 중…'; $('arun').disabled = true;
  const r = await api('assist', { mode, npc: mode === 'npc' ? $('anpc').value : null, text: $('atext').value, focus: focusOf() });
  $('arun').disabled = false;
  if (r.error) { $('amsg').className = 'err'; $('amsg').textContent = r.error; return; }
  $('amsg').className = 'muted'; $('amsg').textContent = r.note ? '※ ' + r.note : (r.drafts.length ? '' : '결과가 비었어요. 다시 시도해 보세요.');
  $('adrafts').replaceChildren(...r.drafts.map((d) => {
    const c = el('div', 'card');
    if (d.label) c.appendChild(el('div', 'muted', d.label));
    c.appendChild(el('div', null, d.text));
    const row = el('div', 'row2');
    const cp = el('button', 'ghost', '복사'); cp.onclick = () => { try { navigator.clipboard.writeText(d.text); cp.textContent = '복사됨'; } catch (e) { /* 무시 */ } };
    const lg = el('button', 'ghost', 'GM 발언으로 로그에 넣기'); lg.onclick = () => { api('message', { speaker: 'GM', name: '', text: d.text }); lg.disabled = true; };
    row.append(cp, lg); c.appendChild(row); return c;
  }));
};

// ---------- 성향표 ----------
function typeLine(p) { return `${p.type.code} · ${p.type.name}` + (p.type.desc ? ` — ${p.type.desc}` : ''); }
const confN = (key) => { const C = ((S.profileMeta || {}).criteria || {}); return (C.confidenceNByAxis && C.confidenceNByAxis[key]) || C.confidenceN || 15; };
const axConf = (p, key) => { const c = (p.counts || {})[key]; return c ? Math.min(1, ((c.neg || 0) + (c.pos || 0)) / confN(key)) : 0; };
function axisRow(p, a, ro) {
  const v = p.axes[a.key] || 0;
  const Lp = Math.round(50 - v / 2), Rp = 100 - Lp; // 왼쪽 극 : 오른쪽 극 비율 (빨강 : 파랑)
  const wrap = el('div', 'axis2');
  const top = el('div', 'ax-top');
  const ln = el('span', 'pole neg', `${a.neg} ${Lp}`), rn = el('span', 'pole pos', `${a.pos} ${Rp}`);
  top.append(ln, el('span', 'muted', ' : '), rn);
  if (!ro) {
    const lk = el('button', 'ghost lock', p.locks[a.key] ? '🔒' : '🔓');
    lk.onclick = () => api('profile', { action: 'lock', who: p.name, axis: a.key, lock: !p.locks[a.key] });
    top.appendChild(lk);
  }
  wrap.appendChild(top);
  // 슬라이더: 빨강/파랑 경계가 손잡이. 오른쪽으로 밀면 왼쪽 극(빨강) 비율이 커짐
  const sl = document.createElement('input'); sl.type = 'range'; sl.min = 0; sl.max = 100; sl.value = Lp; sl.className = 'ratio';
  sl.style.setProperty('--l', Lp + '%');
  sl.oninput = () => { const l = Number(sl.value); sl.style.setProperty('--l', l + '%'); ln.textContent = `${a.neg} ${l}`; rn.textContent = `${a.pos} ${100 - l}`; };
  if (ro) sl.disabled = true; else sl.onchange = () => api('profile', { action: 'axis', who: p.name, axis: a.key, value: Math.round((50 - Number(sl.value)) * 2) });
  wrap.appendChild(sl);
  const c = (p.counts || {})[a.key];
  if (c && p.role !== 'GM') wrap.appendChild(el('div', 'muted small', `${a.neg} 근거 ${c.neg || 0}회 / ${a.pos} 근거 ${c.pos || 0}회 · 확신 ${Math.round(axConf(p, a.key) * 100)}%`));
  return wrap;
}
function profCard(p, ro) {
  const defs = p.role === 'GM' ? S.profileMeta.GM_AXES : S.profileMeta.PL_AXES;
  const c = el('div', 'pcard');
  const h = el('div', 'phead');
  h.appendChild(el('b', null, p.name));
  if (!ro) {
    const conf = p.role === 'GM' ? Math.min(100, Math.round((p.count / 20) * 100)) : Math.round((defs.filter((a) => !a.sub).reduce((s, a) => s + axConf(p, a.key), 0) / 4) * 100);
    h.appendChild(el('span', 'muted', ` 확신 ${conf}%`));
    if (p.role !== 'GM') {
      const del = el('button', 'ghost', '✕'); del.title = '삭제'; del.onclick = () => { if (confirm(p.name + ' 삭제?')) api('profile', { action: 'delete', who: p.name }); };
      h.appendChild(del);
    }
    const rs = el('button', 'ghost', '초기화'); rs.onclick = () => api('profile', { action: 'reset', who: p.name });
    h.appendChild(rs);
  }
  c.appendChild(h);
  c.appendChild(el('div', 'ptype', typeLine(p)));
  if (p.type && p.type.tag) c.appendChild(el('div', 'ptag', p.type.tag));
  if (!ro && p.role !== 'GM') {
    const al = document.createElement('input'); al.className = 'alias'; al.placeholder = '별칭(쉼표로 구분, 예: PC 이름)'; al.value = (p.aliases || []).join(', ');
    al.onchange = () => api('profile', { action: 'aliases', who: p.name, list: al.value });
    c.appendChild(al);
  }
  let grp = '';
  defs.forEach((a) => {
    if (a.group && a.group !== grp) { grp = a.group; c.appendChild(el('div', 'grp', grp)); }
    c.appendChild(axisRow(p, a, ro));
  });
  if (p.evidence && p.evidence.length) {
    const d = document.createElement('details'); d.appendChild(el('summary', null, '근거 ' + p.evidence.length));
    p.evidence.slice().reverse().forEach((e) => d.appendChild(el('div', 'muted', '· ' + e.text)));
    c.appendChild(d);
  }
  return c;
}
function renderCriteria() {
  const C = (S.profileMeta || {}).criteria; if (!C || !$('critview')) return;
  const rows = [];
  S.profileMeta.PL_AXES.forEach((a) => {
    const d = C.axes[a.key]; if (!d) return;
    rows.push(el('div', 'grp', `${a.neg} ↔ ${a.pos}`), el('div', 'muted', d.desc));
    [['neg', a], ['pos', a]].forEach(([side]) => rows.push(el('div', 'small', `${a[side]}: ` + d[side].map((c) => `${c.id} ${c.text}(${c.w})`).join(' · '))));
  });
  rows.push(el('div', 'grp', '규칙'), ...(C.rules || []).map((r, i) => el('div', 'small muted', `${i + 1}. ${r}`)));
  rows.push(el('div', 'small muted', `학습 속도: ` + (C.learning || []).map((l, i, arr) => `${i ? arr[i - 1].upTo + 1 : 0}${l.upTo > 9999 ? '회~' : '~' + l.upTo + '회'} ×${l.rate}`).join(', ')));
  $('critview').replaceChildren(...rows);
}
function renderProfiles() {
  if (!S || !S.profiles) return;
  $('gmcard').replaceChildren(profCard(S.profiles.gm));
  const pls = Object.values(S.profiles.players);
  $('plcards').replaceChildren(...(pls.length ? pls.map((p) => profCard(p)) : [el('div', 'muted', '플레이어는 이름을 추가하거나 세션을 진행하면 생겨요.')]));
  const named = pls.filter((p) => p.type.code);
  $('partysum').textContent = named.length ? '파티: ' + named.map((p) => `${p.name}(${p.type.name})`).join(', ') : '';
  renderCriteria();
  const M = S.profileMeta;
  $('typetable').replaceChildren(...Object.entries(M.PL_TYPES).map(([k, v]) => el('div', null, `PL ${k} · ${v[0]} — ${v[1]}`)), ...Object.entries(M.GM_TYPES).map(([k, v]) => el('div', null, `GM ${k} · ${v[0]} — ${v[1]}`)));
}
$('newplbtn').onclick = () => { const n = $('newpl').value; if (n.trim()) { api('profile', { action: 'add', name: n }); $('newpl').value = ''; } };

// ---------- 과거 로그 성향 테스트 (칸: GM | PL1 | PL2 | … | ＋) ----------
let LC = { speakers: [], pls: [], assign: {}, results: null }, colSeq = 0;
const colLabel = (i) => 'PL' + (i + 1);
function addLogPl() { LC.pls.push({ id: 'c' + (++colSeq), name: '' }); }
for (let i = 0; i < 3; i++) addLogPl();
const speakersOf = (id) => LC.speakers.filter((s) => LC.assign[s.name] === id);

function resultCard(r) {
  if (r.error) return el('div', 'err', r.error);
  const p = { name: r.name, role: r.role, axes: r.axes, counts: r.counts || null, locks: {}, type: r.type, aliases: r.aliases,
    evidence: (r.evidence || []).map((e) => ({ text: `${e.verified ? '✓' : '⚠'} “${e.quote}” — ${e.why}` })) };
  const c = profCard(p, true);
  if (r.summary) c.appendChild(el('div', 'muted', r.summary));
  if (r.role !== 'GM') c.appendChild(el('div', 'muted small', `기준 신호 ${r.hits || 0}건` + (r.unverified ? ` · 인용 불일치 ${r.unverified}건 ⚠` : '')));
  const low = (r.role === 'GM' ? S.profileMeta.GM_AXES : S.profileMeta.PL_AXES).filter((a) => (r.confidence[a.key] || 0) < 0.3).map((a) => `${a.neg}↔${a.pos}`);
  if (low.length) c.appendChild(el('div', 'muted', '신뢰 낮아 적용 제외: ' + low.join(', ')));
  return c;
}
function renderLogCols() {
  const wrap = $('logcols'); wrap.replaceChildren();
  [{ id: 'GM', gm: true }, ...LC.pls].forEach((c, i) => {
    const col = el('div', 'lcol'), head = el('div', 'lhead');
    if (c.gm) head.appendChild(el('b', null, 'GM'));
    else {
      const inp = document.createElement('input'); inp.placeholder = colLabel(i - 1); inp.value = c.name;
      inp.oninput = () => { c.name = inp.value; }; inp.onchange = () => renderSpeakers();
      const x = el('button', 'ghost', '✕'); x.title = '이 칸 삭제';
      x.onclick = () => { LC.pls = LC.pls.filter((q) => q !== c); Object.keys(LC.assign).forEach((k) => { if (LC.assign[k] === c.id) LC.assign[k] = ''; }); LC.results = null; $('logapply').classList.add('hidden'); renderLogCols(); renderSpeakers(); };
      head.append(inp, x);
    }
    col.appendChild(head);
    speakersOf(c.id).forEach((s) => col.appendChild(el('div', 'chip', `${s.name} (${s.lines}줄)`)));
    if (LC.results && LC.results[c.id]) col.appendChild(resultCard(LC.results[c.id]));
    wrap.appendChild(col);
  });
  const plus = el('button', 'ghost plus', '＋'); plus.title = 'PL 칸 추가';
  plus.onclick = () => { if (LC.pls.length < 8) { addLogPl(); renderLogCols(); renderSpeakers(); } };
  wrap.appendChild(plus);
}
function renderSpeakers() {
  $('speakers').replaceChildren(...LC.speakers.map((s) => {
    const row = el('div', 'fact');
    row.appendChild(el('span', null, `${s.name} (${s.lines}줄)`));
    const sel = document.createElement('select');
    [['', '제외'], ['GM', 'GM'], ...LC.pls.map((p, i) => [p.id, p.name || colLabel(i)])].forEach(([v, t]) => {
      const o = document.createElement('option'); o.value = v; o.textContent = t; if (v === (LC.assign[s.name] || '')) o.selected = true; sel.appendChild(o);
    });
    sel.onchange = () => { LC.assign[s.name] = sel.value; LC.results = null; $('logapply').classList.add('hidden'); renderLogCols(); };
    row.appendChild(sel); return row;
  }));
}
renderLogCols();

$('logparse').onclick = async () => {
  const r = await api('log/parse', { text: $('logtext').value });
  LC.results = null; LC.assign = {}; $('logapply').classList.add('hidden');
  if (!r.speakers || !r.speakers.length) { $('logmsg').textContent = '화자를 찾지 못했어요. "이름: 대사" 형식인지 확인하세요.'; LC.speakers = []; $('logrun').classList.add('hidden'); renderLogCols(); renderSpeakers(); return; }
  LC.speakers = r.speakers; // 처음에는 모두 '제외' — GM이 직접 칸에 배정
  $('logmsg').textContent = `${r.total}개 발언, ${r.speakers.length}명. 모두 제외 상태예요. 화자마다 GM/PL 칸을 골라 주세요. 한 사람이 여러 이름을 썼다면 같은 칸으로 모아 주세요.`;
  renderLogCols(); renderSpeakers(); $('logrun').classList.remove('hidden');
};
$('logrun').onclick = async () => {
  const groups = [];
  const gm = speakersOf('GM'); if (gm.length) groups.push({ id: 'GM', name: 'GM', role: 'GM', speakers: gm.map((s) => s.name) });
  LC.pls.forEach((c) => { const sp = speakersOf(c.id); if (sp.length) groups.push({ id: c.id, name: c.name.trim() || sp[0].name, role: 'PL', speakers: sp.map((s) => s.name) }); });
  if (!groups.length) { $('logmsg').textContent = '배정된 화자가 없어요.'; return; }
  $('logmsg').textContent = 'AI가 로그를 분석하는 중…'; $('logrun').disabled = true;
  const r = await api('log/analyze', { text: $('logtext').value, groups });
  $('logrun').disabled = false;
  LC.results = Object.fromEntries((r.results || []).map((x) => [x.id, x]));
  const ok = (r.results || []).filter((x) => !x.error);
  $('logmsg').textContent = ok.length ? '분석 완료. 칸별 결과를 검토하고 적용하세요. (✓ 인용 확인됨 / ⚠ 로그에서 확인 안 됨)' : '분석에 실패했어요.';
  $('logapply').classList.toggle('hidden', !ok.length);
  renderLogCols();
};
$('logapply').onclick = async () => {
  await api('profiles-import', { items: Object.values(LC.results || {}).filter((x) => !x.error) });
  $('logmsg').textContent = '성향표에 적용했어요. (잠긴 축·신뢰 낮은 축은 제외)';
  $('logapply').classList.add('hidden');
};

// ---------- 사이트 연결 (CCFOLIA / Roll20) ----------
const SKIP_KO = { channel: '채널', system: '시스템', whisper: '귓속말', dice: '주사위', ooc: '잡담', empty: '빈 줄' };
function renderIngest() {
  const g = S && S.ingest; if (!g) return;
  const sec = g.lastAt ? Math.max(0, Math.round((Date.now() - g.lastAt) / 1000)) : null;
  const ago = sec == null ? '' : sec < 90 ? `${sec}초 전` : `${Math.round(sec / 60)}분 전`;
  $('ingstat').textContent = g.count ? `${g.site || '사이트'} · 수신 ${g.count}건 · ${ago}` : '아직 수신 없음';
  $('ingstat').classList.toggle('busy', !!g.count && sec != null && sec < 90);
  const cfg = g.cfg || {};
  if (document.activeElement !== $('ingch')) $('ingch').value = cfg.channels || '';
  if (document.activeElement !== $('ingfv')) $('ingfv').value = cfg.foundry || '';
  $('ingscript').href = '/ingest/gm-assistant.user.js' + (cfg.foundry ? '?foundry=' + encodeURIComponent(cfg.foundry) : '');
  $('ingdice').checked = cfg.dice !== false; $('ingooc').checked = cfg.ooc === 'skip';
  $('ingnames').replaceChildren(...(g.names || []).map((n) => {
    const row = el('div', 'ingrow'); row.appendChild(el('b', null, n.name)); row.appendChild(el('span', 'muted', n.n + '줄'));
    const sel = document.createElement('select');
    [['GM', 'GM'], ['PL', 'PL'], ['ignore', '무시']].forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); });
    sel.value = n.role;
    sel.onchange = () => api('ingest/role', { name: n.name, role: sel.value, remap: true });
    row.appendChild(sel); return row;
  }));
  const sk = Object.entries(g.skippedBy || {}).map(([k, v]) => `${SKIP_KO[k] || k} ${v}`).join(', ');
  $('ingskip').textContent = (g.noGM ? '⚠ GM으로 지정된 이름이 없어요. 위에서 GM의 이름을 GM으로 바꾸세요. (그때까지 AI 자동 호출은 쉬어요)  ' : '') + (g.skipped ? `건너뜀 ${g.skipped}건 (${sk || '무시한 화자'})` : '');
  $('ingskip').className = g.noGM ? 'err' : 'muted';
}
$('ingfv').onchange = () => api('ingest/settings', { foundry: $('ingfv').value.trim() });
$('ingch').onchange = () => api('ingest/settings', { channels: $('ingch').value });
$('ingdice').onchange = () => api('ingest/settings', { dice: $('ingdice').checked });
$('ingooc').onchange = () => api('ingest/settings', { ooc: $('ingooc').checked ? 'skip' : 'keep' });
setInterval(() => { if (S && S.ingest && S.ingest.count) renderIngest(); }, 5000); // "N초 전" 갱신

// ---------- 과거 로그 재생 테스트 ----------
const RP = { speakers: [], roles: {}, alias: {}, since: 0, poll: null, view: null, cards: new Map() };
$('repfile').onchange = async (e) => { const f = e.target.files[0]; if (f) { $('replog').value = await f.text(); e.target.value = ''; } };
$('repparse').onclick = async () => {
  const r = await api('log/parse', { text: $('replog').value });
  if (!r.speakers || !r.speakers.length) { $('repmsg').className = 'err'; $('repmsg').textContent = '화자를 찾지 못했어요. "이름 : 대사" 형식인지 확인하세요.'; $('repopts').classList.add('hidden'); return; }
  RP.speakers = r.speakers; RP.roles = Object.fromEntries(r.speakers.map((s) => [s.name, ''])); RP.alias = {}; // 처음에는 모두 '제외' — 직접 고른다
  $('repmsg').className = 'muted'; $('repmsg').textContent = `${r.total}줄, ${r.speakers.length}명. 모두 "제외" 상태예요. 화자마다 GM/PL을 골라 주세요. 같은 사람이 이름을 여러 개 썼다면 PL 옆 "캐릭터" 칸에서 하나로 묶으세요. 제외한 사람의 줄은 건너뛰어요.`;
  repRenderSpeakers();
  $('repto').placeholder = String(r.total);
  $('repopts').classList.remove('hidden');
  repFillScenes();
};
function repRenderSpeakers() {
  const known = Object.keys((S && S.profiles && S.profiles.players) || {}); // 이미 성향표에 있는 플레이어
  $('repspk').replaceChildren(...RP.speakers.map((s) => {
    const row = el('div', 'spkrow'); row.appendChild(el('span', null, `${s.name} (${s.lines}줄)`));
    const sel = document.createElement('select');
    [['', '제외'], ['GM', 'GM'], ['PL', 'PL']].forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; sel.appendChild(o); });
    sel.value = RP.roles[s.name] || '';
    const al = document.createElement('select'); al.title = '같은 사람이 다른 이름으로도 말했다면 하나로 묶어요';
    const opts = [['', '캐릭터: 그대로']]; const seen = new Set();
    known.filter((n) => n !== s.name).forEach((n) => { seen.add(n); opts.push([n, n]); });
    RP.speakers.filter((x) => x.name !== s.name && !seen.has(x.name)).forEach((x) => opts.push([x.name, x.name + ' (이 로그)']));
    opts.forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; al.appendChild(o); });
    al.value = RP.alias[s.name] || '';
    al.classList.toggle('hidden', sel.value !== 'PL');
    sel.onchange = () => { RP.roles[s.name] = sel.value; if (sel.value !== 'PL') delete RP.alias[s.name]; al.classList.toggle('hidden', sel.value !== 'PL'); if (sel.value !== 'PL') al.value = ''; };
    al.onchange = () => { if (al.value) RP.alias[s.name] = al.value; else delete RP.alias[s.name]; };
    row.appendChild(sel); row.appendChild(al); return row;
  }));
}
function repFillScenes() {
  const sel = $('repscene'); const keep = sel.value;
  sel.replaceChildren(...((S.scenario && S.scenario.scenes) || []).map((sc, i) => { const o = document.createElement('option'); o.value = sc.id; o.textContent = (sc.name || sc.id) + (i === 0 ? ' (첫 씬)' : ''); return o; }));
  if (keep) sel.value = keep;
}
async function repStart(confirmed) {
  if (!Object.values(RP.roles).includes('GM')) { $('repmsg').className = 'err'; $('repmsg').textContent = '⚠ GM으로 지정한 화자가 없어요. GM의 이름을 GM으로 골라 주세요.'; return; }
  const r = await api('replay/start', { text: $('replog').value, roles: RP.roles, alias: RP.alias, from: $('repfrom').value, to: $('repto').value, every: $('repevery').value, cap: $('repcap').value, delay: $('repdelay').value, scene: $('repscene').value, autoScene: $('repscn').checked, learn: $('replearn').checked, flow: $('repflow').checked, keepProfiles: $('repprof').checked, confirmed });
  if (r.error) { $('repmsg').className = 'err'; $('repmsg').textContent = r.error; return; }
  if (r.confirm) { if (confirm(r.confirm)) return repStart(true); return; }
  RP.since = 0; RP.cards = new Map(); $('replist').replaceChildren(); $('repsum').textContent = '';
  repWatch();
}
$('repstart').onclick = () => repStart(false);
$('reppause').onclick = async () => { const v = RP.view; await api(v && v.status === 'paused' ? 'replay/resume' : 'replay/pause'); repTick(); };
$('repstop').onclick = async () => { await api('replay/stop'); repTick(); };
$('repdone').onclick = async () => { if (!confirm('재생 전 세션으로 되돌릴까요? (결과 기록은 내려받을 수 있게 남아요)')) return; const r = await api('replay/finish', { restore: true }); $('repmsg').className = r.error ? 'err' : 'muted'; $('repmsg').textContent = r.error || '원래 세션으로 복원했어요.'; repTick(); };
$('repkeep').onclick = async () => { const r = await api('replay/finish', { restore: false }); $('repmsg').className = r.error ? 'err' : 'muted'; $('repmsg').textContent = r.error || '재생한 세션 상태를 그대로 두었어요. 되돌리려면 저장 탭의 "자동백업"을 불러오세요.'; repTick(); };
function repWatch() { clearInterval(RP.poll); repTick(); RP.poll = setInterval(repTick, 400); }
async function repEnter() { repFillScenes(); const v = await api('replay/status', { since: 0 }); if (v.status !== 'none') { RP.since = 0; RP.cards = new Map(); $('replist').replaceChildren(); repRender(v); if (v.status === 'running' || v.status === 'paused') repWatch(); } }
async function repTick() {
  let v; try { v = await api('replay/status', { since: RP.since }); } catch (e) { return; }
  repRender(v);
  if (v.status !== 'running' && v.status !== 'paused') clearInterval(RP.poll);
}
const fmtMs = (ms) => { const t = Math.round(ms / 1000); return t >= 60 ? `${Math.floor(t / 60)}분 ${t % 60}초` : `${t}초`; };
const kk = (n) => (n >= 1000 ? (n / 1000).toFixed(1) + 'k' : String(n));
const RATE_KO = { good: '좋음', ok: '보통', bad: '별로' };
function repRender(v) {
  RP.view = v;
  const live = v.status === 'running' || v.status === 'paused';
  $('repctl').classList.toggle('hidden', !live);
  $('repend').classList.toggle('hidden', live || v.status === 'none');
  $('repdone').classList.toggle('hidden', !v.restorable); $('repkeep').classList.toggle('hidden', !v.restorable);
  $('reppause').textContent = v.status === 'paused' ? '이어서 재생' : '일시정지';
  $('repstart').disabled = live;
  if (v.status === 'none') { $('repstat').textContent = ''; return; }
  $('repbari').style.width = (v.total ? Math.round(100 * v.pos / v.total) : 0) + '%';
  $('repbar').classList.toggle('run', v.status === 'running');
  const ud = (a) => { const b = []; if (a[2] != null) b.push('캐시 ' + a[2] + '%'); if (a[3] != null) b.push((a[3] / 1000).toFixed(1) + '초'); return b.length ? ` (${b.join(' · ')})` : ''; };
  const label = { running: '재생 중', paused: '일시정지', done: '끝남', stopped: '멈춤', error: '오류로 멈춤' }[v.status] || v.status;
  $('repstat').className = v.status === 'error' ? 'err' : 'muted';
  $('repstat').textContent = `${label}${v.thinking && v.status === 'running' ? ' (' + v.thinking + '…)' : ''} · ${v.pos}/${v.total}줄 · AI 호출 ${v.aiRuns}/${v.cap}회 · 경과 ${fmtMs(v.elapsed)} · 읽기 ${kk(v.usage.read[0])}↑${kk(v.usage.read[1])}↓${ud(v.usage.read)} · 쓰기 ${kk(v.usage.write[0])}↑${kk(v.usage.write[1])}↓${ud(v.usage.write)}${v.learn ? ` · 사례 +${v.cases || 0}건` : ''}${v.note ? ' · ' + v.note : ''}${v.error ? ' · ' + v.error : ''}`;
  repSummary(v.stats);
  (v.records || []).forEach((r, k) => { const idx = RP.since + k; $('replist').appendChild(repCard(r, idx)); });
  RP.since = v.recordCount;
}
function repSummary(st) {
  if (!st) return;
  const parts = [`AI 선택지 ${st.aiRuns}회${st.aiErrors ? ` (오류 ${st.aiErrors})` : ''}`, `GM 진행 감지 ${st.gmBursts}회`];
  if (st.adoptRate != null) parts.push(`선택지 적중률 ${st.adoptRate}% (GM이 진행한 ${st.adopted + st.own}장면 중 ${st.adopted}장면이 제시한 선택지와 비슷: 그대로 ${st.exact} / 변형 ${st.modified} / 일부 ${st.partial})`);
  if (st.bySlot) { const sl = { safe: '안전', advance: '전진', hint: '힌트', twist: '변주' }; const bs = Object.keys(sl).filter((k) => st.bySlot[k].offered).map((k) => `${sl[k]} ${st.bySlot[k].adopted}/${st.bySlot[k].offered}`); if (bs.length) parts.push('칸별 채택 ' + bs.join(' · ')); const ci = Object.keys(sl).filter((k) => st.bySlot[k].ci).map((k) => `${sl[k]} ${st.bySlot[k].ci[0]}~${st.bySlot[k].ci[1]}%`); if (ci.length) parts.push('95% 구간 ' + ci.join(' · ')); }
  if (st.callCheck && st.callCheck.n) parts.push(`채택 0 호출 ${st.callCheck.own + st.callCheck.none}/${st.callCheck.n} (${st.callCheck.zeroPct}%)`);
  if (st.affinityCheck && st.affinityCheck.n) parts.push(`호감도 최고 채택 ${st.affinityCheck.topHit}/${st.affinityCheck.n} (무작위 ${st.affinityCheck.topChance})`);
  if (st.calibration && st.calibration.n) parts.push(`적합도 점검 Brier ${st.calibration.brier}` + (st.calibration.bins.length ? ' (' + st.calibration.bins.map((b) => `${b.lo}~${b.hi}%: 예상 ${b.pred}/실제 ${b.obs}%`).join(', ') + ')' : ''));
  if (st.rated) parts.push(`내 평가 좋음 ${st.good} · 보통 ${st.ok} · 별로 ${st.bad}`);
  $('repsum').textContent = parts.join(' · ');
}
function repCard(r, idx) {
  const c = el('div', 'repcard');
  if (r.k === 'detect') {
    const hit = r.kind === 'adopt' && r.applied;
    const d = el('div', 'repdet' + (hit ? ' hit' : ''));
    const kind = { adopt: `선택지 ${r.option_index + 1}「${r.option_title || ''}」 ${{ exact: '그대로', modified: '변형', partial: '일부' }[r.degree] || ''}과 비슷`, own: 'GM이 직접 진행', chat: '진행과 무관한 말', error: 'AI 감지 실패' }[r.kind] || r.kind;
    d.textContent = `[${r.i}줄] GM 발화: ${kind} (확신 ${Math.round((r.confidence || 0) * 100)}%${r.applied ? '' : ', 보류'}) — ${r.text.slice(0, 90)}`;
    return d;
  }
  c.appendChild(el('div', 'ctitle', `[${r.i}줄 직후] AI 선택지 · 씬 ${r.scene}`));
  if (r.reason) c.appendChild(el('div', 'repwhy', '호출 이유: ' + r.reason));
  (r.lines || []).forEach((l) => c.appendChild(el('div', 'q', l)));
  if (r.reader) c.appendChild(el('div', 'muted', `읽기: ${r.reader.situation || '-'} (진행도 ${r.reader.progress}% · ${r.reader.mood || '-'} · 반복 ${r.reader.repeat})`));
  if (r.error) c.appendChild(el('div', 'err', '오류: ' + r.error));
  else if (!r.options) c.appendChild(el('div', 'muted', '선택지 생략 (' + (({ pc: 'PC끼리 대화', solo: '혼잣말', chat: '잡담/OOC' })[r.kind] || '응답 불필요로 판단') + ')'));
  (r.options || []).forEach((o, n) => { const b = el('div', 'repopt'); b.appendChild(el('div', null, `${n + 1}. ${o.title} 적합도 ${o.fit}%`)); b.appendChild(el('div', 'reason', o.narration.slice(0, 200))); c.appendChild(b); });
  if (r.next_gm && r.next_gm.length) { c.appendChild(el('div', 'muted', '실제 GM의 다음 진행:')); r.next_gm.forEach((t) => c.appendChild(el('div', 'q', t.slice(0, 200)))); }
  if (r.options) {
    const row = el('div', 'ratebtns');
    Object.entries(RATE_KO).forEach(([v, t]) => {
      const b = el('button', 'ghost', t); if (r.rating === v) b.classList.add('on');
      b.onclick = async () => { const nv = r.rating === v ? '' : v; const res = await api('replay/rate', { idx, rating: nv }); if (res.error) return; r.rating = nv; row.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x.textContent === RATE_KO[nv])); repSummary(res.stats); };
      row.appendChild(b);
    });
    c.appendChild(row);
  }
  return c;
}

// ---------- 저장 / 불러오기 (성향표·세션·시나리오를 한 파일로) ----------
const PART_LABEL = { profiles: '성향표', session: '세션', scenario: '시나리오' };
const KIND_LABEL = { bundle: '', profiles: '성향표', sessions: '세션', scenarios: '시나리오' }; // 이전 개별 저장본 표시용
function savMsg(t, err) { const m = $('savmsg'); m.textContent = t || ''; m.className = err ? 'err' : 'muted'; }
async function savCall(path, body) {
  try {
    let r = await api(path, body);
    if (r && r.confirm) { if (!confirm(r.confirm)) return null; r = await api(path, { ...body, confirm: true }); }
    if (r && r.error) { savMsg(r.error, true); return null; }
    return r;
  } catch (e) { savMsg('요청 실패: ' + e.message, true); return null; }
}
const fmtTime = (t) => (t ? new Date(t).toLocaleString('ko-KR', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : '');
function savSummary(it) {
  const m = it.meta || {};
  if (m.broken) return '읽을 수 없는 파일';
  const out = [];
  if (it.parts.includes('profiles')) out.push(`성향표 ${(m.players || []).length}명`);
  if (it.parts.includes('session')) out.push(`세션 로그 ${m.lines || 0}줄`);
  if (it.parts.includes('scenario')) out.push(`시나리오 ${m.scenario || m.title || ''}`.trim());
  return out.join(' · ');
}
function loadPanel(it) {
  const box = el('div', 'loadpanel');
  const checks = {};
  it.parts.forEach((p) => {
    const lb = el('label', 'chk'); const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = true; checks[p] = cb;
    lb.append(cb, document.createTextNode(' ' + PART_LABEL[p])); box.appendChild(lb);
  });
  const mode = document.createElement('select');
  [['merge', '성향표: 합쳐서'], ['replace', '성향표: 전체 교체']].forEach(([v, t]) => { const o = document.createElement('option'); o.value = v; o.textContent = t; mode.appendChild(o); });
  const syncMode = () => { mode.classList.toggle('hidden', !(checks.profiles && checks.profiles.checked)); };
  if (checks.profiles) { checks.profiles.onchange = syncMode; box.appendChild(mode); syncMode(); }
  const go = el('button', null, '적용');
  go.onclick = async () => {
    const parts = Object.keys(checks).filter((p) => checks[p].checked);
    const r = await savCall('saves/load', { kind: it.kind, name: it.name, parts, mode: mode.value });
    if (r) { savMsg(r.message); box.classList.add('hidden'); renderSaves(); }
  };
  box.appendChild(go);
  return box;
}
async function renderSaves() {
  let L;
  try { L = await (await fetch('/api/saves/list')).json(); } catch (e) { return savMsg('목록을 불러오지 못했어요', true); }
  const wrap = $('savcols'); wrap.replaceChildren();
  const box = el('div', 'savbox');
  const row = el('div', 'row2');
  const inp = document.createElement('input'); inp.placeholder = '저장 이름'; inp.value = ((S && S.scenario && S.scenario.title) || '저장') + ' ' + new Date().toISOString().slice(0, 10);
  const sv = el('button', null, '저장');
  sv.onclick = async () => { const r = await savCall('saves/save', { name: inp.value }); if (r) { savMsg(r.message); renderSaves(); } };
  row.append(inp, sv); box.appendChild(row);
  box.appendChild(el('div', 'muted small', '지금의 성향표 · 세션 · 시나리오가 한 파일로 저장돼요.'));
  const up = el('label', 'ghost upl', '파일 올리기');
  const fi = document.createElement('input'); fi.type = 'file'; fi.accept = '.json,application/json'; fi.hidden = true;
  fi.onchange = async () => {
    const f = fi.files[0]; fi.value = ''; if (!f) return;
    if (f.size > 5 * 1024 * 1024) return savMsg('파일이 너무 커요 (5MB 초과)', true);
    let obj; try { obj = JSON.parse(await f.text()); } catch (e) { return savMsg('JSON 파일이 아니에요', true); }
    const r = await savCall('saves/upload', { file: obj, filename: f.name });
    if (r) { savMsg(r.message); renderSaves(); }
  };
  up.appendChild(fi); box.appendChild(up);
  const list = el('div', 'savlist');
  const items = L.items || [];
  if (!items.length) list.appendChild(el('div', 'muted small', '저장된 항목이 없어요.'));
  items.forEach((it) => {
    const r = el('div', 'savitem');
    const title = it.auto ? '자동백업 (불러오기 직전 상태)' : (KIND_LABEL[it.kind] ? `[${KIND_LABEL[it.kind]}] ` : '') + it.name;
    r.appendChild(el('div', null, title));
    r.appendChild(el('div', 'muted small', [fmtTime(it.savedAt), savSummary(it)].filter(Boolean).join(' · ')));
    const bt = el('div', 'row2');
    const panel = it.parts.length ? loadPanel(it) : null;
    if (panel) panel.classList.add('hidden');
    const ld = el('button', 'ghost', '불러오기'); ld.onclick = () => { if (panel) panel.classList.toggle('hidden'); };
    const dl = el('a', 'ghost btnlink', '다운로드'); dl.href = `/api/saves/download?kind=${it.kind}&name=${encodeURIComponent(it.name)}`; dl.setAttribute('download', '');
    const del = el('button', 'ghost', '삭제'); del.onclick = async () => { if (!confirm(`"${it.name}"을(를) 삭제할까요?`)) return; const x = await savCall('saves/delete', { kind: it.kind, name: it.name }); if (x) { savMsg('삭제했어요'); renderSaves(); } };
    if (panel) bt.appendChild(ld);
    bt.append(dl, del); r.appendChild(bt); if (panel) r.appendChild(panel); list.appendChild(r);
  });
  box.appendChild(list); wrap.appendChild(box);
}


// ---------- 사례집 / GM 스타일 노트 ----------
let CAS = { items: [], settings: {}, situations: [], notes: [], slotKo: {}, scenario: '' };
const casGet = () => fetch('/api/cases').then((r) => r.json());
async function casEnter() {
  try { CAS = await casGet(); } catch (e) { $('casmsg').textContent = '불러오지 못했어요: ' + e.message; return; }
  $('casinject').value = String(CAS.settings.inject); $('cascope').value = CAS.settings.scope;
  const fs = $('casfsit'), keep = fs.value;
  fs.innerHTML = ''; fs.appendChild(Object.assign(el('option', null, '상황 전체'), { value: '' }));
  CAS.situations.forEach((s) => fs.appendChild(Object.assign(el('option', null, s.label), { value: s.id })));
  fs.value = keep;
  const sc = $('casfsc'), keep2 = sc.value, names = [...new Set(CAS.items.map((x) => x.scenario).filter(Boolean))];
  sc.innerHTML = ''; sc.appendChild(Object.assign(el('option', null, '시나리오 전체'), { value: '' }));
  names.forEach((n) => sc.appendChild(Object.assign(el('option', null, n), { value: n })));
  sc.value = names.includes(keep2) ? keep2 : '';
  casRenderNotes(); casRenderList(); flowEnter();
}
function casRenderNotes() {
  const box = $('casnotes'); box.innerHTML = '';
  CAS.notes.forEach((n, i) => {
    const r = el('div', 'cnote');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = n.on; cb.onchange = () => { n.on = cb.checked; };
    const ta = el('textarea'); ta.rows = 2; ta.value = n.text; ta.oninput = () => { n.text = ta.value; };
    const del = el('button', 'ghost', '✕'); del.onclick = () => { CAS.notes.splice(i, 1); casRenderNotes(); };
    r.append(cb, ta, del); box.appendChild(r);
  });
}
$('casnoteadd').onclick = () => { CAS.notes.push({ id: '', text: '', on: true }); casRenderNotes(); };
$('casnotesave').onclick = async () => {
  const r = await api('cases/notes', { notes: CAS.notes });
  CAS.notes = r.notes || CAS.notes; casRenderNotes(); $('casnotemsg').textContent = `저장했어요 (켜진 노트 ${CAS.notes.filter((n) => n.on).length}개)`;
};
const casVisible = () => {
  const sit = $('casfsit').value, sc = $('casfsc').value, src = $('casfsrc').value, q = $('casfq').value.trim();
  return CAS.items.filter((x) => (!sit || x.sit === sit) && (!sc || x.scenario === sc) && (!src || x.src === src) && (!q || (x.situation + x.chosen + x.gm).includes(q)));
};
function casRenderList() {
  const vis = casVisible(), box = $('caslist'); box.innerHTML = '';
  $('cascount').textContent = `${vis.length} / ${CAS.items.length}건`;
  const label = (id) => (CAS.situations.find((s) => s.id === id) || { label: id }).label;
  vis.slice(0, 200).forEach((x) => {
    const c = el('div', 'ccase' + (x.on ? '' : ' off'));
    const top = el('div', 'ctop');
    const cb = el('input'); cb.type = 'checkbox'; cb.checked = x.on; cb.title = '참고·집계에 쓰기';
    cb.onchange = async () => { x.on = cb.checked; await api('cases/patch', { id: x.id, on: x.on }); c.classList.toggle('off', !x.on); };
    const sel = el('select'); CAS.situations.forEach((s) => sel.appendChild(Object.assign(el('option', null, s.label), { value: s.id }))); sel.value = x.sit;
    sel.onchange = async () => { x.sit = sel.value; await api('cases/patch', { id: x.id, sit: x.sit }); };
    top.append(cb, sel, el('span', null, x.slot ? `선택: ${CAS.slotKo[x.slot] || x.slot}칸` : (x.miss ? '직접 진행' : '')), el('span', null, x.src === 'replay' ? '재생' : '실제'), el('span', null, x.scenario || ''));
    const del = el('button', 'ghost', '삭제'); del.onclick = async () => { await api('cases/delete', { id: x.id }); CAS.items = CAS.items.filter((y) => y.id !== x.id); casRenderList(); };
    top.appendChild(del);
    c.appendChild(top);
    const line = (k, v, cls) => { if (!v) return; const d = el('div', 'cline' + (cls ? ' ' + cls : '')); d.appendChild(el('b', null, k)); d.appendChild(document.createTextNode(v)); c.appendChild(d); };
    line('상황', x.situation); line('선택', x.chosen); line('GM 대처', x.gm, x.miss ? 'miss' : '');
    box.appendChild(c);
  });
  if (vis.length > 200) box.appendChild(el('div', 'muted', `… 앞 200건만 보여요 (나머지 ${vis.length - 200}건은 검색·필터로 좁혀 보세요)`));
}
['casfsit', 'casfsc', 'casfsrc'].forEach((id) => { $(id).onchange = casRenderList; });
$('casfq').oninput = casRenderList;
$('casinject').onchange = () => api('cases/settings', { inject: $('casinject').value });
$('cascope').onchange = () => api('cases/settings', { scope: $('cascope').value });
async function casBulk(action) {
  const vis = casVisible(); if (!vis.length) return;
  if (action === 'delete' && !confirm(`보이는 ${vis.length}건을 삭제할까요? 되돌릴 수 없어요. (먼저 "사례집 내보내기"로 백업해 두면 안전해요)`)) return;
  await api('cases/bulk', { action, ids: vis.map((x) => x.id) }); casEnter();
}
$('casallon').onclick = () => casBulk('on'); $('casalloff').onclick = () => casBulk('off'); $('casalldel').onclick = () => casBulk('delete');
$('casimp').onchange = async (e) => {
  const f = e.target.files[0]; if (!f) return;
  try {
    const r = await api('cases/import', { file: JSON.parse(await f.text()) });
    $('casmsg').className = r.error ? 'err' : 'muted';
    $('casmsg').textContent = r.error ? r.error : `가져왔어요: 사례 ${r.added}건 추가(중복 ${r.skipped}건 건너뜀)` + (r.noteAdded ? `, 스타일 노트 ${r.noteAdded}개 추가` : '');
    casEnter();
  } catch (err) { $('casmsg').className = 'err'; $('casmsg').textContent = '파일을 읽을 수 없어요: ' + err.message; }
  e.target.value = '';
};

// ---------- 이벤트 ----------

// ---------- 첫 화면 / 모드 ----------
let MODE = '';
const MODE_TABS = { gm: ['play', 'scn', 'prof', 'rep', 'cas', 'set', 'sav'], free: [], log: [], key: [] };
const MODE_TITLE = { gm: '🎲 GM 어시스턴스', free: '💬 자유 모드', log: '📊 로그 성향 분석', key: '🤖 KEY 앱 AI' };
function showHome() {
  MODE = ''; $('gmstart').classList.add('hidden');
  $('home').classList.remove('hidden');
  let last = ''; try { last = localStorage.getItem('lastMode') || ''; } catch { /* 저장소 없음 */ }
  document.querySelectorAll('#homecards .hcard').forEach((c) => { c.querySelector('i').textContent = c.dataset.mode === last ? '마지막 사용' : ''; });
}
function setMode(m) {
  MODE = m;
  try { localStorage.setItem('lastMode', m); } catch { /* 무시 */ }
  api('mode', { mode: m });
  $('home').classList.add('hidden');
  $('homebtn').classList.remove('hidden');
  $('apptitle').textContent = MODE_TITLE[m];
  const gm = m === 'gm';
  $('tabs').classList.toggle('hidden', !gm);
  document.querySelectorAll('#tabs button').forEach((b) => b.classList.toggle('hidden', !MODE_TABS.gm.includes(b.dataset.tab)));
  ['play', 'scn', 'prof', 'log', 'rep', 'cas', 'set', 'sav', 'free', 'key'].forEach((t) => { const e = $('tab-' + t); if (e) e.classList.add('hidden'); });
  if (gm) { const on = document.querySelector('#tabs button.on') || document.querySelector('#tabs button[data-tab="play"]'); const t = MODE_TABS.gm.includes(on.dataset.tab) ? on : document.querySelector('#tabs button[data-tab="play"]'); t.click(); }
  else $('tab-' + m).classList.remove('hidden');
  $('busy').hidden = true; $('usage').classList.toggle('hidden', !gm); $('mode').classList.toggle('hidden', !gm);
  if (m === 'free') { api('free/reset', {}).then(loadFree); } // 자유 모드는 들어갈 때마다 대화·기억·제안을 비우고 시작(프리셋·설정·용어는 유지)
  if (m === 'key') loadKey();
  if (gm) showGmStart(); // GM 어시스턴스는 들어갈 때마다 시작 화면(불러오기/새 작성)부터
}
// ---------- GM 어시스턴스 시작 화면 ----------
function gsMsg(t, err) { const m = $('gsmsg'); m.textContent = t || ''; m.className = err ? 'err' : 'muted'; }
function gsClose(tab) { $('gmstart').classList.add('hidden'); const b = document.querySelector(`#tabs button[data-tab="${tab}"]`); if (b) b.click(); }
async function gsLoad(it, parts) {
  gsMsg('');
  try {
    let r = await api('saves/load', { kind: it.kind, name: it.name, parts });
    if (r && r.confirm) { if (!confirm(r.confirm)) return; r = await api('saves/load', { kind: it.kind, name: it.name, parts, confirm: true }); }
    if (r && r.error) return gsMsg(r.error, true);
    gsClose('play');
  } catch (e) { gsMsg('요청 실패: ' + e.message, true); }
}
async function showGmStart() {
  $('gmstart').classList.remove('hidden'); gsMsg(''); $('gslistbox').classList.add('hidden');
  const sc = S && S.scenario, lines = (S && S.log && S.log.length) || 0;
  const has = !!(sc && sc.scenes && sc.scenes.length);
  $('gscont').classList.toggle('hidden', !has);
  if (has) $('gscontsub').textContent = `${sc.title || '시나리오'} · 로그 ${lines}줄`;
}
async function gsShowList() {
  const box = $('gslist'); $('gslistbox').classList.toggle('hidden');
  if ($('gslistbox').classList.contains('hidden')) return;
  box.textContent = '목록을 불러오는 중…';
  let L; try { L = await (await fetch('/api/saves/list')).json(); } catch (e) { box.textContent = '목록을 불러오지 못했어요'; return; }
  const items = (L.items || []).filter((it) => it.parts.includes('scenario') && !it.auto);
  box.replaceChildren();
  if (!items.length) { box.textContent = '저장된 시나리오가 없어요. 저장 탭의 [파일 올리기]로 가져오거나 새 시나리오를 만드세요.'; return; }
  items.forEach((it) => {
    const r = el('div', 'gsitem'); const m = it.meta || {};
    r.appendChild(el('div', null, (KIND_LABEL[it.kind] ? `[${KIND_LABEL[it.kind]}] ` : '') + it.name));
    r.appendChild(el('div', 'muted small', [fmtTime(it.savedAt), m.scenario || m.title || '', it.parts.includes('session') ? `세션 로그 ${m.lines || 0}줄` : ''].filter(Boolean).join(' · ')));
    const bt = el('div', 'row2');
    const a = el('button', 'ghost', '시나리오만 불러오기'); a.onclick = () => gsLoad(it, ['scenario']); bt.appendChild(a);
    if (it.parts.includes('session')) { const c = el('button', null, '세션 이어하기'); c.onclick = () => gsLoad(it, ['scenario', 'session']); bt.appendChild(c); }
    r.appendChild(bt); box.appendChild(r);
  });
}
async function gsNew() {
  const has = S && S.scenario && S.scenario.scenes && S.scenario.scenes.length;
  if ((has || (S && S.log && S.log.length)) && !confirm('시나리오·로그·성향표·진행 설정을 모두 처음 상태로 비우고 새로 시작할까요?\n(직전 상태는 저장 목록의 "자동백업"에 남아요.)')) return;
  gsMsg('');
  const r = await api('new-scenario', {});
  if (r && r.error) return gsMsg(r.error, true);
  D = { sc: null, issues: [], raw: '' };
  S = await (await fetch('/api/state')).json(); $('raw').value = ''; renderAll(); updateTabBadge();
  gsClose('scn');
}
$('gscont').onclick = () => gsClose('play');
$('gsload').onclick = gsShowList;
$('gsnew').onclick = gsNew;
$('gsback').onclick = () => { $('gmstart').classList.add('hidden'); showHome(); };

document.querySelectorAll('#homecards .hcard').forEach((c) => { c.onclick = () => setMode(c.dataset.mode); });
$('homebtn').onclick = showHome;

// ---------- 자유 모드 ----------
let FS = null;
async function loadFree() { FS = await (await fetch('/api/free/state')).json(); renderFree(); }
function renderFree() {
  if (!FS) return;
  const lg = $('flog'); lg.textContent = '';
  FS.log.forEach((m) => {
    const d = el('div', 'msg'); d.appendChild(el('span', 'who', m.name || '—')); d.appendChild(document.createTextNode(m.text));
    if (m.fixed || m.raw) fixMark(d, m, 'free/unfix');
    lg.appendChild(d);
  });
  lg.scrollTop = 1e9;
  const cs = $('fcards'); cs.textContent = '';
  if (!FS.suggestions.length) cs.appendChild(el('div', 'muted', FS.busy ? '생각 중…' : '대화가 쌓이면 제안이 여기에 나타납니다.'));
  FS.suggestions.forEach((x) => { const c = el('div', 'card'); if (x.label) c.appendChild(el('span', 'klabel', x.label)); c.appendChild(el('b', null, (x.kind === 'joke' ? '😜 ' : '') + (x.title || '제안'))); c.appendChild(el('div', null, x.text)); cs.appendChild(c); });
  if (FS.busy && FS.suggestions.length) cs.appendChild(el('div', 'muted small', '생각 중…'));
  if (document.activeElement !== $('fsetup')) $('fsetup').value = FS.setup || '';
  if (document.activeElement !== $('fgloss')) $('fgloss').value = (FS.glossary || []).join(', ');
  const pr = $('fpresets'); pr.textContent = '';
  (FS.presets || []).forEach((p) => { const b = el('button', FS.preset === p.id ? 'on' : '', p.label); b.onclick = () => api('free/preset', { preset: p.id }); pr.appendChild(b); });
  $('fsetup').classList.toggle('hidden', FS.preset !== 'custom');
  const fl = FS.flow || {}; const PH = { action: '진행 중', lull: '말 끊김', question: '질문·막힘', debate: '의견 갈림', banter: '잡담', wrap: '마무리' };
  const people = Object.entries(fl.people || {}).map(([k, v]) => `${k}: ${v}`).join(' · ');
  $('fflow').textContent = fl.situation || fl.topic ? `${fl.situation || ''}${fl.topic ? ' / 주제: ' + fl.topic : ''} / ${PH[fl.phase] || ''}${fl.mood ? ' · ' + fl.mood : ''}${people ? '\n' + people : ''}` : '대화가 쌓이면 흐름이 기록돼요.';
  $('fflow').style.whiteSpace = 'pre-line';
  $('fauto').checked = FS.settings.auto !== false; $('fvoicefix').checked = FS.settings.voiceFix !== false; $('fjoke').checked = FS.settings.joke !== false;
  const u = FS.usage; $('fusage').textContent = u.n ? `호출 ${u.n}회 · 입력 ${u.input + u.cacheRead + u.cacheWrite} (캐시 ${u.cacheRead}) · 출력 ${u.output}` : '';
  const nb = $('fnotes'); nb.textContent = '';
  [['facts', '사실'], ['decisions', '결정'], ['todos', '할 일']].forEach(([k, label]) => {
    const a = FS.notes[k]; if (!a.length) return;
    nb.appendChild(el('div', 'sec', label));
    a.forEach((x) => {
      const r = el('div', 'it' + (x.done ? ' done' : ''));
      if (k === 'todos') { const c = document.createElement('input'); c.type = 'checkbox'; c.checked = !!x.done; c.onchange = () => api('free/note', { kind: k, id: x.id, toggle: true }); r.appendChild(c); }
      r.appendChild(el('span', null, x.text));
      const del = el('button', 'ghost small', '✕'); del.onclick = () => api('free/note', { kind: k, id: x.id }); r.appendChild(del);
      nb.appendChild(r);
    });
  });
}
const sendFree = async () => { const t = $('ftext').value.trim(); if (!t) return; $('ftext').value = ''; await api('free/message', { name: $('fname').value, text: t }); };
$('fsend').onclick = sendFree;
$('ftext').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) sendFree(); };
$('frun').onclick = () => api('free/run');
$('fsetsave').onclick = () => api('free/setup', { setup: $('fsetup').value });
$('fglsave').onclick = () => api('free/glossary', { text: $('fgloss').value });
$('fsit').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) { api('free/flow', { situation: $('fsit').value }); $('fsit').value = ''; } };
$('fflowreset').onclick = () => api('free/flow', { reset: true });
$('freset').onclick = () => { if (confirm('자유 모드의 대화·기억·제안을 지울까요? (설정은 유지)')) api('free/reset'); };
$('fauto').onchange = () => api('free/settings', { auto: $('fauto').checked });
$('fjoke').onchange = () => api('free/settings', { joke: $('fjoke').checked });
$('fvoicefix').onchange = () => api('free/settings', { voiceFix: $('fvoicefix').checked });

document.querySelectorAll('#tabs button').forEach((b) => {
  b.onclick = () => {
    document.querySelectorAll('#tabs button').forEach((x) => x.classList.toggle('on', x === b));
    ['play', 'scn', 'prof', 'log', 'rep', 'cas', 'set', 'sav'].forEach((t) => $('tab-' + t).classList.toggle('hidden', b.dataset.tab !== t));
    if (b.dataset.tab === 'set') setEnter(); $('tab-free').classList.add('hidden');
    if (b.dataset.tab === 'sav') renderSaves();
    if (b.dataset.tab === 'rep') repEnter();
    if (b.dataset.tab === 'cas') casEnter();
  };
});
$('form').onsubmit = (e) => {
  e.preventDefault();
  const text = $('text').value; if (!text.trim()) return;
  api('message', { speaker: $('speaker').value, name: $('name').value, text });
  $('text').value = '';
};
$('refresh').onclick = () => api('refresh');
$('prefetch').onchange = () => api('settings', { prefetch: $('prefetch').value });
$('voicefix').onchange = () => api('settings', { voiceFix: $('voicefix').checked });
$('sceneauto').onchange = () => api('settings', { sceneAuto: $('sceneauto').value });
$('placeauto').onchange = () => api('settings', { placeAuto: $('placeauto').checked });
$('pressure').onchange = () => api('settings', { pressure: $('pressure').value });
$('deviation').onchange = () => api('settings', { deviation: $('deviation').value });
$('scenelinked').onchange = () => api('settings', { sceneLinked: $('scenelinked').checked });
$('forcebtn').onclick = () => { $('forcebtn').classList.add('hidden'); api('refresh'); };
$('chaos').oninput = () => { $('chaosv').textContent = $('chaos').value; };
$('chaos').onchange = () => api('settings', { chaos: $('chaos').value });
$('auto').onchange = () => api('settings', { auto: $('auto').checked });
$('pinned').onchange = () => api('settings', { pinned: $('pinned').checked });
$('scene').onchange = () => api('scene', { id: $('scene').value });
$('reset-log').onclick = () => { if (confirm('로그와 요약을 모두 초기화할까요?')) api('reset-log'); };
$('memsave').onclick = () => api('memory', { summary: $('memtext').value });
$('ledgeradd').onclick = () => { const t = $('ledgertext').value; if (t.trim()) { api('ledger', { action: 'add', text: t }); $('ledgertext').value = ''; } };

// ---- 시나리오 구조화: 백그라운드 작업 + 진행도 ----
let sPoll = null;
function stopPoll() { clearInterval(sPoll); sPoll = null; }
function sShow(running, st) {
  $('scancel').classList.toggle('hidden', !running);
  $('structure').disabled = running;
  $('sresume').classList.toggle('hidden', !(st && st.resumable));
  $('spartial').classList.toggle('hidden', !(st && st.resumable));
}
function sRender(st) {
  const running = st.status === 'running';
  sShow(running, st);
  // 진행도는 %만 보여준다(예상 시간은 없음). 끝난 조각 수 기준이라 실행 중에는 99%까지만.
  const pct = st.total ? Math.min(running ? 99 : 100, Math.round(100 * (st.done || 0) / st.total)) : 0;
  $('sprog').classList.toggle('hidden', !(running || (st.resumable && st.done)));
  $('sfill').style.width = pct + '%';
  if (st.status === 'none') { $('smsg').textContent = ''; return; }
  if (running) {
    $('smsg').className = 'muted';
    $('smsg').textContent = `구조화 중… ${pct}% (${st.done || 0}/${st.total} 조각)` + (st.note ? ' · ' + st.note : '');
  } else if (st.status === 'error' || st.status === 'canceled' || st.status === 'paused') {
    $('smsg').className = 'err';
    $('smsg').textContent = st.error + (st.resumable ? ` (${st.done}/${st.total} 조각은 끝났어요. 이어서 하면 나머지만 해석해요)` : '');
  }
}
async function sFinish(raw, partial) {
  let r; try { r = await api('structure/result', { raw, partial: !!partial }); } catch (e) { r = { error: '요청 실패: ' + e.message }; }
  if (r.error) { $('smsg').className = 'err'; $('smsg').textContent = r.error; return; }
  if (r.raw && !$('raw').value.trim()) $('raw').value = r.raw; // 새로고침 뒤에도 원문을 되살린다
  raw = r.raw || raw;
  D = { sc: r.scenario, issues: r.issues || [], raw };
  $('smsg').className = 'muted';
  $('smsg').textContent = partial ? '끝난 조각까지만 불러왔어요(뒷부분은 비어 있어요). 검수 후 적용하거나 이어서 하기로 나머지를 채우세요.' : '완료. 오른쪽에서 AI의 해석을 검수하고 질문에 답한 뒤 적용하세요.';
  syncJson(); renderReview();
}
async function sTick(raw) {
  let st; try { st = await api('structure/status'); } catch (e) { return; } // 일시적 네트워크 오류는 다음 주기에 다시
  sRender(st);
  if (st.status === 'running') return;
  stopPoll();
  if (st.status === 'done') await sFinish(raw, false);
}
function sWatch(raw) { stopPoll(); sTick(raw); sPoll = setInterval(() => sTick(raw), 1000); }
async function sStart(resume) {
  const raw = $('raw').value;
  if (!raw.trim()) { $('smsg').className = 'err'; $('smsg').textContent = '원문을 먼저 입력하세요.'; return; }
  let r; try { r = await api('structure/start', { raw, resume }); } catch (e) { r = { error: '요청 실패: ' + e.message }; }
  if (r.error) { $('smsg').className = 'err'; $('smsg').textContent = r.error; return; }
  sWatch(raw);
}
if (typeof Importers !== 'undefined') $('importfile').accept = Importers.ACCEPT;
$('import').onclick = () => $('importfile').click();
$('importfile').onchange = async (e) => {
  const files = [...e.target.files]; e.target.value = ''; if (!files.length) return;
  const msg = $('imsg'); const out = []; const errs = [];
  for (const f of files) {
    msg.className = 'muted small'; msg.textContent = `변환 중: ${f.name}`;
    try { const r = await Importers.convertFile(f, (t) => { msg.textContent = `변환 중: ${f.name} ${t || ''}`; }); out.push({ name: f.name, label: r.label, text: r.text }); }
    catch (err) { errs.push(`${f.name}: ${err.message}`); }
  }
  if (out.length) {
    const body = out.map((o) => (files.length > 1 || $('raw').value.trim() ? `===== ${o.name} =====\n` : '') + o.text).join('\n\n');
    const cur = $('raw').value.trim();
    if (cur && !confirm('입력칸에 이미 글이 있어요. 뒤에 이어 붙일까요? (취소하면 비우고 새로 넣어요)')) $('raw').value = body; else $('raw').value = cur ? cur + '\n\n' + body : body;
    msg.className = 'ok small'; msg.textContent = `불러왔어요: ${out.map((o) => `${o.name}(${o.label})`).join(', ')} · 총 ${$('raw').value.length.toLocaleString()}자. 내용을 확인·수정한 뒤 구조화를 누르세요.`;
  }
  if (errs.length) { msg.className = 'err small'; msg.textContent = (out.length ? msg.textContent + ' / ' : '') + '실패 - ' + errs.join(' / '); }
};
$('structure').onclick = () => sStart(false);
$('sresume').onclick = () => sStart(true);
$('scancel').onclick = () => { if (confirm('해석을 취소할까요? 끝난 조각은 남아 있어서 나중에 이어서 할 수 있어요.')) api('structure/cancel'); };
$('spartial').onclick = () => sFinish($('raw').value, true);
$('jsonapply').onclick = async () => {
  try {
    const raw = $('raw').value;
    const r = await api('review', { scenario: JSON.parse($('sjson').value), raw });
    if (r.error) throw new Error(r.error);
    D = { sc: r.scenario, issues: r.issues || [], raw };
    $('smsg').className = 'muted'; $('smsg').textContent = 'JSON을 초안으로 불러왔어요. 검수 후 적용하세요.';
    renderReview();
  } catch (e) { $('smsg').className = 'err'; $('smsg').textContent = 'JSON 오류: ' + e.message; }
};
init();
api('structure/status').then((st) => { if (st && st.status !== 'none') { sRender(st); if (st.status === 'running') sWatch($('raw').value); } }).catch(() => {});


// ---------- 대화 흐름 학습 (GM 응답 → PL 반응) ----------
const pct = (x) => Math.round(100 * x) + '%';
async function flowGet() { return (await fetch('/api/flow')).json(); }
async function flowEnter() {
  let f; try { f = await flowGet(); } catch (e) { $('flowmsg').textContent = '불러오지 못했어요: ' + e.message; return; }
  $('flowon').checked = f.settings.enabled; $('flowminn').value = f.settings.minN;
  $('flowpf').value = String(Math.round(f.settings.prefetchMin * 10) / 10);
  $('flowcount').textContent = `${f.stats.used}건` + (f.stats.uncertain ? ` (확신 낮아 제외 ${f.stats.uncertain})` : '');
  const t = $('flowtable'); t.textContent = '';
  if (!f.stats.rows.length) t.appendChild(el('div', 'muted', '아직 기록이 없어요. 재생 탭에서 로그를 재생(또는 [흐름만 학습])하면 쌓여요.'));
  else {
    const tb = document.createElement('table'); tb.className = 'ftab';
    tb.innerHTML = '<tr><th>GM 응답 유형</th><th>표본</th><th>행동·요청</th><th>질문</th><th>판정</th><th>연기·의논</th><th>잡담</th><th>없음</th><th>GM이 먼저</th></tr>';
    f.stats.rows.concat([{ label: '전체', ...f.stats.all }]).forEach((r) => {
      const tr = document.createElement('tr'); if (r.label === '전체') tr.className = 'tot';
      const low = r.n < f.settings.minN;
      [r.label, r.n + (low ? ' (부족)' : ''), pct(r.dist.request), pct(r.dist.question), pct(r.dist.roll), pct(r.dist.pc), pct(r.dist.chat), pct(r.dist.none), pct(r.initiated)].forEach((c) => { const td = document.createElement('td'); td.textContent = c; tr.appendChild(td); });
      if (low) tr.classList.add('low');
      tb.appendChild(tr);
    });
    t.appendChild(tb);
  }
  const L = $('flowlogs'); L.textContent = '';
  if (!f.logs.length) L.appendChild(el('div', 'muted', '분석한 로그가 없어요.'));
  f.logs.forEach((lg) => {
    const row = el('div', 'row2'); row.appendChild(el('span', null, `${lg.label} · GM 묶음 ${lg.runs}개`));
    const pv = el('button', 'ghost', '미리보기·고치기'); pv.onclick = () => flowPreview(lg.id);
    const dl = el('button', 'ghost', '삭제'); dl.onclick = async () => { if (!confirm('이 로그에서 쌓은 흐름 기록을 지울까요?')) return; await api('flow/delete', { id: lg.id }); $('flowpreview').textContent = ''; flowEnter(); };
    row.append(pv, dl); L.appendChild(row);
  });
}
const flowSave = async () => { await api('flow/settings', { enabled: $('flowon').checked, minN: $('flowminn').value, prefetchMin: $('flowpf').value }); flowEnter(); };
$('flowon').onchange = flowSave; $('flowminn').onchange = flowSave; $('flowpf').onchange = flowSave;

async function flowPreview(id) {
  const box = $('flowpreview'); box.textContent = '불러오는 중…';
  const v = await (await fetch('/api/flow/log?id=' + encodeURIComponent(id))).json();
  if (v.error) { box.textContent = v.error; return; }
  flowRenderPreview(id, v);
}
function flowRenderPreview(id, v) {
  const box = $('flowpreview'); box.textContent = '';
  box.appendChild(el('h3', null, '분할 미리보기 — ' + v.label));
  box.appendChild(el('div', 'muted', '덩어리 = GM이 이어서 한 말. "끼어든 말"은 같은 맥락이라 반응으로 세지 않아요. 틀렸으면 [끊기]/[다음과 합치기]로 고치세요(고친 내용은 다음 분석의 예시로 쓰여요).'));
  const tagTxt = (ls) => ls.map((l) => `${l.who || ''}: ${l.text}  〔${v.tagKo[l.tag] || l.tag}〕`).join('\n');
  const fix = async (gap, relation) => { const r = await api('flow/fix', { id, gap, relation }); if (r.chunks) { flowRenderPreview(id, { ...v, chunks: r.chunks }); const f = await flowGet(); $('flowcount').textContent = `${f.stats.used}건`; } };
  v.chunks.forEach((c) => {
    const card = el('div', 'fchunk' + (c.uncertain ? ' unc' : ''));
    card.appendChild(el('div', 'fh', `#${c.id + 1} ${c.typeLabel}${c.initiated ? ' · GM이 먼저 시작' : ''}`));
    card.appendChild(el('div', 'ftxt', c.text));
    c.joins.forEach((j) => {
      const d = el('details', 'fjoin'); d.appendChild(el('summary', null, `↳ 같은 맥락으로 이어짐 — 끼어든 ${j.lines.length}줄은 반응으로 세지 않음${j.lines.length ? '' : ''}`));
      d.appendChild(el('pre', null, tagTxt(j.lines) || '(없음)'));
      const b = el('button', 'ghost', '여기서 끊기'); b.onclick = () => fix(j.gap, 'new'); d.appendChild(b); card.appendChild(d);
    });
    if (c.reaction) {
      const r = el('details', 'freact'); r.open = false;
      r.appendChild(el('summary', null, `→ PL 반응: ${c.reaction.label}${c.reaction.lag ? ` (${c.reaction.lag}줄째)` : ''} · 다음 GM 발언과의 관계: ${c.relLabel}${c.rel === 'end' ? '' : ` (확신 ${pct(c.conf)})`}${c.uncertain ? ' · 확신 낮아 통계 제외' : ''}${c.fixed ? ' · 고침' : ''}`));
      r.appendChild(el('pre', null, tagTxt(c.lines) || '(없음)'));
      if (c.rel !== 'end' && c.hasNext && c.rel !== 'continue') { const b = el('button', 'ghost', '다음 GM 발언과 합치기(같은 맥락)'); b.onclick = () => fix(c.gap, 'continue'); r.appendChild(b); }
      if (c.fixed) { const b = el('button', 'ghost', '고친 것 취소'); b.onclick = () => fix(c.gap, ''); r.appendChild(b); }
      card.appendChild(r);
    }
    box.appendChild(card);
  });
}

// 재생 없이 흐름만 학습
$('repflowonly').onclick = async () => {
  const r = await api('flow/analyze', { text: $('replog').value, roles: RP.roles, alias: RP.alias, from: $('repfrom').value, to: $('repto').value });
  if (r.error) { $('repmsg').className = 'err'; $('repmsg').textContent = r.error; return; }
  $('repmsg').className = 'muted'; $('repmsg').textContent = `GM 묶음 ${r.runs}개 → AI 호출 약 ${r.calls}회로 분석해요…`;
  $('repflowonly').disabled = true;
  const iv = setInterval(async () => {
    const j = await (await fetch('/api/flow/job')).json();
    if (j.status === 'running') { $('repmsg').textContent = `대화 흐름 분석 중… ${j.done}/${j.total}`; return; }
    clearInterval(iv); $('repflowonly').disabled = false;
    $('repmsg').className = j.status === 'error' ? 'err' : 'muted';
    $('repmsg').textContent = j.status === 'done' ? '끝났어요. 사례집 탭 > "GM 응답 → PL 반응"에서 결과를 보고 고칠 수 있어요.' : j.status === 'error' ? '분석 실패: ' + j.error : '멈췄어요.';
  }, 700);
};

// ---------- 설정 탭 ----------
let SETDATA = null;
async function setEnter() { $('setmsg').textContent = ''; SETDATA = await (await fetch('/api/options')).json(); renderSetTab(); }
function setSay(t, err) { const m = $('setmsg'); m.textContent = t; m.className = err ? 'err' : 'muted'; }
async function setSave(it, value, row) {
  try {
    if (it.src === 'state') { await api('settings', { [it.path]: value }); it.value = value; setSay('저장했어요'); return; }
    const r = await fetch('/api/options', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: it.path, value }) });
    const j = await r.json();
    if (!r.ok) { setSay(j.error || '저장하지 못했어요', true); renderSetTab(); return; }
    SETDATA = j; setSay('저장했어요'); if (row) renderSetTab();
  } catch (e) { setSay('저장하지 못했어요: ' + e.message, true); }
}
function setReset(it) { return it.src === 'state' ? setSave(it, it.def, true).then(() => { it.value = it.def; renderSetTab(); }) : fetch('/api/options/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: it.path }) }).then((r) => r.json()).then((j) => { SETDATA = j; setSay('기본값으로 되돌렸어요'); renderSetTab(); }); }
function setInput(it) {
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  if (it.type === 'bool') { const c = el('input'); c.type = 'checkbox'; c.checked = !!it.value; c.onchange = () => setSave(it, c.checked); return c; }
  if (it.type === 'select') { const s = el('select'); it.options.forEach((o) => { const op = el('option', null, o.l); op.value = o.v; s.appendChild(op); }); s.value = it.value; s.onchange = () => setSave(it, s.value); return s; }
  if (it.type === 'num') {
    const w = el('span', 'setnum'), r = el('input'), n = el('input');
    r.type = 'range'; n.type = 'number'; [r, n].forEach((x) => { x.min = it.min; x.max = it.max; x.step = it.step; x.value = it.value; });
    r.oninput = () => { n.value = r.value; }; r.onchange = () => setSave(it, Number(r.value));
    n.onchange = () => setSave(it, Number(n.value), true); w.append(r, n); return w;
  }
  if (it.type === 'multi') {
    const w = el('span', 'setmulti'); const cur = new Set(it.value || []);
    it.options.forEach((o) => { const l = el('label'); const c = el('input'); c.type = 'checkbox'; c.checked = cur.has(o.v); c.onchange = () => { c.checked ? cur.add(o.v) : cur.delete(o.v); setSave(it, [...cur]); }; l.append(c, ' ' + o.l); w.appendChild(l); });
    return w;
  }
  return el('span', null, String(it.value));
}
function renderSetTab() {
  const box = $('setcols'); box.textContent = '';
  if (!SETDATA) return;
  SETDATA.groups.forEach((g) => {
    const host = g.adv ? el('details') : el('div'); if (g.adv) host.appendChild(el('summary', null, g.title)); else host.appendChild(el('h3', null, g.title));
    g.items.forEach((it) => {
      const c = el('div', 'rv-card setitem');
      const top = el('div', 'settop'); top.appendChild(el('b', null, it.label)); top.appendChild(setInput(it));
      const isDef = it.src === 'state' ? it.value === it.def : JSON.stringify(it.value) === JSON.stringify(it.def);
      if (!isDef) { const b = el('button', 'ghost', '↺'); b.title = '기본값으로'; b.onclick = () => setReset(it); top.appendChild(b); }
      c.appendChild(top); if (it.desc) c.appendChild(el('div', 'muted small', it.desc));
      host.appendChild(c);
    });
    box.appendChild(host);
  });
}
$('setresetall').onclick = async () => {
  if (!confirm('설정 탭의 모든 항목을 기본값으로 되돌릴까요?')) return;
  const j = await (await fetch('/api/options/reset', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ all: true }) })).json();
  SETDATA = j;
  const st = {}; j.groups.forEach((g) => g.items.filter((x) => x.src === 'state').forEach((x) => { st[x.path] = x.def; }));
  await api('settings', st); await setEnter(); setSay('모두 기본값으로 되돌렸어요');
};


// ---------- KEY 앱 AI ----------
let KS = null, TONE_DIRTY = false, INFO_ED = '', Q_ED = '', SC_DIRTY = false, SCO_DIRTY = false, SC_SHOWN = '', MEME_DIRTY = false;
async function loadKey() { KS = await (await fetch('/api/key/state')).json(); renderKey(); kScen(); }
function ago(t) { if (!t) return '없음'; const s = Math.round((Date.now() - t) / 1000); return s < 60 ? s + '초 전' : Math.round(s / 60) + '분 전'; }
function renderKey() {
  if (!KS) return;
  { const sel = $('kscen'); if (document.activeElement !== sel) { sel.textContent = ''; (KS.scenarios || []).forEach((x) => { const o = el('option', null, x.title); o.value = x.id; if (x.id === KS.scenario) o.selected = true; sel.appendChild(o); }); }
    $('kscentag').textContent = KS.scenarioPromptEdited ? '설정 프롬프트: 수정됨' : '설정 프롬프트: 팩 원본';
    $('kscreset').disabled = !KS.scenarioPromptEdited;
    const pe = $('kscprompt');
    if (SC_SHOWN !== KS.scenario) { SC_DIRTY = false; SCO_DIRTY = false; MEME_DIRTY = false; SC_SHOWN = KS.scenario; } // 다른 시나리오를 불러오면 편집 중이던 글은 버린다(섞이지 않게)
    if (!SC_DIRTY && document.activeElement !== pe) pe.value = KS.scenarioPrompt || '';
    const po = $('kscoprompt'); $('kscotag').textContent = KS.scenarioOpenEdited ? '(수정됨)' : ''; $('kscoreset').disabled = !KS.scenarioOpenEdited;
    if (!SCO_DIRTY && document.activeElement !== po) po.value = KS.scenarioOpenPrompt || ''; }
  $('kbankinfo').classList.toggle('hidden', !KS.hasBank); $('kbankq').classList.toggle('hidden', !KS.hasBank);
  const md = $('kmodes'); md.textContent = '';
  (KS.modes || []).forEach((m) => { const on = !KS.paused && KS.mode === m.id; const b = el('button', on ? 'on' : '', `${on ? '● ' : ''}${m.num}. ${m.label}`); b.onclick = () => api('key/mode', { mode: m.id }); md.appendChild(b); });
  const pb = el('button', 'pause' + (KS.paused ? ' on' : ''), (KS.paused ? '● ' : '') + `${KS.pauseNum || 6}. 일시정지`); pb.onclick = () => api('key/mode', { mode: 5 }); md.appendChild(pb);
  $('kauto').checked = !!KS.auto; $('kdraft').checked = !!KS.draft;
  $('kscl').checked = !!KS.scenLink; $('ksclbox').classList.toggle('hidden', !KS.scenLink);
  $('kgm').checked = !!KS.gmLink; $('kgmbox').classList.toggle('hidden', !KS.gmLink); $('kgmpre').textContent = KS.gmPreview || '(아직 넘길 내용이 없어요. 메인에서 사실이 확정되면 나타나요)';
  $('kopen').checked = !!(KS.settings && KS.settings.openKnowledge);
  { const S = KS.settings || {}; $('kmeme').checked = !!S.memeOn; $('kmbox').classList.toggle('hidden', !S.memeOn);
    if (document.activeElement !== $('kmgap')) $('kmgap').value = S.memeGap != null ? S.memeGap : 30;
    $('kmtag').textContent = KS.memeEdited ? '(수정됨)' : '(팩 원본)'; $('kmreset').disabled = !KS.memeEdited;
    const mt = $('kmtext'); if (!MEME_DIRTY && document.activeElement !== mt) mt.value = KS.memeText || '';
    const ml = $('kmlist'); ml.textContent = '';
    (KS.memes || []).forEach((m) => { const b = el('button', 'ghost', '▶ ' + m.name); b.title = '시험: 지금 방장 창에 이 짤을 띄웁니다(사용 설정·간격과 상관없이)'; b.onclick = async () => { const r = await api('key/meme/show', { name: m.name }); if (r.error) alert(r.error); }; ml.appendChild(b); });
    const lk = KS.memeLink || {}, ok = lk.at && Date.now() - lk.at < 8000;
    $('kmlink').replaceChildren(el('span', ok ? 'kok' : 'kwarn', ok ? '● KEYMeme 연결됨' : '● KEYMeme 신호 없음'),
      document.createTextNode(` · 마지막 신호 ${ago(lk.at)} · 스크린 목록 ${lk.list ? '열림' : '닫힘'} · 짤 패널 ${lk.n || 0}개${KS.memeQueued ? ` · 대기 ${KS.memeQueued}개` : ''}${(KS.memeTitles || []).length ? ` · 방의 짤 이름: ${KS.memeTitles.join(', ')}` : ''}`)); }
  if (document.activeElement !== $('krevt')) $('krevt').value = (KS.settings && KS.settings.revealTone) || 'keep';
  $('kall').checked = !!(KS.settings && KS.settings.replyAll); $('kconv').checked = !!(KS.settings && KS.settings.convert);
  $('knote').textContent = KS.settings && KS.settings.openKnowledge && !KS.paused && !KS.reveal && !KS.bank ? `일반 지식 답변 허용 중: 이곳의 일에는 답하지 않아요. 말투: ${KS.toneLabel}` : KS.paused ? `일시정지 중: 발언에 ${(KS.settings && KS.settings.pauseText) || 'error-333'}만 보내고, 직접 보내기는 막혀 있어요.` : KS.reveal ? `정체 폭로: 자동 답변이 멈춰 있어요. 직접 보내기는 ${(KS.settings && KS.settings.revealTone === 'own') ? '니알라토텝 고유' : '선택한 프리셋'} 말투로 변환돼요.` : KS.bank ? `1-2일차: 정보 ${(KS.info || []).filter((x) => x.open).length}/${(KS.info || []).length}개 공개${KS.activeQ ? ' · 질문 출제 중' : ''} · 말투: ${KS.toneLabel}` : `말투: ${KS.toneLabel}`;
  { const sel = $('ktone'); if (document.activeElement !== sel) { sel.textContent = ''; (KS.tones || []).forEach((t) => { const o = el('option', null, t.label + (t.custom ? ' (직접)' : t.edited ? ' (수정됨)' : '')); o.value = t.id; if (t.id === KS.tone) o.selected = true; sel.appendChild(o); }); }
    const cur = (KS.tones || []).find((t) => t.id === KS.tone) || {};
    $('ktonetag').textContent = cur.custom ? '직접 만든 프리셋' : cur.edited ? '기본 프리셋(수정됨)' : '기본 프리셋';
    $('ktdel').disabled = !cur.custom; $('ktreset').disabled = !cur.edited;
    const pe = $('ktprompt'), le = $('ktlabel');
    if (pe.dataset.id !== KS.tone || (!TONE_DIRTY && document.activeElement !== pe && document.activeElement !== le)) { if (pe.dataset.id !== KS.tone) TONE_DIRTY = false; pe.dataset.id = KS.tone; if (!TONE_DIRTY) { pe.value = KS.tonePrompt || ''; le.value = KS.toneLabel || ''; } } }
  const linkOk = KS.link && KS.link.at && Date.now() - KS.link.at < 8000;
  $('klink').replaceChildren(
    el('span', linkOk ? 'kok' : 'kwarn', linkOk ? '● 유저스크립트 연결됨' : '● 유저스크립트 신호 없음'),
    document.createTextNode(` · 마지막 신호 ${ago(KS.link && KS.link.at)} · 입력창 ${KS.link && KS.link.input ? '찾음' : '못 찾음'} · 앱 탭 ${KS.link && KS.link.tab ? '찾음' : '못 찾음' + (KS.link && KS.link.tabs ? ` (보이는 탭: ${KS.link.tabs.replace(/\|/g, ', ')})` : '')}${KS.mock ? ' · 목업 모드(API 키 없음)' : ''}${KS.busy ? ' · 생각 중…' : ''}`));
  const u = KS.usage || {};
  const lu = KS.lastUsage, lin = lu ? (lu.input || 0) + (lu.cacheRead || 0) + (lu.cacheWrite || 0) : 0;
  $('kusage').textContent = `호출 ${KS.calls}회 · 입력 ${(u.input || 0) + (u.cacheRead || 0) + (u.cacheWrite || 0)} · 출력 ${u.output || 0} 토큰 (이번 세션)` + (lu ? ` · 마지막 호출 입력 ${lin} 토큰 (캐시 읽기 ${lin ? Math.round((lu.cacheRead || 0) / lin * 100) : 0}%)` : '');
  const lg = $('klog'); lg.textContent = '';
  KS.log.forEach((m) => { const d = el('div', 'msg' + (m.role === 'key' ? ' key' : '')); d.appendChild(el('span', 'who', m.role === 'key' ? KS.keyName : (m.name || '—'))); d.appendChild(document.createTextNode(m.text)); lg.appendChild(d); });
  lg.scrollTop = 1e9;
  const dr = $('kdrafts'); dr.textContent = '';
  (KS.drafts || []).forEach((x) => {
    const c = el('div', 'kdraft'); const inp = el('input'); inp.value = x.text; c.appendChild(inp);
    const r = el('div', 'row2'); const s = el('button', null, '보내기'); s.onclick = () => api('key/draft', { id: x.id, send: true, text: inp.value });
    const g = el('button', 'ghost', '버리기'); g.onclick = () => api('key/draft', { id: x.id }); r.append(s, g); c.appendChild(r); dr.appendChild(c);
  });
  const fx = $('kfixed'); fx.textContent = '';
  (KS.fixed || []).forEach((f) => { const b = el('button', 'ghost', f.label); b.title = f.text; b.onclick = async () => { const r = await api('key/fixed', { id: f.id }); if (r.error) alert(r.error); }; fx.appendChild(b); });
  const ST = { queued: '대기', sending: '전송 중', sent: '보냄', failed: '실패', canceled: '취소' };
  const KIND = { reply: '자동 답변', direct: '직접', fixed: '고정 문구', draft: '초안', error: '오류 코드', system: '시스템', question: '출제' };
  const hm = (t) => new Date(t).toLocaleTimeString('ko-KR', { hour12: false });
  const ob = $('koutbox'); ob.textContent = '';
  (KS.outbox || []).slice().reverse().forEach((o) => { const d = el('div', 'kline s-' + o.state); d.appendChild(el('span', 'kt', hm(o.sentAt || o.at))); d.appendChild(el('span', 'kst', ST[o.state] || o.state)); d.appendChild(el('span', 'kk', KIND[o.kind] || o.kind || '')); d.appendChild(document.createTextNode(o.text)); ob.appendChild(d); });
  if (!ob.firstChild) ob.appendChild(el('div', 'muted small', '아직 보낸 글이 없어요'));
  const ev = $('kevents'); ev.textContent = '';
  (KS.events || []).slice().reverse().forEach((e) => { const d = el('div', 'kline' + (e.bad ? ' bad' : '')); d.appendChild(el('span', 'kt', hm(e.at))); d.appendChild(document.createTextNode((e.bad ? '⚠ ' : '') + e.text)); ev.appendChild(d); });
  if (!ev.firstChild) ev.appendChild(el('div', 'muted small', '아직 기록이 없어요'));
  if (document.activeElement !== $('kmemo')) $('kmemo').value = KS.memo || '';
  $('ksummary').textContent = KS.summary || '(아직 없음)';
  const St = KS.settings || {}, ids = { ktab: 'tab', kkey: 'keyName', kign: 'ignoreNames', kdmin: 'delayMin', kdmax: 'delayMax', kpm: 'perMin', kmax: 'maxCalls', kpause: 'pauseText', kgap: 'pauseGap', kban: 'banned' };
  Object.entries(ids).forEach(([id, k]) => { if (document.activeElement !== $(id)) $(id).value = St[k] != null ? St[k] : ''; });
  renderBanks();
  if (document.activeElement !== $('kban')) { $('kban').value = St.banned || ''; $('kban').placeholder = KS.bannedDefault ? '(기본) ' + KS.bannedDefault : '비우면 기본 금지어'; }
}
// ----- 정보 은행 / 질문 은행 -----
function renderBanks() {
  const il = $('kinfo'); il.textContent = '';
  (KS.info || []).forEach((x) => {
    const row = el('div', 'kitem' + (x.open ? ' open' : '')); const cb = el('input'); cb.type = 'checkbox'; cb.checked = !!x.open; cb.title = '체크하면 KEY가 이 정보를 알려 줘요'; cb.onchange = () => api('key/info/open', { id: x.id, open: cb.checked });
    const lb = el('label', null); lb.appendChild(cb); lb.appendChild(document.createTextNode(' ' + x.title));
    const ed = el('button', 'ghost', '편집'); ed.onclick = () => { INFO_ED = x.id; $('kitl').value = x.title; $('kitx').value = x.text; };
    const del = el('button', 'ghost', '삭제'); del.onclick = () => { if (confirm(`'${x.title}'을(를) 지울까요?`)) api('key/info/delete', { id: x.id }); };
    row.append(lb, ed, del, el('div', 'muted small kcut', x.text)); il.appendChild(row);
  });
  if (!il.firstChild) il.appendChild(el('div', 'muted small', '정보가 없어요. 아래에서 추가하세요'));
  const POL = { honest: '정직', wrong: '틀린 값', push: '한쪽 밀기', unsure: '모르는 척' };
  const aq = (KS.questions || []).find((q) => q.id === KS.activeQ);
  $('kactiveq').textContent = aq ? `출제 중: ${aq.title} (방침: ${POL[aq.policy]})` : '출제 중인 질문이 없어요';
  const ql = $('kqs'); ql.textContent = '';
  (KS.questions || []).forEach((q) => {
    const row = el('div', 'kitem' + (q.id === KS.activeQ ? ' open' : ''));
    const go = el('button', null, q.id === KS.activeQ ? '출제 중' : '출제'); go.disabled = !KS.bank || KS.paused; go.title = KS.bank ? '' : '1-2일차 모드에서만 출제할 수 있어요';
    go.onclick = async () => { const r = await api('key/q/ask', { id: q.id }); if (r.error) alert(r.error); };
    const ed = el('button', 'ghost', '편집'); ed.onclick = () => { Q_ED = q.id; $('kqtitle').value = q.title; $('kqtext').value = q.text; $('kqa').value = q.a; $('kqb').value = q.b; $('kqtruth').value = q.truth || ''; $('kqpol').value = q.policy || 'honest'; $('kqsay').value = q.say || ''; };
    const del = el('button', 'ghost', '삭제'); del.onclick = () => { if (confirm(`'${q.title}'을(를) 지울까요?`)) api('key/q/delete', { id: q.id }); };
    row.append(el('b', null, q.title), el('span', 'kpol', POL[q.policy] || ''), go, ed, del, el('div', 'muted small kcut', `${q.text}  A. ${q.a} / B. ${q.b}`)); ql.appendChild(row);
  });
  if (!ql.firstChild) ql.appendChild(el('div', 'muted small', '질문이 없어요. 아래에서 추가하세요'));
}
const infoForm = (asNew) => ({ id: asNew ? '' : INFO_ED, title: $('kitl').value, text: $('kitx').value });
$('kisave').onclick = async () => { const r = await api('key/info/save', infoForm(false)); if (r.error) return alert(r.error); INFO_ED = ''; $('kitl').value = ''; $('kitx').value = ''; };
$('kinew').onclick = async () => { const r = await api('key/info/save', infoForm(true)); if (r.error) return alert(r.error); INFO_ED = ''; $('kitl').value = ''; $('kitx').value = ''; };
$('kicancel').onclick = () => { INFO_ED = ''; $('kitl').value = ''; $('kitx').value = ''; };
$('kinfoclose').onclick = () => api('key/info/closeall');
const qForm = (asNew) => ({ id: asNew ? '' : Q_ED, title: $('kqtitle').value, text: $('kqtext').value, a: $('kqa').value, b: $('kqb').value, truth: $('kqtruth').value, policy: $('kqpol').value, say: $('kqsay').value });
const qClear = () => { Q_ED = ''; ['kqtitle', 'kqtext', 'kqa', 'kqb', 'kqtruth', 'kqsay'].forEach((i) => { $(i).value = ''; }); $('kqpol').value = 'honest'; };
$('kqsave').onclick = async () => { const r = await api('key/q/save', qForm(false)); if (r.error) return alert(r.error); qClear(); };
$('kqnew').onclick = async () => { const r = await api('key/q/save', qForm(true)); if (r.error) return alert(r.error); qClear(); };
$('kqcancel').onclick = qClear;
$('kqend').onclick = () => api('key/q/end');
$('kscen').onchange = async () => {
  const id = $('kscen').value, t = ((KS.scenarios || []).find((x) => x.id === id) || {}).title || id;
  if (!confirm(`'${t}' 시나리오를 불러올까요? 대기 중인 답변은 모두 취소돼요. (지금 시나리오의 기록은 저장돼요)`)) { $('kscen').value = KS.scenario; return; }
  SC_DIRTY = false; SCO_DIRTY = false; const r = await api('key/scenario', { id }); if (r.error) alert(r.error);
};
$('kscprompt').oninput = () => { SC_DIRTY = true; };
$('kscoprompt').oninput = () => { SCO_DIRTY = true; };
$('kscosave').onclick = async () => { const sid = KS.scenario; if (SC_SHOWN !== sid) return; const r = await api('key/scenario/prompt', { scenario: sid, which: 'open', prompt: $('kscoprompt').value }); if (r.error) return alert(r.error); SCO_DIRTY = false; };
$('kscoreset').onclick = async () => { if (!confirm('일반 지식용 설정 프롬프트를 팩 원본으로 되돌릴까요?')) return; SCO_DIRTY = false; const r = await api('key/scenario/prompt', { scenario: KS.scenario, which: 'open', reset: true }); if (r.error) alert(r.error); };
$('kscsave').onclick = async () => { const sid = KS.scenario; if (SC_SHOWN !== sid) return; const r = await api('key/scenario/prompt', { scenario: sid, prompt: $('kscprompt').value }); if (r.error) return alert(r.error); SC_DIRTY = false; };
$('kscreset').onclick = async () => { if (!confirm('설정 프롬프트를 팩 원본으로 되돌릴까요? (고친 내용이 사라져요)')) return; SC_DIRTY = false; const r = await api('key/scenario/prompt', { scenario: KS.scenario, reset: true }); if (r.error) alert(r.error); };
$('krevt').onchange = () => api('key/settings', { revealTone: $('krevt').value });
$('kmeme').onchange = () => api('key/settings', { memeOn: $('kmeme').checked });
$('kmgap').onchange = () => api('key/settings', { memeGap: $('kmgap').value });
$('kmtext').oninput = () => { MEME_DIRTY = true; };
$('kmsave').onclick = async () => { const sid = KS.scenario; if (SC_SHOWN !== sid) return; const r = await api('key/memes/save', { scenario: sid, text: $('kmtext').value }); if (r.error) return alert(r.error); MEME_DIRTY = false; };
$('kmreset').onclick = async () => { if (!confirm('짤 목록을 팩 원본으로 되돌릴까요? (고친 내용이 사라져요)')) return; MEME_DIRTY = false; const r = await api('key/memes/save', { scenario: KS.scenario, reset: true }); if (r.error) alert(r.error); };
$('kmfill').onclick = () => { // 방의 짤 패널 이름 중 목록에 없는 것을 줄로 덧붙인다(쓸 상황은 직접 적는다)
  const have = new Set($('kmtext').value.split('\n').map((l) => l.split(/\s[-–—]\s|[:：|]/)[0].trim().toLowerCase()).filter(Boolean));
  const add = (KS.memeTitles || []).filter((n) => !have.has(String(n).trim().toLowerCase()));
  if (!add.length) return alert('덧붙일 새 이름이 없어요(KEYMeme가 연결돼 있고 스크린 목록이 열려 있어야 이름을 읽어요)');
  const cur = $('kmtext').value.replace(/\s+$/, ''); $('kmtext').value = (cur ? cur + '\n' : '') + add.map((n) => n + ' - ').join('\n'); MEME_DIRTY = true;
};
$('kall').onchange = () => api('key/settings', { replyAll: $('kall').checked });
$('kopen').onchange = () => api('key/settings', { openKnowledge: $('kopen').checked });
$('kconv').onchange = () => api('key/settings', { convert: $('kconv').checked });
$('ktone').onchange = async () => { TONE_DIRTY = false; await api('key/tone', { id: $('ktone').value }); };
$('ktprompt').oninput = () => { TONE_DIRTY = true; }; $('ktlabel').oninput = () => { TONE_DIRTY = true; };
const kToneSave = async (asNew) => { const r = await api('key/tone/save', { id: KS.tone, label: $('ktlabel').value, prompt: $('ktprompt').value, asNew }); if (r.error) return alert(r.error); TONE_DIRTY = false; $('ktprompt').dataset.id = ''; };
$('ktsave').onclick = () => kToneSave(false);
$('ktnew').onclick = () => kToneSave(true);
$('ktdel').onclick = async () => { if (!confirm('이 프리셋을 지울까요?')) return; const r = await api('key/tone/delete', { id: KS.tone }); if (r.error) alert(r.error); TONE_DIRTY = false; $('ktprompt').dataset.id = ''; };
$('ktreset').onclick = async () => { if (!confirm('기본 프리셋으로 되돌릴까요? (고친 내용이 사라져요)')) return; await api('key/tone/reset', { id: KS.tone }); TONE_DIRTY = false; $('ktprompt').dataset.id = ''; };
$('kauto').onchange = () => api('key/settings', { auto: $('kauto').checked });
$('kgm').onchange = () => api('key/settings', { gmLink: $('kgm').checked });
$('kscl').onchange = async () => { await api('key/settings', { scenLink: $('kscl').checked }); kScen(); };
$('ksclre').onclick = () => kScen();
async function kScen() { // KEY가 아는 시나리오 정보 목록(항목별 숨기기)과 실제로 들어가는 글
  if (MODE !== 'key' || !KS || !KS.scenLink) return;
  let r; try { r = await (await fetch('/api/key/scen')).json(); } catch { return; }
  const box = $('kscllist'); box.textContent = '';
  if (!r.items.length) box.appendChild(el('div', 'muted small', 'GM 보조에 구조화된 시나리오가 없어요'));
  const ST = { auto: '기본', show: '알림', hide: '숨김' };
  r.items.forEach((it) => {
    const row = el('div', 'kitem' + (it.state === 'hide' ? '' : it.state === 'show' ? ' open' : ''));
    const sel = el('select'); Object.entries(ST).forEach(([v, t]) => { const o = el('option', null, v === 'auto' ? `기본(${it.dflt})` : t); o.value = v; if (v === it.state) o.selected = true; sel.appendChild(o); });
    sel.title = '기본: 장소는 지나온 곳만 자세히, 사람은 본 사람만, 사실은 넘기지 않음 / 알림: 지금 바로 KEY에게 알림 / 숨김: KEY에게 넘기지 않음';
    sel.onchange = async () => { await api('key/scen/set', { key: it.key, state: sel.value }); kScen(); };
    row.append(sel, document.createTextNode(` [${it.kind}] ${it.label}${it.here ? ' (지금 여기)' : ''}`)); box.appendChild(row);
  });
  $('ksclpre').textContent = r.text || '(지금 KEY에게 넘어가는 시나리오 정보가 없어요)';
}
async function kKnown() { if (MODE !== 'key' || !KS || !KS.gmLink) return; try { const r = await (await fetch('/api/key/known')).json(); KS.gmPreview = r.text; $('kgmpre').textContent = r.text || '(아직 넘길 내용이 없어요. 메인에서 사실이 확정되면 나타나요)'; } catch { /* 무시 */ } }
$('kdraft').onchange = () => api('key/settings', { draft: $('kdraft').checked });
$('kstop').onclick = () => api('key/stop');
$('krun').onclick = () => api('key/run');
$('kmemosave').onclick = () => api('key/memo', { memo: $('kmemo').value });
const kDirect = async (raw) => { const t = $('kdirect').value.trim(); if (!t) return; $('kdirect').value = ''; const r = await api('key/direct', { text: t, raw: raw === true }); if (r.error) { $('kdirect').value = t; alert(r.error); } };
$('kdirectraw').onclick = () => kDirect(true);
$('kdirectsend').onclick = kDirect;
$('kdirect').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) kDirect(); };
const kTest = async () => { const t = $('kttext').value.trim(); if (!t) return; $('kttext').value = ''; await api('key/test', { name: $('ktname').value, text: t }); };
$('ktsend').onclick = kTest;
$('kttext').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) kTest(); };
$('ksetsave').onclick = () => api('key/settings', { tab: $('ktab').value, keyName: $('kkey').value, ignoreNames: $('kign').value, delayMin: $('kdmin').value, delayMax: $('kdmax').value, perMin: $('kpm').value, maxCalls: $('kmax').value, pauseText: $('kpause').value, pauseGap: $('kgap').value, banned: $('kban').value });
$('kreset').onclick = () => { if (confirm('KEY의 대화 기록·요약·대기열을 지울까요? (모드·메모·설정은 유지)')) api('key/reset'); };
setInterval(() => { if (MODE === 'key' && KS) renderKey(); }, 3000); // "몇 초 전" 표시 갱신
