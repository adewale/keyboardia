/**
 * Editor dock (specs/PIANO-ROLL-DOCK.md).
 *
 * One editor under the sea of cells, inside the same horizontal scroller as
 * the track rows and pinned to that scroller's bottom edge. It shows one track
 * at a time: a header (track tabs, pane chips), a toolbar for the active pane,
 * a body and a status strip.
 *
 * - Notes: Ghosts, Insertion volume, View and Loop over the roll.
 * - Step: a picker, the step's pitch, volume and tie, and its actions, over
 *   the roll (the selected column is marked).
 * - Track: Transpose, View, State, Pattern and Name; the body holds the
 *   instrument, step count, FM parameters and pattern tools.
 *
 * Every track can be docked; a drum track has no pitch, so its Notes chip is
 * disabled and its body holds details instead of a roll.
 *
 * In mobile landscape (phase 7) the same dock is an expanded editor, fixed 8px
 * inside the viewport (EditorDock.css): a 44px header, a 48px toolbar of 44px
 * targets, the body and a 16px timeline. Its body is its own horizontal
 * scroller with an 84px key column; it is not synchronised with any row.
 * Which track, pane and step are docked lives in StepSequencer (see
 * editor-dock-state.ts); this component only renders them and reports intent.
 */

import { memo, useCallback, useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type RefObject } from 'react';
import type { LoopRegion, ParameterLock, ScaleState, Track } from '../types';
import { PianoRollEditor } from './PianoRollEditor';
import { trackLength } from './piano-roll-bars';
import { DockStepTools, DockTrackDetails, DockTrackTools, type DockTrackActions } from './DockPanes';
import { STEP_GEOMETRY, stepToX } from './step-geometry';
import { getInstrumentCategory, getInstrumentCategoryColor, getInstrumentName } from './sample-constants';
import { EDITOR_DOCK_ID, type DockDetent, type DockPane } from './editor-dock-state';
import { isDrumInstrument } from '../shared/instrument-classification';
import { ChevronDown, ChevronUp, Close } from '../icons';
import './EditorDock.css';

/** Matches the .dock grid-template-rows transition in EditorDock.css. */
export const DOCK_TRANSITION_MS = 200;

const noop = () => {};

/** The landscape key column (rail 18 + keys 66) and the gap before step 1. */
const LANDSCAPE_GRID_LEFT_PX = 84 + 8;

/** A bar.beat label on every beat of `length` steps, at its column's left edge. */
function timelineLabels(length: number): Array<{ step: number; left: number; text: string }> {
  const labels = [];
  for (let step = 0; step < length; step += 4) {
    const bar = Math.floor(step / STEP_GEOMETRY.stepsPerPage) + 1;
    const beat = (step % STEP_GEOMETRY.stepsPerPage) / 4 + 1;
    labels.push({
      step,
      left: LANDSCAPE_GRID_LEFT_PX + stepToX(step, STEP_GEOMETRY),
      text: beat === 1 ? String(bar) : `${bar}.${beat}`,
    });
  }
  return labels;
}

const PANES: ReadonlyArray<{ id: DockPane; label: string }> = [
  { id: 'notes', label: 'Notes' },
  { id: 'step', label: 'Step' },
  { id: 'track', label: 'Track' },
];

/**
 * Space kept between the dock's top edge and the scroller's: the dock's top
 * border plus a little slack, so a tall roll never pushes the header out.
 */
const DOCK_HEAD_SLACK_PX = 4;

