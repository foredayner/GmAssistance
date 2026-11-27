// 파이프라인(디스코드와 무관): 말 한 덩어리(PCM) → 다듬기 → 음성인식(동시 N개) → 말이 끝난 순서대로 서버에 전달
'use strict';
const A = require('./audio');
const T = require('./text');
const S = require('./stt');

// 나중에 끝난 인식이 먼저 도착해도, 말이 끝난 순서(티켓)대로 내보낸다. 너무 오래 걸리는 것은 건너뛴다.
class Orderer {
  constructor(deliver, waitMs) { this.deliver = deliver; this.waitMs = waitMs; this.seq = 0; this.head = 0; this.slots = new Map(); this.timer = null; }
  reserve() { const id = this.seq++; this.slots.set(id, { at: Date.now(), done: false, item: null }); this._arm(); return id; }
  resolve(id, item) { const s = this.slots.get(id); if (!s || s.skipped) return; s.done = true; s.item = item; this._drain(); }
  _drain() {
    for (;;) {
      const s = this.slots.get(this.head);
      if (!s) break;
      if (!s.done && !(Date.now() - s.at > this.waitMs)) break;
      if (!s.done) s.skipped = true;
      this.slots.delete(this.head); this.head++;
      if (s.done && s.item) this.deliver(s.item);
    }
    if (!this.slots.size && this.timer) { clearInterval(this.timer); this.timer = null; }
  }
  _arm() { if (!this.timer) { this.timer = setInterval(() => this._drain(), 500); if (this.timer.unref) this.timer.unref(); } }
}

class Pipeline {
  // opts: { cfg, post(item), getPrompt(), log(msg) }
  constructor(opts) {
    this.cfg = opts.cfg; this.post = opts.post; this.getPrompt = opts.getPrompt || (() => ''); this.log = opts.log || (() => {});
    this.orderer = new Orderer((it) => this._deliver(it), (this.cfg.orderWaitSec || 12) * 1000);
    this.queue = []; this.running = 0; this.stats = { segments: 0, sent: 0, dropped: 0, failed: 0, engines: {} };
  }
  // pcm: 48kHz 스테레오 s16le Buffer, who: { name, role }
  submit(pcm, who) {
    this.stats.segments++;
    const mono = A.toMono16k(pcm);
    const u = A.usable(mono, this.cfg);
    if (!u.ok) { this.stats.dropped++; this.log(`버림 (${who.name}): ${u.why}`); return; }
    A.splitLong(mono, this.cfg.maxSec || 25).forEach((part) => {
      if (A.seconds(part) < 0.3) return;
      const ticket = this.orderer.reserve();
      this.queue.push({ part, who, ticket }); this._pump();
    });
  }
  _pump() {
    while (this.running < (this.cfg.concurrency || 2) && this.queue.length) {
      const job = this.queue.shift(); this.running++;
      this._run(job).finally(() => { this.running--; this._pump(); });
    }
  }
  async _run({ part, who, ticket }) {
    try {
      const r = await S.transcribe(this.cfg.stt || {}, A.wav(part), this.getPrompt(), this.log);
      this.stats.engines[r.engine] = (this.stats.engines[r.engine] || 0) + 1;
      const text = T.clean(r.text, this.cfg);
      if (!text) { this.stats.dropped++; this.log(`버림 (${who.name}): 빈 결과/환각 "${String(r.text).slice(0, 30)}"`); return this.orderer.resolve(ticket, null); }
      this.orderer.resolve(ticket, { who, text });
    } catch (e) { this.stats.failed++; this.log(`인식 실패 (${who.name}): ${e.message}`); this.orderer.resolve(ticket, null); }
  }
  async _deliver(it) {
    for (let i = 0; i < 3; i++) {
      try { await this.post(it); this.stats.sent++; this.log(`${it.who.role} ${it.who.name}: ${it.text}`); return; }
      catch (e) { if (i === 2) { this.stats.failed++; this.log(`서버 전달 실패: ${e.message}`); } else await new Promise((r) => setTimeout(r, 500 * (i + 1))); }
    }
  }
  idle() { return !this.queue.length && !this.running && !this.orderer.slots.size; }
}

module.exports = { Pipeline, Orderer };
