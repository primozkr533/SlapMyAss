/**
 * Renders the character voice packs offline with Piper TTS (https://github.com/rhasspy/piper).
 *
 *   pip install piper-tts
 *   download en-us-libritts-high.onnx(.json) (CC BY 4.0, LibriTTS) into $VOICES_DIR/libritts-high/
 *   tsx scripts/build-voices.ts
 *
 * Output: apps/web/public/assets/audio/voices/<character>/<cue>-<n>.mp3 + manifest.json.
 * Each character uses a different LibriTTS speaker with its own pacing and a light
 * per-character EQ so the three voices are distinct. See docs/ASSET_LICENSES.md.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { VOICE_CUES, voiceLines, type CharacterId } from '../packages/shared/src/index.js';

const VOICES_DIR = process.env.VOICES_DIR ?? '/tmp/voices';
const MODEL = `${VOICES_DIR}/libritts-high/en-us-libritts-high.onnx`;
const OUT = 'apps/web/public/assets/audio/voices';

const CAST: Record<CharacterId, { speaker: number; length: number; filter: string }> = {
  // Bright, fast, playful.
  luna: { speaker: 12, length: 0.92, filter: 'asetrate=22050*1.02,aresample=22050,atempo=0.98,treble=g=2' },
  // Lower, slower, dry delivery.
  valentina: { speaker: 228, length: 1.08, filter: 'bass=g=2,treble=g=1' },
  // Energetic, punchy.
  kira: { speaker: 396, length: 0.9, filter: 'acompressor=threshold=-18dB:ratio=3,treble=g=1.5' },
};

const manifest: Record<string, Record<string, { id: string; file: string; text: string }[]>> = {};
for (const [id, cast] of Object.entries(CAST) as [CharacterId, (typeof CAST)[CharacterId]][]) {
  const dir = `${OUT}/${id}`;
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  manifest[id] = {};
  for (const cue of VOICE_CUES) {
    manifest[id][cue] = [];
    for (const line of voiceLines(id, cue)) {
      const wav = `/tmp/voice-${id}-${line.id}.wav`;
      execFileSync('piper', ['-m', MODEL, '-s', String(cast.speaker), '--length-scale', String(cast.length), '--sentence-silence', '0.05', '-f', wav], { input: line.text, stdio: ['pipe', 'ignore', 'ignore'] });
      const mp3 = `${dir}/${line.id}.mp3`;
      execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-i', wav, '-af', `${cast.filter},silenceremove=start_periods=1:start_threshold=-45dB,loudnorm=I=-16:TP=-1.5`, '-ac', '1', '-ar', '44100', '-b:a', '64k', mp3]);
      rmSync(wav);
      manifest[id][cue].push({ id: line.id, file: `/assets/audio/voices/${id}/${line.id}.mp3`, text: line.text });
    }
  }
  console.log('voice pack', id, Object.values(manifest[id]).flat().length, 'lines');
}
writeFileSync(`${OUT}/manifest.json`, JSON.stringify(manifest, null, 1));
