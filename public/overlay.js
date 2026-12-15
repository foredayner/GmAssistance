// 오버레이 화면: 현재 씬 이름 / 선택지 / AI 요청 입력바. 서버(/api/events, /api/state)에 연결해서 실시간 갱신한다.
const $ = (id) => document.getElementById(id);
const OV = window.overlayAPI || null; // Electron에서만 있음(클릭 통과·숨기기)
let S = null, busy = false, openIdx = -1, showRes = false, MODE = 'gm', FS = null;
const SEL = { idx: -1 }, HV = { id: '' }; // 선택한 선택지(AI 요청의 기준) / 핸드아웃 창에 띄운 핸드아웃
const api = (path, body) => fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());
function el(tag, cls, text) { const e = document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; }

// ---------- Electron: 클릭 통과(카드 모서리 바깥) / 머리줄 드래그 이동 / 모든 변 드래그 크기 조절 ----------
if (OV) {
  document.body.classList.add('ov');
  ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw'].forEach((d) => { const h = el('div', 'rh rh-' + d); h.dataset.dir = d; $('card').appendChild(h); });
  let ign = true, active = false; OV.setIgnore(true);
  const over = (t) => !!(t && t.closest && t.closest('#card'));
  document.addEventListener('mousemove', (e) => { if (active) return; const o = over(e.target); if (o === ign) { ign = !o; OV.setIgnore(ign); } });
  document.addEventListener('mouseleave', () => { if (!active && !ign) { ign = true; OV.setIgnore(true); } });
  $('card').addEventListener('pointerdown', (e) => {
    const t = e.target; let mode = null;
    if (t.dataset && t.dataset.dir) mode = t.dataset.dir;
    else if (t.closest('#ohead') && !t.closest('button, input')) mode = 'move';
    if (!mode || e.button !== 0) return;
    active = true; if (ign) { ign = false; OV.setIgnore(false); }
    try { t.setPointerCapture(e.pointerId); } catch (_) {}
    OV.begin(mode); e.preventDefault();
  });
  document.addEventListener('pointermove', () => { if (active) OV.track(); });
  const stop = () => { if (active) { active = false; OV.end(); } };
  document.addEventListener('pointerup', stop); document.addEventListener('pointercancel', stop);
  window.addEventListener('blur', stop);
}

