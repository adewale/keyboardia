// Only the 99 → 102 instrument migration needs a common input. Once main
// advances, compare the actual catalogues again, including any later changes.
export const orchestralBase = 'aa67598560f8eaf2509a3ad4bc73edee2f8bea8a';

export function orchestralCatalogFixture({
  baseSha, baseCatalog, headCatalog, baseManifest, headManifest, writeEvidence,
}) {
  if (baseSha !== orchestralBase) return null;
  if (writeEvidence) throw new Error('Cannot write historical evidence using a catalogue fixture');

  const count = "{ selector: '.instrument-btn', count: 99 }";
  if (baseManifest.split(count).length !== 3
      || baseManifest.replaceAll(count, "{ selector: '.instrument-btn', count: 102 }") !== headManifest) {
    throw new Error('Only the two 99 → 102 picker counts may change in the identity manifest');
  }

  // Construct the input from main. Never copy code from the candidate into
  // the reference build, even if a future edit changes the same source file.
  const steel = '      { id: "sampled:steel-drums", name: "Steel Pan", type: "sampled" },';
  const guitar = '      { id: "sampled:clean-guitar", name: "Clean Guitar", type: "sampled" },';
  const fixture = baseCatalog
    .replace(steel, '      { id: "sampled:harp", name: "Harp", type: "sampled" },\n' + steel)
    .replace(guitar, '      { id: "sampled:flute", name: "Flute", type: "sampled" },\n'
      + '      { id: "sampled:clarinet", name: "Clarinet", type: "sampled" },\n' + guitar);
  if (!baseCatalog.includes(steel) || !baseCatalog.includes(guitar) || fixture !== headCatalog) {
    throw new Error('Expected only the harp, flute and clarinet catalogue additions');
  }
  return fixture;
}
