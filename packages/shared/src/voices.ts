import type { CharacterId } from './types.js';
import type { VoiceBucket } from './categories.js';

export type VoiceCue = VoiceBucket | 'intro' | 'select' | 'ready' | 'victory' | 'tease' | 'elimination';

export interface VoiceLine {
  id: string;
  text: string;
}

type Pack = Record<VoiceCue, string[]>;

/**
 * Character voice scripts. Audio files are rendered by scripts/build-voices.py into
 * apps/web/public/assets/audio/voices/<character>/<id>.mp3. The audio engine picks
 * a random line per cue, never repeating the previous one when alternatives exist.
 */
const SCRIPTS: Record<CharacterId, Pack> = {
  luna: {
    intro: ["Hi! I'm Luna. Let's have some fun!", 'Luna here. Sun is out, game is on!'],
    select: ['Ooh, pick me!', 'Beach mode: on!', 'Yay, me!'],
    ready: ['Ready when you are!', "Let's go, let's go!"],
    tease: ['Come on, show me what you got!', "Don't be shy!"],
    low: ['Was that it?', 'That tickles!', 'Seriously?', 'Try again!', 'Aw, sweet. But no.'],
    medium: ['Aww!', 'Oh! Hey!', 'Nice one!', 'Okay, okay!', 'Ooh, not bad!'],
    high: ['Wow!', 'Oh my God!', 'Now we are talking!', 'Whoa, impressive!', 'Somebody has been practicing!'],
    legendary: ['Unbelievable!', "You're a legend!", 'We have a champion!', 'That was incredible!'],
    victory: ['Winner winner! Woo!', 'Party champion! Yay!'],
    elimination: ['Bye bye! See you at the beach!', 'Oops, you are out!'],
  },
  valentina: {
    intro: ["Valentina. Don't waste my time.", "I'm Valentina. Impress me."],
    select: ['Obviously.', 'Good taste.', 'Finally, someone with style.'],
    ready: ["Go on then. I'm waiting.", 'Whenever you are ready, darling.'],
    tease: ["I've seen better. Prove me wrong.", "Don't disappoint me."],
    low: ['Was that it?', 'Seriously?', 'Cute. Next.', 'Did you even try?', 'Come on!'],
    medium: ['Hey!', 'Okay, okay.', 'Not terrible.', 'Hmm, nice one.', 'Oh!'],
    high: ['Oh my God!', "Now we're talking.", 'Fine. That was impressive.', "You've been practicing!", 'Wow. Okay!'],
    legendary: ['Unbelievable.', "You're a legend. I'll admit it.", 'We have a champion!', 'That was incredible!'],
    victory: ['And the winner is. Not bad, darling.', 'A champion. Who knew?'],
    elimination: ['Bye.', "You're out. Don't cry."],
  },
  kira: {
    intro: ["Kira! Let's warm up and win!", "I'm Kira. Bring your A game!"],
    select: ['Game face on!', "Let's train!", 'Yes! Pick the athlete!'],
    ready: ['Three, two, one, go time!', 'Focus. Breathe. Swing!'],
    tease: ['Is that your warm up?', 'More control, champ!'],
    low: ['Was that a warm up?', 'Come on!', 'Try again!', 'That tickles!', 'Seriously? More focus!'],
    medium: ['Hey! Good form!', 'Nice one!', 'Okay, okay!', 'Oh! Solid!', 'Getting there!'],
    high: ['Wow! Great form!', 'Now we are talking!', 'Impressive!', "You've been practicing!", 'Oh my God, yes!'],
    legendary: ['Unbelievable!', "You're a legend!", 'New personal record! Champion!', 'That was incredible!'],
    victory: ['Gold medal! Champion!', 'Winner! Victory lap!'],
    elimination: ['Eliminated! Hit the showers!', "You're out! Good game!"],
  },
};

export function voiceLines(character: CharacterId, cue: VoiceCue): VoiceLine[] {
  return SCRIPTS[character][cue].map((text, i) => ({ id: `${cue}-${i + 1}`, text }));
}

export function allVoiceLines(character: CharacterId): VoiceLine[] {
  return (Object.keys(SCRIPTS[character]) as VoiceCue[]).flatMap((cue) => voiceLines(character, cue));
}

export const VOICE_CUES: VoiceCue[] = ['intro', 'select', 'ready', 'tease', 'low', 'medium', 'high', 'legendary', 'victory', 'elimination'];
