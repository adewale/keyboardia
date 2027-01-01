// This comparison alone needs the corrected name on both sides. The next
// merge base already owns that name and must compare the real catalogues.
export const uprightBassBase = 'b760cfc63d096c9e9ad28e6aed862e17b7b6d87e';

export function uprightBassCatalogFixture({ baseSha, baseCatalog, headCatalog, writeEvidence }) {
  if (baseSha !== uprightBassBase) return null;
  if (writeEvidence) throw new Error('Cannot write historical evidence using a catalogue fixture');

  // Derive the reference from main. An exact catalogue comparison rejects
  // any other label, ID, order or code change, including extra instruments.
  const oldEntry = '      { id: "sampled:finger-bass", name: "Finger", type: "sampled" },';
  const newEntry = [
    '      // Serialized ID predates the distinction between upright and electric bass.',
    '      { id: "sampled:finger-bass", name: "Upright Bass", type: "sampled" },',
  ].join('\n');
  const fixture = baseCatalog.replace(oldEntry, newEntry);
  if (baseCatalog.split(oldEntry).length !== 2 || fixture !== headCatalog) {
    throw new Error('Expected only the Upright Bass name correction in the instrument catalogue');
  }
  return fixture;
}
