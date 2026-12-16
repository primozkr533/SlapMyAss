import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { Socket } from 'socket.io-client';
import {
  CHARACTERS,
  categoryFor,
  voiceBucketFor,
  type AttemptRecord,
  type CharacterId,
  type ImpactBroadcast,
  type RoomPublic,
  type AttemptRejected,
} from '@sma/shared';
import { connect, emitAck } from '../lib/socket';
import { ClockSync } from '../lib/clock';
import { detectLanguage, makeT, type T } from '../lib/i18n';
import { detectQuality } from '../lib/quality';
import { AudioEngine } from '../audio/engine';
import type { CharacterStage } from '../characters/CharacterStage';
import { reactionTierFor, type ReactionTier } from '../characters/machine';
import { Logo } from '../ui/Logo';
import { Avatar } from '../ui/Avatar';
import { CountUp, LobbyNameplates, Leaderboard, ModeBadge, PlayerRow, Qr } from './components';

type StageLike = CharacterStage;
type Conn = 'connecting' | 'online' | 'offline';

const THEME = { luna: 'tropical', valentina: 'nightlife', kira: 'fitness' } as const;

export function TvApp({ demo = false }: { demo?: boolean }) {
  const mount = useRef<HTMLDivElement>(null);
  const stageRef = useRef<StageLike | null>(null);
  const audio = useMemo(() => new AudioEngine(), []);
  const socketRef = useRef<Socket | null>(null);
  const clockRef = useRef<ClockSync | null>(null);
  const [room, setRoom] = useState<RoomPublic | null>(null);
  const [conn, setConn] = useState<Conn>('connecting');
  const [loaded, setLoaded] = useState(0);
  const [audioOn, setAudioOn] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const quality = useMemo(detectQuality, []);
  const lang = room?.settings.language ?? detectLanguage();
  const t = useMemo(() => makeT(lang), [lang]);
  const tRef = useRef(t);
  tRef.current = t;
  const roomRef = useRef<RoomPublic | null>(null);
  roomRef.current = room;

  // ------------------------------------------------------------------ Stage
  useEffect(() => {
    let disposed = false;
    const el = mount.current!;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    (async () => {
      const { CharacterStage } = await import('../characters/CharacterStage');
      const stage = new CharacterStage(el, quality);
      stage.reducedMotion = reduced;
      stage.onAssetFallback = (id, pose, shown) => console.warn(`[stage] ${id}/${pose} unavailable, showing ${shown}`);
      if (disposed) return stage.dispose();
      stageRef.current = stage;
      (window as unknown as { __stage?: StageLike }).__stage = stage;
      const r0 = roomRef.current;
      if (r0) stage.setSelected(r0.characterId);
      await stage.load((d, n) => !disposed && setLoaded(d / n));
      if (disposed) return;
      setLoaded(1);
      const r = roomRef.current;
      if (r) {
        stage.setSelected(r.characterId);
        if (!r.game) stage.setLobbyFocus(r.previewCharacterId, false);
        else stage.setView(r.game.phase === 'finished' ? 'victory' : r.game.phase === 'roundSummary' ? 'summary' : 'gameplay', { instant: true });
      }
      stage.start();
      document.body.dataset.ready = '1';
    })().catch((e: unknown) => {
      console.error(e);
      setError(String(e));
    });
    return () => {
      disposed = true;
      stageRef.current?.dispose();
      stageRef.current = null;
    };
  }, [quality]);

  // ------------------------------------------------------------------ Socket
  useEffect(() => {
    const socket = connect();
    socketRef.current = socket;
    const clock = new ClockSync(socket);
    clockRef.current = clock;
    const create = async () => {
      setConn('online');
      const savedCode = sessionStorage.getItem('sma.tv.code');
      const savedToken = sessionStorage.getItem('sma.tv.token');
      const r = await emitAck<{ code: string; tvToken: string; room: RoomPublic }>(socket, 'tv:create', {
        ...(savedCode && savedToken && !demo ? { code: savedCode, tvToken: savedToken } : {}),
        language: detectLanguage(),
        demo,
        origin: location.origin,
      });
      if (!r.ok) {
        setError(r.error);
        return;
      }
      if (!demo) {
        sessionStorage.setItem('sma.tv.code', r.code);
        sessionStorage.setItem('sma.tv.token', r.tvToken);
      }
      setRoom(r.room);
      clock.start();
    };
    socket.on('connect', () => void create());
    socket.on('disconnect', () => setConn('offline'));
    socket.on('room:state', (s: RoomPublic) => setRoom(s));
    socket.on('room:closed', () => {
      sessionStorage.removeItem('sma.tv.code');
      sessionStorage.removeItem('sma.tv.token');
      setRoom((r) => (r ? { ...r, sessionEnded: true } : r));
    });
    socket.on('turn:impact', (p: ImpactBroadcast & { peakAt?: number }) => {
      const received = performance.now();
      const stage = stageRef.current;
      stage?.impact(p.intensity);
      audio.play('slap', p.intensity);
      void stage?.nextFrame().then((now) => {
        void emitAck(socket, 'latency', { kind: 'tvRender', ms: now - received });
        if (p.peakAt && clock.synced) void emitAck(socket, 'latency', { kind: 'peakToTvRender', ms: clock.serverNow() - (performance.now() - now) - p.peakAt });
      });
    });
    socket.on('turn:rejected', (p: AttemptRejected) => {
      if (!p.retry) return;
      setToast(tRef.current('phone.tryAgain', { reason: tRef.current(`reject.${p.reason}`) }));
      audio.play('buzz');
    });
    socket.on('tv:preview', (p: { characterId: CharacterId; kind: 'select' | 'voice' | 'reaction'; score?: number }) => {
      const stage = stageRef.current;
      stage?.preview(p.characterId, p.kind, p.score);
      audio.setTheme(THEME[p.characterId]);
      if (p.kind === 'reaction') {
        audio.play('slap', (p.score ?? 600) / 999);
        void audio.voice(p.characterId, voiceBucketFor(categoryFor(p.score ?? 600).id));
      } else {
        if (p.kind === 'select') audio.play('select');
        void audio.voice(p.characterId, p.kind === 'voice' ? 'tease' : 'select');
      }
      audio.preloadVoices(p.characterId);
    });
    socket.on('sfx', (p: { kind: 'join' | 'approve' | 'start' }) => audio.play(p.kind === 'join' ? 'pop' : p.kind === 'approve' ? 'chime' : 'whoosh'));
    return () => {
      clock.stop();
      socket.close();
    };
  }, [audio, demo]);

  // ------------------------------------------------------------------ Audio unlock
  const unlock = useCallback(async () => {
    const ok = await audio.unlock();
    setAudioOn(ok);
    if (ok && roomRef.current) {
      audio.setTheme(THEME[roomRef.current.characterId]);
      audio.preloadVoices(roomRef.current.characterId);
      void audio.voice(roomRef.current.characterId, 'intro');
    }
  }, [audio]);
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!audio.unlocked && (e.key === 'Enter' || e.key === ' ' || e.key === 'Accept' || e.keyCode === 13)) void unlock();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', unlock, { once: true });
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', unlock);
    };
  }, [audio, unlock]);
  useEffect(() => {
    if (!room) return;
    audio.language = room.settings.language;
    audio.setSettings(room.settings.audio);
  }, [audio, room?.settings.audio, room?.settings.language]); // eslint-disable-line react-hooks/exhaustive-deps

  // ------------------------------------------------------------------ Game -> stage/audio
  const prev = useRef<RoomPublic | null>(null);
  const [reveal, setReveal] = useState<AttemptRecord | null>(null);
  useEffect(() => {
    if (!room) return;
    const p = prev.current;
    prev.current = room;
    const stage = stageRef.current;
    const g = room.game;
    const pg = p?.game ?? null;
    if (!p || p.characterId !== room.characterId) {
      stage?.setSelected(room.characterId);
      audio.setTheme(THEME[room.characterId]);
    }
    if (!g) {
      if (pg || !p) stage?.setView('lobby');
      // Focus follows the host's choice; the animated sequence is driven by the tv:preview event.
      stage?.setLobbyFocus(room.previewCharacterId, false);
      audio.setIntensity(0.3);
      setReveal(null);
      return;
    }
    if (g.phase === 'finished') {
      if (pg?.phase !== 'finished') {
        stage?.setView('victory');
        stage?.celebrate(CHARACTERS[room.characterId].palette.primary);
        audio.play('fanfare');
        audio.play('cheer', 1);
        setTimeout(() => void audio.voice(room.characterId, 'victory'), 900);
      }
      return;
    }
    if (g.phase === 'roundSummary') {
      if (pg?.phase !== 'roundSummary') {
        stage?.setView('summary');
        const elim = g.events.find((e) => e.kind === 'eliminated' && e.round === g.round && e.at > (pg?.events.at(-1)?.at ?? 0));
        if (elim) setTimeout(() => void audio.voice(room.characterId, 'elimination'), 700);
      }
      return;
    }
    if (pg?.phase !== 'playing' || !pg) {
      stage?.setView('gameplay');
      audio.setIntensity(0.7);
    }
    const turn = g.turn;
    const pt = pg?.turn;
    if (!turn) return;
    if (turn.stage !== pt?.stage || turn.attemptId !== pt?.attemptId) {
      if (turn.stage === 'announce') {
        stage?.setView('gameplay');
        stage?.settle();
        audio.play('whoosh');
        if (Math.random() < 0.5) setTimeout(() => void audio.voice(room.characterId, Math.random() < 0.5 ? 'ready' : 'tease'), 400);
      } else if (turn.stage === 'go') audio.play('go');
      else if (turn.stage === 'result' && turn.lastResult) {
        const r = turn.lastResult;
        if (r.score === null) {
          setReveal(r);
          audio.play('aww');
        } else {
          // Authoritative score: the character reacts now (no download, all poses are decoded),
          // the voice follows the pose change and the score counts up beside her.
          const tier = stage?.react(r.score, r.attemptId) ?? reactionTierFor(r.score);
          reactionAudio(audio, tier, r.score);
          const id = room.characterId;
          setTimeout(() => void audio.voice(id, voiceBucketFor(categoryFor(r.score!).id)), tier === 'soft' ? 220 : 320);
          setTimeout(() => setReveal(r), 160);
        }
      }
    }
  }, [room, audio]);

  const onRevealDone = useCallback(
    (r: AttemptRecord) => {
      const room = roomRef.current;
      if (!room || r.score === null) return;
      audio.play('ding');
      if (r.score >= 950) audio.play(r.score >= 999 ? 'sting' : 'fanfare');
      else if (r.score >= 600) audio.play('cheer', r.score / 999);
    },
    [audio],
  );

  useEffect(() => {
    if (!toast) return;
    const id = setTimeout(() => setToast(null), 2200);
    return () => clearTimeout(id);
  }, [toast]);

  const serverOffset = room ? room.serverTime - Date.now() : 0;
  return (
    <div className="tv-root relative h-full w-full overflow-hidden bg-ink" data-testid="tv">
      <div ref={mount} className="absolute inset-0" />
      {loaded < 1 && <Loading t={t} progress={loaded} />}
      {room && loaded >= 1 && !room.game && !room.sessionEnded && <LobbyNameplates room={room} t={t} />}
      {error && <ErrorPanel t={t} error={error} />}
      {room && loaded >= 1 && (
        <div className="tv-safe">
          {room.sessionEnded ? (
            <Ended t={t} />
          ) : !room.game ? (
            <Lobby room={room} t={t} demo={demo} />
          ) : room.game.phase === 'finished' ? (
            <Finished room={room} t={t} />
          ) : room.game.phase === 'roundSummary' ? (
            <RoundSummary room={room} t={t} />
          ) : (
            <Hud room={room} t={t} reveal={reveal} onRevealDone={onRevealDone} serverOffset={serverOffset} audio={audio} />
          )}
          <StatusBar conn={conn} room={room} t={t} />
        </div>
      )}
      {toast && (
        <div className="pop-in absolute left-1/2 top-[14%] -translate-x-1/2 rounded-full bg-hot px-[1.4em] py-[0.5em] text-[1.6em] font-bold shadow-xl">{toast}</div>
      )}
      {!audioOn && loaded >= 1 && (
        <button
          onClick={unlock}
          className={`glass pulse-soft absolute rounded-full px-[1.4em] py-[0.5em] text-[1.25em] font-semibold ${room && !room.game ? 'bottom-[4.5vh] left-[4vw]' : 'bottom-[8vh] right-[4vw]'}`}
          data-testid="enable-sound"
        >
          🔊 {t('tv.enableSound')}
        </button>
      )}
    </div>
  );
}

