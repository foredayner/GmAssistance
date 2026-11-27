// 성향표: PL 4축(+5번째 성향) + GM 4축 (각 -100~+100, 0이 중립), 16유형, 휴리스틱(목업/보조), 로그 파서
// PL 점수 계산과 기준표는 criteria.js / criteria.json 에 있다.
const T = 15; // AI에게 넘기는 요약에서 '뚜렷한 성향'으로 칠 기준 (유형 판정에는 쓰지 않음)

const PL_AXES = [
  { key: 'mt', neg: '연기', pos: '공략', nl: '연', pl: '공', group: '재미의 원천' },
  { key: 'ob', neg: '탐색', pos: '교류', nl: '탐', pl: '교', group: '플레이스타일' },
  { key: 'st', neg: '안정', pos: '혼돈', nl: '안', pl: '혼', group: '플레이스타일' },
  { key: 'rs', neg: '수긍', pos: '저항', nl: '수', pl: '저', group: '플레이스타일' },
  // 5번째 성향: 16유형에는 영향 없이 유형 아래 태그로만 표시
  { key: 'ld', neg: '주도', pos: '호응', sub: true, tagNeg: '이끄는 사람', tagPos: '받쳐 주는 사람', group: '5번째 성향' },
];
const GM_AXES = [
  { key: 'fi', neg: '충실', pos: '즉흥', nl: '충', pl: '즉' },
  { key: 'lt', neg: '이끌기', pos: '맡기기', nl: '이', pl: '맡' },
  { key: 'dc', neg: '묘사 풍부', pos: '묘사 간결', nl: '풍', pl: '간' },
  { key: 'hu', neg: '진지', pos: '유쾌', nl: '진', pl: '유' },
];

const PL_TYPES = {
  연탐안수: ['정통 탐험가', '캐릭터답게 차근차근 조사하고 결과를 받아들인다'],
  연탐안저: ['이야기 수집가', '장면 곳곳을 서술로 풀어 가며 이야기를 모은다'],
  연탐혼수: ['운명의 도박꾼', '엉뚱한 시도도 주사위 결과대로 받아들인다'],
  연탐혼저: ['몽상가', '상상한 이야기를 서술로 밀고 나가며 판을 흔든다'],
  연교안수: ['충직한 동료', '캐릭터에 맞게 사람들과 대화하며 팀을 받쳐 준다'],
  연교안저: ['배우', '장면 속 대화를 이끌며 연기로 상황을 푼다'],
  연교혼수: ['허풍쟁이', '큰소리치며 사람들 사이로 뛰어들고 결과는 웃어넘긴다'],
  연교혼저: ['분위기 메이커', '돌발과 즉흥 대사로 판을 띄운다'],
  공탐안수: ['조사관', '단서를 꼼꼼히 모으고 판정 결과대로 추리한다'],
  공탐안저: ['고고학자', '조사한 것을 논리로 맞추고 필요하면 협의로 푼다'],
  공탐혼수: ['괴짜 박사', '엉뚱한 가설을 세우고 결과를 데이터로 삼는다'],
  공탐혼저: ['퍼즐광', '규칙 밖의 방법으로 수수께끼를 푼다'],
  공교안수: ['협상가', '이해관계를 따져 사람을 움직이고 결과를 받아들인다'],
  공교안저: ['전략가', '사람들을 조율하며 서술과 협의로 판을 짠다'],
  공교혼수: ['꾀돌이', '잔꾀로 판을 흔들고 결과엔 깔끔히 승복한다'],
  공교혼저: ['설득가', '말솜씨로 규칙과 결과까지 바꿔 보려 한다'],
};
const GM_TYPES = {
  충이풍진: ['연대기 작가', '원문에 충실하게 끌고 가며 풍부하게 묘사'],
  충이풍유: ['순회 이야기꾼', '정해진 이야기를 맛깔나게 끌고 간다'],
  충이간진: ['심판관', '원문대로 간결하고 엄정하게 진행'],
  충이간유: ['사회자', '틀은 지키되 가볍게 몰아간다'],
  충맡풍진: ['사서', '원문 안에서 PL이 주도, 묘사는 풍부'],
  충맡풍유: ['여행 안내자', '정해진 길을 PL과 느긋하게 구경'],
  충맡간진: ['기록관', '원문과 규칙을 지키며 PL에게 맡김'],
  충맡간유: ['안내원', '간단히 안내하고 PL에게 맡김'],
  즉이풍진: ['극작가', '즉흥으로 판을 짜며 분위기 있게 이끈다'],
  즉이풍유: ['서커스 단장', '즉흥과 유쾌함으로 쇼를 이끈다'],
  즉이간진: ['감독', '간결한 연출로 사건을 몰아간다'],
  즉이간유: ['장난꾸러기 진행자', '짧고 가볍게 판을 뒤집는다'],
  즉맡풍진: ['몽상 안내자', 'PL의 선택을 따라 분위기 있게 즉흥 묘사'],
  즉맡풍유: ['놀이터지기', '판을 열어 주고 같이 논다'],
  즉맡간진: ['관찰자', '즉흥으로 반응하되 간결하게'],
  즉맡간유: ['자유 진행자', '가볍게 흘러가는 대로'],
};

