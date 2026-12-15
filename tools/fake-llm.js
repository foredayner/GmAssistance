// 가짜 Anthropic API 서버: 키 없이 실제 호출 경로(모델 분리/캐시/건너뛰기/요약/시나리오 구조화)를 검증하기 위한 도구
const http = require('http');
const seen = new Set();
http.createServer((req, res) => {
  let d = ''; req.on('data', (c) => (d += c));
  req.on('end', () => {
    if (req.method === 'GET' && String(req.url).startsWith('/v1/models')) { res.writeHead(200, { 'content-type': 'application/json' }); return res.end('{"data":[]}'); } // 키 확인용
    const body = JSON.parse(d);
    const sysText = body.system.map((b) => b.text).join('\n');
    const cached = body.system.filter((b) => b.cache_control);
    const user = body.messages[0].content;
    const role = sysText.includes("지시문 도우미") || sysText.includes("GM을 돕는 보조 AI다. GM 전용 화면에만") ? "assist" : sysText.includes('발언 덩어리') ? 'flow' : sysText.includes("성향을 분석하는 도구") ? 'analyze' : sysText.includes('진행 발화를 분석하는') ? 'detect' : sysText.includes('구조화하는 도구') ? 'struct' : sysText.includes('진행 상황을 읽는') ? 'reader' : sysText.includes('요약하는 도구') ? 'compact' : sysText.includes('게임 마스터') ? 'writer' : 'other';
    const cacheKey = cached.length ? role + '|' + cached[0].text.length + '|' + sysText.length : null;
    const hit = cacheKey && seen.has(cacheKey); if (cacheKey) seen.add(cacheKey);
    console.log(JSON.stringify({ role, model: body.model, cache_marked: cached.length, cache_hit: !!hit,
      cached_has_current_scene: cached.some((b) => b.text.includes('current_scene"')),
      cached_has_src: sysText.includes('"src"'), cached_has_questions: sysText.includes('"questions"'),
      has_facts: sysText.includes('"facts"'), has_ctx: user.includes('"g":'), has_st_rule: sysText.includes('g=직전 GM 발언'),
      has_profiles: user.includes('"profiles"') && !user.includes('"profiles":{"players":[],"gm":null}'),
      ref_cases: (() => { try { return JSON.parse(user).reference_cases.length; } catch { return null; } })(),
      gm_style_n: (() => { try { return JSON.parse(user).gm_style.length; } catch { return null; } })(),
      sit_type: (() => { try { return JSON.parse(user).situation_type; } catch { return null; } })(),
      slots_in: (() => { try { return JSON.parse(user).slots.join(','); } catch { return null; } })(),
      party_in: (() => { try { return JSON.parse(user).party_mode; } catch { return null; } })(),
      pending_in: (() => { try { return JSON.parse(user).pending ?? JSON.parse(user).prev_state?.pending ?? null; } catch { return null; } })(),
      between_n: (() => { try { return JSON.parse(user).between.length; } catch { return null; } })(),
      sys_has_pending_rule: sysText.includes('state.pending') || sysText.includes('pending(GM이'),
      pf_in: (() => { try { return !!JSON.parse(user).prefetch; } catch { return null; } })(),
      recent_offered_n: (() => { try { return JSON.parse(user).recent_offered.length; } catch { return null; } })(),
      roll_first: (() => { try { return !!JSON.parse(user).roll_first; } catch { return null; } })(),
      twists_n: (() => { try { return (JSON.parse(user).recent_twists || []).length; } catch { return null; } })(),
      ignored_in: (() => { try { return (JSON.parse(user).often_ignored_slots || []).join(','); } catch { return null; } })(),
      streaming: !!body.stream,
      sys_has_cases_rule: sysText.includes('참고 사례 사용법'),
      read_has_sit: sysText.includes('[상황 유형]'),
      ledger_len: (() => { try { return JSON.parse(user).ledger.length; } catch { return null; } })() }));
    const total = Math.ceil(d.length / 3);
    const usage = { input_tokens: hit ? Math.ceil(total * 0.2) : total, cache_read_input_tokens: hit ? Math.floor(total * 0.8) : 0, cache_creation_input_tokens: !hit && cached.length ? Math.floor(total * 0.8) : 0, output_tokens: 300 };
    let out, stop = 'end_turn', rawText = null;
    const mode = process.env.FAKE_STRUCT || '';
    const isRetry = user.includes('반드시 JSON 하나만');
    const cm = user.match(/\((\d+)\/(\d+)\)/) || user.match(/일부\((\d+)\/(\d+)\)/);
    const partLen = user.includes('[구조화할 원문]') ? user.split('[구조화할 원문]\n')[1].length : user.length;
    const retryJson = user.includes('직전 답변은 JSON 문법 오류');
    const retryCut = user.includes('중간에 잘렸습니다');
    const goodOpts = '{"options":[{"title":"A","type":"유지","fit":70,"reason":"r","narration":"첫째 연출","check":"","followup":""},{"title":"B","type":"돌발","fit":50,"reason":"r","narration":"둘째 연출","check":"","followup":""}';
    console.log(JSON.stringify({ role, max_tokens: body.max_tokens, retryCut }));
    if (mode === 'trunc_write' && role === 'writer' && !retryCut) {
      rawText = goodOpts + ',{"title":"C","type":"유지","fit":30,"reason":"r","narration":"셋째 연출이 길어서 중간에'; stop = 'max_tokens'; // 세 번째 선택지 도중 잘림
    } else if (mode === 'trunc_write_always' && role === 'writer') {
      rawText = goodOpts + ',{"title":"C","type":"유지","fit":30,"reason":"r","narration":"셋째 연출이 길어서 중간에'; stop = 'max_tokens';
    } else if (mode === 'trunc_none' && role === 'writer') {
      rawText = '{"options":[{"title":"A","type":"유지","fit":70,"reason":"r","narration":"끝없이 이어지는 연출'; stop = 'max_tokens';
    } else if (mode === 'broken_once' && role === 'writer' && !retryJson) {
      rawText = '{"options":[{"title":"경고","type":"유지","fit":50,"reason":"r","narration":"그가 "안 돼"라고 말한다"}]'; // 안쪽 따옴표 + 닫는 괄호 누락
    } else if (mode === 'broken_always' && role === 'writer') {
      rawText = '선택지를 만들 수 없습니다. 죄송합니다.';
    } else if (role === 'struct' && (mode === 'prose_always' || (mode === 'prose' && !isRetry))) {
      rawText = '죄송합니다. 시나리오가 너무 길어 전체를 JSON으로 변환하기 어렵습니다. 요약해서 드릴까요?';
    } else if (role === 'struct' && mode === 'truncate' && partLen > 3000) {
      rawText = '{"title":"잘림","scenes":[{"id":"a","name":"x","description":"끝없이 이어지는'; stop = 'max_tokens';
    } else if (sysText.includes('핸드아웃(편지·메모·기사 같은 문서)의 본문')) {
      // 핸드아웃 본문: 제목이 없으면 요청 앞부분을 제목으로, revise면 이전 본문에 수정 표시를 붙인다
      const q = JSON.parse(user).spec;
      out = { title: q.title || String(q.brief || '').slice(0, 6) || '새 핸드아웃', kind: q.kind || '메모', body: q.revise ? `${q.previous} [수정: ${q.revise}]` : `〈${q.title || '핸드아웃'}〉 본문입니다. ${q.brief || ''}`, meta: { date: '10월 3일', to: '알렉에게', from: '– 에밀리가' }, wear: 2, new_facts: process.env.FAKE_NEWFACT ? ['서랍에 낡은 메모가 있었다'] : [] };
      console.log(JSON.stringify({ handout_body: true, revise: !!q.revise }));
    } else if (sysText.includes('확인 질문을 원문 발췌에서 직접 해결')) {
      // 질문 해소: 발췌가 있는 질문은 첫 줄 앞부분을 근거로 답하고, id가 q2인 것은 못 찾았다고 답한다. FAKE_RESOLVE=badquote면 원문에 없는 근거를 낸다
      let inp = {}; try { inp = JSON.parse(user); } catch (e) { /* 무시 */ }
      out = { answers: (inp.questions || []).map((q) => {
        const first = ((q.passages || [])[0] || '').split('\n')[0].slice(0, 25);
        if (/q:q2$/.test(q.id) || !first) return { id: q.id, found: false, answer: '', quote: '', conflict: false, conflict_note: '' };
        return { id: q.id, found: true, answer: '원문 답변', quote: process.env.FAKE_RESOLVE === 'badquote' ? '원문에 절대 없는 문장입니다 zzz' : first, conflict: false, conflict_note: '' };
      }) };
      console.log(JSON.stringify({ resolve_n: (inp.questions || []).length }));
    } else if (role === 'struct' && cm) {
      const n = Number(cm[1]);
      const pm = user.match(/"(c[\d.]+_)"로 시작/); const pre = pm ? pm[1] : 's';
      out = { title: n === 1 ? '긴 시나리오' : '', goal: n === 1 ? '목표' : '', tone: '', current_scene: n === 1 ? pre + 'a' : '',
        facts: [{ text: '사실' + n, src: '' }, { text: '공통 사실', src: '' }],
        secrets: [], npcs: [{ id: 'keeper', name: '산장지기', scene: pre + 'a', voice: n === 1 ? '퉁명' : '', knows: ['정보' + n], doesnt_know: [], hides: [], src: '' }],
        scenes: [{ id: pre + 'a', name: '씬' + n, description: '설명' + n, src: '', clues: [{ text: '단서' + n, how: '', src: '' }], exits: [{ to: '씬' + (n + 1), condition: '', src: '' }], default_response: '', red_herrings: [], pacing_hint: '' }]
          .concat(n > 1 ? [{ id: pre + 'b', name: '씬1', description: '', src: '', clues: [{ text: '이어진 단서' + n, how: '', src: '' }], exits: [], default_response: '', red_herrings: [], pacing_hint: '' }] : []),
        questions: [{ id: 'q1', about: 'a', text: '질문' + n, severity: 'low', answer: '' }] };
      console.log(JSON.stringify({ struct_part: n + '/' + cm[2], len: partLen, known_scenes: user.includes('이미 만든 씬'), tail_ctx: user.includes('직전 부분의 끝') }));
    } else if (role === 'struct') {
      // 의도적 결함: 가짜 근거 문장 1개, 존재하지 않는 이동 대상, 공개 조건 없는 비밀, 말투 없는 NPC
      out = { title: '테스트', goal: '산장으로 이동', tone: '서늘한 호러', current_scene: 'a',
        facts: [{ text: 'PL은 해질녘 정류장에 도착한다', src: '해질녘 산길 초입의 낡은 버스 정류장에 내린다' }],
        secrets: [{ text: '발자국은 안쪽에서 바깥으로', reveal_when: '', src: '발자국은 사실 안쪽에서 바깥으로 나 있는데' }],
        npcs: [{ id: 'keeper', name: '산장지기', scene: 'b', voice: '', knows: [], doesnt_know: [], hides: [], src: '산장지기는 산장 안에 있으며 말수가 적고 퉁명스럽다' }],
        scenes: [
          { id: 'a', name: '정류장', description: '낡은 정류장', src: '해질녘 산길 초입의 낡은 버스 정류장에 내린다', clues: [],
            exits: [{ to: 'zz', condition: '오솔길', src: '산장까지는 오솔길을 따라 걸어서 20분이다' }],
            default_response: '특별한 것 없음', red_herrings: [{ text: '녹슨 열쇠', src: '벤치 밑에서 은색 열쇠가 나온다고 한다' }], pacing_hint: '' },
          { id: 'b', name: '산장', description: '불 꺼진 산장', src: '산장은 불이 꺼져 있고 현관문은 잠겨 있지 않다',
            clues: [{ text: '젖은 발자국', how: '', src: '현관 바닥에는 젖은 발자국이 있다' }], exits: [], default_response: '', red_herrings: [], pacing_hint: '' }],
        handouts: [
          { id: 'h1', title: '낡은 편지', kind: '편지', scene: 'b', when: '서랍을 조사한다', body: '', gives: ['산장지기는 방문을 미리 알았다'], hides: [], src: '' },
          { id: 'h2', title: '안내문', kind: '전단', scene: 'a', when: '', body: '원문에 없는 안내문 본문 zzz', gives: [], hides: [], src: '' }],
        questions: [{ id: 'q1', about: '산장지기', text: '산장지기가 방문을 미리 알던 이유는?', severity: 'high', answer: '' }] };
    } else if (role === 'flow') {
      const items = JSON.parse(user).items;
      out = { results: items.map((it) => {
        const tags = it.gap.map((g) => ({ i: g.i, tag: /CC<=|1D100/.test(g.text) ? 'roll_result' : /\?|뭐|질문/.test(g.text) ? 'question' : /ㅋ|ㅎ/.test(g.text) ? 'chat' : /합니다|봅니다|열어|굴려/.test(g.text) ? 'request' : 'pc_talk' }));
        const dem = tags.some((t) => ['request', 'question', 'roll_result'].includes(t.tag));
        return { id: it.id, prev_type: /굴려|판정/.test(it.prev) ? 'roll_call' : /「|:/.test(it.prev) ? 'npc' : 'describe', prev_sit: 'investigate', tags, relation: !it.next ? 'end' : dem ? 'answers' : it.gap.length ? (/이어/.test(it.next) ? 'continue' : 'new') : 'new', conf: /애매/.test(it.next) ? 0.3 : 0.8 };
      }) };
    } else if (role === 'detect') {
      const g = JSON.parse(user).gm_text;
      const cs = { situation: '민수가 정류장을 또 조사하다 막힘', chosen: '알렉이 먼저 말을 건다', gm: '알렉이 종소리를 가리키며 이동을 권한다 ' + g.slice(0, 8) };
      if (g.includes('ㅋㅋ')) out = { kind: 'chat', option_index: null, degree: null, confidence: 0.9, new_facts: [], scene_move: null, summary: '잡담', case: cs };
      else if (g.includes('음')) out = { kind: 'own', option_index: null, degree: null, confidence: 0.4, new_facts: [{ text: '불확실한 사실', confidence: 0.9 }], scene_move: null, summary: '애매한 진행', case: cs };
      else out = { kind: 'adopt', option_index: 1, degree: 'modified', confidence: g.includes('조금') ? 0.7 : 0.85, new_facts: [{ text: '산장 쪽에서 종소리가 들렸다', confidence: 0.9 }, { text: '정류장 시간표는 20년 전 것이다', confidence: 0.5 }], gm_type: g.includes('경찰') ? 'event' : 'describe', new_place: g.includes('게임방') ? { name: '게임방', desc: '네온이 번쩍이는 낡은 게임방' } : null, scene_move: g.includes('도착') ? 'b' : g.includes('되돌아') ? 'a' : null, humor: 2, led: -1, summary: '선택지 변형', case: g.includes('직접') ? { ...cs, chosen: 'x' } : cs, ...(g.includes('직접') ? { kind: 'own', option_index: null, degree: null } : {}) };
    } else if (role === 'assist') {
      const q = JSON.parse(user);
      out = { drafts: [{ label: q.mode, text: `[${q.mode}] ${q.request || ''} npc=${q.npc ? q.npc.name : '-'}` }], note: '새 설정 없음' };
    } else if (role === 'analyze') {
      const gmRole = sysText.includes('GM(진행자)');
      const lines = JSON.parse(user).lines;
      if (gmRole) {
        const keys = ['fi', 'lt', 'dc', 'hu'];
        out = { axes: Object.fromEntries(keys.map((k, i) => [k, [-60, 40, -20, 80][i]])), confidence: Object.fromEntries(keys.map((k, i) => [k, [0.9, 0.8, 0.2, 0.7][i]])),
          evidence: [{ axis: keys[0], quote: lines[0].slice(0, 10), why: '진짜 인용' }, { axis: keys[1], quote: '로그에 없는 지어낸 문장입니다', why: '가짜 인용' }], summary: '테스트 요약' };
      } else {
        // PL: 기준 id 신호만 보고 (점수는 서버가 계산). 존재하지 않는 id·줄 번호, 같은 줄·축의 중복, 가짜 인용을 섞어 검증
        const l0 = lines[0];
        out = { hits: [
          { n: l0.n, id: 'E2', q: l0.t.slice(0, 10) },
          { n: l0.n, id: 'E1', q: l0.t.slice(0, 10) },          // 같은 줄·같은 축: 더 강한 E1만 남아야 함
          { n: l0.n, id: 'C2', q: l0.t.slice(0, 10) },
          { n: l0.n, id: 'R1', o: true, q: l0.t.slice(0, 10) },  // 기회 +1 (3 → 3 상한)
          { n: l0.n, id: 'ZZ9', q: '없는 기준' },                  // 존재하지 않는 id → 버림
          { n: 99999, id: 'G1', q: '없는 줄' },                    // 존재하지 않는 줄 → 버림
          { n: lines[lines.length - 1].n, id: 'P1', q: '로그에 없는 지어낸 문장입니다' }, // 점수엔 반영, 인용은 ⚠
        ], summary: '테스트 요약' };
      }
    } else if (role === 'reader') {
      const chatty = JSON.parse(user).log.slice(-1)[0].includes('ㅋㅋ');
      const newPl = (JSON.parse(user).new_pl_messages || []);
      const hits = newPl.some((m) => m.who === '민수') ? [
        { who: '민수', i: 0, id: 'E2', q: '서랍을 뒤져봄' }, { who: '민수', i: 0, id: 'E1', q: '서랍을 뒤져봄' }, // 같은 발언·축: E1만
        { who: '민수', i: 0, id: 'H4', q: 'ㅋㅋ' }, { who: '민수', i: 0, id: 'NOPE', q: 'x' },
        { who: 'PL', i: 0, id: 'C2', q: '이름 없음' }] : [];
      const lastTxt = JSON.parse(user).log.slice(-1)[0]; const pc = /끼리/.test(lastTxt);
      const ask = /\?|물어|보이나요/.test(lastTxt);
      out = { kind: chatty ? 'chat' : pc ? 'pc' : ask ? 'ask' : 'act', reason: chatty ? '잡담이에요' : pc ? 'PC끼리 대화 중이라 GM 응답이 필요 없어요' : '민수가 정류장 조사를 선언해 GM의 묘사가 필요해요', is_action: !chatty && !pc, hits, state: { pending: (chatty || pc) ? ((JSON.parse(user).prev_state || {}).pending || '') : lastTxt.slice(0, 60), situation: '정류장 수색 중', progress: 25.4, clues_found: [], missing_clues: [], repeat: 1, mood: '느긋함', ...(process.env.FAKE_DEV ? { dev: 'major', dev_note: '게임방으로 감', rejoin: '도착지', skipped: ['정류장'] } : {}), sit: process.env.FAKE_SIT || 'investigate' } };
    } else if (role === 'compact') {
      out = { summary: '요약됨: PL들이 정류장을 오래 수색했다.', npc_attitudes: [], pl_actions: [{ name: '민수', notable: '탐색형' }], open_threads: [] };
    } else {
      const want = (() => { try { return JSON.parse(user).slots; } catch { return null; } })();
      out = { options: [
        { slot: 'advance', title: 'B', base: 140, features: ['clue', 'puzzle', 'NOPE'], reason: 'r', narration: '긴 문장 둘.', check: '', followup: 'f' },
        { slot: 'safe', title: 'A', base: 55.6, features: ['calm'], reason: 'r', narration: 'n' },
        { slot: 'twist', title: 'C', base: 10, features: ['twist'], reason: 'r', narration: 'n', check: 'c', followup: 'f' },
        { slot: 'safe', title: 'D (칸 겹침 → 남은 칸 배정)', fit: 5, reason: 'r (옛 형식: fit만 있음)', narration: 'n' },
        { slot: 'hint', title: 'E (5번째라 버려짐)', base: 50, features: ['guided', 'directed'], reason: 'r', narration: 'n' } ] };
      if (want && process.env.FAKE_SLOTS === '1') out.options = want.map((k, i) => ({ slot: k, title: 'T-' + k, base: 50 + i, features: ['calm'], reason: 'r', narration: `${k} 선택지 본문입니다 ${Date.now() % 1000}`, check: '', followup: 'f' }));
    }
    try { const ui = JSON.parse(user); // 시험: 본문 나중에 쓰기(lazy_body)와 본문 쓰기(expand)
      if (ui.expand && out) out = { options: [{ slot: ui.expand.slot, narration: `${ui.expand.slot} 본문 전체 연출입니다. 길게 이어지는 설명.` }] };
      else if (ui.lazy_body && out && Array.isArray(out.options)) out.options = out.options.map((x) => { const { narration, ...r } = x; return { ...r, brief: String(narration || '요약').slice(0, 20) }; });
    } catch (e) { /* 입력이 JSON이 아니면 건너뜀 */ }
    if (process.env.FAKE_HANDOUT && out && Array.isArray(out.options)) { // 시험: hint 칸(없으면 첫 칸)에 핸드아웃 붙이기. h1 같은 id 또는 'new'
      const given = (() => { try { return JSON.parse(user).handouts_given || []; } catch { return []; } })();
      const hd = process.env.FAKE_HANDOUT === 'new' ? { new: true, title: '낡은 메모', kind: '메모', brief: '서랍 속 메모' } : (given.includes(process.env.FAKE_HANDOUT) ? null : process.env.FAKE_HANDOUT);
      const t = out.options.find((o) => o.slot === 'hint') || out.options[0]; if (hd && t) t.handout = hd;
    }
    const wantStream = (() => { try { return !!body.stream; } catch { return false; } })();
    const sendStream = async () => {
      const text = rawText != null ? rawText : JSON.stringify(out);
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      const w = (ev, d) => res.write(`event: ${ev}\ndata: ${JSON.stringify(d)}\n\n`);
      w('message_start', { type: 'message_start', message: { usage: { input_tokens: usage.input_tokens, cache_read_input_tokens: usage.cache_read_input_tokens, cache_creation_input_tokens: usage.cache_creation_input_tokens, output_tokens: 1 } } });
      const step = Number(process.env.FAKE_STREAM_MS || 120);
      const chunks = text.match(/[\s\S]{1,90}/g) || [];
      for (const c of chunks) { if (res.destroyed) return; w('content_block_delta', { type: 'content_block_delta', delta: { type: 'text_delta', text: c } }); await new Promise((r) => setTimeout(r, step)); }
      w('message_delta', { type: 'message_delta', delta: { stop_reason: stop }, usage: { output_tokens: usage.output_tokens } });
      w('message_stop', { type: 'message_stop' }); res.end();
    };
    const send = () => { if (wantStream) return sendStream(); if (res.destroyed || res.writableEnded) return;
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ content: [{ type: 'text', text: rawText != null ? rawText : '알겠습니다.\n```json\n' + JSON.stringify(out) + '\n```' }], usage, stop_reason: stop }));
    };
    const delay = Number(process.env.FAKE_DELAY || 0); // 느린 AI 흉내(진행도·취소 시험용)
    req.on('close', () => {}); (delay && role === 'struct') ? setTimeout(send, delay) : (process.env.FAKE_AIDELAY && role !== 'flow') ? setTimeout(send, Number(process.env.FAKE_AIDELAY)) : (process.env.FAKE_FLOWDELAY && role === 'flow') ? setTimeout(send, Number(process.env.FAKE_FLOWDELAY)) : send();
  });
}).listen(4010);
