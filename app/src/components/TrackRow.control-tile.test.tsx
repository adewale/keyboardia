// @vitest-environment jsdom
/**
 * The control tile (specs/PIANO-ROLL-DOCK.md, Control tile).
 *
 * jsdom computes no layout, so these tests pin the contracts the layout
 * depends on: the tile's six placed children (lesson 61) and the stylesheet's
 * positions for them, the width token, what each tray holds and in what
 * order, what a drum row and a published row disable in place, the row's
 * Copy/Paste, Clear and Delete, and the drop target accepting a drag on
 * dragenter (lesson 62). e2e/piano-roll-dock.spec.ts measures the pixels.
 */

import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, createEvent, fireEvent, render } from '@testing-library/react';
import type { Track } from '../types';
import { TrackRow } from './TrackRow';
import { getInstrumentCategoryColor } from './sample-constants';

vi.mock('../audio/prepare-instrument', () => ({
  prepareInstrument: vi.fn(),
}));

afterEach(cleanup);

const trackRowCss = readFileSync(resolve(__dirname, 'TrackRow.css'), 'utf8');
const indexCss = readFileSync(resolve(__dirname, '../index.css'), 'utf8');

function makeTrack(overrides: Partial<Track> = {}): Track {
  const steps = Array(128).fill(false);
  steps[0] = true;
  return {
    id: 'lead',
    name: 'Lead',
    sampleId: 'tone:fm-bass',
    steps,
    parameterLocks: Array(128).fill(null),
    volume: 1,
    muted: false,
    soloed: false,
    transpose: 0,
    stepCount: 16,
    ...overrides,
  };
}

const drum = (overrides: Partial<Track> = {}) => makeTrack({ id: 'kick', name: 'Kick', sampleId: 'sampled:808-kick', ...overrides });

function renderRow(overrides: Partial<React.ComponentProps<typeof TrackRow>> = {}) {
  return render(
    <TrackRow
      track={makeTrack()}
      trackIndex={0}
      currentStep={-1}
      swing={0}
      anySoloed={false}
      isCopySource={false}
      isCopyTarget={false}
      orientationMode="desktop"
      onToggleStep={vi.fn()}
      onToggleMute={vi.fn()}
      onToggleSolo={vi.fn()}
      onToggleCopy={vi.fn()}
      onPaste={vi.fn()}
      onClear={vi.fn()}
      onDelete={vi.fn()}
      {...overrides}
    />
  );
}

/** The declarations of the first rule whose selector is exactly `selector`. */
function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`(?:^|\\n)${escaped}\\s*\\{([^}]*)\\}`).exec(css);
  if (!match) throw new Error(`No rule for ${selector}`);
  return match[1];
}

const labels = (tray: Element) => Array.from(tray.children).map((el) => el.getAttribute('aria-label'));

