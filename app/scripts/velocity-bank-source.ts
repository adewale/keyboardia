import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { InstrumentManifest } from '../src/audio/sampled-instrument';

function sha256(bytes: string | Buffer) {
  return createHash('sha256').update(bytes).digest('hex');
}

export function manifestDigest(manifest: InstrumentManifest) {
  // Ignore whitespace differences in candidate directories but retain every
  // setting, including key trims, layer order and the actual requested range.
  return sha256(JSON.stringify(manifest));
}

/** Hash and serve the same bytes. Re-reading files after a render could
 * accidentally label a report with a later edit to the candidate bank. */
export function snapshotVelocityBank(id: string, directory: string) {
  if (!/^[a-z0-9-]+$/.test(id)) throw new Error('Unexpected instrument id ' + id);
  const bytes = readFileSync(join(directory, 'manifest.json'));
  const manifest: InstrumentManifest = JSON.parse(bytes.toString('utf8'));
  if (id !== manifest.id) throw new Error('Unexpected instrument id ' + manifest.id);
  const prefix = '/instruments/' + id + '/';
  const assets = new Map([[prefix + 'manifest.json', bytes]]);
  const files = new Set(manifest.samples.map(s => s.file));
  const digests = [];
  for (const file of files) {
    if (!file || file === 'manifest.json' || !/^[\w.-]+$/.test(file)) throw new Error('Unexpected asset ' + file);
    const audio = readFileSync(join(directory, file));
    assets.set(prefix + file, audio);
    digests.push([file, sha256(audio)] as const);
  }
  const source = { manifestSha256: manifestDigest(manifest), assetsSha256: Object.fromEntries(digests) };
  return { manifest, assets, source };
}

export type VelocityBankSource = ReturnType<typeof snapshotVelocityBank>['source'];
