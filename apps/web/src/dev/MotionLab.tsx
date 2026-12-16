import { useEffect, useMemo, useRef, useState } from 'react';
import { MotionDetector, StillnessCalibrator, toTuple, type AnalysisResult, type MotionSample, type MotionState } from '@sma/motion-engine';
import { scoreGesture } from '@sma/scoring-engine';
import { categoryFor } from '@sma/shared';
import { DeviceMotionSource, SimMotionSource, isSim, requestMotionPermission, type MotionSource } from '../phone/motion';

/**
 * Developer diagnostics (/dev/motion): live sensor graph, detector state, sample rate,
 * last gesture features and the local (non-authoritative) score preview. Optional
 * recording upload only with explicit consent, and only if the server enables it.
 */
export function MotionLab() {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [state, setState] = useState<MotionState>('DISABLED');
  const [rate, setRate] = useState(0);
  const [noise, setNoise] = useState<number | null>(null);
  const [last, setLast] = useState<{ r: AnalysisResult; score: number | null } | null>(null);
  const [caps, setCaps] = useState('');
  const [consent, setConsent] = useState(false);
  const [label, setLabel] = useState('medium');
  const [upload, setUpload] = useState<string | null>(null);
  const det = useMemo(() => new MotionDetector(), []);
  const history = useRef<{ t: number; lin: number; rot: number }[]>([]);
  const recording = useRef<MotionSample[]>([]);
  const src = useRef<MotionSource | null>(null);
  const sim = isSim();

  useEffect(() => {
    const offs = [
      det.on('state', (s) => setState(s)),
      det.on('sample', (p) => {
        history.current.push({ t: p.t, lin: p.linMag, rot: p.rotMag });
        if (history.current.length > 600) history.current.shift();
      }),
      det.on('gesture', ({ result }) => {
        const f = result.features!;
        const s = scoreGesture(f, { reactionMs: 400, windowMs: 12000, sensitivity: 1, refs: [] });
        setLast({ r: result, score: s.score });
        det.armPractice();
      }),
      det.on('rejected', ({ reason, features }) => setLast({ r: { valid: false, reason, features } as AnalysisResult, score: null })),
    ];
    let raf = 0;
    const draw = () => {
      raf = requestAnimationFrame(draw);
      const c = canvas.current;
      if (!c) return;
      const g = c.getContext('2d')!;
      const w = (c.width = c.clientWidth * devicePixelRatio);
      const h = (c.height = c.clientHeight * devicePixelRatio);
      g.fillStyle = '#160d1f';
      g.fillRect(0, 0, w, h);
      const hs = history.current;
      if (hs.length < 2) return;
      const t1 = hs.at(-1)!.t;
      const sx = (t: number) => w - ((t1 - t) / 5000) * w;
      const line = (key: 'lin' | 'rot', color: string, scale: number) => {
        g.strokeStyle = color;
        g.lineWidth = 2 * devicePixelRatio;
        g.beginPath();
        hs.forEach((p, i) => {
          const y = h - Math.min(1, p[key] / scale) * h * 0.95;
          if (i) g.lineTo(sx(p.t), y);
          else g.moveTo(sx(p.t), y);
        });
        g.stroke();
      };
      g.strokeStyle = '#ffffff22';
      for (const lvl of [6.5, 9, 30]) {
        const y = h - (lvl / 60) * h * 0.95;
        g.beginPath();
        g.moveTo(0, y);
        g.lineTo(w, y);
        g.stroke();
      }
      line('rot', '#b78cff', 1200);
      line('lin', '#ff2e63', 60);
    };
    draw();
    return () => {
      offs.forEach((o) => o());
      cancelAnimationFrame(raf);
      src.current?.stop();
      det.dispose();
    };
  }, [det]);

  const start = async () => {
    if (!sim) {
      const p = await requestMotionPermission();
      if (p !== 'granted') {
        setCaps(`permission: ${p}`);
        return;
      }
    }
    const s = sim ? new SimMotionSource() : new DeviceMotionSource();
    src.current = s;
    const still = new StillnessCalibrator();
    let n = 0;
    let t0 = 0;
    s.start((x) => {
      if (n === 0) {
        t0 = x.t;
        setCaps(`linear: ${!!x.lin}  gravity: ${!!x.acc}  rotation: ${!!x.rot}`);
      }
      n++;
      if (n % 60 === 0) setRate(Math.round((n * 1000) / (x.t - t0)));
      const r = still.push(x);
      if (r.ok && noise === null) setNoise(r.noiseFloor);
      if (consent) recording.current.push(x);
      det.push(x);
    });
    det.armPractice();
  };

  const send = async () => {
    const samples = recording.current.slice(-12000).map(toTuple);
    const r = await fetch('/api/recordings', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ consent: true, device: navigator.userAgent.slice(0, 200), label, samples }),
    });
    setUpload(r.ok ? 'uploaded' : r.status === 404 ? 'recording disabled on this server' : `error ${r.status}`);
    recording.current = [];
  };

  const f = last?.r.features;
  return (
    <div className="mx-auto flex max-w-xl flex-col gap-3 p-4 font-mono text-sm">
      <h1 className="font-display text-2xl">Motion diagnostics</h1>
      <div className="flex gap-2">
        <button onClick={() => void start()} className="rounded-xl bg-hot px-4 py-3 font-bold">
          Start sensors {sim && '(sim)'}
        </button>
        {sim && (
          <button onClick={() => (src.current as SimMotionSource | null)?.swing('medium')} className="rounded-xl bg-white/10 px-4 py-3 font-bold">
            sim swing
          </button>
        )}
      </div>
      <canvas ref={canvas} className="h-48 w-full rounded-xl" />
      <div className="grid grid-cols-2 gap-1">
        <div>state: {state}</div>
        <div>rate: {rate} Hz</div>
        <div>noise floor: {noise ?? '…'}</div>
        <div>{caps}</div>
      </div>
      {last && (
        <div className="rounded-xl bg-white/6 p-3">
          <div className="mb-1 font-bold">
            {last.r.valid ? `valid · local preview ${last.score} (${categoryFor(last.score ?? 0).id})` : `rejected: ${last.r.reason}`}
          </div>
          {f && (
            <div className="grid grid-cols-2 gap-x-3 text-xs text-white/75">
              {Object.entries(f).map(([k, v]) => (
                <div key={k}>
                  {k}: {typeof v === 'number' ? Math.round(v * 100) / 100 : String(v)}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
      <div className="rounded-xl bg-white/6 p-3">
        <label className="flex items-center gap-2">
          <input type="checkbox" checked={consent} onChange={(e) => setConsent(e.target.checked)} />I agree to upload anonymous motion samples from this page for calibration research.
        </label>
        {consent && (
          <div className="mt-2 flex gap-2">
            <input value={label} onChange={(e) => setLabel(e.target.value)} className="flex-1 rounded bg-white/10 px-2" />
            <button onClick={() => void send()} className="rounded bg-white/15 px-3 py-1">
              upload
            </button>
          </div>
        )}
        {upload && <div className="mt-1 text-xs">{upload}</div>}
      </div>
      <p className="text-xs text-white/50">Local preview scores here are not authoritative; in-game scores are computed on the server.</p>
    </div>
  );
}
