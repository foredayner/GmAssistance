// 오버레이의 핸드아웃 창: 선택지 패널 왼쪽(Electron에서는 별도 투명 창)에 평소엔 숨어 있다가
// 핸드아웃이 붙은 선택지를 누르거나 핸드아웃을 요청하면 나타난다. 본문은 서버에서 SSE로 받아 그린다.
const $ = (id) => document.getElementById(id);
const OV = window.overlayAPI || null;
let S = null, cur = '', pin = false;
const api = (path, body) => fetch('/api/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body || {}) }).then((r) => r.json());

function render() {
  const box = $('hbox'); box.textContent = '';
  const h = cur && S && (S.hand || []).find((x) => x.id === cur);
  if (!h) { if (OV) OV.handVisible(false); return; }
  box.appendChild(Handout.card(h, {
    api, compact: true, pinned: pin, refresh: render,
    onPin: () => { pin = !pin; render(); },
    onClose: () => { cur = ''; pin = false; render(); },
  }));
  if (OV) OV.handVisible(true);
}

if (OV) {
  document.body.classList.add('ov');
  let ign = true; OV.setIgnore(true);
  document.addEventListener('mousemove', (e) => { const o = !!(e.target && e.target.closest && e.target.closest('.hdcard')); if (o === ign) { ign = !o; OV.setIgnore(ign); } });
  document.addEventListener('mouseleave', () => { if (!ign) { ign = true; OV.setIgnore(true); } });
  OV.onHand((p) => { // soft: 핸드아웃이 없는 선택지를 눌렀을 때의 닫기 요청 — 고정(📌)해 둔 카드는 그대로 둔다
    if (p && !p.id && p.soft && pin) return;
    cur = (p && p.id) || ''; if (!cur) pin = false; render();
  });
}

function connect() {
  const es = new EventSource('/api/events');
  const on = (name, fn) => es.addEventListener(name, (e) => { try { fn(JSON.parse(e.data)); } catch (_) {} });
  on('hand', (v) => { if (S) { S.hand = v; render(); } });
  on('reset', (st) => { S = st; cur = ''; pin = false; render(); });
  es.onopen = () => fetch('/api/state').then((r) => r.json()).then((st) => { S = st; render(); });
}
fetch('/api/state').then((r) => r.json()).then((st) => { S = st; render(); connect(); }).catch(() => setTimeout(() => location.reload(), 3000));
