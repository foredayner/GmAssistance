'use strict';
// 설정 탭이 그리는 항목 정의. src:'state'는 세션 설정(/api/settings), src:'opt'는 options.json(/api/options)
const fs = require('fs'); const path = require('path');
const N = (path, label, desc, min, max, step, extra) => ({ src: 'opt', path, type: 'num', label, desc, min, max, step, ...(extra || {}) });
const B = (path, label, desc) => ({ src: 'opt', path, type: 'bool', label, desc });
const S = (key, label, desc, options, def) => ({ src: 'state', path: key, type: 'select', label, desc, options, def });

function situations() {
  try { const t = JSON.parse(fs.readFileSync(path.join(__dirname, 'tags.json'), 'utf8')); return Object.entries(t.situations).map(([v, x]) => ({ v, l: x.label || v })); } catch (e) { return []; }
}
function groups() {
  return [
    { id: 'basic', title: '기본 (바로 적용)', items: [
      S('pressure', '압박 강도', '같은 곳에 너무 오래 머물면 4번 칸이 진행을 밀어 주는 사건(경찰 도착·정전 등)으로 바뀌는 정도. 끄면 압박 사건을 만들지 않아요.', [{ v: 'off', l: '끔' }, { v: 'low', l: '약' }, { v: 'normal', l: '보통' }, { v: 'high', l: '강' }], 'normal'),
      S('deviation', '이탈 대응', '시나리오 줄기를 벗어났을 때: 자유=따라가기 우선 / 균형=3턴 이상 벗어나면 복귀 연결 비중↑ / 줄기 유지=처음부터 복귀 유도.', [{ v: 'free', l: '자유' }, { v: 'balanced', l: '균형' }, { v: 'keep', l: '줄기 유지' }], 'balanced'),
      { src: 'state', path: 'placeAuto', type: 'bool', label: '새 장소 자동 추가', desc: '시나리오에 없는 장소로 가면 묻지 않고 확신이 높을 때 임시 씬으로 바로 추가해요. 끄면 제안 카드를 띄워요.', def: false },
      S('sceneAuto', '장면 자동 이동', '시나리오의 씬 사이를 GM 묘사로 감지해 자동으로 옮겨요.', [{ v: 'off', l: '끔' }, { v: 'high', l: '확신 높을 때' }], 'off'),
      { src: 'state', path: 'sceneLinked', type: 'bool', label: '연결된 씬만 자동 이동', desc: '출구로 이어진 씬으로만 자동 이동해요.', def: true },
      S('prefetch', '미리 만들기', 'PL 메시지가 오면 읽기를 기다리지 않고 한 칸을 먼저 만들어요.', [{ v: 'advance', l: '전진 칸' }, { v: 'safe', l: '안전 칸' }, { v: 'auto', l: '자주 고르는 칸' }, { v: 'off', l: '끔' }], 'advance'),
      { src: 'state', path: 'voiceFix', type: 'bool', label: '음성 교정', desc: '음성으로 받아 적은 줄의 인식 오류를 읽기 AI가 고쳐 로그에 써요(원문 보관).', def: true },
      { src: 'state', path: 'chaos', type: 'num', label: '혼돈도', desc: '변주 칸의 의외성 정도(0~100).', min: 0, max: 100, step: 5, def: 30 },
    ] },
    { id: 'opts', title: '선택지', items: [
      { src: 'opt', path: 'twistSits', type: 'multi', label: '변주(4번)를 만드는 상황', desc: '체크를 끈 상황에서는 4번 칸 없이 3칸만 보여요. 기본은 전부(항상 4칸).', options: situations() },
      B('cost.slim', '시나리오 줄이기(비용)', '씬이 많은 시나리오에서 지금 씬과 이어진 씬만 자세히 보내고 나머지 씬은 목차로 보내요. 호출당 입력 토큰이 크게 줄어요. 먼 씬을 가리키는 선택지가 부실해지면 끄세요.'),
      N('cost.minScenes', '줄이기 시작하는 씬 수', '씬이 이 개수 이상인 시나리오에만 적용해요.', 3, 200, 1),
      B('cost.lazyBody', '선택지 본문 나중에 쓰기(비용)', '선택지는 제목·한 줄만 먼저 만들고, 채택하거나 "본문 쓰기"를 누를 때 본문을 써요. 출력 토큰이 크게 줄어요. 끄면 예전처럼 한꺼번에 만들어요.'),
      N('linger.weakAfter', '약한 압박 시작', '같은 씬에서 진행도가 오르지 않은 채 PL 행동 선언이 이 횟수만큼 이어지면 약한 징조(1단계)가 4번에 나와요.', 2, 60, 1),
      N('linger.strongAfter', '강한 압박 시작', '이 횟수만큼 이어지면 진행을 밀어 주는 사건(2단계)이 나와요.', 3, 100, 1),
      N('linger.minGain', '진행으로 치는 진행도 증가', '진행도가 이 값 이상 오르면 "진행했다"고 보고 카운트를 초기화해요.', 0, 20, 1),
      N('linger.weakRepeat', '반복 횟수 기준(약)', '읽기 AI가 센 같은 행동 반복 횟수가 이 값 이상이면 약한 압박.', 1, 20, 1),
      N('linger.strongRepeat', '반복 횟수 기준(강)', '이 값 이상이면 강한 압박.', 1, 30, 1),
      B('handout.improv', 'AI 즉흥 핸드아웃 제안', '조사·수색처럼 문서가 나올 만한 때, 시나리오에 없는 핸드아웃(편지·메모 등)을 선택지로 AI가 먼저 제안해요. 끄면 GM이 직접 요청할 때만 만들어요.'),
      N('handout.cooldown', '즉흥 핸드아웃 쉬는 간격', 'AI가 즉흥 핸드아웃을 한 번 제안한 뒤, 로그가 이만큼(줄) 쌓일 때까지는 다시 제안하지 않아요.', 0, 60, 1),
      N('quality.offers', '겹침 방지 기억', '직전 선택지 몇 개까지 기억해서 같은 말을 피할지.', 0, 10, 1),
      N('quality.ignoreStreak', '안 고른 칸 방식 변경', '이 횟수 연달아 고르지 않은 칸은 방식을 바꾸게 해요.', 1, 10, 1),
      N('quality.dupSim', '비슷함 허용도', '직전 선택지와 이 이상 비슷하면 다시 쓰게 해요(0~1).', 0.1, 1, 0.05),
      N('quality.maxNarration', '묘사 최대 길이', '선택지 한 개의 묘사 글자 수 상한.', 200, 1500, 50),
      N('quality.twistMemory', '변주 기억 개수', '최근 쓴 변주 소재를 몇 개 기억해 반복을 피할지.', 0, 20, 1),
      N('quality.twistSim', '변주 비슷함 허용도', '최근 변주와 이 이상 비슷하면 다시 쓰게 해요(0~1).', 0.1, 1, 0.05),
    ] },
    { id: 'scene', title: '장면·멈춤 감지', items: [
      N('scene.autoMin', '자동 이동 확신도', '장면 자동 이동에 필요한 감지 확신(0~1).', 0.5, 1, 0.05),
      N('scene.cooldownSec', '이동 후 쉬는 시간(초)', '이동 직후 이 시간 안에는 자동 이동하지 않고 제안만 해요.', 0, 600, 10),
      B('stall.enabled', '멈춤 감지', '대화가 평소보다 오래 멈추면 선택지를 한 번 불러요.'),
      N('stall.factor', '멈춤 기준 배수', '평소 답장 속도 × 이 값이 지나면 멈춘 것으로 봐요.', 1, 10, 0.5),
      N('stall.minSec', '최소 대기(초)', '아무리 빨라도 이 시간은 기다려요.', 5, 300, 5),
      N('stall.maxSec', '최대 대기(초)', '이 시간을 넘는 공백은 휴식으로 보고 부르지 않아요.', 30, 1800, 30),
      N('stall.defaultSec', '표본이 적을 때 대기(초)', '메시지 간격 표본이 적을 때 쓰는 기준 시간.', 10, 600, 10),
    ] },
    { id: 'adv', title: '고급 설정 (내부 수치)', adv: true, items: [
      N('minFit', '적합도 최소', '선택지 적합도의 하한(%).', 0, 50, 1), N('maxFit', '적합도 최대', '적합도의 상한(%).', 50, 100, 1),
      N('minEvidence', '성향 반영 최소 근거', '성향 계수를 적용하려면 필요한 최소 근거 수.', 0, 20, 1), N('neutralBand', '중립 구간', '호감도가 이 범위 안이면 중립으로 봐요.', 0, 50, 1), N('affinityScale', '호감도 배율', '성향표 호감도를 적합도에 반영하는 배율.', 0.5, 5, 0.1),
      N('repeat.decayBase', '반복 감점 기본', '같은 행동이 반복될 때 안전 칸에 곱하는 감점 계수(작을수록 크게 감점).', 0.3, 1, 0.05), N('repeat.decayExplorerBonus', '탐색형 감점 완화', '탐색형 PL이 많을수록 감점을 완만하게 하는 값.', 0, 0.5, 0.05), N('repeat.decayFloor', '반복 감점 하한', '아무리 반복돼도 이 값 밑으로는 감점하지 않아요.', 0.1, 1, 0.05),
      N('repeat.boostStep', '반복 가점 단계', '반복이 쌓일 때 전진 칸에 곱하는 가점 계수.', 1, 1.5, 0.05), N('repeat.boostCap', '반복 가점 상한', '전진 칸 가점의 최대 배율.', 1, 2, 0.05),
      N('pl.power', '성향 영향력', '성향 계수가 적합도에 주는 기본 영향력.', 0, 1, 0.05), N('pl.powerPerRepeat', '반복당 영향력 증가', '반복될수록 취향이 더 갈리게 하는 증가량.', 0, 0.5, 0.05), N('pl.powerRepeatCap', '영향력 증가 상한(반복 수)', '영향력이 커지는 반복 횟수의 상한.', 1, 10, 1), N('pl.recentWeight', '최근 발언 PL 가중', '최근 발언한 PL의 성향을 더 반영하는 배수.', 1, 5, 0.1), N('pl.min', '성향 계수 최소', '성향 계수의 하한.', 0.5, 1, 0.05), N('pl.max', '성향 계수 최대', '성향 계수의 상한.', 1, 2, 0.05),
      N('chaos.swing', '혼돈도 변화폭', '혼돈도가 변주 칸 적합도에 주는 영향.', 0, 1, 0.05), N('chaos.partyWeight', '파티 혼돈 가중', '파티가 혼돈형일수록 혼돈도 영향이 커지는 정도.', 0, 1, 0.05), N('chaos.min', '혼돈 계수 최소', '', 0.2, 1, 0.05), N('chaos.max', '혼돈 계수 최대', '', 1, 3, 0.05),
      N('gm.power', 'GM 성향 영향력', 'GM 성향표가 적합도에 주는 영향.', 0, 1, 0.05), N('adopt.power', 'GM 채택률 영향력', '이 칸이 실제로 쓰인 비율이 평균보다 높으면 가점, 낮으면 감점하는 최대 폭(0.2=±20%).', 0, 0.5, 0.05), N('adopt.gamma', '오래된 기록 비중', '기록이 한 건 쌓일 때마다 이전 기록에 곱하는 값(1이면 모두 같은 비중).', 0.8, 1, 0.01), N('adopt.kGlobal', '칸 전체 사전 강도', '클수록 칸 전체 채택률이 평균 쪽으로 보수적으로 잡혀요.', 1, 50, 1), N('adopt.kSit', '상황별 사전 강도', '클수록 상황별 채택률이 칸 전체 값 쪽으로 보수적으로 잡혀요.', 1, 50, 1), N('adopt.minEvents', '채택률 최소 기록', '이 수 이상 쌓이면 습관 계수 대신 채택률 계수를 써요.', 1, 100, 1),
      N('group.triggerWeight', '호출 PL 가중', '호출을 부른 PL의 호감도에 주는 가중(다른 PL 한 명은 1).', 1, 4, 0.25), N('group.minBlend', '최소 혼합 비율', '나머지 PL을 합칠 때 가장 낮은 호감도를 섞는 비율(0=평균만).', 0, 1, 0.05), B('group.misery', '불만 상한', '누구든 크게 싫어하면 합산 가점을 막아요.'), N('group.miseryAt', '불만 기준', '이 호감도 이하로 싫어하는 PL이 있으면 불만으로 봐요.', -100, 0, 5),
      B('group.fair', '순차 공정성', '지금까지 선택지가 덜 맞았던 PL의 가중을 올려요(세션 안에서만).'), N('group.fairMax', '공정성 가중 상한', '공정성 보정으로 올라갈 수 있는 가중의 최대 배수.', 1, 3, 0.1), N('group.fairEta', '공정성 민감도', '평균보다 덜 맞은 점수 1점당 가중 증가량.', 0, 0.05, 0.005),
      N('affinity.breadth', '특징 개수 가중', '성향에 맞는 특징이 여러 개일 때 호감도에 더하는 비율.', 0, 0.5, 0.05), N('affinity.negScale', '불호 약화 배율', '낮은 호감도(음수)를 약하게 반영하는 배율(1=그대로).', 0, 1, 0.05), N('affinity.knownConf', '알려진 성향 기준', '이 확실도 이상이어야 호감도를 적합도에 반영해요.', 0, 1, 0.05),
      N('habit.power', 'GM 습관 영향력', 'GM이 자주 고른 칸에 주는 가점 폭(0.1=±10%).', 0, 0.5, 0.05), N('habit.minCases', 'GM 습관 최소 사례', '이 상황 유형의 채택 사례가 이 수 이상일 때만 습관을 반영해요.', 1, 30, 1),
      B('party.enabled', '파티 성향 반영', '주도형 파티에는 GM이 덜 나서고, 호응형에는 더 나서요.'), N('party.threshold', '파티 성향 기준', '주도↔호응 평균이 이 값 이상이면 주도형/호응형으로 봐요.', 0, 100, 5), N('party.leadStallMul', '주도형 멈춤 배수', '주도형 파티에서 멈춤 기준 시간을 늘리는 배수.', 0.5, 4, 0.1), N('party.followStallMul', '호응형 멈춤 배수', '호응형 파티에서 멈춤 기준 시간을 줄이는 배수.', 0.2, 2, 0.1),
      B('prefetch.enabled', '미리 만들기 사용', '미리 만들기 기능 자체의 켜고 끄기.'), N('prefetch.minGapMs', '미리 만들기 최소 간격(ms)', '', 0, 10000, 100), N('prefetch.maxPerMin', '분당 최대 미리 만들기', '', 1, 30, 1), N('prefetch.skipShort', '짧은 말 무시(글자)', '이 글자 수 이하의 짧은 반응은 미리 만들지 않아요.', 0, 20, 1),
      B('voicefix.enabled', '음성 교정 사용', '음성 교정 기능 자체의 켜고 끄기.'), N('voicefix.minConf', '교정 최소 확신', '이 확신 이상일 때만 고쳐요(0~1).', 0.5, 1, 0.05), N('voicefix.maxDist', '교정 최대 변경 비율', '원문과 너무 달라지면 교정하지 않아요(0~1).', 0.05, 0.8, 0.05),
    ] },
  ];
}
module.exports = { groups };
