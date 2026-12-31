import { describe, expect, it } from 'vitest';
import { orchestralCatalogFixture } from '../scripts/orchestral-catalog-fixture.mjs';

const steel = '      { id: "sampled:steel-drums", name: "Steel Pan", type: "sampled" },';
const guitar = '      { id: "sampled:clean-guitar", name: "Clean Guitar", type: "sampled" },';
const harp = '      { id: "sampled:harp", name: "Harp", type: "sampled" },';
const flute = '      { id: "sampled:flute", name: "Flute", type: "sampled" },';
const clarinet = '      { id: "sampled:clarinet", name: "Clarinet", type: "sampled" },';
const oboe = '      { id: "sampled:oboe", name: "Oboe", type: "sampled" },';
const baseCatalog = ['keys: [', steel, '], leads: [', guitar, ']', ''].join('\n');
const headCatalog = ['keys: [', harp, steel, '], leads: [', flute, clarinet, guitar, ']', ''].join('\n');
const baseManifest = [
  "      { selector: '.instrument-btn', count: 99 },",
  "      { selector: '.picker-category.expanded', count: 6 },",
  "      { selector: '.instrument-btn', count: 99 },",
].join('\n');
const headManifest = baseManifest.replaceAll('99', '102');
const migration = {
  baseSha: 'aa67598560f8eaf2509a3ad4bc73edee2f8bea8a',
  baseCatalog,
  headCatalog,
  baseManifest,
  headManifest,
  writeEvidence: false,
};

describe('orchestral catalogue fixture for visual identity', () => {
  it('constructs the reference with harp in Keys and flute and clarinet in Leads', () => {
    expect(orchestralCatalogFixture(migration)).toBe(headCatalog);
  });

  it('expires at any other merge base', () => {
    expect(orchestralCatalogFixture({ ...migration, baseSha: 'a'.repeat(40) })).toBeNull();
  });

  it.each([
    ['one stale picker count', { headManifest: headManifest.replace('102', '99') }],
    ['another expectation changed', { headManifest: headManifest.replace('count: 6', 'count: 5') }],
    ['a fourth instrument', { headCatalog: headCatalog.replace(guitar, oboe + '\n' + guitar) }],
    ['an existing instrument renamed', { headCatalog: headCatalog.replace('Steel Pan', 'Steel') }],
    ['harp moved', { headCatalog: headCatalog.replace(harp + '\n' + steel, steel + '\n' + harp) }],
    ['flute missing', { headCatalog: headCatalog.replace(flute + '\n', '') }],
    ['writing historical evidence', { writeEvidence: true }],
  ] as const)('rejects %s', (_, change) => {
    expect(() => orchestralCatalogFixture({ ...migration, ...change })).toThrow();
  });
});
