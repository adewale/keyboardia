/**
 * Rebuild the supplementary recordings offline with the FFmpeg version in
 * recorded-dynamics.json. Place the three pinned CC0 checkouts in clean/,
 * bass/ and strings/ under SOURCES. NEW_DIRECTORY must not already exist.
 *
 * node --import tsx scripts/sample-dynamics.ts [SOURCES NEW_DIRECTORY]
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import receipt from '../sample-pipeline/remediation-receipts/recorded-dynamics.json';
import { sha256File } from './sample-quality-baseline-core';
import { synthesizeLowRoot } from './slap-bass-samples';

const published = path.resolve(import.meta.dirname, '../public/instruments');
type Library = typeof receipt.libraries[number];
type Delivery = Library['deliveries'][number];

function verify(file: string, sha: string) {
  if (sha256File(file) !== sha) throw new Error('Unexpected file ' + file);
}

export function verifyRecordedDynamics(root = published) {
  for (const library of receipt.libraries) {
    const directory = path.join(root, library.id);
    const manifest = path.join(directory, 'manifest.json');
    verify(manifest, library.manifestSha256);
    const { samples } = JSON.parse(readFileSync(manifest, 'utf8')) as {
      samples: { file: string; note: number; velocityMin: number; velocityMax: number }[];
    };
    const expected = [...library.retained, ...library.deliveries];
    const hashes = new Set(expected.map(s => s.deliverySha256));
    if (samples.length !== expected.length || samples.length !== hashes.size) {
      throw new Error('Missing or duplicate recordings for ' + library.id);
    }
    for (const sample of samples) {
      const layer = sample.velocityMin === 0 && sample.velocityMax === library.softMax
        ? 'soft' : sample.velocityMin === library.softMax + 1 && sample.velocityMax === 127 ? 'loud' : null;
      const record = expected.find(s => s.file === sample.file && s.note === sample.note && s.layer === layer);
      if (!record) throw new Error('Unrecognized mapping ' + sample.file);
      verify(path.join(directory, sample.file), record.deliverySha256);
    }
  }
}

function encode(source: string, destination: string, library: Library, sample: Delivery) {
  verify(source, sample.sourceSha256);
  const filters = [
    'atrim=start_sample=' + sample.trim, 'asetpts=PTS-STARTPTS', 'volume=' + sample.gainDb + 'dB',
  ];
  // Correct measured pitch before resampling. The bass Db2 soft take also
  // moves one semitone to the written D2 root of the original staccato take.
  if (sample.cents) filters.push('asetrate=' + Math.round(sample.sampleRate * 2 ** (sample.cents / 1200)));
  filters.push('aresample=44100');
  if ('cutoffHz' in sample && sample.cutoffHz) {
    // Broadband noise becomes conspicuous after lifting the very quiet
    // Gretsch p masters. Roll it off on the independent soft takes only.
    const stage = 'lowpass=f=' + sample.cutoffHz + ':p=2';
    filters.push(stage, stage);
  }
  const bass = library.id === 'slap-bass';
  if (bass) {
    // These p/pp takes have long sustains. Match the staccato envelope
    // without stretching the attack or changing the pitch of its decay.
    filters.push('atrim=end_sample=20727', 'afade=t=out:st=0.1:d=0.34:curve=qua');
  } else {
    filters.push('areverse', 'afade=t=in:d=0.04', 'areverse');
  }
  const base = ['-v', 'error', '-nostdin', '-n'];
  let args = ['-i', source, '-af', filters.join(',')];
  let input: Buffer | undefined;
  if ('modeledFrom' in sample && sample.modeledFrom !== undefined) {
    const donor = library.deliveries.find(s => s.note === sample.modeledFrom);
    if (!bass || sample.note !== 32 || donor?.sourceSha256 !== sample.sourceSha256) {
      throw new Error('Invalid low bass donor');
    }
    const raw = execFileSync('ffmpeg', [...base, ...args, '-f', 'f32le', '-']);
    input = Buffer.from(synthesizeLowRoot(new Float32Array(raw.buffer, raw.byteOffset, raw.length / 4)).buffer);
    args = ['-f', 'f32le', '-ar', '44100', '-ac', '1', '-i', '-'];
  }
  const codec = bass
    ? ['-c:a', 'libmp3lame', '-b:a', '128k']
    : ['-c:a', 'aac', '-b:a', library.id === 'string-section' ? '112k' : '96k', '-movflags', '+faststart'];
  execFileSync('ffmpeg', [
    ...base, ...args, '-map_metadata', '-1', ...codec,
    '-flags:a', '+bitexact', '-fflags', '+bitexact', destination,
  ], { input });
  verify(destination, sample.deliverySha256);
}

function rebuild(sources: string, destination: string) {
  mkdirSync(destination);
  for (const library of receipt.libraries) {
    const folder = path.join(sources, library.directory);
    verify(path.join(folder, 'LICENSE'), library.licenseSha256);
    let mapping: string | undefined;
    if (library.mapping && library.mappingSha256) {
      const file = path.join(folder, library.mapping);
      verify(file, library.mappingSha256);
      mapping = readFileSync(file, 'utf8').replaceAll('\\', '/');
    }
    const out = path.join(destination, library.id);
    mkdirSync(out);
    for (const sample of library.deliveries) {
      if (mapping && !mapping.includes(sample.source)) throw new Error('Missing source ' + sample.source);
      encode(path.join(folder, sample.source), path.join(out, sample.file), library, sample);
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , sources, destination] = process.argv;
  if (sources && destination) rebuild(sources, destination);
  else if (sources) throw new Error('Expected a source directory and a new output directory');
  verifyRecordedDynamics();
}
