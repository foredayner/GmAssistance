// GM 보조 오버레이 (Electron). 서버가 제공하는 /overlay.html 을 투명한 항상-위 창에 띄운다.
// 창 = 카드 크기. 머리줄을 끌면 이동, 모든 변/모서리를 끌면 크기 조절(투명 창은 기본 크기 조절이 안 되어 직접 처리).
// 위치/크기는 저장되어 다음 실행에도 유지된다. 카드 바깥은 창이 아니므로 클릭이 아래 화면으로 그대로 간다.
const { app, BrowserWindow, globalShortcut, ipcMain, screen, Tray, Menu, nativeImage } = require('electron');
const path = require('path');
const fs = require('fs');

const MIN_W = 260, MIN_H = 120, MAX_W = 1000, FOLD_H = 46, DEF_W = 420, DEF_H = 560;
const cfgFile = () => path.join(app.getPath('userData'), 'overlay.json');
function loadCfg() {
  let c = {}; try { c = JSON.parse(fs.readFileSync(cfgFile(), 'utf8')); } catch (_) {}
  if (process.env.GM_SERVER) c.server = process.env.GM_SERVER;
  c.server = c.server || 'http://localhost:3000';
  return c;
}
function saveCfg() { try { fs.writeFileSync(cfgFile(), JSON.stringify(cfg, null, 2)); } catch (_) {} }

let win = null, handWin = null, handWanted = false, tray = null, cfg = null, quitting = false, folded = false, op = null;
const HW = 340, HH = 640, HGAP = 8; // 핸드아웃 창: 선택지 패널 왼쪽에 붙는다

const num = (v, d) => (Number.isFinite(Number(v)) ? Number(v) : d);
function defaultBounds() {
  const wa = screen.getPrimaryDisplay().workArea;
  return { x: wa.x + wa.width - DEF_W - 10, y: wa.y + 10, width: DEF_W, height: Math.min(DEF_H, wa.height - 20) };
}
function validBounds(b) { // 저장된 위치가 지금 모니터 안에 충분히 걸쳐 있는지
  if (!b) return null;
  const r = { x: Math.round(num(b.x, 0)), y: Math.round(num(b.y, 0)), width: Math.round(num(b.width, DEF_W)), height: Math.round(num(b.height, DEF_H)) };
  r.width = Math.max(MIN_W, Math.min(MAX_W, r.width)); r.height = Math.max(MIN_H, r.height);
  const wa = screen.getDisplayMatching(r).workArea;
  if (r.x + r.width < wa.x + 60 || r.x > wa.x + wa.width - 60 || r.y < wa.y - 10 || r.y > wa.y + wa.height - 40) return null;
  return r;
}
function saveBounds() {
  if (!win) return;
  const b = win.getBounds();
  if (folded) b.height = cfg.restoreH || DEF_H;
  cfg.bounds = b; saveCfg();
}

function load() {
  if (win && !win.isDestroyed()) win.loadURL(cfg.server.replace(/\/$/, '') + '/overlay.html').catch(() => {});
  if (handWin && !handWin.isDestroyed()) handWin.loadURL(cfg.server.replace(/\/$/, '') + '/overlay-hand.html').catch(() => {});
}

// 선택지 창과 핸드아웃 창은 한 묶음: 어느 쪽을 잡아도 둘 다 맨 앞으로 올린다
function raise() {
  [win, handWin].forEach((w) => { if (w && !w.isDestroyed() && w.isVisible()) { w.setAlwaysOnTop(true, 'screen-saver'); w.moveTop(); } });
}

setInterval(() => { if (win && !win.isDestroyed() && win.isVisible() && !win.isMinimized()) raise(); }, 1500); // 다른 창 뒤로 묻히지 않게 주기적으로 다시 맨 앞으로

