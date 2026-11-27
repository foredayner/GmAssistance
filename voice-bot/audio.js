// 오디오 처리(순수 함수): 디스코드 PCM(48kHz 스테레오 16비트) → 16kHz 모노, 소리 크기·길이 판단, 긴 말 나누기, WAV 만들기
'use strict';

// 48kHz 스테레오 s16le Buffer → 16kHz 모노 Int16Array (좌우 평균 + 3샘플 평균으로 줄이기)
function toMono16k(buf) {
  const frames = Math.floor(buf.length / 4); // 프레임 = 좌+우 (4바이트)
  const out = new Int16Array(Math.floor(frames / 3));
  for (let i = 0; i < out.length; i++) {
    let s = 0;
    for (let k = 0; k < 3; k++) {
      const o = (i * 3 + k) * 4;
      s += (buf.readInt16LE(o) + buf.readInt16LE(o + 2)) / 2;
    }
    out[i] = Math.round(s / 3);
  }
  return out;
}

function rms(samples) {
  if (!samples.length) return 0;
  let s = 0;
  for (let i = 0; i < samples.length; i++) s += samples[i] * samples[i];
  return Math.sqrt(s / samples.length);
}

const RATE = 16000;
const seconds = (samples) => samples.length / RATE;

// 말로 볼 만한지: 길이와 소리 크기(RMS)로만 판단한다
function usable(samples, cfg) {
  if (seconds(samples) < (cfg.minSec != null ? cfg.minSec : 0.6)) return { ok: false, why: '너무 짧아요' };
  const r = rms(samples);
  if (r < (cfg.minRms != null ? cfg.minRms : 250)) return { ok: false, why: `소리가 너무 작아요 (${Math.round(r)})` };
  return { ok: true, rms: r };
}

// maxSec 보다 길면 조용한 구간(0.2초 창 기준 가장 작은 곳)에서 나눈다
function splitLong(samples, maxSec) {
  const max = Math.floor(maxSec * RATE);
  if (samples.length <= max) return [samples];
  const parts = []; let start = 0;
  const win = Math.floor(RATE * 0.2);
  while (samples.length - start > max) {
    const from = start + Math.floor(max * 0.6), to = start + max;
    let best = to, bestR = Infinity;
    for (let p = from; p + win <= to; p += Math.floor(win / 2)) {
      const r = rms(samples.subarray(p, p + win));
      if (r < bestR) { bestR = r; best = p + Math.floor(win / 2); }
    }
    parts.push(samples.subarray(start, best)); start = best;
  }
  if (samples.length > start) parts.push(samples.subarray(start));
  return parts;
}

// 16kHz 모노 Int16Array → WAV(Buffer)
function wav(samples) {
  const data = Buffer.alloc(samples.length * 2);
  for (let i = 0; i < samples.length; i++) data.writeInt16LE(samples[i], i * 2);
  const h = Buffer.alloc(44);
  h.write('RIFF', 0); h.writeUInt32LE(36 + data.length, 4); h.write('WAVE', 8); h.write('fmt ', 12);
  h.writeUInt32LE(16, 16); h.writeUInt16LE(1, 20); h.writeUInt16LE(1, 22); h.writeUInt32LE(RATE, 24);
  h.writeUInt32LE(RATE * 2, 28); h.writeUInt16LE(2, 32); h.writeUInt16LE(16, 34); h.write('data', 36); h.writeUInt32LE(data.length, 40);
  return Buffer.concat([h, data]);
}

module.exports = { toMono16k, rms, usable, splitLong, wav, seconds, RATE };