const META = { PL_AXES, GM_AXES, PL_TYPES, GM_TYPES, T };
const axesOf = (role) => (role === 'GM' ? GM_AXES : PL_AXES);
const clamp = (n, lo = -100, hi = 100) => Math.max(lo, Math.min(hi, Math.round(Number(n) || 0)));

// 유형 코드(예: 연탐안수)와 이름. 5번째 성향(sub)은 코드에 넣지 않고 태그로만 돌려준다.
function codeOf(defs, types, axes) {
  const main = defs.filter((a) => !a.sub);
  if (main.every((a) => !(axes[a.key] || 0))) return { code: '', name: '미정', desc: '아직 성향 데이터가 없어요', tag: '', exact: false };
  let code = '';
  for (const a of main) code += (axes[a.key] || 0) < 0 ? a.nl : a.pl; // 중립 근처여도 가까운 쪽으로 확정
  const t = types[code] || ['', ''];
  const sub = defs.find((a) => a.sub);
  const v = sub ? (axes[sub.key] || 0) : 0;
  const tag = sub && Math.abs(v) >= 15 ? (v < 0 ? sub.tagNeg : sub.tagPos) : '';
  return { code, name: t[0], desc: t[1] || '', tag, exact: true };
}

const PROFILE_VER = 2; // 2: PL 축 개편(연기↔공략 등) — 이전 PL 성향값은 초기화
const emptyPlCounts = () => Object.fromEntries(PL_AXES.map((a) => [a.key, { neg: 0, pos: 0 }]));
function newProfile(name, role, origin) {
  const axes = {}; axesOf(role).forEach((a) => { axes[a.key] = 0; });
  return { name, role, axes, counts: role === 'GM' ? {} : emptyPlCounts(), vars: {}, locks: {}, count: 0, evidence: [], aliases: [], origin: origin || 'gm' };
}
const emptyProfiles = () => ({ ver: PROFILE_VER, gm: newProfile('GM', 'GM'), players: {} });

// 저장본이 옛 축 구성이면 PL 성향값만 초기화(이름·별칭은 유지, GM은 그대로)
function migrate(pro) {
  if (pro && pro.ver >= PROFILE_VER) return pro;
  const out = emptyProfiles();
  if (pro && pro.gm) out.gm = { ...newProfile('GM', 'GM'), ...pro.gm };
  Object.values((pro && pro.players) || {}).forEach((p) => {
    const n = newProfile(p.name, 'PL', p.origin); n.aliases = p.aliases || [];
    out.players[p.name] = n;
  });
  return out;
}

