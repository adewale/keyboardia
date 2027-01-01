import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { OfflineAudioContext } from 'node-web-audio-api';
import { describe, expect, it } from 'vitest';
import { hasCodecPriming, compensatedSampleStartOffset, measureDecodedLeadingSilenceSeconds } from '../src/audio/sample-onset';
import { conditionSample, type SampleConditioning } from '../src/audio/sample-conditioning';
import { shiftMp3Headroom } from '../scripts/mp3-headroom';
import { beforeRootTrims } from '../scripts/expression-calibration';
import { renderSampleGain } from './render-sample-gain';
import { analyzeDecodedSample, classifySampleIssues, DEFAULT_QUALITY_THRESHOLDS } from '../scripts/sample-quality-core';
import receipt from '../sample-pipeline/decode-repairs.json';

describe('sample conditioning', () => {
  it('preserves the mono waveform and keeps a nonzero stereo image', () => {
    const channels = [Float32Array.of(1, 0, -1), Float32Array.of(0, 1, 1)];
    const audio = { getChannelData: (i: number) => channels[i], numberOfChannels: 2, length: 3, sampleRate: 48000 };
    conditionSample(audio, { sideGain: 0.5 });
    expect([...channels[0]]).toEqual([0.75, 0.25, -0.5]);
    expect([...channels[1]]).toEqual([0.25, 0.75, 0.5]);
    expect(() => conditionSample(audio, { sideGain: 0 })).toThrow(/Invalid/);
    expect(() => conditionSample(audio, { sideGain: Number.NaN })).toThrow(/Invalid/);
    expect(() => conditionSample({ ...audio, numberOfChannels: 1 }, { sideGain: 0.5 })).toThrow(/stereo/);
  });

  it('rejects truncated or unsupported MPEG frames', () => {
    expect(() => shiftMp3Headroom(Buffer.from([0xff, 0xfb, 0x90, 0x00]), -1)).toThrow(/Truncated/);
    expect(() => shiftMp3Headroom(Buffer.alloc(300), -1)).toThrow(/Unsupported/);
  });

  const decoder = new OfflineAudioContext(1, 1, 44100);
  const root = path.resolve(import.meta.dirname, '../public/instruments');
  const originals = receipt.files;
  it('retains all forty original files and their fifty-eight measurements', () => {
    expect(new Set(originals.map(s => s.id + '/' + s.file)).size).toBe(40);
    expect(originals.flatMap(s => Object.keys(s.raw))).toHaveLength(58);
    expect(originals.filter(s => s.headroom)).toHaveLength(19);
  });
  it.each(originals)('verifies the raw and delivered $id/$file without a waiver', async entry => {
    const folder = path.join(root, entry.id);
    const text = readFileSync(path.join(folder, 'manifest.json'), 'utf8');
    const { bank, trimFor } = beforeRootTrims(entry.id, text);
    const manifest = JSON.parse(text) as {
      maxAdaptiveCodecDelay?: number;
      samples: { file: string; note: number; velocityMin?: number; conditioning?: SampleConditioning; gainDb?: number }[];
    };
    const sample = manifest.samples.find(s => s.file === entry.file);
    if (!sample) throw new Error(`Missing sample ${entry.file}`);
    const bytes = readFileSync(path.join(folder, entry.file));
    const original = entry.headroom ? shiftMp3Headroom(bytes, 1) : bytes;
    expect(createHash('sha256').update(original).digest('hex')).toBe(entry.sha256);
    if (entry.headroom) expect(shiftMp3Headroom(original, -1).equals(bytes)).toBe(true);

    // Pitch has an independent rendered-note check. These controls measure
    // the exact raw and conditioned signal exposed by the native decoder.
    const context = { instrumentId: entry.id, instrumentName: entry.id, file: entry.file, note: sample.note, pitched: false };
    const raw = await decoder.decodeAudioData(Uint8Array.from(original).buffer);
    const before = analyzeDecodedSample(context, raw);
    const rawIssues = classifySampleIssues(before, DEFAULT_QUALITY_THRESHOLDS);
    for (const [code, value] of Object.entries(entry.raw)) {
      expect(rawIssues.find(issue => issue.code === code)?.value).toBeCloseTo(value, 5);
    }
    const decoded = await decoder.decodeAudioData(Uint8Array.from(bytes).buffer);
    conditionSample(decoded, sample.conditioning);
    const start = compensatedSampleStartOffset(
      undefined, measureDecodedLeadingSilenceSeconds(decoded), hasCodecPriming(entry.file),
      manifest.maxAdaptiveCodecDelay,
    );
    const after = analyzeDecodedSample({ ...context, playbackStartOffsetMs: (start ?? 0) * 1_000 }, decoded);
    expect(classifySampleIssues(after, DEFAULT_QUALITY_THRESHOLDS)).toEqual([]);
    expect(after.durationSec).toBe(before.durationSec);
    expect(Math.abs(before.leadingSilenceMs - after.leadingSilenceMs)).toBeLessThan(1);
    expect(before.loudnessKMax).not.toBeNull();
    expect(after.loudnessKMax).not.toBeNull();
    // A codec repair must match the source before the musical balance trim.
    const repaired = bank.samples.find(s => s.file === entry.file)!;
    const difference = after.loudnessKMax! + (repaired.gainDb ?? 0) - before.loudnessKMax! - (entry.sourceGainDb ?? 0);
    expect(Math.abs(difference)).toBeLessThan(0.05);
    const played = analyzeDecodedSample(context, await renderSampleGain(decoded, sample.gainDb ?? 0));
    expect(played.loudnessKMax).not.toBeNull();
    const trim = played.loudnessKMax! - after.loudnessKMax! - (repaired.gainDb ?? 0);
    expect(trim).toBeCloseTo(trimFor(sample), 3);
  });
});