// ---------- 표시 ----------
function sceneName() {
  const sc = S && S.scenario; if (!sc) return '(시나리오 없음)';
  const cur = (sc.scenes || []).find((s) => s.id === sc.current_scene);
  return cur ? (cur.name || cur.id) : '(씬 미지정)';
}
const WHY_TAG = { act: '행동', ask: '질문', roll: '판정', stall: '멈춤', manual: '직접 요청' };
function renderWhy() {
  const w = $('owhy'), sg = S && S.suggestions;
  w.textContent = ''; w.className = 'owhy';
  if (S && S.skip) { w.classList.add('skip'); w.textContent = '대기 · ' + (S.skip.reason || '응답이 필요 없다고 판단했어요'); return; }
  if (!sg || sg.error || !sg.reason) { w.classList.add('hidden'); return; }
  if (sg.why === 'stall') w.classList.add('stall');
  w.appendChild(el('span', 'wt', WHY_TAG[sg.why] || '자동')); w.appendChild(document.createTextNode(sg.reason + (sg.pf && sg.pf.state === 'used' ? ' · ⚡미리 만든 칸 사용' : '')));
}
function renderScn() {
  const b = $('oscn'); b.textContent = ''; b.className = 'oscn';
  const h = S && S.sceneHint, m = S && S.sceneMoved, ph = S && S.placeHint;
  if (!h && !m && !ph) { b.classList.add('hidden'); return; }
  const mk = (t, cls, fn) => { const x = el('button', cls, t); x.onclick = fn; return x; };
  if (ph) {
    b.appendChild(document.createTextNode(`📍 새 장소 「${ph.name}」 — 임시 씬으로 추가할까요?`));
    b.appendChild(el('br')); b.append(mk('추가·이동', '', () => api('place', { action: 'add' })), mk('무시', 'g', () => api('place', { action: 'dismiss' })));
    return;
  }
  if (m && !h) {
    b.appendChild(document.createTextNode(`📍 「${m.name}」(으)로 자동 이동했어요`));
    b.appendChild(el('br')); b.append(mk('되돌리기', 'g', () => api('scene/undo', {})), mk('확인', 'g', () => api('scene/undo', { dismiss: true })));
    return;
  }
  b.appendChild(document.createTextNode(`📍 「${h.name}」(으)로 이동한 것 같아요` + (h.condition ? ` (조건: ${h.condition})` : '')));
  if (h.note) b.appendChild(el('span', 'warn', '⚠ ' + h.note));
  b.appendChild(el('br')); b.append(mk('이동', '', () => api('scene', { id: h.id })), mk('무시', 'g', () => api('scenehint', {})));
}
function renderHead() {
  if (MODE !== 'gm') return renderMode();
  $('oscene').textContent = sceneName();
  renderWhy(); renderScn();
  $('oauto').classList.toggle('on', !!(S && S.settings && S.settings.sceneAuto === 'high'));
  const r = S && S.reader, parts = [];
  if (busy) parts.push('생각 중…');
  if (r) { parts.push(`진행도 ${r.progress}%`); if (r.repeat > 1) parts.push(`반복 ${r.repeat}회`); if (r.mood) parts.push(r.mood); if (r.dev === 'major') parts.push(`⚠이탈${r.rejoin ? '→' + r.rejoin : ''}`); if (r.linger) parts.push(r.linger === 2 ? '⏳너무 오래' : '⏳오래 머묾'); }
  $('ostat').textContent = parts.join(' · ');
}
function chipsOf(list, small) {
  const box = el('div', small ? 'odots' : 'ochips');
  (list || []).forEach((a) => {
    let cls = '', mark = '', tip = a.name;
    if (!a.known) { cls = 'unk'; mark = '?'; tip += ': 근거 부족'; }
    else if (a.none || Math.abs(a.v) < 15) { cls = 'mid'; mark = '–'; tip += ': 중립'; }
    else if (a.v > 0) { cls = 'fav'; mark = '♥'.repeat(a.v >= 70 ? 3 : a.v >= 40 ? 2 : 1); tip += ': 호감 +' + a.v; }
    else { cls = 'unfav'; mark = '♡'.repeat(a.v <= -70 ? 3 : a.v <= -40 ? 2 : 1); tip += ': 비호감 ' + a.v; }
    const c = el(small ? 'i' : 'span', (small ? 'odot ' : 'chip ') + cls, small ? '' : `${a.name} ${mark}`);
    c.title = tip;
    if (!small && (cls === 'fav' || cls === 'unfav')) c.style.setProperty('--a', (0.12 + Math.abs(a.v) / 100 * 0.3).toFixed(2));
    box.appendChild(c);
  });
  return box;
}