interface EditorDockProps {
  open: boolean;
  /** The docked track. Still passed while closing so the content collapses with the dock. */
  track: Track | null;
  /** Every track, in row order, for the dock's track tabs. */
  tracks: Track[];
  /** Every melodic track, in row order, for the ghost notes. */
  melodicTracks: Track[];
  /** The pane to show (already resolved: a drum track never gets 'notes'). */
  pane: DockPane;
  /** The step the Step pane edits, on the docked track. */
  selectedStep: number | null;
  /** The Track pane's instrument picker is showing. */
  instrumentPickerOpen: boolean;
  /** The track a copy started from, so the Track pane offers Paste elsewhere. */
  copySourceId: string | null;
  detent: DockDetent;
  /** Resolved ghost visibility for every other melodic track, by track id. */
  ghostVisibility: Record<string, boolean>;
  loopRegion?: LoopRegion | null;
  currentStep: number;
  anySoloed: boolean;
  scale?: ScaleState;
  /** Published session: the dock opens and plays but accepts no edits. */
  readOnly?: boolean;
  /** The `.tracks` scroller, used to size the sticky header and toolbar to its visible width. */
  scrollerRef: RefObject<HTMLElement | null>;
  /**
   * Mobile landscape: the dock is a bottom sheet over the page rather than
   * the pinned bottom of `.tracks`, and its roll scrolls with the docked row.
   */
  landscape?: boolean;
  onSelectTrack: (trackId: string) => void;
  onSetPane: (pane: DockPane) => void;
  /** Shift+click or long-press on a bar in the roll. */
  onSelectStep: (trackId: string, step: number) => void;
  onToggleDetent: () => void;
  /** The roll's opening view found the part too tall for the compact body. */
  onRaiseDetent: () => void;
  onToggleGhost: (trackId: string) => void;
  /** `restoreFocus` is true when focus was inside the dock (close button). */
  onClose: (options: { restoreFocus: boolean }) => void;
  /** Escape inside the dock: leave the pane for Notes, or close from Notes. */
  onDismissPane: () => void;
  onToggleStep: (trackId: string, step: number) => void;
  onSetParameterLock: (trackId: string, step: number, lock: ParameterLock | null) => void;
  /** The Step pane's Clear lock. */
  onClearStepLock: (trackId: string, step: number) => void;
  /** The Step pane's picker: show that step (never toggles the pane away). */
  onPickStep: (trackId: string, step: number) => void;
  /** The Track pane's edits. */
  trackActions: DockTrackActions;
  onToggleInstrumentPicker: (trackId: string, opener: HTMLElement) => void;
  /** The docked track's velocity lane is showing under its row. */
  velocityLaneOpen: boolean;
  /** Renaming is available (not a published session). */
  canRename: boolean;
  /** The Notes toolbar's Loop start, Loop end and Clear loop. Absent when the loop cannot be edited. */
  onSetLoopRegion?: (region: LoopRegion | null) => void;
  /** The loop ruler's length in steps: the longest track's. */
  loopLength: number;
}

interface LoopToolsProps {
  /** The loop ruler's length in steps: the longest track's. */
  length: number;
  loopRegion: LoopRegion | null;
  onSetLoopRegion?: (region: LoopRegion | null) => void;
}

/**
 * Loop start, Loop end and Clear loop: the loop ruler's drag as native number
 * inputs, for touch and keyboard. Steps are numbered from 1 here, as on the
 * ruler; a loop is at least two steps.
 */
