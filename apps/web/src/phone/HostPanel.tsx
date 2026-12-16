import { useState, type ReactNode } from 'react';
import type { Socket } from 'socket.io-client';
import {
  ATTEMPT_OPTIONS,
  CHARACTERS,
  LANGUAGES,
  ROUND_OPTIONS,
  TURN_SECONDS_OPTIONS,
  translate,
  type CharacterId,
  type GameMode,
  type RoomPublic,
} from '@sma/shared';
import { emitAck } from '../lib/socket';
import type { T } from '../lib/i18n';
import { Avatar } from '../ui/Avatar';
import { CharacterPortrait } from '../ui/CharacterPortrait';

function Seg<V extends string | number | boolean>({ value, options, onChange, label }: { value: V; options: { v: V; label: string }[]; onChange: (v: V) => void; label: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <div className="text-xs font-semibold uppercase tracking-wider text-white/55">{label}</div>
      <div className="flex flex-wrap gap-1.5">
        {options.map((o) => (
          <button
            key={String(o.v)}
            onClick={() => onChange(o.v)}
            className={`min-h-10 rounded-xl px-3 text-sm font-semibold transition ${o.v === value ? 'bg-hot text-white shadow-[0_0_12px_rgba(255,46,99,.5)]' : 'bg-white/10 text-white/80'}`}
          >
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="rounded-2xl bg-white/6 p-4 ring-1 ring-white/10">
      <h3 className="font-display mb-3 text-lg text-gold">{title}</h3>
      <div className="flex flex-col gap-4">{children}</div>
    </section>
  );
}

function Btn({ children, onClick, tone = 'plain', testId, disabled }: { children: ReactNode; onClick: () => void; tone?: 'hot' | 'plain' | 'danger' | 'gold'; testId?: string; disabled?: boolean }) {
  const cls =
    tone === 'hot' ? 'bg-hot text-white' : tone === 'gold' ? 'bg-gold text-ink' : tone === 'danger' ? 'bg-red-900/60 text-red-100 ring-1 ring-red-400/40' : 'bg-white/10 text-white';
  return (
    <button data-testid={testId} disabled={disabled} onClick={onClick} className={`min-h-12 rounded-xl px-4 font-bold transition active:scale-[.97] disabled:opacity-40 ${cls}`}>
      {children}
    </button>
  );
}

/** Host-only controls: requests, players, character, mode/settings, game flow, TV audio and language. */
export function HostPanel({ room, socket, t, me }: { room: RoomPublic; socket: Socket; t: T; me: string }) {
  const [confirmEnd, setConfirmEnd] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const send = async (event: string, payload?: unknown) => {
    const r = await emitAck(socket, event, payload);
    setErr(r.ok ? null : r.error);
    return r;
  };
  const s = room.settings;
  const g = room.game;
  const pending = room.players.filter((p) => p.status === 'pending');
  const active = room.players.filter((p) => p.status === 'active');
  const inLobby = !g;
  const finished = g?.phase === 'finished';
  const setting = (patch: Record<string, unknown>) => void send('host:settings', patch);
  const notReady = active.filter((p) => !p.isBot && !(p.controller === 'touch' || p.calibrated));
  const modes: GameMode[] = ['classic', 'tournament', 'precision', 'party'];

  return (
    <div className="flex flex-col gap-4 pb-10" data-testid="host-panel">
      {err && <div className="rounded-xl bg-hot/20 p-3 text-sm text-hot">{t(`reject.${err}`) !== `reject.${err}` ? t(`reject.${err}`) : err}</div>}
      {pending.length > 0 && (
        <Section title={`${t('host.requests')} (${pending.length})`}>
          {pending.map((p) => (
            <div key={p.id} className="pop-in flex items-center gap-3" data-testid="join-request">
              <Avatar id={p.avatar} size="2.6rem" />
              <div className="flex-1 truncate text-lg font-bold">{p.nickname}</div>
              <Btn tone="hot" testId="approve" onClick={() => void send('host:approve', { playerId: p.id })}>
                {t('host.approve')}
              </Btn>
              <Btn onClick={() => void send('host:decline', { playerId: p.id })}>{t('host.decline')}</Btn>
            </div>
          ))}
        </Section>
      )}

      {/* Game flow */}
      <Section title={t('host.panel')}>
        {inLobby && (
          <>
            <Btn tone="hot" testId="start" disabled={active.length === 0 || (s.mode === 'tournament' && active.length < 2)} onClick={() => void send('host:start')}>
              ▶ {t('host.start')}
            </Btn>
            {notReady.length > 0 && (
              <div className="text-sm text-white/60">
                {t('host.startNeed')}: {notReady.map((p) => p.nickname).join(', ')}
              </div>
            )}
            {s.mode === 'tournament' && active.length < 2 && <div className="text-sm text-white/60">{t('host.minPlayers')}</div>}
          </>
        )}
        {g && !finished && (
          <div className="grid grid-cols-2 gap-2">
            {g.paused ? (
              <Btn tone="gold" testId="resume" onClick={() => void send('host:resume')}>
                ▶ {t('host.resume')}
              </Btn>
            ) : (
              <Btn testId="pause" onClick={() => void send('host:pause')}>
                ⏸ {t('host.pause')}
              </Btn>
            )}
            <Btn testId="skip" onClick={() => void send('host:skip', g.turn ? { playerId: g.turn.playerId } : {})}>
              ⏭ {t('host.skip')}
            </Btn>
            <Btn onClick={() => void send('host:restart')}>↻ {t('host.restart')}</Btn>
            <Btn onClick={() => void send('host:toLobby')}>{t('host.newGame')}</Btn>
          </div>
        )}
        {finished && (
          <div className="grid grid-cols-2 gap-2">
            <Btn tone="hot" testId="rematch" onClick={() => void send('host:rematch')}>
              ↻ {t('host.rematch')}
            </Btn>
            <Btn onClick={() => void send('host:toLobby')}>{t('host.changeCharacter')}</Btn>
            <Btn onClick={() => void send('host:toLobby')}>{t('host.newGame')}</Btn>
            <Btn onClick={() => void send('host:resetScores')}>{t('host.resetScores')}</Btn>
          </div>
        )}
      </Section>

      {inLobby && (
        <>
          <Section title={t('host.character')}>
            <div className="grid grid-cols-3 gap-2">
              {(Object.keys(CHARACTERS) as CharacterId[]).map((id) => {
                const m = CHARACTERS[id];
                const on = room.characterId === id;
                return (
                  <button
                    key={id}
                    data-testid={`char-${id}`}
                    onClick={() => void send('host:character', { characterId: id })}
                    className={`flex flex-col items-center gap-1 rounded-2xl p-2 transition ${on ? 'ring-2' : 'bg-white/5 ring-1 ring-white/10'}`}
                    style={on ? { background: `${m.palette.primary}33`, boxShadow: `0 0 0 2px ${m.palette.primary}` } : undefined}
                  >
                    <CharacterPortrait id={id} pose={on ? 'selected' : 'idle'} height="7.5rem" active={on} className="w-full rounded-xl" />
                    <span className="font-display text-base" style={{ color: on ? m.palette.primary : '#fff' }}>
                      {m.name}
                    </span>
                  </button>
                );
              })}
            </div>
            <div className="text-sm text-white/70">{t(CHARACTERS[room.characterId].taglineKey)}</div>
            <div className="grid grid-cols-3 gap-2">
              <Btn onClick={() => void send('host:preview', { characterId: room.characterId, kind: 'select' })}>👋</Btn>
              <Btn onClick={() => void send('host:preview', { characterId: room.characterId, kind: 'voice' })}>🔊</Btn>
              <Btn onClick={() => void send('host:preview', { characterId: room.characterId, kind: 'reaction', score: 700 })}>💥</Btn>
            </div>
          </Section>

          <Section title={t('host.settings')}>
            <Seg label={t('host.mode')} value={s.mode} onChange={(v) => setting({ mode: v })} options={modes.map((m) => ({ v: m, label: t(`mode.${m}`) }))} />
            <div className="-mt-2 text-sm text-white/60">{t(`mode.${s.mode}.desc`)}</div>
            {s.mode === 'classic' && (
              <>
                <Seg label={t('host.attempts')} value={s.attempts} onChange={(v) => setting({ attempts: v })} options={ATTEMPT_OPTIONS.map((n) => ({ v: n as number, label: String(n) }))} />
                <Seg label={t('host.rankBy')} value={s.rankBy} onChange={(v) => setting({ rankBy: v })} options={[{ v: 'best' as const, label: t('host.rankBest') }, { v: 'total' as const, label: t('host.rankTotal') }]} />
              </>
            )}
            {(s.mode === 'precision' || s.mode === 'party') && (
              <Seg label={t('host.rounds')} value={s.rounds} onChange={(v) => setting({ rounds: v })} options={ROUND_OPTIONS.map((n) => ({ v: n as number, label: String(n) }))} />
            )}
            {s.mode === 'precision' && (
              <Seg
                label={t('host.difficulty')}
                value={s.precisionDifficulty}
                onChange={(v) => setting({ precisionDifficulty: v })}
                options={(['easy', 'normal', 'hard'] as const).map((d) => ({ v: d, label: t(`host.diff.${d}`) }))}
              />
            )}
            <Seg label={t('host.turnTime')} value={s.turnSeconds} onChange={(v) => setting({ turnSeconds: v })} options={TURN_SECONDS_OPTIONS.map((n) => ({ v: n as number, label: `${n}${t('common.seconds')}` }))} />
            <Seg
              label={t('host.touchCompetitive')}
              value={s.allowTouchCompetitive}
              onChange={(v) => setting({ allowTouchCompetitive: v })}
              options={[{ v: true, label: t('common.on') }, { v: false, label: t('common.off') }]}
            />
          </Section>
        </>
      )}

      <Section title={`${t('host.players')} (${active.length}/10)`}>
        {active.map((p) => (
          <div key={p.id} className="flex items-center gap-3">
            <Avatar id={p.avatar} size="2.2rem" ring={p.id === room.hostId ? '#ffd23f' : undefined} />
            <div className="min-w-0 flex-1">
              <div className="truncate font-bold">
                {p.nickname} {p.id === me && <span className="text-white/50">({t('common.you')})</span>}
              </div>
              <div className="text-xs text-white/50">
                {p.isBot ? t('common.bot') : !p.connected ? t('tv.offline') : p.controller === 'touch' ? t('tv.touch') : p.calibrated ? t('phone.ready') : t('phone.notReady')}
              </div>
            </div>
            {p.id !== me && (
              <>
                {!p.isBot && (
                  <button className="rounded-lg bg-white/10 px-2 py-2 text-xs font-semibold" onClick={() => void send('host:transfer', { playerId: p.id })}>
                    👑 {t('host.makeHost')}
                  </button>
                )}
                <button className="rounded-lg bg-white/10 px-2 py-2 text-xs font-semibold" onClick={() => void send('host:remove', { playerId: p.id })}>
                  ✕
                </button>
              </>
            )}
          </div>
        ))}
        <div className="grid grid-cols-2 gap-2">
          <Btn onClick={() => void send('host:lock', { locked: !room.locked })}>{room.locked ? `🔓 ${t('host.unlock')}` : `🔒 ${t('host.lock')}`}</Btn>
          {inLobby && (
            <Btn testId="add-bot" onClick={() => void send('host:addBot')}>
              + {t('host.addBot')}
            </Btn>
          )}
        </div>
      </Section>

      <Section title={t('host.audio')}>
        {(['master', 'music', 'sfx', 'voice'] as const).map((k) => (
          <label key={k} className="flex items-center gap-3">
            <span className="w-20 text-sm text-white/70">{k === 'master' ? t('host.volume') : k === 'music' ? t('host.music') : k === 'sfx' ? t('host.sfx') : t('host.voices')}</span>
            <input
              type="range"
              min={0}
              max={1}
              step={0.05}
              defaultValue={s.audio[k]}
              className="flex-1 accent-[#ff2e63]"
              onChange={(e) => void send('host:audio', { [k]: Number(e.target.value) })}
            />
          </label>
        ))}
        <div className="grid grid-cols-2 gap-2">
          <Btn onClick={() => void send('host:audio', { musicOn: !s.audio.musicOn })}>
            {t('host.music')}: {s.audio.musicOn ? t('common.on') : t('common.off')}
          </Btn>
          <Btn onClick={() => void send('host:audio', { voiceOn: !s.audio.voiceOn })}>
            {t('host.voices')}: {s.audio.voiceOn ? t('common.on') : t('common.off')}
          </Btn>
        </div>
        <Seg label={t('host.language')} value={s.language} onChange={(v) => setting({ language: v })} options={LANGUAGES.map((l) => ({ v: l, label: translate(l, 'lang.name') }))} />
      </Section>

      <Btn
        tone="danger"
        onClick={() => {
          if (!confirmEnd) {
            setConfirmEnd(true);
            setTimeout(() => setConfirmEnd(false), 3000);
            return;
          }
          void send('host:endSession');
        }}
      >
        {confirmEnd ? t('host.confirmEnd') : t('host.endSession')}
      </Btn>
    </div>
  );
}
