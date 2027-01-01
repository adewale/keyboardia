// Only the merge base that still labels three-beat loops as a whole bar.
export const stepLabelBase = 'ed696e1fb048914be65ee31c3f5deb50d62931ee';

// Derive the reference from the original dropdown, never from candidate code.
// Keep all options, their order, the render logic and the original styling.
export function stepLabelFixture({ baseSha, baseSource, headSource, writeEvidence }) {
  if (baseSha !== stepLabelBase) return null;
  if (writeEvidence) throw new Error('Cannot write historical evidence using a label fixture');
  const expected = baseSource
    .replace('triplet: {', 'groupsOfThree: {')
    .replace("label: 'Triplet'", "label: 'Groups of 3'")
    .replace('// Triplet', '// Groups of 3')
    .replace(/^  (\d+): '[^']+',$/gm, (line, key) => {
      const steps = Number(key);
      if (steps % 16 === 0 || steps === 4 || steps === 8) return line;
      const whole = Math.floor(steps / 4) || '';
      const fraction = ['', '¼', '½', '¾'][steps % 4];
      return `  ${steps}: '${whole}${fraction} ${steps < 4 ? 'beat' : 'beats'}',`;
    })
    .replace(/^( +)role="option"$/m, '$&\n$1aria-label={`${stepValue} steps, ${label}`}')
    .replace(/^( +)title=\{`\$\{value\} steps/m, '$1aria-label={`${value} steps, ${currentLabel}`}\n$&');
  if (expected === baseSource || headSource !== expected) {
    throw new Error('Only the reviewed step durations, group name and accessible labels may change');
  }
  return expected;
}
