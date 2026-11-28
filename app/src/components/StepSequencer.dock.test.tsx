// @vitest-environment jsdom
/**
 * Editor dock (specs/PIANO-ROLL-DOCK.md, phases 2, 6, 7 and 8): StepSequencer
 * owns which track is docked and which pane shows. These tests drive the real EditorDock through stubbed rows
 * and rolls, so they pin the state machine and the prop wiring, not layout
 * (jsdom has none; e2e/piano-roll-dock.spec.ts measures the real thing).
 */
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import type { Track } from '../types';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  dispatch: vi.fn(),
  isPublished: false,
  orientation: 'desktop' as 'desktop' | 'landscape' | 'portrait',
  state: {
    tracks: [] as Track[], tempo: 120, swing: 0,
    effects: {
      bypass: false,
      reverb: { decay: 2, wet: 0 },
      delay: { time: '8n', feedback: 0.3, wet: 0 },
      chorus: { frequency: 1.5, depth: 0.5, wet: 0 },
      distortion: { amount: 0.4, wet: 0 },
    },
    scale: { root: 'C', scaleId: 'minor-pentatonic', locked: false },
    isPlaying: false, currentStep: -1,
    loopRegion: null as { start: number; end: number } | null,
  },
}));

vi.mock('../state/grid', () => ({
  useGrid: () => ({ state: mocks.state, dispatch: mocks.dispatch }),
}));
vi.mock('../context/MultiplayerContext', () => ({
  useMultiplayerContext: () => (mocks.isPublished ? { isPublished: true, cursors: new Map() } : null),
}));
vi.mock('../hooks/useDisplayMode', () => ({ useOrientationMode: () => mocks.orientation }));
vi.mock('../hooks/useKeyboard', () => ({ useKeyboard: () => undefined }));
vi.mock('../audio/useSchedulerStateSync', () => ({ useSchedulerStateSync: () => undefined }));
vi.mock('../audio/useTrackPrewarm', () => ({ useTrackPrewarm: () => undefined }));
vi.mock('../audio/useTrackInstrumentReconcile', () => ({ useTrackInstrumentReconcile: () => undefined }));
vi.mock('../audio/scheduler', () => ({ scheduler: {
  start: vi.fn(), stop: vi.fn(), setOnStepChange: vi.fn(), setOnBeat: vi.fn(),
} }));
vi.mock('../audio/audioTriggers', async (importOriginal) => ({
  ...await importOriginal<typeof import('../audio/audioTriggers')>(),
  signalMusicIntent: vi.fn(),
  requireAudioEngine: vi.fn(),
  previewInstrument: vi.fn(async () => undefined),
  tryGetEngineForPreview: vi.fn(() => null),
}));
vi.mock('../audio/prepare-instrument', () => ({ prepareInstrument: vi.fn() }));
vi.mock('../audio/media-session', () => ({ installMediaSessionActionHandlers: () => () => {} }));
vi.mock('../audio/engine', () => ({
  audioEngine: { removeTrackGain: vi.fn(), setFMParams: vi.fn(), setTrackVolume: vi.fn() },
}));
vi.mock('./Transport', () => ({ Transport: () => null }));
vi.mock('./TransportBar', () => ({ TransportBar: () => null }));
vi.mock('./MixerPanel', () => ({ MixerPanel: () => null }));
vi.mock('./PitchOverview', () => ({ PitchOverview: () => null }));
vi.mock('./LoopRuler', () => ({ LoopRuler: () => null }));
vi.mock('./KeyboardShortcutsPanel', () => ({ KeyboardShortcutsPanel: () => null }));
vi.mock('./CursorOverlay', () => ({ CursorOverlay: () => null }));
vi.mock('./TrackSkeleton', () => ({ TrackSkeleton: () => null }));
vi.mock('./OrientationHint', () => ({ OrientationHint: () => null }));
vi.mock('./PortraitHeader', () => ({ PortraitHeader: () => null }));
vi.mock('./PortraitGrid', () => ({ PortraitGrid: () => null }));

interface StubRowProps {
  track: Track;
  dockedPane?: 'notes' | 'step' | 'track' | null;
  onToggleNotes?: () => void;
  onOpenTrackPane?: () => void;
  onToggleTrackPane?: () => void;
  dockSelectedStep?: number | null;
  onSelectDockStep?: (step: number) => void;
  isCopySource?: boolean;
  copySourceName?: string | null;
  onToggleCopy?: () => void;
  onPaste?: () => void;
  onClear?: () => void;
  onDelete?: () => void;
  velocityLaneOpen?: boolean;
  renameRequest?: number;
}

// A row reduced to the dock contract: the wrapper class, the Notes box
// (melodic rows only here; the real row keeps a disabled one on drums), the
// Tools box, the name (which no longer docks), the landscape name, the row's
// Copy/Paste, Clear and Delete, step 0's cell and its Shift+click.
vi.mock('./TrackRow', () => ({
  TrackRow: ({
    track, dockedPane, onToggleNotes, onOpenTrackPane, onToggleTrackPane, dockSelectedStep, onSelectDockStep,
    isCopySource, copySourceName, onToggleCopy, onPaste, onClear, onDelete,
    velocityLaneOpen, renameRequest,
  }: StubRowProps) => (
    <div
      className={`track-row-wrapper${dockedPane ? ' docked' : ''}`}
      data-testid={`row-${track.id}`}
      data-track-id={track.id}
      data-docked-pane={dockedPane ?? ''}
      data-selected-step={dockSelectedStep ?? ''}
      data-lane-open={String(!!velocityLaneOpen)}
      data-rename-request={renameRequest ?? ''}
    >
      {!track.sampleId.startsWith('kick') && (
        <button
          className={`expand-toggle${dockedPane === 'notes' ? ' expanded' : ''}`}
          data-dock-toggle={track.id}
          onClick={onToggleNotes}
        >
          pitch {track.name}
        </button>
      )}
      <button
        className={`tools-toggle${dockedPane === 'track' ? ' expanded' : ''}`}
        data-dock-tools={track.id}
        onClick={onOpenTrackPane}
      >
        tools {track.name}
      </button>
      <span className="track-name" tabIndex={0}>name {track.name}</span>
      <button aria-expanded={dockedPane === 'track'} onClick={onToggleTrackPane}>landscape name {track.name}</button>
      {copySourceName
        ? <button onClick={onPaste}>row paste {copySourceName} into {track.name}</button>
        : <button aria-pressed={!!isCopySource} onClick={onToggleCopy}>row copy {track.name}</button>}
      <button onClick={onClear}>row clear {track.name}</button>
      <button onClick={onDelete}>row delete {track.name}</button>
      <button data-step-index={0}>cell {track.name} 0</button>
      <button onClick={() => onSelectDockStep?.(0)}>shift-click {track.name} 0</button>
    </div>
  ),
}));