describe('control tile', () => {
  it('has exactly six children of .track-left, each placed by the stylesheet', () => {
    const { container } = renderRow();
    const left = container.querySelector('.track-left')!;

    expect(Array.from(left.children).map((child) => child.className)).toEqual([
      'track-drag-handle',
      'track-name',
      'track-tray track-view-tray',
      'track-tray track-state-tray',
      'track-tray track-value-tray',
      'track-tray track-action-tray',
    ]);
    // Line one at y0, line two at y26; the track on the left from x14, the
    // values at x100 and the pattern on the right from x152.
    expect(ruleBody(trackRowCss, '.track-left > *')).toMatch(/position:\s*absolute;/);
    expect(ruleBody(trackRowCss, '.track-left > .track-drag-handle')).toMatch(/left:\s*0;\s*top:\s*0;\s*bottom:\s*0;/);
    expect(ruleBody(trackRowCss, '.track-left > .track-name,\n.track-left > .track-name-input')).toMatch(/left:\s*14px;\s*top:\s*0;/);
    expect(ruleBody(trackRowCss, '.track-left > .track-view-tray')).toMatch(/left:\s*152px;\s*top:\s*0;/);
    expect(ruleBody(trackRowCss, '.track-left > .track-state-tray')).toMatch(/left:\s*14px;\s*top:\s*26px;/);
    expect(ruleBody(trackRowCss, '.track-left > .track-value-tray')).toMatch(/left:\s*100px;\s*top:\s*26px;/);
    expect(ruleBody(trackRowCss, '.track-left > .track-action-tray')).toMatch(/left:\s*152px;\s*top:\s*26px;/);
  });

  it('declares the 231 x 50px tile, shared through --track-left-width', () => {
    const tile = ruleBody(trackRowCss, '.track-left');
    expect(tile).toMatch(/width:\s*var\(--track-left-width\);/);
    expect(tile).toMatch(/height:\s*50px;/);
    expect(tile).toMatch(/--tile-ctl:\s*24px;/);
    expect(tile).toMatch(/position:\s*sticky;/);
    // 6 x 39 - 3: six step pitches less one gap.
    expect(indexCss).toMatch(/--track-left-width:\s*231px;/);
    expect(ruleBody(trackRowCss, '.track-name')).toMatch(/width:\s*130px;/);

    // Landscape: one 216px line, 44px controls in a 48px row.
    expect(ruleBody(trackRowCss, '.step-sequencer[data-orientation="landscape"]')).toMatch(/--track-left-width:\s*216px;/);
    const landscape = ruleBody(trackRowCss, '.step-sequencer[data-orientation="landscape"] .track-left');
    expect(landscape).toMatch(/--tile-ctl:\s*44px;/);
    expect(landscape).toMatch(/height:\s*48px;/);
  });

  it('makes the identity chip the drag handle, in the category colour', () => {
    const { container } = renderRow();
    const chip = container.querySelector<HTMLElement>('.track-drag-handle')!;

    expect(chip.style.getPropertyValue('--track-category-color')).toBe(getInstrumentCategoryColor('tone:fm-bass'));
    expect(chip.getAttribute('aria-label')).toBe('Drag to reorder track');
    expect(ruleBody(trackRowCss, '.track-drag-handle')).toMatch(/width:\s*6px;/);
    // The name keeps only the name, which the reorder specs read.
    expect(container.querySelector('.track-name')?.textContent).toBe('Lead');
  });

  it('holds the views on line one: Notes, Lane, Tools', () => {
    const { container } = renderRow();
    const tray = container.querySelector('.track-view-tray')!;

    expect(Array.from(tray.children).map((el) => el.classList[0])).toEqual(['expand-toggle', 'velocity-toggle', 'tools-toggle']);
    expect(labels(tray)).toEqual(['Notes: the piano roll for Lead', 'Lead velocity lane', 'Tools for Lead']);
    // Icon-only: a glyph and no text.
    for (const button of Array.from(tray.children)) {
      expect(button.textContent).toBe('');
      expect(button.querySelector('svg')?.getAttribute('aria-hidden')).toBe('true');
    }
  });

  it('holds state, values and actions on line two', () => {
    const { container } = renderRow({ track: makeTrack({ transpose: 7, stepCount: 32 }) });

    expect(labels(container.querySelector('.track-state-tray')!)).toEqual(['Mute', 'Solo']);
    const values = container.querySelector('.track-value-tray')!;
    expect(Array.from(values.children).map((el) => el.textContent)).toEqual(['+7', '32']);
    expect(labels(values)).toEqual(['Transpose Lead, +7 semitones', 'Step count for Lead, 32']);
    expect(labels(container.querySelector('.track-action-tray')!))
      .toEqual(['Copy Lead', 'Clear Lead pattern', 'Delete Lead track']);
  });

  it('shows transpose as signed semitones with a true minus, +0 at rest', () => {
    const chip = (transpose: number) => {
      const { container } = renderRow({ track: makeTrack({ transpose }) });
      const text = container.querySelector('.track-transpose-chip')?.textContent;
      cleanup();
      return text;
    };
    expect(chip(0)).toBe('+0');
    expect(chip(12)).toBe('+12');
    expect(chip(-5)).toBe('−5');
  });

  it('keeps a drum row\'s Notes box and transpose chip in place, disabled', () => {
    const { container } = renderRow({ track: drum() });

    const notes = container.querySelector<HTMLButtonElement>('.expand-toggle')!;
    expect(notes.disabled).toBe(true);
    expect(notes.getAttribute('aria-label')).toBe('No pitch view for Kick');
    const transpose = container.querySelector<HTMLButtonElement>('.track-transpose-chip')!;
    expect(transpose.disabled).toBe(true);
    expect(transpose.textContent).toBe('—');
    // Everything else a drum row has still works.
    expect(container.querySelector<HTMLButtonElement>('.tools-toggle')!.disabled).toBe(false);
    expect(container.querySelector<HTMLButtonElement>('.track-steps-chip')!.disabled).toBe(false);
    // Dimmed, not removed: the same tile shape on every row.
    expect(ruleBody(trackRowCss, '.track-view-tray > button:disabled svg')).toMatch(/opacity:\s*0\.3;/);
    expect(ruleBody(trackRowCss, '.track-value-tray > button:disabled')).toMatch(/color:\s*rgb\(255 255 255 \/ 30%\);/);
  });

  it('opens the Track pane from Tools, transpose and steps', () => {
    const onOpenTrackPane = vi.fn();
    const { container } = renderRow({ onOpenTrackPane });

    fireEvent.click(container.querySelector('.tools-toggle')!);
    fireEvent.click(container.querySelector('.track-transpose-chip')!);
    fireEvent.click(container.querySelector('.track-steps-chip')!);
    expect(onOpenTrackPane).toHaveBeenCalledTimes(3);
  });

  it('acts on its own row from Copy, Clear and Delete', () => {
    const onToggleCopy = vi.fn();
    const onClear = vi.fn();
    const onDelete = vi.fn();
    const { container } = renderRow({ onToggleCopy, onClear, onDelete });
    const [copy, clear, del] = Array.from(container.querySelectorAll<HTMLButtonElement>('.track-action-tray > button'));

    fireEvent.click(copy);
    fireEvent.click(clear);
    fireEvent.click(del);
    expect(onToggleCopy).toHaveBeenCalledTimes(1);
    expect(onClear).toHaveBeenCalledTimes(1);
    expect(onDelete).toHaveBeenCalledTimes(1);
  });

  it('cannot copy or clear an empty pattern, but can still delete the track', () => {
    const onToggleCopy = vi.fn();
    const onClear = vi.fn();
    const { container } = renderRow({ track: makeTrack({ steps: Array(128).fill(false) }), onToggleCopy, onClear });
    const [copy, clear, del] = Array.from(container.querySelectorAll<HTMLButtonElement>('.track-action-tray > button'));

    expect(copy.disabled).toBe(true);
    expect(clear.disabled).toBe(true);
    expect(del.disabled).toBe(false);
    fireEvent.click(copy);
    fireEvent.click(clear);
    expect(onToggleCopy).not.toHaveBeenCalled();
    expect(onClear).not.toHaveBeenCalled();
  });

  it('marks the copy source, and lets Copy pressed again cancel', () => {
    const onToggleCopy = vi.fn();
    const { container } = renderRow({ isCopySource: true, onToggleCopy });
    const copy = container.querySelector<HTMLButtonElement>('.track-action-tray > button')!;

    expect(copy.getAttribute('aria-label')).toBe('Copying Lead');
    expect(copy.getAttribute('aria-pressed')).toBe('true');
    expect(copy.classList.contains('copy-source')).toBe(true);
    fireEvent.click(copy);
    expect(onToggleCopy).toHaveBeenCalledTimes(1);
  });

  it('turns Copy into Paste while another track is the copy source', () => {
    const onPaste = vi.fn();
    const onToggleCopy = vi.fn();
    // An empty destination can still take a paste.
    const { container } = renderRow({
      track: makeTrack({ steps: Array(128).fill(false) }),
      isCopyTarget: true,
      copySourceName: 'Bass',
      onPaste,
      onToggleCopy,
    });
    const paste = container.querySelector<HTMLButtonElement>('.track-action-tray > button')!;

    expect(paste.getAttribute('aria-label')).toBe('Paste into Lead');
    expect(paste.title).toBe("Paste Bass's pattern here");
    expect(paste.classList.contains('paste')).toBe(true);
    expect(paste.disabled).toBe(false);
    fireEvent.click(paste);
    expect(onPaste).toHaveBeenCalledTimes(1);
    expect(onToggleCopy).not.toHaveBeenCalled();
  });

  it('disables the row\'s actions in place for a published session', () => {
    const { container } = renderRow({ readOnly: true });
    const actions = Array.from(container.querySelectorAll<HTMLButtonElement>('.track-action-tray > button'));

    expect(actions).toHaveLength(3);
    expect(actions.every((button) => button.disabled)).toBe(true);
    // Navigation stays: the dock opens read-only.
    expect(container.querySelector<HTMLButtonElement>('.expand-toggle')!.disabled).toBe(false);
    expect(container.querySelector<HTMLButtonElement>('.tools-toggle')!.disabled).toBe(false);
  });

  it('sets Delete apart at rest by a 3px gap and a 21px chip, red only on hover and press', () => {
    const { container } = renderRow();
    const del = container.querySelector('.track-action-tray > button:last-child')!;
    expect(del.classList.contains('destructive')).toBe(true);

    const rest = ruleBody(trackRowCss, '.track-action-tray > button.destructive');
    expect(rest).toMatch(/width:\s*21px;/);
    expect(rest).toMatch(/margin-left:\s*3px;/);
    expect(rest).not.toMatch(/color|background/);
    expect(ruleBody(trackRowCss, '.track-action-tray > button.destructive:hover:not(:disabled)')).toMatch(/color:\s*var\(--color-error-text\);/);
    expect(ruleBody(trackRowCss, '.track-action-tray > button.destructive:active:not(:disabled)')).toMatch(/background:\s*var\(--color-red\);/);
  });

  it('dims a muted row\'s cells, never its controls', () => {
    expect(ruleBody(trackRowCss, '.track-row.muted .steps')).toMatch(/opacity:\s*0\.5;/);
    expect(trackRowCss).not.toMatch(/\.track-row\.muted\s*\{/);
  });

  it('has no instrument control, dropdown or pattern-tools toggle in the row', () => {
    const { container } = renderRow();
    const left = container.querySelector('.track-left')!;

    expect(left.querySelector('.track-instrument-badge, .instrument-toggle')).toBeNull();
    expect(left.querySelector('.track-pitch-step-group')).toBeNull();
    expect(left.querySelector('.transpose-dropdown, .transpose-trigger')).toBeNull();
    expect(left.querySelector('.step-count-dropdown, .step-count-trigger')).toBeNull();
    expect(left.querySelector('.pattern-tools-toggle')).toBeNull();
  });

  it('accepts a drag on dragenter so a re-targeted release still drops (lesson 62)', () => {
    const { container } = renderRow();
    const wrapper = container.querySelector('.track-row-wrapper')!;
    const dataTransfer = { dropEffect: 'none', effectAllowed: 'move' };

    const enter = createEvent.dragEnter(wrapper, { dataTransfer });
    fireEvent(wrapper, enter);

    expect(enter.defaultPrevented).toBe(true);
    expect(dataTransfer.dropEffect).toBe('move');
  });
});