// ---------- 핸드아웃 창 (평소엔 숨김, 선택지 패널의 왼쪽에 붙음. 왼쪽 공간이 없으면 오른쪽) ----------
function placeHand() {
  if (!win || !handWin || handWin.isDestroyed()) return;
  const b = win.getBounds(), wa = screen.getDisplayMatching(b).workArea;
  let x = b.x - HW - HGAP; if (x < wa.x) x = b.x + b.width + HGAP;
  handWin.setBounds({ x: Math.round(x), y: Math.round(b.y), width: HW, height: Math.round(Math.min(HH, wa.height)) });
}
function syncHand() { // 핸드아웃을 보여 달라고 했고 메인 창도 보일 때만 표시
  if (!handWin || handWin.isDestroyed()) return;
  if (handWanted && win && win.isVisible()) { placeHand(); if (!handWin.isVisible()) handWin.showInactive(); } else if (handWin.isVisible()) handWin.hide();
}
function createHand() {
  handWin = new BrowserWindow({
    width: HW, height: HH, transparent: true, frame: false, hasShadow: false, resizable: false, minWidth: 0, minHeight: 0,
    alwaysOnTop: true, skipTaskbar: true, show: false, fullscreenable: false,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  handWin.setAlwaysOnTop(true, 'screen-saver');
  handWin.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  handWin.setIgnoreMouseEvents(true, { forward: true });
  handWin.webContents.on('did-fail-load', () => setTimeout(() => { if (handWin && !handWin.isDestroyed()) handWin.loadURL(cfg.server.replace(/\/$/, '') + '/overlay-hand.html').catch(() => {}); }, 3000));
  handWin.on('close', (e) => { if (!quitting) { e.preventDefault(); handWin.hide(); } });
  handWin.on('focus', raise); // 핸드아웃 창을 잡아도 선택지 창이 같이 올라온다
  handWin.loadURL(cfg.server.replace(/\/$/, '') + '/overlay-hand.html').catch(() => {});
}

function create() {
  const b = validBounds(cfg.bounds) || defaultBounds();
  win = new BrowserWindow({
    ...b, transparent: true, frame: false, hasShadow: false, resizable: false, minWidth: 0, minHeight: 0,
    alwaysOnTop: true, show: false, fullscreenable: false, title: 'GM 보조 오버레이', icon: path.join(__dirname, 'icon.png'), // 작업표시줄·Alt+Tab에 보인다(핸드아웃 창은 목록에서 뺌)
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, nodeIntegration: false },
  });
  win.setAlwaysOnTop(true, 'screen-saver'); // 전체화면 창 위에도 표시
  win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
  win.setIgnoreMouseEvents(true, { forward: true }); // 시작은 통과, 카드 위에 마우스가 오면 화면 쪽에서 해제
  win.webContents.on('did-fail-load', () => setTimeout(load, 3000)); // 서버가 아직 안 떴으면 3초마다 재시도
  win.once('ready-to-show', () => win.showInactive());
  ['move', 'resize'].forEach((ev) => win.on(ev, () => { if (handWin && handWin.isVisible()) placeHand(); }));
  win.on('hide', syncHand); win.on('show', syncHand); win.on('minimize', syncHand); win.on('restore', () => { syncHand(); raise(); });
  win.on('focus', raise); // Alt+Tab·작업표시줄로 잡으면 핸드아웃 창도 함께 맨 앞으로
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  load();
}

const toggle = () => { if (!win) return; if (win.isVisible()) win.hide(); else { if (win.isMinimized()) win.restore(); win.showInactive(); } syncHand(); raise(); };

// ---------- 이동 / 크기 조절 (커서 위치를 직접 읽어 계산: 마우스가 창 밖으로 나가도 끊기지 않음) ----------
ipcMain.on('ov:begin', (_e, mode) => {
  if (!win) return;
  op = { mode: String(mode || 'move'), b: win.getBounds(), c: screen.getCursorScreenPoint() };
});
ipcMain.on('ov:track', () => {
  if (!win || !op) return;
  const p = screen.getCursorScreenPoint(), dx = p.x - op.c.x, dy = p.y - op.c.y;
  let { x, y, width, height } = op.b;
  if (op.mode === 'move') { x += dx; y += dy; }
  else {
    const maxH = screen.getDisplayMatching(op.b).workArea.height;
    if (op.mode.includes('e')) width = Math.min(MAX_W, Math.max(MIN_W, op.b.width + dx));
    if (op.mode.includes('w')) { width = Math.min(MAX_W, Math.max(MIN_W, op.b.width - dx)); x = op.b.x + (op.b.width - width); }
    if (!folded) {
      if (op.mode.includes('s')) height = Math.min(maxH, Math.max(MIN_H, op.b.height + dy));
      if (op.mode.includes('n')) { height = Math.min(maxH, Math.max(MIN_H, op.b.height - dy)); y = op.b.y + (op.b.height - height); }
    }
  }
  win.setBounds({ x: Math.round(x), y: Math.round(y), width: Math.round(width), height: Math.round(height) });
});
ipcMain.on('ov:end', () => { if (op) { op = null; saveBounds(); } });
ipcMain.on('ov:fold', (_e, v) => { // 접으면 머리줄 높이만 남기고, 펴면 원래 높이로 복원
  if (!win) return;
  const b = win.getBounds();
  if (v && !folded) { cfg.restoreH = b.height; folded = true; win.setBounds({ ...b, height: FOLD_H }); }
  else if (!v && folded) { folded = false; win.setBounds({ ...b, height: cfg.restoreH || DEF_H }); }
});
ipcMain.on('ov:ignore', (e, v) => { const w = BrowserWindow.fromWebContents(e.sender); if (w && !(op && w === win)) w.setIgnoreMouseEvents(v, { forward: true }); });
ipcMain.on('ov:drag', (e, p) => { // 이미지를 임시 파일로 저장하고 OS 파일 끌기로 넘긴다(브라우저·CCFOLIA 화면 위에 놓을 수 있음)
  try {
    const m = /^data:image\/png;base64,(.+)$/.exec(String((p && p.data) || '')); if (!m) return;
    const dir = path.join(require('os').tmpdir(), 'gm-handout'); fs.mkdirSync(dir, { recursive: true });
    const name = (String((p && p.name) || '핸드아웃.png').replace(/[\\/:*?"<>|]/g, '') || '핸드아웃.png'), file = path.join(dir, name);
    const buf = Buffer.from(m[1], 'base64'); fs.writeFileSync(file, buf);
    e.sender.startDrag({ file, icon: nativeImage.createFromBuffer(buf).resize({ width: 96 }) });
  } catch (_) { /* 끌기 실패는 무시 */ }
});
ipcMain.on('ov:hand', (_e, p) => { if (handWin && !handWin.isDestroyed()) handWin.webContents.send('ov:hand', p || {}); }); // 선택지 쪽에서 핸드아웃 창으로 전달
ipcMain.on('ov:handvis', (_e, v) => { handWanted = !!v; syncHand(); });
ipcMain.on('ov:hide', () => { if (win) win.hide(); syncHand(); });

app.whenReady().then(() => {
  if (!app.requestSingleInstanceLock()) return app.quit();
  cfg = loadCfg(); saveCfg();
  create();
  createHand();
  globalShortcut.register('Control+Shift+G', toggle);
  try {
    tray = new Tray(nativeImage.createFromPath(path.join(__dirname, 'icon.png')));
    tray.setToolTip('GM 보조 오버레이 (Ctrl+Shift+G: 보이기/숨기기)');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '보이기/숨기기 (Ctrl+Shift+G)', click: toggle },
      { label: '위치·크기 초기화', click: () => { delete cfg.bounds; folded = false; win.setBounds(defaultBounds()); saveBounds(); placeHand(); } },
      { label: '다시 불러오기', click: load },
      { label: '설정 파일 열기(서버 주소)', click: () => require('electron').shell.openPath(cfgFile()) },
      { type: 'separator' },
      { label: '종료', click: () => { quitting = true; app.quit(); } },
    ]));
    tray.on('click', toggle);
  } catch (_) {}
});
app.on('will-quit', () => globalShortcut.unregisterAll());
app.on('window-all-closed', () => {});
