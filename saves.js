// 저장/불러오기 파일 처리. 성향표·세션·시나리오를 한 파일("번들")로 묶어 data/saves/<이름>.json 에 보관한다.
// 번들: { app, type:'bundle', version:2, name, savedAt, meta, data:{ profiles?, session?, scenario? } }
// 이전 버전의 개별 저장(data/saves/<profiles|sessions|scenarios>/<이름>.json)도 목록에 보이고 그대로 불러올 수 있다.
// API 키 등 비밀값은 포함하지 않는다.
const fs = require('fs');
const path = require('path');

const KINDS = ['bundle', 'profiles', 'sessions', 'scenarios']; // bundle = 현재 방식, 나머지 = 이전 개별 파일
const LEGACY_PART = { profiles: 'profiles', sessions: 'session', scenarios: 'scenario' }; // 개별 파일 종류 → 번들 안 조각 이름
const PARTS = ['profiles', 'session', 'scenario'];
const PART_LABEL = { profiles: '성향표', session: '세션', scenario: '시나리오' };
const KIND_LABEL = { bundle: '저장', profiles: '성향표', sessions: '세션', scenarios: '시나리오' };
const APP = 'gm-assistant', VERSION = 2;
const MAX_FILE = 5 * 1024 * 1024; // 파일 하나 최대 5MB
const AUTO = '자동백업'; // 불러오기 직전 상태를 담아 두는 항목

// 파일 이름에 쓸 수 없는 문자를 정리 (경로 조작 방지). 비면 null
function safeName(name) {
  let s = String(name == null ? '' : name).normalize('NFC').replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').replace(/\s+/g, ' ').trim();
  s = s.replace(/^\.+/, '').slice(0, 60).trim();
  return s || null;
}

function dirOf(root, kind) {
  if (!KINDS.includes(kind)) throw new Error('알 수 없는 저장 종류');
  return kind === 'bundle' ? path.join(root, 'saves') : path.join(root, 'saves', kind);
}
function fileOf(root, kind, name) {
  const n = safeName(name);
  if (!n) throw new Error('이름이 비어 있어요');
  const dir = dirOf(root, kind), f = path.join(dir, n + '.json');
  if (!path.resolve(f).startsWith(path.resolve(dir) + path.sep)) throw new Error('잘못된 이름이에요');
  return { dir, file: f, name: n };
}

function exists(root, kind, name) { try { return fs.existsSync(fileOf(root, kind, name).file); } catch { return false; } }

function write(root, kind, name, data, meta) {
  const { dir, file, name: n } = fileOf(root, kind, name);
  fs.mkdirSync(dir, { recursive: true });
  const body = JSON.stringify({ app: APP, type: kind === 'bundle' ? 'bundle' : kind, version: VERSION, name: n, savedAt: Date.now(), meta: meta || {}, data });
  if (Buffer.byteLength(body) > MAX_FILE) throw new Error('저장 내용이 너무 커요 (5MB 초과)');
  fs.writeFileSync(file, body);
  return n;
}
// 업로드한 파일을 원본 그대로(저장 시각만 유지) 보관
function writeFile(root, kind, name, obj) {
  const { dir, file, name: n } = fileOf(root, kind, name);
  fs.mkdirSync(dir, { recursive: true });
  const body = JSON.stringify({ ...obj, name: n });
  if (Buffer.byteLength(body) > MAX_FILE) throw new Error('파일이 너무 커요 (5MB 초과)');
  fs.writeFileSync(file, body);
  return n;
}

function read(root, kind, name) {
  const { file } = fileOf(root, kind, name);
  if (!fs.existsSync(file)) throw new Error('저장본을 찾을 수 없어요');
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}
function readRaw(root, kind, name) {
  const { file } = fileOf(root, kind, name);
  if (!fs.existsSync(file)) throw new Error('저장본을 찾을 수 없어요');
  return fs.readFileSync(file);
}
function remove(root, kind, name) {
  const { file } = fileOf(root, kind, name);
  if (!fs.existsSync(file)) throw new Error('저장본을 찾을 수 없어요');
  fs.unlinkSync(file);
}

