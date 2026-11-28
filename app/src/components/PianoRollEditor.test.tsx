// @vitest-environment jsdom
import { act, cleanup, fireEvent, render } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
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

/**
 * A locked scale folds the roll to the scale's rows by default. Pressing the
 * fold that is on unfolds, back to the chromatic rows these tests address by
 * pitch.
 */
function unfold(container: HTMLElement) {
  fireEvent.click(container.querySelector('.roll-view-tools .dock-chip[aria-pressed="true"]')!);
}
const foldChip = (container: HTMLElement, name: 'Scale' | 'Used') =>
  Array.from(container.querySelectorAll<HTMLButtonElement>('.roll-view-tools .dock-chips .dock-chip'))
    .find(chip => chip.textContent === name)!;
const rowMidis = (container: HTMLElement) =>
  Array.from(container.querySelectorAll('.grid .row')).map(row => Number(row.getAttribute('data-midi')));
/** Client coordinates of a step on the nth shown row, for a folded roll. */
const atRow = (step: number, row: number, rowHeight: number) => ({
  clientX: xOf(step) + 10,
  clientY: row * rowHeight + rowHeight / 2,
  button: 0,
  pointerId: 1,
  pointerType: 'mouse',
});

// jsdom has no layout, so the grid viewport has no height. A test that needs
// one sets `bodyHeight`; it is cleared after every test. The stub lives on
// HTMLElement.prototype for the whole file (jsdom's own getter is on Element)
// and is removed at the end.
let bodyHeight = 0;
beforeAll(() => {
  Object.defineProperty(HTMLElement.prototype, 'clientHeight', {
    configurable: true,
    get(this: HTMLElement) { return this.classList.contains('dock-scroll') ? bodyHeight : 0; },
  });
});
afterAll(() => {
  delete (HTMLElement.prototype as { clientHeight?: number }).clientHeight;
});

beforeEach(() => vi.mocked(previewInstrument).mockClear());
afterEach(() => {
  cleanup();
  bodyHeight = 0;
});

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
    unfold(container);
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
    const { hit, container, onSetParameterLock } = setup({ scale });
    unfold(container);
    click(hit, 0, 83);
    const lock = onSetParameterLock.mock.calls.at(-1)![1] as { pitch: number };
    expect(60 + lock.pitch).toBeLessThanOrEqual(84);
    expect([82, 84]).toContain(60 + lock.pitch);
  });
});

