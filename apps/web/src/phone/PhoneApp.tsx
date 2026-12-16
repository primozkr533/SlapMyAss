import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import {
  CHARACTERS,
  AVATARS,
  NICKNAME_MAX,
  categoryFor,
  normalizeRoomCode,
  isRoomCode,
  type AttemptRejected,
  type AvatarId,
  type RoomPublic,
} from '@sma/shared';
import type { FixtureKind } from '@sma/motion-engine';
import { connect, emitAck } from '../lib/socket';
import { ClockSync, clientNow } from '../lib/clock';
import { detectLanguage, makeT, type T } from '../lib/i18n';
import { Avatar } from '../ui/Avatar';
import { CharacterPortrait } from '../ui/CharacterPortrait';
import { Logo } from '../ui/Logo';
import { Controller } from './controller';
import { HostPanel } from './HostPanel';
import { isSim, motionSupport, probeSensors, requestMotionPermission, vibrate, WakeLock } from './motion';

type Screen = 'code' | 'join' | 'pending' | 'setup' | 'main' | 'declined' | 'removed' | 'ended';
type Setup = 'intro' | 'denied' | 'calib' | 'touchInfo';

interface Session {
  code: string;
  playerId: string;
  token: string;
}

const sessionKey = (code: string) => `sma.session.${code}`;

function codeFromUrl(): string | null {
  const m = location.pathname.match(/^\/j\/([A-Za-z0-9]{6})/);
  const q = new URLSearchParams(location.search).get('code');
  const c = m?.[1] ?? q;
  return c && isRoomCode(normalizeRoomCode(c)) ? normalizeRoomCode(c) : null;
}

