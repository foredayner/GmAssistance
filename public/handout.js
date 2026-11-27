// 핸드아웃: 이미지 카드 그리기(누를 때만) · 클립보드 복사 · 카드 DOM. 웹 화면과 오버레이가 함께 쓴다.
// AI는 글(본문)과 칸(날짜·받는 사람 등 meta)만 쓰고, 이미지는 종류별 문서 틀을 캔버스로 브라우저가 바로 그린다(미리 만들어 두지 않는다).
(function (root) {
  const SANS = '"Malgun Gothic","Apple SD Gothic Neo","Noto Sans KR","Noto Sans CJK KR","Nanum Gothic",sans-serif';
  const SERIF = '"Batang","Noto Serif KR","Noto Serif CJK KR","Nanum Myeongjo","AppleMyungjo",serif';
  const HAND = '"Nanum Pen Script","Gaegu","Malgun Gothic","Noto Sans CJK KR","Apple SD Gothic Neo",sans-serif';
  const MONO = '"D2Coding","Consolas","Courier New","Noto Sans Mono CJK KR","Malgun Gothic",monospace';

  // 종류별: w 가로, h 최소 세로(글이 길면 늘어남), wear 기본 낡음(0~3), meta AI/GM이 채우는 칸
  const SPEC = {
    편지: { w: 560, h: 720, wear: 1, meta: { date: '날짜', to: '받는 사람', from: '쓴 사람' } },
    일기: { w: 560, h: 700, wear: 2, meta: { date: '날짜', weather: '날씨' } },
    메모: { w: 420, h: 420, wear: 1, meta: {} },
    기사: { w: 640, h: 640, wear: 1, meta: { paper: '신문 이름', date: '날짜', sub: '부제', byline: '기자', caption: '사진 설명' } },
    전단: { w: 560, h: 720, wear: 1, meta: { contact: '연락처' } },
    문자: { w: 400, h: 720, wear: 0, meta: { name: '상대 이름', time: '시각' } },
    지도: { w: 560, h: 600, wear: 2, meta: {} },
    사진: { w: 560, h: 640, wear: 2, meta: { caption: '사진 아래 글' } },
    기타: { w: 560, h: 420, wear: 1, meta: { date: '날짜' } },
    공문서: { w: 560, h: 760, wear: 0, meta: { org: '기관', no: '문서번호', date: '날짜', to: '수신', from: '발신' } },
    계약서: { w: 560, h: 780, wear: 1, meta: { date: '날짜', from: '갑', to: '을' } },
    초대장: { w: 520, h: 680, wear: 0, meta: { date: '일시', place: '장소', from: '보낸 사람' } },
    영수증: { w: 320, h: 520, wear: 1, meta: { shop: '가게', date: '일시', total: '합계' } },
    양피지: { w: 560, h: 720, wear: 3, meta: { date: '날짜', from: '서명' } },
    의료기록: { w: 560, h: 700, wear: 1, meta: { org: '병원', name: '환자', date: '날짜', doctor: '담당의' } },
    명함: { w: 560, h: 320, wear: 0, fixed: true, meta: { name: '이름', org: '소속', contact: '연락처' } },
    스크랩: { w: 520, h: 440, wear: 2, meta: { paper: '신문 이름', date: '날짜' } },
    전보: { w: 520, h: 420, wear: 2, meta: { date: '일시', to: '수신', from: '발신' } },
    위키: { w: 640, h: 760, wear: 0, meta: { date: '최근 수정', notice: '안내 문구', infobox: '정보 상자(줄마다 항목: 값)', category: '분류' } },
  };
  const KINDS = Object.keys(SPEC);
  const ALIAS = [['공문서', /공문|보고서|통지|통보|공고/], ['계약서', /계약|의뢰|서약|합의|각서/], ['초대장', /초대/], ['영수증', /영수|청구|명세|주문/],
    ['양피지', /양피|고문서|두루마리|고서/], ['의료기록', /의료|진료|진단|차트|처방/], ['명함', /명함/], ['스크랩', /스크랩|오려|발췌/], ['전보', /전보|전신|텔레그램/], ['위키', /위키|백과|wiki/i],
    ['편지', /편지|서신|유서/], ['일기', /일기|수기|다이어리/], ['기사', /기사|신문|뉴스|보도/], ['메모', /메모|쪽지|포스트잇/], ['전단', /전단|포스터|광고|벽보|현수막/],
    ['문자', /문자|메시지|카톡|채팅|SMS/i], ['지도', /지도|약도|도면/], ['사진', /사진|스냅/]];
  const kindOf = (k) => { k = String(k || ''); if (SPEC[k]) return k; const a = ALIAS.find(([, re]) => re.test(k)); return a ? a[0] : '기타'; };
  const styleOf = (k) => { const n = kindOf(k); return { kind: n, ...SPEC[n], headline: ['기사', '전단', '지도', '사진', '기타', '스크랩', '공문서', '계약서', '초대장', '양피지', '위키'].includes(n) }; };

  // 글자 단위로 줄바꿈 (한글은 띄어쓰기 없이도 자연스럽게 끊긴다)
  function wrap(ctx, text, maxW) {
    const out = [];
    String(text || '').replace(/\r/g, '').split('\n').forEach((para) => {
      if (!para.trim()) { out.push(''); return; }
      let line = '';
      for (const ch of Array.from(para)) {
        if (ctx.measureText(line + ch).width > maxW && line && !/[.,!?)\]}」』”’…·、。]/.test(ch)) { out.push(line); line = ch === ' ' ? '' : ch; } else line += ch;
      }
      out.push(line);
    });
    return out;
  }
  const mk = (w, h) => {
    const c = (root.document && root.document.createElement) ? root.document.createElement('canvas') : null;
    if (!c) throw new Error('캔버스를 만들 수 없어요');
    c.width = w; c.height = h; return c;
  };
  const hash = (s) => { let h = 2166136261; for (const c of String(s)) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return h >>> 0; };
  const rng = (seed) => () => { seed |= 0; seed = (seed + 0x6D2B79F5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };

  // ---------- 그리기 도구 ----------
  // 문단: (x, y=문단 위쪽)에서 w 너비로 감아 그린다. 반환은 문단 아래쪽 y. pre(baseline)/각 줄 그리기 전 호출
  function para(g, text, x, y, w, o) {
    g.font = o.font; g.fillStyle = o.color; g.textAlign = o.align || 'left'; g.textBaseline = 'alphabetic';
    const lines = wrap(g, text, w), ax = o.align === 'center' ? x + w / 2 : o.align === 'right' ? x + w : x, dy = o.dy != null ? o.dy : Math.round(o.lh * 0.28);
    lines.forEach((l, i) => { y += o.lh; if (o.pre) o.pre(y, i); g.fillStyle = o.color; g.font = o.font; g.textAlign = o.align || 'left'; g.fillText(l, ax, y - dy); });
    return y;
  }
  const line = (g, x1, y1, x2, y2, color, lw, dash) => { g.save(); g.strokeStyle = color; g.lineWidth = lw || 1; if (dash) g.setLineDash(dash); g.beginPath(); g.moveTo(x1, y1); g.lineTo(x2, y2); g.stroke(); g.restore(); };
  function roundRect(g, x, y, w, h, r, keep) {
    if (!keep) g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath();
  }
  function paper(X, c1, c2, grain) { // 종이 바탕 + 은은한 결
    const { g, W, H, r } = X; g.fillStyle = c1; g.fillRect(0, 0, W, H);
    const gr = g.createLinearGradient(0, 0, W, H); gr.addColorStop(0, 'rgba(255,255,255,.30)'); gr.addColorStop(1, c2 || 'rgba(0,0,0,.10)'); g.fillStyle = gr; g.fillRect(0, 0, W, H);
    const n = Math.min(900, Math.round(W * Math.min(H, 1400) / 500) * (grain || 1));
    for (let i = 0; i < n; i++) { g.fillStyle = r() > .5 ? 'rgba(90,70,40,.05)' : 'rgba(255,255,255,.10)'; g.fillRect(r() * W, r() * Math.min(H, 1400), 1 + r() * 1.5, 1 + r() * 1.5); }
    textureOn(X);
  }
  // 종이 질감: 종류별 TEX(섬유·얼룩·가로결·인쇄 비침·복사기 점). 낡음이 높을수록 진해진다
  const TEX = {
    편지: { fiber: 3, mottle: 7, laid: 1, ink: .5 }, 일기: { fiber: 3, mottle: 6, ink: .4 }, 메모: { fiber: 2, mottle: 4, ink: .3 },
    기사: { fiber: 9, mottle: 9, news: 1, ink: .9, tone: 'rgba(150,135,90,.10)', drop: '#e4ddc6' }, 전단: { fiber: 2, mottle: 3, copy: 1, ink: .7, drop: '#fffdf5' },
    지도: { fiber: 5, mottle: 8, laid: 1, ink: .5 }, 공문서: { fiber: 2, mottle: 3, copy: .5, ink: .4, drop: '#fdfdfb' }, 계약서: { fiber: 3, mottle: 5, ink: .5 },
    초대장: { fiber: 4, mottle: 5, laid: 1, ink: .3 }, 양피지: { fiber: 6, mottle: 14, vein: 1, ink: 1 }, 의료기록: { fiber: 1, mottle: 2, ink: .3 },
    스크랩: { fiber: 10, mottle: 9, news: 1, ink: 1, tone: 'rgba(150,135,90,.12)', drop: '#e1d8b8' }, 전보: { fiber: 4, mottle: 6, ink: .6 }, 기타: { fiber: 3, mottle: 5, ink: .4 }, 명함: { fiber: 2, mottle: 2 },
  };
  function textureOn(X) {
    const { g, W, r } = X, t = X.tex || {}, lv = X.lv || 0, HH = Math.min(X.H, 1600), k = 1 + lv * .4;
    if (t.tone) { g.fillStyle = t.tone; g.fillRect(0, 0, W, X.H); }
    for (let i = 0; i < (t.mottle || 0); i++) { const x = r() * W, y = r() * HH, rad = 60 + r() * 170, gr = g.createRadialGradient(x, y, 0, x, y, rad); gr.addColorStop(0, r() > .5 ? `rgba(110,85,40,${.06 * k})` : 'rgba(255,255,255,.12)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(x - rad, y - rad, rad * 2, rad * 2); }
    const nf = Math.min(900, Math.round(W * HH / 10000 * (t.fiber || 0) * k)); g.lineWidth = .6;
    for (let i = 0; i < nf; i++) { const x = r() * W, y = r() * HH, a = r() * 6.28, l = 6 + r() * 18; g.strokeStyle = r() > .45 ? `rgba(110,90,60,${.10 + r() * .08})` : 'rgba(255,255,255,.22)'; g.beginPath(); g.moveTo(x, y); g.quadraticCurveTo(x + Math.cos(a) * l * .5 + r() * 4, y + Math.sin(a) * l * .5 + r() * 4, x + Math.cos(a) * l, y + Math.sin(a) * l); g.stroke(); }
    if (t.laid) { g.fillStyle = 'rgba(120,100,70,.04)'; for (let y = 0; y < HH; y += 4) g.fillRect(0, y, W, 1); g.fillStyle = 'rgba(120,100,70,.05)'; for (let x = 20; x < W; x += 38) g.fillRect(x, 0, 1.5, HH); }
    if (t.news) { g.fillStyle = 'rgba(30,25,15,.03)'; for (let y = 18; y < HH; y += 14) { if (r() < .2) continue; let x = 26 + r() * 20; const end = W - 30 - r() * 120; while (x < end) { const w = 10 + r() * 38; g.fillRect(x, y, w, 3); x += w + 4 + r() * 5; } } } // 뒷면 인쇄가 단어 단위로 희미하게 비쳐 보이는 느낌
    if (t.copy) { const n = Math.min(1800, Math.round(W * HH / 240 * t.copy)); for (let i = 0; i < n; i++) { g.fillStyle = `rgba(0,0,0,${.04 + r() * .05})`; g.fillRect(r() * W, r() * HH, 1, 1 + (r() > .8 ? 1 : 0)); } const sg = g.createLinearGradient(0, 0, 18, 0); sg.addColorStop(0, 'rgba(0,0,0,.10)'); sg.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = sg; g.fillRect(0, 0, 18, X.H); }
    if (t.vein) { for (let i = 0; i < 9; i++) { let x = r() * W, y = r() * HH; g.strokeStyle = `rgba(90,60,25,${.08 + r() * .08})`; g.lineWidth = .8 + r(); g.beginPath(); g.moveTo(x, y); for (let j = 0; j < 6; j++) { x += (r() - .5) * 60; y += 20 + r() * 40; g.lineTo(x, y); } g.stroke(); } }
  }
  // 글자 번짐(잉크 퍼짐)과 인쇄 빠짐: 그려진 글 위에 약하게 덧입힌다
  function inkOn(X, cv, S) {
    const { g, W, H, r } = X, t = X.tex || {}; if (!t.ink) return;
    g.save(); g.globalAlpha = Math.min(.4, t.ink * .3); g.drawImage(cv, 0.5, 0.4, W, H); g.restore();
    if (t.drop) { const n = Math.min(1100, Math.round(W * Math.min(H, 1600) / 650)); g.fillStyle = t.drop; for (let i = 0; i < n; i++) { g.globalAlpha = .25 + r() * .3; g.fillRect(r() * W, r() * Math.min(H, 1600), 1 + r() * 1.2, 1 + r() * 1.2); } g.globalAlpha = 1; }
  }
  function stamp(g, x, y, rad, text, color, rot) {
    g.save(); g.translate(x, y); g.rotate(rot || 0); g.globalAlpha = .78; g.strokeStyle = color; g.fillStyle = color; g.lineWidth = 3;
    g.beginPath(); g.arc(0, 0, rad, 0, 7); g.stroke(); g.lineWidth = 1.5; g.beginPath(); g.arc(0, 0, rad - 6, 0, 7); g.stroke();
    g.font = `bold ${Math.round(rad * .62)}px ${SERIF}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(text, 0, 2); g.restore();
  }
  function cutCorners(g, W, H, r) { // 바깥 모서리를 투명하게 (둥근 화면/사진 가장자리)
    g.save(); g.globalCompositeOperation = 'destination-out'; g.beginPath(); g.rect(0, 0, W, H); roundRect(g, 0, 0, W, H, r, true); g.fill('evenodd'); g.restore();
  }
  function tornEdge(g, W, H, r, sides, depth) { // 오려낸/찢어진 가장자리 (투명하게 지운다)
    g.save(); g.globalCompositeOperation = 'destination-out'; g.fillStyle = '#000';
    const zig = (pts) => { g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.closePath(); g.fill(); };
    const step = 14;
    if (sides.includes('t')) { const p = [[0, 0]]; for (let x = 0; x <= W; x += step) p.push([x, r() * depth]); p.push([W, 0]); zig(p); }
    if (sides.includes('b')) { const p = [[0, H]]; for (let x = 0; x <= W; x += step) p.push([x, H - r() * depth]); p.push([W, H]); zig(p); }
    if (sides.includes('l')) { const p = [[0, 0]]; for (let y = 0; y <= H; y += step) p.push([r() * depth, y]); p.push([0, H]); zig(p); }
    if (sides.includes('r')) { const p = [[W, 0]]; for (let y = 0; y <= H; y += step) p.push([W - r() * depth, y]); p.push([W, H]); zig(p); }
    g.restore();
  }
  // 낡음: 1 약간 바램 / 2 얼룩·접힌 자국 / 3 심한 얼룩·찢긴 모서리·탄 가장자리
  function wearOn(X, lv) {
    const { g, W, H, r } = X; if (lv <= 0) return;
    const a = [0, .07, .15, .26][lv];
    const gr = g.createRadialGradient(W / 2, H / 2, Math.min(W, H) * .30, W / 2, H / 2, Math.max(W, H) * .78); gr.addColorStop(0, 'rgba(120,80,20,0)'); gr.addColorStop(1, `rgba(110,70,20,${a * 2})`); g.fillStyle = gr; g.fillRect(0, 0, W, H);
    for (let i = 0; i < lv * 45; i++) { g.fillStyle = `rgba(90,60,30,${.08 + r() * .14})`; g.beginPath(); g.arc(r() * W, r() * H, .6 + r() * (lv > 1 ? 2.4 : 1.4), 0, 7); g.fill(); }
    if (lv >= 2) {
      const fy = H * (.38 + r() * .24); line(g, 0, fy, W, fy + 3, 'rgba(0,0,0,.10)', 1.5); line(g, 0, fy + 2, W, fy + 5, 'rgba(255,255,255,.25)', 1.5);
      const fx = W * (.4 + r() * .2); line(g, fx, 0, fx + 3, H, 'rgba(0,0,0,.07)', 1.5);
      const cx = W * (.15 + r() * .7), cy = H * (.15 + r() * .7), cr = 26 + r() * 22;
      g.save(); g.strokeStyle = 'rgba(120,75,30,.22)'; g.lineWidth = 4; g.beginPath(); g.arc(cx, cy, cr, .2, 5.9); g.stroke(); g.fillStyle = 'rgba(140,90,40,.06)'; g.beginPath(); g.arc(cx, cy, cr - 2, 0, 7); g.fill(); g.restore();
    }
    if (lv >= 3) {
      const bw = 26; ['t', 'b', 'l', 'r'].forEach((s) => {
        const gg = s === 't' ? g.createLinearGradient(0, 0, 0, bw) : s === 'b' ? g.createLinearGradient(0, H, 0, H - bw) : s === 'l' ? g.createLinearGradient(0, 0, bw, 0) : g.createLinearGradient(W, 0, W - bw, 0);
        gg.addColorStop(0, 'rgba(60,30,5,.55)'); gg.addColorStop(1, 'rgba(60,30,5,0)'); g.fillStyle = gg;
        g.fillRect(s === 'r' ? W - bw : 0, s === 'b' ? H - bw : 0, s === 'l' || s === 'r' ? bw : W, s === 't' || s === 'b' ? bw : H);
      });
      const cs = 30 + r() * 30, c = r() > .5; g.save(); g.globalCompositeOperation = 'destination-out'; g.fillStyle = '#000'; g.beginPath();
      if (c) { g.moveTo(W, H); g.lineTo(W - cs, H); g.lineTo(W - cs * .5, H - cs * .4); g.lineTo(W, H - cs); } else { g.moveTo(0, 0); g.lineTo(cs, 0); g.lineTo(cs * .4, cs * .5); g.lineTo(0, cs); }
      g.closePath(); g.fill(); g.restore();
    }
  }

  // ---------- 종류별 문서 틀: 반환은 본문이 끝난 y ----------
  const DRAW = {};
  DRAW.편지 = (X) => {
    const { g, W, H, m, body } = X, P = 56, lh = 36; paper(X, '#f6edd3', 'rgba(150,120,70,.14)');
    line(g, P, 34, W - P, 34, '#8a7350', 2); line(g, P, 39, W - P, 39, '#8a7350', 1);
    let y = 50; if (m.date) y = para(g, m.date, P, y, W - P * 2, { font: `20px ${SERIF}`, color: '#4a3b2a', lh: 30, align: 'right' });
    if (m.to) y = para(g, m.to, P, y + 14, W - P * 2, { font: `bold 23px ${SERIF}`, color: '#3a2e21', lh });
    y += 8; const y0 = y; for (let yy = y0 + lh + 6; yy < H - 30; yy += lh) line(g, P - 6, yy, W - P + 6, yy, 'rgba(120,100,70,.22)', 1);
    y = para(g, body, P, y0, W - P * 2, { font: `22px ${SERIF}`, color: '#3a2e21', lh });
    if (m.from) y = para(g, m.from, P, y + lh, W - P * 2, { font: `22px ${SERIF}`, color: '#3a2e21', lh, align: 'right' });
    return y + 40;
  };
  DRAW.일기 = (X) => {
    const { g, W, H, m, body } = X, P = 92, lh = 40; paper(X, '#f1e6c8', 'rgba(150,120,70,.16)');
    for (let yy = 40; yy < H; yy += 46) { g.fillStyle = '#5d513b'; g.beginPath(); g.arc(26, yy, 9, 0, 7); g.fill(); g.fillStyle = 'rgba(255,255,255,.35)'; g.beginPath(); g.arc(24, yy - 2, 3, 0, 7); g.fill(); line(g, 12, yy, 44, yy, 'rgba(90,80,60,.55)', 3); }
    line(g, 74, 0, 74, H, 'rgba(190,80,70,.5)', 2);
    let y = 38; if (m.date || m.weather) { g.font = `bold 28px ${HAND}`; g.fillStyle = '#2f2619'; g.textAlign = 'left'; g.fillText(m.date || '', P, y + 22); if (m.weather) { g.textAlign = 'right'; g.fillText(m.weather, W - 40, y + 22); } y += 34; }
    const y0 = y; for (let yy = y0 + lh; yy < H - 20; yy += lh) line(g, 80, yy + 6, W - 28, yy + 6, 'rgba(110,130,160,.32)', 1);
    y = para(g, body, P, y0, W - P - 36, { font: `27px ${HAND}`, color: '#2f2619', lh, dy: 8 });
    return y + 36;
  };
  DRAW.메모 = (X) => {
    const { g, W, H, body } = X, P = 40; paper(X, '#fff0a0', 'rgba(170,140,30,.18)');
    let y = para(g, body, P, 54, W - P * 2, { font: `30px ${HAND}`, color: '#34300f', lh: 44, dy: 10 });
    const end = Math.max(y + 40, X.minH); const c = 44;
    g.fillStyle = 'rgba(0,0,0,.10)'; g.beginPath(); g.moveTo(W, end - c); g.lineTo(W - c, end); g.lineTo(W, end); g.fill();
    g.save(); g.translate(W / 2, 6); g.rotate(-0.04); g.fillStyle = 'rgba(215,215,190,.8)'; g.fillRect(-50, -6, 100, 26); g.strokeStyle = 'rgba(0,0,0,.08)'; g.strokeRect(-50, -6, 100, 26); g.restore();
    return y + 40;
  };
  DRAW.기사 = (X) => {
    const { g, W, H, m, title, body } = X, P = 36; paper(X, '#ece8dc', 'rgba(120,110,80,.16)', .6);
    let y = 22; y = para(g, m.paper || '일일신문', P, y, W - P * 2, { font: `bold 46px ${SERIF}`, color: '#1c1c1c', lh: 58, align: 'center' });
    line(g, P, y + 4, W - P, y + 4, '#1c1c1c', 3); line(g, P, y + 10, W - P, y + 10, '#1c1c1c', 1); y += 12;
    if (m.date) { y = para(g, m.date, P, y, W - P * 2, { font: `15px ${SANS}`, color: '#444', lh: 26, align: 'center' }); line(g, P, y + 2, W - P, y + 2, '#777', 1); y += 4; }
    y += 8; if (title) y = para(g, title, P, y, W - P * 2, { font: `bold 38px ${SERIF}`, color: '#111', lh: 48 });
    if (m.sub) y = para(g, m.sub, P, y + 2, W - P * 2, { font: `italic 21px ${SERIF}`, color: '#333', lh: 30 });
    if (m.byline) y = para(g, m.byline, P, y + 4, W - P * 2, { font: `15px ${SANS}`, color: '#555', lh: 24, align: 'right' });
    y += 12;
    if (m.caption) { const bh = 170; g.fillStyle = '#b9b9b2'; g.fillRect(P, y, W - P * 2, bh); g.save(); g.beginPath(); g.rect(P, y, W - P * 2, bh); g.clip(); for (let k = -bh; k < W; k += 8) line(g, P + k, y + bh, P + k + bh, y, 'rgba(255,255,255,.28)', 2); g.restore(); g.strokeStyle = '#777'; g.strokeRect(P, y, W - P * 2, bh); y += bh; y = para(g, m.caption, P, y + 2, W - P * 2, { font: `14px ${SANS}`, color: '#444', lh: 22 }); y += 8; }
    g.font = `18px ${SERIF}`; const full = W - P * 2, lines0 = wrap(g, body, full);
    if (lines0.length < 9) { y = para(g, body, P, y, full, { font: `20px ${SERIF}`, color: '#1c1c1c', lh: 31 }); return y + 36; }
    const gut = 26, cw = (full - gut) / 2; g.font = `18px ${SERIF}`; const ls = wrap(g, body, cw), half = Math.ceil(ls.length / 2), lh = 28;
    ls.forEach((l, i) => { const col = i < half ? 0 : 1, row = i < half ? i : i - half; g.fillStyle = '#1c1c1c'; g.font = `18px ${SERIF}`; g.textAlign = 'left'; g.fillText(l, P + col * (cw + gut), y + lh * (row + 1) - 8); });
    line(g, P + cw + gut / 2, y + 4, P + cw + gut / 2, y + half * lh, '#999', 1);
    return y + half * lh + 36;
  };
  DRAW.전단 = (X) => {
    const { g, W, H, m, title, body } = X; paper(X, '#fffdf5', 'rgba(120,110,60,.12)');
    g.strokeStyle = '#222'; g.lineWidth = 5; g.strokeRect(14, 14, W - 28, H - 28); g.lineWidth = 1.5; g.strokeRect(24, 24, W - 48, H - 48);
    g.fillStyle = '#b3261e'; g.fillRect(24, 24, W - 48, 54); g.fillStyle = '#fff'; g.font = `bold 26px ${SANS}`; g.textAlign = 'center'; g.fillText('알  림', W / 2, 61);
    let y = 90; if (title) y = para(g, title, 44, y, W - 88, { font: `bold 44px ${SANS}`, color: '#111', lh: 58, align: 'center' });
    y += 14; line(g, 70, y, W - 70, y, '#222', 2); y += 6;
    y = para(g, body, 50, y, W - 100, { font: `25px ${SANS}`, color: '#222', lh: 40, align: 'center' });
    y += 30; if (m.contact) { const tabs = 6, tw = (W - 48) / tabs, th = 150, ty = Math.max(y, X.minH - 24 - th - 4); y = ty + th + 24; g.fillStyle = '#111'; g.fillRect(24, ty - 30, W - 48, 30); g.fillStyle = '#fff'; g.font = `bold 19px ${SANS}`; g.textAlign = 'center'; g.fillText(m.contact, W / 2, ty - 9);
      for (let i = 0; i < tabs; i++) { const x = 24 + i * tw; line(g, x, ty, x, ty + th, '#444', 1, [5, 4]); g.save(); g.translate(x + tw / 2 + 6, ty + th - 10); g.rotate(-Math.PI / 2); g.fillStyle = '#222'; g.font = `15px ${SANS}`; g.textAlign = 'left'; g.fillText(m.contact, 0, 0); g.restore(); } line(g, 24, ty, W - 24, ty, '#444', 1, [6, 4]); y += 30; }
    return y + 30;
  };
  DRAW.문자 = (X) => {
    const { g, W, H, m, body } = X, B = 12; g.fillStyle = '#111'; roundRect(g, 0, 0, W, H, 40); g.fill();
    const sx = B, sw = W - B * 2; g.save(); roundRect(g, sx, B, sw, H - B * 2, 30); g.clip(); g.fillStyle = '#e9edf3'; g.fillRect(sx, B, sw, H);
    g.fillStyle = '#fff'; g.fillRect(sx, B, sw, 96); line(g, sx, B + 96, sx + sw, B + 96, 'rgba(0,0,0,.08)', 1);
    g.fillStyle = '#111'; g.font = `bold 17px ${SANS}`; g.textAlign = 'left'; g.fillText(m.time || '오후 9:41', sx + 28, B + 30);
    for (let i = 0; i < 4; i++) { g.fillStyle = '#111'; g.fillRect(sx + sw - 96 + i * 7, B + 28 - (i + 1) * 4, 5, (i + 1) * 4); }
    g.strokeStyle = '#111'; g.lineWidth = 1.5; g.strokeRect(sx + sw - 54, B + 15, 26, 14); g.fillStyle = '#111'; g.fillRect(sx + sw - 52, B + 17, 18, 10); g.fillRect(sx + sw - 27, B + 19, 3, 6);
    g.font = `bold 30px ${SANS}`; g.fillText('‹', sx + 18, B + 78); g.font = `bold 20px ${SANS}`; g.textAlign = 'center'; g.fillText(m.name || '메시지', W / 2, B + 76);
    let y = B + 116; const lh = 30, fs = 21; g.font = `${fs}px ${SANS}`; const maxW = sw - 150;
    body.split('\n').filter((x) => x.trim()).forEach((raw) => {
      const mm = raw.match(/^\s*([^:：]{1,12})[:：]\s*(.+)$/), who = mm ? mm[1].trim() : '', txt = mm ? mm[2] : raw, me = /^(나|me|내)$/i.test(who);
      g.font = `${fs}px ${SANS}`; const ls = wrap(g, txt, maxW), bw = Math.min(maxW + 32, Math.max(...ls.map((l) => g.measureText(l).width)) + 32), bh = ls.length * lh + 18;
      const x0 = me ? sx + sw - 18 - bw : sx + 18; g.fillStyle = me ? '#fee86b' : '#fff'; roundRect(g, x0, y, bw, bh, 16); g.fill();
      g.fillStyle = '#1d2430'; g.textAlign = 'left'; ls.forEach((l, i) => g.fillText(l, x0 + 16, y + 9 + (i + 1) * lh - 8)); y += bh + 12;
    });
    y = Math.max(y + 20, X.minH - B - 70); g.fillStyle = '#fff'; g.fillRect(sx, y, sw, H); line(g, sx, y, sx + sw, y, 'rgba(0,0,0,.08)', 1);
    g.fillStyle = '#eef0f4'; roundRect(g, sx + 56, y + 14, sw - 112, 40, 20); g.fill(); g.fillStyle = '#8a93a3'; g.font = `18px ${SANS}`; g.textAlign = 'left'; g.fillText('메시지 입력', sx + 76, y + 41); g.font = `bold 30px ${SANS}`; g.fillText('+', sx + 22, y + 44); g.fillStyle = '#fee86b'; g.beginPath(); g.arc(sx + sw - 30, y + 34, 18, 0, 7); g.fill(); g.restore();
    X.phoneBottom = y; return y + 70 + B;
  };
  DRAW.지도 = (X) => {
    const { g, W, H, r, title, body } = X, P = 30; paper(X, '#e6dcbc', 'rgba(130,100,50,.16)');
    for (let k = P; k < W - P; k += 40) line(g, k, 96, k, 96 + 380, 'rgba(110,90,50,.12)', 1); for (let k = 96; k <= 96 + 380; k += 40) line(g, P, k, W - P, k, 'rgba(110,90,50,.12)', 1);
    g.fillStyle = '#7a5f35'; g.strokeStyle = '#7a5f35'; g.lineWidth = 3; g.strokeRect(P, 96, W - P * 2, 380);
    g.save(); g.beginPath(); g.rect(P, 96, W - P * 2, 380); g.clip();
    g.fillStyle = 'rgba(110,160,190,.45)'; g.beginPath(); const wx = r() > .5 ? P : W - P; g.moveTo(wx, 96); for (let i = 0; i <= 6; i++) g.lineTo(wx + (wx === P ? 1 : -1) * (60 + r() * 70), 96 + i * 64); g.lineTo(wx, 96 + 380); g.fill();
    for (let i = 0; i < 9; i++) { const x = P + 80 + r() * (W - P * 2 - 160), y = 120 + r() * 330; g.fillStyle = 'rgba(95,120,70,.55)'; g.beginPath(); g.moveTo(x, y); g.lineTo(x + 20, y + 34); g.lineTo(x - 20, y + 34); g.fill(); }
    for (let i = 0; i < 26; i++) { const x = P + 20 + r() * (W - P * 2 - 40), y = 110 + r() * 350; g.fillStyle = 'rgba(70,110,60,.55)'; g.beginPath(); g.arc(x, y, 3 + r() * 3, 0, 7); g.fill(); }
    const pts = [[W * .2, 440], [W * .4, 360 + r() * 40], [W * .6, 300 - r() * 40], [W * .75, 210 + r() * 40], [W * .62, 140 + r() * 20]];
    g.setLineDash([9, 7]); g.strokeStyle = '#8a2b1f'; g.lineWidth = 3; g.beginPath(); pts.forEach(([x, y], i) => (i ? g.lineTo(x, y) : g.moveTo(x, y))); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#8a2b1f'; g.beginPath(); g.arc(pts[0][0], pts[0][1], 7, 0, 7); g.fill(); const [ex, ey] = pts[pts.length - 1]; g.lineWidth = 5; g.strokeStyle = '#8a2b1f'; line(g, ex - 11, ey - 11, ex + 11, ey + 11, '#8a2b1f', 5); line(g, ex + 11, ey - 11, ex - 11, ey + 11, '#8a2b1f', 5);
    const cx = W - P - 52, cy = 96 + 380 - 52; g.fillStyle = 'rgba(122,95,53,.85)'; [0, 1, 2, 3].forEach((k) => { g.save(); g.translate(cx, cy); g.rotate(k * Math.PI / 2); g.beginPath(); g.moveTo(0, -34); g.lineTo(7, -7); g.lineTo(-7, -7); g.fill(); g.restore(); }); g.beginPath(); g.arc(cx, cy, 5, 0, 7); g.fill(); g.font = `bold 15px ${SERIF}`; g.textAlign = 'center'; g.fillText('N', cx, cy - 40);
    g.restore();
    g.fillStyle = '#efe6c8'; g.fillRect(P + 40, 38, W - P * 2 - 80, 44); g.strokeStyle = '#7a5f35'; g.lineWidth = 2; g.strokeRect(P + 40, 38, W - P * 2 - 80, 44);
    g.fillStyle = '#3b2c14'; g.font = `bold 26px ${SERIF}`; g.textAlign = 'center'; g.fillText(title || '약도', W / 2, 70);
    const y0 = 96 + 380 + 22; const y = para(g, body, P + 8, y0, W - P * 2 - 16, { font: `20px ${SERIF}`, color: '#3b2c14', lh: 30 });
    return y + 30;
  };
  DRAW.사진 = (X) => {
    const { g, W, H, r, m, title, body } = X; g.fillStyle = '#2b2824'; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 400; i++) { g.fillStyle = `rgba(255,255,255,${r() * .04})`; g.fillRect(r() * W, r() * H, 2, 2); }
    const cx = 30, cw = W - 60, cy = 28; const px = cx + 24, pw = cw - 48, ph = 360;
    const cap = m.caption || title || ''; g.font = `30px ${HAND}`; const cl = cap ? wrap(g, cap, pw) : []; g.font = `24px ${HAND}`; const bl = wrap(g, body, pw);
    const cardH = 24 + ph + 24 + cl.length * 40 + (cl.length && bl.length ? 8 : 0) + bl.length * 34 + 30;
    g.fillStyle = 'rgba(0,0,0,.4)'; g.fillRect(cx + 6, cy + 8, cw, cardH); g.fillStyle = '#f4f1ea'; g.fillRect(cx, cy, cw, cardH);
    const gr = g.createLinearGradient(px, cy + 24, px + pw, cy + 24 + ph); gr.addColorStop(0, '#8a7a62'); gr.addColorStop(.5, '#5c5040'); gr.addColorStop(1, '#2f2820'); g.fillStyle = gr; g.fillRect(px, cy + 24, pw, ph);
    g.save(); g.beginPath(); g.rect(px, cy + 24, pw, ph); g.clip();
    for (let i = 0; i < 700; i++) { g.fillStyle = r() > .5 ? 'rgba(255,255,255,.07)' : 'rgba(0,0,0,.10)'; g.fillRect(px + r() * pw, cy + 24 + r() * ph, 1 + r() * 2, 1 + r() * 2); }
    for (let i = 0; i < 5; i++) { const x = px + r() * pw; line(g, x, cy + 24, x + (r() - .5) * 30, cy + 24 + ph, 'rgba(255,255,255,.06)', 1); }
    const vg = g.createRadialGradient(px + pw / 2, cy + 24 + ph / 2, ph * .25, px + pw / 2, cy + 24 + ph / 2, pw * .7); vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.55)'); g.fillStyle = vg; g.fillRect(px, cy + 24, pw, ph); g.restore();
    let y = cy + 24 + ph + 24 - 10; if (cl.length) y = para(g, cap, px, y, pw, { font: `30px ${HAND}`, color: '#2b2824', lh: 40, dy: 10 }) + 8;
    y = para(g, body, px, y, pw, { font: `24px ${HAND}`, color: '#4a443a', lh: 34, dy: 8 });
    return cy + cardH + 28;
  };
  DRAW.기타 = (X) => {
    const { g, W, H, m, title, body } = X, P = 46; paper(X, '#f1ebdd', 'rgba(130,110,70,.12)'); g.strokeStyle = '#d3c9b0'; g.lineWidth = 3; g.strokeRect(1.5, 1.5, W - 3, H - 3);
    let y = 40; if (title) { y = para(g, title, P, y, W - P * 2, { font: `bold 32px ${SANS}`, color: '#2a251c', lh: 44 }); line(g, P, y + 4, W - P, y + 4, '#2a251c', 2); y += 12; }
    if (m.date) y = para(g, m.date, P, y, W - P * 2, { font: `17px ${SANS}`, color: '#6a5f48', lh: 28, align: 'right' });
    y = para(g, body, P, y + 6, W - P * 2, { font: `22px ${SANS}`, color: '#2a251c', lh: 38 });
    return y + 40;
  };
  DRAW.공문서 = (X) => {
    const { g, W, H, m, title, body } = X, P = 50; paper(X, '#fdfdfb', 'rgba(100,100,100,.08)', .4);
    let y = 44; y = para(g, m.org || '', P, y, W - P * 2, { font: `bold 30px ${SERIF}`, color: '#111', lh: 42, align: 'center' });
    line(g, P, y + 4, W - P, y + 4, '#111', 2); y += 14;
    if (m.no || m.date) { g.font = `16px ${SANS}`; g.fillStyle = '#333'; g.textAlign = 'left'; if (m.no) g.fillText('문서번호 ' + m.no, P, y + 20); g.textAlign = 'right'; if (m.date) g.fillText('시행일자 ' + m.date, W - P, y + 20); y += 34; }
    [['수  신', m.to], ['발  신', m.from]].forEach(([k, v]) => { if (v) { g.font = `bold 18px ${SANS}`; g.fillStyle = '#111'; g.textAlign = 'left'; g.fillText(k, P, y + 22); g.font = `18px ${SANS}`; g.fillText(v, P + 76, y + 22); y += 32; } });
    if (title) { y += 6; y = para(g, '제목  ' + title, P, y, W - P * 2, { font: `bold 22px ${SANS}`, color: '#111', lh: 34 }); }
    line(g, P, y + 6, W - P, y + 6, '#777', 1); y += 14;
    y = para(g, body, P, y, W - P * 2, { font: `20px ${SANS}`, color: '#1b1b1b', lh: 34 }); y += 28;
    const seal = (m.org || '직인').replace(/\s/g, '').slice(0, 2) || '직인'; stamp(g, W - P - 44, y + 34, 38, seal.length > 1 ? seal : seal + '인', '#c4281d', -0.2);
    return y + 100;
  };
  DRAW.계약서 = (X) => {
    const { g, W, H, m, title, body } = X, P = 54; paper(X, '#f7f3e8', 'rgba(130,110,70,.12)', .5);
    g.strokeStyle = '#4a3f2a'; g.lineWidth = 3; g.strokeRect(20, 20, W - 40, H - 40); g.lineWidth = 1; g.strokeRect(26, 26, W - 52, H - 52);
    let y = 48; y = para(g, title || '계  약  서', P, y, W - P * 2, { font: `bold 34px ${SERIF}`, color: '#1c1710', lh: 50, align: 'center' }); y += 10;
    if (m.from || m.to) { if (m.from) y = para(g, '갑: ' + m.from, P, y, W - P * 2, { font: `19px ${SERIF}`, color: '#1c1710', lh: 30 }); if (m.to) y = para(g, '을: ' + m.to, P, y, W - P * 2, { font: `19px ${SERIF}`, color: '#1c1710', lh: 30 }); y += 8; }
    y = para(g, body, P, y, W - P * 2, { font: `20px ${SERIF}`, color: '#1c1710', lh: 34 }); y += 24;
    if (m.date) y = para(g, m.date, P, y, W - P * 2, { font: `19px ${SERIF}`, color: '#1c1710', lh: 30, align: 'center' }); y += 18;
    [['갑', P], ['을', W / 2 + 10]].forEach(([k, x]) => { g.font = `18px ${SERIF}`; g.fillStyle = '#1c1710'; g.textAlign = 'left'; g.fillText(k + ' (서명)', x, y + 20); line(g, x + 80, y + 22, x + 80 + 120, y + 22, '#1c1710', 1); }); 
    stamp(g, P + 196, y + 12, 20, '인', '#c4281d', .15);
    return y + 70;
  };
  DRAW.초대장 = (X) => {
    const { g, W, H, m, title, body } = X, P = 56; paper(X, '#fbf3df', 'rgba(150,120,60,.14)');
    g.strokeStyle = '#b8923a'; g.lineWidth = 4; g.strokeRect(18, 18, W - 36, H - 36); g.lineWidth = 1.5; g.strokeRect(28, 28, W - 56, H - 56);
    [[18, 18], [W - 18, 18], [18, H - 18], [W - 18, H - 18]].forEach(([x, y]) => { g.fillStyle = '#b8923a'; g.fillRect(x - 9, y - 9, 18, 18); });
    let y = 62; g.font = `15px ${SERIF}`; g.fillStyle = '#8a6d28'; g.textAlign = 'center'; g.fillText('— I N V I T A T I O N —', W / 2, y); y += 14;
    y = para(g, title || '초대장', P, y + 10, W - P * 2, { font: `bold 38px ${SERIF}`, color: '#5b1e1e', lh: 52, align: 'center' }); line(g, W / 2 - 60, y + 6, W / 2 + 60, y + 6, '#b8923a', 2); y += 18;
    y = para(g, body, P, y, W - P * 2, { font: `22px ${SERIF}`, color: '#3a2a22', lh: 38, align: 'center' }); y += 22;
    if (m.date || m.place) { const rows = [m.date && '일시  ' + m.date, m.place && '장소  ' + m.place].filter(Boolean); const bh = rows.length * 36 + 18; g.strokeStyle = '#b8923a'; g.lineWidth = 1.5; g.strokeRect(P, y, W - P * 2, bh); rows.forEach((t, i) => { g.font = `20px ${SERIF}`; g.fillStyle = '#3a2a22'; g.textAlign = 'center'; g.fillText(t, W / 2, y + 34 + i * 36 - 4); }); y += bh + 16; }
    if (m.from) y = para(g, m.from + ' 올림', P, y, W - P * 2, { font: `20px ${SERIF}`, color: '#3a2a22', lh: 34, align: 'right' });
    return y + 50;
  };
  DRAW.영수증 = (X) => {
    const { g, W, H, r, m, title, body } = X, P = 26; g.fillStyle = '#fdfdfb'; g.fillRect(0, 0, W, H);
    for (let i = 0; i < 300; i++) { g.fillStyle = 'rgba(0,0,0,.025)'; g.fillRect(r() * W, r() * Math.min(H, 1400), 1, 1 + r() * 2); }
    g.fillStyle = 'rgba(120,130,150,.035)'; for (let x = 0; x < W; x += 5) g.fillRect(x, 0, 1, H); const tg = g.createLinearGradient(0, 0, 0, 90); tg.addColorStop(0, 'rgba(160,150,120,.12)'); tg.addColorStop(1, 'rgba(160,150,120,0)'); g.fillStyle = tg; g.fillRect(0, 0, W, 90); // 감열지 줄무늬·위쪽 변색
    let y = 30; y = para(g, m.shop || title || '영수증', P, y, W - P * 2, { font: `bold 22px ${MONO}`, color: '#111', lh: 32, align: 'center' });
    if (m.date) y = para(g, m.date, P, y, W - P * 2, { font: `14px ${MONO}`, color: '#333', lh: 22, align: 'center' });
    y += 8; line(g, P, y, W - P, y, '#333', 1.5, [4, 3]); y += 6;
    g.font = `15px ${MONO}`; body.split('\n').forEach((raw) => { const mm = raw.match(/^(.*?)\s{2,}(\S+)\s*$/) || raw.match(/^(.*\D)\s+([\d,.]+원?)\s*$/); if (mm) { const ls = wrap(g, mm[1].trim(), W - P * 2 - g.measureText(mm[2]).width - 12); ls.forEach((l, i) => { y += 24; g.fillStyle = '#111'; g.textAlign = 'left'; g.fillText(l, P, y - 6); if (i === ls.length - 1) { g.textAlign = 'right'; g.fillText(mm[2], W - P, y - 6); } }); } else y = para(g, raw, P, y, W - P * 2, { font: `15px ${MONO}`, color: '#111', lh: 24 }); });
    y += 8; line(g, P, y, W - P, y, '#333', 1.5, [4, 3]); y += 6;
    if (m.total) { g.font = `bold 18px ${MONO}`; g.fillStyle = '#111'; g.textAlign = 'left'; g.fillText('합 계', P, y + 28); g.textAlign = 'right'; g.fillText(m.total, W - P, y + 28); y += 44; }
    g.fillStyle = '#111'; let bx = P + 20; while (bx < W - P - 24) { const w = 1 + Math.floor(r() * 3); g.fillRect(bx, y + 10, w, 44); bx += w + 1 + Math.floor(r() * 3); }
    y += 70; X.zig = true; return y + 16;
  };
  DRAW.양피지 = (X) => {
    const { g, W, H, r, m, title, body } = X, P = 58; paper(X, '#dcc592', 'rgba(110,70,20,.30)', 1.4);
    let y = 54; if (title) { y = para(g, title, P, y, W - P * 2, { font: `bold 34px ${SERIF}`, color: '#3b2410', lh: 48, align: 'center' }); line(g, W / 2 - 80, y + 6, W / 2 + 80, y + 6, '#3b2410', 2); line(g, W / 2 - 40, y + 12, W / 2 + 40, y + 12, '#3b2410', 1); y += 20; }
    y = para(g, body, P, y, W - P * 2, { font: `italic 23px ${SERIF}`, color: '#3b2410', lh: 40 });
    if (m.from || m.date) { y += 20; if (m.date) y = para(g, m.date, P, y, W - P * 2, { font: `italic 19px ${SERIF}`, color: '#3b2410', lh: 30, align: 'right' }); if (m.from) y = para(g, m.from, P, y, W - P * 2, { font: `italic 24px ${SERIF}`, color: '#3b2410', lh: 36, align: 'right' }); }
    const sy = Math.max(y + 36, 0) + 30; g.fillStyle = '#8a1d16'; g.beginPath(); for (let a = 0; a < 24; a++) { const rr = 34 + (a % 2 ? 6 : 0) + r() * 4; const t = a / 24 * Math.PI * 2; g.lineTo(P + 40 + Math.cos(t) * rr, sy + Math.sin(t) * rr); } g.closePath(); g.fill();
    g.strokeStyle = 'rgba(255,200,180,.35)'; g.lineWidth = 2; g.beginPath(); g.arc(P + 40, sy, 22, 0, 7); g.stroke();
    return sy + 70;
  };
  DRAW.의료기록 = (X) => {
    const { g, W, H, m, title, body } = X, P = 40; paper(X, '#fbfdfd', 'rgba(80,110,110,.08)', .4);
    g.fillStyle = '#2b7a78'; g.fillRect(0, 0, W, 70); g.fillStyle = '#fff'; g.fillRect(P, 22, 8, 26); g.fillRect(P - 9, 31, 26, 8); g.font = `bold 24px ${SANS}`; g.textAlign = 'left'; g.fillText((m.org || '') + ' 진료 기록', P + 30, 46);
    let y = 90; const cells = [['환자', m.name], ['일자', m.date], ['담당의', m.doctor]].filter(([, v]) => v);
    if (cells.length) { const cw = (W - P * 2) / cells.length; g.strokeStyle = '#8ab'; g.lineWidth = 1; g.strokeRect(P, y, W - P * 2, 62); cells.forEach(([k, v], i) => { const x = P + i * cw; if (i) line(g, x, y, x, y + 62, '#8ab', 1); g.font = `13px ${SANS}`; g.fillStyle = '#5a7a7a'; g.textAlign = 'left'; g.fillText(k, x + 12, y + 20); g.font = `bold 19px ${SANS}`; g.fillStyle = '#123'; g.fillText(v, x + 12, y + 46); }); y += 80; }
    if (title) y = para(g, title, P, y, W - P * 2, { font: `bold 22px ${SANS}`, color: '#2b7a78', lh: 34 });
    line(g, P, y + 4, W - P, y + 4, '#8ab', 1); y += 10;
    y = para(g, body, P, y, W - P * 2, { font: `20px ${SANS}`, color: '#16282a', lh: 34 }); y += 30;
    if (m.doctor) { g.font = `18px ${HAND}`; g.fillStyle = '#16282a'; g.textAlign = 'right'; g.fillText('담당의  ' + m.doctor + '  (서명)', W - P, y + 26); line(g, W - P - 200, y + 32, W - P, y + 32, '#16282a', 1); y += 50; }
    return y + 30;
  };
  DRAW.명함 = (X) => {
    const { g, W, H, m, title, body } = X; g.fillStyle = '#fbfaf6'; g.fillRect(0, 0, W, H); g.fillStyle = '#1f3a5f'; g.fillRect(0, 0, 18, H); g.strokeStyle = '#d8d4c8'; g.lineWidth = 2; g.strokeRect(1, 1, W - 2, H - 2);
    let y = 40; if (m.org) { g.font = `16px ${SANS}`; g.fillStyle = '#5b6270'; g.textAlign = 'left'; g.fillText(m.org, 56, y + 14); y += 30; }
    g.font = `bold 38px ${SERIF}`; g.fillStyle = '#111'; g.fillText(m.name || title || '', 56, y + 44); y += 62;
    g.font = `19px ${SANS}`; g.fillStyle = '#333'; body.split('\n').filter((x) => x.trim()).slice(0, 3).forEach((l) => { g.fillText(l.slice(0, 28), 56, y + 26); y += 30; });
    if (m.contact) { g.font = `16px ${MONO}`; g.fillStyle = '#1f3a5f'; g.fillText(m.contact, 56, H - 30); }
    X.fixedH = true; return H;
  };
  DRAW.스크랩 = (X) => {
    const { g, W, H, r, m, title, body } = X, P = 40; paper(X, '#e7dcba', 'rgba(130,100,40,.20)', 1.2);
    for (let i = 0; i < 4; i++) { g.fillStyle = 'rgba(70,60,40,.16)'; g.fillRect(P + r() * 120, 8 + i * 6, 120 + r() * (W - P * 2 - 120), 2); }
    let y = 28; if (m.paper || m.date) { g.font = `13px ${SANS}`; g.fillStyle = '#5a4d32'; g.textAlign = 'left'; g.fillText(m.paper || '', P, y + 12); g.textAlign = 'right'; g.fillText(m.date || '', W - P, y + 12); y += 22; }
    line(g, P, y, W - P, y, '#3b3322', 2); y += 8;
    if (title) y = para(g, title, P, y, W - P * 2, { font: `bold 30px ${SERIF}`, color: '#1c1a14', lh: 40 });
    y = para(g, body, P, y + 6, W - P * 2, { font: `18px ${SERIF}`, color: '#1c1a14', lh: 29 }); y += 24;
    for (let i = 0; i < 3; i++) { g.fillStyle = 'rgba(70,60,40,.16)'; g.fillRect(P + r() * 60, y + i * 6, 120 + r() * (W - P * 2 - 120), 2); }
    X.cut = 'tblr'; return y + 30;
  };
  DRAW.전보 = (X) => {
    const { g, W, H, m, title, body } = X, P = 34; paper(X, '#efe6c4', 'rgba(120,90,40,.16)');
    g.strokeStyle = '#3a3220'; g.lineWidth = 3; g.strokeRect(14, 14, W - 28, H - 28);
    g.fillStyle = '#3a3220'; g.fillRect(14, 14, W - 28, 48); g.fillStyle = '#efe6c4'; g.font = `bold 26px ${SERIF}`; g.textAlign = 'center'; g.fillText('전    보', W / 2, 48);
    let y = 76; [['일시', m.date], ['수신', m.to], ['발신', m.from]].forEach(([k, v]) => { if (v) { g.font = `bold 16px ${SANS}`; g.fillStyle = '#3a3220'; g.textAlign = 'left'; g.fillText(k, P, y + 22); g.font = `17px ${MONO}`; g.fillText(v, P + 64, y + 22); line(g, P + 60, y + 28, W - P, y + 28, '#7a6c48', 1); y += 34; } });
    y += 10; line(g, P, y, W - P, y, '#3a3220', 2); y += 4;
    y = para(g, (title ? title + '\n' : '') + body, P, y, W - P * 2, { font: `20px ${MONO}`, color: '#2a2418', lh: 36 }); y += 24; line(g, 14, y, W - 14, y, '#7a6c48', 1.5, [8, 5]);
    return y + 40;
  };

  DRAW.위키 = (X) => {
    const { g, W, m, title } = X, body = String(X.body).replace(/'{2,3}/g, '').replace(/\[\[([^\]|]+)(?:\|([^\]]+))?\]\]/g, (_a, p1, p2) => p2 || p1), P = 28, GREEN = '#0b8a6f', DK = '#0b6a58'; g.fillStyle = '#fff'; g.fillRect(0, 0, W, X.H);
    g.fillStyle = GREEN; g.fillRect(0, 0, W, 54); g.fillStyle = '#fff'; g.font = `bold 22px ${SANS}`; g.textAlign = 'left'; g.fillText('위키', P, 35);
    g.fillStyle = 'rgba(255,255,255,.96)'; roundRect(g, W - P - 230, 12, 230, 30, 15); g.fill(); g.fillStyle = '#8a9a96'; g.font = `14px ${SANS}`; g.fillText('검색', W - P - 212, 32);
    g.strokeStyle = '#8a9a96'; g.lineWidth = 2; g.beginPath(); g.arc(W - P - 24, 26, 6, 0, 7); g.stroke(); line(g, W - P - 20, 30, W - P - 15, 35, '#8a9a96', 2);
    let y = 54; const tabs = ['편집', '역사', '토론'];
    tabs.forEach((t, i) => { const x = W - P - 150 + i * 50; g.strokeStyle = '#cfd5d3'; g.lineWidth = 1; g.strokeRect(x, y + 20, 46, 26); g.fillStyle = '#4a5552'; g.font = `13px ${SANS}`; g.textAlign = 'center'; g.fillText(t, x + 23, y + 38); });
    y = para(g, title || '(제목 없음)', P, y + 16, W - P * 2 - 170, { font: `bold 34px ${SANS}`, color: '#1b1b1b', lh: 46 });
    line(g, P, y + 6, W - P, y + 6, '#dcdfde', 2); y += 12;
    if (m.date) y = para(g, /수정/.test(m.date) ? m.date : '최근 수정 시각: ' + m.date, P, y, W - P * 2, { font: `13px ${SANS}`, color: '#7a8582', lh: 24, align: 'right' });
    y += 6; if (m.notice) { g.font = `15px ${SANS}`; const nl = wrap(g, m.notice, W - P * 2 - 30), bh = nl.length * 24 + 16; g.fillStyle = '#f5f6f6'; g.fillRect(P, y, W - P * 2, bh); g.strokeStyle = '#dcdfde'; g.lineWidth = 1; g.strokeRect(P, y, W - P * 2, bh); g.fillStyle = GREEN; g.fillRect(P, y, 4, bh); para(g, m.notice, P + 16, y + 8, W - P * 2 - 30, { font: `15px ${SANS}`, color: '#333', lh: 24 }); y += bh + 14; }
    // 정보 상자: 오른쪽에 떠 있고, 그 옆의 글은 좁게 감긴다
    const rows = String(m.infobox || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 14).map((x) => { const k = x.search(/[:：]/); return k > 0 ? [x.slice(0, k).trim(), x.slice(k + 1).trim()] : ['', x]; });
    const IW = 236, IX = W - P - IW; let infoBottom = 0; const top = y;
    if (rows.length) { g.fillStyle = GREEN; g.fillRect(IX, top, IW, 36); g.fillStyle = '#fff'; g.font = `bold 17px ${SANS}`; g.textAlign = 'center'; g.fillText((title || '').slice(0, 14), IX + IW / 2, top + 24); let ry = top + 36;
      rows.forEach(([k, v]) => { g.font = `14px ${SANS}`; const vl = wrap(g, v, k ? IW - 96 : IW - 20), rh = Math.max(1, vl.length) * 21 + 12; g.fillStyle = '#eef1f0'; if (k) g.fillRect(IX, ry, 80, rh); g.strokeStyle = '#dcdfde'; g.lineWidth = 1; g.strokeRect(IX, ry, IW, rh);
        if (k) { g.fillStyle = '#2b3330'; g.font = `bold 14px ${SANS}`; g.textAlign = 'left'; g.fillText(k, IX + 8, ry + 23); } g.fillStyle = '#222'; g.font = `14px ${SANS}`; g.textAlign = k ? 'left' : 'center'; vl.forEach((l, i) => g.fillText(l, k ? IX + 90 : IX + IW / 2, ry + 23 + i * 21)); ry += rh; }); infoBottom = ry; }
    const full = W - P * 2, narrow = rows.length ? IX - P - 18 : full, cw = () => (rows.length && y < infoBottom + 6 ? narrow : full);
    const blocks = [], foot = []; String(body).split('\n').forEach((ln) => { const t = ln.trim(); const hm = t.match(/^(={2,3})\s*(.+?)\s*\1$/); if (hm) blocks.push({ t: 'h', lv: hm[1].length, text: hm[2] }); else if (/^\[\d+\]\s/.test(t)) foot.push(t); else if (t) blocks.push({ t: 'p', text: t }); });
    let n1 = 0, n2 = 0; blocks.forEach((b) => { if (b.t !== 'h') return; if (b.lv === 2) { n1++; n2 = 0; b.no = n1 + '.'; } else { n2++; b.no = (n1 || 1) + '.' + n2 + '.'; } });
    const hs = blocks.filter((b) => b.t === 'h');
    if (hs.length >= 2) { const w = cw(); g.font = `15px ${SANS}`; const items = hs.map((h) => wrap(g, h.no + ' ' + h.text, w - 40 - (h.lv === 3 ? 16 : 0))), bh = 36 + items.reduce((a, l) => a + l.length * 24, 0) + 8;
      g.fillStyle = '#fafbfb'; g.fillRect(P, y, w - 40 < 220 ? w : Math.min(w, 300), bh); g.strokeStyle = '#dcdfde'; g.strokeRect(P, y, Math.min(w, 300), bh); g.fillStyle = '#222'; g.font = `bold 15px ${SANS}`; g.textAlign = 'left'; g.fillText('목차', P + 14, y + 25);
      let ty = y + 30; hs.forEach((h, i) => { items[i].forEach((l) => { g.fillStyle = DK; g.font = `15px ${SANS}`; g.fillText(l, P + 14 + (h.lv === 3 ? 16 : 0), ty + 18); ty += 24; }); }); y += bh + 14; }
    blocks.forEach((b) => { const w = cw();
      if (b.t === 'h') { y += 12; const sz = b.lv === 2 ? 24 : 20; g.font = `bold ${sz}px ${SANS}`; const numW = g.measureText(b.no + ' ').width; g.fillStyle = GREEN; g.textAlign = 'left'; const hl = wrap(g, b.text, w - numW); y += Math.round(sz * 1.5); g.fillText(b.no, P, y - 6); g.fillStyle = '#1b1b1b'; hl.forEach((l, i) => { if (i) y += Math.round(sz * 1.3); g.fillText(l, P + numW, y - 6); }); if (b.lv === 2) line(g, P, y + 4, P + w, y + 4, '#dcdfde', 1.5); y += 10; }
      else y = para(g, b.text, P, y, w, { font: `18px ${SANS}`, color: '#222', lh: 31 }) + 4; });
    y = Math.max(y, infoBottom + 6);
    if (foot.length) { y += 18; line(g, P, y, W - P, y, '#dcdfde', 1); y += 4; foot.forEach((f) => { y = para(g, f, P, y, W - P * 2, { font: `14px ${SANS}`, color: '#555', lh: 23 }); }); }
    if (m.category) { y += 22; g.strokeStyle = '#dcdfde'; g.lineWidth = 1; g.strokeRect(P, y, W - P * 2, 38); g.fillStyle = '#4a5552'; g.font = `14px ${SANS}`; g.textAlign = 'left'; g.fillText('분류', P + 12, y + 24); g.fillStyle = DK; g.fillText(m.category, P + 56, y + 24); y += 38; }
    return y + 34;
  };

  // 카드 그리기: 반환은 캔버스. h: {id,title,kind,body,meta,wear}. scale은 선명도(기본 2배).
  function render(h, opt) {
    const S = (opt && opt.scale) || 2, kind = kindOf(h.kind), sp = SPEC[kind], W = sp.w;
    const m = {}; Object.keys(h.meta || {}).forEach((k) => { if (h.meta[k]) m[k] = String(h.meta[k]); });
    const body = String(h.body || '').trim() || '(본문 없음)', title = String(h.title || '').trim() === '핸드아웃' ? '' : String(h.title || '').trim();
    const seed = hash((h.id || '') + (h.title || '') + kind);
    const lv = h.wear != null && h.wear !== '' && !isNaN(+h.wear) ? Math.max(0, Math.min(3, Math.round(+h.wear))) : sp.wear;
    const mkX = (g, Hh) => ({ g, W, H: Hh, r: rng(seed), m, title, body, h, minH: sp.h, tex: TEX[kind], lv });
    let H = sp.h;
    if (!sp.fixed) { // 1차: 큰 캔버스에 그려 본문이 끝나는 y를 잰다
      const PH = 7000, pc = mk(W, PH), X = mkX(pc.getContext('2d'), PH); X.g.textBaseline = 'alphabetic'; const end = DRAW[kind](X); H = Math.max(sp.h, Math.ceil(end));
    }
    const cv = mk(W * S, H * S), g = cv.getContext('2d'); g.scale(S, S); g.textBaseline = 'alphabetic';
    const X = mkX(g, H); DRAW[kind](X); inkOn(X, cv, S);
    if (kind !== '문자' && kind !== '명함') wearOn(X, lv);
    const r2 = rng(seed + 7);
    if (X.cut) tornEdge(g, W, H, r2, X.cut, 6); // 스크랩
    if (X.zig) { g.save(); g.globalCompositeOperation = 'destination-out'; g.fillStyle = '#000'; for (const top of [true, false]) { g.beginPath(); for (let x = 0; x <= W; x += 10) { const yy = top ? (((x / 10) & 1) ? 8 : 0) : H - (((x / 10) & 1) ? 8 : 0); if (x) g.lineTo(x, yy); else g.moveTo(x, yy); } g.lineTo(W, top ? 0 : H); g.lineTo(0, top ? 0 : H); g.closePath(); g.fill(); } g.restore(); }
    if (kind === '문자') cutCorners(g, W, H, 40);
    return cv;
  }

  const toBlob = (h) => new Promise((res, rej) => { try { render(h).toBlob((b) => (b ? res(b) : rej(new Error('이미지를 만들지 못했어요'))), 'image/png'); } catch (e) { rej(e); } });

  // 글로 복사할 때의 모양: 제목이 의미 있는 종류는 제목 줄, 날짜·받는 사람 같은 칸은 본문 앞, 쓴 사람·합계는 뒤에 붙인다
  const plain = (h) => {
    const sp = styleOf(h.kind), m = h.meta || {}, keys = Object.keys(sp.meta || {}), post = ['from', 'total', 'doctor', 'category'];
    const pre = keys.filter((k) => !post.includes(k) && k !== 'caption' && m[k]).map((k) => m[k]), aft = keys.filter((k) => post.includes(k) && m[k]).map((k) => m[k]);
    return [sp.headline && h.title ? `〈${h.title}〉` : '', ...pre, '', String(h.body || ''), '', ...aft].join('\n').replace(/^\n+|\n+$/g, '').replace(/\n{3,}/g, '\n\n');
  };
  async function copyText(h) { await root.navigator.clipboard.writeText(plain(h)); }
  async function copyImage(h) {
    if (!root.navigator.clipboard || !root.ClipboardItem) throw new Error('이 환경은 이미지 복사를 지원하지 않아요. [이미지 저장]을 쓰세요');
    await root.navigator.clipboard.write([new root.ClipboardItem({ 'image/png': toBlob(h) })]); // 누른 순간에만 그린다
  }
  async function saveImage(h) {
    const b = await toBlob(h), a = root.document.createElement('a');
    a.href = URL.createObjectURL(b); a.download = (String(h.title || '핸드아웃').replace(/[\\/:*?"<>|]/g, '_') || '핸드아웃') + '.png';
    root.document.body.appendChild(a); a.click(); setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 500);
  }

  // ---------- 카드 DOM ----------
  const el = (tag, cls, text) => { const e = root.document.createElement(tag); if (cls) e.className = cls; if (text != null) e.textContent = text; return e; };
  const VIEW = {}; // 핸드아웃 id → 'text'(글로 보기). 기본은 이미지 미리보기
const EDIT = { id: '', text: '', meta: {}, wear: '' }; // 편집 중인 글(카드를 다시 그려도 지켜 준다)
  // o: { api(path, body), onClose(), pinned, onPin(), compact }
  function card(h, o) {
    const c = el('div', 'hdcard' + (o.compact ? ' compact' : ''));
    const head = el('div', 'hc-head');
    head.appendChild(el('b', 'hc-title', '📄 ' + (h.title || '핸드아웃')));
    head.appendChild(el('span', 'hc-kind', h.kind || '기타'));
    if (h.origin !== 'scn') head.appendChild(el('span', 'hc-tag', h.origin === 'gm' ? '직접 요청' : 'AI 제안'));
    if (h.draft) head.appendChild(el('span', 'hc-tag warn', '초안'));
    if (h.given) head.appendChild(el('span', 'hc-tag ok', '✓ 줬음'));
    const x = el('button', 'hc-x', '✕'); x.title = '닫기'; x.onclick = () => o.onClose && o.onClose(); head.appendChild(x);
    c.appendChild(head);
    const msg = el('div', 'hc-msg');
    const say = (t, bad) => { msg.textContent = t || ''; msg.className = 'hc-msg' + (bad ? ' bad' : ''); };
    const call = async (path, body, ok) => { say('…'); try { const r = await o.api(path, body); if (r && r.error) return say(r.error, true); say(ok || ''); } catch (e) { say(String(e.message || e), true); } };

    if (h.status === 'wait') { c.appendChild(el('div', 'hc-wait', '✍ 본문을 쓰는 중…')); return c; }
    if (h.status === 'error') {
      c.appendChild(el('div', 'hc-err', '본문을 쓰지 못했어요: ' + (h.err || '')));
      const r = el('button', null, '다시 쓰기'); r.onclick = () => call('handout/body', { id: h.id }); c.appendChild(r); return c;
    }
    if (h.status === 'empty') {
      c.appendChild(el('div', 'hc-wait', '원문에 본문이 없어요.'));
      const r = el('button', null, 'AI 초안 쓰기'); r.onclick = () => call('handout/body', { id: h.id }); c.appendChild(r); c.appendChild(msg); return c;
    }
    if (EDIT.id === h.id) {
      const ta = el('textarea', 'hc-edit'); ta.value = EDIT.text; ta.oninput = () => { EDIT.text = ta.value; }; c.appendChild(ta);
      const mw = el('div', 'hc-meta'); const mk2 = styleOf(h.kind).meta || {};
      Object.keys(mk2).forEach((k) => { const i = el(k === 'infobox' ? 'textarea' : 'input'); if (k === 'infobox') { i.rows = 3; i.style.flex = '1 1 100%'; } i.placeholder = mk2[k]; i.title = mk2[k]; i.value = EDIT.meta[k] || ''; i.oninput = () => { EDIT.meta[k] = i.value; }; mw.appendChild(i); });
      const ws = el('select'); [['', '낡음: 종류 기본'], ['0', '낡음: 새것'], ['1', '낡음: 보통'], ['2', '낡음: 낡음'], ['3', '낡음: 아주 낡음']].forEach(([v, t]) => { const o2 = el('option', null, t); o2.value = v; if (String(EDIT.wear) === v) o2.selected = true; ws.appendChild(o2); }); ws.onchange = () => { EDIT.wear = ws.value; }; mw.appendChild(ws);
      c.appendChild(mw);
      const row = el('div', 'hc-btns');
      const sv = el('button', null, '저장'); sv.onclick = async () => { const t = EDIT.text, mt = { ...EDIT.meta }, wr = EDIT.wear; EDIT.id = ''; await call('handout/edit', { id: h.id, body: t, meta: mt, wear: wr === '' ? null : Number(wr) }, '저장했어요'); };
      const cn = el('button', 'ghost', '취소'); cn.onclick = () => { EDIT.id = ''; o.refresh && o.refresh(); };
      row.append(sv, cn); c.appendChild(row); c.appendChild(msg); return c;
    }
    // 미리보기: 복사·저장될 이미지와 같은 그림을 보여 준다(누를 때마다 그리며 0.1초 안팎). 눌러서 글로 바꿔 볼 수 있다. 그릴 수 없는 환경이면 글로 보인다
    let cv = null, url = ''; if (VIEW[h.id] !== 'text') { try { cv = render(h, { scale: 1.5 }); url = cv.toDataURL('image/png'); } catch (_) { cv = null; } }
    if (cv && url) { // 이미지(img)라서 CCFOLIA·Discord 등의 화면으로 그대로 끌어다 놓을 수 있다. 오버레이(Electron)는 파일 끌기로 넘긴다
      const im = el('img'); im.src = url; im.draggable = true; im.style.cssText = 'display:block;width:100%;height:auto;border-radius:6px;cursor:grab;'; im.title = '끌어서 CCFOLIA 화면·Discord에 놓기 / 눌러서 글로 보기';
      const nm = (String(h.title || '핸드아웃').replace(/[\\/:*?"<>|]/g, '').trim() || '핸드아웃') + '.png';
      let moved = false; im.onmousedown = () => { moved = false; }; im.ondragstart = (e) => { moved = true; if (root.overlayAPI && root.overlayAPI.drag) { e.preventDefault(); root.overlayAPI.drag({ name: nm, data: url }); } else { try { e.dataTransfer.setData('DownloadURL', 'image/png:' + nm + ':' + url); } catch (_) { /* 기본 이미지 끌기 */ } } };
      im.onclick = () => { if (moved) return; VIEW[h.id] = 'text'; o.refresh && o.refresh(); };
      const pv = el('div', 'hc-prev'); pv.appendChild(im); c.appendChild(pv); c.appendChild(el('div', 'hc-hint', '↑ 끌어서 CCFOLIA 화면·Discord에 놓을 수 있어요 (누르면 글로 보기)'));
    } else {
      const tb = el('div', 'hc-body', h.body); if (VIEW[h.id] === 'text') { tb.style.cursor = 'pointer'; tb.title = '눌러서 이미지로 보기'; tb.onclick = () => { VIEW[h.id] = 'img'; o.refresh && o.refresh(); }; } c.appendChild(tb);
    }
    (h.new_facts || []).forEach((f) => c.appendChild(el('div', 'hc-new', '(새 설정) ' + f)));
    const row = el('div', 'hc-btns');
    const bt = el('button', null, '글 복사'); bt.onclick = async () => { try { await copyText(h); say('글을 복사했어요'); } catch (e) { say(String(e.message || e), true); } };
    const bi = el('button', null, '🖼 이미지 복사'); bi.onclick = async () => { try { await copyImage(h); say('이미지를 복사했어요. 붙여넣기(Ctrl+V) 하세요'); } catch (e) { say(String(e.message || e), true); } };
    const bs = el('button', 'ghost', '이미지 저장'); bs.onclick = async () => { try { await saveImage(h); say('저장했어요'); } catch (e) { say(String(e.message || e), true); } };
    row.append(bt, bi, bs); c.appendChild(row);
    const row2 = el('div', 'hc-btns');
    const bg = el('button', h.given ? 'ghost' : 'give', h.given ? '줬음 취소' : '줬음'); bg.title = h.given ? '' : '장부에 "PL이 안 정보"로 기록하고 선택지에서 뺍니다';
    bg.onclick = () => call('handout/give', { id: h.id, undo: !!h.given }, h.given ? '' : '줬다고 기록했어요');
    const be = el('button', 'ghost', '편집'); be.onclick = () => { EDIT.id = h.id; EDIT.text = h.body; EDIT.meta = { ...(h.meta || {}) }; EDIT.wear = h.wear == null ? '' : String(h.wear); o.refresh && o.refresh(); };
    row2.append(bg, be);
    if (h.origin !== 'scn') { const ba = el('button', 'ghost', '시나리오에 추가'); ba.onclick = () => call('handout/add', { id: h.id }, '시나리오에 추가했어요'); row2.appendChild(ba); }
    if (o.onPin) { const bp = el('button', 'ghost', o.pinned ? '📌 고정됨' : '📌 고정'); bp.onclick = () => o.onPin(); row2.appendChild(bp); }
    c.appendChild(row2);
    const rv = el('div', 'hc-rev');
    const ri = el('input'); ri.placeholder = '고칠 점 (예: 더 낡은 느낌으로)'; ri.onkeydown = (e) => { if (e.key === 'Enter' && !e.isComposing) rb.click(); };
    const rb = el('button', 'ghost', '고쳐 쓰기'); rb.onclick = () => { const t = ri.value.trim(); if (t) call('handout/body', { id: h.id, revise: t }); };
    rv.append(ri, rb); c.appendChild(rv); c.appendChild(msg);
    return c;
  }

  root.Handout = { render, toBlob, plain, copyText, copyImage, saveImage, card, styleOf, kindOf, SPEC, KINDS };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.Handout;
})(typeof window !== 'undefined' ? window : globalThis);