// ---------- 핸드아웃 ----------
const handById = (id) => ((S && S.hand) || []).find((h) => h.id === id);
function showHand(id, soft) { // Electron: 선택지 왼쪽의 핸드아웃 창에 띄운다. 브라우저에서 연 오버레이는 목록 맨 위에 카드로 보여 준다
  HV.id = id || '';
  if (OV) OV.hand(id ? { id } : { id: '', soft: !!soft }); else renderList();
}
function selectOpt(i) {
  const o = ((S.suggestions && S.suggestions.options) || [])[i]; if (!o) return;
  SEL.idx = SEL.idx === i ? -1 : i;
  if (SEL.idx >= 0 && o.handout) showHand(o.handout.id); else showHand('', true);
  renderFocus();
}
function renderFocus() {
  const box = $('ofocus'), o = SEL.idx >= 0 ? ((S && S.suggestions && S.suggestions.options) || [])[SEL.idx] : null;
  box.textContent = ''; box.classList.toggle('hidden', !o);
  if (!o) return;
  box.appendChild(el('span', null, '선택: ' + (o.title || '(제목 없음)')));
  const x = el('button', null, '✕'); x.onclick = () => { SEL.idx = -1; renderFocus(); renderList(); }; box.appendChild(x);
}
function focusOf() {
  const o = SEL.idx >= 0 ? ((S && S.suggestions && S.suggestions.options) || [])[SEL.idx] : null; if (!o) return undefined;
  const h = o.handout && handById(o.handout.id);
  return { title: o.title, narration: o.narration, check: o.check, ...(h ? { handout: `${h.title} (${h.kind})` + (h.body ? ': ' + h.body.slice(0, 300) : '') } : {}) };
}
function handoutRow(ref) { // 선택지 안의 핸드아웃: 보기 / 글 복사 / 이미지 복사
  const h = handById(ref.id) || { id: ref.id, title: ref.title, kind: ref.kind, status: 'wait', body: '' };
  const row = el('div', 'ohd');
  row.appendChild(el('div', 'ohd-t', `📄 핸드아웃 〈${h.title || ref.title}〉 · ${h.kind || ref.kind}${h.given ? ' · ✓ 줬음' : ''}${h.origin && h.origin !== 'scn' ? ' · 새 설정' : ''}`));
  if (h.given) return row;
  const ready = h.status === 'ready', act = el('div', 'oact');
  const v = el('button', 'ghost', '보기'); v.onclick = (e) => { e.stopPropagation(); showHand(h.id); };
  const t = el('button', null, ready ? '글 복사' : '작성 중…'); t.disabled = !ready;
  t.onclick = async (e) => { e.stopPropagation(); try { await Handout.copyText(h); t.textContent = '복사됨'; } catch (_) { t.textContent = '복사 실패'; } };
  const im = el('button', null, ready ? '🖼 이미지 복사' : '작성 중…'); im.disabled = !ready;
  im.onclick = async (e) => { e.stopPropagation(); try { await Handout.copyImage(h); im.textContent = '복사됨'; } catch (er) { im.textContent = '복사 실패'; im.title = String(er.message || er); } };
  act.append(v, t, im); row.appendChild(act); return row;
}
function renderList() {
  const box = $('olist'); box.textContent = '';
  const sg = S && S.suggestions;
  if (!sg) { box.appendChild(el('div', 'ostat', 'PL이 행동하면 선택지가 나타나요.')); return; }
  if (sg.error) { box.appendChild(el('div', 'oerr', '오류: ' + sg.error)); return; }
  const ad = sg.adopted;
  if (!OV && HV.id) { const hh = handById(HV.id); if (hh) box.appendChild(Handout.card(hh, { api, compact: true, onClose: () => showHand(''), refresh: renderList })); } // 브라우저에서 연 오버레이
  (sg.options || []).forEach((o, i) => {
    const c = el('div', 'oopt' + (i === 0 ? ' top' : '') + (i === openIdx ? ' open' : '') + (SEL.idx === i ? ' sel' : '') + (ad && ad.index === i ? ' adopted' : '') + (ad && ad.index !== i ? ' dim' : ''));
    const row = el('div', 'orow');
    row.appendChild(el('span', 'otitle', (ad && ad.index === i ? '✓ ' : '') + (o.handout ? '📄 ' : '') + (o.title || '')));
    row.appendChild(el('span', 'ofit', (o.dup ? '≈ ' : '') + o.fit + '%'));
    row.onclick = () => { openIdx = openIdx === i ? -1 : i; selectOpt(i); renderList(); };
    c.appendChild(row);
    if (o.affinity && o.affinity.length) { const aff = chipsOf(o.affinity, false); aff.classList.add('oaff'); aff.onclick = row.onclick; c.appendChild(aff); } // 둘째 줄: PL별 호감도
    const d = el('div', 'odetail');
    d.appendChild(el('div', 'onarr', o.narration));
    if (o.lazy) { const ex = el('button', 'ghost', '본문 쓰기 ✍'); ex.onclick = async (e) => { e.stopPropagation(); ex.disabled = true; ex.textContent = '쓰는 중…'; try { await api('expand', { index: i }); } catch (er) { ex.disabled = false; ex.textContent = '다시 시도'; } }; d.appendChild(ex); }
    if (o.check) d.appendChild(el('div', 'oextra', '판정 ' + o.check));
    if (o.followup) d.appendChild(el('div', 'oextra', '이어가기 ' + o.followup));
    if (o.handout) d.appendChild(handoutRow(o.handout));
    const act = el('div', 'oact');
    const pick = el('button', null, '채택'); pick.onclick = (e) => { e.stopPropagation(); api('pick', { index: i }); };
    if (sg.partial) pick.disabled = true;
    const copy = el('button', 'ghost', '복사'); copy.onclick = async (e) => { e.stopPropagation(); let t = o.narration; if (o.lazy) { try { const r = await api('expand', { index: i }); if (!r.narration) return; t = r.narration; } catch (er) { return; } } navigator.clipboard && navigator.clipboard.writeText(t); copy.textContent = '복사됨'; };
    act.append(pick, copy); d.appendChild(act);
    c.appendChild(d); box.appendChild(c);
  });
  if (sg.partial) for (let k = (sg.options || []).length; k < (sg.total || 4); k++) box.appendChild(el('div', 'oopt wait', '✍ 작성 중…'));
}
function renderFreeList() {
  const box = $('olist'); box.textContent = '';
  const sg = (FS && FS.suggestions) || [];
  if (!sg.length) box.appendChild(el('div', 'ostat', FS && FS.busy ? '생각 중…' : '대화가 쌓이면 제안이 나타나요.'));
  sg.forEach((x) => {
    const c = el('div', 'ofs' + (x.kind === 'joke' ? ' joke' : ''));
    c.appendChild(el('b', null, (x.kind === 'joke' ? '😜 ' : '') + (x.label ? '[' + x.label + '] ' : '') + (x.title || '제안'))); c.appendChild(document.createTextNode(x.text));
    const cp = el('button', null, '복사'); cp.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(x.text); cp.textContent = '복사됨'; }; c.appendChild(cp);
    box.appendChild(c);
  });
  const N = (FS && FS.notes) || {}, nb = el('div', 'ofn');
  [['decisions', '결정'], ['todos', '할 일']].forEach(([k, label]) => {
    const a = (N[k] || []).filter((x) => !x.done).slice(-4); if (!a.length) return;
    nb.appendChild(el('div', 'sec', label)); a.forEach((x) => nb.appendChild(el('div', null, '· ' + x.text)));
  });
  if (nb.childNodes.length) box.appendChild(nb);
}
function renderMode() {
  const c = $('card'); c.classList.toggle('m-free', MODE === 'free'); c.classList.toggle('m-log', MODE === 'log');
  $('otext').placeholder = MODE === 'free' ? '대화 입력 (Enter)' : 'AI에게 요청 (Enter)';
  if (MODE === 'free') {
    $('oscene').textContent = '💬 자유 모드'; $('ostat').textContent = FS && FS.busy ? '생각 중…' : '';
    $('olist').classList.remove('hidden'); $('ores').classList.add('hidden'); renderFreeList();
  } else if (MODE === 'log') {
    $('oscene').textContent = '📊 로그 성향 분석'; $('ostat').textContent = '이 화면에서는 오버레이에 표시할 내용이 없어요.';
    $('ores').classList.add('hidden');
  }
}
function renderAll() {
  if (MODE !== 'gm') return renderMode();
  $('card').classList.remove('m-free', 'm-log'); $('otext').placeholder = 'AI에게 요청 (Enter)';
  renderHead(); $('olist').classList.toggle('hidden', showRes); $('ores').classList.toggle('hidden', !showRes);
  if (!showRes) renderList();
  const npcs = (S && S.scenario && S.scenario.npcs) || [];
  $('onpc').replaceChildren(...npcs.map((n) => { const o = document.createElement('option'); o.value = n.id || n.name; o.textContent = n.name; return o; }));
}

