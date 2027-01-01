import { describe, expect, it } from 'vitest';
import { uprightBassCatalogFixture } from '../scripts/upright-bass-catalog-fixture.mjs';

const original = '      { id: "sampled:finger-bass", name: "Finger", type: "sampled" },';
const corrected = '      { id: "sampled:finger-bass", name: "Upright Bass", type: "sampled" },';
const comment = '      // Serialized ID predates the distinction between upright and electric bass.';
const slap = '      { id: "sampled:slap-bass", name: "Slap", type: "sampled" },';
const baseCatalog = ['bass: [', original, slap, ']', ''].join('\n');
const headCatalog = ['bass: [', comment, corrected, slap, ']', ''].join('\n');
const migration = {
  baseSha: 'b760cfc63d096c9e9ad28e6aed862e17b7b6d87e',
  baseCatalog,
  headCatalog,
  writeEvidence: false,
};

describe('Upright Bass catalogue fixture for visual identity', () => {
  it('supplies the corrected name with the original serialized ID and position', () => {
    expect(uprightBassCatalogFixture(migration)).toBe(headCatalog);
  });

  it('expires at any other merge base', () => {
    expect(uprightBassCatalogFixture({ ...migration, baseSha: 'a'.repeat(40) })).toBeNull();
  });

  it('refuses to write historical receipts from the adjusted reference', () => {
    expect(() => uprightBassCatalogFixture({ ...migration, writeEvidence: true })).toThrow(/historical evidence/);
  });

  it.each([
    ['a missing original', { baseCatalog: headCatalog }],
    ['a duplicate original', { baseCatalog: baseCatalog + original, headCatalog: headCatalog + original }],
    ['the previous name', { headCatalog: baseCatalog }],
    ['a new ID', { headCatalog: headCatalog.replace('sampled:finger-bass', 'sampled:upright-bass') }],
    ['a second rename', { headCatalog: headCatalog.replace('"Slap"', '"Slap Bass"') }],
    ['an added instrument', { headCatalog: headCatalog + original }],
    ['a reordered catalogue', { headCatalog: ['bass: [', slap, comment, corrected, ']', ''].join('\n') }],
  ] as const)('rejects %s', (_, edits) => {
    expect(() => uprightBassCatalogFixture({ ...migration, ...edits })).toThrow(/only the Upright Bass/);
  });
});
