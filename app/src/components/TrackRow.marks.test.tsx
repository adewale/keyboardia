// @vitest-environment jsdom
/**
 * Lock marks in a row (specs/PIANO-ROLL-DOCK.md, Shared colour, state and
 * typography contract): the row hands every cell the mark step-marks.ts
 * computes for it, on melodic and drum tracks alike, and draws nothing else
 * over or under its cells.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import type { ParameterLock, Track } from '../types';
import { TrackRow } from './TrackRow';

vi.mock('../audio/prepare-instrument', () => ({
  prepareInstrument: vi.fn(),
}));

afterEach(() => {
  cleanup();
});

function makeTrack(notes: Array<[number, ParameterLock | null]>, overrides: Partial<Track> = {}): Track {
  const steps = Array(128).fill(false);
  const parameterLocks: (ParameterLock | null)[] = Array(128).fill(null);
  for (const [step, lock] of notes) {
    steps[step] = true;
    parameterLocks[step] = lock;
  }
  return {
    id: 'lead',
    name: 'Lead',
    sampleId: 'synth:lead',
    steps,
    parameterLocks,
    volume: 1,
    muted: false,
    soloed: false,
    transpose: 0,
    stepCount: 16,
    ...overrides,
  };
}

function renderRow(track: Track, overrides: Partial<React.ComponentProps<typeof TrackRow>> = {}) {
  return render(
    <TrackRow
      track={track}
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
      onSetParameterLock={vi.fn()}
      {...overrides}
    />
  );
}

const cellAt = (container: HTMLElement, step: number) =>
  container.querySelector<HTMLElement>(`.step-cell[data-step-index="${step}"]`)!;
const badgeAt = (container: HTMLElement, step: number) =>
  cellAt(container, step).querySelector('[data-testid="step-pitch-badge"]')?.textContent ?? null;
const level = (container: HTMLElement, step: number) =>
  cellAt(container, step).style.getPropertyValue('--note-velocity');

describe('TrackRow lock marks', () => {
  it('gives each cell its level and its pitch badge', () => {
    const track = makeTrack([[0, { pitch: 7 }], [4, { pitch: -5, volume: 0.5 }], [8, { volume: 0.3 }], [12, null]]);
    const { container } = renderRow(track);

    expect([0, 4, 8, 12].map(step => badgeAt(container, step))).toEqual(['↑7', '↓5', null, null]);
    expect([0, 4, 8, 12].map(step => level(container, step))).toEqual(['1', '0.5', '0.3', '1']);
    // A step that is off has no level and no badge.
    expect(level(container, 1)).toBe('');
    expect(badgeAt(container, 1)).toBeNull();
  });

  it('fuses a tied run into one shape that carries its attack\'s level and one badge', () => {
    const track = makeTrack([
      [2, { pitch: 3, volume: 0.5 }],
      [3, { tie: true, pitch: 12, volume: 0.9 }],
      [4, { tie: true }],
      [6, null],
    ]);
    const { container } = renderRow(track);

    expect([2, 3, 4].map(step => level(container, step))).toEqual(['0.5', '0.5', '0.5']);
    expect([2, 3, 4].map(step => badgeAt(container, step))).toEqual(['↑3', null, null]);
    expect(cellAt(container, 2).className).toMatch(/\btie-next\b/);
    expect(cellAt(container, 2).className).not.toMatch(/\btie\b(?!-)/);
    expect(cellAt(container, 3).className).toMatch(/\btie\b(?!-)/);
    expect(cellAt(container, 3).className).toMatch(/\btie-next\b/);
    expect(cellAt(container, 4).className).toMatch(/\btie\b(?!-)/);
    expect(cellAt(container, 4).className).not.toMatch(/\btie-next\b/);
    expect(container.querySelectorAll('[data-testid="step-tie-bridge"]')).toHaveLength(2);
    // The next note is its own shape.
    expect(cellAt(container, 6).className).not.toMatch(/\btie/);
  });

  it('keeps the badges when transpose or the rest of the pattern changes', () => {
    const notes: Array<[number, ParameterLock | null]> = [[0, { pitch: 7 }], [4, null]];
    const { container, unmount } = renderRow(makeTrack(notes));
    const before = [0, 4].map(step => badgeAt(container, step));
    unmount();

    const wider = renderRow(makeTrack([...notes, [8, { pitch: -24 }]], { transpose: 12 }));
    expect([0, 4].map(step => badgeAt(wider.container, step))).toEqual(before);
  });

  it('marks drum rows too: level, kept lock and fold are not melodic-only', () => {
    const track = makeTrack([[0, { volume: 0.6 }], [4, { attack: 0.2 }]], { id: 'kick', name: 'Kick', sampleId: 'kick' });
    track.parameterLocks[9] = { volume: 0.4 };
    const { container } = renderRow(track);

    expect(level(container, 0)).toBe('0.6');
    expect(cellAt(container, 4).querySelector('[data-testid="step-envelope-fold"]')).not.toBeNull();
    expect(cellAt(container, 9).classList.contains('kept-lock')).toBe(true);
    expect(cellAt(container, 9).classList.contains('active')).toBe(false);
  });

  it('draws nothing over or under the row: the cells carry every mark, docked or not', () => {
    const track = makeTrack([[0, { pitch: -12 }], [4, { pitch: 12 }]]);
    for (const dockedPane of [null, 'notes'] as const) {
      const { container, unmount } = renderRow(track, { dockedPane });
      const steps = container.querySelector('.steps')!;
      // Only cells in the steps container: no SVG overlay over or under them.
      expect(Array.from(steps.children).every(child => child.classList.contains('step-cell'))).toBe(true);
      expect(container.querySelector('svg.pitch-contour, .contour-dot, [data-testid="step-contour"]')).toBeNull();
      expect(container.querySelectorAll('[data-testid="step-pitch-badge"]')).toHaveLength(2);
      unmount();
    }
  });
});
