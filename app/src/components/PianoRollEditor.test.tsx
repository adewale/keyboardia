// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MAX_STEPS } from '../shared/constants';
import type { ParameterLock, Track } from '../types';
import { previewInstrument } from '../audio/audioTriggers';
import { MIDI_MAX, ROW_H } from './piano-roll-bars';
import { STEP_GEOMETRY, stepToX } from './step-geometry';
import { PianoRollEditor, type PianoRollEditorProps } from './PianoRollEditor';

vi.mock('../audio/audioTriggers', () => ({
  previewInstrument: vi.fn(),
  signalMusicIntent: vi.fn(),
}));

function makeTrack(
  id: string,
  notes: Array<[number, ParameterLock | null]>,
  overrides: Partial<Track> = {},
): Track {
  const steps = Array(MAX_STEPS).fill(false);
  const parameterLocks: (ParameterLock | null)[] = Array(MAX_STEPS).fill(null);
  for (const [step, lock] of notes) {
    steps[step] = true;
    parameterLocks[step] = lock;
  }
  return {
    id,
    name: id,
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

// jsdom lays nothing out, so the hit layer's rect sits at the origin and
// client coordinates are grid coordinates.
const xOf = (step: number) => stepToX(step, STEP_GEOMETRY);
const at = (step: number, midi: number, dx = 10) => ({
  clientX: xOf(step) + dx,
  clientY: (MIDI_MAX - midi) * ROW_H + 9,
  button: 0,
  pointerId: 1,
  pointerType: 'mouse',
});

function setup(props: Partial<PianoRollEditorProps> = {}) {
  const onToggleStep = vi.fn();
  const onSetParameterLock = vi.fn();
  const onSelectStep = vi.fn();
  const utils = render(
    <PianoRollEditor
      track={makeTrack('lead', [])}
      currentStep={-1}
      anySoloed={false}
      onToggleStep={onToggleStep}
      onSetParameterLock={onSetParameterLock}
      onSelectStep={onSelectStep}
      {...props}
    />,
  );
  const hit = utils.container.querySelector('.hit') as HTMLElement;
  return { ...utils, hit, onToggleStep, onSetParameterLock, onSelectStep };
}

function click(hit: HTMLElement, step: number, midi: number, extra: Record<string, unknown> = {}) {
  fireEvent.pointerDown(hit, { ...at(step, midi), ...extra });
  fireEvent.pointerUp(hit, { ...at(step, midi), ...extra });
}

beforeEach(() => vi.mocked(previewInstrument).mockClear());
afterEach(cleanup);

describe('PianoRollEditor rendering', () => {
  it('renders one .note per bar with step-pitch geometry', () => {
    const track = makeTrack('lead', [
      [0, { pitch: 7 }],
      [1, { pitch: 7, tie: true }],
      [2, { pitch: 7, tie: true }],
      [5, { pitch: -5, volume: 0.4 }],
    ]);
    const { container } = setup({ track });
    const notes = Array.from(container.querySelectorAll<HTMLElement>('.notes .note'));
    expect(notes).toHaveLength(2);

    expect(notes[0].style.left).toBe('0px');
    expect(notes[0].style.width).toBe(`${3 * 39 - 3}px`);
    expect(notes[0].style.top).toBe(`${(MIDI_MAX - 67) * 18 + 2}px`);
    expect(notes[0].textContent).toBe('G4');

    expect(notes[1].style.left).toBe(`${5 * 39}px`);
    expect(notes[1].style.width).toBe('36px');
    expect(notes[1].textContent).toBe('');
  });

  it('puts page 2 after the 8px page gap and stretches a bar across it', () => {
    const track = makeTrack('lead', [
      [14, null],
      [15, { tie: true }],
      [16, { tie: true }],
      [17, { tie: true }],
      [20, null],
      [12, null],
      [13, { tie: true }],
    ], { stepCount: 32 });
    const { container } = setup({ track });
    const note = (start: number) => container.querySelector<HTMLElement>(`.note[data-start="${start}"]`)!;
    expect(note(20).style.left).toBe(`${20 * 39 + 8}px`);
    // 14..17 crosses the boundary: it spans the page gap.
    expect(note(14).style.left).toBe(`${14 * 39}px`);
    expect(note(14).style.width).toBe(`${4 * 39 - 3 + 8}px`);
    // 12..13 stays inside page 1.
    expect(note(12).style.width).toBe(`${2 * 39 - 3}px`);
  });

  it('draws one line per step boundary in three weights and a band over each page gap', () => {
    const { container } = setup({ track: makeTrack('lead', [], { stepCount: 48 }) });
    const lines = Array.from(container.querySelectorAll<HTMLElement>('.lines .vline'));
    expect(lines).toHaveLength(48);
    const weight = (el: HTMLElement) => ['bar', 'beat', 'step'].find(w => el.classList.contains(w));
    expect(lines.slice(0, 5).map(weight)).toEqual(['bar', 'step', 'step', 'step', 'beat']);
    expect(lines.filter(l => l.classList.contains('bar')).map(l => l.dataset.step)).toEqual(['0', '16', '32']);
    expect(lines.filter(l => l.classList.contains('beat'))).toHaveLength(9);
    expect(lines[16].style.left).toBe(`${16 * 39 + 8}px`);
    expect(lines[33].style.left).toBe(`${33 * 39 + 16}px`);

    const gaps = Array.from(container.querySelectorAll<HTMLElement>('.lines .page-gap'));
    expect(gaps.map(g => g.dataset.step)).toEqual(['16', '32']);
    expect(gaps[0].style.left).toBe(`${16 * 39}px`);
    expect(gaps[0].style.width).toBe('8px');
    expect(gaps[1].style.left).toBe(`${32 * 39 + 8}px`);
  });

  it('maps a pointer in the page gap to the last step of the page before', () => {
    const { hit, onToggleStep } = setup({ track: makeTrack('lead', [], { stepCount: 32 }) });
    fireEvent.pointerDown(hit, { ...at(0, 60), clientX: 15 * 39 + 36 + 5 });
    fireEvent.pointerUp(hit, { ...at(0, 60), clientX: 15 * 39 + 36 + 5 });
    expect(onToggleStep).toHaveBeenLastCalledWith(15);
    click(hit, 16, 60, { clientX: 16 * 39 + 8 });
    expect(onToggleStep).toHaveBeenLastCalledWith(16);
  });

  it('sizes the grid to the track length and renders every pitch a track can sound, C0..C8', () => {
    const { container } = setup({ track: makeTrack('lead', [], { stepCount: 32 }) });
    const grid = container.querySelector<HTMLElement>('.grid')!;
    // First cell's left edge to the last cell's right edge, with one page gap.
    expect(grid.style.width).toBe(`${32 * 39 - 3 + 8}px`);
    // 60 +/- (24 of transpose + 24 of pitch lock): 97 rows.
    expect(container.querySelectorAll('.grid .row')).toHaveLength(97);
    expect(container.querySelectorAll('.keycol .key')).toHaveLength(97);
    expect(container.querySelector('.key[data-midi="108"]')).not.toBeNull();
    expect(container.querySelector('.key[data-midi="12"]')).not.toBeNull();
  });

  it('draws notes that transpose puts beyond the old C2..C6 window', () => {
    // +24 of transpose and +24 of lock is C8; -24 and -24 is C0.
    const high = setup({ track: makeTrack('lead', [[0, { pitch: 24 }]], { transpose: 24 }) });
    expect(high.container.querySelector('.note')!.getAttribute('data-midi')).toBe('108');
    expect(high.container.querySelector<HTMLElement>('.note')!.style.top).toBe('2px');
    cleanup();
    const low = setup({ track: makeTrack('lead', [[0, { pitch: -24 }]], { transpose: -24 }) });
    expect(low.container.querySelector('.note')!.getAttribute('data-midi')).toBe('12');
    expect(low.container.querySelector<HTMLElement>('.note')!.style.top).toBe(`${96 * ROW_H + 2}px`);
  });

  it('renders ghosts for visible ghost tracks only, repeated modulo their length', () => {
    const bass = makeTrack('bass', [[0, { pitch: -12 }]], { stepCount: 8 });
    const pad = makeTrack('pad', [[2, null]]);
    const { container } = setup({
      ghostTracks: [
        { track: bass, color: '#9b59b6', visible: true },
        { track: pad, color: '#3498db', visible: false },
      ],
    });
    const ghosts = Array.from(container.querySelectorAll<HTMLElement>('.ghosts .gnote'));
    expect(ghosts).toHaveLength(2); // steps 0 and 8 of a 16-step docked track
    expect(ghosts.every(g => g.dataset.ghostTrack === 'bass')).toBe(true);
    expect(ghosts[0].style.height).toBe('12px');
    expect(ghosts[1].style.left).toBe(`${8 * 39}px`);
    expect(ghosts[1].style.width).toBe('36px');
    expect(ghosts[1].classList.contains('repeat')).toBe(true);
  });

  it('marks the sounding bar and draws the playhead only while playing', () => {
    const track = makeTrack('lead', [[0, null], [1, { tie: true }], [4, null]]);
    const stopped = setup({ track });
    expect(stopped.container.querySelector('.playhead')).toBeNull();
    stopped.unmount();

    const { container } = setup({ track, currentStep: 17 }); // wraps to step 1
    expect(container.querySelector<HTMLElement>('.playhead')!.style.left).toBe('39px');
    expect(container.querySelector<HTMLElement>('.wash')!.style.left).toBe('39px');
    const notes = container.querySelectorAll('.note');
    expect(notes[0].classList.contains('playing')).toBe(true);
    expect(notes[1].classList.contains('playing')).toBe(false);
  });

  it('hides the playhead on a muted track', () => {
    const track = makeTrack('lead', [[0, null]], { muted: true });
    const { container } = setup({ track, currentStep: 0 });
    expect(container.querySelector('.playhead')).toBeNull();
    expect(container.querySelector('.note.playing')).toBeNull();
  });

  it('highlights the selected step column and shades outside the loop', () => {
    const { container } = setup({ selectedStep: 3, loopRegion: { start: 4, end: 7 } });
    expect(container.querySelector<HTMLElement>('.sel-col')!.style.left).toBe(`${3 * 39}px`);
    const shades = container.querySelectorAll<HTMLElement>('.loop-shade');
    expect(shades).toHaveLength(2);
    expect(shades[0].style.width).toBe(`${4 * 39}px`);
    expect(shades[1].style.left).toBe(`${8 * 39 - 3}px`);
  });

  it('places columns, shading and the playhead on page 2 after the page gap', () => {
    const track = makeTrack('lead', [[18, null]], { stepCount: 32 });
    const { container, hit } = setup({ track, selectedStep: 17, loopRegion: { start: 16, end: 19 }, currentStep: 18 });
    expect(container.querySelector<HTMLElement>('.sel-col')!.style.left).toBe(`${17 * 39 + 8}px`);
    const shades = container.querySelectorAll<HTMLElement>('.loop-shade');
    expect(shades[0].style.width).toBe(`${16 * 39 + 8}px`);
    expect(shades[1].style.left).toBe(`${20 * 39 + 8 - 3}px`);
    expect(container.querySelector<HTMLElement>('.playhead')!.style.left).toBe(`${18 * 39 + 8}px`);
    expect(container.querySelector<HTMLElement>('.wash')!.style.left).toBe(`${18 * 39 + 8}px`);

    fireEvent.pointerMove(hit, at(21, 64));
    expect(container.querySelector<HTMLElement>('.hl-col')!.style.left).toBe(`${21 * 39 + 8}px`);
    expect(container.querySelector<HTMLElement>('.grid .ghost')!.style.left).toBe(`${21 * 39 + 8}px`);
    expect(container.querySelector('.tip')!.textContent).toBe('E4 · step 22');
  });

  it('applies the tall detent as a class', () => {
    const { container } = setup({ detent: 'tall' });
    expect(container.querySelector('.piano-roll-editor')!.classList.contains('piano-roll-editor--tall')).toBe(true);
  });
});

describe('PianoRollEditor editing', () => {
  it('places a note on an empty cell with the right pitch and auditions it', () => {
    const { hit, onToggleStep, onSetParameterLock } = setup({
      track: makeTrack('lead', [], { transpose: 2 }),
    });
    click(hit, 6, 67); // G4 with transpose +2 -> pitch lock 5
    expect(onToggleStep).toHaveBeenCalledWith(6);
    expect(onSetParameterLock).toHaveBeenCalledWith(6, { pitch: 5 });
    expect(previewInstrument).toHaveBeenCalledWith('preview_pitch', expect.objectContaining({ pitch: 7 }));
  });

  it('paints a run across steps at the pressed pitch', () => {
    const { hit, onToggleStep, onSetParameterLock } = setup();
    fireEvent.pointerDown(hit, at(2, 64));
    fireEvent.pointerMove(hit, at(4, 64));
    fireEvent.pointerUp(hit, at(4, 64));
    expect(onToggleStep.mock.calls.map(c => c[0])).toEqual([2, 3, 4]);
    expect(onSetParameterLock).toHaveBeenCalledWith(3, { pitch: 4 });
  });

  it('removes a bar when it is clicked without moving', () => {
    const track = makeTrack('lead', [[3, null], [4, { tie: true }]]);
    const { hit, onToggleStep, onSetParameterLock } = setup({ track });
    click(hit, 3, 60);
    expect(onToggleStep.mock.calls.map(c => c[0])).toEqual([3, 4]);
    expect(onSetParameterLock).toHaveBeenCalledWith(4, null);
  });

  it('re-pitches every step of a bar on a vertical drag', () => {
    const track = makeTrack('lead', [[0, { volume: 0.5 }], [1, { tie: true }]]);
    const { hit, onToggleStep, onSetParameterLock } = setup({ track });
    fireEvent.pointerDown(hit, at(0, 60));
    fireEvent.pointerMove(hit, at(0, 62));
    fireEvent.pointerUp(hit, at(0, 62));
    expect(onSetParameterLock).toHaveBeenCalledWith(0, { volume: 0.5, pitch: 2 });
    expect(onSetParameterLock).toHaveBeenCalledWith(1, { tie: true, pitch: 2 });
    expect(onToggleStep).not.toHaveBeenCalled();
    expect(previewInstrument).toHaveBeenCalledWith('preview_pitch', expect.objectContaining({ pitch: 2 }));
  });

  it('lengthens a bar from its right edge, tying the added steps', () => {
    const track = makeTrack('lead', [[0, { pitch: 3, volume: 0.6 }]]);
    const { hit, onToggleStep, onSetParameterLock } = setup({ track });
    fireEvent.pointerDown(hit, at(0, 63, 33)); // inside the 9px resize zone
    fireEvent.pointerMove(hit, at(2, 63));
    fireEvent.pointerUp(hit, at(2, 63));
    expect(onToggleStep.mock.calls.map(c => c[0])).toEqual([1, 2]);
    expect(onSetParameterLock).toHaveBeenCalledWith(1, { tie: true, pitch: 3, volume: 0.6 });
    expect(onSetParameterLock).toHaveBeenCalledWith(2, { tie: true, pitch: 3, volume: 0.6 });
  });

  it('shortens a bar from its right edge, turning the removed steps off', () => {
    const track = makeTrack('lead', [[0, null], [1, { tie: true }], [2, { tie: true }]]);
    const { hit, onToggleStep, onSetParameterLock } = setup({ track });
    fireEvent.pointerDown(hit, at(2, 60, 33));
    fireEvent.pointerMove(hit, at(0, 60));
    fireEvent.pointerUp(hit, at(0, 60));
    expect(onToggleStep.mock.calls.map(c => c[0])).toEqual([1, 2]);
    expect(onSetParameterLock).toHaveBeenCalledWith(1, null);
    expect(onSetParameterLock).toHaveBeenCalledWith(2, null);
  });

  it('Shift+click on a cell or a bar selects the step without editing', () => {
    const track = makeTrack('lead', [[4, null], [5, { tie: true }]]);
    const { hit, onToggleStep, onSetParameterLock, onSelectStep } = setup({ track });
    click(hit, 9, 65, { shiftKey: true });
    expect(onSelectStep).toHaveBeenLastCalledWith(9);
    click(hit, 5, 60, { shiftKey: true });
    expect(onSelectStep).toHaveBeenLastCalledWith(4); // the bar's first step
    expect(onToggleStep).not.toHaveBeenCalled();
    expect(onSetParameterLock).not.toHaveBeenCalled();
  });

  it('a second pointer cannot start, cancel or end the first pointer\'s drag', () => {
    const { hit, onToggleStep } = setup();
    const releasePointerCapture = vi.fn();
    Object.assign(hit, {
      setPointerCapture: vi.fn(),
      hasPointerCapture: (id: number) => id === 1,
      releasePointerCapture,
    });
    const first = (step: number) => ({ ...at(step, 64), pointerId: 1, pointerType: 'touch' });
    const second = (step: number) => ({ ...at(step, 64), pointerId: 2, pointerType: 'touch' });

    fireEvent.pointerDown(hit, first(2));
    fireEvent.pointerMove(hit, first(3));
    fireEvent.pointerDown(hit, second(10));
    fireEvent.pointerMove(hit, second(12));
    fireEvent.pointerCancel(hit, second(12));
    fireEvent.pointerUp(hit, second(12));
    fireEvent.lostPointerCapture(hit, second(12));
    expect(releasePointerCapture).not.toHaveBeenCalled();

    // The first pointer's drag is still live: it keeps painting.
    fireEvent.pointerMove(hit, first(5));
    expect(onToggleStep.mock.calls.map(c => c[0])).toEqual([2, 3, 4, 5]);
    fireEvent.pointerCancel(hit, first(5));
    expect(releasePointerCapture).toHaveBeenCalledWith(1);
    expect(releasePointerCapture).not.toHaveBeenCalledWith(2);
    fireEvent.pointerMove(hit, first(7));
    expect(onToggleStep.mock.calls.map(c => c[0])).toEqual([2, 3, 4, 5]);
  });

  it('losing pointer capture ends the drag without treating it as a tap', () => {
    const track = makeTrack('lead', [[3, null]]);
    const { hit, onToggleStep } = setup({ track });
    fireEvent.pointerDown(hit, at(3, 60));
    fireEvent.lostPointerCapture(hit, at(3, 60));
    fireEvent.pointerUp(hit, at(3, 60));
    fireEvent.pointerMove(hit, at(3, 62));
    expect(onToggleStep).not.toHaveBeenCalled();
  });

  it('long-press on a bar with touch selects its step instead of removing it', () => {
    vi.useFakeTimers();
    try {
      const track = makeTrack('lead', [[2, null]]);
      const { hit, onToggleStep, onSelectStep } = setup({ track });
      fireEvent.pointerDown(hit, { ...at(2, 60), pointerType: 'touch' });
      act(() => { vi.advanceTimersByTime(400); });
      fireEvent.pointerUp(hit, { ...at(2, 60), pointerType: 'touch' });
      expect(onSelectStep).toHaveBeenCalledWith(2);
      expect(onToggleStep).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('read-only suppresses edits, the hover ghost and edit cursors', () => {
    const track = makeTrack('lead', [[0, null]]);
    const { hit, container, onToggleStep, onSetParameterLock, onSelectStep } = setup({ track, readOnly: true });
    fireEvent.pointerMove(hit, at(5, 64));
    expect(container.querySelector('.grid .ghost')).toBeNull();
    expect(hit.style.cursor).toBe('default');
    click(hit, 5, 64);
    click(hit, 0, 60);
    click(hit, 5, 64, { shiftKey: true });
    expect(onToggleStep).not.toHaveBeenCalled();
    expect(onSetParameterLock).not.toHaveBeenCalled();
    expect(onSelectStep).not.toHaveBeenCalled();
  });

  it('keys still audition when read-only', () => {
    const { container } = setup({ readOnly: true });
    fireEvent.pointerDown(container.querySelector('.key[data-midi="64"]')!);
    expect(previewInstrument).toHaveBeenCalledWith('preview_pitch', expect.objectContaining({ pitch: 4, duration: 0.18 }));
  });

  it('a touch swipe on the keyboard scrolls the roll, which the hit layer cannot', () => {
    const { container, onToggleStep } = setup();
    const scroller = container.querySelector<HTMLElement>('.dock-scroll')!;
    scroller.scrollTop = 300;
    const keys = container.querySelector<HTMLElement>('.piano-roll-editor__left')!;
    const key = container.querySelector<HTMLElement>('.key[data-midi="60"]')!;
    const touch = { pointerId: 7, pointerType: 'touch' };
    fireEvent.pointerDown(key, { ...touch, clientY: 200 });
    fireEvent.pointerMove(key, { ...touch, clientY: 120 });
    expect(scroller.scrollTop).toBe(380);
    fireEvent.pointerMove(keys, { ...touch, clientY: 260 });
    expect(scroller.scrollTop).toBe(240);
    fireEvent.pointerUp(key, { ...touch, clientY: 260 });
    // The swipe has ended: later moves and a mouse drag do not scroll.
    fireEvent.pointerMove(key, { ...touch, clientY: 0 });
    fireEvent.pointerDown(key, { pointerId: 1, pointerType: 'mouse', clientY: 200 });
    fireEvent.pointerMove(key, { pointerId: 1, pointerType: 'mouse', clientY: 100 });
    expect(scroller.scrollTop).toBe(240);
    expect(onToggleStep).not.toHaveBeenCalled();
  });

  it('snaps a placement to the scale under scale lock', () => {
    const { hit, onSetParameterLock, container } = setup({
      scale: { root: 'C', scaleId: 'major', locked: true },
    });
    expect(container.querySelector('.row.scale-out')).not.toBeNull();
    click(hit, 1, 61); // C#4 is out of C major -> C4
    expect(onSetParameterLock).not.toHaveBeenCalled(); // C4 is pitch 0 on an empty step
    click(hit, 2, 66); // F#4 -> F4
    expect(onSetParameterLock).toHaveBeenCalledWith(2, { pitch: 5 });
  });
});

describe('PianoRollEditor writable rows', () => {
  it('marks the rows a track cannot reach at its transpose, and leaves the rest alone', () => {
    // At transpose 0 a lock of -24..+24 reaches C2..C6.
    const { container } = setup();
    const unwritable = Array.from(container.querySelectorAll('.grid .row.unwritable'));
    expect(unwritable).toHaveLength(97 - 49);
    expect(container.querySelector('.row[data-midi="84"]')!.classList.contains('unwritable')).toBe(false);
    expect(container.querySelector('.row[data-midi="85"]')!.classList.contains('unwritable')).toBe(true);
    expect(container.querySelector('.row[data-midi="36"]')!.classList.contains('unwritable')).toBe(false);
    expect(container.querySelector('.row[data-midi="35"]')!.classList.contains('unwritable')).toBe(true);
  });

  it('moves the writable rows with the transpose', () => {
    const { container } = setup({ track: makeTrack('lead', [], { transpose: 12 }) });
    expect(container.querySelector('.row[data-midi="96"]')!.classList.contains('unwritable')).toBe(false);
    expect(container.querySelector('.row[data-midi="97"]')!.classList.contains('unwritable')).toBe(true);
    expect(container.querySelector('.row[data-midi="48"]')!.classList.contains('unwritable')).toBe(false);
    expect(container.querySelector('.row[data-midi="47"]')!.classList.contains('unwritable')).toBe(true);
  });

  it('takes no placement on an unreachable row: nothing written, previewed or auditioned', () => {
    const { hit, container, onToggleStep, onSetParameterLock } = setup();
    fireEvent.pointerMove(hit, at(2, 85));
    // No placement preview, and the readout says why.
    expect(container.querySelector('.grid .ghost')).toBeNull();
    expect(container.querySelector('.tip')!.textContent).toBe('C#6 · step 3 · out of this track\'s reach');

    click(hit, 2, 85);
    expect(onToggleStep).not.toHaveBeenCalled();
    expect(onSetParameterLock).not.toHaveBeenCalled();
    expect(previewInstrument).not.toHaveBeenCalled();

    // The last reachable row still takes a note, at the largest lock.
    click(hit, 2, 84);
    expect(onToggleStep).toHaveBeenCalledWith(2);
    expect(onSetParameterLock).toHaveBeenCalledWith(2, { pitch: 24 });
  });

  it('never writes a lock beyond -24..+24 at a non-zero transpose', () => {
    // Transposed down an octave, C6 would need a lock of +36.
    const { hit, onToggleStep, onSetParameterLock } = setup({ track: makeTrack('lead', [], { transpose: -12 }) });
    click(hit, 0, 84);
    expect(onToggleStep).not.toHaveBeenCalled();
    expect(onSetParameterLock).not.toHaveBeenCalled();
    // C5 is the top of its reach: 60 - 12 + 24.
    click(hit, 0, 72);
    expect(onSetParameterLock).toHaveBeenCalledWith(0, { pitch: 24 });
  });

  it('stops a re-pitch drag at the edge of the track\'s reach', () => {
    const track = makeTrack('lead', [[0, { pitch: 23 }]]);
    const { hit, onSetParameterLock } = setup({ track });
    fireEvent.pointerDown(hit, at(0, 83));
    fireEvent.pointerMove(hit, at(0, 84));
    expect(onSetParameterLock).toHaveBeenLastCalledWith(0, { pitch: 24 });
    // Dragging on, past the last reachable row, changes nothing more.
    fireEvent.pointerMove(hit, at(0, 86));
    fireEvent.pointerMove(hit, at(0, 90));
    expect(onSetParameterLock).toHaveBeenCalledTimes(1);
    fireEvent.pointerUp(hit, at(0, 90));
    expect(onSetParameterLock).toHaveBeenCalledTimes(1);
  });

  it('stops painting at the edge too', () => {
    const { hit, onSetParameterLock } = setup();
    fireEvent.pointerDown(hit, at(0, 84));
    fireEvent.pointerMove(hit, at(1, 84));
    const before = onSetParameterLock.mock.calls.length;
    fireEvent.pointerMove(hit, at(2, 85));
    fireEvent.pointerUp(hit, at(2, 85));
    expect(onSetParameterLock.mock.calls.length).toBe(before);
  });

  it('snaps to the scale inside the reachable rows only', () => {
    // C minor pentatonic at transpose 0: the reach ends at C6 (84), which is
    // in the scale. D#... one below is B5 (83), out of scale: it snaps down
    // to A#5 (82), never up past the reach.
    const scale = { root: 'C', scaleId: 'minor-pentatonic', locked: true };
    const { hit, onSetParameterLock } = setup({ scale });
    click(hit, 0, 83);
    const lock = onSetParameterLock.mock.calls.at(-1)![1] as { pitch: number };
    expect(60 + lock.pitch).toBeLessThanOrEqual(84);
    expect([82, 84]).toContain(60 + lock.pitch);
  });
});

describe('PianoRollEditor opening view', () => {
  // jsdom has no layout: give the grid viewport a height, per test.
  let bodyHeight = 0;
  const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientHeight');
  beforeEach(() => {
    bodyHeight = 252;
    Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
      configurable: true,
      get(this: HTMLElement) { return this.classList.contains('dock-scroll') ? bodyHeight : 0; },
    });
  });
  afterEach(() => {
    if (original) Object.defineProperty(HTMLElement.prototype, 'clientHeight', original);
  });
  const scrollTop = (container: HTMLElement) => container.querySelector<HTMLElement>('.dock-scroll')!.scrollTop;
  const rowTop = (midi: number) => (MIDI_MAX - midi) * ROW_H;

  it('frames a part that fits with the spare height split above and below', () => {
    // C4..G4 plus two rows of padding at each end is 12 rows: 216px of 252.
    const onRaiseDetent = vi.fn();
    const { container } = setup({ track: makeTrack('lead', [[0, null], [4, { pitch: 7 }]]), onRaiseDetent });
    expect(scrollTop(container)).toBe(rowTop(69) - (252 - 12 * ROW_H) / 2);
    expect(onRaiseDetent).not.toHaveBeenCalled();
  });

  it('asks for the tall detent when the part does not fit the compact body', () => {
    // An octave and a fifth: 20 + 5 rows = 450px, more than 252.
    const onRaiseDetent = vi.fn();
    const track = makeTrack('lead', [[0, { pitch: -8 }], [4, { pitch: 12 }]]);
    const { container } = setup({ track, onRaiseDetent });
    expect(onRaiseDetent).toHaveBeenCalledTimes(1);
    // Framed for the 432px body it is about to have: the notes centred,
    // because 450px does not fit even that.
    const shown = (72 + 2 - (52 - 2) + 1) * ROW_H;
    expect(scrollTop(container)).toBe(Math.round(rowTop(74) - (432 - shown) / 2));
  });

  it('never lowers the detent, and asks once per track', () => {
    bodyHeight = 432;
    const onRaiseDetent = vi.fn();
    const { rerender } = setup({ detent: 'tall', track: makeTrack('lead', [[0, null]]), onRaiseDetent });
    expect(onRaiseDetent).not.toHaveBeenCalled();
    // An edit that widens the part later does not re-run the opening view.
    rerender(
      <PianoRollEditor
        track={makeTrack('lead', [[0, { pitch: -20 }], [4, { pitch: 20 }]])}
        currentStep={-1}
        anySoloed={false}
        detent="tall"
        onSetParameterLock={vi.fn()}
        onRaiseDetent={onRaiseDetent}
      />,
    );
    expect(onRaiseDetent).not.toHaveBeenCalled();
  });

  it.each([-24, 0, 24])('centres an empty part on C4 at transpose %i', (transpose) => {
    const { container } = setup({ track: makeTrack('lead', [], { transpose }) });
    expect(scrollTop(container)).toBe(Math.round((MIDI_MAX - 60 + 0.5) * ROW_H - 126));
  });

  it('keeps a note at the top of the grid reachable when its padding is clipped', () => {
    const { container } = setup({ track: makeTrack('lead', [[0, { pitch: 24 }]], { transpose: 24 }) });
    // C8 is row 0: there is nothing above it to pad with.
    expect(scrollTop(container)).toBe(0);
  });
});

describe('PianoRollEditor scale lock', () => {
  // Moved from the retired ChromaticGrid: scale lock constrains new notes but
  // never hides or traps a note already off the scale.
  it('keeps an old out-of-scale note visible and removable while new notes snap into the scale', () => {
    const track = makeTrack('lead', [[0, { pitch: 1 }]]); // C#4, off C minor pentatonic
    const { hit, container, onToggleStep, onSetParameterLock } = setup({
      track,
      scale: { root: 'C', scaleId: 'minor-pentatonic', locked: true },
    });

    // The note is drawn on its own row, which is marked out of scale.
    expect(container.querySelector('.note[data-start="0"]')!.getAttribute('data-midi')).toBe('61');
    expect(container.querySelector('.key[data-midi="61"]')!.classList.contains('scale-out')).toBe(true);

    // A new note on that row lands on the nearest in-scale pitch (C4).
    click(hit, 1, 61);
    expect(onToggleStep).toHaveBeenCalledWith(1);
    expect(onSetParameterLock).not.toHaveBeenCalledWith(1, { pitch: 1 });

    // Tapping the old note removes it.
    onToggleStep.mockClear();
    click(hit, 0, 61);
    expect(onToggleStep).toHaveBeenCalledWith(0);
  });

  it('marks the root and fifth rows and keys for the session key', () => {
    const { container } = setup({ scale: { root: 'D', scaleId: 'major', locked: false } });
    const key = (midi: number) => container.querySelector(`.key[data-midi="${midi}"]`)!;
    expect(key(62).classList.contains('root')).toBe(true); // D4
    expect(key(69).classList.contains('fifth')).toBe(true); // A4
    expect(key(60).classList.contains('root')).toBe(false);
    // Unlocked: no row is out of scale.
    expect(container.querySelector('.row.scale-out')).toBeNull();
  });
});

describe('PianoRollEditor hover', () => {
  it('shows the crosshair, the hover ghost, the key highlight and a tooltip', () => {
    const { hit, container } = setup();
    fireEvent.pointerMove(hit, at(6, 67));
    expect(container.querySelector('.grid')!.classList.contains('hovering')).toBe(true);
    expect(container.querySelector('.grid .ghost')).not.toBeNull();
    expect(container.querySelector('.key[data-midi="67"]')!.classList.contains('hover')).toBe(true);
    expect(container.querySelector('.tip')!.textContent).toBe('G4 · step 7');
    expect(hit.style.cursor).toBe('crosshair');
  });

  it('describes a bar and offers the resize cursor at its right edge', () => {
    const track = makeTrack('lead', [[0, { volume: 0.8 }], [1, { tie: true }], [2, { tie: true }]]);
    const { hit, container } = setup({ track });
    fireEvent.pointerMove(hit, at(1, 60));
    expect(container.querySelector('.tip')!.textContent).toBe('C4 · 3 steps · vol 80%');
    // The bar carries that volume as its level, and no colour of its own.
    const bar = container.querySelector<HTMLElement>('.note[data-start="0"]')!;
    expect(bar.style.getPropertyValue('--note-velocity')).toBe('0.8');
    expect(bar.style.background).toBe('');
    expect(hit.style.cursor).toBe('grab');
    fireEvent.pointerMove(hit, at(2, 60, 33));
    expect(hit.style.cursor).toBe('ew-resize');
  });

  it('flags pitches below the instrument and hides the ghost on scale-out rows', () => {
    const { hit, container } = setup({
      track: makeTrack('lead', [], { sampleId: 'synth:lead' }),
      scale: { root: 'C', scaleId: 'major', locked: true },
    });
    fireEvent.pointerMove(hit, at(0, 37));
    expect(container.querySelector('.grid .ghost')).toBeNull();
    expect(container.querySelector('.tip')!.textContent).toBe('C#2 · step 1 · below the instrument');
    // synth:lead plays from C3: rows below it are hatched as out of range.
    expect(container.querySelector('.key[data-midi="47"]')!.classList.contains('out')).toBe(true);
    expect(container.querySelector('.key[data-midi="48"]')!.classList.contains('out')).toBe(false);
  });
});
