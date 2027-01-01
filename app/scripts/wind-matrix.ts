/**
 * Descriptive follow-up to the independently verified dry matrix.
 *   node --import tsx scripts/wind-matrix.ts [matrix.json] [pcm-directory]
 *   node --import tsx scripts/wind-matrix.ts --recordings [public/instruments]
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { auditWindRecordings } from './audit-wind-expression';
import {
  buildDryPcmMatrixPlan, MATRIX_SCHEMA_VERSION, matrixPlanSha256, qualityProfileSha256,
  readPcmArtifact, validateCapture, validateMatrixCoverage, validateMatrixProvenance,
  type DryPcmCapture, type DryPcmMatrixCase, type DryPcmMatrixReport,
} from './instrument-quality-matrix';
import {
  INSTRUMENT_QUALITY_PROFILES as profiles, INSTRUMENT_QUALITY_PROFILE_BY_ID as byId,
  type InstrumentQualityProfile,
} from './instrument-quality-profiles';
import { analyzeWindExpression, type WindExpression } from './wind-expression';

// A strong periodicity can be a bar mode, a shared divisor of several
// oscillators or a moving filter resonance. Leave pitch to the matrix's
// dedicated estimators, retaining the envelope and centroid here.
const complex = new Set([
  'sampled:vibraphone', 'sampled:marimba', 'sampled:kalimba', 'sampled:steel-drums',
  'synth:vibes', 'synth:bell', 'tone:fm-bell', 'tone:am-bell',
  'chord', 'synth:hoover', 'synth:organphase', 'advanced:sub-bass', 'tone:duo-lead',
  'synth:stab', 'synth:wobble', 'advanced:wobble-bass',
  'synth:supersaw', 'synth:hypersaw', 'advanced:supersaw',
]);

function summarizeNote(profile: InstrumentQualityProfile, f: WindExpression, cents = 0) {
  const { attackMs, sustainMs, spectralCentroidHz } = f;
  const envelope = { attackMs, sustainMs, spectralCentroidHz };
  const reason = profile.pitchMode !== 'tonal' ? profile.pitchMode
    : complex.has(profile.id) ? 'complex-spectrum'
    : f.pitchMedianCents === null ? 'insufficient-periodicity' : null;
  if (reason || f.pitchMedianCents === null) return { ...envelope, reason, pitch: null };
  const { initialPitchCents, initialRootRelativeDb, pitchSettleMs, pitchMedianCents,
    pitchSpreadCents, pitchDriftCents, pitchConfidence, noiseFraction,
    vibratoRateHz, vibratoDepthCents, vibratoConfidence } = f;
  const raw = pitchMedianCents + cents;
  const medianRelativeCents = profile.pitchReference === 'fundamental-one-octave-below' ? raw + 1200
    : profile.pitchReference === 'harmonic-pitch-class' ? raw - 1200 * Math.round(raw / 1200) : raw;
  return { ...envelope, reason, pitch: { initialPitchCents, initialRootRelativeDb, pitchSettleMs,
    pitchMedianCents, medianRelativeCents, pitchSpreadCents, pitchDriftCents, pitchConfidence,
    noiseFraction, vibratoRateHz, vibratoDepthCents, vibratoConfidence } };
}

export function measureCase(c: DryPcmMatrixCase, capture: DryPcmCapture) {
  validateCapture(capture, c);
  const profile = byId.get(c.instrumentId);
  if (!profile) throw Error('Unknown instrument ' + c.instrumentId);
  if (c.family === 'polyphony' || c.notes.length !== 1) return null;
  const note = c.notes[0];
  // Restrict the hold to key-down time. Release and retriggers are measured
  // separately in the dry matrix and would bias sustain and drift.
  const start = Math.round(note.startSeconds * capture.sampleRate);
  const end = Math.round((note.startSeconds + note.gateSeconds) * capture.sampleRate);
  const [left, right] = capture.channels;
  const mono = left.slice(start, end);
  if (right) for (let i = 0; i < mono.length; i++) mono[i] = (mono[i] + right[start + i]) / 2;
  return summarizeNote(profile, analyzeWindExpression(mono, capture.sampleRate, note.targetMidi));
}

type Measurement = ReturnType<typeof measureCase>;

function stats(rows: readonly Measurement[]) {
  return {
    cases: rows.length,
    multiNote: rows.filter(r => !r).length,
    envelopes: rows.filter(r => r && r.attackMs !== null).length,
    centroids: rows.filter(r => r && r.spectralCentroidHz !== null).length,
    pitchTracks: rows.filter(r => r?.pitch).length,
    insufficientPeriodicity: rows.filter(r => r?.reason === 'insufficient-periodicity').length,
    vibratoFits: rows.filter(r => r?.pitch?.vibratoRateHz != null).length,
  };
}

export function measureMatrix(report: DryPcmMatrixReport, pcmDirectory: string) {
  const plan = buildDryPcmMatrixPlan();
  if (report.schemaVersion !== MATRIX_SCHEMA_VERSION || !report.complete ||
    report.claim !== 'dry-post-track-technical-evidence' || report.profileCount !== profiles.length ||
    report.expectedCaseCount !== plan.length || report.capturedCaseCount !== plan.length ||
    report.profileSha256 !== qualityProfileSha256() || report.planSha256 !== matrixPlanSha256(plan)) {
    throw Error('Expected a complete dry matrix for the current profiles and plan');
  }
  validateMatrixProvenance(report.provenance);
  validateMatrixCoverage(plan, report.results);
  const results = new Map(report.results.map(r => [r.caseId, r]));
  const cases = plan.map(c => {
    const result = results.get(c.id)!;
    if (result.instrumentId !== c.instrumentId || result.family !== c.family || result.variant !== c.variant) {
      throw Error(c.id + ' matrix case identity mismatch');
    }
    return { id: c.id, instrumentId: c.instrumentId, family: c.family, pcmSha256: result.pcmSha256,
      measurement: measureCase(c, readPcmArtifact(pcmDirectory, result)) };
  });
  const instruments = profiles.map(({ id, role, pitchReference }) => {
    const rows = cases.filter(c => c.instrumentId === id);
    return { id, role, pitchReference, ...stats(rows.map(r => r.measurement)), cases: rows };
  });
  const roles = [...new Set(profiles.map(p => p.role))].map(role => ({
    role, ...stats(cases.filter(c => byId.get(c.instrumentId)!.role === role).map(r => r.measurement)),
  }));
  const families = [...new Set(plan.map(c => c.family))].map(family => ({
    family, ...stats(cases.filter(c => c.family === family).map(r => r.measurement)),
  }));
  return { provenance: report.provenance, total: stats(cases.map(r => r.measurement)), roles, families, instruments };
}

async function measureBanks(directory: string) {
  const banks = [];
  for (const p of profiles.filter(p => p.id.startsWith('sampled:') && p.pitchMode === 'tonal')) {
    for (const rate of [44100, 48000]) {
      const { recordings, instrumentId, sampleRate, manifestSha256, coverage } =
        await auditWindRecordings(join(directory, p.id.slice('sampled:'.length)), rate);
      const rows = recordings.map(r => ({
        file: r.file, note: r.note, velocityMin: r.velocityMin, velocityMax: r.velocityMax,
        variant: r.variant, sha256: r.sha256,
        // As in auditWindRecordings, this is a projected median. Individual
        // adjustments must also pass the independent rendered tuning check.
        measurement: summarizeNote(p, r, (r.tunedMedianCents ?? 0) - (r.pitchMedianCents ?? 0)),
      }));
      banks.push({ instrumentId, sampleRate, pitchReference: p.pitchReference, manifestSha256,
        coverage, ...stats(rows.map(r => r.measurement)), recordings: rows });
    }
  }
  return banks;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const base = 'reports/instrument-quality/dry-pcm-matrix';
  const [input = base + '.json', directory] = process.argv.slice(2);
  const report = input === '--recordings' ? await measureBanks(directory ?? 'public/instruments')
    : measureMatrix(JSON.parse(readFileSync(input, 'utf8')), directory ?? base + '-pcm');
  console.log(JSON.stringify(report, null, 2));
}