describe('PianoRollEditor opening view', () => {
  // The compact body, unless a test says otherwise.
  beforeEach(() => {
    bodyHeight = 252;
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

describe('PianoRollEditor fold', () => {
  const cMinorPentatonic = { root: 'C', scaleId: 'minor-pentatonic', locked: false };

  it('is chromatic by default, with both folds off', () => {
    const { container } = setup({ scale: cMinorPentatonic, track: makeTrack('lead', [[0, null]]) });
    expect(rowMidis(container)).toHaveLength(97);
    expect(foldChip(container, 'Scale').getAttribute('aria-pressed')).toBe('false');
    expect(foldChip(container, 'Used').getAttribute('aria-pressed')).toBe('false');
    expect(container.querySelector('.piano-roll-editor')!.classList.contains('piano-roll-editor--folded')).toBe(false);
  });

  it('folds to the scale by default while the scale lock is on', () => {
    const { container } = setup({ scale: { ...cMinorPentatonic, locked: true }, track: makeTrack('lead', [[0, null]]) });
    expect(foldChip(container, 'Scale').getAttribute('aria-pressed')).toBe('true');
    // C, D#, F, G, A# across C0..C8: 41 rows.
    expect(rowMidis(container)).toHaveLength(41);
    expect(rowMidis(container).every(midi => [0, 3, 5, 7, 10].includes(midi % 12))).toBe(true);
    expect(container.querySelector('.piano-roll-editor')!.classList.contains('piano-roll-editor--folded')).toBe(true);
  });

  it('keeps every row that holds a note or a ghost: an out-of-scale note is never hidden', () => {
    // E4 (64) and the ghost's C#4 (61) are outside C minor pentatonic.
    const ghost = makeTrack('bass', [[2, { pitch: 1 }]]);
    const { container } = setup({
      scale: { ...cMinorPentatonic, locked: true },
      track: makeTrack('lead', [[0, { pitch: 4 }]]),
      ghostTracks: [{ track: ghost, color: '#9b59b6', visible: true }],
    });
    expect(rowMidis(container)).toHaveLength(43);
    expect(rowMidis(container)).toContain(64);
    expect(rowMidis(container)).toContain(61);
    expect(container.querySelector('.note[data-midi="64"]')).not.toBeNull();
    expect(container.querySelector('.gnote')).not.toBeNull();
  });

  it('folds to the pitches in use, and pressing the fold that is on unfolds', () => {
    const track = makeTrack('lead', [[0, null], [2, { pitch: 7 }], [4, { pitch: 12 }], [6, { pitch: 7 }]]);
    const { container } = setup({ scale: cMinorPentatonic, track });
    fireEvent.click(foldChip(container, 'Used'));
    expect(rowMidis(container)).toEqual([72, 67, 60]);
    expect(foldChip(container, 'Used').getAttribute('aria-pressed')).toBe('true');
    expect(foldChip(container, 'Scale').getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(foldChip(container, 'Used'));
    expect(rowMidis(container)).toHaveLength(97);
    expect(foldChip(container, 'Used').getAttribute('aria-pressed')).toBe('false');
  });

  it('starts each fold clean: switching from Scale to Used leaves no scale rows behind', () => {
    const track = makeTrack('lead', [[0, null], [2, { pitch: 7 }]]);
    const { container } = setup({ scale: { ...cMinorPentatonic, locked: true }, track });
    expect(rowMidis(container)).toHaveLength(41);
    fireEvent.click(foldChip(container, 'Used'));
    expect(rowMidis(container)).toEqual([67, 60]);
    // And back: the scale's rows, not the two that Used kept.
    fireEvent.click(foldChip(container, 'Scale'));
    expect(rowMidis(container)).toHaveLength(41);
  });

  it('disables Used while there is nothing to fold to', () => {
    const { container } = setup({ scale: cMinorPentatonic });
    expect(foldChip(container, 'Used').disabled).toBe(true);
    expect(foldChip(container, 'Scale').disabled).toBe(false);
  });

  it('turns the keyboard into one labelled bar per row, C rows marked', () => {
    const track = makeTrack('lead', [[0, null], [2, { pitch: 7 }]]);
    const { container } = setup({ scale: cMinorPentatonic, track });
    fireEvent.click(foldChip(container, 'Used'));
    const keys = Array.from(container.querySelectorAll<HTMLElement>('.keycol .key'));
    expect(keys.map(key => key.getAttribute('data-midi'))).toEqual(['67', '60']);
    expect(keys.every(key => key.classList.contains('folded'))).toBe(true);
    expect(keys.map(key => key.textContent)).toEqual(['G4', 'C4']);
    expect(keys[1].classList.contains('c')).toBe(true);
    // Every row is one row tall and one row apart.
    const rowHeight = parseFloat(keys[0].style.height);
    expect(keys.map(key => parseFloat(key.style.top))).toEqual([0, rowHeight]);
    // Still auditionable.
    fireEvent.pointerDown(keys[0]);
    expect(previewInstrument).toHaveBeenCalledWith('preview_pitch', expect.objectContaining({ pitch: 7 }));
  });

  it('places notes on the shown rows only: the pointer\'s row is the fold\'s row', () => {
    const track = makeTrack('lead', [[0, null], [2, { pitch: 7 }], [4, { pitch: 12 }]]);
    const { hit, container, onToggleStep, onSetParameterLock } = setup({ scale: cMinorPentatonic, track });
    fireEvent.click(foldChip(container, 'Used'));
    const rowHeight = parseFloat(container.querySelector<HTMLElement>('.grid .row')!.style.height);
    // Row 1 of [C5, G4, C4] is G4, a lock of +7.
    fireEvent.pointerDown(hit, atRow(8, 1, rowHeight));
    fireEvent.pointerUp(hit, atRow(8, 1, rowHeight));
    expect(onToggleStep).toHaveBeenCalledWith(8);
    expect(onSetParameterLock).toHaveBeenCalledWith(8, { pitch: 7 });
  });

  it('keeps a row an edit has emptied until the fold is rebuilt', () => {
    const before = makeTrack('lead', [[0, null], [2, { pitch: 7 }]]);
    const after = makeTrack('lead', [[0, null]]);
    const props = { currentStep: -1, anySoloed: false, scale: cMinorPentatonic, onSetParameterLock: vi.fn() };
    const { container, rerender } = render(<PianoRollEditor track={before} {...props} />);
    fireEvent.click(foldChip(container, 'Used'));
    expect(rowMidis(container)).toEqual([67, 60]);

    // The G4 note is removed: its row stays, so the grid does not jump.
    rerender(<PianoRollEditor track={after} {...props} />);
    expect(rowMidis(container)).toEqual([67, 60]);

    // Unfolding and folding again rebuilds from what is there now.
    fireEvent.click(foldChip(container, 'Used'));
    fireEvent.click(foldChip(container, 'Used'));
    expect(rowMidis(container)).toEqual([60]);
  });

  it('opens a short fold with taller rows, up to square cells', () => {
    bodyHeight = 252;
    const track = makeTrack('lead', [[0, null], [2, { pitch: 7 }], [4, { pitch: 12 }]]);
    const { container } = setup({ scale: cMinorPentatonic, track });
    const rowHeight = () => container.querySelector<HTMLElement>('.grid .row')!.style.height;
    expect(rowHeight()).toBe('18px');
    fireEvent.click(foldChip(container, 'Used'));
    // Three rows in 252px: min(36, max(18, floor(252 / 3))) = 36.
    expect(rowHeight()).toBe('36px');
    // Bars keep their 14/18 proportion: 28px, centred.
    const bar = container.querySelector<HTMLElement>('.note[data-start="0"]')!;
    expect(bar.style.height).toBe('28px');
    expect(bar.style.top).toBe(`${2 * 36 + 4}px`);
  });
});

describe('PianoRollEditor zoom and Fit', () => {
  const rowHeight = (container: HTMLElement) =>
    parseFloat(container.querySelector<HTMLElement>('.grid .row')!.style.height);
  const button = (container: HTMLElement, name: string) =>
    Array.from(container.querySelectorAll<HTMLButtonElement>('.roll-view-tools button'))
      .find(candidate => (candidate.getAttribute('aria-label') ?? candidate.textContent) === name)!;

  it('steps through the zoom stops and stops at the ends', () => {
    const { container } = setup({ track: makeTrack('lead', [[0, null]]) });
    const heights = [rowHeight(container)];
    for (let i = 0; i < 3; i++) {
      fireEvent.click(button(container, 'Zoom in'));
      heights.push(rowHeight(container));
    }
    expect(heights).toEqual([18, 24, 36, 36]);
    expect(button(container, 'Zoom in').disabled).toBe(true);
    for (let i = 0; i < 7; i++) fireEvent.click(button(container, 'Zoom out'));
    expect(rowHeight(container)).toBe(2);
    expect(button(container, 'Zoom out').disabled).toBe(true);
    // All 97 rows are still there at the smallest zoom.
    expect(rowMidis(container)).toHaveLength(97);
  });

  it('uses the one row height for rows, keys, bars and hit testing', () => {
    const track = makeTrack('lead', [[0, null]]);
    const { hit, container, onSetParameterLock } = setup({ track });
    fireEvent.click(button(container, 'Zoom in'));
    expect(container.querySelector<HTMLElement>('.piano-roll-editor')!.style.getPropertyValue('--pitch-row-height')).toBe('24px');
    // The grid is 97 rows of 24px; a black key is one row tall.
    expect(container.querySelector<HTMLElement>('.grid')!.style.height).toBe(`${97 * 24}px`);
    expect(container.querySelector<HTMLElement>('.key[data-midi="61"]')!.style.height).toBe('24px');
    // The C4 bar: 14/18 of 24px, centred in its row.
    const bar = container.querySelector<HTMLElement>('.note[data-start="0"]')!;
    expect(parseFloat(bar.style.height)).toBeCloseTo(24 * 14 / 18, 5);
    expect(parseFloat(bar.style.top)).toBeCloseTo((MIDI_MAX - 60) * 24 + (24 - 24 * 14 / 18) / 2, 5);
    // A click in the G4 row at this zoom places G4.
    const y = (MIDI_MAX - 67) * 24 + 12;
    fireEvent.pointerDown(hit, { ...at(4, 60), clientY: y });
    fireEvent.pointerUp(hit, { ...at(4, 60), clientY: y });
    expect(onSetParameterLock).toHaveBeenCalledWith(4, { pitch: 7 });
  });

  it('draws an overview below 12px a row', () => {
    const { container } = setup({ track: makeTrack('lead', [[0, null]]) });
    const root = container.querySelector('.piano-roll-editor')!;
    expect(root.classList.contains('piano-roll-editor--overview')).toBe(false);
    fireEvent.click(button(container, 'Zoom out')); // 12
    expect(root.classList.contains('piano-roll-editor--overview')).toBe(false);
    fireEvent.click(button(container, 'Zoom out')); // 9
    expect(root.classList.contains('piano-roll-editor--overview')).toBe(true);
    // The bar is still drawn, at least a pixel tall.
    expect(parseFloat(container.querySelector<HTMLElement>('.note')!.style.height)).toBeGreaterThanOrEqual(1);
  });

  it('fits the track and its shown ghosts fractionally, with two rows of padding', () => {
    bodyHeight = 432;
    // The track spans C4..G4; the shown ghost reaches down to C2 and the
    // hidden one up to C6. Fit frames C2..G4: 67 - 36 + 5 = 36 rows.
    const shown = makeTrack('bass', [[0, { pitch: -24 }]]);
    const hidden = makeTrack('pad', [[0, { pitch: 24 }]]);
    const { container } = setup({
      detent: 'tall',
      track: makeTrack('lead', [[0, null], [2, { pitch: 7 }]]),
      ghostTracks: [
        { track: shown, color: '#9b59b6', visible: true },
        { track: hidden, color: '#3498db', visible: false },
      ],
    });
    fireEvent.click(button(container, 'Fit comparison'));
    expect(rowHeight(container)).toBeCloseTo(432 / 36, 5);
    // Revealed from its upper edge: A4 (69), two rows above G4.
    expect(container.querySelector<HTMLElement>('.dock-scroll')!.scrollTop).toBe(Math.round((MIDI_MAX - 69) * (432 / 36)));
    // Every row is still in the grid.
    expect(rowMidis(container)).toHaveLength(97);
  });

  it('reports what it is showing', () => {
    const onStatus = vi.fn();
    const track = makeTrack('lead', [[0, null], [2, { pitch: 7 }]]);
    const { container } = setup({ track, onStatus, scale: { root: 'C', scaleId: 'minor-pentatonic', locked: false } });
    expect(onStatus).toHaveBeenLastCalledWith('Showing lead at 18px per row.');
    fireEvent.click(foldChip(container, 'Scale'));
    expect(onStatus).toHaveBeenLastCalledWith('Showing lead at 18px per row, folded to the scale (41 rows).');
  });

  it('says when the opening view leaves part of the range off screen, until a Fit or zoom', () => {
    bodyHeight = 252;
    const onStatus = vi.fn();
    // Two octaves need 29 rows of 18px: more than the 252px body, and this roll cannot raise its dock.
    const track = makeTrack('lead', [[0, null], [2, { pitch: 24 }]]);
    const { container } = setup({ track, onStatus });
    expect(onStatus).toHaveBeenLastCalledWith(
      'Showing lead at 18px per row; scroll for the rest of its range, or Fit comparison for all of it.',
    );
    fireEvent.click(Array.from(container.querySelectorAll('button')).find(button => button.textContent === 'Fit comparison')!);
    expect(onStatus).toHaveBeenLastCalledWith('Showing lead at 8.7px per row.');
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
    unfold(container);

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
    unfold(container);
    fireEvent.pointerMove(hit, at(0, 37));
    expect(container.querySelector('.grid .ghost')).toBeNull();
    expect(container.querySelector('.tip')!.textContent).toBe('C#2 · step 1 · below the instrument');
    // synth:lead plays from C3: rows below it are hatched as out of range.
    expect(container.querySelector('.key[data-midi="47"]')!.classList.contains('out')).toBe(true);
    expect(container.querySelector('.key[data-midi="48"]')!.classList.contains('out')).toBe(false);
  });
});

describe('PianoRollEditor insertion volume and Pan', () => {
  const slider = (container: HTMLElement) =>
    container.querySelector<HTMLInputElement>('input[aria-label="Insertion volume"]')!;
  const panToggle = (container: HTMLElement) =>
    container.querySelector<HTMLButtonElement>('.roll-pan-toggle')!;

  it('gives a newly placed note the insertion volume, and no lock at full volume on C4', () => {
    const { container, hit, onToggleStep, onSetParameterLock } = setup();
    click(hit, 2, 60);
    expect(onToggleStep).toHaveBeenCalledWith(2);
    expect(onSetParameterLock).not.toHaveBeenCalled();

    fireEvent.change(slider(container), { target: { value: '60' } });
    click(hit, 5, 64);
    expect(onToggleStep).toHaveBeenCalledWith(5);
    expect(onSetParameterLock).toHaveBeenLastCalledWith(5, { pitch: 4, volume: 0.6 });
  });

  it('Pan: a drag on the grid scrolls it and edits nothing; switching Pan off draws again', () => {
    const { container, hit, onToggleStep, onSetParameterLock } = setup();
    const scroller = container.querySelector<HTMLElement>('.dock-scroll')!;
    expect(panToggle(container).getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(panToggle(container));
    expect(panToggle(container).getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('.piano-roll-editor')!.classList.contains('piano-roll-editor--pan')).toBe(true);

    scroller.scrollTop = 200;
    fireEvent.pointerDown(hit, { clientX: 100, clientY: 300, button: 0, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerMove(hit, { clientX: 100, clientY: 240, button: 0, pointerId: 1, pointerType: 'mouse' });
    fireEvent.pointerUp(hit, { clientX: 100, clientY: 240, button: 0, pointerId: 1, pointerType: 'mouse' });
    // Dragging up by 60px scrolls the roll down by 60px.
    expect(scroller.scrollTop).toBe(260);
    expect(onToggleStep).not.toHaveBeenCalled();
    expect(onSetParameterLock).not.toHaveBeenCalled();

    fireEvent.click(panToggle(container));
    click(hit, 2, 60);
    expect(onToggleStep).toHaveBeenCalledWith(2);
  });

  it('opens in Pan when asked to, as the landscape editor does', () => {
    const { container, hit, onToggleStep } = setup({ startInPan: true });
    expect(panToggle(container).getAttribute('aria-pressed')).toBe('true');
    click(hit, 2, 60);
    expect(onToggleStep).not.toHaveBeenCalled();
  });
});

describe('PianoRollEditor keyboard cursor', () => {
  const cursor = (container: HTMLElement) => container.querySelector<HTMLElement>('[data-testid="roll-cursor"]');
  const at = (container: HTMLElement) => {
    const marker = cursor(container)!;
    return [Number(marker.dataset.step), Number(marker.dataset.midi)];
  };
  const track = () => makeTrack('lead', [[0, null], [1, { tie: true }], [4, { pitch: 2, volume: 0.5 }]]);

  it('shows the cursor only while the timeline has focus, starting on the first note', () => {
    const { container, hit } = setup({ track: track() });
    expect(cursor(container)).toBeNull();
    fireEvent.focus(hit);
    expect(at(container)).toEqual([0, 60]);
    expect(hit.getAttribute('role')).toBe('group');
    expect(hit.tabIndex).toBe(0);
    fireEvent.blur(hit);
    expect(cursor(container)).toBeNull();
  });

  it('moves by step and semitone, to both ends, and announces where it is', () => {
    const onStatus = vi.fn();
    const { container, hit } = setup({ track: track(), onStatus });
    fireEvent.focus(hit);
    fireEvent.keyDown(hit, { key: 'ArrowRight' });
    fireEvent.keyDown(hit, { key: 'ArrowUp' });
    expect(at(container)).toEqual([1, 61]);
    expect(onStatus).toHaveBeenLastCalledWith(expect.stringContaining('lead · Step 2 · C#4 · empty'));
    fireEvent.keyDown(hit, { key: 'End' });
    expect(at(container)).toEqual([15, 61]);
    fireEvent.keyDown(hit, { key: 'ArrowRight' });
    expect(at(container)).toEqual([15, 61]);
    fireEvent.keyDown(hit, { key: 'Home' });
    fireEvent.keyDown(hit, { key: 'ArrowDown' });
    expect(at(container)).toEqual([0, 60]);
    // The tied second step reports the attack it inherits from.
    fireEvent.keyDown(hit, { key: 'ArrowRight' });
    expect(onStatus).toHaveBeenLastCalledWith(expect.stringContaining('Step 2 · C4 · active · volume 100% · inherits step 1'));
  });

  it('Enter places on an empty cell, toggles a note off, and Shift+Enter discloses the step', () => {
    const { hit, onToggleStep, onSetParameterLock, onSelectStep } = setup({ track: track() });
    fireEvent.focus(hit);
    // On the note at step 1: Enter silences its two steps and keeps the attack's lock.
    fireEvent.keyDown(hit, { key: 'Enter' });
    expect(onToggleStep.mock.calls).toEqual([[0], [1]]);
    onToggleStep.mockClear();
    onSetParameterLock.mockClear();

    fireEvent.keyDown(hit, { key: 'ArrowRight' });
    fireEvent.keyDown(hit, { key: 'ArrowRight' });
    fireEvent.keyDown(hit, { key: 'ArrowUp' });
    fireEvent.keyDown(hit, { key: 'Enter' });
    expect(onToggleStep).toHaveBeenCalledWith(2);
    expect(onSetParameterLock).toHaveBeenCalledWith(2, { pitch: 1 });
    expect(previewInstrument).toHaveBeenCalledWith('preview_pitch', expect.objectContaining({ pitch: 1 }));

    fireEvent.keyDown(hit, { key: 'Enter', shiftKey: true });
    expect(onSelectStep).toHaveBeenCalledWith(2);
  });

  it('Delete erases only the addressed note and never reaches a handler outside the roll', () => {
    const outside = vi.fn();
    document.body.addEventListener('keydown', outside);
    const { hit, onToggleStep, onSetParameterLock } = setup({ track: track() });
    fireEvent.focus(hit);

    // An empty pitch on an occupied step addresses nothing.
    fireEvent.keyDown(hit, { key: 'ArrowUp' });
    fireEvent.keyDown(hit, { key: 'Delete' });
    expect(onToggleStep).not.toHaveBeenCalled();

    // On the note: both of its steps go off and the tie's lock clears.
    fireEvent.keyDown(hit, { key: 'ArrowDown' });
    fireEvent.keyDown(hit, { key: 'Delete' });
    expect(onToggleStep.mock.calls).toEqual([[0], [1]]);
    expect(onSetParameterLock.mock.calls).toEqual([[1, null]]);

    fireEvent.keyDown(hit, { key: ' ' });
    expect(previewInstrument).toHaveBeenLastCalledWith('preview_pitch', expect.objectContaining({ pitch: 0 }));
    // Arrows, Delete and Space all stop at the roll: no row is deleted, no transport toggles.
    expect(outside).not.toHaveBeenCalled();
    fireEvent.keyDown(hit, { key: 'Escape' });
    expect(outside).toHaveBeenCalledTimes(1);
    document.body.removeEventListener('keydown', outside);
  });

  it('takes no edits when read-only, and still consumes Delete', () => {
    const outside = vi.fn();
    document.body.addEventListener('keydown', outside);
    const { hit, onToggleStep, onSetParameterLock } = setup({ track: track(), readOnly: true });
    fireEvent.focus(hit);
    fireEvent.keyDown(hit, { key: 'Enter' });
    fireEvent.keyDown(hit, { key: 'Delete' });
    expect(onToggleStep).not.toHaveBeenCalled();
    expect(onSetParameterLock).not.toHaveBeenCalled();
    expect(outside).not.toHaveBeenCalled();
    document.body.removeEventListener('keydown', outside);
  });

  it('in a fold, Up and Down walk the shown rows and the cursor snaps to one', () => {
    const { container, hit } = setup({
      track: makeTrack('lead', [[0, null]]),
      scale: { root: 'C', scaleId: 'major', locked: true },
    });
    fireEvent.focus(hit);
    expect(at(container)).toEqual([0, 60]);
    fireEvent.keyDown(hit, { key: 'ArrowUp' });
    expect(at(container)).toEqual([0, 62]);
    fireEvent.keyDown(hit, { key: 'ArrowUp' });
    expect(at(container)).toEqual([0, 64]);
    fireEvent.keyDown(hit, { key: 'ArrowDown' });
    fireEvent.keyDown(hit, { key: 'ArrowDown' });
    fireEvent.keyDown(hit, { key: 'ArrowDown' });
    expect(at(container)).toEqual([0, 59]);

    // Unfolded on C#: folding back snaps the marker to a row the fold shows.
    unfold(container);
    fireEvent.keyDown(hit, { key: 'ArrowUp' });
    fireEvent.keyDown(hit, { key: 'ArrowUp' });
    expect(at(container)).toEqual([0, 61]);
    fireEvent.click(foldChip(container, 'Scale'));
    expect(rowMidis(container)).toContain(at(container)[1]);
    expect(at(container)[1]).not.toBe(61);
  });

  it('the keys are one tab stop: Up and Down walk them, Enter plays the key', () => {
    const { container } = setup({ track: makeTrack('lead', [[0, null]]) });
    const key = (midi: number) => container.querySelector<HTMLButtonElement>(`.key[data-midi="${midi}"]`)!;
    expect(container.querySelectorAll('.key[tabindex="0"]')).toHaveLength(1);
    expect(key(60).tabIndex).toBe(0);

    key(60).focus();
    fireEvent.keyDown(key(60), { key: 'ArrowUp' });
    expect(document.activeElement).toBe(key(61));
    expect(key(61).tabIndex).toBe(0);
    fireEvent.keyDown(key(61), { key: 'Enter' });
    expect(previewInstrument).toHaveBeenLastCalledWith('preview_pitch', expect.objectContaining({ pitch: 1 }));
  });
});

describe('PianoRollEditor Fit comparison on a ghost toggle', () => {
  const height = (container: HTMLElement) =>
    parseFloat(container.querySelector<HTMLElement>('.piano-roll-editor')!.style.getPropertyValue('--pitch-row-height'));

  it('reframes the comparison when a ghost is shown, and not when the track changes', () => {
    bodyHeight = 252;
    const lead = makeTrack('lead', [[0, null], [4, { pitch: 12 }]]);
    const ghost = makeTrack('ghost', [[0, { pitch: -12 }]]);
    const props = (track: Track, visible: boolean) => ({
      track,
      currentStep: -1,
      anySoloed: false,
      onToggleStep: vi.fn(),
      onSetParameterLock: vi.fn(),
      ghostTracks: [{ track: track === lead ? ghost : lead, color: '#9b59b6', visible }],
    });
    const { container, rerender } = render(<PianoRollEditor {...props(lead, false)} />);
    // The opening view never squeezes below the default.
    expect(height(container)).toBe(18);

    // C3 to C5 with two rows of padding either side is 29 rows in 252px.
    rerender(<PianoRollEditor {...props(lead, true)} />);
    expect(height(container)).toBeCloseTo(252 / 29, 5);

    // A track switch changes the ghost set too, but it gets the opening view.
    rerender(<PianoRollEditor {...props(ghost, true)} />);
    expect(height(container)).toBe(18);
  });
});

describe('PianoRollEditor cursor reveal', () => {
  // jsdom lays nothing out, so the scroller, the key column and the cursor
  // are given the geometry a 1280px desktop has: a 231px sticky key column,
  // an 8px gap, then the grid, inside a scroller 1000px wide.
  const KEYS = 231;
  const GRID_LEFT = KEYS + 8;
  const VIEW = 1000;

  function mount(stepCount: number) {
    const host = document.createElement('div');
    host.style.overflowX = 'auto';
    document.body.appendChild(host);
    Object.defineProperty(host, 'clientWidth', { configurable: true, get: () => VIEW });
    Object.defineProperty(host, 'scrollWidth', { configurable: true, get: () => GRID_LEFT + xOf(stepCount) });
    const rect = (left: number, width: number) => ({ left, right: left + width, top: 0, bottom: 18, width, height: 18, x: left, y: 0, toJSON: () => ({}) });
    const original = HTMLElement.prototype.getBoundingClientRect;
    const spy = vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.classList.contains('cursor-cell')) return rect(GRID_LEFT + xOf(Number(this.dataset.step)) - host.scrollLeft, 36) as DOMRect;
      if (this.classList.contains('piano-roll-editor__left')) return rect(0, KEYS) as DOMRect;
      if (this === host) return rect(0, VIEW) as DOMRect;
      return original.call(this);
    });
    const utils = render(
      <PianoRollEditor
        track={makeTrack('lead', [[0, null]], { stepCount })}
        currentStep={-1}
        anySoloed={false}
        onToggleStep={vi.fn()}
        onSetParameterLock={vi.fn()}
      />,
      { container: host },
    );
    const hit = host.querySelector('.hit') as HTMLElement;
    const cursorLeft = () => (host.querySelector('.cursor-cell') as HTMLElement).getBoundingClientRect().left;
    return { host, hit, cursorLeft, restore: () => { spy.mockRestore(); utils.unmount(); host.remove(); } };
  }

  it('End shows the last step inside the scroller; Home shows step 1 beside the keys, not behind them', () => {
    const { host, hit, cursorLeft, restore } = mount(64);
    fireEvent.focus(hit);
    expect(host.scrollLeft).toBe(0);

    fireEvent.keyDown(hit, { key: 'End' });
    // The last cell's right edge sits 8px inside the scroller's right edge.
    expect(cursorLeft() + 36).toBe(VIEW - 8);
    expect(host.scrollLeft).toBeGreaterThan(1000);

    fireEvent.keyDown(hit, { key: 'Home' });
    // Not at the scroller's left edge, which the sticky key column covers.
    expect(cursorLeft()).toBeGreaterThanOrEqual(KEYS + 8);
    expect(host.scrollLeft).toBe(0);
    restore();
  });

  it('moves the least it can: a cursor already in the visible grid scrolls nothing', () => {
    const { host, hit, restore } = mount(64);
    fireEvent.focus(hit);
    for (let step = 0; step < 9; step += 1) fireEvent.keyDown(hit, { key: 'ArrowRight' });
    expect(host.scrollLeft).toBe(0);

    // Scrolled by hand: step 10 is at 239 + 351 - 300 = 290, beside the keys and inside the view.
    host.scrollLeft = 300;
    fireEvent.keyDown(hit, { key: 'ArrowRight' });
    expect(host.scrollLeft).toBe(300);
    // Step 9 (251) still shows. Step 8 would sit at 212, under the key column:
    // it is brought out to 8px beside it, and no further.
    fireEvent.keyDown(hit, { key: 'ArrowLeft' });
    fireEvent.keyDown(hit, { key: 'ArrowLeft' });
    expect(host.scrollLeft).toBe(300);
    fireEvent.keyDown(hit, { key: 'ArrowLeft' });
    expect(host.scrollLeft).toBe(GRID_LEFT + xOf(7) - (KEYS + 8));
    restore();
  });
});
