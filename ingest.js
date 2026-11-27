// 사이트 입력(CCFOLIA / Roll20): 유저스크립트가 보낸 채팅 줄을 걸러내고 화자 역할을 정한다. (서버 상태에는 의존하지 않는 순수 함수)
const fs = require('fs');
const path = require('path');

const GM_RE = /^(gm|kp|dm|keeper|마스터|진행자|지엠|키퍼|게임마스터)$/i;
const SYS_RE = /^(system|시스템|\?+|main|info|other)$/i;
const OOC_RE = /^[(（].*[)）]$/s;

const DEFAULTS = { channels: '', dice: true, ooc: 'keep', whisper: false, foundry: '' }; // channels가 비어 있으면 모든 채널을 받는다

function cfgOf(c) {
  const o = { ...DEFAULTS, ...(c && typeof c === 'object' ? c : {}) };
  return { channels: String(o.channels == null ? '' : o.channels).slice(0, 200), dice: o.dice !== false, ooc: ['keep', 'skip'].includes(o.ooc) ? o.ooc : 'keep', whisper: !!o.whisper, foundry: String(o.foundry == null ? '' : o.foundry).slice(0, 300) };
}

// 줄 하나 정리(이름·본문 길이 제한, 공백 정리)
function normalize(m) {
  const name = String((m && m.name) || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  const text = String((m && m.text) || '').replace(/​/g, '').replace(/[ \t]+\n/g, '\n').trim().slice(0, 2000);
  const kind = ['chat', 'roll', 'system', 'whisper'].includes(m && m.kind) ? m.kind : 'chat';
  return { id: m && m.id ? String(m.id).slice(0, 80) : '', name, text, kind, channel: String((m && m.channel) || '').trim().slice(0, 40) };
}

// 받을지 판단. 반환: '' (받음) 또는 건너뛴 이유
function skipReason(m, cfg) {
  if (!m.text) return 'empty';
  if (m.kind === 'system' || SYS_RE.test(m.name)) return 'system';
  if (m.kind === 'whisper' && !cfg.whisper) return 'whisper';
  if (m.kind === 'roll' && !cfg.dice) return 'dice';
  const allow = cfg.channels.split(/[,，\s]+/).map((x) => x.trim().toLowerCase()).filter(Boolean);
  if (allow.length && m.channel && !allow.includes(m.channel.toLowerCase())) return 'channel';
  if (cfg.ooc === 'skip' && OOC_RE.test(m.text)) return 'ooc';
  return '';
}

// 화자 역할: 지정된 것이 있으면 그대로, 없으면 GM 이름 모양/시나리오 NPC 이름이면 GM, 아니면 PL
function guessRole(name, npcNames) {
  if (GM_RE.test(name)) return 'GM';
  if (npcNames && npcNames.has(name)) return 'GM';
  return 'PL';
}

// 같은 사람이 짧은 시간에 같은 줄을 두 번 보낸 것(이중 전송)을 거른다. recent: Map(key → at)
function isDup(recent, m, now, windowMs = 1500) {
  const key = m.id ? 'id:' + m.id : `c:${m.name}|${m.text}`;
  const prev = recent.get(key);
  recent.set(key, now);
  if (recent.size > 600) for (const [k, t] of recent) if (now - t > 60000) recent.delete(k);
  return prev != null && (m.id ? true : now - prev < windowMs); // id가 같으면 언제든 중복, 내용이 같으면 짧은 시간 안에서만
}

// 유저스크립트 파일 만들기(주소·토큰 끼워 넣기)
// Foundry 주소(쉼표/공백으로 여러 개) → [{origin}] (https 생략하면 붙이고, 로컬/IP는 http)
function foundryOrigins(str) {
  const out = [];
  for (let t of String(str || '').split(/[\s,，]+/).filter(Boolean).slice(0, 5)) {
    if (!/^https?:\/\//i.test(t)) t = (/^(localhost|127\.|192\.168\.|10\.|\[)/i.test(t) ? 'http://' : 'https://') + t;
    try { const u = new URL(t); if (u.hostname && !out.includes(u.origin)) out.push(u.origin); } catch (e) { /* 잘못된 주소는 건너뜀 */ }
  }
  return out;
}

function userscript(base, token, foundry) {
  const tpl = fs.readFileSync(path.join(__dirname, 'tools', 'userscript.tpl.js'), 'utf8');
  let host = 'localhost'; try { host = new URL(base).hostname; } catch (e) { /* 기본값 */ }
  const fm = foundryOrigins(foundry).map((o) => `// @match        ${o}/game*\n// @include      ${o}/game*`).join('\n');
  return tpl.replace(/__BASE__/g, base).replace(/__TOKEN__/g, token).replace(/__HOST__/g, host).replace(/^__FOUNDRY_MATCHES__\n/m, fm ? fm + '\n' : '');
}

module.exports = { DEFAULTS, cfgOf, normalize, skipReason, guessRole, isDup, userscript, foundryOrigins, GM_RE };