function Loading({ t, progress }: { t: T; progress: number }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-[2em] bg-ink">
      <Logo size="9em" />
      <div className="h-[0.5em] w-[24em] overflow-hidden rounded-full bg-white/10">
        <div className="h-full bg-hot transition-all duration-300" style={{ width: `${Math.max(6, progress * 100)}%` }} />
      </div>
      <div className="text-[1.3em] text-white/60">{t('tv.connecting')}</div>
    </div>
  );
}

function ErrorPanel({ t, error }: { t: T; error: string }) {
  return (
    <div className="absolute inset-x-0 top-[40%] mx-auto w-fit rounded-xl bg-hot/90 px-[2em] py-[1em] text-[1.5em] font-semibold">
      {error === 'room_full' || error === 'rate_limited' ? 'Server busy — please try again in a minute.' : `${t('tv.offline')} (${error})`}
    </div>
  );
}

function StatusBar({ conn, room, t }: { conn: Conn; room: RoomPublic; t: T }) {
  return (
    <div className="absolute bottom-0 right-0 flex items-center gap-[0.8em] text-[1em] text-white/60">
      {room.locked && <span>🔒 {t('tv.locked')}</span>}
      <span className="flex items-center gap-[0.4em]">
        <span className={`inline-block h-[0.6em] w-[0.6em] rounded-full ${conn === 'online' ? 'bg-mint' : 'pulse-soft bg-hot'}`} />
        {conn === 'online' ? t('tv.connected') : t('tv.offline')}
      </span>
    </div>
  );
}

