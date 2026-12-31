import { describe, expect, it } from 'vitest';
import { findingDelta } from '../scripts/sample-finding-delta';

type Report = Parameters<typeof findingDelta>[0];

function audit(cents: number, file = 'source-0044.m4a', instrumentId = 'finger-bass'): Report {
  const flagged = Math.abs(cents) > 10;
  return {
    version: 1, baselineSha256: null, evaluatorBundleSha256: 'a'.repeat(64), waivedIssues: [],
    thresholds: { minPitchConfidence: 0.52, pitchReviewCents: 10, rangeOverextensionSemitones: 6 },
    totals: { waivedIssues: 0, errors: 0, reviewFlags: Number(flagged), samples: 1 },
    issues: flagged ? [{ instrumentId, code: 'PITCH_DEVIATION', file, value: cents, threshold: 10 }] : [],
    instruments: [{ id: instrumentId, rangeOverextensions: 0 }],
    samples: [{
      instrumentId, file, note: 45, durationSec: 2, sampleRate: 44100, channels: 1, peak: 0.7, rmsDb: -12,
      pitch: { method: 'correlation', confidence: 0.91, foldedCents: cents, rawCents: cents,
        midi: 45 + cents / 100, frequencyHz: 110 * 2 ** (cents / 1200) },
    }],
  };
}

describe('three-way instrument findings', () => {
  it('credits the evaluator only when the original audio passes with it', () => {
    const before = audit(14);
    before.evaluatorBundleSha256 = 'b'.repeat(64);
    const delta = findingDelta(before, audit(4), audit(4));
    expect(delta.counts).toEqual({ 'analyzer-improved': 1 });
    expect(delta.findings[0].control).toMatchObject({ value: 4, method: 'correlation' });
  });

  it('tracks an exchanged take even when the replacement is still flagged', () => {
    const next = 'source-0041.m4a';
    const fixed = findingDelta(audit(14), audit(16), audit(3, next));
    expect(fixed.findings[0]).toMatchObject({
      originalFile: 'source-0044.m4a', deliveredFile: next, status: 'audio-changed', after: { value: 3 },
    });
    const open = findingDelta(audit(14), audit(16), audit(12, next));
    expect(open.counts).toEqual({ unresolved: 1 });
    expect(() => findingDelta(audit(14), audit(16), audit(3, next, 'piano'))).toThrow(/Missing delivered/);
  });

  it('records delivery changes separately even if the new analyzer cleared the original', () => {
    const revised = audit(2);
    revised.samples[0].peak = 0.6;
    for (const [after, audioChange] of [
      [audit(8), null], [audit(2), 'playback-pitch'], [audit(2, 'source-0041.m4a'), 'take-exchange'],
      [revised, 'decoded-source'],
    ] as const) {
      const delta = findingDelta(audit(14), audit(8), after);
      expect(delta.findings[0]).toMatchObject({ status: 'analyzer-improved', audioChange });
    }
  });

  it('counts newly detectable findings separately from regressions', () => {
    const before = audit(0);
    before.samples[0].pitch.confidence = 0;
    before.samples[0].pitch.foldedCents = null;
    expect(findingDelta(before, audit(14), audit(2)).counts).toEqual({ 'new-finding-fixed': 1 });
    expect(findingDelta(before, audit(14), audit(15)).counts).toEqual({ 'new-unresolved': 1 });
    expect(findingDelta(audit(2), audit(2), audit(13)).counts).toEqual({ regression: 1 });
  });

  it('retains a smaller range overextension as unresolved', () => {
    function range(value: number) {
      const report = audit(1);
      report.instruments[0].rangeOverextensions = report.totals.reviewFlags = 1;
      report.issues.push({ instrumentId: 'finger-bass', code: 'RANGE_OVEREXTENSION',
        file: 'manifest.json', threshold: 6, value });
      return report;
    }
    expect(findingDelta(range(12), range(12), range(10)).findings[0]).toMatchObject({
      status: 'unresolved', before: { value: 12 }, after: { value: 10 },
    });
    const fixed = audit(1);
    fixed.instruments[0].rangeOverextensionSemitones = 4;
    expect(findingDelta(range(10), range(10), fixed).findings[0]).toMatchObject({
      status: 'audio-changed', after: { value: 4 },
    });
    fixed.instruments[0].rangeOverextensionSemitones = 7;
    expect(() => findingDelta(range(10), range(10), fixed)).toThrow(/Range disagrees/);
  });

  it('rejects mismatched audits, missing mappings, suppressed flags and lost evidence', () => {
    const reject = (mutate: (report: Report) => void, message: RegExp) => {
      const after = audit(2);
      mutate(after);
      expect(() => findingDelta(audit(14), audit(15), after)).toThrow(message);
    };
    reject(r => r.thresholds.pitchReviewCents++, /Thresholds/);
    reject(r => r.evaluatorBundleSha256 = 'b'.repeat(64), /fingerprints/);
    reject(r => r.baselineSha256 = 'c'.repeat(64), /unwaived/);
    reject(r => r.waivedIssues.push({}), /unwaived/);
    reject(r => r.samples[0].velocityMin = 12, /Missing delivered/);
    reject(r => r.samples[0].pitch.foldedCents = 19, /disagrees/);
    reject(r => r.samples[0].pitch.foldedCents = null, /confident/);
    reject(r => r.samples[0].pitch.confidence = 0.51, /confident/);
    const wrongControl = audit(14);
    wrongControl.samples[0].durationSec += 1;
    expect(() => findingDelta(audit(14), wrongControl, audit(2))).toThrow(/Control subject/);
  });
});