interface StubRollProps {
  track: Track;
  currentStep: number;
  anySoloed: boolean;
  scale?: { root: string };
  ghostTracks?: Array<{ track: Track; color: string; visible: boolean }>;
  detent?: 'compact' | 'tall';
  loopRegion?: { start: number; end: number } | null;
  readOnly?: boolean;
  selectedStep?: number | null;
  onSelectStep?: (step: number) => void;
  onToggleStep?: (step: number) => void;
  onSetParameterLock: (step: number, lock: { pitch: number } | null) => void;
}

function stubRoll(kind: string) {
  return ({
    track, currentStep, anySoloed, scale, ghostTracks, detent, loopRegion, readOnly, selectedStep,
    onSelectStep, onToggleStep, onSetParameterLock,
  }: StubRollProps) => (
    <div
      data-testid={kind}
      data-track={track.id}
      data-current-step={currentStep}
      data-any-soloed={String(anySoloed)}
      data-scale-root={scale?.root}
      data-ghosts={ghostTracks?.map(g => `${g.track.id}:${g.visible ? 'on' : 'off'}`).join(' ')}
      data-ghost-colors={ghostTracks?.map(g => g.color).join(' ')}
      data-detent={detent}
      data-loop={loopRegion ? `${loopRegion.start}-${loopRegion.end}` : undefined}
      data-read-only={readOnly === undefined ? undefined : String(readOnly)}
      data-selects={String(onSelectStep !== undefined)}
      data-selected-step={selectedStep ?? ''}
    >
      <button onClick={() => onSelectStep?.(6)}>shift-click bar 6</button>
      <button onClick={() => onToggleStep?.(3)}>toggle step 3</button>
      <button onClick={() => onSetParameterLock(3, { pitch: 7 })}>lock step 3</button>
    </div>
  );
}

vi.mock('./PianoRollEditor', () => ({ PianoRollEditor: stubRoll('piano-roll') }));

import { StepSequencer } from './StepSequencer';
import { getInstrumentName } from './sample-constants';

function makeTrack(id: string, name: string, sampleId: string): Track {
  const steps = Array(128).fill(false);
  steps[0] = true;
  return {
    id, name, sampleId,
    steps, parameterLocks: Array(128).fill(null),
    volume: 1, muted: false, soloed: false, transpose: 0, stepCount: 16,
  };
}

const lead = makeTrack('lead', 'Lead', 'synth:lead');
const bass = makeTrack('bass', 'Bass', 'synth:bass');
const kick = makeTrack('kick', 'Kick', 'kick');
const pad = makeTrack('pad', 'Pad', 'synth:pad');
const keys = makeTrack('keys', 'Keys', 'synth:rhodes');

