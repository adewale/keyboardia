#!/usr/bin/env npx tsx
/**
 * Velocity Layer Volume Validator
 *
 * Detects when velocity layers are incorrectly ordered by checking actual
 * audio RMS levels against velocity assignments.
 *
 * ROOT CAUSE OF THIS BUG CLASS:
 * - Manifests were created based on filename semantics (e.g., "tap" = soft)
 * - But actual audio levels weren't verified
 * - File names can be misleading (e.g., brush-tap.mp3 was actually the LOUDEST)
 *
 * WHAT THIS VALIDATES:
 * - For each note with multiple velocity layers:
 *   - Lower velocity ranges should have quieter samples (higher negative dB)
 *   - Higher velocity ranges should have louder samples (lower negative dB)
 * - Report raw source inversions separately. Only post-conditioning,
 *   post-trim layer means determine the strict result.
 *
 * Usage:
 *   npx tsx scripts/validate-velocity-layers.ts
 *   npx tsx scripts/validate-velocity-layers.ts --strict # Fail on musical review flags
 *   npx tsx scripts/validate-velocity-layers.ts --fix  # Suggest fixes
 *   npm run validate:velocity
 */

import * as fs from 'fs';
import * as path from 'path';

import {
  analyzeDecodedSample,
  DEFAULT_QUALITY_THRESHOLDS,
  type DecodedAudioLike,
  type SampleContext,
} from './sample-quality-core';
import { findVelocityRmsInversions } from './sample-velocity-core';

import { conditionSample } from '../src/audio/sample-conditioning';
import { compensatedSampleStartOffset, hasCodecPriming, measureDecodedLeadingSilenceSeconds } from '../src/audio/sample-onset';
import type { InstrumentManifest, SampleMapping } from '../src/audio/sampled-instrument';

const INSTRUMENTS_DIR = 'public/instruments';
const SAMPLE_QUALITY_BASELINE = 'scripts/sample-quality-baseline.json';

const colors = {
  reset: '\x1b[0m',
  red: '\x1b[31m',
  green: '\x1b[32m',
  yellow: '\x1b[33m',
  cyan: '\x1b[36m',
  bold: '\x1b[1m',
  dim: '\x1b[2m',
};

type Sample = SampleMapping & { file: string };
type Manifest = Omit<InstrumentManifest, 'samples'> & { samples: Sample[] };

interface SampleWithVolume extends Sample {
  rawVolume: number;
  meanVolume: number;
  maxVolume: number;
  instrumentId: string;
}

interface DecodeAudioContext {
  decodeAudioData(buffer: ArrayBuffer): Promise<DecodedAudioLike>;
  close?: () => Promise<void>;
}

interface VelocityGroup {
  note: number;
  samples: SampleWithVolume[];
  articulation: string;
  rawInverted: boolean;
  isInverted: boolean;
  suggestedOrder?: SampleWithVolume[];
}

interface InstrumentResult {
  id: string;
  hasVelocityLayers: boolean;
  groups: VelocityGroup[];
  allSamples: SampleWithVolume[];
}

interface QualityWaiver {
  code: string;
  instrumentId: string;
  file?: string;
  reason: string;
}

/**
 * Get decoded RMS/peak levels without shelling out to ffmpeg.
 *
 * The old validator used ffmpeg's volumedetect and returned -100 dB on any
 * error. On machines without ffmpeg that made every layer appear equally
 * quiet, so the validator passed while measuring nothing. Decode through the
 * same Web Audio API shape used by the app/tests and fail closed on errors.
 */
