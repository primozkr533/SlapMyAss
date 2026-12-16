import type { CharacterId } from './types.js';

/**
 * Character asset manifests. Adding a character = adding a manifest + its asset folder;
 * the game engine never references a concrete character.
 */
export interface CharacterManifest {
  id: CharacterId;
  name: string;
  age: number; // fictional adult, 25-35
  taglineKey: string;
  theme: 'tropical' | 'nightlife' | 'fitness';
  personality: 'playful' | 'sarcastic' | 'competitive';
  /**
   * Folder of the illustrated character art (idle, selected, back, reaction-* WebP), listed in
   * apps/web/public/assets/characters/manifest.json. Render alignment lives in the web app.
   */
  art: string;
  voicePack: string;
  /** primary: main brand colour, secondary: supporting colour, accent: highlight, glow: light colour. */
  palette: { primary: string; secondary: string; accent: string; glow: string };
}

const base = (id: CharacterId) => ({
  art: `/assets/characters/${id}/`,
  voicePack: `/assets/audio/voices/${id}/`,
});

export const CHARACTERS: Record<CharacterId, CharacterManifest> = {
  luna: {
    id: 'luna',
    name: 'LUNA',
    age: 27,
    taglineKey: 'char.luna.tagline',
    theme: 'tropical',
    personality: 'playful',
    ...base('luna'),
    // Warm red, coral and gold.
    palette: { primary: '#FF3D55', secondary: '#FF7A59', accent: '#FFCF5A', glow: '#FF6A4D' },
  },
  valentina: {
    id: 'valentina',
    name: 'VALENTINA',
    age: 31,
    taglineKey: 'char.valentina.tagline',
    theme: 'nightlife',
    personality: 'sarcastic',
    ...base('valentina'),
    // Electric blue and violet.
    palette: { primary: '#4D7CFF', secondary: '#8B4DFF', accent: '#A9D4FF', glow: '#5B6BFF' },
  },
  kira: {
    id: 'kira',
    name: 'KIRA',
    age: 29,
    taglineKey: 'char.kira.tagline',
    theme: 'fitness',
    personality: 'competitive',
    ...base('kira'),
    // Emerald green and turquoise.
    palette: { primary: '#12C98A', secondary: '#1FD8D0', accent: '#B4FFE0', glow: '#19E0A8' },
  },
};

export const CHARACTER_LIST: CharacterManifest[] = [CHARACTERS.luna, CHARACTERS.valentina, CHARACTERS.kira];