const dockEl = () => screen.getByTestId('editor-dock');
const isOpen = () => dockEl().classList.contains('open');
const dockedRows = () => Array.from(document.querySelectorAll('.track-row-wrapper.docked'))
  .map(row => row.getAttribute('data-testid'));

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  mocks.isPublished = false;
  mocks.orientation = 'desktop';
  mocks.state.tracks = [lead, kick, bass];
  mocks.state.loopRegion = null;
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe('StepSequencer editor dock', () => {
  it('starts closed, inert and empty, after the rows', () => {
    render(<StepSequencer />);

    expect(isOpen()).toBe(false);
    expect(dockEl().getAttribute('aria-hidden')).toBe('true');
    expect(dockEl().hasAttribute('inert')).toBe(true);
    expect(screen.queryByTestId('piano-roll')).toBeNull();
    expect(dockedRows()).toEqual([]);
    // The dock is the last child of .tracks-inner: rows stay contiguous.
    const inner = document.querySelector('.tracks-inner')!;
    expect(inner.lastElementChild).toBe(dockEl());
  });

  it('opens from the pitch toggle and shows that track in the piano roll', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    expect(isOpen()).toBe(true);
    expect(dockEl().getAttribute('aria-hidden')).toBe('false');
    expect(dockEl().hasAttribute('inert')).toBe(false);
    // The roll is the Notes pane: there is no other view to choose.
    expect(screen.getByTestId('piano-roll').getAttribute('data-track')).toBe('lead');
    expect(within(dockEl()).queryByRole('button', { name: 'Grid' })).toBeNull();
    expect(within(dockEl()).queryByRole('button', { name: 'Piano Roll' })).toBeNull();
    expect(dockedRows()).toEqual(['row-lead']);
    // The active tab names the docked track. The status strip leads with the
    // context line: the instrument, because this track is not named after
    // it, and never the track's own name.
    const activeTab = within(screen.getByRole('group', { name: 'Docked track' })).getByRole('button', { pressed: true });
    expect(activeTab.textContent).toBe('Lead');
    const context = screen.getByTestId('dock-status').querySelector('.dock-context');
    expect(context?.textContent).toBe(getInstrumentName('synth:lead'));
    expect(getInstrumentName('synth:lead')).not.toBe('Lead');
    // Its sentence shows on Notes, and names the ghosts that are showing.
    expect(within(screen.getByTestId('dock-status')).getByRole('status').textContent)
      .toBe('Click to place a note, drag to paint. Ghosts: Bass.');
  });

  it('shows no instrument in the context line for a track still named after it', () => {
    const named = makeTrack('pad', getInstrumentName('synth:pad'), 'synth:pad');
    mocks.state.tracks = [named, kick];
    render(<StepSequencer />);
    fireEvent.click(screen.getByText(`pitch ${named.name}`));

    const status = screen.getByTestId('dock-status');
    expect(status.querySelector('.dock-context')).toBeNull();
    // No other melodic track: nothing to ghost.
    expect(within(status).getByRole('status').textContent)
      .toBe('Click to place a note, drag to paint; Shift+click or long-press a note for its step.');
    // The strip keeps its place on the other panes, without the sentence.
    fireEvent.click(paneChip('Track'));
    expect(screen.getByTestId('dock-status')).toBeTruthy();
    expect(within(screen.getByTestId('dock-status')).queryByRole('status')).toBeNull();
  });

  it('offers a tab per track, drums included', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    const tabs = within(screen.getByRole('group', { name: 'Docked track' })).getAllByRole('button');
    expect(tabs.map(tab => tab.textContent)).toEqual(['Lead', 'Kick', 'Bass']);
    expect(tabs[0].getAttribute('aria-pressed')).toBe('true');
    expect(tabs.map(tab => tab.getAttribute('data-category'))).toEqual(['leads', 'drums', 'bass']);
  });

  it('switches track from another row\'s Notes box, from a dock tab and from a Tools box', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    fireEvent.click(screen.getByText('pitch Bass'));
    expect(isOpen()).toBe(true);
    expect(dockedRows()).toEqual(['row-bass']);
    expect(screen.getByTestId('piano-roll').getAttribute('data-track')).toBe('bass');

    // Scoped to the track tabs: the roll's ghost chips also name tracks.
    fireEvent.click(within(screen.getByRole('group', { name: 'Docked track' })).getByRole('button', { name: 'Lead' }));
    expect(dockedRows()).toEqual(['row-lead']);

    fireEvent.click(screen.getByText('tools Bass'));
    expect(dockedRows()).toEqual(['row-bass']);
    expect(screen.getByTestId('row-bass').getAttribute('data-docked-pane')).toBe('track');
    // Tools only opens; pressing it again keeps the dock open.
    fireEvent.click(screen.getByText('tools Bass'));
    expect(isOpen()).toBe(true);

    // The name is not a way into the dock: it previews the instrument.
    fireEvent.click(screen.getByText('name Lead'));
    expect(dockedRows()).toEqual(['row-bass']);
  });

  it('closes from the docked row toggle, the close button and Escape inside the dock', () => {
    render(<StepSequencer />);

    fireEvent.click(screen.getByText('pitch Lead'));
    fireEvent.click(screen.getByText('pitch Lead'));
    expect(isOpen()).toBe(false);
    expect(dockedRows()).toEqual([]);

    fireEvent.click(screen.getByText('pitch Lead'));
    fireEvent.click(screen.getByRole('button', { name: 'Close pitch editor' }));
    expect(isOpen()).toBe(false);

    fireEvent.click(screen.getByText('pitch Lead'));
    const windowEscape = vi.fn();
    window.addEventListener('keydown', windowEscape);
    fireEvent.keyDown(paneChip('Notes'), { key: 'Escape' });
    window.removeEventListener('keydown', windowEscape);
    expect(isOpen()).toBe(false);
    // Handled inside the dock, so the global Escape (copy mode, selection) does not also run.
    expect(windowEscape).not.toHaveBeenCalled();
  });

  it('keeps the content while collapsing, then unmounts it', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    fireEvent.click(screen.getByText('pitch Lead'));

    expect(screen.getByTestId('piano-roll')).toBeTruthy();
    act(() => { vi.advanceTimersByTime(250); });
    expect(screen.queryByTestId('piano-roll')).toBeNull();
  });

  it('hands focus back to the docked row toggle on close', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    fireEvent.click(screen.getByRole('button', { name: 'Close pitch editor' }));
    act(() => { vi.advanceTimersByTime(50); });

    expect(document.activeElement).toBe(screen.getByText('pitch Lead'));
  });

  it('wires the roll exactly as the row did: toggle step and parameter lock for the docked track', () => {
    mocks.state.isPlaying = true;
    mocks.state.currentStep = 5;
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Bass'));

    const roll = screen.getByTestId('piano-roll');
    expect(roll.getAttribute('data-current-step')).toBe('5');
    expect(roll.getAttribute('data-any-soloed')).toBe('false');
    expect(roll.getAttribute('data-scale-root')).toBe('C');

    fireEvent.click(within(roll).getByText('toggle step 3'));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'TOGGLE_STEP', trackId: 'bass', step: 3 });
    fireEvent.click(within(roll).getByText('lock step 3'));
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'SET_PARAMETER_LOCK', trackId: 'bass', step: 3, lock: { pitch: 7 },
    });
    mocks.state.isPlaying = false;
    mocks.state.currentStep = -1;
  });

  it('closes when the docked track is deleted from its Track pane', () => {
    const view = render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Bass'));
    fireEvent.click(paneChip('Track'));
    fireEvent.click(within(tools()).getByRole('button', { name: 'Delete' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'DELETE_TRACK', trackId: 'bass' });
    expect(isOpen()).toBe(false);
    // The reducer is mocked; mirror the delete it would have applied.
    mocks.state.tracks = [lead, kick];
    view.rerender(<StepSequencer />);
    expect(isOpen()).toBe(false);
    expect(screen.queryByTestId('piano-roll')).toBeNull();
  });

  it('hands focus to the next row, or the previous after the last, when Delete in the Track pane removes the docked track', () => {
    render(<StepSequencer />);
    // A drum docks on its Track pane.
    fireEvent.click(screen.getByText('tools Kick'));
    const remove = within(tools()).getByRole('button', { name: 'Delete' });
    remove.focus();
    fireEvent.click(remove);
    expect(isOpen()).toBe(false);
    act(() => { vi.advanceTimersByTime(50); });
    expect(document.activeElement).toBe(screen.getByText('pitch Bass'));

    // The reducer is mocked, so Bass is still the last row: delete it from its pane.
    fireEvent.click(screen.getByText('pitch Bass'));
    fireEvent.click(paneChip('Track'));
    const removeLast = within(tools()).getByRole('button', { name: 'Delete' });
    removeLast.focus();
    fireEvent.click(removeLast);
    act(() => { vi.advanceTimersByTime(50); });
    // The stubbed drum row has no Notes box, so its Tools box takes focus.
    expect(document.activeElement).toBe(screen.getByText('tools Kick'));
  });

  it('closes when a collaborator deletes the docked track, and survives a reorder', () => {
    const view = render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    mocks.state.tracks = [bass, kick, lead];
    view.rerender(<StepSequencer />);
    expect(isOpen()).toBe(true);
    expect(dockedRows()).toEqual(['row-lead']);

    mocks.state.tracks = [bass, kick];
    view.rerender(<StepSequencer />);
    expect(isOpen()).toBe(false);
    expect(dockedRows()).toEqual([]);
    expect(screen.queryByTestId('piano-roll')).toBeNull();

    // A track arriving later never opens the dock.
    mocks.state.tracks = [bass, kick, makeTrack('pad', 'Pad', 'synth:pad')];
    view.rerender(<StepSequencer />);
    expect(isOpen()).toBe(false);
  });

  it('opens read-only in a published session', () => {
    mocks.isPublished = true;
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    expect(isOpen()).toBe(true);
    expect(dockEl().classList.contains('read-only')).toBe(true);
    const roll = screen.getByTestId('piano-roll');
    fireEvent.click(within(roll).getByText('toggle step 3'));
    fireEvent.click(within(roll).getByText('lock step 3'));
    expect(mocks.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'TOGGLE_STEP' }));
    expect(mocks.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: 'SET_PARAMETER_LOCK' }));
  });

  it('renders the roll with the detent, loop region and step selection', () => {
    mocks.state.loopRegion = { start: 2, end: 5 };
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    const roll = screen.getByTestId('piano-roll');
    expect(roll.getAttribute('data-detent')).toBe('compact');
    expect(roll.getAttribute('data-loop')).toBe('2-5');
    expect(roll.getAttribute('data-read-only')).toBe('false');
    // Shift+click on a bar selects its step; nothing is selected on Notes.
    expect(roll.getAttribute('data-selects')).toBe('true');
    expect(roll.getAttribute('data-selected-step')).toBe('');
    expect(within(dockEl()).getByRole('button', { name: 'Tall' })).toBeTruthy();
  });

  it('toggles the detent from the dock header and keeps it across close and switch', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    const tall = within(dockEl()).getByRole('button', { name: 'Tall' });
    expect(tall.getAttribute('aria-pressed')).toBe('false');
    fireEvent.click(tall);
    expect(screen.getByTestId('piano-roll').getAttribute('data-detent')).toBe('tall');
    const compact = within(dockEl()).getByRole('button', { name: 'Compact' });
    expect(compact.getAttribute('aria-pressed')).toBe('true');

    fireEvent.click(screen.getByText('pitch Bass'));
    expect(screen.getByTestId('piano-roll').getAttribute('data-detent')).toBe('tall');
    fireEvent.click(compact);
    expect(screen.getByTestId('piano-roll').getAttribute('data-detent')).toBe('compact');
  });

  it('ghosts every other melodic track, the two nearest on by default, each a toggle', () => {
    mocks.state.tracks = [lead, kick, bass, pad, keys];
    const view = render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    const roll = () => screen.getByTestId('piano-roll');
    expect(roll().getAttribute('data-ghosts')).toBe('bass:on pad:on keys:off');
    expect(roll().getAttribute('data-ghost-colors')).toBe(
      'var(--color-bass, #9b59b6) var(--color-pads, #2ecc71) var(--color-keys, #3498db)',
    );

    const chips = within(screen.getByRole('group', { name: 'Ghost notes' })).getAllByRole('button');
    expect(chips.map(chip => chip.textContent)).toEqual(['Bass', 'Pad', 'Keys']);
    expect(chips.map(chip => chip.getAttribute('aria-pressed'))).toEqual(['true', 'true', 'false']);

    fireEvent.click(chips[2]);
    fireEvent.click(chips[0]);
    expect(roll().getAttribute('data-ghosts')).toBe('bass:off pad:on keys:on');

    // Docking another track keeps the choices; Lead has no choice, so it
    // follows the nearest-two rule from Pad.
    fireEvent.click(screen.getByText('pitch Pad'));
    expect(roll().getAttribute('data-ghosts')).toBe('lead:off bass:off keys:on');

    // A melodic track added later follows the rule too.
    const organ = makeTrack('organ', 'Organ', 'synth:rhodes');
    mocks.state.tracks = [lead, kick, bass, pad, organ, keys];
    view.rerender(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    expect(isOpen()).toBe(true);
    expect(roll().getAttribute('data-ghosts')).toBe('bass:off pad:on organ:off keys:on');
  });

  it('passes read-only to the new roll in a published session', () => {
    mocks.isPublished = true;
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    expect(screen.getByTestId('piano-roll').getAttribute('data-read-only')).toBe('true');
  });
});