function LoopTools({ length, loopRegion, onSetLoopRegion }: LoopToolsProps) {
  const last = Math.max(1, length - 1);
  const start = loopRegion ? Math.min(loopRegion.start, loopRegion.end) : 0;
  const end = loopRegion ? Math.max(loopRegion.start, loopRegion.end) : last;
  const disabled = !onSetLoopRegion;
  const commit = (key: 'start' | 'end', raw: string) => {
    const value = Number(raw) - 1;
    if (!onSetLoopRegion || raw.trim() === '' || !Number.isInteger(value)) return;
    const region = key === 'start'
      ? { start: Math.min(Math.max(0, value), end - 1), end }
      : { start, end: Math.min(last, Math.max(start + 1, value)) };
    onSetLoopRegion(region);
  };
  return (
    <div className="dock-tool-group dock-loop-tools" role="group" aria-label="Loop">
      <span className="dock-tool-label" aria-hidden="true">Loop</span>
      <div className="dock-tool-tray">
        {/* Keyed by the value so an out-of-range entry snaps back to the loop. */}
        <input
          key={`start-${start}`}
          type="number"
          className="dock-tool-number"
          aria-label="Loop start"
          min={1}
          max={end}
          defaultValue={start + 1}
          disabled={disabled}
          onBlur={event => commit('start', event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Enter') commit('start', event.currentTarget.value); }}
        />
        <input
          key={`end-${end}`}
          type="number"
          className="dock-tool-number"
          aria-label="Loop end"
          min={start + 2}
          max={last + 1}
          defaultValue={end + 1}
          disabled={disabled}
          onBlur={event => commit('end', event.currentTarget.value)}
          onKeyDown={event => { if (event.key === 'Enter') commit('end', event.currentTarget.value); }}
        />
      </div>
      <button
        type="button"
        className="dock-tool-button dock-clear-loop"
        onClick={() => onSetLoopRegion?.(null)}
        disabled={disabled || !loopRegion}
        title={loopRegion ? 'Play the whole pattern' : 'No loop is set'}
      >
        Clear loop
      </button>
    </div>
  );
}

export const EditorDock = memo(function EditorDock({
  open,
  track,
  tracks,
  melodicTracks,
  pane,
  selectedStep,
  instrumentPickerOpen,
  copySourceId,
  detent,
  ghostVisibility,
  loopRegion = null,
  currentStep,
  anySoloed,
  scale,
  readOnly = false,
  scrollerRef,
  landscape = false,
  onSelectTrack,
  onSetPane,
  onSelectStep,
  onToggleDetent,
  onRaiseDetent,
  onToggleGhost,
  onClose,
  onDismissPane,
  onToggleStep,
  onSetParameterLock,
  onClearStepLock,
  onPickStep,
  trackActions,
  onToggleInstrumentPicker,
  velocityLaneOpen,
  canRename,
  onSetLoopRegion,
  loopLength,
}: EditorDockProps) {
  const dockRef = useRef<HTMLDivElement>(null);
  const headRef = useRef<HTMLDivElement>(null);
  const toolsRef = useRef<HTMLDivElement>(null);
  const statusRef = useRef<HTMLDivElement>(null);
  // The roll renders its View controls (Fit comparison, zoom, Fold) into the
  // Notes toolbar, and reports what it is showing for the status strip.
  const [viewSlot, setViewSlot] = useState<HTMLElement | null>(null);
  const [rollStatus, setRollStatus] = useState('');
  const bodyRef = useRef<HTMLDivElement>(null);

  // Keep the roll mounted while the dock collapses, then unmount it so a
  // closed dock does not re-render a hidden grid on every playback step.
  const [collapsed, setCollapsed] = useState(!open);
  if (open && collapsed) setCollapsed(false);
  useEffect(() => {
    if (open || collapsed) return;
    const timer = setTimeout(() => setCollapsed(true), DOCK_TRANSITION_MS);
    return () => clearTimeout(timer);
  }, [open, collapsed]);

  // The header and toolbar are sticky-left inside a dock as wide as the grid;
  // size them to the scroller's visible width so their controls stay on
  // screen. The roll is the dock's only vertical scroller and the dock pins
  // to the bottom of .tracks, so a roll taller than the room under the header
  // and toolbar would push the header above the scroller. --dock-roll-max
  // caps the roll's height to the scroller's largest scrollport less both.
  //
  // In landscape the dock is a fixed sheet sized by CSS; nothing is measured.
  useEffect(() => {
    const scroller = scrollerRef.current;
    const dockElement = dockRef.current;
    const head = headRef.current;
    const tools = toolsRef.current;
    const status = statusRef.current;
    if (!scroller || !dockElement || !head || !tools) return;
    const fit = () => {
      if (landscape) {
        head.style.width = '';
        tools.style.width = '';
        dockElement.style.removeProperty('--dock-visible-width');
        dockElement.style.removeProperty('--dock-roll-max');
        scroller.style.removeProperty('--dock-occupied');
        if (status) status.style.width = '';
        return;
      }
      // The dock pins over the bottom of the scroller: tell the scroller how
      // much, so a row brought into view (by focus or by script) stops above
      // the dock instead of under it (StepSequencer.css, scroll-padding).
      scroller.style.setProperty('--dock-occupied', `${dockElement.offsetHeight}px`);
      const width = `${scroller.clientWidth}px`;
      dockElement.style.setProperty('--dock-visible-width', width);
      head.style.width = width;
      tools.style.width = width;
      if (status) status.style.width = width;
      const maxHeight = parseFloat(getComputedStyle(scroller).maxHeight);
      if (Number.isFinite(maxHeight)) {
        // Borders and a horizontal scrollbar are not part of the scrollport.
        const chrome = scroller.offsetHeight - scroller.clientHeight;
        const room = maxHeight - chrome - head.offsetHeight - tools.offsetHeight - (status?.offsetHeight ?? 0) - DOCK_HEAD_SLACK_PX;
        dockElement.style.setProperty('--dock-roll-max', `${Math.max(0, Math.floor(room))}px`);
      } else {
        dockElement.style.removeProperty('--dock-roll-max');
      }
    };
    fit();
    // The scroller's left edge moves with the viewport, not only with its size.
    window.addEventListener('resize', fit);
    if (typeof ResizeObserver === 'undefined') {
      return () => window.removeEventListener('resize', fit);
    }
    const observer = new ResizeObserver(fit);
    observer.observe(scroller);
    observer.observe(dockElement);
    observer.observe(head);
    observer.observe(tools);
    if (status) observer.observe(status);
    return () => {
      window.removeEventListener('resize', fit);
      observer.disconnect();
    };
  }, [scrollerRef, landscape]);

  const handleKeyDown = useCallback((event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== 'Escape' || !open) return;
    // An open dropdown menu owns its own Escape (it may be portalled, but
    // React still bubbles its keydown through the dock).
    const target = event.target as Element | null;
    if (target?.closest?.('.dropdown-menu, [aria-haspopup][aria-expanded="true"]')) return;
    // Escape acts only with focus inside the dock, and stops here so the
    // global handler does not also cancel copy mode or clear a selection.
    event.preventDefault();
    event.stopPropagation();
    onDismissPane();
    // Leaving a pane for Notes unmounts the focused control: keep focus in
    // the dock, on the pane now showing, so a second Escape closes it.
    requestAnimationFrame(() => {
      const dockElement = dockRef.current;
      if (!dockElement?.classList.contains('open')) return;
      if (dockElement.contains(document.activeElement)) return;
      dockElement.querySelector<HTMLElement>('.dock-pane-chip.active')?.focus();
    });
  }, [open, onDismissPane]);

  const trackId = track?.id;
  const showBody = !collapsed && track !== null;

  // Landscape only: the body is its own horizontal scroller, and the 16px
  // timeline under it follows that scroll so each bar.beat label stays over
  // its column. Rows keep their own scroll; nothing is synchronised.
  useEffect(() => {
    if (!landscape || !open || !showBody) return;
    const body = bodyRef.current;
    const status = statusRef.current;
    if (!body || !status) return;
    const follow = () => status.style.setProperty('--dock-timeline-shift', `${-body.scrollLeft}px`);
    follow();
    body.addEventListener('scroll', follow, { passive: true });
    return () => body.removeEventListener('scroll', follow);
  }, [landscape, open, showBody]);

  const handleToggleStep = useCallback((step: number) => {
    if (trackId) onToggleStep(trackId, step);
  }, [trackId, onToggleStep]);
  const handleSetParameterLock = useCallback((step: number, lock: ParameterLock | null) => {
    if (trackId) onSetParameterLock(trackId, step, lock);
  }, [trackId, onSetParameterLock]);
  const handleSelectStep = useCallback((step: number) => {
    if (trackId) onSelectStep(trackId, step);
  }, [trackId, onSelectStep]);

  // Every other melodic track, as ghost notes in its category colour.
  const ghostTracks = useMemo(() => melodicTracks
    .filter(other => other.id !== trackId)
    .map(other => ({
      track: other,
      color: getInstrumentCategoryColor(other.sampleId),
      visible: ghostVisibility[other.id] ?? false,
    })), [melodicTracks, trackId, ghostVisibility]);

  const hasPitch = track !== null && !isDrumInstrument(track.sampleId);
  // Track always has details; a drum track has no roll, so its Step does too.
  const showDetails = pane === 'track' || !hasPitch;

  // The context line: what the dock is showing beyond the track's name.
  const contextParts: string[] = [];
  if (track) {
    const instrument = getInstrumentName(track.sampleId);
    if (track.name !== instrument) contextParts.push(instrument);
    if (selectedStep !== null && pane === 'step') contextParts.push(`Step ${selectedStep + 1}`);
  }
  const shownGhosts = ghostTracks.filter(ghost => ghost.visible);
  const notesStatus = readOnly
    ? 'Read-only: the roll plays but takes no edits.'
    : shownGhosts.length > 0
      ? `Click to place a note, drag to paint. Ghosts: ${shownGhosts.map(ghost => ghost.track.name).join(', ')}.`
      : 'Click to place a note, drag to paint; Shift+click or long-press a note for its step.';

  const renderPane = () => {
    if (!track) return null;
    if (pane === 'step') {
      return (
        <DockStepTools
          track={track}
          step={selectedStep}
          readOnly={readOnly}
          onPickStep={onPickStep}
          onToggleStep={onToggleStep}
          onSetParameterLock={onSetParameterLock}
          onClearLock={onClearStepLock}
        />
      );
    }
    if (pane === 'track') {
      return (
        <DockTrackTools
          track={track}
          readOnly={readOnly}
          copySourceId={copySourceId}
          velocityLaneOpen={velocityLaneOpen}
          canRename={canRename}
          actions={trackActions}
        />
      );
    }
    return (
      <div className="dock-pane dock-pane-notes">
        {ghostTracks.length > 0 ? (
          <div className="dock-tool-group">
            <span className="dock-tool-label" aria-hidden="true">Ghosts</span>
            <div className="dock-chips dock-ghost-toggles" role="group" aria-label="Ghost notes">
              {ghostTracks.map(ghost => (
                <button
                  key={ghost.track.id}
                  type="button"
                  className="dock-chip dock-ghost-toggle"
                  style={{ '--gc': ghost.color } as CSSProperties}
                  aria-pressed={ghost.visible}
                  title={`${ghost.visible ? 'Hide' : 'Show'} ${ghost.track.name} as ghost notes`}
                  onClick={() => onToggleGhost(ghost.track.id)}
                >
                  <span className="dock-ghost-swatch" aria-hidden="true" />
                  <span className="dock-ghost-name">{ghost.track.name}</span>
                </button>
              ))}
            </div>
          </div>
        ) : (
          <p className="dock-pane-hint">
            {readOnly
              ? 'Read-only: the roll plays but takes no edits.'
              : 'Click to place a note, drag to paint; Shift+click or long-press a note for its step.'}
          </p>
        )}
        {/* Insertion volume and View follow Ghosts, from the roll. */}
        <div className="dock-view-slot" ref={setViewSlot} />
        <LoopTools length={loopLength} loopRegion={loopRegion} onSetLoopRegion={readOnly ? undefined : onSetLoopRegion} />
      </div>
    );
  };

  return (
    <div
      ref={dockRef}
      id={EDITOR_DOCK_ID}
      className={`dock${open ? ' open' : ''}${readOnly ? ' read-only' : ''}`}
      data-testid="editor-dock"
      data-pane={pane}
      role="region"
      aria-label="Track editor"
      aria-hidden={!open}
      inert={!open}
      onKeyDown={handleKeyDown}
    >
      <div className="dock-inner">
        <div className="dock-panel">
          <div className="dock-head" ref={headRef}>
            <div className="dock-chips dock-track-tabs" role="group" aria-label="Docked track">
              {tracks.map(tab => {
                const active = tab.id === track?.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    className={`dock-chip dock-track-tab${active ? ' active' : ''}`}
                    data-category={getInstrumentCategory(tab.sampleId) || 'fx'}
                    aria-pressed={active}
                    onClick={() => onSelectTrack(tab.id)}
                  >
                    <span className="dock-tick" aria-hidden="true" />
                    {tab.name}
                  </button>
                );
              })}
            </div>
            <div className="dock-chips dock-pane-chips" role="group" aria-label="Dock pane">
              {PANES.map(({ id, label }) => {
                const active = pane === id;
                const unavailable = id === 'notes' && !hasPitch;
                return (
                  <button
                    key={id}
                    type="button"
                    className={`dock-chip dock-pane-chip${active ? ' active' : ''}`}
                    aria-pressed={active}
                    disabled={unavailable}
                    title={unavailable ? 'No pitch for drum tracks' : undefined}
                    onClick={() => onSetPane(id)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            <div className="dock-head-end">
              {/* Landscape has one height: the viewport's. */}
              {hasPitch && !landscape && (
                <button
                  type="button"
                  className="dock-icon-button dock-detent"
                  aria-pressed={detent === 'tall'}
                  onClick={onToggleDetent}
                  title="Toggle compact / tall"
                >
                  {detent === 'tall'
                    ? <ChevronDown size={16} aria-hidden="true" />
                    : <ChevronUp size={16} aria-hidden="true" />}
                  {detent === 'tall' ? 'Compact' : 'Tall'}
                </button>
              )}
              <button
                type="button"
                className="dock-icon-button dock-close"
                onClick={() => onClose({ restoreFocus: true })}
                title="Close (Esc)"
                aria-label="Close pitch editor"
              >
                <Close size={16} aria-hidden="true" />
              </button>
            </div>
          </div>
          <div className="dock-tools" ref={toolsRef}>
            {showBody && renderPane()}
          </div>
          <div className="dock-body" ref={bodyRef}>
            {/* Track details, and a drum track's Step, use the body: the
                roll stays mounted under them, out of sight, focus and the
                accessibility tree, so its zoom and scroll survive. */}
            {showBody && track && showDetails && (
              <div className="dock-details" data-testid="dock-details">
                {pane === 'track' ? (
                  <DockTrackDetails
                    track={track}
                    readOnly={readOnly}
                    instrumentPickerOpen={instrumentPickerOpen}
                    actions={trackActions}
                    onToggleInstrumentPicker={onToggleInstrumentPicker}
                  />
                ) : (
                  <div className="dock-details-content">
                    <p className="dock-no-pitch">
                      {selectedStep === null
                        ? `Choose a step above to edit ${track.name}'s pattern.`
                        : 'Edit this step\'s pitch and volume above. A drum hit has no notes to draw, so there is no piano roll.'}
                    </p>
                  </div>
                )}
              </div>
            )}
            {showBody && hasPitch && track && (
              <div className="dock-roll" inert={showDetails} aria-hidden={showDetails}>
              <PianoRollEditor
                track={track}
                currentStep={currentStep}
                anySoloed={anySoloed}
                scale={scale}
                onSetParameterLock={readOnly ? noop : handleSetParameterLock}
                onToggleStep={readOnly ? noop : handleToggleStep}
                ghostTracks={ghostTracks}
                loopRegion={loopRegion}
                detent={detent}
                readOnly={readOnly}
                selectedStep={pane === 'step' ? selectedStep : null}
                onSelectStep={handleSelectStep}
                onRaiseDetent={landscape ? undefined : onRaiseDetent}
                viewToolsSlot={pane === 'notes' ? viewSlot : null}
                onStatus={setRollStatus}
                startInPan={landscape}
              />
              </div>
            )}
          </div>
          {/* Status strip: 24px in every pane, so a pane switch never changes
              the dock's height. It leads with the context line (the
              instrument of a renamed track and the selected step; never the
              track's name, which the active tab carries); its sentence
              belongs to Notes. In landscape it is 16px: the bar.beat
              timeline over the columns while the roll shows, with the
              sentence kept for screen readers. */}
          <div className="dock-status" ref={statusRef} data-testid="dock-status">
            {showBody && track && (
              <>
                {landscape && hasPitch && !showDetails && (
                  <div className="dock-timeline" data-testid="dock-timeline" aria-hidden="true">
                    {timelineLabels(trackLength(track)).map(label => (
                      <span key={label.step} data-step={label.step} style={{ left: label.left }}>{label.text}</span>
                    ))}
                  </div>
                )}
                {contextParts.length > 0 && (
                  <span className="dock-context">{contextParts.join(' · ')}</span>
                )}
                {pane === 'notes' && hasPitch && (
                  <span className="dock-status-text" role="status">
                    {readOnly || !rollStatus ? notesStatus : rollStatus}
                  </span>
                )}
              </>
            )}
          </div>
        </div>
      </div>
    </div>
  );
});
