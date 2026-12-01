// ==UserScript==
// @name         GM 보조 채팅 연결
// @namespace    gm-assistant
// @version      1.3
// @description  CCFOLIA / Roll20 / Foundry VTT 채팅을 GM 보조 앱으로 보냅니다 (읽기만 하고, 사이트에는 아무것도 쓰지 않습니다)
// @match        https://ccfolia.com/rooms/*
// @match        https://app.roll20.net/editor*
__FOUNDRY_MATCHES__
// @grant        GM_xmlhttpRequest
// @grant        GM_setClipboard
// @grant        unsafeWindow
// @connect      __HOST__
// @noframes
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  if (window.__gmAssistantLoaded) return;
  window.__gmAssistantLoaded = true;

  const BASE = '__BASE__';
  const TOKEN = '__TOKEN__';
  const SITE = /ccfolia/.test(location.hostname) ? 'ccfolia' : /roll20/.test(location.hostname) ? 'roll20' : 'foundry';

  // ===== 설정: 사이트 화면 구조가 바뀌어 채팅을 못 읽으면 여기만 고치면 됩니다 =====
  const CONFIG = {
    ccfolia: {
      listSelector: 'ul[role="log"]',                // 채팅 목록 (실제 CCFOLIA 화면에서 확인함)
      itemSelector: '.MuiListItem-root',             // 채팅 한 줄 (li가 아니라 div)
      nameSelector: '.MuiListItemText-primary',      // 이름(+시간) 영역
      timeSelector: '.MuiTypography-caption',        // 이름 영역 안의 시간 표시(이름에서 제외)
      textSelector: '.MuiListItemText-secondary',    // 본문 영역
      tabSelector: '[role="tab"][aria-selected="true"]', // 현재 채널 탭 (못 찾으면 채널 없이 보냅니다)
    },
    roll20: {
      rootSelector: '#textchat .content',            // 채팅 목록
      itemSelector: '.message',                      // 채팅 한 줄
    },
    foundry: {                                       // Foundry VTT v11~v13 공통 구조(실제 화면으로는 아직 확인 전: 안 읽히면 [진단])
      listSelector: '#chat-log, ol.chat-log',        // 채팅 목록 (사이드바 채팅 탭)
      itemSelector: 'li.chat-message',               // 채팅 한 줄
      nameSelector: '.message-sender',               // 화자(캐릭터/토큰 이름)
      contentSelector: '.message-content',           // 본문
      dropSelector: '.message-metadata, .message-delete, .dice-tooltip, .whisper-to, .card-buttons, button, img, .message-sender', // 본문에서 뺄 것
    },
  };
  const SCAN_MS = 400;     // 화면이 바뀐 뒤 확인하기까지 기다리는 시간
  const FLUSH_MS = 600;    // 앱으로 보내는 주기
  const TAIL = 80;         // 비교에 쓰는 최근 줄 수
  const MAX_FRESH = 25;    // 한 번에 이보다 많은 새 줄이 생기면 목록이 통째로 바뀐 것으로 보고 보내지 않음

  const textOf = (el) => String(el.innerText != null ? el.innerText : el.textContent || '').replace(/ /g, ' ').trim();
  const flat = (el) => String(el.textContent || '').replace(/\s+/g, ' ').trim();

  const ADAPTERS = {
    roll20: {
      items() {
        const root = document.querySelector(CONFIG.roll20.rootSelector);
        return root ? Array.from(root.querySelectorAll(CONFIG.roll20.itemSelector)) : [];
      },
      // Roll20은 같은 사람이 연속으로 말하면 이름(.by)을 생략하므로 직전 이름을 이어 쓴다
      parse(el, ctx) {
        const cl = el.classList;
        const by = el.querySelector('.by');
        let name = by ? flat(by).replace(/[:：]\s*$/, '').trim() : '';
        if (name) ctx.name = name; else name = ctx.name || '';
        const clone = el.cloneNode(true);
        clone.querySelectorAll('.spacer, .avatar, .tstamp, .by, img').forEach((n) => n.remove());
        const text = flat(clone);
        const kind = cl.contains('system') ? 'system' : cl.contains('private') ? 'whisper' : cl.contains('rollresult') ? 'roll' : 'chat';
        return { id: el.getAttribute('data-messageid') || '', name, text, kind, channel: '' };
      },
    },
    foundry: {
      items() {
        const c = CONFIG.foundry;
        const root = document.querySelector(c.listSelector);   // 사이드바 채팅 하나만 본다(팝아웃·알림창과 겹쳐 중복되지 않게)
        return root ? Array.from(root.querySelectorAll(c.itemSelector)) : [];
      },
      parse(el) {
        const c = CONFIG.foundry, cl = el.classList;
        const nm = el.querySelector(c.nameSelector);
        const name = nm ? flat(nm) : '';
        const box = el.querySelector(c.contentSelector) || el;
        const clone = box.cloneNode(true);
        clone.querySelectorAll(c.dropSelector).forEach((n) => n.remove());
        const total = el.querySelector('.dice-total');
        const formula = el.querySelector('.dice-formula');
        const isRoll = cl.contains('roll') || !!total || !!el.querySelector('.dice-roll');
        clone.querySelectorAll('p,div,li,br,h1,h2,h3,h4,tr,td').forEach((n) => n.after(' ')); // 블록끼리 글자가 붙지 않게
        let text;
        if (isRoll && total) {                          // 굴림: "(설명) 수식 ＞ 결과"
          const rest = (() => { const c2 = clone.cloneNode(true); c2.querySelectorAll('.dice-roll').forEach((n) => n.remove()); return flat(c2); })();
          text = [rest, formula ? flat(formula) : '', formula ? '＞' : '', flat(total)].filter(Boolean).join(' ');
        } else text = flat(clone);
        if (!isRoll && /(^|[\s(（])\d*[dD]\d+/.test(text) && /[＞→>]/.test(text)) return { id: el.getAttribute('data-message-id') || '', name, text, kind: 'roll', channel: '' };
        const kind = cl.contains('whisper') || cl.contains('blind') ? 'whisper' : isRoll ? 'roll' : (!name ? 'system' : 'chat');
        return { id: el.getAttribute('data-message-id') || '', name, text, kind, channel: '' };
      },
    },
    ccfolia: {
      items() {
        const c = CONFIG.ccfolia;
        const root = c.listSelector ? document.querySelector(c.listSelector) : null;
        // 목록 안의 모든 채팅 줄(줄마다 감싸는 div가 있어도 찾음). 목록을 못 찾으면 화면 전체에서 찾는다
        return Array.from((root || document).querySelectorAll(c.itemSelector)).filter((el) => el.querySelector(c.textSelector));
      },
      parse(el) {
        const c = CONFIG.ccfolia;
        const pri = el.querySelector(c.nameSelector), sec = el.querySelector(c.textSelector);
        let name = '', text = '';
        let time = '';
        if (pri && sec) {
          const nc = pri.cloneNode(true), tm = nc.querySelector(c.timeSelector);
          if (tm) { time = flat(tm).replace(/^[-\s]+/, ''); tm.remove(); }
          name = flat(nc).replace(/[-\s]+$/, '').trim(); text = textOf(sec);
        } else { const ls = textOf(el).split('\n').map((x) => x.trim()).filter(Boolean); name = ls[0] || ''; text = ls.slice(1).join('\n'); }
        if (!name && !text) return null;
        const tab = document.querySelector(c.tabSelector);
        const isRoll = /(^|[\s(（])\d*[dD]\d+/.test(text) && /[＞→>]/.test(text); // "(1D100<=60) ＞ 33 ＞ 성공" 모양
        return { id: el.id || el.getAttribute('data-id') || (time ? name + '@' + time + '|' + text : ''), name, text, kind: isRoll ? 'roll' : 'chat', channel: tab ? textOf(tab).split('\n')[0].trim() : '' };
      },
    },
  };
  const adapter = ADAPTERS[SITE];

  // ===== 새 줄 찾기: 직전에 본 끝부분이 지금 목록의 어디에 있는지 찾아서 그 뒤만 새 줄로 본다 =====
  // (React가 화면을 다시 그려도, 위쪽 기록이 불려 와도, 채널 탭을 바꿔도 이미 본 줄을 다시 보내지 않기 위해서)
  let prev = null, lastRows = [], queue = [], sent = 0, sending = false, state = 'ok', paused = false, t0 = Date.now(), timer = null;
  const sigOf = (r) => r.id || (r.name + '|' + r.text);

  function collect() {
    const ctx = {}, rows = [];
    for (const el of adapter.items()) { try { const r = adapter.parse(el, ctx); if (r && r.text) rows.push(r); } catch (e) { /* 한 줄 실패는 건너뜀 */ } }
    return rows.slice(-TAIL);
  }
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
    if (start < 0) return; // 목록이 통째로 바뀜(채널 탭 전환 등): 보내지 않고 기준만 갱신
    const fresh = rows.slice(start);
    if (fresh.length > MAX_FRESH) return;
    fresh.forEach((r) => queue.push(r));
    render();
  }
  function schedule() { clearTimeout(timer); timer = setTimeout(scan, SCAN_MS); }

  // ===== 앱으로 보내기 =====
  function flush() {
    if (sending || !queue.length || state === 'token') return;
    const batch = queue.splice(0, 50);
    sending = true;
    GM_xmlhttpRequest({
      method: 'POST', url: BASE + '/api/ingest', timeout: 8000,
      headers: { 'content-type': 'application/json', 'x-gm-token': TOKEN },
      data: JSON.stringify({ site: SITE, msgs: batch }),
      onload: (r) => {
        sending = false;
        if (r.status === 200) { sent += batch.length; state = 'ok'; }
        else if (r.status === 401) { state = 'token'; }
        else if (r.status === 409) { state = 'busy'; }       // 앱이 로그 재생 중: 이번 줄은 버림
        else { state = 'err'; queue.unshift(...batch); }
        queue.length = Math.min(queue.length, 300); render();
      },
      onerror: () => { sending = false; state = 'err'; queue.unshift(...batch); queue.length = Math.min(queue.length, 300); render(); },
      ontimeout: () => { sending = false; state = 'err'; queue.unshift(...batch); queue.length = Math.min(queue.length, 300); render(); },
    });
  }

  // ===== 작은 상태 표시 (왼쪽 아래) =====
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;left:8px;bottom:8px;z-index:2147483647;font:12px/1.4 system-ui,sans-serif;background:rgba(20,22,26,.88);color:#e6e8ec;border:1px solid #444;border-radius:8px;padding:4px 8px;display:flex;gap:8px;align-items:center;opacity:.8';
  const label = document.createElement('span'); const diagBtn = document.createElement('button');
  diagBtn.textContent = '진단'; diagBtn.title = '읽은 채팅 구조를 복사합니다 (읽기가 이상할 때 개발자에게 붙여넣기)';
  diagBtn.style.cssText = 'font:11px system-ui;background:#2c313a;color:#e6e8ec;border:1px solid #555;border-radius:5px;padding:1px 6px;cursor:pointer';
  box.append(label, diagBtn); document.body.appendChild(box);
  const MSG = { ok: ['#4cd37b', '연결됨'], err: ['#e5a14b', '앱에 연결 안 됨(재시도 중)'], token: ['#e5534b', '토큰 불일치: 스크립트를 다시 설치하세요'], busy: ['#e5a14b', '앱이 로그 재생 중'] };
  function render() {
    const m = paused ? ['#8b93a1', '일시정지'] : MSG[state];
    label.innerHTML = '<span style="color:' + m[0] + '">●</span> GM보조 ' + m[1] + ' · ' + sent + '건';
    label.title = '클릭하면 일시정지/재개';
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
  const drag = makeDraggable(box, box, 'gmAssistPos');
  const rsBtn = document.createElement('button'); rsBtn.textContent = '↺'; rsBtn.title = '패널 위치 초기화';
  rsBtn.style.cssText = diagBtn.style.cssText; rsBtn.onclick = () => drag.reset(); box.appendChild(rsBtn);
  label.style.cursor = 'pointer';
  label.onclick = () => { if (drag.isDragged()) return; paused = !paused; if (!paused) { prev = null; t0 = Date.now(); } render(); };
  diagBtn.onclick = () => {
    const els = adapter.items();
    const gw = (typeof unsafeWindow !== 'undefined' && unsafeWindow.game) || null;
    const info = { ver: '1.3', site: SITE, foundry: gw ? { version: gw.version || '', system: gw.system && gw.system.id || '' } : undefined, path: location.pathname, itemCount: els.length, parsedLast3: lastRows.slice(-3), htmlLast3: els.slice(-3).map((e) => e.outerHTML.slice(0, 2500)), tabs: Array.from(document.querySelectorAll('[role="tab"]')).slice(0, 8).map((t) => textOf(t) + (t.getAttribute('aria-selected') === 'true' ? ' *' : '')) };
    const s = JSON.stringify(info, null, 1);
    try { GM_setClipboard(s); } catch (e) { try { navigator.clipboard.writeText(s); } catch (e2) { console.log(s); } }
    label.textContent = '진단 정보를 복사했어요. 채팅에 붙여넣어 주세요';
    setTimeout(render, 3000);
  };

  new MutationObserver(schedule).observe(document.body, { childList: true, subtree: true });
  setInterval(scan, 2000);   // 화면 변화를 놓쳤을 때를 위한 안전망
  setInterval(flush, FLUSH_MS);
  render(); scan();
})();
