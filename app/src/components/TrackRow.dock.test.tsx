// @vitest-environment jsdom
/**
 * Editor dock (specs/PIANO-ROLL-DOCK.md): the row owns no pitch panel, p-lock
 * strip, pattern tools or FM panel. Its Notes and Tools boxes, its value
 * chips and its step cells ask StepSequencer to dock the track, the row shows
 * the docked state it is given, and the name previews without docking.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import type { Track } from '../types';
import { TrackRow } from './TrackRow';

vi.mock('../audio/prepare-instrument', () => ({
  prepareInstrument: vi.fn(),
}));

const previewInstrument = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../audio/audioTriggers', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../audio/audioTriggers')>()),
  previewInstrument,
}));

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  previewInstrument.mockClear();
});

function makeTrack(overrides: Partial<Track> = {}): Track {
  const steps = Array(128).fill(false);
  steps[0] = true;
  steps[4] = true;
  return {
    id: 'lead',
    name: 'Lead',
    sampleId: 'synth:lead',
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
      onSetParameterLock={vi.fn()}
      {...overrides}
    />
  );
}

describe('TrackRow and the editor dock', () => {
  it('renders no pitch panel of its own', () => {
    const { container } = renderRow();

    expect(container.querySelector('.chromatic-grid')).toBeNull();
    expect(container.querySelector('.piano-roll-editor')).toBeNull();
    expect(container.querySelector('.pitch-view-header')).toBeNull();
    expect(container.querySelector('[id^="pitch-panel-"]')).toBeNull();
    // Pattern tools, the FM panel and the p-lock strip moved to the dock; the
    // velocity lane, a row of cells, keeps its inline panel.
    expect(container.querySelector('.pattern-tools-panel')).toBeNull();
    expect(container.querySelector('.fm-controls-panel, .fm-slider')).toBeNull();
    expect(container.querySelector('.plock-inline')).toBeNull();
    expect(container.querySelectorAll('.panel-animation-container')).toHaveLength(1);
    expect(container.querySelector('.panel-animation-container')?.id).toBe('velocity-panel-lead');
  });

  it('renders no FM panel under an FM track', () => {
    const { container } = renderRow({ track: makeTrack({ sampleId: 'tone:fm-bass' }) });
    expect(container.querySelector('.fm-controls-panel, .fm-slider')).toBeNull();
  });

  it('asks for the Step pane on Shift+click of an active cell, and opens no strip', () => {
    const onSelectDockStep = vi.fn();
    const { container } = renderRow({ onSelectDockStep });
    const cells = container.querySelectorAll<HTMLElement>('.step-cell');

    fireEvent.pointerDown(cells[4], { button: 0, shiftKey: true, pointerId: 1 });
    expect(onSelectDockStep).toHaveBeenCalledWith(4);
    expect(container.querySelector('.plock-inline')).toBeNull();

    // An inactive cell has no lock to edit.
    fireEvent.pointerDown(cells[1], { button: 0, shiftKey: true, pointerId: 1 });
    expect(onSelectDockStep).toHaveBeenCalledTimes(1);
  });

  it('rings the step the dock is editing', () => {
    const { container } = renderRow({ dockSelectedStep: 4 });
    const selected = Array.from(container.querySelectorAll('.step-cell.selected'))
      .map(cell => cell.getAttribute('data-step-index'));
    expect(selected).toEqual(['4']);
  });

  it('asks for Notes from the Notes box', () => {
    const onToggleNotes = vi.fn();
    renderRow({ onToggleNotes });

    const notes = screen.getByRole('button', { name: 'Notes: the piano roll for Lead' });
    expect(notes.getAttribute('aria-controls')).toBe('editor-dock');
    expect(notes.getAttribute('aria-pressed')).toBe('false');
    expect(notes.getAttribute('aria-expanded')).toBe('false');
    expect(notes.classList.contains('expanded')).toBe(false);
    // Lesson 61: the box sits in a placed tray of .track-left.
    expect(notes.parentElement?.classList.contains('track-view-tray')).toBe(true);
    expect(notes.parentElement?.parentElement?.classList.contains('track-left')).toBe(true);

    fireEvent.click(notes);
    expect(onToggleNotes).toHaveBeenCalledOnce();
  });

  it('fills the Notes box only while this track is docked in Notes', () => {
    const { container } = renderRow({ dockedPane: 'notes' });

    expect(container.querySelector('.track-row-wrapper')?.classList.contains('docked')).toBe(true);
    const notes = screen.getByRole('button', { name: 'Notes: the piano roll for Lead' });
    expect(notes.classList.contains('expanded')).toBe(true);
    expect(notes.getAttribute('aria-pressed')).toBe('true');
    const tools = screen.getByRole('button', { name: 'Tools for Lead' });
    expect(tools.classList.contains('expanded')).toBe(false);
    expect(tools.getAttribute('aria-pressed')).toBe('false');
  });

  it('fills the Tools box only while this track is docked in Track', () => {
    const { container } = renderRow({ dockedPane: 'track' });

    expect(container.querySelector('.track-row-wrapper')?.classList.contains('docked')).toBe(true);
    expect(screen.getByRole('button', { name: 'Tools for Lead' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: 'Notes: the piano roll for Lead' }).getAttribute('aria-pressed')).toBe('false');
  });

  it('is docked in Step with neither view box filled', () => {
    const { container } = renderRow({ dockedPane: 'step' });

    expect(container.querySelector('.track-row-wrapper')?.classList.contains('docked')).toBe(true);
    expect(container.querySelectorAll('.track-view-tray .expanded')).toHaveLength(0);
  });

  it('is not docked by default', () => {
    const { container } = renderRow();

    expect(container.querySelector('.track-row-wrapper')?.classList.contains('docked')).toBe(false);
  });

  it('previews from the name after the rename window, without docking', () => {
    vi.useFakeTimers();
    const onToggleNotes = vi.fn();
    const onOpenTrackPane = vi.fn();
    const onToggleTrackPane = vi.fn();
    const { container } = renderRow({ onToggleNotes, onOpenTrackPane, onToggleTrackPane });

    fireEvent.click(container.querySelector('.track-name')!);
    // The name waits out the double-click window before acting.
    act(() => { vi.advanceTimersByTime(199); });
    expect(previewInstrument).not.toHaveBeenCalled();
    act(() => { vi.advanceTimersByTime(1); });
    expect(previewInstrument).toHaveBeenCalledOnce();
    expect(previewInstrument).toHaveBeenCalledWith('preview_transpose', expect.objectContaining({ sampleId: 'synth:lead', pitch: 0 }));
    expect(onToggleNotes).not.toHaveBeenCalled();
    expect(onOpenTrackPane).not.toHaveBeenCalled();
    expect(onToggleTrackPane).not.toHaveBeenCalled();
  });

  it('previews a drum from its name too, and its Notes box cannot be pressed', () => {
    vi.useFakeTimers();
    const onToggleNotes = vi.fn();
    const { container } = renderRow({ track: makeTrack({ id: 'kick', name: 'Kick', sampleId: 'kick' }), onToggleNotes });

    const notes = screen.getByRole('button', { name: 'No pitch view for Kick' });
    fireEvent.click(notes);
    expect(onToggleNotes).not.toHaveBeenCalled();

    fireEvent.click(container.querySelector('.track-name')!);
    act(() => { vi.advanceTimersByTime(200); });
    expect(previewInstrument).toHaveBeenCalledWith('preview_transpose', expect.objectContaining({ sampleId: 'kick' }));
  });

  it('opens the editor from the name in landscape instead of previewing', () => {
    vi.useFakeTimers();
    const onToggleTrackPane = vi.fn();
    const { container } = renderRow({ orientationMode: 'landscape', onToggleTrackPane, dockedPane: 'track' });

    const name = container.querySelector('.track-name')!;
    expect(name.getAttribute('aria-expanded')).toBe('true');
    expect(name.getAttribute('aria-controls')).toBe('editor-dock');
    fireEvent.click(name);
    act(() => { vi.advanceTimersByTime(200); });
    expect(onToggleTrackPane).toHaveBeenCalledOnce();
    expect(previewInstrument).not.toHaveBeenCalled();
  });
});
