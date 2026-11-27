// 문서 불러오기: 파일 형식마다 "읽는 순서의 텍스트"로 바꿔 준다 (브라우저 안에서 변환, 서버는 받지 않는다)
// 지원: PDF(2단 + ✏사이드 노트 인식), Word(docx), 텍스트·마크다운, HTML. 새 형식은 CONVERTERS에 함수 하나만 추가하면 된다.
(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api; else root.Importers = api;
})(typeof self !== 'undefined' ? self : this, function () {
  const TERMINAL = /[.。!?」』)다요]$/;

  // 한 단의 줄들(위→아래)을 읽고, 오른쪽 끝까지 찬 줄(자동 줄바꿈)은 다음 줄과 이어 붙인다
  function joinColumn(lines) {
    if (!lines.length) return '';
    const xs = lines.map((l) => l.x1).sort((a, b) => a - b);
    const right = xs[Math.floor(xs.length * 0.85)];
    const out = []; let cur = '';
    lines.forEach((l, i) => {
      cur += l.text;
      const full = l.x1 >= right - 7 && !TERMINAL.test(l.text);
      if (full && i + 1 < lines.length) return;
      out.push(cur); cur = '';
    });
    if (cur) out.push(cur);
    return out.join('\n');
  }

  // 글자 조각(items: {str,x,y,w,h})을 줄로 묶는다. y는 위쪽이 클수록 위(PDF 좌표)
  function toLines(items) {
    const its = items.filter((t) => t.str && t.str.trim() !== '' || t.str === ' ').slice().sort((a, b) => b.y - a.y || a.x - b.x);
    const lines = [];
    for (const t of its) {
      const h = t.h || 10;
      const ln = lines.find((l) => Math.abs(l.y - t.y) < h * 0.45);
      if (ln) ln.items.push(t); else lines.push({ y: t.y, items: [t] });
    }
    return lines.sort((a, b) => b.y - a.y).map((l) => {
      l.items.sort((a, b) => a.x - b.x);
      let text = '', end = null;
      for (const t of l.items) {
        if (end != null && t.x - end > (t.h || 10) * 0.25 && !/^\s/.test(t.str) && !/\s$/.test(text)) text += ' ';
        text += t.str; end = t.x + (t.w || 0);
      }
      return { y: l.y, x0: l.items[0].x, x1: end == null ? l.items[0].x : end, text: text.trim() };
    }).filter((l) => l.text);
  }

  // 한 쪽을 본문/사이드 노트로 나눠 읽는다. ✏ 표시가 있는 쪽만 둘로 가르고, 없으면 한 단으로 읽는다.
  function layoutPdfPage(items) {
    const marks = items.filter((t) => /^[✏✎]/.test(t.str)).map((t) => t.x);
    if (!marks.length) return joinColumn(toLines(items));
    const cut = Math.min(...marks) - 4;
    const main = toLines(items.filter((t) => t.x < cut)).filter((l) => !(l.x0 < 30 && l.text.length <= 2)); // 세로 쪽 제목(목/차) 같은 장식 제외
    const side = toLines(items.filter((t) => t.x >= cut));
    return joinColumn(main) + '\n\n[사이드 노트]\n' + joinColumn(side);
  }

  const norm = (t) => t.replace(/\r\n?/g, '\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();

  async function readText(file) {
    const buf = await file.arrayBuffer();
    try { return new TextDecoder('utf-8', { fatal: true }).decode(buf); } catch (e) { return new TextDecoder('euc-kr').decode(buf); } // 한글 윈도우 메모장(ANSI) 파일 대비
  }

  async function fromPdf(file, onProgress) {
    const pdfjs = await import('/vendor/pdf.min.mjs');
    pdfjs.GlobalWorkerOptions.workerSrc = '/vendor/pdf.worker.min.mjs';
    const doc = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const out = [];
    for (let p = 1; p <= doc.numPages; p++) {
      const tc = await (await doc.getPage(p)).getTextContent();
      const items = tc.items.filter((i) => typeof i.str === 'string').map((i) => ({ str: i.str, x: i.transform[4], y: i.transform[5], w: i.width, h: i.height || Math.abs(i.transform[3]) }));
      out.push(`===== ${p}쪽 =====\n${layoutPdfPage(items)}\n`);
      if (onProgress) onProgress(p, doc.numPages);
    }
    return norm(out.join('\n'));
  }

  async function fromDocx(file) {
    if (typeof mammoth === 'undefined') await new Promise((ok, no) => { const s = document.createElement('script'); s.src = '/vendor/mammoth.browser.min.js'; s.onload = ok; s.onerror = () => no(new Error('Word 변환기를 불러오지 못했어요')); document.head.appendChild(s); });
    const r = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
    return norm(r.value);
  }

  async function fromHtml(file) {
    const doc = new DOMParser().parseFromString(await readText(file), 'text/html');
    doc.querySelectorAll('script,style,noscript,nav,header,footer').forEach((n) => n.remove());
    doc.querySelectorAll('br').forEach((n) => n.replaceWith('\n'));
    doc.querySelectorAll('p,div,li,tr,h1,h2,h3,h4,h5,h6,section,article,blockquote').forEach((n) => n.append('\n'));
    doc.querySelectorAll('td,th').forEach((n) => n.append(' '));
    return norm((doc.body || doc.documentElement).textContent);
  }

  const CONVERTERS = [
    { exts: ['.pdf'], label: 'PDF', run: fromPdf },
    { exts: ['.docx'], label: 'Word', run: fromDocx },
    { exts: ['.html', '.htm'], label: 'HTML', run: fromHtml },
    { exts: ['.txt', '.md', '.markdown', '.text'], label: '텍스트', run: async (f) => norm(await readText(f)) },
  ];
  const ACCEPT = CONVERTERS.flatMap((c) => c.exts).join(',');

  async function convertFile(file, onProgress) {
    const name = String(file.name || '').toLowerCase();
    const c = CONVERTERS.find((x) => x.exts.some((e) => name.endsWith(e)));
    if (!c) throw new Error(`지원하지 않는 형식이에요: ${file.name} (지원: ${ACCEPT})`);
    return { label: c.label, text: await c.run(file, onProgress) };
  }

  return { layoutPdfPage, joinColumn, toLines, convertFile, ACCEPT, CONVERTERS };
});
