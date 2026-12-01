// ==UserScript==
// @name         GM 보조 KEY 채팅 연결 (앱 AI)
// @namespace    gm-assistant-key
// @version      1.3
// @description  CCFOLIA의 "앱" 채팅 탭을 읽어 GM 보조 앱으로 보내고, 앱이 만든 KEY의 답을 채팅창에 보냅니다. AI 전용 브라우저 프로필에만 설치하세요.
// @match        https://ccfolia.com/rooms/*
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @connect      __HOST__
// @noframes
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  if (window.__keyAiLoaded) return;
  window.__keyAiLoaded = true;

  const BASE = '__BASE__';
  const TOKEN = '__TOKEN__';

  // ===== 설정: 사이트 화면 구조가 바뀌어 읽기/보내기가 안 되면 여기만 고치면 됩니다 =====
  // 읽기 선택자는 기존 GM 보조 채팅 연결(읽기 전용)과 같은 값입니다. 보내기 선택자는 실제 방에서 아직 확인하지 못했어요: 안 되면 [진단]을 눌러 내용을 보내 주세요.
  const CONFIG = {
    listSelector: 'ul[role="log"]',
    itemSelector: '.MuiListItem-root',
    nameSelector: '.MuiListItemText-primary',
    timeSelector: '.MuiTypography-caption',
    textSelector: '.MuiListItemText-secondary',
    tabSelector: 'button.MuiTab-root',               // 채팅 탭들 (첫 탭만 role=tab이고 나머지는 role=button이라 클래스로 찾습니다. 선택된 탭은 Mui-selected)
    inputSelectors: ['form textarea', 'textarea[name="text"]', 'textarea'], // 채팅 입력창 후보(앞에서부터 찾고, 화면에 보이는 것 중 가장 아래 것을 씁니다)
    sendButtonText: /(送信|전송|보내기|send)/i,       // 전송 버튼의 aria-label/title/글자
    sendMode: 'auto',                                // auto: 전송 버튼이 있으면 누르고 없으면 Enter / button: 버튼만 / enter: Enter만
  };
  const SCAN_MS = 400, TAIL = 80, MAX_FRESH = 25;

  const textOf = (el) => String(el.innerText != null ? el.innerText : el.textContent || '').replace(/ /g, ' ').trim();
  const flat = (el) => String(el.textContent || '').replace(/\s+/g, ' ').trim();
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const visible = (el) => { const r = el.getBoundingClientRect(); const cs = getComputedStyle(el); return r.width > 0 && r.height > 0 && cs.visibility !== 'hidden' && cs.display !== 'none'; };

  // ----- 상태 -----
  let tabName = '앱', keyName = 'KEY', timerKind = '시작 전';
  let prev = null, lastRows = [], queue = [], sent = 0, readCount = 0, sending = false, sendingMsg = false, state = 'ok', paused = false, t0 = Date.now(), timer = null;

  const tabLabel = (t) => textOf(t).split('\n')[0].trim(); // 안 읽은 수 배지("메인\n0")는 둘째 줄에 붙으므로 첫 줄만 쓴다
  const allTabs = () => Array.from(document.querySelectorAll(CONFIG.tabSelector)).filter((t) => !t.disabled && !t.getAttribute('aria-label') && tabLabel(t)); // "탭 추가" 버튼(비활성, 라벨 있음) 제외
  const selectedTab = () => allTabs().find((t) => t.classList.contains('Mui-selected') || t.getAttribute('aria-selected') === 'true') || null;
  const findTab = (name) => { const want = String(name).trim().toLowerCase(); return allTabs().find((t) => tabLabel(t).toLowerCase() === want) || null; };
  const findInput = () => {
    for (const sel of CONFIG.inputSelectors) {
      const c = Array.from(document.querySelectorAll(sel)).filter(visible);
      if (c.length) return c.sort((a, b) => b.getBoundingClientRect().top - a.getBoundingClientRect().top)[0];
    }
    return null;
  };

  // ===== 읽기: "앱" 탭의 새 줄만 앱으로 보낸다 =====
  function parse(el) {
    const c = CONFIG;
    const pri = el.querySelector(c.nameSelector), sec = el.querySelector(c.textSelector);
    let name = '', text = '', time = '';
    if (pri && sec) {
      const nc = pri.cloneNode(true), tm = nc.querySelector(c.timeSelector);
      if (tm) { time = flat(tm).replace(/^[-\s]+/, ''); tm.remove(); }
      name = flat(nc).replace(/[-\s]+$/, '').trim(); text = textOf(sec);
    } else { const ls = textOf(el).split('\n').map((x) => x.trim()).filter(Boolean); name = ls[0] || ''; text = ls.slice(1).join('\n'); }
    if (!name && !text) return null;
    const tab = selectedTab();
    const isRoll = /(^|[\s(（])\d*[dD]\d+/.test(text) && /[＞→>]/.test(text);
    return { id: el.id || el.getAttribute('data-id') || (time ? name + '@' + time + '|' + text : ''), name, text, kind: isRoll ? 'roll' : 'chat', channel: tab ? tabLabel(tab) : '' };
  }
  function collect() {
    const root = document.querySelector(CONFIG.listSelector), rows = [];
    for (const el of Array.from((root || document).querySelectorAll(CONFIG.itemSelector)).filter((e) => e.querySelector(CONFIG.textSelector))) { try { const r = parse(el); if (r && r.text) rows.push(r); } catch (e) { /* 한 줄 실패는 건너뜀 */ } }
    return rows.slice(-TAIL);
  }
  const sigOf = (r) => r.id || (r.name + '|' + r.text);
  function scan() {
    if (paused) return;
    const rows = collect(); lastRows = rows;
    const sigs = rows.map(sigOf);
    if (prev === null) { if (sigs.length || Date.now() - t0 > 8000) prev = sigs; return; } // 처음에는 이미 있던 기록을 보내지 않는다
    if (!sigs.length) return;
    let start = -1;
    if (!prev.length) start = 0;
    for (let k = Math.min(3, prev.length); k >= 1 && start < 0; k--) {
      const suf = prev.slice(-k);
      for (let j = sigs.length - k; j >= 0; j--) if (suf.every((x, t) => sigs[j + t] === x)) { start = j + k; break; }
    }
    prev = sigs;
    if (start < 0) return; // 목록이 통째로 바뀜(탭 전환 등): 보내지 않고 기준만 갱신
    const fresh = rows.slice(start);
    if (fresh.length > MAX_FRESH) return;
    fresh.forEach((r) => queue.push(r));
    render();
  }
  const schedule = () => { clearTimeout(timer); timer = setTimeout(scan, SCAN_MS); };

  function req(method, path, body, cb) {
    GM_xmlhttpRequest({
      method, url: BASE + path, timeout: 8000,
      headers: { 'content-type': 'application/json', 'x-gm-token': TOKEN },
      data: body ? JSON.stringify(body) : undefined,
      onload: (r) => cb(null, r), onerror: () => cb('err'), ontimeout: () => cb('err'),
    });
  }
  function flush() {
    if (sending || !queue.length || state === 'token') return;
    const batch = queue.splice(0, 50); sending = true;
    req('POST', '/api/key/ext/ingest', { msgs: batch }, (err, r) => {
      sending = false;
      if (err) { state = 'err'; queue.unshift(...batch); }
      else if (r.status === 200) { readCount += batch.length; state = 'ok'; }
      else if (r.status === 401) state = 'token';
      else { state = 'err'; queue.unshift(...batch); }
      queue.length = Math.min(queue.length, 300); render();
    });
  }

  // ===== 보내기: 앱이 만든 글을 입력창에 넣고 전송 =====
  async function ensureTab() {
    const cur = selectedTab();
    if (cur && tabLabel(cur).toLowerCase() === String(tabName).trim().toLowerCase()) return true;
    const t = findTab(tabName);
    if (!t) return false; // 탭을 못 찾으면 보내지 않는다(다른 탭으로 잘못 보내지 않게)
    t.click(); await sleep(500);
    const now = selectedTab();
    return !!now && tabLabel(now).toLowerCase() === String(tabName).trim().toLowerCase();
  }
  async function sendText(text) {
    if (!(await ensureTab())) throw new Error('"' + tabName + '" 탭을 찾지 못했어요 (현재 탭: ' + allTabs().map((t) => tabLabel(t) + (t.classList.contains('Mui-selected') ? '*' : '')).join(', ') + ')');
    const input = findInput();
    if (!input) throw new Error('채팅 입력창을 찾지 못했어요');
    input.focus();
    const setter = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set;
    setter.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    await sleep(200);
    const mode = CONFIG.sendMode;
    let clicked = false;
    if (mode !== 'enter') {
      const scope = input.closest('form') || document;
      const btn = Array.from(scope.querySelectorAll('button')).filter(visible).find((b) => b.type === 'submit' || CONFIG.sendButtonText.test((b.getAttribute('aria-label') || '') + ' ' + (b.title || '') + ' ' + (b.textContent || '')));
      if (btn && !btn.disabled) { btn.click(); clicked = true; }
    }
    if (!clicked && mode !== 'button') {
      for (const type of ['keydown', 'keypress', 'keyup']) input.dispatchEvent(new KeyboardEvent(type, { key: 'Enter', code: 'Enter', keyCode: 13, which: 13, bubbles: true, cancelable: true }));
    }
    // 긴 글은 입력창이 비워지기까지 오래 걸릴 수 있어 최대 3초까지 기다린다. 그래도 그대로면 채팅에 같은 글이 올라왔는지 확인한 뒤에 실패로 판단한다(올라갔는데 실패로 보면 다시 보내 중복된다)
    const want = text.replace(/\s+/g, ' ').trim();
    for (let i = 0; i < 15; i++) { await sleep(200); if (String(input.value || '').trim() !== text.trim()) return; }
    const posted = collect().slice(-12).some((r) => String(r.text || '').replace(/\s+/g, ' ').trim() === want);
    if (posted) return;
    throw new Error('전송되지 않았어요(입력창이 그대로예요)');
  }
  function poll() {
    if (sendingMsg || state === 'token') return;
    const q = '?input=' + (findInput() ? 1 : 0) + '&tab=' + (findTab(tabName) ? 1 : 0) + '&sent=' + sent + (findTab(tabName) ? '' : '&tabs=' + encodeURIComponent(allTabs().map((t) => tabLabel(t)).join('|')));
    req('GET', '/api/key/ext/outbox' + q, null, async (err, r) => {
      if (err) { state = 'err'; render(); return; }
      if (r.status === 401) { state = 'token'; render(); return; }
      if (r.status !== 200) return;
      state = 'ok';
      let d; try { d = JSON.parse(r.responseText); } catch (e) { return; }
      if (d.tab) tabName = d.tab; if (d.keyName) keyName = d.keyName;
      if (!d.item || paused || sendingMsg) { render(); return; }
      sendingMsg = true;
      try { await sendText(d.item.text); sent++; req('POST', '/api/key/ext/ack', { id: d.item.id, ok: true }, () => {}); }
      catch (e) { req('POST', '/api/key/ext/ack', { id: d.item.id, ok: false, error: String(e.message || e) }, () => {}); }
      sendingMsg = false; render();
    });
  }

  // ===== 작은 상태 표시 (왼쪽 아래, 끌어서 이동 가능) =====
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:8px;bottom:46px;z-index:2147483647;cursor:move;font:12px/1.4 system-ui,sans-serif;background:rgba(20,22,26,.88);color:#e6e8ec;border:1px solid #444;border-radius:8px;padding:4px 8px;display:flex;gap:8px;align-items:center;opacity:.8';
  const label = document.createElement('span'); const diagBtn = document.createElement('button');
  diagBtn.textContent = '진단'; diagBtn.title = '입력창·전송 버튼·탭 구조를 복사합니다 (보내기가 안 될 때 개발자에게 붙여넣기)';
  diagBtn.style.cssText = 'font:11px system-ui;background:#2c313a;color:#e6e8ec;border:1px solid #555;border-radius:5px;padding:1px 6px;cursor:pointer';
  box.append(label, diagBtn); document.body.appendChild(box);
  const MSG = { ok: ['#4cd37b', '연결됨'], err: ['#e5a14b', '앱에 연결 안 됨(재시도 중)'], token: ['#e5534b', '토큰 불일치: 스크립트를 다시 설치하세요'] };
  function render() {
    const m = paused ? ['#8b93a1', '일시정지'] : MSG[state];
    label.innerHTML = '<span style="color:' + m[0] + '">●</span> KEY ' + m[1] + ' · 읽음 ' + readCount + ' · 보냄 ' + sent;
    label.title = '타이머: ' + timerKind + ' · 클릭하면 일시정지/재개 (일시정지 중에는 읽지도 보내지도 않아요)';
  }

  // ---------- 패널 끌기(마우스·터치·펜) ----------
  function makeDraggable(box, handle, storeKey) {
    const def = { left: box.style.left, right: box.style.right, top: box.style.top, bottom: box.style.bottom };
    let dragged = false;
    const place = (l, t) => { box.style.left = l + 'px'; box.style.top = t + 'px'; box.style.right = 'auto'; box.style.bottom = 'auto'; };
    const clamp = () => { const r = box.getBoundingClientRect(); place(Math.max(0, Math.min(innerWidth - r.width, r.left)), Math.max(0, Math.min(innerHeight - r.height, r.top))); };
    try { const sp = JSON.parse(localStorage.getItem(storeKey) || 'null'); if (sp && Number.isFinite(sp.l) && Number.isFinite(sp.t)) { place(sp.l, sp.t); clamp(); } } catch (e) { /* 저장소를 못 쓰면 기본 위치 */ }
    handle.style.touchAction = 'none'; handle.style.cursor = 'move'; // 터치로 끌 때 페이지가 같이 스크롤되지 않게
    handle.addEventListener('pointerdown', (e) => {
      if ((e.button || 0) > 0 || (e.target.closest && e.target.closest('button,input,textarea,label,a,select'))) return;
      const r = box.getBoundingClientRect(), dx = e.clientX - r.left, dy = e.clientY - r.top; let moved = false;
      const mv = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        if (!moved && Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) < 5) return;
        moved = true; ev.preventDefault();
        place(Math.max(0, Math.min(innerWidth - box.offsetWidth, ev.clientX - dx)), Math.max(0, Math.min(innerHeight - box.offsetHeight, ev.clientY - dy)));
      };
      const up = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        document.removeEventListener('pointermove', mv); document.removeEventListener('pointerup', up); document.removeEventListener('pointercancel', up);
        if (moved) { dragged = true; setTimeout(() => { dragged = false; }, 80); try { localStorage.setItem(storeKey, JSON.stringify({ l: parseInt(box.style.left, 10), t: parseInt(box.style.top, 10) })); } catch (er) { /* 무시 */ } }
      };
      document.addEventListener('pointermove', mv, { passive: false }); document.addEventListener('pointerup', up); document.addEventListener('pointercancel', up);
    });
    window.addEventListener('resize', () => { if (box.style.top) clamp(); }); // 창 크기가 바뀌어 화면 밖으로 벗어나면 안쪽으로 당긴다
    return {
      isDragged: () => dragged,
      reset: () => { try { localStorage.removeItem(storeKey); } catch (e) { /* 무시 */ } box.style.left = def.left; box.style.right = def.right; box.style.top = def.top; box.style.bottom = def.bottom; },
    };
  }
  const drag = makeDraggable(box, box, 'keyAiPos'); // 위치는 기억한다(예전 저장값 그대로 사용)
  const rsBtn = document.createElement('button'); rsBtn.textContent = '↺'; rsBtn.title = '패널 위치 초기화';
  rsBtn.style.cssText = diagBtn.style.cssText; rsBtn.onclick = () => drag.reset(); box.appendChild(rsBtn);
  label.style.cursor = 'pointer';
  label.onclick = () => { if (drag.isDragged()) return; paused = !paused; if (!paused) { prev = null; t0 = Date.now(); } render(); };
  diagBtn.onclick = () => {
    const input = findInput(), form = input && input.closest('form');
    const info = {
      ver: '1.3', path: location.pathname, tabName, keyName, selectedTab: selectedTab() ? tabLabel(selectedTab()) : null, timer: timerKind,
      tabs: allTabs().slice(0, 10).map((t) => tabLabel(t) + (t.classList.contains('Mui-selected') ? ' *' : '')),
      input: input ? input.outerHTML.slice(0, 600) : null,
      form: form ? form.outerHTML.slice(0, 2500) : null,
      buttons: Array.from((form || document).querySelectorAll('button')).slice(0, 12).map((b) => b.outerHTML.slice(0, 300)),
      parsedLast3: lastRows.slice(-3),
    };
    const s = JSON.stringify(info, null, 1);
    try { GM_setClipboard(s); } catch (e) { try { navigator.clipboard.writeText(s); } catch (e2) { console.log(s); } }
    label.textContent = '진단 정보를 복사했어요. 채팅에 붙여넣어 주세요';
    setTimeout(render, 3000);
  };

  // 타이머: 이 창이 가려지거나 최소화돼 크롬이 "숨김 탭"으로 보면 일반 타이머는 최대 1분에 한 번으로 느려진다.
  // Web Worker 안의 타이머는 그 제한을 받지 않으므로, 200ms 박자를 Worker에서 받아 읽기·전송·폴링을 돌린다. Worker를 못 만들면 일반 타이머로 대신한다.
  let tickN = 0;
  const tick = () => { tickN++; if (tickN % 3 === 0) flush(); if (tickN % 5 === 0) { scan(); poll(); } };
  const fallbackTimer = () => { if (timerKind !== '일반 타이머') { timerKind = '일반 타이머'; setInterval(tick, 200); render(); } };
  try {
    const url = URL.createObjectURL(new Blob(['setInterval(function(){postMessage(1)},200)'], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = () => { if (timerKind !== 'Worker 타이머') { timerKind = 'Worker 타이머'; render(); } tick(); };
    w.onerror = () => { try { w.terminate(); } catch (e) { /* 무시 */ } fallbackTimer(); };
    setTimeout(() => { if (timerKind === '시작 전') fallbackTimer(); }, 2500); // Worker가 조용히 막힌 경우
  } catch (e) { fallbackTimer(); }
  document.addEventListener('visibilitychange', () => { if (!document.hidden) { scan(); poll(); } });
  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  render(); scan();
})();