// ------------------------------------------------------------------------------------ Lobby

function Lobby({ room, t, demo }: { room: RoomPublic; t: T; demo: boolean }) {
  const joinUrl = room.joinUrl;
  const players = room.players;
  return (
    <div className="absolute inset-0">
      {/* Left rail: brand + join card. Narrow so the characters own the centre of the screen. */}
      <div className="absolute left-0 top-0 flex w-[22%] flex-col gap-[1.3em]">
        <Logo size="5.4em" />
        <div className="glass flex flex-col items-center gap-[0.7em] rounded-[1em] p-[1.1em]">
          <div className="font-display text-[1.5em] text-mint">{t('tv.scanToPlay')}</div>
          <Qr url={joinUrl} size="14em" />
          <div className="text-center text-[1em] text-white/70">
            {t('tv.orVisit')} <span className="font-semibold text-white">{joinUrl.replace(/^https?:\/\//, '').replace(/\/j\/.*$/, '')}</span>
          </div>
          <div className="text-[0.95em] uppercase tracking-widest text-white/60">{t('tv.code')}</div>
          <div className="font-display text-[3.3em] leading-none tracking-[0.12em] text-gold glow-gold" data-testid="room-code">
            {room.code}
          </div>
        </div>
      </div>
      {/* Right rail: players + mode. */}
      <div className="absolute right-0 top-0 flex w-[21%] flex-col gap-[0.7em]">
        <div className="flex items-baseline justify-between">
          <div className="font-display text-[1.9em]">{t('tv.players')}</div>
          <div className="font-display text-[1.5em] text-white/60">{players.filter((p) => p.status === 'active').length}/10</div>
        </div>
        {players.length === 0 ? (
          <div className="glass rounded-[0.8em] p-[1.1em] text-[1.15em] text-white/70">
            <div className="pulse-soft">{t('tv.waitingForPlayers')}</div>
            <div className="mt-[0.4em] text-[0.9em] text-gold">👑 {t('tv.firstIsHost')}</div>
          </div>
        ) : (
          <div className="flex flex-col gap-[0.4em]" data-testid="player-list">
            {players.map((p) => (
              <PlayerRow key={p.id} p={p} t={t} hostId={room.hostId} />
            ))}
          </div>
        )}
        <div className="mt-[0.4em]">
          <ModeBadge room={room} t={t} stacked />
        </div>
        {demo && <div className="font-display text-[1.3em] text-mint">{t('tv.demo')}</div>}
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------ Gameplay HUD

function useServerNow(offset: number) {
  const [now, setNow] = useState(() => Date.now() + offset);
  useEffect(() => {
    const id = setInterval(() => setNow(Date.now() + offset), 100);
    return () => clearInterval(id);
  }, [offset]);
  return now;
}

function Hud({
  room,
  t,
  reveal,
  onRevealDone,
  serverOffset,
  audio,
}: {
  room: RoomPublic;
  t: T;
  reveal: AttemptRecord | null;
  onRevealDone: (r: AttemptRecord) => void;
  serverOffset: number;
  audio: AudioEngine;
}) {
  const g = room.game!;
  const turn = g.turn;
  const now = useServerNow(serverOffset);
  const player = room.players.find((p) => p.id === turn?.playerId);
  const entry = g.leaderboard.find((e) => e.playerId === turn?.playerId);
  const next = g.queue
    .slice(0, 3)
    .map((id) => room.players.find((p) => p.id === id))
    .filter(Boolean);
  const countdown = turn && turn.stage === 'countdown' ? Math.max(1, Math.ceil((turn.goAt - now) / 1000)) : null;
  const lastTick = useRef<number | null>(null);
  useEffect(() => {
    if (countdown !== null && countdown !== lastTick.current) audio.play('tick');
    lastTick.current = countdown;
  }, [countdown, audio]);
  const goLeft = turn && turn.stage === 'go' ? Math.max(0, turn.deadline - now) : 0;
  const goTotal = turn ? turn.deadline - turn.goAt : 1;
  const ch = turn?.challenge ?? g.roundChallenge;
  const showReveal = turn?.stage === 'result' && reveal && reveal.attemptId === turn.lastResult?.attemptId;
  return (
    <div className="absolute inset-0">
      {/* Top-left: mode, round, attempt */}
      <div className="absolute left-0 top-0 flex flex-col gap-[0.5em]">
        <div className="flex items-center gap-[0.8em]">
          <Logo size="2.6em" glow={false} />
          <div className="glass rounded-[0.6em] px-[0.9em] py-[0.35em]">
            <div className="font-display text-[1.4em] text-gold">{t(`mode.${g.mode}`)}</div>
            <div className="text-[1em] text-white/70">
              {g.mode === 'classic'
                ? `${t('tv.attempt')} ${turn?.attemptNumber ?? 1}/${room.settings.attempts}`
                : `${t('tv.round')} ${g.round}${g.totalRounds ? `/${g.totalRounds}` : ''}`}
              {turn?.tieBreak ? ` · ${t('tv.tieBreak')}` : ''}
            </div>
          </div>
        </div>
        {ch && (
          <div className="glass slide-up max-w-[24em] rounded-[0.6em] px-[0.9em] py-[0.5em]" data-testid="challenge">
            <div className="font-display text-[1.5em] text-mint">
              {t(`challenge.${ch.id}`, { target: ch.target ?? '???', low: ch.low ?? 0, high: ch.high ?? 999 })}
            </div>
            {ch.multiplier > 1 && <div className="text-[1em] text-gold">×{ch.multiplier}</div>}
          </div>
        )}
      </div>
      {/* Top-right: leaderboard */}
      <div className="absolute right-0 top-0 w-[24%]">
        <div className="font-display mb-[0.4em] text-[1.4em] text-white/80">{t('phone.leaderboard')}</div>
        <Leaderboard room={room} t={t} compact highlight={turn?.playerId} />
        {room.record && (
          <div className="mt-[0.6em] text-[1em] text-white/60">
            🏆 {t('tv.record')}: <span className="font-bold text-gold">{room.record.score}</span> · {room.record.nickname}
          </div>
        )}
      </div>
      {/* Bottom-left: current player + up next */}
      {player && (
        <div className="absolute bottom-[2.2em] left-0 flex items-end gap-[1.2em]">
          <div className="glass flex items-center gap-[0.8em] rounded-[1em] px-[1em] py-[0.7em]" data-testid="current-player">
            <Avatar id={player.avatar} size="3.6em" ring="#ff2e63" />
            <div>
              <div className="font-display text-[2.6em] leading-none">{player.nickname}</div>
              <div className="text-[1.05em] text-white/70">
                {entry?.best !== null && entry?.best !== undefined ? `${t('tv.best')}: ${entry.best}` : ' '}
                {player.controller === 'touch' && ` · ${t('tv.touch')}`}
              </div>
            </div>
          </div>
          {next.length > 0 && (
            <div className="mb-[0.4em] text-[1.05em] text-white/60">
              <div className="uppercase tracking-wider">{t('tv.upNext')}</div>
              <div className="flex gap-[0.5em]">
                {next.map((p) => (
                  <span key={p!.id} className="flex items-center gap-[0.3em]">
                    <Avatar id={p!.avatar} size="1.5em" />
                    {p!.nickname}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      )}
      {/* Turn typography lives in the right-hand column, beside the character (she stands left of centre). */}
      <div className="pointer-events-none absolute bottom-0 left-[48%] right-0 top-0 flex items-center justify-center" data-testid="turn-overlay">
        {g.paused ? (
          <div className="font-display pop-in text-[7em] text-white/90">{t('tv.paused')}</div>
        ) : turn?.waitingForReconnectUntil ? (
          <div className="glass pop-in rounded-[1em] px-[2em] py-[1em] text-center">
            <div className="text-[2em] font-bold">{t('tv.reconnecting', { name: player?.nickname ?? '' })}</div>
            <div className="font-display text-[3em] text-gold">{Math.max(0, Math.ceil((turn.waitingForReconnectUntil - now) / 1000))}</div>
          </div>
        ) : turn?.stage === 'announce' ? (
          <div key={turn.attemptId} className="pop-in text-center">
            <div className="text-[2em] uppercase tracking-[0.3em] text-white/80">{t('tv.getReady')}</div>
            <div className="font-display text-stroke text-[8em] leading-none glow-hot">{player?.nickname}</div>
          </div>
        ) : countdown !== null ? (
          <div key={countdown} className="font-display pop-in text-stroke text-[16em] leading-none text-gold glow-gold">
            {countdown}
          </div>
        ) : turn?.stage === 'go' ? (
          <div className="flex flex-col items-center">
            <div className="font-display pop-in text-stroke text-[11em] leading-none text-hot glow-hot" data-testid="go">
              {t('tv.go')}
            </div>
          </div>
        ) : turn?.stage === 'resolving' ? (
          <div className="font-display pulse-soft text-[4em] text-white/80">…</div>
        ) : showReveal && reveal!.score === null ? (
          <ScoreReveal r={reveal!} t={t} onDone={onRevealDone} audio={audio} />
        ) : null}
      </div>
      {/* Scores sit beside the character (the reaction camera moves her left), never over her. */}
      {showReveal && reveal!.score !== null && (
        <div className="pointer-events-none absolute right-0 top-[27%] flex w-[46%] justify-center">
          <ScoreReveal r={reveal!} t={t} onDone={onRevealDone} audio={audio} />
        </div>
      )}
      {turn?.stage === 'go' && (
        <div className="absolute bottom-0 left-[30%] right-[30%] h-[0.7em] overflow-hidden rounded-full bg-white/10">
          <div className="h-full bg-gradient-to-r from-hot to-gold" style={{ width: `${(goLeft / goTotal) * 100}%`, transition: 'width 100ms linear' }} />
        </div>
      )}
    </div>
  );
}

/** Count-up duration per reaction tier: short for small scores, dramatic for legendary ones. */
const COUNT_MS: Record<ReactionTier, number> = { soft: 650, medium: 900, strong: 1150, legendary: 1500 };

export function ScoreReveal({ r, t, onDone, audio }: { r: AttemptRecord; t: T; onDone: (r: AttemptRecord) => void; audio: AudioEngine }) {
  const [done, setDone] = useState(false);
  const score = r.score;
  const tier = score === null ? 'soft' : reactionTierFor(score);
  const duration = score === null ? 0 : score >= 999 ? 1900 : COUNT_MS[tier];
  // Counter blips follow the ease-out of the number (denser early, slowing to the final value).
  useEffect(() => {
    if (score === null) return;
    const ids: ReturnType<typeof setTimeout>[] = [];
    const n = Math.round(6 + (duration / 1000) * 10);
    for (let k = 1; k <= n; k++) {
      const x = k / n;
      const at = duration * (1 - Math.cbrt(1 - x));
      ids.push(setTimeout(() => audio.play('count', x * (score / 999)), at));
    }
    return () => ids.forEach(clearTimeout);
  }, [score, duration, audio]);
  if (score === null) {
    return <div className="font-display pop-in text-stroke text-[7em] text-white/80">{r.outcome === 'skipped' ? t('tv.skipped') : t('tv.missed')}</div>;
  }
  const cat = categoryFor(score);
  const perfect = score === 999;
  const legendary = cat.id === 'legendary';
  const big = tier === 'strong' || legendary;
  return (
    <div className={`flex flex-col items-center ${big ? 'score-slam' : 'pop-in'}`} data-testid="score-reveal" data-tier={tier}>
      {perfect && <Trophy />}
      <div
        className="font-display text-stroke tabular-nums leading-none"
        style={{ fontSize: legendary ? '19em' : big ? '17em' : '15em', color: cat.color, textShadow: `0 0 0.12em ${cat.color}, 0 0 0.45em ${cat.color}88` }}
        data-testid="score"
      >
        <CountUp
          value={score}
          duration={duration}
          onDone={() => {
            setDone(true);
            onDone(r);
          }}
        />
      </div>
      {done && (
        <>
          {legendary ? (
            <LegendaryTitle text={perfect ? t('cat.perfect') : t('cat.legendary')} />
          ) : (
            <div className="font-display pop-in text-stroke text-[4.2em] leading-none" style={{ color: cat.color }}>
              {t(`cat.${cat.id}`)}
            </div>
          )}
          <div className="mt-[0.6em] flex flex-wrap justify-center gap-[0.8em]">
            {r.isRoomRecord && <span className="pop-in rounded-full bg-gold px-[1em] py-[0.2em] text-[1.5em] font-bold text-ink">{t('tv.newRecord')}</span>}
            {!r.isRoomRecord && r.isPersonalBest && <span className="pop-in rounded-full bg-mint px-[1em] py-[0.2em] text-[1.5em] font-bold text-ink">{t('tv.newPersonalBest')}</span>}
            {r.detail?.diff !== undefined && <span className="pop-in rounded-full bg-white/15 px-[1em] py-[0.2em] text-[1.5em] font-bold">{t('tv.diff', { n: r.detail.diff })}</span>}
            {r.detail?.points !== undefined && r.detail.points > 0 && <span className="pop-in rounded-full bg-hot px-[1em] py-[0.2em] text-[1.5em] font-bold">{t('tv.points', { n: r.detail.points })}</span>}
          </div>
        </>
      )}
    </div>
  );
}

/** Letter-by-letter gold title for legendary scores. */
function LegendaryTitle({ text }: { text: string }) {
  return (
    <div className="font-display text-stroke flex text-[5.2em] leading-none" data-testid="legendary-title" aria-label={text}>
      {[...text].map((ch, i) => (
        <span key={i} className="legend-letter shimmer" style={{ animationDelay: `${i * 45}ms, 0ms`, whiteSpace: 'pre' }}>
          {ch}
        </span>
      ))}
    </div>
  );
}

function Trophy() {
  return (
    <svg viewBox="0 0 100 100" className="trophy-drop mb-[-0.6em] h-[9em] w-[9em]" aria-hidden="true" data-testid="trophy">
      <defs>
        <linearGradient id="tg" x1="0" y1="0" x2="0" y2="1">
          <stop offset="0" stopColor="#fff3b0" />
          <stop offset=".5" stopColor="#ffd23f" />
          <stop offset="1" stopColor="#c98a00" />
        </linearGradient>
      </defs>
      <path d="M28 12h44v18c0 16-10 28-22 28S28 46 28 30z" fill="url(#tg)" stroke="#5a3a00" strokeWidth="3" />
      <path d="M28 18H14c0 14 8 22 16 22M72 18h14c0 14-8 22-16 22" fill="none" stroke="#ffd23f" strokeWidth="5" strokeLinecap="round" />
      <rect x="44" y="58" width="12" height="14" fill="url(#tg)" stroke="#5a3a00" strokeWidth="3" />
      <rect x="30" y="72" width="40" height="12" rx="3" fill="url(#tg)" stroke="#5a3a00" strokeWidth="3" />
      <text x="50" y="40" textAnchor="middle" fontSize="16" fontFamily="Anton, Impact, sans-serif" fill="#7a4a00">999</text>
    </svg>
  );
}

/** Reaction audio layered on the character pose change (the slap itself played on impact). */
function reactionAudio(audio: AudioEngine, tier: ReactionTier, score: number) {
  if (tier === 'soft') audio.play('aww');
  else if (tier === 'medium') audio.play('pop', 0.6);
  else if (tier === 'strong') {
    audio.play('boom', 0.7);
    audio.play('cheer', 0.7);
  } else {
    audio.play('boom', 1);
    audio.play('shimmer');
    audio.play('cheer', 1);
    if (score >= 999) setTimeout(() => audio.play('shimmer'), 600);
  }
}

// ------------------------------------------------------------------------------------ Summary / finish

function RoundSummary({ room, t }: { room: RoomPublic; t: T }) {
  const g = room.game!;
  const eliminated = g.events.filter((e) => e.kind === 'eliminated' && e.round === g.round).flatMap((e) => e.playerIds);
  const names = eliminated.map((id) => room.players.find((p) => p.id === id)?.nickname).filter(Boolean);
  return (
    <div className="absolute inset-0 flex items-center justify-end">
      <div className="glass slide-up w-[42%] rounded-[1.2em] p-[1.6em]">
        <div className="font-display text-[3em] leading-none text-gold">
          {t('tv.round')} {g.round}
          {g.totalRounds ? `/${g.totalRounds}` : ''}
        </div>
        {names.length > 0 && (
          <div className="pop-in my-[0.6em] text-[1.8em] font-bold text-hot">
            {t('tv.eliminated')}: {names.join(', ')}
          </div>
        )}
        <div className="mt-[0.8em]">
          <Leaderboard room={room} t={t} />
        </div>
      </div>
    </div>
  );
}

function Finished({ room, t }: { room: RoomPublic; t: T }) {
  const g = room.game!;
  const winners = g.winnerIds.map((id) => room.players.find((p) => p.id === id)).filter(Boolean);
  const s = g.stats;
  return (
    <div className="absolute inset-0">
      <div className="absolute left-0 top-[8%] w-[38%]">
        <div className="text-[2em] uppercase tracking-[0.3em] text-gold">🏆 {winners.length > 1 ? t('tv.winners') : t('tv.winner')}</div>
        {winners.map((w) => (
          <div key={w!.id} className="pop-in flex items-center gap-[0.5em]" data-testid="winner">
            <Avatar id={w!.avatar} size="5em" ring="#ffd23f" />
            <div className="font-display text-stroke shimmer text-[7em] leading-none">{w!.nickname}</div>
          </div>
        ))}
        {s && (
          <div className="mt-[1.4em] grid grid-cols-4 gap-[0.8em]">
            {[
              [t('tv.stats.attempts'), s.attempts],
              [t('tv.stats.average'), s.average],
              [t('tv.stats.best'), s.best],
              [t('tv.stats.legendary'), s.legendaryCount],
            ].map(([k, v]) => (
              <div key={String(k)} className="glass rounded-[0.7em] p-[0.6em] text-center">
                <div className="font-display text-[2.4em] leading-none">{v}</div>
                <div className="text-[0.95em] text-white/60">{k}</div>
              </div>
            ))}
          </div>
        )}
        <div className="mt-[1.2em] text-[1.2em] text-white/70">{t('tv.rematchHint')}</div>
      </div>
      <div className="glass absolute right-0 top-[4%] w-[30%] rounded-[1.2em] p-[1.2em]">
        <div className="font-display mb-[0.5em] text-[2em]">{t('tv.finalRanking')}</div>
        <Leaderboard room={room} t={t} />
      </div>
    </div>
  );
}

function Ended({ t }: { t: T }) {
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-[1em]">
      <Logo size="8em" />
      <div className="font-display text-[3em] text-gold">{t('tv.sessionEnded')}</div>
      <button className="rounded-full bg-hot px-[1.4em] py-[0.5em] text-[1.4em] font-bold" onClick={() => location.reload()}>
        ↻
      </button>
    </div>
  );
}
