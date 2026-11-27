// 음성 봇 로직 시험(디스코드 없이): 가짜 whisper 서버 + 가짜 GM 서버로 분할·필터·순서·엔진 전환을 확인한다
'use strict';
const http = require('http');
const assert = require('assert');
const A = require('./audio'); const T = require('./text'); const { Pipeline } = require('./pipeline');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
// 48kHz 스테레오 s16le 사인파: sec초, 진폭 amp
function tone(sec, amp) { const n = Math.floor(48000 * sec), b = Buffer.alloc(n * 4); for (let i = 0; i < n; i++) { const v = Math.round(Math.sin(i / 20) * amp); b.writeInt16LE(v, i * 4); b.writeInt16LE(v, i * 4 + 2); } return b; }

(async () => {
  // 1) 오디오 함수
  const m = A.toMono16k(tone(1, 8000));
  assert.strictEqual(m.length, 16000, '16kHz 모노로 줄어야 해요');
  assert(!A.usable(A.toMono16k(tone(0.3, 8000)), {}).ok, '짧은 소리는 버림');
  assert(!A.usable(A.toMono16k(tone(1, 20)), {}).ok, '작은 소리는 버림');
  assert(A.usable(m, {}).ok);
  const long = A.toMono16k(tone(60, 8000)); const parts = A.splitLong(long, 25);
  assert(parts.length >= 3 && parts.every((p) => p.length <= 25 * 16000), '긴 말은 25초 이하로 나눠야 해요');
  assert.strictEqual(A.wav(m).length, 44 + m.length * 2);
  console.log('✓ 오디오(축소·길이·크기·분할·WAV)');

  // 2) 글자 다듬기
  const cfg0 = { dropPhrases: ['시청해 주셔서 감사합니다', '감사합니다'] };
  assert.strictEqual(T.clean('시청해 주셔서 감사합니다.', cfg0), '');
  assert.strictEqual(T.clean('감사합니다', cfg0), '');
  assert.strictEqual(T.clean('로자리 : 네 네 네 네 네 네', cfg0), '로자리 : 네 네 네');
  assert.strictEqual(T.clean('[음악]', cfg0), '');
  assert.strictEqual(T.clean('서랍을 뒤져봅니다 (웃음)', cfg0), '서랍을 뒤져봅니다');
  assert(T.buildPrompt({ scenario: { title: '심연의 산장', npcs: [{ name: '산장지기' }], scenes: [{ name: '낡은 버스 정류장' }] } }, { users: { 1: { name: '포데' } } }).includes('산장지기'));
  console.log('✓ 글자 다듬기(환각·반복·표기·힌트)');

  // 3) 가짜 whisper 서버: 파일 크기로 지연을 달리해 순서가 뒤집히게 만든다
  const seen = []; let whisperUp = true; let hits = 0; let failNext = 0;
  const wh = http.createServer((req, res) => {
    let b = []; req.on('data', (c) => b.push(c)); req.on('end', async () => {
      const body = Buffer.concat(b); hits++;
      const txt = body.toString('utf8'); const prompt = (txt.match(/name="prompt"\r\n\r\n([^\r]*)/) || [])[1] || '';
      seen.push({ size: body.length, prompt });
      const long = body.length > 100000; // 긴 말은 느리게
      await sleep(long ? 400 : 50);
      if (!whisperUp || failNext-- > 0) { res.writeHead(500); return res.end('x'); }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ text: long ? '긴 이야기를 먼저 했습니다' : body.length > 40000 ? '시청해 주셔서 감사합니다' : '짧은 말입니다' }));
    });
  }).listen(0);
  await new Promise((r) => wh.once('listening', r));
  const url = 'http://127.0.0.1:' + wh.address().port;

  const posted = [];
  const mk = (extra) => new Pipeline({
    cfg: { minSec: 0.6, minRms: 250, maxSec: 25, concurrency: 2, orderWaitSec: 5, dropPhrases: ['시청해 주셔서 감사합니다'], stt: { engines: ['whisper-cpp'], language: 'ko', whisperCpp: { url, timeoutSec: 5 } }, ...extra },
    getPrompt: () => 'TRPG 세션 대화입니다. 등장하는 이름: 포데.', post: async (it) => { posted.push(it); }, log: () => {},
  });

  // 순서: 긴 말(느림)을 먼저 제출, 짧은 말(빠름)을 나중에 → 긴 말이 먼저 나와야 한다. 환각은 버려진다.
  const p = mk();
  p.submit(tone(4, 8000), { name: '지은비', role: 'PL' }); // 큰 데이터(느림)
  p.submit(tone(0.2, 8000), { name: '무시', role: 'PL' }); // 너무 짧음: 버림
  p.submit(tone(0.9, 8000), { name: '로자리', role: 'PL' }); // 짧은 말(빠름)
  p.submit(tone(1.6, 8000), { name: '포데', role: 'GM' }); // 환각 문장으로 나오는 크기
  for (let i = 0; i < 40 && !p.idle(); i++) await sleep(100);
  await sleep(700);
  assert.deepStrictEqual(posted.map((x) => x.who.name), ['지은비', '로자리'], '순서 유지 + 환각 버림: ' + JSON.stringify(posted.map((x) => x.who.name + ':' + x.text)));
  assert(seen.every((s) => s.prompt.includes('포데')), '힌트 문장이 전달돼야 해요');
  console.log('✓ 순서 유지·짧은 말/환각 버림·힌트 전달', JSON.stringify(p.stats));

  // 4) 엔진 전환: whisper.cpp 실패 → openai(가짜 주소)로
  posted.length = 0; whisperUp = false;
  const oa = http.createServer((req, res) => { req.resume(); req.on('end', () => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ text: '클라우드로 인식했습니다' })); }); }).listen(0);
  await new Promise((r) => oa.once('listening', r));
  process.env.OPENAI_API_KEY = 'test';
  const p2 = mk({ stt: { engines: ['whisper-cpp', 'openai'], language: 'ko', whisperCpp: { url, timeoutSec: 5 }, openai: { url: 'http://127.0.0.1:' + oa.address().port, timeoutSec: 5 } } });
  p2.submit(tone(1, 8000), { name: '로자리', role: 'PL' });
  for (let i = 0; i < 30 && !p2.idle(); i++) await sleep(100);
  await sleep(700);
  assert.strictEqual(posted.length, 1); assert.strictEqual(posted[0].text, '클라우드로 인식했습니다'); assert.strictEqual(p2.stats.engines.openai, 1);
  console.log('✓ 로컬 실패 시 OpenAI로 전환');

  // 5) 모든 엔진이 실패하면 건너뛰고 다음 말은 계속 처리(순서 대기 중 막히지 않음)
  posted.length = 0;
  const p3 = mk({ stt: { engines: ['whisper-cpp'], language: 'ko', whisperCpp: { url, timeoutSec: 5 } } });
  whisperUp = true; failNext = 1;
  p3.submit(tone(1, 8000), { name: '실패', role: 'PL' });
  await sleep(300);
  p3.submit(tone(1, 8000), { name: '성공', role: 'PL' });
  for (let i = 0; i < 40 && !p3.idle(); i++) await sleep(100);
  await sleep(700);
  assert(posted.some((x) => x.who.name === '성공') && !posted.some((x) => x.who.name === '실패') && p3.stats.failed === 1, '실패 뒤에도 다음 말은 전달돼야 해요');
  console.log('✓ 실패한 말이 있어도 뒤 말은 계속 전달', JSON.stringify(p3.stats));

  wh.close(); oa.close();
  console.log('전부 통과');
  process.exit(0);
})().catch((e) => { console.error('실패:', e); process.exit(1); });