async function getVolumeLevel(
  audioContext: DecodeAudioContext,
  filePath: string,
  manifest: Manifest,
  sample: Sample,
): Promise<SampleWithVolume> {
  const bytes = fs.readFileSync(filePath);
  const audio = await audioContext.decodeAudioData(Uint8Array.from(bytes).buffer);
  // Match validate-sample-quality's active RMS. Pitch estimation is unrelated
  // to this measure. Instrument-wide mixer gain cancels between layers.
  const context: SampleContext = {
    ...sample,
    instrumentId: manifest.id,
    instrumentName: manifest.name,
    playbackGainDb: (manifest.gainDb ?? 0) + (sample.gainDb ?? 0),
    pitched: false,
  };
  // Conditioning mutates the decoded buffer. Only take a second measurement
  // where necessary to retain the original source diagnostic.
  const raw = sample.conditioning ? analyzeDecodedSample(context, audio) : undefined;
  conditionSample(audio, sample.conditioning);
  const adaptive = hasCodecPriming(sample.file) || manifest.playbackNote !== undefined;
  context.playbackStartOffsetMs = 1000 * (compensatedSampleStartOffset(
    sample.startOffset ?? manifest.startOffset,
    adaptive ? measureDecodedLeadingSilenceSeconds(audio) : 0,
    adaptive,
    manifest.maxAdaptiveCodecDelay,
  ) ?? 0);
  const metrics = analyzeDecodedSample(context, audio);
  return {
    ...sample,
    instrumentId: manifest.id,
    rawVolume: raw?.activeRmsDb ?? metrics.activeRmsDb,
    meanVolume: metrics.activeRmsDb + metrics.playbackGainDb,
    maxVolume: metrics.peakDb + metrics.playbackGainDb,
  };
}

function hasInversion(samples: SampleWithVolume[], field: 'rawVolume' | 'meanVolume') {
  return findVelocityRmsInversions(samples.map(sample => ({
    ...sample,
    activeRmsDb: sample[field],
  })), DEFAULT_QUALITY_THRESHOLDS.velocityInversionDb).length > 0;
}

/**
 * Analyze a single instrument
 */
async function analyzeInstrument(
  audioContext: DecodeAudioContext,
  instrumentDir: string
): Promise<InstrumentResult | null> {
  const manifestPath = path.join(instrumentDir, 'manifest.json');
  if (!fs.existsSync(manifestPath)) {
    return null;
  }

  const manifest: Manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf-8'));
  const instrumentId = manifest.id;

  const allSamples: SampleWithVolume[] = [];
  const grouped = new Map<string, SampleWithVolume[]>();
  for (const sample of manifest.samples) {
    const measured = await getVolumeLevel(audioContext, path.join(instrumentDir, sample.file), manifest, sample);
    allSamples.push(measured);
    if (sample.velocityMin === undefined && sample.velocityMax === undefined) continue;
    // A new articulation is not another dynamic. Round robins in the same
    // band stay together for the canonical average in sample-velocity-core.
    const key = sample.note + ':' + (sample.articulation ?? 'default');
    const group = grouped.get(key) ?? [];
    group.push(measured);
    grouped.set(key, group);
  }
  const groups = [...grouped.values()].map(samples => ({
    note: samples[0].note,
    articulation: samples[0].articulation ?? 'default',
    samples,
    rawInverted: hasInversion(samples, 'rawVolume'),
    isInverted: hasInversion(samples, 'meanVolume'),
    suggestedOrder: [...samples].sort((a, b) => a.meanVolume - b.meanVolume),
  }));
  return { id: instrumentId, hasVelocityLayers: groups.length > 0, groups, allSamples };
}

/**
 * Format volume for display
 */
function formatVolume(db: number): string {
  return db.toFixed(1) + ' dB';
}

function readVelocityWaivers(): QualityWaiver[] {
  if (!fs.existsSync(SAMPLE_QUALITY_BASELINE)) return [];
  const baseline = JSON.parse(fs.readFileSync(SAMPLE_QUALITY_BASELINE, 'utf-8')) as {
    waivers?: QualityWaiver[];
  };
  return (baseline.waivers ?? []).filter(waiver => waiver.code === 'VELOCITY_RMS_INVERSION');
}

function isVelocityInversionWaived(
  instrument: string,
  group: VelocityGroup,
  waivers: QualityWaiver[]
): boolean {
  return waivers.some(waiver =>
    waiver.instrumentId === instrument &&
    (waiver.file === undefined || group.samples.some(sample => sample.file === waiver.file))
  );
}

/**
 * Main
 */
