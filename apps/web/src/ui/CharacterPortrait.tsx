import { CHARACTERS, type CharacterId } from '@sma/shared';
import { thumbUrl } from '../characters/assets';
import type { Pose } from '../characters/types';

/**
 * Small character illustration for the phone controller: a 240x360 thumbnail (about 20 KB,
 * 0.35 MB decoded) on a character-coloured stage gradient. `crop` frames head and torso.
 */
export function CharacterPortrait({
  id,
  pose = 'idle',
  height,
  crop = false,
  active = true,
  className = '',
}: {
  id: CharacterId;
  pose?: Pose;
  height: string;
  crop?: boolean;
  active?: boolean;
  className?: string;
}) {
  const m = CHARACTERS[id];
  return (
    <div
      className={`relative overflow-hidden ${className}`}
      style={{
        height,
        aspectRatio: crop ? '1 / 1' : '2 / 3',
        background: active
          ? `radial-gradient(80% 70% at 50% 35%, ${m.palette.primary}cc 0%, ${m.palette.secondary}55 45%, transparent 75%), linear-gradient(180deg, #1a1024, #0b0710)`
          : 'linear-gradient(180deg, #1a1024, #0b0710)',
        transition: 'background 300ms ease',
      }}
      data-testid={`portrait-${id}`}
    >
      <img
        src={thumbUrl(id, pose)}
        alt={m.name}
        loading="lazy"
        decoding="async"
        draggable={false}
        className="absolute left-1/2 max-w-none -translate-x-1/2 select-none"
        style={crop ? { top: '-4%', height: '230%' } : { top: 0, height: '100%' }}
        onError={(e) => ((e.target as HTMLImageElement).style.visibility = 'hidden')}
      />
    </div>
  );
}
