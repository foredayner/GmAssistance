// 디스코드 음성 → 글 → GM 보조 서버. 음성 채널에 들어가 사람별 음성을 받아 말이 끊기면 한 덩어리씩 인식한다.
// 디스코드 음성 수신은 공식 문서화된 기능이 아니라(라이브러리도 안정 보장 안 함) 디스코드 쪽 변경으로 깨질 수 있어요.
'use strict';
const fs = require('fs');
const path = require('path');
const { Pipeline } = require('./pipeline');
const { buildPrompt, buildFreePrompt } = require('./text');

function loadConfig() {
  const file = process.env.VOICE_CONFIG || path.join(__dirname, 'config.json');
  if (!fs.existsSync(file)) { console.error('config.json 이 없어요. config.sample.json 을 복사해서 config.json 으로 만들고 고쳐 주세요.'); process.exit(1); }
  const cfg = JSON.parse(fs.readFileSync(file, 'utf8'));
  cfg.server = (process.env.GM_SERVER || cfg.server || 'http://localhost:3000').replace(/\/$/, '');
  return cfg;
}
const ts = () => new Date().toTimeString().slice(0, 8);
const log = (m) => console.log(`[${ts()}] ${m}`);

async function main() {
  const cfg = loadConfig();
  const token = process.env.DISCORD_TOKEN || cfg.token;
  if (!token) { console.error('DISCORD_TOKEN 이 없어요. local-env.bat 에 set DISCORD_TOKEN=... 을 넣어 주세요.'); process.exit(1); }
  const { Client, GatewayIntentBits, REST, Routes, SlashCommandBuilder, MessageFlags } = require('discord.js');
  const V = require('@discordjs/voice');
  const prism = require('prism-media');
  await require('libsodium-wrappers').ready.catch(() => {}); // 암호화 모듈 준비 (없어도 라이브러리가 다른 걸 찾는다)

  // 서버 상태(시나리오 이름들)를 주기적으로 읽어 Whisper 힌트 문장을 만든다
  let prompt = '';
  const refreshPrompt = async () => {
    try {
      const m = (await (await fetch(cfg.server + '/api/mode')).json()).mode;
      if (m === 'free') prompt = buildFreePrompt(await (await fetch(cfg.server + '/api/free/state')).json(), cfg); // 자유 모드: 시나리오 이름을 쓰지 않는다
      else if (m === 'log') prompt = '';
      else prompt = buildPrompt(await (await fetch(cfg.server + '/api/state')).json(), cfg);
    } catch (e) { /* 서버가 아직 안 떴을 수 있다 */ }
  };
  refreshPrompt(); setInterval(refreshPrompt, (cfg.promptRefreshSec || 60) * 1000).unref();

  const pipe = new Pipeline({
    cfg, log, getPrompt: () => prompt,
    post: async ({ who, text }) => {
      const res = await fetch(cfg.server + '/api/message', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ speaker: who.role, name: who.name, text, voice: true }) });
      if (res.status === 409) return; // 로그 재생 중에는 입력을 받지 않는다
      if (!res.ok) throw new Error('서버 ' + res.status);
    },
  });

  const client = new Client({ intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates] });
  let conn = null, paused = false, joinedChannel = '';
  const active = new Set();

  const whoIs = (userId) => {
    const u = (cfg.users || {})[userId];
    if (u) return { name: u.name, role: u.role === 'GM' ? 'GM' : 'PL' };
    const m = client.users.cache.get(userId);
    return { name: (m && (m.displayName || m.username)) || userId, role: cfg.defaultRole === 'GM' ? 'GM' : 'PL' };
  };

  function listen(userId) {
    if (paused || active.has(userId) || userId === client.user.id) return;
    const u = client.users.cache.get(userId); if (u && u.bot) return;
    active.add(userId);
    const opus = conn.receiver.subscribe(userId, { end: { behavior: V.EndBehaviorType.AfterSilence, duration: cfg.silenceMs || 1200 } });
    const dec = new prism.opus.Decoder({ rate: 48000, channels: 2, frameSize: 960 });
    const chunks = []; let bytes = 0;
    const cap = 48000 * 4 * (cfg.maxSec || 25); // 한 덩어리 최대 길이: 넘으면 중간에 끊어 먼저 보낸다
    const flush = () => { if (!chunks.length) return; const buf = Buffer.concat(chunks); chunks.length = 0; bytes = 0; pipe.submit(buf, whoIs(userId)); };
    dec.on('data', (c) => { chunks.push(c); bytes += c.length; if (bytes >= cap) flush(); });
    dec.on('end', () => { flush(); active.delete(userId); });
    const fail = (e) => { log(`수신 오류(${userId}): ${e.message}`); active.delete(userId); };
    opus.on('error', fail); dec.on('error', fail);
    opus.pipe(dec);
  }

  async function join(channel) {
    if (conn) { try { conn.destroy(); } catch (e) { /* 이미 끊김 */ } conn = null; }
    conn = V.joinVoiceChannel({ channelId: channel.id, guildId: channel.guild.id, adapterCreator: channel.guild.voiceAdapterCreator, selfDeaf: false, selfMute: true });
    await V.entersState(conn, V.VoiceConnectionStatus.Ready, 20000);
    conn.receiver.speaking.on('start', listen);
    conn.on(V.VoiceConnectionStatus.Disconnected, async () => { // 잠깐 끊긴 경우 다시 붙기를 기다린다
      try { await Promise.race([V.entersState(conn, V.VoiceConnectionStatus.Signalling, 5000), V.entersState(conn, V.VoiceConnectionStatus.Connecting, 5000)]); }
      catch (e) { try { conn.destroy(); } catch (e2) { /* 끝 */ } conn = null; log('음성 채널 연결이 끊겼어요. /gm-join 으로 다시 불러 주세요.'); }
    });
    joinedChannel = channel.name; log(`음성 채널 입장: ${channel.name}`);
  }

  const commands = [
    new SlashCommandBuilder().setName('gm-join').setDescription('내가 있는 음성 채널의 대화를 글로 옮겨 GM 보조에 보냅니다'),
    new SlashCommandBuilder().setName('gm-leave').setDescription('음성 채널에서 나갑니다'),
    new SlashCommandBuilder().setName('gm-pause').setDescription('받아쓰기를 잠깐 멈춥니다'),
    new SlashCommandBuilder().setName('gm-resume').setDescription('받아쓰기를 다시 시작합니다'),
    new SlashCommandBuilder().setName('gm-status').setDescription('받아쓰기 상태를 봅니다'),
  ];

  client.on('interactionCreate', async (i) => {
    if (!i.isChatInputCommand()) return;
    try {
      if (i.commandName === 'gm-join') {
        const ch = i.member && i.member.voice && i.member.voice.channel;
        if (!ch) return void (await i.reply({ content: '먼저 음성 채널에 들어가 주세요.', flags: MessageFlags.Ephemeral }));
        await i.deferReply(); await join(ch);
        return void (await i.editReply(`🎙 「${ch.name}」의 대화를 글로 옮겨 GM 보조 도구에 보냅니다. 음성은 저장하지 않고 글자만 전달해요. 멈추려면 /gm-leave`));
      }
      if (i.commandName === 'gm-leave') { if (conn) { conn.destroy(); conn = null; } return void (await i.reply('나갔어요.')); }
      if (i.commandName === 'gm-pause') { paused = true; return void (await i.reply('⏸ 받아쓰기를 멈췄어요. /gm-resume 으로 다시 시작해요.')); }
      if (i.commandName === 'gm-resume') { paused = false; return void (await i.reply('▶ 다시 받아씁니다.')); }
      if (i.commandName === 'gm-status') {
        const s = pipe.stats;
        return void (await i.reply(`${conn ? '🎙 ' + joinedChannel : '채널에 없음'}${paused ? ' (멈춤)' : ''} · 말 ${s.segments}덩이 / 전달 ${s.sent} / 버림 ${s.dropped} / 실패 ${s.failed} · 엔진 ${JSON.stringify(s.engines)}`));
      }
    } catch (e) { log('명령 오류: ' + e.message); try { (i.deferred || i.replied) ? await i.editReply('오류: ' + e.message) : await i.reply({ content: '오류: ' + e.message, flags: MessageFlags.Ephemeral }); } catch (e2) { /* 응답 불가 */ } }
  });

  client.once('clientReady', async () => {
    log(`로그인: ${client.user.tag}`);
    if (cfg.guildId) {
      try { await new REST().setToken(token).put(Routes.applicationGuildCommands(client.user.id, cfg.guildId), { body: commands.map((c) => c.toJSON()) }); log('슬래시 명령 등록 완료 (/gm-join 등)'); }
      catch (e) { log('슬래시 명령 등록 실패: ' + e.message + ' (guildId 와 봇 초대 권한을 확인하세요)'); }
    } else log('config.json 의 guildId 가 비어 있어 슬래시 명령을 등록하지 못했어요.');
    if (cfg.voiceChannelId) { try { const ch = await client.channels.fetch(cfg.voiceChannelId); await join(ch); } catch (e) { log('자동 입장 실패: ' + e.message); } }
  });
  client.on('error', (e) => log('디스코드 오류: ' + e.message));
  await client.login(token);
}

if (require.main === module) main().catch((e) => { console.error(e); process.exit(1); });