const paneChip = (name: string) => within(screen.getByRole('group', { name: 'Dock pane' }))
  .getByRole('button', { name });
const pane = () => dockEl().getAttribute('data-pane');
const tools = () => dockEl().querySelector<HTMLElement>('.dock-tools')!;
/** The body's details: Track's, or a drum track's Step. */
const details = () => dockEl().querySelector<HTMLElement>('.dock-details')!;
const stepPicker = () => within(tools()).getByRole('combobox', { name: 'Selected step' }) as HTMLSelectElement;
const rollHidden = () => screen.getByTestId('piano-roll').closest('.dock-roll')?.hasAttribute('inert');

describe('StepSequencer editor dock panes', () => {
  it('opens on Notes, with the roll controls in the toolbar and the roll under every pane', () => {
    mocks.state.tracks = [lead, kick, bass];
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    expect(pane()).toBe('notes');
    expect(paneChip('Notes').getAttribute('aria-pressed')).toBe('true');
    expect(within(tools()).getByRole('group', { name: 'Ghost notes' })).toBeTruthy();

    expect(rollHidden()).toBe(false);

    // Track's details take the body; the roll stays mounted, out of reach.
    fireEvent.click(paneChip('Track'));
    expect(pane()).toBe('track');
    expect(screen.getByTestId('piano-roll').getAttribute('data-track')).toBe('lead');
    expect(rollHidden()).toBe(true);
    expect(details()).toBeTruthy();
    fireEvent.click(paneChip('Step'));
    expect(pane()).toBe('step');
    expect(rollHidden()).toBe(false);
    // No step chosen yet: the picker is usable and the pane says how to choose.
    expect(stepPicker().value).toBe('');
    expect(within(tools()).getByText(/Shift\+click or hold a cell in the Lead row/)).toBeTruthy();
    fireEvent.change(stepPicker(), { target: { value: '3' } });
    expect(stepPicker().value).toBe('3');
    expect(screen.getByTestId('piano-roll').getAttribute('data-selected-step')).toBe('3');
  });

  it('shows how to edit the roll on Notes when there is no other melodic track to ghost', () => {
    mocks.state.tracks = [lead, kick];
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));

    expect(within(tools()).queryByRole('group', { name: 'Ghost notes' })).toBeNull();
    expect(within(tools()).getByText(/Click to place a note/)).toBeTruthy();
  });

  it('Shift+click on a cell opens the Step pane for it and rings the cell and the roll column', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('shift-click Bass 0'));

    expect(isOpen()).toBe(true);
    expect(pane()).toBe('step');
    expect(dockedRows()).toEqual(['row-bass']);
    expect(screen.getByTestId('row-bass').getAttribute('data-selected-step')).toBe('0');
    expect(screen.getByTestId('row-lead').getAttribute('data-selected-step')).toBe('');
    expect(screen.getByTestId('piano-roll').getAttribute('data-selected-step')).toBe('0');
    // The context line carries the selected step on the Step pane.
    expect(screen.getByTestId('dock-status').querySelector('.dock-context')?.textContent)
      .toBe(`${getInstrumentName('synth:bass')} · Step 1`);
    expect(stepPicker().value).toBe('0');

    // Another pane keeps the step but drops the ring.
    fireEvent.click(paneChip('Track'));
    expect(screen.getByTestId('row-bass').getAttribute('data-selected-step')).toBe('');
    expect(screen.getByTestId('piano-roll').getAttribute('data-selected-step')).toBe('');
  });

  it('Shift+click on a bar in the roll selects that step', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    fireEvent.click(screen.getByText('shift-click bar 6'));

    expect(pane()).toBe('step');
    expect(screen.getByTestId('piano-roll').getAttribute('data-selected-step')).toBe('6');
    // Step 7 is inactive: the pane still shows it, and offers to activate it.
    expect(stepPicker().value).toBe('6');
    fireEvent.click(within(tools()).getByRole('button', { name: 'Activate' }));
    expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: 'TOGGLE_STEP', trackId: 'lead', step: 6 }));
  });

  it('edits the selected step with the lock editor, addressed by track and step', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('shift-click Bass 0'));

    fireEvent.change(within(tools()).getByRole('slider', { name: 'Pitch' }), { target: { value: '-2' } });
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'SET_PARAMETER_LOCK', trackId: 'bass', step: 0, lock: { pitch: -2 },
    });
    fireEvent.change(within(tools()).getByRole('slider', { name: 'Volume' }), { target: { value: '50' } });
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'SET_PARAMETER_LOCK', trackId: 'bass', step: 0, lock: { volume: 0.5 },
    });
  });

  it('leaves the Step pane on the same step again, Escape, or the Notes chip', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('shift-click Lead 0'));
    expect(pane()).toBe('step');
    fireEvent.click(screen.getByText('shift-click Lead 0'));
    expect(isOpen()).toBe(true);
    expect(pane()).toBe('notes');

    fireEvent.click(screen.getByText('shift-click Lead 0'));
    fireEvent.keyDown(within(tools()).getByRole('slider', { name: 'Pitch' }), { key: 'Escape' });
    expect(isOpen()).toBe(true);
    expect(pane()).toBe('notes');
    // A second Escape, from Notes, closes the dock.
    fireEvent.keyDown(paneChip('Notes'), { key: 'Escape' });
    expect(isOpen()).toBe(false);

    fireEvent.click(screen.getByText('shift-click Lead 0'));
    fireEvent.click(paneChip('Notes'));
    expect(pane()).toBe('notes');
  });

  it('Clear lock clears, leaves the pane and hands focus back to the step', () => {
    const locked = { ...bass, parameterLocks: bass.parameterLocks.map((lock, i) => (i === 0 ? { pitch: 3 } : lock)) };
    mocks.state.tracks = [lead, kick, locked];
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('shift-click Bass 0'));
    fireEvent.click(within(tools()).getByRole('button', { name: 'Clear lock' }));

    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'SET_PARAMETER_LOCK', trackId: 'bass', step: 0, lock: null });
    expect(pane()).toBe('notes');
    act(() => { vi.advanceTimersByTime(50); });
    expect(document.activeElement).toBe(screen.getByText('cell Bass 0'));
  });

  it('docks a drum track from Shift+click: Step pane, no Notes, no roll', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('shift-click Kick 0'));

    expect(isOpen()).toBe(true);
    expect(dockedRows()).toEqual(['row-kick']);
    expect(pane()).toBe('step');
    expect(within(tools()).getByRole('slider', { name: 'Pitch' })).toBeTruthy();
    expect(paneChip('Notes').hasAttribute('disabled')).toBe(true);
    expect(within(details()).getByText(/A drum hit has no notes to draw/)).toBeTruthy();
    expect(screen.queryByTestId('piano-roll')).toBeNull();
    expect(within(dockEl()).queryByRole('button', { name: 'Tall' })).toBeNull();

    // Escape from a drum's Step pane closes the dock: there is no Notes.
    const pitch = within(tools()).getByRole('slider', { name: 'Pitch' });
    pitch.focus();
    fireEvent.keyDown(pitch, { key: 'Escape' });
    expect(isOpen()).toBe(false);
    act(() => { vi.advanceTimersByTime(50); });
    // A drum row's Notes box cannot take focus, so it goes to its Tools box.
    expect(document.activeElement).toBe(screen.getByText('tools Kick'));
  });

  it('shows Track for a drum track docked from its Tools box', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('tools Kick'));

    expect(pane()).toBe('track');
    expect(paneChip('Track').getAttribute('aria-pressed')).toBe('true');
    // A drum has no transpose; it has steps, instrument, pattern tools and actions.
    expect(within(tools()).queryByText('Transpose')).toBeNull();
    expect(within(details()).getByText('Steps')).toBeTruthy();
    expect(within(details()).getByRole('button', { name: 'Rotate pattern right' })).toBeTruthy();

    // Tools chose the Track pane, so a tab to a melodic track keeps it.
    fireEvent.click(within(screen.getByRole('group', { name: 'Docked track' })).getByRole('button', { name: 'Lead' }));
    expect(pane()).toBe('track');
  });

  it('shows Track in place of Notes for a drum reached from a tab, and Notes again on the way back', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    const tab = (name: string) => within(screen.getByRole('group', { name: 'Docked track' })).getByRole('button', { name });

    fireEvent.click(tab('Kick'));
    expect(pane()).toBe('track');
    expect(screen.getByTestId('row-kick').getAttribute('data-docked-pane')).toBe('track');
    fireEvent.click(tab('Lead'));
    expect(pane()).toBe('notes');
  });

  it('wires the Track pane to the docked track: transpose, steps, pattern tools, actions', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Bass'));
    fireEvent.click(paneChip('Track'));

    // The toolbar: Transpose, View, State, Pattern and Name.
    expect(within(tools()).getByTestId('dock-transpose-value').textContent).toBe('+0');
    fireEvent.click(within(tools()).getByRole('button', { name: 'Transpose up a semitone' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'SET_TRACK_TRANSPOSE', trackId: 'bass', transpose: 1 });
    fireEvent.click(within(tools()).getByRole('button', { name: 'Mute Bass' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'TOGGLE_MUTE', trackId: 'bass' });
    fireEvent.click(within(tools()).getByRole('button', { name: 'Solo Bass' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'TOGGLE_SOLO', trackId: 'bass' });
    const lane = within(tools()).getByRole('button', { name: 'Velocity lane' });
    expect(screen.getByTestId('row-bass').getAttribute('data-lane-open')).toBe('false');
    fireEvent.click(lane);
    expect(lane.getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByTestId('row-bass').getAttribute('data-lane-open')).toBe('true');

    // The body: pattern tools.
    fireEvent.click(within(details()).getByRole('button', { name: 'Rotate pattern right' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'ROTATE_PATTERN', trackId: 'bass', direction: 'right' });
    fireEvent.click(within(details()).getByRole('button', { name: 'Invert pattern' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'INVERT_PATTERN', trackId: 'bass' });
    fireEvent.change(within(details()).getByRole('slider', { name: 'Euclidean hits' }), { target: { value: '4' } });
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'EUCLIDEAN_FILL', trackId: 'bass', hits: 4 });

    fireEvent.click(within(tools()).getByRole('button', { name: 'Clear' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'CLEAR_TRACK', trackId: 'bass' });
    fireEvent.click(within(tools()).getByRole('button', { name: 'Delete' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'DELETE_TRACK', trackId: 'bass' });
    expect(isOpen()).toBe(false);
  });

  it('Rename closes the dock and asks that row, and only that row, to rename inline', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('tools Bass'));
    expect(screen.getByTestId('row-bass').getAttribute('data-rename-request')).toBe('');

    fireEvent.click(within(tools()).getByRole('button', { name: 'Rename' }));
    expect(isOpen()).toBe(false);
    expect(screen.getByTestId('row-bass').getAttribute('data-rename-request')).toBe('1');
    expect(screen.getByTestId('row-lead').getAttribute('data-rename-request')).toBe('');
  });

  it('Notes offers the loop as numbers: Loop start, Loop end and Clear loop', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    const start = () => within(tools()).getByRole('spinbutton', { name: 'Loop start' }) as HTMLInputElement;
    const end = () => within(tools()).getByRole('spinbutton', { name: 'Loop end' }) as HTMLInputElement;
    const clear = () => within(tools()).getByRole('button', { name: 'Clear loop' }) as HTMLButtonElement;
    // Full pattern: steps 1 to 16, nothing to clear.
    expect([start().value, end().value]).toEqual(['1', '16']);
    expect(clear().disabled).toBe(true);

    fireEvent.change(start(), { target: { value: '5' } });
    fireEvent.blur(start());
    expect(mocks.dispatch).toHaveBeenLastCalledWith({ type: 'SET_LOOP_REGION', region: { start: 4, end: 15 } });
    // An end before the start is held to the two-step minimum; one past the pattern, to its last step.
    fireEvent.change(end(), { target: { value: '1' } });
    fireEvent.keyDown(end(), { key: 'Enter' });
    expect(mocks.dispatch).toHaveBeenLastCalledWith({ type: 'SET_LOOP_REGION', region: { start: 0, end: 1 } });
    fireEvent.change(end(), { target: { value: '99' } });
    fireEvent.blur(end());
    expect(mocks.dispatch).toHaveBeenLastCalledWith({ type: 'SET_LOOP_REGION', region: { start: 0, end: 15 } });
  });

  it('shows the loop that is set and clears it', () => {
    mocks.state.loopRegion = { start: 2, end: 5 };
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    expect((within(tools()).getByRole('spinbutton', { name: 'Loop start' }) as HTMLInputElement).value).toBe('3');
    expect((within(tools()).getByRole('spinbutton', { name: 'Loop end' }) as HTMLInputElement).value).toBe('6');
    fireEvent.click(within(tools()).getByRole('button', { name: 'Clear loop' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'SET_LOOP_REGION', region: null });
  });

  it('ends copy mode, as Escape does, when a collaborator deletes the copy source', () => {
    const view = render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Bass'));
    fireEvent.click(paneChip('Track'));
    fireEvent.click(within(tools()).getByRole('button', { name: 'Copy' }));
    fireEvent.click(screen.getByText('tools Lead'));
    expect(within(tools()).getByRole('button', { name: 'Paste' })).toBeTruthy();

    mocks.state.tracks = [lead, kick];
    view.rerender(<StepSequencer />);
    expect(within(tools()).queryByRole('button', { name: 'Paste' })).toBeNull();
    expect(within(tools()).getByRole('button', { name: 'Copy' })).toBeTruthy();

    // A track that arrives later under the same id does not revive copy mode.
    mocks.state.tracks = [lead, kick, bass];
    view.rerender(<StepSequencer />);
    expect(within(tools()).queryByRole('button', { name: 'Paste' })).toBeNull();
  });

  it('ends copy mode when the copy source is deleted from its own Track pane', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Bass'));
    fireEvent.click(paneChip('Track'));
    fireEvent.click(within(tools()).getByRole('button', { name: 'Copy' }));
    fireEvent.click(within(tools()).getByRole('button', { name: 'Delete' }));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'DELETE_TRACK', trackId: 'bass' });
    // The reducer is mocked, so Bass stays in state: only the delete handler
    // can have ended copy mode here.
    fireEvent.click(screen.getByText('tools Lead'));
    expect(within(tools()).queryByRole('button', { name: 'Paste' })).toBeNull();
    expect(within(tools()).getByRole('button', { name: 'Copy' })).toBeTruthy();
  });

  it('shows FM parameters for an FM track only', () => {
    const fm = makeTrack('fm', 'Bell', 'tone:fm-bell');
    mocks.state.tracks = [lead, fm];
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    fireEvent.click(paneChip('Track'));
    expect(within(details()).queryByText('Harmonicity')).toBeNull();

    fireEvent.click(screen.getByText('tools Bell'));
    fireEvent.change(within(details()).getByRole('slider', { name: /Harmonicity/ }), { target: { value: '4' } });
    expect(mocks.dispatch).toHaveBeenCalledWith({
      type: 'SET_FM_PARAMS', trackId: 'fm', fmParams: { harmonicity: 4, modulationIndex: 14 },
    });
  });

  it('opens the instrument picker from the Track pane\'s Instrument button and commits a choice', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('tools Kick'));
    expect(pane()).toBe('track');
    const instrumentButton = () => within(details()).getByTestId('dock-change-instrument-kick');
    expect(dockEl().querySelector('#dock-instrument-picker')).toBeNull();

    fireEvent.click(instrumentButton());
    expect(instrumentButton().getAttribute('aria-expanded')).toBe('true');
    const picker = dockEl().querySelector('#dock-instrument-picker')!;
    expect(within(picker as HTMLElement).getByTestId('set-instrument-kick').getAttribute('aria-current')).toBe('true');

    fireEvent.click(within(picker as HTMLElement).getByTestId('set-instrument-sampled:808-kick'));
    expect(mocks.dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: 'SET_TRACK_INSTRUMENT', trackId: 'kick', sampleId: 'sampled:808-kick',
    }));
    expect(dockEl().querySelector('#dock-instrument-picker')).toBeNull();
    act(() => { vi.advanceTimersByTime(50); });
    expect(document.activeElement).toBe(instrumentButton());

    // The button again opens it; once more closes it, keeping the dock.
    fireEvent.click(instrumentButton());
    expect(dockEl().querySelector('#dock-instrument-picker')).not.toBeNull();
    fireEvent.click(instrumentButton());
    expect(dockEl().querySelector('#dock-instrument-picker')).toBeNull();
    expect(isOpen()).toBe(true);
  });

  it('wires the row\'s own Copy, Paste, Clear and Delete to that row', () => {
    render(<StepSequencer />);

    // Copy on Bass makes it the source; every other row then offers Paste.
    fireEvent.click(screen.getByText('row copy Bass'));
    expect(screen.getByText('row copy Bass').getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByText('row paste Bass into Lead')).toBeTruthy();
    expect(screen.getByText('row paste Bass into Kick')).toBeTruthy();
    // The dock stays closed: copying does not navigate.
    expect(isOpen()).toBe(false);

    fireEvent.click(screen.getByText('row paste Bass into Lead'));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'COPY_SEQUENCE', fromTrackId: 'bass', toTrackId: 'lead' });
    // A paste ends copy mode.
    expect(screen.getByText('row copy Lead')).toBeTruthy();
    expect(screen.getByText('row copy Bass').getAttribute('aria-pressed')).toBe('false');

    // Copy pressed again on the source cancels.
    fireEvent.click(screen.getByText('row copy Bass'));
    fireEvent.click(screen.getByText('row copy Bass'));
    expect(screen.getByText('row copy Bass').getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByText('row paste Bass into Lead')).toBeNull();

    fireEvent.click(screen.getByText('row clear Kick'));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'CLEAR_TRACK', trackId: 'kick' });
    fireEvent.click(screen.getByText('row delete Kick'));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'DELETE_TRACK', trackId: 'kick' });
  });

  it('says what copy mode is doing in the copy status line', () => {
    render(<StepSequencer />);
    const status = () => screen.getByTestId('copy-status').textContent;
    expect(status()).toBe('');

    fireEvent.click(screen.getByText('row copy Bass'));
    expect(status()).toBe('Copying Bass. Press Paste on another row; Copy again or Esc cancels.');

    // A paste confirms both names, then clears after four seconds.
    fireEvent.click(screen.getByText('row paste Bass into Lead'));
    expect(status()).toBe('Pasted Bass into Lead.');
    act(() => { vi.advanceTimersByTime(3999); });
    expect(status()).toBe('Pasted Bass into Lead.');
    act(() => { vi.advanceTimersByTime(1); });
    expect(status()).toBe('');

    // Copy pressed again on the source cancels, and says so for 2.5 seconds.
    fireEvent.click(screen.getByText('row copy Kick'));
    fireEvent.click(screen.getByText('row copy Kick'));
    expect(status()).toBe('Copy cancelled.');
    act(() => { vi.advanceTimersByTime(2500); });
    expect(status()).toBe('');

    // A new copy replaces a result that is still showing, and its timer.
    fireEvent.click(screen.getByText('row copy Kick'));
    fireEvent.click(screen.getByText('row copy Kick'));
    expect(status()).toBe('Copy cancelled.');
    fireEvent.click(screen.getByText('row copy Lead'));
    expect(status()).toBe('Copying Lead. Press Paste on another row; Copy again or Esc cancels.');
    act(() => { vi.advanceTimersByTime(5000); });
    expect(status()).toBe('Copying Lead. Press Paste on another row; Copy again or Esc cancels.');

    // Deleting the source clears the line without a result.
    fireEvent.click(screen.getByText('row delete Lead'));
    expect(status()).toBe('');
  });

  it('ends copy mode when the source row is deleted from the row', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('row copy Bass'));
    expect(screen.getByText('row paste Bass into Lead')).toBeTruthy();

    fireEvent.click(screen.getByText('row delete Bass'));
    expect(mocks.dispatch).toHaveBeenCalledWith({ type: 'DELETE_TRACK', trackId: 'bass' });
    // The reducer is mocked, so Bass stays in state: only the delete handler
    // can have ended copy mode here.
    expect(screen.queryByText('row paste Bass into Lead')).toBeNull();
  });

  it('renders every pane read-only in a published session', () => {
    mocks.isPublished = true;
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    fireEvent.click(screen.getByText('shift-click bar 6'));
    fireEvent.click(paneChip('Step'));
    fireEvent.click(screen.getByText('shift-click Lead 0'));
    expect(within(tools()).getByRole('slider', { name: 'Pitch' }).hasAttribute('disabled')).toBe(true);

    fireEvent.click(paneChip('Track'));
    const controls = within(tools()).getAllByRole('button')
      .concat(within(details()).getAllByRole('button'))
      .concat(within(details()).getAllByRole('slider'));
    expect(controls.length).toBeGreaterThan(10);
    for (const control of controls) expect(control.hasAttribute('disabled')).toBe(true);
    // No instrument picker: the instrument is a readout.
    expect(within(dockEl()).queryByTestId('dock-change-instrument-lead')).toBeNull();
    expect(within(details()).getByTestId('dock-instrument-name').textContent).toBe(getInstrumentName('synth:lead'));
    expect(mocks.dispatch).not.toHaveBeenCalled();
  });
});

