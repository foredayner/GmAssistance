// ==UserScript==
// @name         GM 보조 KEYMeme (짤 스크린 띄우기)
// @namespace    gm-assistant-keymeme
// @version      0.5
// @description  방장(MAIN) 창에서 제목이 '_'로 시작하는 스크린 패널을 켰다가 자동으로 끕니다. KEY가 답에 붙인 짤을 GM 보조 앱에서 받아 띄웁니다. 방장 계정의 창에만 설치하세요.
// @match        https://ccfolia.com/rooms/*
// @grant        GM_xmlhttpRequest
// @connect      __HOST__
// @noframes
// @run-at       document-idle
// ==/UserScript==

(function () {
  'use strict';
  if (window.__keyMemeLoaded) return;
  window.__keyMemeLoaded = true;

  const BASE = '__BASE__';
  const TOKEN = '__TOKEN__';

  // ---------- 설정 ----------
  const CFG_KEY = 'keymeme.cfg';
  const cfg = { prefix: '_', seconds: 8, paused: false };
  try { Object.assign(cfg, JSON.parse(localStorage.getItem(CFG_KEY) || '{}')); } catch (_) { /* 기본값 */ }
  if (cfg.prefix === '짤:') cfg.prefix = '_'; // 예전 기본값은 새 기본값('_')으로 옮긴다
  cfg.paused = false; // 일시정지는 저장하지 않고 매번 꺼진 상태로 시작
  const saveCfg = () => { try { localStorage.setItem(CFG_KEY, JSON.stringify({ prefix: cfg.prefix, seconds: cfg.seconds })); } catch (_) { /* 저장 실패는 무시 */ } };

  // ---------- 도우미 ----------
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  async function waitFor(fn, ms = 8000, step = 100) { const t = Date.now(); for (;;) { let v = null; try { v = fn(); } catch (_) { /* 다시 */ } if (v) return v; if (Date.now() - t > ms) return null; await sleep(step); } }
  const txt = (e) => (e && e.textContent || '').replace(/\s+/g, ' ').trim();
  const norm = (s) => String(s == null ? '' : s).replace(/\s+/g, '').toLowerCase();
  function realClick(el) {
    const r = el.getBoundingClientRect();
    const o = { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + r.height / 2, button: 0 };
    ['pointerdown', 'mousedown', 'pointerup', 'mouseup', 'click'].forEach((n) => {
      const isPtr = n.startsWith('pointer') && typeof PointerEvent === 'function';
      el.dispatchEvent(isPtr ? new PointerEvent(n, { ...o, pointerType: 'mouse', isPrimary: true }) : new MouseEvent(n.replace('pointer', 'mouse'), o));
    });
  }
  const LIST_BTN = 'button[aria-label="[GM] 스크린 패널 목록"]';
  const ITEM_BTN = 'button[aria-label="패널 표시"],button[aria-label="패널 비표시"]';
  const items = () => [...document.querySelectorAll('li')].filter((li) => li.querySelector(ITEM_BTN));
  const isOn = (li) => li.querySelector(ITEM_BTN).getAttribute('aria-label') === '패널 비표시'; // 라벨은 '누르면 할 동작'이라서 '비표시'면 지금 켜져 있는 것
  const primary = (li) => txt(li.querySelector('.MuiListItemText-primary'));
  const secondary = (li) => txt(li.querySelector('.MuiListItemText-secondary'));
  // 짤 패널이면 그 제목을, 아니면 '' (스토리용 스크린은 절대 건드리지 않음)
  function memeTitle(li) {
    const c = [primary(li), secondary(li)].filter(Boolean);
    if (!cfg.prefix) return c[0] || '';
    return c.find((t) => t.startsWith(cfg.prefix)) || '';
  }
  async function ensureList() {
    if (items().length) return true;
    const t = document.querySelector(LIST_BTN);
    if (!t) return false;
    t.click();
    await waitFor(() => items().length, 3000, 200);
    return items().length > 0;
  }

  // ---------- 로그 ----------
  let logEl = null;
  const log = (s) => { if (logEl) { logEl.value += s + '\n'; logEl.scrollTop = logEl.scrollHeight; } };
  let lastWhy = ''; // 마지막으로 실패한 이유(서버에 알려 준다)
  const fail = (why) => { lastWhy = why; log(why); return false; };

  // ---------- 찾기·켜기·끄기 ----------
  function find(name) {
    const n = norm(name); if (!n) return null;
    const memes = items().filter((l) => memeTitle(l));
    const exact = memes.find((l) => norm(memeTitle(l)) === n || norm(memeTitle(l)) === norm(cfg.prefix + name));
    if (exact) return exact;
    const part = memes.filter((l) => norm(memeTitle(l)).includes(n));
    if (part.length === 1) return part[0];
    if (part.length > 1) log('이름이 여러 개와 맞아요: ' + part.map(memeTitle).join(' / '));
    return null;
  }
  async function setLi(title, want) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const li = items().find((l) => memeTitle(l) === title);
      if (!li) return false;
      if (isOn(li) === want) return true;
      const b = li.querySelector(ITEM_BTN);
      if (attempt === 0) b.click(); else realClick(b);
      const ok = await waitFor(() => { const l = items().find((x) => memeTitle(x) === title); return l && isOn(l) === want; }, 1500, 100);
      if (ok) return true;
    }
    return false;
  }

  // 한 번에 하나씩만 실행(동시에 여러 번 불려도 순서대로)
  let chain = Promise.resolve();
  const enqueue = (fn) => { const p = chain.then(fn); chain = p.catch(() => {}); return p; };

  let curTitle = null; let timer = null; let knownN = 0;
  const stopTimer = () => { if (timer) { clearTimeout(timer); timer = null; } };

  function show(name, opts) {
    opts = opts || {};
    if (cfg.paused) return Promise.resolve(fail('일시정지 중이라 건너뜀: ' + name));
    return enqueue(async () => {
      if (!(await ensureList())) return fail('스크린 패널 목록을 못 열었어요(방장 창인지 확인하세요)');
      const li = find(name);
      if (!li) return fail('못 찾음: ' + name + ' (방의 스크린 제목이 "' + cfg.prefix + name + '"인지 확인하세요)');
      const title = memeTitle(li);
      stopTimer();
      for (const l of items()) { const t = memeTitle(l); if (t && t !== title && isOn(l)) await setLi(t, false); } // 다른 짤은 먼저 끔
      if (!(await setLi(title, true))) return fail('켜기 실패: ' + title);
      curTitle = title;
      const sec = Number(opts.seconds != null ? opts.seconds : cfg.seconds);
      log('켬: ' + title + (sec > 0 ? ' (' + sec + '초 뒤 자동으로 끔)' : ' (자동으로 끄지 않음)'));
      if (sec > 0) timer = setTimeout(() => { hide(title); }, sec * 1000);
      renderList();
      return true;
    });
  }
  function hide(name) {
    if (name == null) return hideAll();
    return enqueue(async () => {
      if (!(await ensureList())) return false;
      const li = find(name); if (!li) { log('못 찾음: ' + name); return false; }
      const title = memeTitle(li);
      const ok = await setLi(title, false);
      if (curTitle === title) { stopTimer(); curTitle = null; }
      log(ok ? '끔: ' + title : '끄기 실패: ' + title);
      renderList();
      return ok;
    });
  }
  function hideAll() {
    return enqueue(async () => {
      stopTimer(); curTitle = null;
      if (!(await ensureList())) return false;
      let n = 0;
      for (const l of items()) { const t = memeTitle(l); if (t && isOn(l)) { if (await setLi(t, false)) n++; } }
      log('짤 ' + n + '개 끔');
      renderList();
      return true;
    });
  }
  async function readList() {
    if (!(await ensureList())) return [];
    return items().filter((l) => memeTitle(l)).map((l) => ({ title: memeTitle(l), name: memeTitle(l).slice(cfg.prefix.length).trim(), on: isOn(l) }));
  }
  function pause(v) { cfg.paused = v !== false; if (pauseEl) pauseEl.checked = cfg.paused; log(cfg.paused ? '일시정지: 짤을 띄우지 않아요' : '일시정지 해제'); renderState(); return cfg.paused; }

  // ---------- GM 보조 앱과의 통신 (토큰 필요) ----------
  let state = 'ok', polling = false, lastPoll = 0, lastTitles = '';
  function req(method, path, body, cb) {
    GM_xmlhttpRequest({
      method, url: BASE + path, timeout: 8000,
      headers: { 'content-type': 'application/json', 'x-gm-token': TOKEN },
      data: body ? JSON.stringify(body) : undefined,
      onload: (r) => cb(null, r), onerror: () => cb('err'), ontimeout: () => cb('err'),
    });
  }
  function poll() { // 앱에 "띄울 짤 있어요?"라고 물어본다(1초 남짓마다). 일시정지 중에는 짤을 받지 않고 신호만 보낸다
    if (polling) return;
    polling = true; lastPoll = Date.now();
    const q = '?list=' + (items().length ? 1 : 0) + '&n=' + knownN + (cfg.paused ? '&hold=1' : '');
    req('GET', '/api/key/ext/meme' + q, null, async (err, r) => {
      try {
        if (err) { state = 'err'; return; }
        if (r.status === 401) { state = 'token'; return; }
        if (r.status !== 200) { state = 'err'; return; }
        state = 'ok';
        let d; try { d = JSON.parse(r.responseText); } catch (e) { return; }
        if (d.item && !cfg.paused) {
          lastWhy = '';
          const ok = await show(d.item.name);
          req('POST', '/api/key/ext/meme-ack', { id: d.item.id, name: d.item.name, ok, error: ok ? '' : lastWhy }, () => {});
        }
      } finally { polling = false; renderState(); }
    });
  }
  function reportTitles(l, add) { // 방의 짤 패널 이름을 앱에 알려 준다. add(목록 읽기 버튼)이면 앱의 짤 목록에 없는 이름을 추가·저장하게 한다
    const names = l.map((m) => m.name || m.title), sig = JSON.stringify(names);
    if (!add) { if (sig === lastTitles) return; lastTitles = sig; }
    req('POST', '/api/key/ext/meme-titles', add ? { titles: names, add: true } : { titles: names }, () => {});
  }

  // ---------- 화면(작은 패널) ----------
  const box = document.createElement('div');
  box.style.cssText = 'position:fixed;right:8px;bottom:8px;z-index:2147483647;width:300px;background:#222;color:#eee;font:12px sans-serif;border:1px solid #888;border-radius:8px;padding:8px;';
  box.innerHTML = '<div id="km-head" style="cursor:pointer"><b>KEYMeme</b> <small id="km-sum"></small><button id="km-x" style="float:right">×</button><button id="km-rs" style="float:right;margin-right:4px" title="패널 위치 초기화">↺</button></div>' +
    '<div id="km-body">' +
    '<div style="margin:6px 0">제목 접두어 <input id="km-pre" size="6"> 표시 <input id="km-sec" size="2">초 <label><input type="checkbox" id="km-pause"> 일시정지</label></div>' +
    '<div id="km-btns" style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px"></div>' +
    '<div id="km-list" style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:6px"></div>' +
    '<textarea id="km-log" style="width:100%;height:90px;font-size:11px;background:#111;color:#cfc" readonly></textarea>' +
    '</div>';
  document.body.appendChild(box);
  const $ = (id) => box.querySelector('#' + id);
  logEl = $('km-log');
  const pauseEl = $('km-pause');
  $('km-pre').value = cfg.prefix; $('km-sec').value = cfg.seconds;
  $('km-pre').onchange = (e) => { cfg.prefix = e.target.value; saveCfg(); renderList(); };
  $('km-sec').onchange = (e) => { const v = Number(e.target.value); cfg.seconds = Number.isFinite(v) && v >= 0 ? v : 8; e.target.value = cfg.seconds; saveCfg(); };
  pauseEl.onchange = (e) => pause(e.target.checked);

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
  const drag = makeDraggable(box, $('km-head'), 'keymemePos');
  $('km-rs').onclick = (e) => { e.stopPropagation(); drag.reset(); };
  $('km-x').onclick = (e) => { e.stopPropagation(); box.remove(); };
  $('km-head').onclick = () => { if (drag.isDragged()) return; const b = $('km-body'); b.style.display = b.style.display === 'none' ? '' : 'none'; };
  const addBtn = (t, fn) => { const b = document.createElement('button'); b.textContent = t; b.onclick = async () => { try { await fn(); } catch (e) { log('오류: ' + e.message); } }; $('km-btns').appendChild(b); };

  const STATE_MSG = { ok: '● 앱 연결됨', err: '● 앱 연결 안 됨', token: '● 토큰 불일치(재설치)' };
  function renderState() {
    const s = $('km-sum'); if (!s) return;
    s.textContent = (cfg.paused ? '⏸ 일시정지 · ' : '') + STATE_MSG[state] + (knownN ? ' · 짤 ' + knownN + '개' : '');
    s.style.color = state === 'ok' ? '#7fdc9b' : '#e5a14b';
  }
  async function renderList(add) {
    const box2 = $('km-list'); if (!box2) return;
    const l = await readList(); box2.innerHTML = '';
    knownN = l.length; reportTitles(l, add === true); renderState();
    l.forEach((m) => { const b = document.createElement('button'); b.textContent = (m.on ? '● ' : '') + (m.name || m.title); b.onclick = () => show(m.title); box2.appendChild(b); });
  }
  async function diagnose() {
    if (!(await ensureList())) return log('스크린 패널 목록을 못 열었어요');
    const it = items(); log('스크린 줄 ' + it.length + '개 (접두어 "' + cfg.prefix + '")');
    it.forEach((l, i) => log(i + ': [' + primary(l) + '] [' + secondary(l) + '] ' + (isOn(l) ? '켜짐' : '꺼짐') + (memeTitle(l) ? ' ← 짤' : '')));
  }
  addBtn('목록 읽기', async () => { await renderList(true); log('짤 목록을 읽었어요(앱의 짤 목록에 없는 이름은 추가돼요)'); });
  addBtn('전부 끄기', hideAll);
  addBtn('전체 제목 보기(진단)', diagnose);
  addBtn('로그 복사', async () => { await navigator.clipboard.writeText(logEl.value); log('(복사했어요)'); });

  // ---------- 외부 호출(같은 페이지의 다른 스크립트·콘솔용) ----------
  const api = { show, hide, hideAll, list: readList, pause, version: '0.5' };
  window.KEYMeme = api; try { if (typeof unsafeWindow !== 'undefined') unsafeWindow.KEYMeme = api; } catch (_) { /* 무시 */ }

  // 타이머: 이 창이 가려지거나 최소화돼 크롬이 "숨김 탭"으로 보면 일반 타이머는 최대 1분에 한 번으로 느려진다.
  // Web Worker 안의 타이머는 그 제한을 받지 않으므로 박자를 Worker에서 받는다. 못 만들면 일반 타이머로 대신한다.
  const tick = () => { if (Date.now() - lastPoll >= 1200) poll(); };
  let ticked = false, fell = false;
  const fallbackTimer = () => { if (!fell) { fell = true; setInterval(tick, 500); } };
  try {
    const url = URL.createObjectURL(new Blob(['setInterval(function(){postMessage(1)},500)'], { type: 'text/javascript' }));
    const w = new Worker(url);
    w.onmessage = () => { ticked = true; tick(); };
    w.onerror = () => { try { w.terminate(); } catch (e) { /* 무시 */ } fallbackTimer(); };
    setTimeout(() => { if (!ticked) fallbackTimer(); }, 2500); // Worker가 조용히 막힌 경우
  } catch (e) { fallbackTimer(); }

  setTimeout(renderList, 2500); // 방 화면이 그려진 뒤 짤 목록을 읽는다
  renderState();
  log('짤 패널 제목은 "' + cfg.prefix + '이름" 형식이에요. 안 보이면 [전체 제목 보기(진단)]를 눌러 주세요.');
})();