// ---------- AI 요청 ----------
$('omode').onchange = () => { $('onpc').classList.toggle('hidden', $('omode').value !== 'npc'); $('otext').placeholder = $('omode').value === 'handout' ? '예: 신문 기사, 사건 3일 뒤 (Enter)' : 'AI에게 요청 (Enter)'; };
async function runAsk() {
  if (MODE === 'free') { const t = $('otext').value.trim(); if (!t) return; $('otext').value = ''; api('free/message', { name: '', text: t }); return; }
  if (MODE !== 'gm') return;
  const mode = $('omode').value, text = $('otext').value;
  if ((mode === 'ask' || mode === 'handout') && !text.trim()) return;
  if (mode === 'handout') { // 핸드아웃 요청: 만들어지면 선택지 왼쪽 핸드아웃 창에 나타난다
    $('otext').value = ''; let r; try { r = await api('handout/make', { brief: text }); } catch (e) { r = { error: String(e.message || e) }; }
    if (r && r.id) showHand(r.id); else { showRes = true; const res = $('ores'); res.textContent = ''; res.appendChild(el('div', 'oerr', (r && r.error) || '핸드아웃을 만들지 못했어요')); renderAll(); }
    return;
  }
  const res = $('ores'); showRes = true; res.textContent = ''; res.appendChild(el('div', 'ostat', '만드는 중…')); renderAll();
  $('orun').disabled = true;
  let r; try { r = await api('assist', { mode, npc: mode === 'npc' ? $('onpc').value : null, text, focus: focusOf() }); } catch (e) { r = { error: String(e.message || e) }; }
  $('orun').disabled = false; res.textContent = '';
  const back = el('button', 'ghost', '← 선택지로'); back.style.cssText = 'margin-bottom:6px;background:rgba(255,255,255,.14);color:#fff;border:0;border-radius:8px;padding:3px 9px;cursor:pointer';
  back.onclick = () => { showRes = false; renderAll(); }; res.appendChild(back);
  if (r.error) { res.appendChild(el('div', 'oerr', r.error)); return; }
  if (r.note) res.appendChild(el('div', 'ostat', '※ ' + r.note));
  (r.drafts || []).forEach((d) => {
    const c = el('div', 'odraft'); if (d.label) c.appendChild(el('div', 'ostat', d.label)); c.appendChild(document.createTextNode(d.text));
    const cp = el('button', 'ghost', '복사'); cp.style.cssText = 'display:block;margin-top:6px;background:rgba(255,255,255,.14);color:#fff;border:0;border-radius:8px;padding:3px 9px;cursor:pointer';
    cp.onclick = () => { navigator.clipboard && navigator.clipboard.writeText(d.text); cp.textContent = '복사됨'; }; c.appendChild(cp); res.appendChild(c);
  });
  if (!(r.drafts || []).length) res.appendChild(el('div', 'ostat', '결과가 비었어요. 다시 시도해 보세요.'));
}
$('orun').onclick = runAsk;
$('otext').onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) runAsk(); };