async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const showFixes = args.includes('--fix');
  const showAll = args.includes('--all');
  const strict = args.includes('--strict');

  console.log(`\n${colors.bold}🔊 VELOCITY LAYER VOLUME VALIDATOR${colors.reset}\n`);
  console.log(
    `${colors.dim}Verifies velocity layers are ordered by actual volume levels${colors.reset}\n`
  );
  console.log('─'.repeat(70) + '\n');

  const instrumentsPath = path.join(process.cwd(), INSTRUMENTS_DIR);
  const instrumentDirs = fs
    .readdirSync(instrumentsPath)
    .filter((f) => fs.statSync(path.join(instrumentsPath, f)).isDirectory())
    .map((f) => path.join(instrumentsPath, f))
    .sort();

  const results: InstrumentResult[] = [];
  const inversions: { instrument: string; group: VelocityGroup }[] = [];

  console.log(`${colors.dim}Analyzing ${instrumentDirs.length} instruments...${colors.reset}\n`);

  const webAudio = await import('node-web-audio-api').catch((error: unknown) => {
    throw new Error(
      `node-web-audio-api is required to decode samples for velocity validation: ${String(error)}`
    );
  });
  // Use OfflineAudioContext so CI/headless Linux does not need an ALSA/CoreAudio
  // output device just to decode files for measurement.
  const audioContext = new webAudio.OfflineAudioContext(1, 1, 44100) as unknown as DecodeAudioContext;

  try {
    for (const dir of instrumentDirs) {
      const result = await analyzeInstrument(audioContext, dir);
      if (result) {
        results.push(result);
        for (const group of result.groups) {
          if (group.isInverted) {
            inversions.push({ instrument: result.id, group });
          }
        }
      }
    }
  } finally {
    await audioContext.close?.();
  }

  const invalidMeasurements = results.flatMap(result =>
    result.allSamples.filter(sample =>
      !Number.isFinite(sample.rawVolume) || !Number.isFinite(sample.meanVolume) || !Number.isFinite(sample.maxVolume)
    )
  );
  if (invalidMeasurements.length > 0) {
    console.log(`${colors.red}${colors.bold}AUDIO DECODE/MEASUREMENT FAILED${colors.reset}\n`);
    for (const sample of invalidMeasurements.slice(0, 20)) {
      console.log(
        `  ${colors.red}✗${colors.reset} ${sample.instrumentId}/${sample.file}: non-finite volume`
      );
    }
    if (invalidMeasurements.length > 20) {
      console.log(`  ${colors.dim}...and ${invalidMeasurements.length - 20} more${colors.reset}`);
    }
    process.exitCode = 1;
    return;
  }

  const velocityWaivers = readVelocityWaivers();
  const unwaivedInversions = inversions.filter(({ instrument, group }) =>
    !isVelocityInversionWaived(instrument, group, velocityWaivers)
  );

  const raw = results.flatMap(result => result.groups
    .filter(group => group.rawInverted)
    .map(group => ({ instrument: result.id, group })));
  console.log(`Raw source inversions: ${raw.length} note/articulation groups before conditioning and gain`);
  for (const { instrument, group } of raw) {
    console.log(`  ${instrument} (note ${group.note}, ${group.articulation}) — ${group.isInverted ? 'still inverted' : 'corrected in delivery'}`);
    for (const sample of group.samples) {
      console.log(`    ${sample.file}  ${formatVolume(sample.rawVolume)} → ${formatVolume(sample.meanVolume)}`);
    }
  }

  // Report inversions
  if (inversions.length > 0) {
    console.log(
      `${colors.red}${colors.bold}DELIVERED VELOCITY LAYER INVERSIONS DETECTED (${inversions.length}, ${unwaivedInversions.length} unwaived)${colors.reset}\n`
    );

    for (const { instrument, group } of inversions) {
      const waived = isVelocityInversionWaived(instrument, group, velocityWaivers);
      const icon = waived ? `${colors.yellow}⚠ waived${colors.reset}` : `${colors.red}❌${colors.reset}`;
      console.log(`  ${icon} ${colors.bold}${instrument}${colors.reset} (note ${group.note}, ${group.articulation})`);
      console.log(`     ${colors.dim}Current order (by velocity):${colors.reset}`);

      const byVelocity = [...group.samples].sort(
        (a, b) => (a.velocityMin ?? 0) - (b.velocityMin ?? 0)
      );
      for (const sample of byVelocity) {
        const velRange = `${sample.velocityMin ?? 0}-${sample.velocityMax ?? 127}`;
        console.log(
          `       vel ${velRange.padEnd(7)}: ${sample.file.padEnd(25)} ${formatVolume(sample.meanVolume).padStart(10)}`
        );
      }

      if (showFixes && group.suggestedOrder) {
        console.log(`     ${colors.cyan}Suggested order (by actual volume):${colors.reset}`);
        const velocityRanges = byVelocity.map((s) => ({
          min: s.velocityMin ?? 0,
          max: s.velocityMax ?? 127,
        }));
        for (let i = 0; i < group.suggestedOrder.length; i++) {
          const sample = group.suggestedOrder[i];
          const velRange = `${velocityRanges[i].min}-${velocityRanges[i].max}`;
          console.log(
            `       vel ${velRange.padEnd(7)}: ${sample.file.padEnd(25)} ${formatVolume(sample.meanVolume).padStart(10)}`
          );
        }
      }
      console.log();
    }
  }

  // Summary of all velocity-layered instruments
  const withVelocity = results.filter((r) => r.hasVelocityLayers);
  const correct = withVelocity.filter((r) => r.groups.every((g) => !g.isInverted));

  if (showAll || inversions.length === 0) {
    console.log(`${colors.green}${colors.bold}CORRECTLY ORDERED VELOCITY LAYERS${colors.reset}\n`);
    for (const result of correct) {
      console.log(`  ${colors.green}✓${colors.reset} ${result.id}`);
      for (const group of result.groups) {
        const byVelocity = [...group.samples].sort(
          (a, b) => (a.velocityMin ?? 0) - (b.velocityMin ?? 0)
        );
        for (const sample of byVelocity) {
          const velRange = `${sample.velocityMin ?? 0}-${sample.velocityMax ?? 127}`;
          console.log(
            `      vel ${velRange.padEnd(7)}: ${sample.file.padEnd(25)} ${formatVolume(sample.meanVolume).padStart(10)}`
          );
        }
      }
    }
    console.log();
  }

  // Print full table if requested
  if (showAll) {
    console.log('─'.repeat(70));
    console.log(`\n${colors.bold}ALL VELOCITY LAYER MAPPINGS${colors.reset}\n`);
    console.log(
      `${'Instrument'.padEnd(25)} ${'File'.padEnd(25)} ${'Velocity'.padEnd(10)} ${'Mean Vol'.padStart(10)}`
    );
    console.log('─'.repeat(70));

    for (const result of withVelocity) {
      for (const group of result.groups) {
        const byVelocity = [...group.samples].sort(
          (a, b) => (a.velocityMin ?? 0) - (b.velocityMin ?? 0)
        );
        for (const sample of byVelocity) {
          const velRange = `${sample.velocityMin ?? 0}-${sample.velocityMax ?? 127}`;
          console.log(
            `${result.id.padEnd(25)} ${sample.file.padEnd(25)} ${velRange.padEnd(10)} ${formatVolume(sample.meanVolume).padStart(10)}`
          );
        }
      }
    }
    console.log();
  }

  // Summary
  console.log('─'.repeat(70));
  console.log(`\n${colors.bold}SUMMARY${colors.reset}`);
  console.log(`  Total instruments: ${results.length}`);
  console.log(`  With velocity layers: ${withVelocity.length}`);
  console.log(`  Raw source inversions: ${raw.length}`);
  console.log(`  Delivered inversions: ${inversions.length}`);
  console.log(`  ${colors.green}Correctly ordered:${colors.reset} ${correct.length}`);
  console.log(`  ${colors.yellow}Waived inversions:${colors.reset} ${inversions.length - unwaivedInversions.length}`);
  console.log(`  ${colors.red}Unwaived inversions:${colors.reset} ${unwaivedInversions.length}`);

  if (unwaivedInversions.length > 0 && strict) {
    console.log(
      `\n${colors.red}${colors.bold}⚠️  ${unwaivedInversions.length} unwaived velocity-layer review flag(s) detected in strict mode!${colors.reset}`
    );
    console.log(`${colors.dim}Run with --fix to see suggested corrections${colors.reset}\n`);
    process.exitCode = 1;
    return;
  }

  if (unwaivedInversions.length > 0) {
    console.log(
      `\n${colors.yellow}${colors.bold}${unwaivedInversions.length} delivered velocity-layer review flag(s). Run with --strict to fail on unwaived inversions.${colors.reset}\n`
    );
    return;
  }

  console.log(
    `\n${colors.green}No unwaived velocity layer inversions detected.${colors.reset}\n`
  );
}

main().catch(error => {
  console.error(`${colors.red}${colors.bold}Velocity validation failed:${colors.reset} ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
