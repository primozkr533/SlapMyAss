import type { AvatarId } from '@sma/shared';

const COLORS: Record<AvatarId, string> = {
  bolt: '#ffd23f',
  crown: '#ffb347',
  flame: '#ff6a1f',
  star: '#fff07a',
  heart: '#ff2e63',
  dice: '#e8e8f0',
  rocket: '#3fe0d0',
  cherry: '#ff4f7b',
  diamond: '#8fe3ff',
  moon: '#b78cff',
  cactus: '#7cffb2',
  disco: '#d0d6ff',
};

/** Simple vector glyphs (24x24 viewBox) — no emoji, so TVs render them consistently. */
const GLYPHS: Record<AvatarId, string> = {
  bolt: 'M13 2 4 14h7l-1 8 9-12h-7z',
  crown: 'M3 8l4.5 4L12 5l4.5 7L21 8l-2 11H5z',
  flame: 'M12 2c1 4 6 6 6 12a6 6 0 0 1-12 0c0-3 2-5 3-6 0 2 1 3 2 3 0-4-1-6 1-9z',
  star: 'M12 2l3 7 7 .6-5.4 4.6L18.2 22 12 18l-6.2 4 1.6-7.8L2 9.6 9 9z',
  heart: 'M12 21s-8-5.2-8-11a4.5 4.5 0 0 1 8-2.8A4.5 4.5 0 0 1 20 10c0 5.8-8 11-8 11z',
  dice: 'M5 4h14a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V5a1 1 0 0 1 1-1zm3 3.2a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zm8 0a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zM12 10.7a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zm-4 3.5a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6zm8 0a1.3 1.3 0 1 0 0 2.6 1.3 1.3 0 0 0 0-2.6z',
  rocket: 'M12 2c3 2 5 6 5 10l2 3-3 1-1 2H9l-1-2-3-1 2-3c0-4 2-8 5-10zm0 6a2 2 0 1 0 0 4 2 2 0 0 0 0-4zM10 20h4l-2 3z',
  cherry: 'M7 14a4 4 0 1 0 0 8 4 4 0 0 0 0-8zm10-1a4 4 0 1 0 0 8 4 4 0 0 0 0-8zM8 14c1-5 4-9 9-11l.6 1c-4 2-6.6 5.5-7.4 10zm8.4-.6C16 10 15.2 7 14 5l1-.4c1.3 2.2 2.1 5.2 2.4 8.7z',
  diamond: 'M6 3h12l4 6-10 13L2 9zm1.2 2L5 8.6h4.2L11 5zm9.6 0H13l1.8 3.6H19zM5.4 10.4l5.4 7-2-7zm7.8 7 5.4-7h-3.4z',
  moon: 'M15 2a10 10 0 1 0 7 15A8 8 0 0 1 15 2z',
  cactus: 'M10 22V6a2 2 0 0 1 4 0v16zm-1-9H7a2 2 0 0 1-2-2V8a1 1 0 0 1 2 0v3h2zm6 2h2V10a1 1 0 0 1 2 0v4a2 2 0 0 1-2 2h-2z',
  disco: 'M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18zM12 3v18M3 12h18M5.5 6.5c4 2 9 2 13 0M5.5 17.5c4-2 9-2 13 0',
};

export function Avatar({ id, size = '2.2em', ring }: { id: AvatarId; size?: string; ring?: string }) {
  const stroke = id === 'disco';
  return (
    <span
      className="inline-flex shrink-0 items-center justify-center rounded-full"
      style={{
        width: size,
        height: size,
        background: `radial-gradient(circle at 30% 25%, ${COLORS[id]}55, #1c1028 70%)`,
        boxShadow: ring ? `0 0 0 0.12em ${ring}` : `inset 0 0 0 0.06em ${COLORS[id]}66`,
      }}
    >
      <svg viewBox="0 0 24 24" style={{ width: '58%', height: '58%' }} aria-hidden>
        <path d={GLYPHS[id]} fill={stroke ? 'none' : COLORS[id]} stroke={stroke ? COLORS[id] : 'none'} strokeWidth={stroke ? 1.6 : 0} fillRule="evenodd" />
      </svg>
    </span>
  );
}
