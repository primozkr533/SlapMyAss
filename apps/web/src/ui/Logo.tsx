/** Wordmark: stacked "SLAP MY ASS" in Anton with a hand-swipe streak. */
export function Logo({ size = '1em', glow = true }: { size?: string; glow?: boolean }) {
  return (
    <div className="font-display relative inline-block select-none leading-[0.82]" style={{ fontSize: size }}>
      <div className="text-stroke" style={{ color: '#fff', textShadow: glow ? '0 0 0.2em rgb(255 46 99 / .7)' : undefined }}>
        SLAP
      </div>
      <div className="flex items-baseline gap-[0.12em]">
        <span className="text-stroke" style={{ color: '#ffd23f', fontSize: '0.62em', transform: 'translateY(-0.08em) rotate(-6deg)', display: 'inline-block' }}>
          MY
        </span>
        <span className="text-stroke" style={{ color: '#ff2e63', textShadow: glow ? '0 0 0.25em rgb(255 46 99 / .8)' : undefined }}>
          ASS
        </span>
      </div>
      <svg viewBox="0 0 100 20" className="absolute" style={{ left: '-8%', top: '38%', width: '116%', height: '0.3em', opacity: 0.85 }} aria-hidden>
        <path d="M2 16 C 30 2, 70 2, 98 10" stroke="#3fe0d0" strokeWidth="3" fill="none" strokeLinecap="round" strokeDasharray="4 6" />
      </svg>
    </div>
  );
}