// 외부(저장 파일)에서 읽은 프로필을 안전한 모양으로 정리. 이름이 없으면 null
function sanitize(src, role) {
  src = src && typeof src === 'object' ? src : {};
  const name = role === 'GM' ? 'GM' : String(src.name || '').trim().slice(0, 40);
  if (!name) return null;
  const n = newProfile(name, role, ['gm', 'auto', 'log'].includes(src.origin) ? src.origin : 'gm');
  axesOf(role).forEach((a) => { n.axes[a.key] = clamp(src.axes && src.axes[a.key]); });
  if (role !== 'GM') PL_AXES.forEach((a) => {
    const c = src.counts && src.counts[a.key];
    if (c) n.counts[a.key] = { neg: Math.max(0, Math.round(Number(c.neg) || 0)), pos: Math.max(0, Math.round(Number(c.pos) || 0)) };
  });
  if (role !== 'GM' && src.vars && typeof src.vars === 'object') PL_AXES.forEach((a) => { const v = Number(src.vars[a.key]); if (Number.isFinite(v) && v > 0) n.vars[a.key] = Math.min(100000, Math.round(v)); });
  axesOf(role).forEach((a) => { if (src.locks && src.locks[a.key]) n.locks[a.key] = true; });
  n.count = Math.max(0, Math.round(Number(src.count) || 0));
  n.evidence = (Array.isArray(src.evidence) ? src.evidence : []).slice(-8).map((e) => ({ text: String((e && e.text) || '').slice(0, 200), at: Number(e && e.at) || 0 }));
  n.aliases = [...new Set((Array.isArray(src.aliases) ? src.aliases : []).map((x) => String(x).trim()).filter((x) => x && x !== name))].slice(0, 20);
  return n;
}

// 화면용 사본(유형 계산 포함)
function view(profiles) {
  const dec = (p) => ({ ...p, type: codeOf(axesOf(p.role), p.role === 'GM' ? GM_TYPES : PL_TYPES, p.axes) });
  return { gm: dec(profiles.gm), players: Object.fromEntries(Object.entries(profiles.players).map(([k, p]) => [k, dec(p)])) };
}

// AI에게 넘기는 짧은 요약 (뚜렷한 성향만)
function summaries(profiles) {
  const strs = (p) => axesOf(p.role).filter((a) => Math.abs(p.axes[a.key]) > T).map((a) => `${p.axes[a.key] < 0 ? a.neg : a.pos} ${Math.abs(p.axes[a.key])}`);
  const players = Object.values(profiles.players).map((p) => { const t = codeOf(PL_AXES, PL_TYPES, p.axes); return { name: p.name, type: t.name, tag: t.tag, tendencies: strs(p) }; }).filter((x) => x.tendencies.length);
  const g = strs(profiles.gm);
  const gm = g.length ? { type: codeOf(GM_AXES, GM_TYPES, profiles.gm.axes).name, tendencies: g } : null;
  return { players, gm };
}

// ---------- 휴리스틱 (목업 모드·키 없이 흐름 확인용; 실제 분석은 AI) ----------
// 기준 id별 간단한 말투 패턴. 한 줄에서 여러 id가 걸려도 criteria.cleanHits가 축마다 가장 강한 것 하나만 남긴다.
const HK = [
  ['P1', /성격|과거|기억|가족|두려워서|그리워|내 캐릭터|캐릭터라면|맹세|약속했/],
  ['P3', /속으로|한숨|표정|중얼|떨리|눈을 감|가슴이/],
  ['G1', /확률|효율|이득|손해|유리|최적|안전하게|%/],
  ['G2', /룰상|규칙상|스탯|능력치|보너스|수치/],
  ['G3', /추리|가설|모순|결론|단서.*(정리|맞춰)/],
  ['E1', /(서랍|책상|책장|금고|문|창문|바닥|벽|상자|편지|일기).*(조사|살펴|뒤져|열어|읽어)/],
  ['E2', /둘러|조사|살펴|뒤져|관찰|열어|읽어|찾아/],
  ['C3', /(같이|함께|우리).*(하자|가자|나누|분담)|역할|나눠서/],
  ['C6', /설득|교섭|협상|흥정/],
  ['C2', /물어|묻|말을 걸|대화|인사|부탁/],
  ['S1', /(단서|힌트|안내|말씀).*(따라|쪽으로|가보|가겠|확인)/],
  ['S2', /준비|퇴로|안전|만약을 대비|조심히/],
  ['S3', /정리하|정리해|정리할/],
  ['S5', /차례로|순서대로|계획|확인하고 나서/],
  ['H1', /(엉뚱|갑자기).*(건드|열어|말을 걸|만져)|아무나|일단 .*(부수|밀|던져|뛰어)/],
  ['H4', /해도 되나|되려나|가능한가|시험삼아|시험 삼아/],
  ['H6', /장난|ㅋㅋ|ㅎㅎ/],
  ['H7', /재밌/],
  ['R1', /강행/],
  ['R2', /행운.*(쓰|쓸|소모|사용|태우)/],
  ['R3', /이의|다시 (생각|해석)|인정 못/],
  ['R4', /판정 ?(없이|안 하고)|굴리지 않고|말로 (해결|설득)/],
  ['A1', /(판정|굴릴|굴려|주사위).*(하겠|할게|부탁|요청)|굴려도 될까/],
  ['A2', /(실패|성공)(했|네요|군요).*(어쩔 수|받아들|어쩌겠)/],
  ['S7', /숙소|쉬자|쉬어|휴식|돌아가자/],
  ['R7', /(매혹|설득|심리학|말재주).*(안되|될까|가능)|저도 굴려/],
  ['L1', /제안|내가 먼저|이렇게 하자|가보자/],
  ['F1', /따라|맡길게|동의|그렇게 해요|좋아요/],
];
const heuristicIds = (text) => HK.filter(([, re]) => re.test(text)).map(([id]) => id);
// 로그 분석용: 줄 번호(1부터)와 함께 신호 목록
function heuristicHits(lines) {
  const hits = [];
  lines.forEach((l, i) => heuristicIds(l).forEach((id) => hits.push({ n: i + 1, id, q: l.slice(0, 30) })));
  return hits;
}
// GM 분석(목업)
function heuristicScores(lines) {
  const axes = {}, confidence = {};
  const avg = lines.reduce((s, l) => s + l.length, 0) / Math.max(1, lines.length);
  const jokes = lines.filter((l) => /ㅋㅋ|ㅎㅎ|농담/.test(l)).length;
  axes.fi = 0; axes.lt = 0;
  axes.dc = avg > 80 ? -60 : avg < 30 ? 60 : 0;
  axes.hu = clamp((jokes / Math.max(1, lines.length)) * 400);
  confidence.fi = 0.1; confidence.lt = 0.1; confidence.dc = Math.min(1, lines.length / 10); confidence.hu = Math.min(1, lines.length / 15);
  return { axes, confidence, evidence: [], summary: `(휴리스틱) 평균 ${Math.round(avg)}자` };
}


