import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import './styles.css';
import { Home } from './Home';

const TvApp = lazy(() => import('./tv/TvApp').then((m) => ({ default: m.TvApp })));
const PhoneApp = lazy(() => import('./phone/PhoneApp').then((m) => ({ default: m.PhoneApp })));
const MotionLab = lazy(() => import('./dev/MotionLab').then((m) => ({ default: m.MotionLab })));
const CharacterLab = lazy(() => import('./dev/CharacterLab').then((m) => ({ default: m.CharacterLab })));

/** Path routing: / home, /tv TV screen, /demo TV demo, /j/CODE and /join phone, /dev/* diagnostics. */
function route() {
  const p = location.pathname;
  if (p === '/tv') return <TvApp />;
  if (p === '/demo') return <TvApp demo />;
  if (p.startsWith('/j/') || p === '/join' || p === '/play') return <PhoneApp />;
  if (p === '/dev/motion') return <MotionLab />;
  if (p === '/dev/stage') return <CharacterLab />;
  return <Home />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <Suspense fallback={<div className="flex h-full items-center justify-center text-white/50">…</div>}>{route()}</Suspense>
  </StrictMode>,
);
