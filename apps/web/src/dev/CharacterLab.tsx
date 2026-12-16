import { useEffect, useRef, useState } from 'react';
import { CHARACTER_IDS, type CharacterId } from '@sma/shared';
import { CharacterStage, type StageView } from '../characters/CharacterStage';
import { detectQuality } from '../lib/quality';
import { makeT } from '../lib/i18n';
import { AudioEngine } from '../audio/engine';
import { ScoreReveal } from '../tv/TvApp';
import type { AttemptRecord } from '@sma/shared';

/**
 * /dev/stage: drives the character stage without a room, for art direction and visual QA.
 * Query: ?char=kira&view=gameplay&focus=none|<id>&react=<score>&ui=0&q=<tier>&motion=0
 */
export function CharacterLab() {
  const mount = useRef<HTMLDivElement>(null);
  const stageRef = useRef<CharacterStage | null>(null);
  const qs = new URLSearchParams(location.search);
  const [char, setChar] = useState<CharacterId>((qs.get('char') as CharacterId) ?? 'luna');
  const [ready, setReady] = useState(false);
  const [shown, setShown] = useState<AttemptRecord | null>(null);
  const t = makeT('en');
  const [audio] = useState(() => new AudioEngine());
  const ui = qs.get('ui') !== '0';

  useEffect(() => {
    const stage = new CharacterStage(mount.current!, detectQuality());
    stage.reducedMotion = qs.get('motion') === '0';
    stageRef.current = stage;
    (window as unknown as { __stage?: CharacterStage }).__stage = stage;
    let off = false;
    void (async () => {
      stage.setSelected(char);
      await stage.load();
      if (off) return;
      const focus = qs.get('focus');
      stage.setLobbyFocus(focus === 'none' || focus === null ? null : (focus as CharacterId), false);
      const view = (qs.get('view') as StageView) ?? 'lobby';
      if (view !== 'lobby') stage.setView(view, { instant: true });
      stage.start();
      setReady(true);
      document.body.dataset.ready = '1';
      const react = qs.get('react');
      if (react) {
        setTimeout(() => {
          stage.impact(Number(react) / 999);
          setTimeout(() => {
            stage.react(Number(react), 'lab');
            if (qs.get('score') !== '0') setShown({ attemptId: 'lab', playerId: 'lab', score: Number(react), outcome: 'scored', isRoomRecord: Number(react) >= 950, isPersonalBest: true } as unknown as AttemptRecord);
          }, 120);
        }, 300);
      }
    })();
    return () => {
      off = true;
      stage.dispose();
    };
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const s = stageRef.current;
  const btn = 'rounded-lg bg-white/15 px-3 py-1.5 text-sm font-semibold hover:bg-white/25';
  return (
    <div className="relative h-full w-full overflow-hidden bg-ink">
      <div ref={mount} className="absolute inset-0" />
      {shown && (
        <div className="tv-root pointer-events-none absolute inset-0">
          <div className="tv-safe">
            <div className="absolute right-0 top-[27%] flex w-[46%] justify-center">
              <ScoreReveal r={shown} t={t} audio={audio} onDone={() => undefined} />
            </div>
          </div>
        </div>
      )}
      {ui && ready && s && (
        <div className="absolute bottom-3 left-3 flex max-w-[95%] flex-wrap gap-2 rounded-xl bg-black/60 p-2">
          {CHARACTER_IDS.map((id) => (
            <button key={id} className={btn} onClick={() => (setChar(id), s.setLobbyFocus(id), s.setSelected(id))}>
              {id}
            </button>
          ))}
          <button className={btn} onClick={() => s.setLobbyFocus(null)}>
            attract
          </button>
          {(['lobby', 'gameplay', 'summary', 'victory'] as const).map((v) => (
            <button key={v} className={btn} onClick={() => s.setView(v)}>
              {v}
            </button>
          ))}
          <button className={btn} onClick={() => s.impact(0.7)}>
            impact
          </button>
          {[150, 520, 820, 965, 999].map((n) => (
            <button key={n} className={btn} onClick={() => (s.impact(n / 999), setTimeout(() => s.react(n, `lab-${Date.now()}`), 120))}>
              {n}
            </button>
          ))}
          <span className="self-center text-xs text-white/60">{char}</span>
        </div>
      )}
    </div>
  );
}
