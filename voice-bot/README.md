# 디스코드 음성 봇 (음성 → 글 → GM 보조)

디스코드 음성 채널에서 사람들이 말하는 내용을 사람별로 받아 글로 바꿔 GM 보조 서버에 보냅니다. 서버에는 "이름: 문장"이 손으로 입력한 것과 똑같이 들어가서 선택지·성향 분석이 그대로 동작해요. **음성 파일은 저장하지 않고, 글자만 전달해요.** 참가자에게 받아쓰기 중이라고 미리 알려 주세요(`/gm-join` 응답에도 안내가 나와요).

> 디스코드는 봇의 음성 수신을 공식 지원하지 않습니다(라이브러리 문서에도 "안정적인 지원은 보장되지 않는다"고 적혀 있어요). 디스코드 쪽 변경으로 깨질 수 있어요.

## 1. 디스코드 봇 만들기 (한 번만)
1. https://discord.com/developers/applications → New Application → 왼쪽 **Bot** 탭 → **Reset Token**으로 토큰 복사(남에게 보이지 마세요).
2. 특권 인텐트(Privileged Gateway Intents)는 **하나도 켤 필요 없어요.**
3. **OAuth2 → URL Generator**: Scopes에 `bot`, `applications.commands` 체크 → Bot Permissions에 **Connect**, **View Channels** 체크 → 만들어진 주소로 서버에 초대(서버 관리 권한 필요).
4. 디스코드 설정 > 고급 > **개발자 모드**를 켜면 서버·채널·사용자를 우클릭해 **ID 복사**를 할 수 있어요.

## 2. 설정
- `local-env.bat` 에 한 줄 추가: `set DISCORD_TOKEN=봇토큰` (샘플 파일 참고)
- `voice-bot/config.sample.json` 을 `config.json` 으로 복사(`start-voice.bat`이 처음 실행 때 만들어 줘요)해서 고칩니다.
  - `guildId`: 서버 ID. `voiceChannelId`: 채우면 봇이 켜질 때 자동 입장(비우면 `/gm-join`).
  - `users`: 디스코드 사용자 ID → `{ "name": "게임 안 이름", "role": "GM 또는 PL" }`. 목록에 없는 사람은 디스코드 표시 이름과 `defaultRole`로 보내요. GM 보조의 화자 이름과 맞춰 두세요.
  - `server`: GM 보조 서버 주소(기본 `http://localhost:3000`).

## 3. 음성인식 엔진
### A. 로컬 whisper.cpp (무료, GPU 권장 — RTX 2060이면 충분해요)
1. whisper.cpp 릴리스 페이지(https://github.com/ggml-org/whisper.cpp/releases)에서 **CUDA(cuBLAS) Windows 빌드**를 받아 `C:\whisper` 같은 곳에 풀어요. 이름은 버전에 따라 `whisper-server.exe`(또는 `server.exe`)예요.
2. 모델 받기: Hugging Face `ggerganov/whisper.cpp` 에서 `ggml-large-v3-q5_0.bin`(품질↑, VRAM 2GB대) 또는 `ggml-medium-q5_0.bin`(더 가벼움)을 같은 폴더에.
3. `local-env.bat` 에 추가:
   ```
   set WHISPER_SERVER_EXE=C:\whisper\whisper-server.exe
   set WHISPER_MODEL=C:\whisper\ggml-large-v3-q5_0.bin
   ```
   `start-voice.bat` 이 서버를 같이 켜 줘요(`-l ko`, 포트 8080). 직접 켜려면 `whisper-server.exe -m 모델.bin -l ko --port 8080`.
   느리면 모델을 `medium`으로 낮추세요.

### B. OpenAI API (설치 쉬움, 말한 시간만큼 과금)
`local-env.bat` 에 `set OPENAI_API_KEY=...` 를 넣고 `config.json` 의 `stt.engines` 를 `["openai"]` 로 바꿔요. 로컬이 안 될 때만 넘기려면 `["whisper-cpp", "openai"]`.

## 4. 실행
`start-voice.bat` 실행 → 디스코드에서 음성 채널에 들어간 뒤 `/gm-join`.
- `/gm-leave` 나가기 · `/gm-pause` / `/gm-resume` 잠깐 멈춤·재개 · `/gm-status` 처리 현황(덩이 수, 버림, 실패, 엔진별 횟수)
- 서버가 시나리오의 인물·장소 이름을 Whisper에 힌트로 넘겨서 고유명사를 더 잘 맞춰요(1분마다 갱신).

## 동작 방식과 튜닝 (`config.json`)
- 말이 `silenceMs`(기본 1.2초) 동안 끊기면 한 덩이로 보내고, `maxSec`(25초)를 넘으면 중간에서 나눠요.
- `minSec`(0.6초) 미만이거나 `minRms`(250) 미만으로 조용한 소리는 버려요. 잡음이 글로 나오면 `minRms`를 올리세요.
- 인식은 `concurrency`(2)개까지 동시에 하고, 결과는 **말이 끝난 순서대로** 서버에 넣어요(`orderWaitSec` 안에 안 끝난 건 건너뜀).
- Whisper가 조용한 소리에서 지어내는 문장("시청해 주셔서 감사합니다" 등)과 같은 낱말 반복은 걸러요. `dropPhrases` 에 더 추가할 수 있어요.
- 로그 재생 중에는 서버가 입력을 거절하므로 그동안 받아쓴 말은 버려져요.

## 시험
`node test.js` — 디스코드 없이 가짜 whisper·가짜 서버로 분할, 환각 걸러내기, 순서 유지, 엔진 전환을 확인해요. 실제 음성 수신과 인식 품질은 직접 확인이 필요해요.