describe('StepSequencer editor dock in landscape', () => {
  beforeEach(() => {
    mocks.orientation = 'landscape';
  });

  it('a track name opens the Track pane, another name switches, the same name closes', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('landscape name Lead'));
    expect(isOpen()).toBe(true);
    expect(dockEl().getAttribute('data-pane')).toBe('track');
    expect(dockedRows()).toEqual(['row-lead']);
    expect(screen.getByText('landscape name Lead').getAttribute('aria-expanded')).toBe('true');

    fireEvent.click(screen.getByText('landscape name Kick'));
    expect(dockEl().getAttribute('data-pane')).toBe('track');
    expect(dockedRows()).toEqual(['row-kick']);
    expect(screen.getByText('landscape name Lead').getAttribute('aria-expanded')).toBe('false');

    fireEvent.click(screen.getByText('landscape name Kick'));
    expect(isOpen()).toBe(false);
  });

  it('the name moves an open Notes dock to the Track pane rather than closing it', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    expect(dockEl().getAttribute('data-pane')).toBe('notes');
    expect(screen.getByText('landscape name Lead').getAttribute('aria-expanded')).toBe('false');
    fireEvent.click(screen.getByText('landscape name Lead'));
    expect(isOpen()).toBe(true);
    expect(dockEl().getAttribute('data-pane')).toBe('track');
  });

  it('has one height: no detent toggle', () => {
    render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    expect(screen.getByTestId('piano-roll')).toBeTruthy();
    expect(within(dockEl()).queryByRole('button', { name: /Tall|Compact/ })).toBeNull();
  });

  it('keeps the dock and its picker across a rotation from desktop', () => {
    mocks.orientation = 'desktop';
    const { rerender } = render(<StepSequencer />);
    fireEvent.click(screen.getByText('tools Lead'));
    fireEvent.click(within(details()).getByTestId('dock-change-instrument-lead'));
    expect(dockEl().querySelector('#dock-instrument-picker')).not.toBeNull();

    mocks.orientation = 'landscape';
    rerender(<StepSequencer />);
    expect(isOpen()).toBe(true);
    expect(dockEl().querySelector('#dock-instrument-picker')).not.toBeNull();
  });

  it('closes in portrait, which renders no rows and no dock, and stays closed on return', () => {
    const { rerender } = render(<StepSequencer />);
    fireEvent.click(screen.getByText('pitch Lead'));
    expect(isOpen()).toBe(true);

    mocks.orientation = 'portrait';
    rerender(<StepSequencer />);
    expect(screen.queryByTestId('editor-dock')).toBeNull();

    mocks.orientation = 'landscape';
    rerender(<StepSequencer />);
    expect(isOpen()).toBe(false);
  });
});
