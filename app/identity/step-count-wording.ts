/**
 * One approved wording change: the step-count menu (issue #118, approved by
 * the maintainer for the piano roll dock).
 *
 * The menu called step counts "Triplet", "5-let" and "trap hats". A step is
 * always a sixteenth, so a count is a length, and the new labels say so. That
 * changes the open menu's accessible text, which the gate otherwise requires
 * to be identical.
 *
 * The approval is for these words and nothing else. It applies only when the
 * base menu shows exactly the old text and the head menu exactly the new text,
 * every row and heading in order. The gate then rewrites the text on the base
 * page and compares the two pages as strictly as ever: accessibility tree,
 * styles, geometry and pixels. A colour, a size or a 27th row that changes
 * with the wording still fails.
 *
 * It is not tied to a base SHA because it expires by itself: once the new
 * wording is in the merge base, no base shows the old text again. Delete this
 * file in the next harness change after that.
 */

interface StepCountWord {
  /** `group` is a heading; otherwise the step count the row is for. */
  row: 'group' | number;
  before: string;
  after: string;
}

/** Every heading and row of the menu, top to bottom. */
const approvedWording: readonly StepCountWord[] = [
  { row: 'group', before: 'Standard', after: 'Standard' },
  { row: 4, before: '¼ bar', after: '¼ bar' },
  { row: 8, before: '½ bar', after: '½ bar' },
  { row: 16, before: '1 bar', after: '1 bar' },
  { row: 32, before: '2 bars', after: '2 bars' },
  { row: 64, before: '4 bars', after: '4 bars' },
  { row: 128, before: '8 bars', after: '8 bars' },
  { row: 'group', before: 'Triplet', after: 'Groups of 3' },
  { row: 3, before: 'triplet', after: '3/16' },
  { row: 6, before: '½ triplet', after: '3/8' },
  { row: 12, before: '1 bar', after: '3/4' },
  { row: 24, before: 'trap hats', after: '1½ bars' },
  { row: 48, before: '3 bars', after: '3 bars' },
  { row: 96, before: '6 bars', after: '6 bars' },
  { row: 'group', before: 'Polyrhythmic', after: 'Odd lengths' },
  { row: 5, before: '5-let', after: '5/16' },
  { row: 7, before: '7-let', after: '7/16' },
  { row: 9, before: '9-let', after: '9/16' },
  { row: 10, before: '5:4', after: '5/8' },
  { row: 11, before: 'prime', after: '11/16' },
  { row: 13, before: 'prime', after: '13/16' },
  { row: 14, before: '7×2', after: '7/8' },
  { row: 15, before: '5×3', after: '15/16' },
  { row: 18, before: '6×3', after: '9/8' },
  { row: 20, before: '5:4 bar', after: '5/4' },
  { row: 21, before: '7×3', after: '21/16' },
  { row: 27, before: '3³', after: '27/16' },
  { row: 28, before: '7×4', after: '7/4' },
  { row: 36, before: '6×6', after: '9/4' },
];

const wordingLines = (side: 'before' | 'after') => (
  approvedWording.map((word) => `${word.row}: ${word[side]}`)
);

/** The open menu's text in document order, as `readStepCountMenu` reports it. */
export const stepCountWordingBefore: readonly string[] = wordingLines('before');
export const stepCountWordingAfter: readonly string[] = wordingLines('after');

const same = (left: readonly string[], right: readonly string[]) => (
  left.length === right.length && left.every((line, index) => line === right[index])
);

/** True only for exactly the old menu on the base and exactly the new one on the head. */
export function isApprovedStepCountWording(base: readonly string[], head: readonly string[]) {
  return same(base, stepCountWordingBefore) && same(head, stepCountWordingAfter);
}

/** Runs in the page: `group: heading` and `count: label`, or [] with no menu open. */
export function readStepCountMenu(): string[] {
  return [...document.querySelectorAll('.step-count-menu :is(.dropdown-category-label, [role="option"])')]
    .map((element) => (element.getAttribute('role') === 'option'
      ? `${element.querySelector('.dropdown-option-value')?.textContent}: ${element.querySelector('.dropdown-option-label')?.textContent}`
      : `group: ${element.textContent}`));
}

/**
 * Runs in the page, before the menu is opened: gives the menu the text in
 * `lines` as it is inserted, and touches nothing else. An observer runs before
 * the menu's first paint. That matters: the menu can sit on a half pixel, and
 * text changed after it has painted snaps to the other pixel row.
 */
export function rewordStepCountMenu(lines: readonly string[]) {
  new MutationObserver(() => {
    const labels = [...document.querySelectorAll('.step-count-menu :is(.dropdown-category-label, .dropdown-option-label)')];
    if (labels.length !== lines.length) return;
    labels.forEach((label, index) => {
      const text = lines[index].slice(lines[index].indexOf(': ') + 2);
      if (label.textContent !== text) label.textContent = text;
    });
  }).observe(document.body, { childList: true, subtree: true });
}
