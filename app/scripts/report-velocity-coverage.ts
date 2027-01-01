#!/usr/bin/env npx tsx
/** npm run analyze:velocity reports the same coverage as the catalogue audit. */
import fs from 'node:fs';
import path from 'node:path';
import { measureVelocityCoverage } from './instrument-velocity-coverage';

const root = 'public/instruments';
const reports = fs.readdirSync(root).sort().flatMap(id => {
  const file = path.join(root, id, 'manifest.json');
  if (!fs.existsSync(file)) return [];
  const manifest = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (manifest.id !== id) throw new Error('Mismatched instrument ID for ' + id);
  return [{ id, ...measureVelocityCoverage(manifest, root) }];
});

console.log('Velocity coverage by root\n');
console.log('Instrument            Roots   Layers   Median   Target   Takes/band');
for (const r of reports) {
  const range = r.minLayers === r.maxLayers ? r.minLayers : r.minLayers + '–' + r.maxLayers;
  console.log([r.id.padEnd(21), String(r.rootCount).padEnd(7), String(range).padEnd(8),
    String(r.medianVelocityLayers).padEnd(8), String(r.target || '—').padEnd(8), r.medianRoundRobins].join(' '));
  if (r.reusedVelocityBands) console.log(`  ${r.reusedVelocityBands} bands reuse a complete take set.`);
}
console.log('\nMIDI roots below their instrument target');
for (const r of reports.filter(row => row.underTargetRoots.length)) {
  console.log(`  ${r.id} (${r.underTargetRoots.length}/${r.rootCount})  ${r.underTargetRoots.join(', ')}`);
}
const short = reports.filter(r => r.medianVelocityLayers < r.target);
console.log(`\n${reports.length} instruments. ${short.length} below the median target (${short.map(r => r.id).join(', ')}).`);
console.log('Layers count distinct sets of audio bytes. Takes/band is the median across those sets.');
console.log('Verify different playing dynamics from the source recordings before adding layers.');
