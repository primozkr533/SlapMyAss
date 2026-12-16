import { useMemo } from 'react';
import { detectLanguage, makeT } from './lib/i18n';
import { Logo } from './ui/Logo';

/** Landing: big TVs go to the TV screen, phones to the join flow. */
export function Home() {
  const t = useMemo(() => makeT(detectLanguage()), []);
  const phone = matchMedia('(pointer: coarse)').matches && Math.min(screen.width, screen.height) < 600;
  return (
    <div className="flex min-h-full flex-col items-center justify-center gap-8 px-6 text-center" style={{ background: 'radial-gradient(ellipse at top, #2a1638, #0b0710 70%)' }}>
      <Logo size="min(22vw, 7rem)" />
      <p className="max-w-md text-lg text-white/75">{t('brand.tagline')}</p>
      <div className="flex w-full max-w-sm flex-col gap-3">
        <a href="/tv" className={`min-h-14 rounded-2xl px-6 py-4 text-xl font-bold ${phone ? 'bg-white/10' : 'bg-hot shadow-[0_0_24px_rgba(255,46,99,.45)]'}`}>
          📺 Open on TV
        </a>
        <a href="/join" className={`min-h-14 rounded-2xl px-6 py-4 text-xl font-bold ${phone ? 'bg-hot shadow-[0_0_24px_rgba(255,46,99,.45)]' : 'bg-white/10'}`}>
          📱 {t('phone.join')}
        </a>
        <a href="/demo" className="text-sm text-white/50 underline">
          {t('tv.demo')}
        </a>
      </div>
      <p className="max-w-md text-xs text-white/40">{t('phone.age')}</p>
    </div>
  );
}