// CCFOLIA에서 내보낸 HTML 로그(<p><span>[탭]</span><span>이름</span> : <span>대사</span></p>)를 "[탭] 이름 : 대사" 줄로 바꾼다
function htmlToLog(html) {
  const dec = (s) => s.replace(/<br\s*\/?>/gi, ' ').replace(/<[^>]+>/g, '').replace(/&nbsp;/g, ' ').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;/g, "'").replace(/&amp;/g, '&').replace(/\s+/g, ' ').trim();
  const re = /<p[^>]*>\s*<span[^>]*>([^<]*)<\/span>\s*<span[^>]*>([^<]*)<\/span>\s*[:：]\s*<span[^>]*>([\s\S]*?)<\/span>\s*<\/p>/gi;
  const out = []; let m;
  while ((m = re.exec(html))) {
    const tab = dec(m[1]), name = dec(m[2]), text = dec(m[3]);
    if (!name || !text) continue; // 이름 없는 줄(시스템 등)은 건너뜀
    out.push(`${tab ? tab + ' ' : ''}${name} : ${text}`);
  }
  return out.join('\n');
}
const looksHtml = (t) => /<p[\s>]/i.test(String(t || '').slice(0, 5000)) && /<span/i.test(String(t || '').slice(0, 5000));

// ---------- 로그 파서: "이름: 대사" 형식 (줄이 이어지면 앞 화자의 발언으로 붙임) ----------
function parseLog(text) {
  const re = /^\s*(?:\[[^\]]{0,12}\]\s*)?(?:\d{1,2}:\d{2}\s*)?([^\s:：][^:：\n]{0,19}?)\s*[:：]\s*(.*)$/;
  const out = [];
  if (looksHtml(text)) text = htmlToLog(text);
  for (const ln of String(text || '').split(/\r?\n/)) {
    if (!ln.trim()) continue;
    const m = ln.match(re);
    if (m && !/^https?$/i.test(m[1].trim())) out.push({ name: m[1].trim(), text: m[2].trim() });
    else if (out.length) out[out.length - 1].text += '\n' + ln.trim();
  }
  return out.filter((e) => e.text);
}

module.exports = { META, PL_AXES, GM_AXES, PL_TYPES, GM_TYPES, T, PROFILE_VER, axesOf, clamp, codeOf, newProfile, emptyProfiles, migrate, sanitize, view, summaries, heuristicIds, heuristicHits, heuristicScores, parseLog, htmlToLog };
