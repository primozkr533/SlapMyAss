import { useEffect, useRef, useState } from 'react';
import QRCode from 'qrcode';
import { CHARACTERS, CHARACTER_IDS, categoryFor, type GameMode, type LeaderboardEntry, type PlayerPublic, type RoomPublic } from '@sma/shared';
import { Avatar } from '../ui/Avatar';
import { LOBBY, LOBBY_SLOTS } from '../characters/config';
import type { T } from '../lib/i18n';

export function Qr({ url, size }: { url: string; size: string }) {
  const [svg, setSvg] = useState('');
  useEffect(() => {
    QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#0b0710', light: '#ffffff' } })
      .then(setSvg)
      .catch(() => setSvg(''));
  }, [url]);
  return (
    <div
      className="rounded-[0.6em] bg-white p-[0.45em] shadow-[0_0_2.5em_rgba(255,46,99,0.45)]"
      style={{ width: size, height: size }}
      aria-label="QR code"
      data-testid="qr"
      dangerouslySetInnerHTML={{ __html: svg.replace('<svg', '<svg width="100%" height="100%"') }}
    />
  );
}

/** Animated number counting up to `value` with ease-out. */
export function CountUp({ value, duration = 1300, onDone }: { value: number; duration?: number; onDone?: () => void }) {
  const [v, setV] = useState(0);
  const done = useRef(onDone);
  done.current = onDone;
  useEffect(() => {
    const start = performance.now();
    let raf = 0;
    const tick = () => {
      const k = Math.min(1, (performance.now() - start) / duration);
      const e = 1 - Math.pow(1 - k, 3);
      setV(Math.round(value * e));
      if (k < 1) raf = requestAnimationFrame(tick);
      else done.current?.();
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [value, duration]);
  return <>{v}</>;
}

export function PlayerRow({ p, t, hostId }: { p: PlayerPublic; t: T; hostId: string | null }) {
  const pending = p.status === 'pending';
  return (
    <div className={`slide-up flex items-center gap-[0.7em] rounded-[0.6em] px-[0.6em] py-[0.4em] ${pending ? 'bg-white/5 opacity-70' : 'bg-white/10'}`}>
      <Avatar id={p.avatar} size="2.3em" ring={p.id === hostId ? '#ffd23f' : undefined} />
      <div className="min-w-0 flex-1">
        <div className="truncate text-[1.35em] font-bold leading-tight">{p.nickname}</div>
        <div className="text-[0.95em] text-white/60">
          {pending ? t('tv.pending') : p.isBot ? t('common.bot') : p.controller === 'touch' ? t('tv.touch') : p.calibrated ? '✓ ' + t('phone.ready') : t('phone.notReady')}
        </div>
      </div>
      {p.id === hostId && <span className="font-display rounded-full bg-gold px-[0.6em] py-[0.1em] text-[0.9em] text-ink">{t('tv.host')}</span>}
      {!p.connected && !p.isBot && <span className="pulse-soft text-[0.9em] text-hot">●</span>}
    </div>
  );
}

export function scoreLabel(e: LeaderboardEntry, mode: GameMode, rankBy: 'best' | 'total'): string {
  if (mode === 'party') return `${e.points}`;
  if (mode === 'precision') return e.attempts ? `±${e.diffTotal}` : '—';
  if (mode === 'classic' && rankBy === 'total') return `${e.total}`;
  return e.best === null ? '—' : `${e.best}`;
}

export function Leaderboard({ room, t, compact = false, highlight }: { room: RoomPublic; t: T; compact?: boolean; highlight?: string }) {
  const g = room.game;
  if (!g) return null;
  const rows = compact ? g.leaderboard.slice(0, 6) : g.leaderboard;
  return (
    <div className="flex flex-col gap-[0.35em]" data-testid="leaderboard">
      {rows.map((e, i) => {
        const color = e.best !== null ? categoryFor(e.best).color : '#888';
        return (
          <div
            key={e.playerId}
            className={`flex items-center gap-[0.6em] rounded-[0.5em] px-[0.6em] py-[0.3em] transition-all duration-500 ${e.playerId === highlight ? 'bg-hot/30 ring-2 ring-hot' : 'bg-white/8'} ${e.eliminated ? 'opacity-40 grayscale' : ''}`}
            style={{ transitionDelay: `${i * 40}ms` }}
          >
            <span className="font-display w-[1.4em] text-center text-[1.4em]" style={{ color: e.rank === 1 ? '#ffd23f' : e.rank === 2 ? '#d8e0ff' : e.rank === 3 ? '#ff9a5c' : '#fff9' }}>
              {e.unranked ? '–' : e.rank}
            </span>
            <Avatar id={e.avatar} size="1.9em" />
            <span className={`min-w-0 flex-1 truncate font-semibold ${compact ? 'text-[1.15em]' : 'text-[1.4em]'} ${e.eliminated ? 'line-through' : ''}`}>{e.nickname}</span>
            {e.unranked && <span className="text-[0.85em] text-white/50">{t('tv.unranked')}</span>}
            <span className="font-display text-[1.5em] tabular-nums" style={{ color: g.mode === 'classic' || g.mode === 'tournament' ? color : '#fff' }}>
              {scoreLabel(e, g.mode, room.settings.rankBy)}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/**
 * Lobby nameplates under the fixed line-up (Luna left, Valentina centre, Kira right), positioned
 * with the same slot table as the character stage so they always sit under the right character.
 */
export function LobbyNameplates({ room, t }: { room: RoomPublic; t: T }) {
  const sel = room.previewCharacterId;
  return (
    <div className="pointer-events-none absolute inset-0" data-testid="nameplates">
      {CHARACTER_IDS.map((id) => {
        const m = CHARACTERS[id];
        const on = id === sel;
        return (
          <div
            key={id}
            className="absolute flex flex-col items-center text-center"
            style={{
              left: `${LOBBY_SLOTS[id] * 100}%`,
              top: `${LOBBY.nameplateTop * 100}%`,
              transform: `translateX(-50%) scale(${on ? 1.14 : sel ? 0.92 : 1})`,
              opacity: sel && !on ? 0.55 : 1,
              transition: 'transform 500ms cubic-bezier(.2,.9,.3,1.25), opacity 500ms ease',
            }}
            data-testid={`nameplate-${id}`}
            data-selected={on ? '1' : '0'}
          >
            <div className="relative px-[0.9em] py-[0.1em]">
              <div
                className="absolute inset-0 -skew-x-12 rounded-[0.25em]"
                style={{
                  background: on ? `linear-gradient(90deg, ${m.palette.primary}, ${m.palette.secondary})` : 'rgba(11,7,16,.72)',
                  boxShadow: on ? `0 0 1.6em ${m.palette.glow}aa, inset 0 0 0 0.12em #ffffff55` : `inset 0 0 0 0.1em ${m.palette.primary}88`,
                  transition: 'background 400ms ease, box-shadow 400ms ease',
                }}
              />
              <div className="font-display text-stroke relative text-[2.3em] leading-[1.15] tracking-[0.06em]" style={{ color: '#fff' }}>
                {m.name}
              </div>
            </div>
            <div className="mt-[0.35em] whitespace-nowrap text-[1em] font-semibold" style={{ color: on ? m.palette.accent : 'rgba(255,255,255,.7)' }}>
              {on ? `★ ${t('tv.hostsPick')} ★` : t(m.taglineKey)}
            </div>
          </div>
        );
      })}
      {!sel && room.players.length > 0 && (
        <div className="pulse-soft absolute left-1/2 top-[4.5vh] -translate-x-1/2 whitespace-nowrap text-[1.2em] text-white/70">{t('tv.pickOnPhone')}</div>
      )}
    </div>
  );
}

export function ModeBadge({ room, t, stacked = false }: { room: RoomPublic; t: T; stacked?: boolean }) {
  const s = room.settings;
  const detail = s.mode === 'classic' ? `${s.attempts} × ${t('tv.attempts').toLowerCase()}` : s.mode === 'tournament' ? '' : `${s.rounds} × ${t('tv.rounds').toLowerCase()}`;
  if (stacked)
    return (
      <div className="glass rounded-[0.8em] px-[1em] py-[0.6em]" data-testid="mode-badge">
        <div className="font-display text-[1.5em] leading-tight text-gold">{t(`mode.${s.mode}`)}</div>
        <div className="text-[1em] text-white/75">{t(`mode.${s.mode}.desc`)}</div>
        {detail && <div className="text-[0.95em] text-white/50">{detail}</div>}
      </div>
    );
  return (
    <div className="glass inline-flex items-center gap-[0.6em] rounded-full px-[1em] py-[0.35em]">
      <span className="font-display text-[1.3em] text-gold">{t(`mode.${s.mode}`)}</span>
      <span className="text-[1em] text-white/75">{t(`mode.${s.mode}.desc`)}</span>
      {detail && <span className="text-[1em] text-white/50">· {detail}</span>}
    </div>
  );
}
