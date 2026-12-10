// 음성인식 엔진: whisper.cpp 서버(로컬) / OpenAI API. engines 순서대로 시도하고 실패하면 다음으로 넘어간다.
'use strict';

async function withTimeout(ms, fn) {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), ms);
  try { return await fn(ac.signal); } finally { clearTimeout(t); }
}

async function whisperCpp(cfg, wav, prompt) {
  const c = (cfg.whisperCpp || {});
  const fd = new FormData();
  fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'a.wav');
  fd.append('response_format', 'json'); fd.append('temperature', '0.0');
  if (cfg.language) fd.append('language', cfg.language);
  if (prompt) fd.append('prompt', prompt);
  return withTimeout((c.timeoutSec || 60) * 1000, async (signal) => {
    const res = await fetch((c.url || 'http://127.0.0.1:8080').replace(/\/$/, '') + '/inference', { method: 'POST', body: fd, signal });
    if (!res.ok) throw new Error(`whisper.cpp ${res.status}`);
    const j = await res.json();
    if (j.error) throw new Error('whisper.cpp: ' + j.error);
    return String(j.text || '');
  });
}

async function openai(cfg, wav, prompt) {
  const c = (cfg.openai || {}), key = String(process.env.OPENAI_API_KEY || '').trim().replace(/^["']+|["']+$/g, '');
  if (!key) throw new Error('OPENAI_API_KEY 가 없어요');
  const fd = new FormData();
  fd.append('file', new Blob([wav], { type: 'audio/wav' }), 'a.wav');
  fd.append('model', c.model || 'whisper-1'); fd.append('response_format', 'json');
  if (cfg.language) fd.append('language', cfg.language);
  if (prompt) fd.append('prompt', prompt);
  return withTimeout((c.timeoutSec || 60) * 1000, async (signal) => {
    const res = await fetch((c.url || 'https://api.openai.com') + '/v1/audio/transcriptions', { method: 'POST', headers: { authorization: 'Bearer ' + key }, body: fd, signal });
    if (!res.ok) { const hint = res.status === 401 ? ' — OpenAI 키가 거절됐어요. local-env.bat의 OPENAI_API_KEY를 확인하세요' : res.status === 429 ? ' — 한도 초과 또는 크레딧 부족이에요' : ''; throw new Error(`OpenAI ${res.status}: ${(await res.text()).slice(0, 120)}${hint}`); }
    return String((await res.json()).text || '');
  });
}

const ENGINES = { 'whisper-cpp': whisperCpp, openai };

// 반환: { text, engine }
async function transcribe(cfg, wav, prompt, log) {
  const list = (cfg.engines && cfg.engines.length ? cfg.engines : ['whisper-cpp']);
  let lastErr;
  for (const name of list) {
    const fn = ENGINES[name];
    if (!fn) { lastErr = new Error('알 수 없는 엔진: ' + name); continue; }
    try { return { text: await fn(cfg, wav, prompt), engine: name }; }
    catch (e) { lastErr = e; if (log) log(`음성인식 실패(${name}): ${e.message}${list.length > 1 ? ' → 다음 엔진 시도' : ''}`); }
  }
  throw lastErr || new Error('음성인식 엔진이 없어요');
}

module.exports = { transcribe };