// ---------- 버튼 ----------
$('oauto').onclick = () => { const on = !(S && S.settings && S.settings.sceneAuto === 'high'); if (S && S.settings) S.settings.sceneAuto = on ? 'high' : 'off'; renderHead(); api('settings', { sceneAuto: on ? 'high' : 'off' }); };
$('orefresh').onclick = () => { if (MODE === 'free') return api('free/run'); if (MODE !== 'gm') return; showRes = false; api('refresh'); renderAll(); };

// 배경 투명도(저장됨)
const setAlpha = (v) => { $('card').style.setProperty('--oa', v / 100); };
let a0 = 60; try { const q = localStorage.getItem('ovAlpha'); if (q != null && q !== '') a0 = Math.max(0, Math.min(100, Number(q))); } catch (_) {}
$('oalphar').value = a0; setAlpha(a0);
$('oalphar').oninput = () => { setAlpha($('oalphar').value); try { localStorage.setItem('ovAlpha', $('oalphar').value); } catch (_) {} };
$('oalpha').onclick = () => $('oalphar').classList.toggle('hidden');
$('ofold').onclick = () => { const f = $('card').classList.toggle('folded'); if (OV) OV.fold(f); };
$('ohide').onclick = () => { if (OV) OV.hide(); else window.close(); };

// ---------- 서버 연결 ----------
function connect() {
  const es = new EventSource('/api/events');
  const on = (name, fn) => es.addEventListener(name, (e) => { try { fn(JSON.parse(e.data)); } catch (_) {} });
  on('suggestions', (s) => { if (S) { const fresh = !S.suggestions || S.suggestions.at !== s.at; S.suggestions = s; S.skip = null; openIdx = -1; showRes = false; if (fresh) { SEL.idx = -1; if (HV.id) showHand('', true); } renderFocus(); renderAll(); } });
  on('hand', (v) => { if (S) { S.hand = v; if (MODE === 'gm' && !showRes) renderList(); } });
  on('scenehint', (h) => { if (S) { S.sceneHint = h; renderHead(); } });
  on('placehint', (h) => { if (S) { S.placeHint = h; renderHead(); } });
  on('scenemoved', (m) => { if (S) { S.sceneMoved = m; renderHead(); } });
  on('settings', (st) => { if (S) { S.settings = st; renderHead(); } });
  on('skipped', (k) => { if (S) { S.skip = k; renderHead(); } });
  on('scenario', (s) => { if (S) { S.scenario = s; renderAll(); } });
  on('reader', (r) => { if (S) { S.reader = r; renderHead(); } });
  on('busy', (b) => { busy = !!b; renderHead(); });
  on('mode', (m) => { MODE = m.mode; renderAll(); });
  on('fstate', (f) => { FS = f; if (MODE === 'free') renderMode(); });
  on('reset', (st) => { S = st; openIdx = -1; SEL.idx = -1; HV.id = ''; if (OV) OV.hand({ id: '' }); renderFocus(); renderAll(); });
  es.onerror = () => { $('oscene').textContent = '서버 연결 끊김… 재시도 중'; };
  es.onopen = () => { Promise.all([fetch('/api/state').then((r) => r.json()), fetch('/api/mode').then((r) => r.json()), fetch('/api/free/state').then((r) => r.json())]).then(([st, m, f]) => { S = st; MODE = m.mode; FS = f; renderAll(); }); };
}
Promise.all([fetch('/api/state').then((r) => r.json()), fetch('/api/mode').then((r) => r.json()), fetch('/api/free/state').then((r) => r.json())]).then(([st, m, f]) => { S = st; MODE = m.mode; FS = f; renderAll(); connect(); }).catch(() => { $('oscene').textContent = '서버에 연결할 수 없어요'; setTimeout(() => location.reload(), 3000); });