export function PhoneApp() {
  const [lang, setLang] = useState(detectLanguage);
  const t = useMemo(() => makeT(lang), [lang]);
  const [code, setCode] = useState<string | null>(codeFromUrl);
  const [screen, setScreen] = useState<Screen>(code ? 'join' : 'code');
  const [room, setRoom] = useState<RoomPublic | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [online, setOnline] = useState(true);
  const socket = useMemo<Socket>(() => connect(), []);
  const clock = useMemo(() => new ClockSync(socket), [socket]);
  const ctrl = useMemo(() => new Controller(socket, clock), [socket, clock]);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;
  const screenRef = useRef(screen);
  screenRef.current = screen;
  const sim = isSim();

  // Expose the simulated swing for automated tests.
  useEffect(() => {
    if (sim) (window as unknown as { __simSwing?: (k: FixtureKind) => void }).__simSwing = (k) => ctrl.simSwing(k);
  }, [ctrl, sim]);

  const afterJoin = (r: { playerId: string; status: 'pending' | 'active'; room: RoomPublic }, c: string, token: string) => {
    const s = { code: c, playerId: r.playerId, token };
    setSession(s);
    localStorage.setItem(sessionKey(c), JSON.stringify(s));
    setRoom(r.room);
    if (r.status === 'pending') setScreen('pending');
    else {
      const me = r.room.players.find((p) => p.id === r.playerId);
      // Already set up on the server (e.g. after a page refresh): go straight back to the game.
      setScreen(me && (me.calibrated || me.controller === 'touch') ? 'main' : 'setup');
    }
  };

  // Resume on (re)connect.
  useEffect(() => {
    const tryResume = async () => {
      setOnline(true);
      clock.start();
      const c = sessionRef.current?.code ?? code;
      if (!c) return;
      const saved = sessionRef.current ?? (JSON.parse(localStorage.getItem(sessionKey(c)) ?? 'null') as Session | null);
      if (!saved) return;
      const r = await emitAck<{ playerId: string; status: 'pending' | 'active'; room: RoomPublic }>(socket, 'player:resume', { code: c, sessionToken: saved.token });
      if (r.ok) {
        const wasScreen = screenRef.current;
        afterJoin(r, c, saved.token);
        if (wasScreen === 'setup' && ctrl.view.calib !== 'done') setScreen('setup');
      } else if (r.error === 'session_ended' || r.error === 'room_not_found') {
        localStorage.removeItem(sessionKey(c));
        if (sessionRef.current) setScreen('ended');
      }
    };
    // (StrictMode runs effects twice in development: reopen the socket if a cleanup closed it.)
    if (!socket.active) socket.connect();
    socket.on('connect', () => void tryResume());
    if (socket.connected) void tryResume();
    socket.on('disconnect', () => setOnline(false));
    socket.on('room:state', (s: RoomPublic) => {
      setRoom(s);
      setLang(s.settings.language);
    });
    socket.on('player:approved', () => {
      vibrate(60);
      setScreen((sc) => (sc === 'pending' ? 'setup' : sc));
    });
    socket.on('player:declined', () => setScreen('declined'));
    socket.on('player:removed', () => {
      const c = sessionRef.current?.code;
      if (c) localStorage.removeItem(sessionKey(c));
      setScreen('removed');
    });
    socket.on('room:closed', () => setScreen('ended'));
    return () => {
      clock.stop();
      ctrl.stopSensors();
      socket.removeAllListeners();
      socket.close();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const join = async (nickname: string, avatar: AvatarId) => {
    if (!code) return;
    setError(null);
    const saved = JSON.parse(localStorage.getItem(sessionKey(code)) ?? 'null') as Session | null;
    const r = await emitAck<{ playerId: string; sessionToken: string; status: 'pending' | 'active'; room: RoomPublic }>(socket, 'player:join', {
      code,
      nickname,
      avatar,
      ageConfirmed: true,
      ...(saved ? { sessionToken: saved.token } : {}),
    });
    if (!r.ok) {
      setError(r.error);
      return;
    }
    localStorage.setItem('sma.profile', JSON.stringify({ nickname, avatar }));
    afterJoin(r, code, r.sessionToken);
  };

  const me = room?.players.find((p) => p.id === session?.playerId) ?? null;
  const isHost = !!me && room?.hostId === me.id;

  return (
    <div className="relative mx-auto flex min-h-full max-w-[520px] flex-col px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))]" data-testid="phone" data-screen={screen}>
      {!online && <div className="fixed inset-x-0 top-0 z-50 bg-hot py-1 text-center text-sm font-semibold">{t('tv.offline')}</div>}
      {screen === 'code' && <CodeEntry t={t} onCode={(c) => (setCode(c), setScreen('join'), history.replaceState(null, '', `/j/${c}${location.search}`))} />}
      {screen === 'join' && <JoinForm t={t} code={code!} onJoin={join} error={error} onBadCode={() => setScreen('code')} />}
      {screen === 'pending' && <Pending t={t} />}
      {screen === 'setup' && room && <SetupFlow t={t} ctrl={ctrl} sim={sim} onDone={() => setScreen('main')} isHost={isHost} />}
      {screen === 'main' && room && me && <Main t={t} room={room} meId={me.id} ctrl={ctrl} socket={socket} clock={clock} isHost={isHost} sim={sim} onRecalibrate={() => setScreen('setup')} />}
      {(screen === 'declined' || screen === 'removed' || screen === 'ended') && (
        <Message t={t} text={screen === 'declined' ? t('phone.declined') : screen === 'removed' ? t('phone.removed') : t('tv.sessionEnded')} />
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------ Join

function CodeEntry({ t, onCode }: { t: T; onCode: (c: string) => void }) {
  const [v, setV] = useState('');
  const ok = isRoomCode(normalizeRoomCode(v));
  return (
    <div className="flex flex-1 flex-col justify-center gap-6">
      <div className="flex justify-center">
        <Logo size="4.2rem" />
      </div>
      <label className="text-center text-white/75">{t('phone.codePrompt')}</label>
      <input
        value={v}
        onChange={(e) => setV(e.target.value.toUpperCase().slice(0, 6))}
        className="font-display rounded-2xl bg-white/10 py-4 text-center text-5xl tracking-[0.2em] outline-none ring-2 ring-white/10 focus:ring-hot"
        inputMode="text"
        autoCapitalize="characters"
        autoComplete="off"
        placeholder="ABC123"
        data-testid="code-input"
      />
      <button disabled={!ok} onClick={() => onCode(normalizeRoomCode(v))} className="min-h-14 rounded-2xl bg-hot text-xl font-bold disabled:opacity-40">
        →
      </button>
    </div>
  );
}

function JoinForm({ t, code, onJoin, error, onBadCode }: { t: T; code: string; onJoin: (n: string, a: AvatarId) => Promise<void>; error: string | null; onBadCode: () => void }) {
  const saved = JSON.parse(localStorage.getItem('sma.profile') ?? 'null') as { nickname: string; avatar: AvatarId } | null;
  const [nick, setNick] = useState(saved?.nickname ?? '');
  const [avatar, setAvatar] = useState<AvatarId>(saved?.avatar ?? AVATARS[Math.floor(Math.random() * AVATARS.length)]!);
  const [age, setAge] = useState(false);
  const [busy, setBusy] = useState(false);
  const valid = nick.trim().length >= 1 && age;
  const errText =
    error === 'room_full' ? t('phone.roomFull') : error === 'room_locked' ? t('phone.roomLocked') : error === 'room_not_found' ? t('phone.roomNotFound') : error === 'session_ended' ? t('tv.sessionEnded') : error;
  return (
    <div className="flex flex-1 flex-col gap-5">
      <div className="flex items-center justify-between">
        <Logo size="2.4rem" glow={false} />
        <button onClick={onBadCode} className="font-display rounded-full bg-white/10 px-3 py-1 text-lg tracking-widest text-gold">
          {code}
        </button>
      </div>
      <div>
        <label className="mb-2 block text-sm font-semibold uppercase tracking-wider text-white/60">{t('phone.nickname')}</label>
        <input
          value={nick}
          onChange={(e) => setNick(e.target.value.slice(0, NICKNAME_MAX))}
          maxLength={NICKNAME_MAX}
          className="w-full rounded-2xl bg-white/10 px-4 py-4 text-2xl font-bold outline-none ring-2 ring-white/10 focus:ring-hot"
          autoComplete="nickname"
          enterKeyHint="done"
          data-testid="nickname"
        />
      </div>
      <div>
        <label className="mb-2 block text-sm font-semibold uppercase tracking-wider text-white/60">{t('phone.avatar')}</label>
        <div className="grid grid-cols-6 gap-2">
          {AVATARS.map((a) => (
            <button key={a} onClick={() => setAvatar(a)} className={`flex aspect-square items-center justify-center rounded-2xl ${a === avatar ? 'bg-hot/30 ring-2 ring-hot' : 'bg-white/5'}`} aria-label={a}>
              <Avatar id={a} size="2.4rem" />
            </button>
          ))}
        </div>
      </div>
      <label className="flex items-start gap-3 rounded-2xl bg-white/6 p-4 ring-1 ring-white/10">
        <input type="checkbox" checked={age} onChange={(e) => setAge(e.target.checked)} className="mt-1 h-6 w-6 shrink-0 accent-[#ff2e63]" data-testid="age" />
        <span>
          <span className="block font-bold">{t('phone.ageConfirm')}</span>
          <span className="text-sm text-white/65">{t('phone.age')}</span>
        </span>
      </label>
      {error && <div className="rounded-xl bg-hot/20 p-3 text-hot">{errText}</div>}
      <button
        disabled={!valid || busy}
        data-testid="join"
        onClick={async () => {
          setBusy(true);
          await onJoin(nick.trim(), avatar);
          setBusy(false);
        }}
        className="mt-auto min-h-16 rounded-2xl bg-hot text-xl font-bold shadow-[0_0_24px_rgba(255,46,99,.45)] transition active:scale-[.98] disabled:opacity-40 disabled:shadow-none"
      >
        {busy ? t('phone.joining') : t('phone.join')}
      </button>
    </div>
  );
}

function Pending({ t }: { t: T }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center" data-testid="pending">
      <div className="h-16 w-16 animate-spin rounded-full border-4 border-white/15 border-t-hot" />
      <div className="font-display text-3xl">{t('phone.waitingApproval')}</div>
      <div className="text-white/65">{t('phone.waitingApprovalSub')}</div>
    </div>
  );
}

function Message({ t, text }: { t: T; text: string }) {
  return (
    <div className="flex flex-1 flex-col items-center justify-center gap-6 text-center">
      <Logo size="3.4rem" />
      <div className="text-2xl font-bold">{text}</div>
      <button onClick={() => (location.href = '/join')} className="min-h-12 rounded-2xl bg-white/10 px-6 font-bold">
        {t('phone.join')}
      </button>
    </div>
  );
}

// ------------------------------------------------------------------------------------ Setup / calibration

function useCtrl(ctrl: Controller) {
  return useSyncExternalStore(
    (f) => ctrl.subscribe(f),
    () => ctrl.view,
  );
}

function SetupFlow({ t, ctrl, sim, onDone, isHost }: { t: T; ctrl: Controller; sim: boolean; onDone: () => void; isHost: boolean }) {
  const [step, setStep] = useState<Setup>('intro');
  const [note, setNote] = useState<string | null>(null);
  const v = useCtrl(ctrl);
  const support = motionSupport();

  useEffect(() => {
    if (v.calib === 'done' && step === 'calib') {
      const id = setTimeout(onDone, 900);
      return () => clearTimeout(id);
    }
  }, [v.calib, step, onDone]);

  const enable = async () => {
    if (sim) {
      ctrl.startSensors('sim');
      ctrl.beginCalibration();
      setStep('calib');
      return;
    }
    const p = await requestMotionPermission();
    if (p !== 'granted') {
      setNote(p === 'insecure' ? t('phone.motion.insecure') : p === 'unsupported' ? t('phone.motion.unsupported') : t('phone.motion.denied'));
      setStep('denied');
      return;
    }
    if (!(await probeSensors())) {
      setNote(t('phone.motion.unsupported'));
      setStep('denied');
      return;
    }
    ctrl.startSensors('device');
    ctrl.beginCalibration();
    setStep('calib');
  };
  const useTouch = () => {
    ctrl.skipCalibrationForTouch();
    onDone();
  };

  return (
    <div className="flex flex-1 flex-col gap-5" data-testid="setup">
      <div className="flex items-center justify-between">
        <Logo size="2.2rem" glow={false} />
        {isHost && <span className="font-display rounded-full bg-gold px-3 py-0.5 text-ink">{t('phone.youAreHost')}</span>}
      </div>
      {step === 'intro' && (
        <>
          <div className="font-display text-4xl leading-tight">{t('phone.motion.title')}</div>
          <p className="text-white/75">{t('phone.motion.body')}</p>
          <div className="rounded-2xl bg-gold/10 p-4 text-gold ring-1 ring-gold/30">
            <div className="mb-1 font-bold">⚠️</div>
            {t('phone.safety')}
          </div>
          {support === 'insecure' && !sim && <div className="rounded-xl bg-hot/20 p-3 text-sm text-hot">{t('phone.motion.insecure')}</div>}
          <div className="mt-auto flex flex-col gap-3">
            <button onClick={() => void enable()} className="min-h-16 rounded-2xl bg-hot text-xl font-bold" data-testid="enable-motion">
              {t('phone.motion.enable')}
              {sim ? ' (sim)' : ''}
            </button>
            <button onClick={useTouch} className="min-h-12 rounded-2xl bg-white/10 font-semibold" data-testid="use-touch">
              {t('phone.useTouch')}
            </button>
          </div>
        </>
      )}
      {step === 'denied' && (
        <>
          <div className="rounded-2xl bg-white/6 p-4 text-white/85">{note}</div>
          <button onClick={useTouch} className="mt-auto min-h-16 rounded-2xl bg-hot text-xl font-bold" data-testid="use-touch">
            {t('phone.useTouch')}
          </button>
        </>
      )}
      {step === 'calib' && (
        <div className="flex flex-1 flex-col items-center justify-center gap-6 text-center">
          {v.calib === 'still' && (
            <>
              <Ring progress={v.stillProgress} />
              <div className="font-display text-3xl">{t('phone.calib.still')}</div>
              <div className="text-white/65">{t('phone.calib.stillSub')}</div>
            </>
          )}
          {v.calib === 'practice' && (
            <>
              <Meter value={v.liveMag} />
              <div className="font-display text-3xl">{t('phone.calib.practice')}</div>
              <div className="text-white/70">{t('phone.calib.practiceSub')}</div>
              {v.practiceFeedback && <div className="rounded-xl bg-hot/20 px-4 py-2 text-hot">{t('phone.calib.retry', { reason: t(`reject.${v.practiceFeedback}`) })}</div>}
              {sim && (
                <button className="min-h-12 rounded-2xl bg-white/10 px-6 font-bold" onClick={() => ctrl.simSwing('medium')} data-testid="sim-swing">
                  Simulate swing
                </button>
              )}
            </>
          )}
          {v.calib === 'done' && (
            <>
              <div className="pop-in flex h-28 w-28 items-center justify-center rounded-full bg-mint text-6xl text-ink">✓</div>
              <div className="font-display text-3xl">{t('phone.calib.done')}</div>
            </>
          )}
          <button onClick={useTouch} className="mt-auto text-sm text-white/50 underline">
            {t('phone.useTouch')}
          </button>
        </div>
      )}
    </div>
  );
}

function Ring({ progress }: { progress: number }) {
  const r = 52;
  const c = 2 * Math.PI * r;
  return (
    <svg width="140" height="140" viewBox="0 0 120 120">
      <circle cx="60" cy="60" r={r} stroke="#ffffff22" strokeWidth="10" fill="none" />
      <circle cx="60" cy="60" r={r} stroke="#3fe0d0" strokeWidth="10" fill="none" strokeDasharray={c} strokeDashoffset={c * (1 - progress)} strokeLinecap="round" transform="rotate(-90 60 60)" style={{ transition: 'stroke-dashoffset 150ms' }} />
    </svg>
  );
}

function Meter({ value }: { value: number }) {
  const k = Math.min(1, value / 40);
  return (
    <div className="flex h-40 w-16 items-end overflow-hidden rounded-2xl bg-white/10">
      <div className="w-full rounded-2xl bg-gradient-to-t from-mint via-gold to-hot transition-[height] duration-75" style={{ height: `${Math.max(4, k * 100)}%` }} />
    </div>
  );
}

// ------------------------------------------------------------------------------------ Main

function Main({
  t,
  room,
  meId,
  ctrl,
  socket,
  clock,
  isHost,
  sim,
  onRecalibrate,
}: {
  t: T;
  room: RoomPublic;
  meId: string;
  ctrl: Controller;
  socket: Socket;
  clock: ClockSync;
  isHost: boolean;
  sim: boolean;
  onRecalibrate: () => void;
}) {
  const v = useCtrl(ctrl);
  const [hostOpen, setHostOpen] = useState(false);
  const [rejectMsg, setRejectMsg] = useState<string | null>(null);
  const me = room.players.find((p) => p.id === meId)!;
  const g = room.game;
  const turn = g?.turn ?? null;
  const myTurn = !!turn && turn.playerId === meId && g?.phase === 'playing' && !g.paused;
  const touch = me.controller === 'touch';
  const wake = useMemo(() => new WakeLock(), []);
  const [now, setNow] = useState(() => clock.serverNow());
  useEffect(() => {
    const id = setInterval(() => setNow(clock.serverNow()), 100);
    return () => clearInterval(id);
  }, [clock]);

  useEffect(() => {
    if (g && g.phase !== 'finished') void wake.acquire();
    else wake.release();
  }, [g, g?.phase, wake]);

  // Arm / disarm the detector for my attempts.
  const lastResultShown = useRef<string | null>(null);
  useEffect(() => {
    if (!myTurn || !turn) {
      ctrl.disarm();
      return;
    }
    if (turn.stage === 'countdown' || turn.stage === 'go') {
      if (touch) ctrl.setGoForTouch(turn.goAt);
      else ctrl.arm(turn.attemptId, turn.goAt, turn.deadline);
      if (turn.stage === 'go') vibrate(120);
    } else if (turn.stage === 'result' && turn.lastResult && lastResultShown.current !== turn.lastResult.attemptId) {
      lastResultShown.current = turn.lastResult.attemptId;
      ctrl.resultShown();
      vibrate(turn.lastResult.score !== null && turn.lastResult.score >= 800 ? [80, 60, 80, 60, 160] : 60);
    } else if (turn.stage === 'announce') ctrl.disarm();
  }, [myTurn, turn?.stage, turn?.attemptId, touch]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onRej = (p: AttemptRejected) => {
      setRejectMsg(t('phone.tryAgain', { reason: t(`reject.${p.reason}`) }));
      const tr = room.game?.turn;
      if (p.retry && tr && !touch) ctrl.rearm(p.attemptId, tr.goAt, tr.deadline);
    };
    socket.on('turn:rejected', onRej);
    return () => void socket.off('turn:rejected', onRej);
  }, [socket, ctrl, room.game?.turn, touch, t]);
  useEffect(() => {
    if (v.lastReject) setRejectMsg(t('phone.tryAgain', { reason: t(`reject.${v.lastReject}`) }));
  }, [v.lastReject, t]);
  useEffect(() => {
    if (!rejectMsg) return;
    const id = setTimeout(() => setRejectMsg(null), 2200);
    return () => clearTimeout(id);
  }, [rejectMsg]);

  const entry = g?.leaderboard.find((e) => e.playerId === meId);
  const queuePos = g ? g.queue.indexOf(meId) : -1;
  const current = room.players.find((p) => p.id === turn?.playerId);
  const myLast = g?.history.filter((h) => h.playerId === meId).at(-1);

  let body: ReactNode;
  if (!g) {
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-5 text-center" data-testid="lobby-wait">
        <Avatar id={me.avatar} size="5.5rem" ring={isHost ? '#ffd23f' : '#ff2e63'} />
        <div className="font-display text-4xl">{me.nickname}</div>
        <div className={`rounded-full px-4 py-1 font-semibold ${me.calibrated || touch ? 'bg-mint/20 text-mint' : 'bg-white/10 text-white/70'}`}>
          {touch ? t('phone.touch.badge') : me.calibrated ? `✓ ${t('phone.ready')}` : t('phone.notReady')}
        </div>
        <div className="flex items-center gap-3 rounded-2xl bg-white/6 p-2 pr-4 text-left" data-testid="phone-character">
          <CharacterPortrait id={room.characterId} pose="selected" height="4.5rem" crop className="rounded-xl" />
          <div>
            <div className="font-display text-2xl leading-none" style={{ color: CHARACTERS[room.characterId].palette.primary }}>
              {CHARACTERS[room.characterId].name}
            </div>
            <div className="text-sm text-white/65">{t(CHARACTERS[room.characterId].taglineKey)}</div>
          </div>
        </div>
        <div className="pulse-soft text-white/65">{t('phone.waitingGame')}</div>
        {!touch && (
          <button onClick={onRecalibrate} className="text-sm text-white/50 underline">
            {t('phone.calib.again')}
          </button>
        )}
      </div>
    );
  } else if (g.phase === 'finished') {
    const won = g.winnerIds.includes(meId);
    body = (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center" data-testid="finished">
        <CharacterPortrait id={room.characterId} pose={won ? 'selected' : 'reactionSoft'} height="13rem" className="rounded-3xl" />
        <div className="font-display text-6xl">{won ? '🏆' : `#${entry?.rank ?? '–'}`}</div>
        <div className="font-display text-4xl text-gold">{won ? t('phone.youWon') : t('phone.youPlaced', { n: entry?.rank ?? '–' })}</div>
        {entry?.best !== null && entry?.best !== undefined && (
          <div className="text-white/75">
            {t('phone.yourBest')}: <b>{entry.best}</b>
          </div>
        )}
        {!isHost && <div className="text-white/50">{t('tv.rematchHint')}</div>}
      </div>
    );
  } else if (myTurn && turn) {
    body = <MyTurn t={t} turn={turn} now={now} v={v} touch={touch} ctrl={ctrl} sim={sim} />;
  } else {
    body = (
      <div className="flex flex-1 flex-col gap-4" data-testid="spectate">
        {entry?.eliminated ? (
          <div className="rounded-2xl bg-white/6 p-4 text-center text-lg">{t('phone.eliminatedYou')}</div>
        ) : (
          queuePos >= 0 && (
            <div className="rounded-2xl bg-white/6 p-4 text-center">
              <div className="font-display text-3xl">{queuePos === 0 ? t('phone.next') : t('phone.queue', { n: queuePos + 1 })}</div>
            </div>
          )
        )}
        {current && (
          <div className="flex items-center gap-3 rounded-2xl bg-white/6 p-4">
            <Avatar id={current.avatar} size="3rem" />
            <div className="flex-1">
              <div className="text-xs uppercase tracking-wider text-white/55">{t('phone.nowPlaying')}</div>
              <div className="text-xl font-bold">{current.nickname}</div>
            </div>
            <CharacterPortrait id={room.characterId} pose="back" height="3.5rem" crop className="rounded-xl" />
          </div>
        )}
        <div className="grid grid-cols-3 gap-2 text-center">
          <Stat label={t('phone.lastScore')} value={myLast?.score ?? '—'} />
          <Stat label={t('phone.yourBest')} value={entry?.best ?? '—'} />
          <Stat label={t('phone.rank')} value={entry && !entry.unranked ? `#${entry.rank}` : '—'} />
        </div>
        <MiniBoard room={room} meId={meId} t={t} />
      </div>
    );
  }

  return (
    <div className="flex flex-1 flex-col gap-4" data-testid="main">
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Avatar id={me.avatar} size="2.2rem" />
          <span className="font-bold">{me.nickname}</span>
        </div>
        <div className="flex items-center gap-2">
          {!touch && <span className={`h-2.5 w-2.5 rounded-full ${v.sensorLost ? 'pulse-soft bg-hot' : 'bg-mint'}`} title={v.sensorLost ? t('phone.sensorLost') : t('phone.sensorOk')} />}
          {isHost && (
            <button onClick={() => setHostOpen(true)} className="font-display rounded-full bg-gold px-3 py-1 text-ink" data-testid="open-host">
              👑 {t('host.panel')}
              {room.players.some((p) => p.status === 'pending') && <span className="ml-1 rounded-full bg-hot px-1.5 text-white">{room.players.filter((p) => p.status === 'pending').length}</span>}
            </button>
          )}
        </div>
      </div>
      {!touch && v.motion === 'DISABLED' && (
        <button
          data-testid="resume-motion"
          onClick={async () => {
            if (!sim && (await requestMotionPermission()) !== 'granted') return onRecalibrate();
            ctrl.resumeSensors(sim ? 'sim' : 'device');
          }}
          className="min-h-14 rounded-2xl bg-hot text-lg font-bold"
        >
          {t('phone.motion.enable')}
        </button>
      )}
      {v.sensorLost && !touch && (
        <button onClick={() => ctrl.startSensors(sim ? 'sim' : 'device')} className="rounded-xl bg-hot/20 p-3 text-hot">
          {t('phone.sensorLost')}
        </button>
      )}
      {body}
      {rejectMsg && <div className="pop-in fixed inset-x-4 top-16 z-40 rounded-2xl bg-hot p-4 text-center text-lg font-bold shadow-xl">{rejectMsg}</div>}
      {isHost && hostOpen && (
        <div className="fixed inset-0 z-30 flex flex-col bg-ink/96 backdrop-blur" data-testid="host-sheet">
          <div className="mx-auto flex w-full max-w-[520px] items-center justify-between px-4 pb-2 pt-[max(0.75rem,env(safe-area-inset-top))]">
            <div className="font-display text-2xl text-gold">👑 {t('host.panel')}</div>
            <button onClick={() => setHostOpen(false)} className="min-h-11 rounded-full bg-white/10 px-4 font-bold" data-testid="close-host">
              {t('common.close')}
            </button>
          </div>
          <div className="mx-auto w-full max-w-[520px] flex-1 overflow-y-auto px-4">
            <HostPanel room={room} socket={socket} t={t} me={meId} />
          </div>
        </div>
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="rounded-2xl bg-white/6 p-3">
      <div className="font-display text-3xl">{value}</div>
      <div className="text-xs text-white/55">{label}</div>
    </div>
  );
}

function MiniBoard({ room, meId, t }: { room: RoomPublic; meId: string; t: T }) {
  const g = room.game!;
  return (
    <div className="rounded-2xl bg-white/6 p-3">
      <div className="mb-2 text-xs font-semibold uppercase tracking-wider text-white/55">{t('phone.leaderboard')}</div>
      {g.leaderboard.map((e) => (
        <div key={e.playerId} className={`flex items-center gap-2 rounded-lg px-2 py-1.5 ${e.playerId === meId ? 'bg-hot/20' : ''} ${e.eliminated ? 'opacity-40' : ''}`}>
          <span className="w-6 font-bold text-white/60">{e.unranked ? '–' : e.rank}</span>
          <Avatar id={e.avatar} size="1.6rem" />
          <span className="flex-1 truncate">{e.nickname}</span>
          <span className="font-display text-lg">{g.mode === 'party' ? e.points : g.mode === 'precision' ? `±${e.diffTotal}` : room.settings.rankBy === 'total' && g.mode === 'classic' ? e.total : (e.best ?? '—')}</span>
        </div>
      ))}
    </div>
  );
}

function MyTurn({
  t,
  turn,
  now,
  v,
  touch,
  ctrl,
  sim,
}: {
  t: T;
  turn: NonNullable<NonNullable<RoomPublic['game']>['turn']>;
  now: number;
  v: ReturnType<typeof useCtrl>;
  touch: boolean;
  ctrl: Controller;
  sim: boolean;
}) {
  const stage = turn.stage;
  const left = Math.max(0, Math.ceil((turn.deadline - now) / 1000));
  if (turn.waitingForReconnectUntil) return <div className="flex flex-1 items-center justify-center text-xl">{t('tv.offline')}</div>;
  if (stage === 'announce' || stage === 'countdown') {
    const n = stage === 'countdown' ? Math.max(1, Math.ceil((turn.goAt - now) / 1000)) : null;
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-4 text-center" data-testid="my-turn">
        <div className="font-display text-5xl text-hot glow-hot">{t('phone.yourTurn')}</div>
        <div className="text-white/70">{t('phone.attemptOf', { n: turn.attemptNumber, total: turn.attemptsThisTurn })}</div>
        {n !== null ? (
          <div key={n} className="font-display pop-in text-[9rem] leading-none text-gold">
            {n}
          </div>
        ) : (
          <div className="text-lg font-semibold text-white/80">{touch ? t('phone.touch.hint') : t('phone.holdTight')}</div>
        )}
      </div>
    );
  }
  if (stage === 'go') {
    if (touch) return <TouchPad t={t} attemptId={turn.attemptId} ctrl={ctrl} left={left} submitting={v.submitting} />;
    return (
      <div className="-mx-4 flex flex-1 flex-col items-center justify-center gap-4 rounded-3xl bg-gradient-to-b from-hot to-[#8a0f3a] text-center" data-testid="swing-now">
        <div className="font-display pop-in text-[6rem] leading-none">{v.submitting || v.motion === 'ANALYZING' ? t('phone.analyzing') : t('phone.swingNow')}</div>
        <div className="font-display text-4xl text-white/85">{t('phone.timeLeft', { n: left })}</div>
        {sim && (
          <div className="flex flex-wrap justify-center gap-2">
            {(['weak', 'medium', 'strong', 'precise', 'shaking'] as const).map((k) => (
              <button key={k} className="rounded-xl bg-white/20 px-3 py-2 font-bold" onClick={() => ctrl.simSwing(k)} data-testid={`sim-${k}`}>
                {k}
              </button>
            ))}
          </div>
        )}
      </div>
    );
  }
  if (stage === 'resolving') return <div className="font-display pulse-soft flex flex-1 items-center justify-center text-4xl">{t('phone.analyzing')}</div>;
  const r = turn.lastResult;
  if (stage === 'result' && r) {
    const cat = r.score !== null ? categoryFor(r.score) : null;
    return (
      <div className="flex flex-1 flex-col items-center justify-center gap-2 text-center" data-testid="my-result">
        <div className="font-display pop-in text-[7rem] leading-none" style={{ color: cat?.color ?? '#fff' }}>
          {r.score ?? '—'}
        </div>
        <div className="font-display text-3xl" style={{ color: cat?.color }}>
          {r.score === 999 ? t('cat.perfect') : cat ? t(`cat.${cat.id}`) : t('tv.missed')}
        </div>
        {r.isPersonalBest && r.score !== null && <div className="rounded-full bg-mint px-4 py-1 font-bold text-ink">{t('tv.newPersonalBest')}</div>}
      </div>
    );
  }
  return null;
}

function TouchPad({ t, attemptId, ctrl, left, submitting }: { t: T; attemptId: string; ctrl: Controller; left: number; submitting: boolean }) {
  const pts = useRef<[number, number, number][]>([]);
  const [done, setDone] = useState(false);
  const [trail, setTrail] = useState<[number, number][]>([]);
  useEffect(() => {
    setDone(false);
    pts.current = [];
    setTrail([]);
  }, [attemptId]);
  return (
    <div className="flex flex-1 flex-col gap-3" data-testid="touch-pad">
      <div className="text-center text-white/75">{t('phone.touch.hint')}</div>
      <div
        className="relative flex-1 touch-none rounded-3xl bg-gradient-to-br from-plum to-night ring-2 ring-hot"
        onPointerDown={(e) => {
          if (done) return;
          (e.target as HTMLElement).setPointerCapture(e.pointerId);
          pts.current = [[clientNow(), e.clientX, e.clientY]];
          setTrail([[e.nativeEvent.offsetX, e.nativeEvent.offsetY]]);
        }}
        onPointerMove={(e) => {
          if (!pts.current.length || done) return;
          pts.current.push([clientNow(), e.clientX, e.clientY]);
          setTrail((tr) => [...tr.slice(-40), [e.nativeEvent.offsetX, e.nativeEvent.offsetY]]);
        }}
        onPointerUp={() => {
          if (done || pts.current.length < 3) return;
          setDone(true);
          void ctrl.submitTouch(attemptId, pts.current, [window.innerWidth, window.innerHeight]).then(() => setDone(false));
          pts.current = [];
        }}
      >
        <svg className="pointer-events-none absolute inset-0 h-full w-full">
          <polyline points={trail.map((p) => p.join(',')).join(' ')} stroke="#ffd23f" strokeWidth="10" fill="none" strokeLinecap="round" strokeLinejoin="round" opacity="0.85" />
        </svg>
        <div className="font-display pointer-events-none absolute inset-x-0 top-4 text-center text-5xl text-white/25">{submitting ? t('phone.analyzing') : t('phone.swingNow')}</div>
        <div className="font-display pointer-events-none absolute bottom-4 right-5 text-3xl text-white/70">{t('phone.timeLeft', { n: left })}</div>
      </div>
    </div>
  );
}