// 파일 한 개가 담고 있는 조각 목록 (번들은 data의 키, 개별 파일은 그 종류 하나)
function partsOf(kind, obj) {
  if (kind !== 'bundle') return [LEGACY_PART[kind]];
  return PARTS.filter((p) => obj && obj.data && obj.data[p]);
}

function list(root) {
  const items = [];
  for (const kind of KINDS) {
    const dir = dirOf(root, kind);
    let files = [];
    try { files = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isFile() && e.name.endsWith('.json')).map((e) => e.name); } catch { /* 폴더 없음 */ }
    files.forEach((f) => {
      const name = f.slice(0, -5);
      try {
        const o = JSON.parse(fs.readFileSync(path.join(dir, f), 'utf8'));
        items.push({ kind, name, savedAt: o.savedAt || 0, meta: o.meta || {}, parts: partsOf(kind, o), auto: kind === 'bundle' && name === AUTO });
      } catch { items.push({ kind, name, savedAt: 0, meta: { broken: true }, parts: [], auto: false }); }
    });
  }
  return items.sort((a, b) => (a.auto - b.auto) || (b.savedAt - a.savedAt));
}

// 조각별 내용 모양 검사 (null이면 정상, 아니면 오류 문구)
const PART_CHECK = {
  profiles: (d) => (d && d.players && typeof d.players === 'object' && d.gm && typeof d.gm === 'object') ? null : '성향표 내용이 올바르지 않아요',
  session: (d) => (d && Array.isArray(d.log)) ? null : '세션 내용이 올바르지 않아요',
  scenario: (d) => (d && d.scenario && Array.isArray(d.scenario.scenes) && d.scenario.scenes.length) ? null : '시나리오 내용이 올바르지 않아요',
};
// 우리 앱 파일인지, 알려진 종류인지, 내용이 맞는지. 통과하면 종류(kind)를 돌려준다
function validateFile(obj) {
  if (!obj || typeof obj !== 'object' || obj.app !== APP || !obj.type || !obj.data || typeof obj.data !== 'object') throw new Error('이 앱에서 저장한 파일이 아니에요');
  if (!KINDS.includes(obj.type)) throw new Error('알 수 없는 파일 종류예요');
  if (obj.version > VERSION) throw new Error('더 새로운 버전에서 저장한 파일이에요');
  if (obj.type === 'bundle') {
    const parts = PARTS.filter((p) => obj.data[p]);
    if (!parts.length) throw new Error('저장 내용이 비어 있어요');
    for (const p of parts) { const e = PART_CHECK[p](obj.data[p]); if (e) throw new Error(e); }
  } else {
    const e = PART_CHECK[LEGACY_PART[obj.type]](obj.data); if (e) throw new Error(e);
  }
  return obj.type;
}
// 불러오기용: 파일에서 조각 이름 → 데이터를 꺼낸다 (개별 파일은 조각 하나)
function partData(kind, obj) {
  if (kind === 'bundle') return Object.fromEntries(PARTS.filter((p) => obj.data[p]).map((p) => [p, obj.data[p]]));
  return { [LEGACY_PART[kind]]: obj.data };
}

// 같은 이름이 있으면 " (2)", " (3)" … 을 붙여 새 이름을 만든다
function uniqueName(root, kind, name) {
  const base = safeName(name) || '이름없음';
  let n = base, i = 2;
  while (exists(root, kind, n)) n = `${base} (${i++})`;
  return n;
}

module.exports = { KINDS, PARTS, PART_LABEL, KIND_LABEL, AUTO, MAX_FILE, safeName, exists, write, writeFile, read, readRaw, remove, list, validateFile, partData, uniqueName };
