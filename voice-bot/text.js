// 인식된 글자 다듬기(순수 함수): 환각 문장 거르기, 반복 줄이기, Whisper 힌트 문장 만들기
'use strict';

const norm = (s) => String(s).toLowerCase().replace(/[\s.,!?~…·'"“”‘’()\[\]-]/g, '');

// 조용한 소리에서 Whisper가 지어내는 대표적인 문장(설정 없이도 항상 거른다): ":01 …" 같은 시간 표기, 자막·구독 인사, 인사말만 홀로 나온 줄
const BUILTIN_DROP = [/^[:：]\s*\d/, /자막\s*(제공|:)|kakaotalk|플러스친구/i, /시청해\s*주셔서|구독과\s*좋아요|다음\s*영상|MBC\s*뉴스|끝까지\s*시청/, /^(네,?\s*)?(고맙습니다|감사합니다|수고하셨습니다)[.!]?$/];
// 같은 문장이 3번 이상 이어지면 한 번만 남긴다
function collapseSentences(t) {
  const parts = t.split(/(?<=[.!?])\s+/); const out = [];
  for (let i = 0; i < parts.length; i++) {
    let j = i; while (j + 1 < parts.length && norm(parts[j + 1]) === norm(parts[i])) j++;
    out.push(parts[i]); if (j - i + 1 < 3) for (let k = i + 1; k <= j; k++) out.push(parts[k]);
    i = j;
  }
  return out.join(' ');
}

// 반환: 다듬은 글자, 버릴 글자면 ''
function clean(text, cfg) {
  let t = String(text || '').replace(/\[[^\]]*\]|\([^)]*\)/g, ' ').replace(/\s+/g, ' ').trim(); // [음악] (웃음) 같은 표기 제거
  if (!t) return '';
  if (BUILTIN_DROP.some((r) => r.test(t))) return '';
  t = collapseSentences(t);
  const n = norm(t);
  if (n.length < 2) return '';
  const drops = ((cfg && cfg.dropPhrases) || []).map(norm);
  if (drops.some((d) => d && (n === d || (n.startsWith(d) && n.length <= d.length + 2)))) return '';
  // 같은 낱말이 3번 넘게 이어지면 3번으로 줄인다 ("네 네 네 네 네" 같은 환각)
  const words = t.split(' '); const out = []; let run = 0;
  for (const w of words) { run = out.length && out[out.length - 1] === w ? run + 1 : 1; if (run <= 3) out.push(w); }
  t = out.join(' ');
  if (new Set(norm(t)).size <= 2 && norm(t).length > 6) return ''; // 같은 글자만 반복
  return t;
}

// 서버 상태에서 고유명사(시나리오 제목, NPC, 장소, 플레이어 이름)를 모아 Whisper가 철자를 맞추도록 돕는 문장
function buildPrompt(serverState, cfg) {
  const names = new Set();
  const sc = serverState && serverState.scenario;
  if (sc) {
    if (sc.title) names.add(String(sc.title));
    (sc.npcs || []).forEach((n) => n && n.name && names.add(String(n.name)));
    (sc.scenes || []).forEach((s) => s && s.name && names.add(String(s.name).replace(/^[:：]?\s*\d+\s*[.:)\-]?\s*/, ''))); // ":01 로자리 등장"의 번호 접두는 위스퍼가 그대로 지어내므로 뗀다
  }
  Object.values((cfg && cfg.users) || {}).forEach((u) => u && u.name && names.add(String(u.name)));
  const list = [...names].filter((x) => x.length <= 20);
  let out = '';
  for (const n of list) { if ((out + n).length > 180) break; out += (out ? ', ' : '') + n; }
  return out ? `TRPG 세션 대화입니다. 등장하는 이름: ${out}.` : '';
}

// 자유 모드용 힌트: 시나리오 이름 대신 프리셋 이름과 사용자가 적은 용어를 준다
function buildFreePrompt(free, cfg) {
  const names = new Set();
  (free && free.glossary || []).forEach((g) => g && names.add(String(g)));
  Object.values((cfg && cfg.users) || {}).forEach((u) => u && u.name && names.add(String(u.name)));
  let out = '';
  for (const n of [...names].filter((x) => x.length <= 20)) { if ((out + n).length > 180) break; out += (out ? ', ' : '') + n; }
  const lead = `${(free && free.presetLabel) || '일상'} 대화입니다.`;
  return out ? `${lead} 나오는 용어: ${out}.` : lead;
}

module.exports = { clean, buildPrompt, buildFreePrompt, norm };
