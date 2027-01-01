import { beforeCoverage } from './sample-modeled-roots';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import sax from '../sample-pipeline/remediation-receipts/sax-roots.json';
import repairs from '../sample-pipeline/decode-repairs.json';
import playback from '../sample-pipeline/remediation-receipts/playback-calibrations.json';
import { shiftMp3Headroom } from './mp3-headroom';

const digest = (bytes: Buffer) => createHash('sha256').update(bytes).digest('hex');

// Follow one additional, independently recorded delivery revision. Older
// decisions still have to match the exact manifest and waveforms they judged.
export function beforePlaybackCalibration(id: string, deliveredManifest: string): string {
  if (playback.version !== 1 || playback.claim !== 'objective-playback-calibration' ||
      playback.perceptualPreferenceClaimed !== false || playback.sourceCommit !== repairs.sourceCommit) {
    throw new Error('Invalid objective playback calibration receipt');
  }
  deliveredManifest = beforeCoverage(id, deliveredManifest);
  const revision = playback.instruments.find(entry => entry.id === id);
  if (!revision) return deliveredManifest;
  if (revision.manifestSha256 !== deliveredManifest) throw new Error(`${id}: unrecorded manifest change`);
  return revision.previousManifestSha256;
}

export function originalRecordingHash(id: string, file: string): string {
  const bytes = readFileSync(path.resolve('public/instruments', id, file));
  // The alternate recording replaces one soft layer only. Retain and
  // validate the exact earlier AAC bytes used in the listening comparison.
  const swapped = sax.replacement;
  if (id === sax.id && file === swapped.file) {
    const previous = readFileSync(path.resolve('sample-pipeline/evidence', id, swapped.previousFile));
    if (digest(bytes) !== swapped.deliverySha256 || digest(previous) !== swapped.previousSha256) {
      throw new Error(`${id}/${file}: recording exchange does not match the receipt`);
    }
    return swapped.previousSha256;
  }
  const revision = playback.instruments.find(entry => entry.id === id);
  const headroom = revision?.headroom.find(entry => entry.file === file);
  if (!headroom) return digest(bytes);
  const source = repairs.files.find(entry => entry.id === id && entry.file === file && entry.headroom);
  const original = shiftMp3Headroom(bytes, 1);
  if (!source || digest(bytes) !== headroom.deliverySha256 || digest(original) !== source.sha256) {
    throw new Error(`${id}/${file}: invalid gain change or source mismatch`);
  }
  return source.sha256;
}
