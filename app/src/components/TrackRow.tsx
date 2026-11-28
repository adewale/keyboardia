import React, { useState, useCallback, useEffect, useRef, useMemo } from 'react';
import type { Track, ParameterLock, ScaleState, LoopRegion } from '../types';
import { STEPS_PER_PAGE, HIDE_PLAYHEAD_ON_SILENT_TRACKS } from '../types';
import { StepCell } from './StepCell';
import { computeStepMarks } from './step-marks';
import { EDITOR_DOCK_ID, type DockPane } from './editor-dock-state';
import { Clear, Copy, Delete, LaneView, NotesView, Paste, Tools } from '../icons';
import { VelocityLane } from './VelocityLane';
import { TrackNameEditor } from './TrackNameEditor';
import { previewInstrument } from '../audio/audioTriggers';
import { useRemoteChanges } from '../context/RemoteChangeContext';
import {
  getInstrumentCategory,
  getInstrumentCategoryColor,
  getInstrumentName,
} from './sample-constants';
import { isDrumInstrument } from '../shared/instrument-classification';
import { getTransposedRoot, type NoteName } from '../music/music-theory';
import { isInRange, isInOptimalRange } from '../audio/instrument-ranges';
import { features } from '../config/features';
import { useDragToPaint } from './useDragToPaint';
import { formatTranspose } from './transpose-format';
import './TrackRow.css';
import './VelocityLane.css';
// The transpose and step-count dropdowns live in the dock's Track pane; their
// styles (and the shared dropdown recipe, first) stay imported here so the
// production stylesheet order does not depend on when the dock loads
// (lesson 63).
import './Dropdown.css';
import './StepCountDropdown.css';
import './TransposeDropdown.css';


interface TrackRowProps {
  track: Track;
  trackIndex: number; // Phase 31G: Index in tracks array for drag & drop
  currentStep: number;
  swing: number;
  anySoloed: boolean;
  /** Copy mode tints: the row a copy started from, and the rows it can paste to. */
  isCopySource: boolean;
  isCopyTarget: boolean;
  readOnly?: boolean;
  onToggleStep: (step: number) => void;
  onToggleMute: () => void;
  onToggleSolo: () => void;
  onSetParameterLock?: (step: number, lock: ParameterLock | null) => void;
  scale?: ScaleState; // Phase 29E: Scale state for Key Assistant
  // Phase 31D: Editing conveniences
  onSetName?: (name: string) => void;
  // Phase 31F: Multi-select support
  selectedSteps?: Set<number>; // Set of selected step indices for this track
  selectionAnchor?: number | null; // Anchor step for Shift+extend
  hasSelection?: boolean; // Whether any selection exists (affects Shift+click behavior)
  onSelectStep?: (step: number, mode: 'toggle' | 'extend') => void;
  // Phase 31G: Loop region support
  loopRegion?: LoopRegion | null; // Current loop region (steps outside are dimmed)
  // Phase 31G: Track reorder (drag & drop)
  isDragTarget?: boolean; // Whether this track is the current drop target
  isDragging?: boolean; // LOW-1: Whether this track is being dragged
  onDragStart?: () => void; // HIGH-2: Now uses track ID from callback closure
  onDragOver?: () => void; // HIGH-2: Now uses track ID from callback closure
  onDragEnd?: (droppedTrackId?: string, targetTrackId?: string) => void; // BUG3-FIX: Pass both source and target IDs
  onDragLeave?: () => void; // BUG2-FIX: Clear target when cursor leaves track
  orientationMode?: 'portrait' | 'landscape' | 'desktop';
  /**
   * Editor dock (specs/PIANO-ROLL-DOCK.md). Editors never open under the row:
   * the tile's boxes ask StepSequencer to dock this track.
   * `dockedPane` is the pane the open dock shows for this track, or null when
   * the dock is closed or shows another track.
   */
  dockedPane?: DockPane | null;
  /** The Notes box: the piano roll for this track, or close it when it already shows. */
  onToggleNotes?: () => void;
  /** Tools, transpose and steps: this track's Track pane (never closes). */
  onOpenTrackPane?: () => void;
  /**
   * Tapping a track's name in landscape: the dock's Track pane for this
   * track, or close it if it already shows (the landscape drawer's toggle).
   */
  onToggleTrackPane?: () => void;
  /**
   * Row actions (the tile's line-two tray). `copySourceName` is the name of
   * the track a copy started from while that is another track, which turns
   * this row's Copy into Paste.
   */
  copySourceName?: string | null;
  /** Copy: start a copy from this row; pressed again on the source, cancel it. */
  onToggleCopy?: () => void;
  /** Paste the copy source's pattern into this row. */
  onPaste?: () => void;
  onClear?: () => void;
  onDelete?: () => void;
  /**
   * The step the dock's Step pane edits on this track, or null. The cell
   * keeps its selection ring while the pane shows it.
   */
  dockSelectedStep?: number | null;
  /** Shift+click or long-press on an active cell: the dock's Step pane for it. */
  onSelectDockStep?: (step: number) => void;
  /**
   * The velocity lane's visibility, when the sequencer owns it so the dock's
   * Track pane can toggle it too. Left out, the row keeps it to itself.
   */
  velocityLaneOpen?: boolean;
  onToggleVelocityLane?: () => void;
  /** Each new number starts an inline rename (the dock's Rename). */
  renameRequest?: number;
}

// Phase 21.5: Wrap in React.memo for performance optimization
// TrackRow receives many callbacks that are stable (useCallback in parent),
// so memo will skip re-renders when only sibling tracks change
export const TrackRow = React.memo(function TrackRow({
  track,
  trackIndex: _trackIndex, // Reserved for future use (currently using track.id for stability)
  currentStep,
  swing,
  anySoloed,
  isCopySource,
  isCopyTarget,
  readOnly = false,
  onToggleStep,
  onToggleMute,
  onToggleSolo,
  onSetParameterLock,
  scale,
  onSetName,
  selectedSteps,
  selectionAnchor,
  hasSelection,
  onSelectStep,
  loopRegion,
  isDragTarget,
  isDragging,
  onDragStart,
  onDragOver,
  onDragEnd,
  onDragLeave,
  orientationMode,
  dockedPane = null,
  onToggleNotes,
  onOpenTrackPane,
  onToggleTrackPane,
  copySourceName = null,
  onToggleCopy,
  onPaste,
  onClear,
  onDelete,
  dockSelectedStep = null,
  onSelectDockStep,
  velocityLaneOpen,
  onToggleVelocityLane,
  renameRequest,
}: TrackRowProps) {
  // Phase 31G: Velocity lane visibility
  const [localLaneOpen, setLocalLaneOpen] = useState(false);
  const isVelocityExpanded = velocityLaneOpen ?? localLaneOpen;
  // NOTE: Track name editing state moved to TrackNameEditor component
  // Phase 31G FIX: Track if pointerdown originated on drag handle
  // HTML5 DnD e.target is always the [draggable] element, not the clicked child
  const dragHandleClickedRef = useRef(false);
  const wrapperRef = useRef<HTMLDivElement>(null);
  const remoteChanges = useRemoteChanges();

  // Check if this is a melodic track (can use chromatic/keyboard view)
  const isMelodicTrack = !isDrumInstrument(track.sampleId);

  // Phase 31C: Get instrument category for color coding
  const instrumentCategory = useMemo(() => {
    return getInstrumentCategory(track.sampleId) || 'fx';
  }, [track.sampleId]);

  // Phase 31H: the root this track sounds in once transposed, for the
  // transpose chip's tooltip.
  const transposeTitle = useMemo(() => {
    const transpose = track.transpose ?? 0;
    if (isDrumInstrument(track.sampleId)) return 'Drum tracks are not transposed';
    if (!Number.isFinite(transpose) || transpose === 0) return 'Transpose: opens the Track pane';
    const effectiveKey = scale ? getTransposedRoot(scale.root as NoteName, transpose) : null;
    const amount = `Transposed ${formatTranspose(transpose)} semitones`;
    return effectiveKey
      ? `${amount} (effective root ${effectiveKey}, from ${scale?.root}): opens the Track pane`
      : `${amount}: opens the Track pane`;
  }, [scale, track.sampleId, track.transpose]);

  const isDocked = dockedPane !== null;
  const isNotesDocked = dockedPane === 'notes';
  const isTrackPaneDocked = dockedPane === 'track';
  const hasSteps = useMemo(
    () => track.steps.slice(0, track.stepCount ?? STEPS_PER_PAGE).some(Boolean),
    [track.steps, track.stepCount],
  );

  // Phase 31H: Pre-compute range warnings for all steps
  // This avoids recalculating inside the render map function
  const rangeWarnings = useMemo(() => {
    if (!isMelodicTrack) return null;

    const trackStepCount = track.stepCount ?? STEPS_PER_PAGE;
    const baseMidi = 60; // C4
    const transpose = track.transpose ?? 0;

    return track.steps.slice(0, trackStepCount).map((active, index) => {
      if (!active) return null;

      const pitchLock = track.parameterLocks[index]?.pitch ?? 0;
      const midiNote = baseMidi + transpose + pitchLock;

      if (!isInRange(midiNote, track.sampleId)) {
        return 'out-of-range' as const;
      } else if (!isInOptimalRange(midiNote, track.sampleId)) {
        return 'suboptimal-range' as const;
      }
      return null;
    });
  }, [isMelodicTrack, track.steps, track.parameterLocks, track.transpose, track.sampleId, track.stepCount]);

  // Lock marks: each cell's level, pitch badge, tie and envelope fold, or the
  // kept lock of a step that is off. Every track has them, drums included.
  const { steps, parameterLocks, transpose, stepCount } = track;
  const stepMarks = useMemo(
    () => computeStepMarks({ steps, parameterLocks, transpose, stepCount }),
    [steps, parameterLocks, transpose, stepCount],
  );

  // Shift+click or long-press on an active cell asks for the dock's Step pane.
  const handleStepSelect = useCallback((step: number) => {
    if (!track.steps[step]) return;
    onSelectDockStep?.(step);
  }, [track.steps, onSelectDockStep]);

  // Memoized step click handlers to prevent StepCell re-renders
  const stepClickHandlers = useMemo(() => {
    const trackStepCount = track.stepCount ?? STEPS_PER_PAGE;
    return Array.from({ length: trackStepCount }, (_, i) => () => onToggleStep(i));
  }, [track.stepCount, onToggleStep]);

  const stepSelectHandlers = useMemo(() => {
    const trackStepCount = track.stepCount ?? STEPS_PER_PAGE;
    return Array.from({ length: trackStepCount }, (_, i) => () => handleStepSelect(i));
  }, [track.stepCount, handleStepSelect]);

  const isLandscape = orientationMode === 'landscape';

  const { handleStepsPointerMove, stepPaintStartHandlers, stepPaintEnterHandlers } = useDragToPaint({
    steps: track.steps,
    stepCount: track.stepCount ?? STEPS_PER_PAGE,
    enabled: features.advancedStepInput,
    onToggleStep,
  });

  // Phase 31F: Memoized selection toggle handlers (Ctrl+Click)
  const stepSelectToggleHandlers = useMemo(() => {
    const trackStepCount = track.stepCount ?? STEPS_PER_PAGE;
    return Array.from({ length: trackStepCount }, (_, i) => () => onSelectStep?.(i, 'toggle'));
  }, [track.stepCount, onSelectStep]);

  // Phase 31F: Memoized selection extend handlers (Shift+Click when selection exists)
  const stepSelectExtendHandlers = useMemo(() => {
    const trackStepCount = track.stepCount ?? STEPS_PER_PAGE;
    return Array.from({ length: trackStepCount }, (_, i) => () => onSelectStep?.(i, 'extend'));
  }, [track.stepCount, onSelectStep]);

  // Phase 31D: Preview sound on track name click
  // NOTE: Double-click to edit and state management moved to TrackNameEditor
  const handleNamePreview = useCallback(async () => {
    // Determine if instrument needs longer sustain for preview
    const isSustained = track.sampleId.includes('pad') ||
                        track.sampleId.includes('string') ||
                        track.sampleId.includes('rhodes');

    await previewInstrument('preview_transpose', {
      sampleId: track.sampleId,
      previewId: `preview-${track.id}`,
      pitch: track.transpose ?? 0,
      duration: isSustained ? 0.3 : undefined,
    });
  }, [track.sampleId, track.id, track.transpose]);

  // Phase 31G: Drag handlers for track reordering
  // HIGH-2: Use track.id instead of trackIndex for stable references
  const handleDragStart = useCallback((e: React.DragEvent) => {
    // FIX: Check ref instead of closest() - in HTML5 DnD, e.target is always
    // the [draggable] wrapper, not the child element that was clicked
    if (!dragHandleClickedRef.current) {
      e.preventDefault();
      return;
    }
    e.dataTransfer.effectAllowed = 'move';
    // Store track ID instead of index for stability during remote changes
    e.dataTransfer.setData('text/plain', track.id);
    onDragStart?.();
  }, [track.id, onDragStart]);

  // Phase 31G FIX: Track pointerdown on drag handle
  const handleDragHandlePointerDown = useCallback(() => {
    dragHandleClickedRef.current = true;
  }, []);

  // Phase 31G FIX: Reset ref on pointerup anywhere (capture phase)
  useEffect(() => {
    const resetDragHandleFlag = () => {
      dragHandleClickedRef.current = false;
    };
    // Use capture phase to reset before any other handlers
    document.addEventListener('pointerup', resetDragHandleFlag, true);
    document.addEventListener('pointercancel', resetDragHandleFlag, true);
    return () => {
      document.removeEventListener('pointerup', resetDragHandleFlag, true);
      document.removeEventListener('pointercancel', resetDragHandleFlag, true);
    };
  }, []);

  const handleDragOver = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    onDragOver?.();
  }, [onDragOver]);

  // Lesson 62: accept the drag on dragenter as well as dragover. When the
  // element under a still cursor changes (the playhead indicator appearing in
  // or leaving the cell under it), the browser re-targets the drag with
  // dragenter and dragleave only. An uncancelled dragenter sets the drop
  // operation to none, so a release in that instant ended the drag with no
  // drop: "reorder during playback" failed whenever the drop point sat inside
  // a cell's indicator, which is why it depended on the row's width.
  const handleDragEnter = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
  }, []);

  // BUG3-FIX: Read track ID from dataTransfer and pass BOTH source and target IDs
  // This ensures the target is from the actual drop event, not potentially stale state
  const handleDrop = useCallback((e: React.DragEvent) => {
    e.preventDefault();
    const droppedTrackId = e.dataTransfer.getData('text/plain');
    // Pass both: droppedTrackId (source) and track.id (target where drop occurred)
    onDragEnd?.(droppedTrackId || undefined, track.id);
  }, [onDragEnd, track.id]);

  const handleDragEndEvent = useCallback(() => {
    // Called on the dragged element - no target ID available here
    // The actual reorder happens in handleDrop above
    onDragEnd?.();
  }, [onDragEnd]);

  // BUG2-FIX: Handle drag leave to clear target highlight
  const handleDragLeave = useCallback((e: React.DragEvent) => {
    // Only trigger if actually leaving this element (not entering a child)
    // relatedTarget is the element being entered
    const wrapper = e.currentTarget;
    const relatedTarget = e.relatedTarget as Node | null;
    if (relatedTarget && wrapper.contains(relatedTarget)) {
      return; // Still within this wrapper, don't clear
    }
    onDragLeave?.();
  }, [onDragLeave]);

  // LOW-1: Build class names including dragging state
  const wrapperClasses = [
    'track-row-wrapper',
    isDragTarget ? 'drag-target' : '',
    isDragging ? 'dragging' : '',
    isDocked ? 'docked' : '',
  ].filter(Boolean).join(' ');

  return (
    <div
      className={wrapperClasses}
      ref={wrapperRef}
      data-track-id={track.id}
      draggable
      onDragStart={handleDragStart}
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
      onDragEnd={handleDragEndEvent}
    >
      <div
        className={`track-row ${track.muted ? 'muted' : ''} ${track.soloed ? 'soloed' : ''} ${isCopySource ? 'copy-source' : ''} ${isCopyTarget ? 'copy-target' : ''}`}
        data-category={instrumentCategory}
      >
        {/* LEFT STICKY: the control tile (specs/PIANO-ROLL-DOCK.md, Control
            tile). Every child is placed explicitly by TrackRow.css (lesson
            61): the chip spans the row, line one is the name and the view
            tray, line two is mute and solo, the two value chips and the
            row's actions. */}
        <div className="track-left">
          {/* Identity chip: the category colour, and the drag handle */}
          <span
            className="track-drag-handle"
            style={{ '--track-category-color': getInstrumentCategoryColor(track.sampleId) } as React.CSSProperties}
            title="Drag to reorder"
            aria-label="Drag to reorder track"
            onPointerDown={handleDragHandlePointerDown}
          />

          {/* Track name - click to preview, double-click to rename */}
          <TrackNameEditor
            name={track.name}
            instrumentName={getInstrumentName(track.sampleId)}
            sampleId={track.sampleId}
            canRename={!!onSetName}
            editRequest={renameRequest}
            onSave={(name) => onSetName?.(name)}
            onPreview={handleNamePreview}
            // Landscape: the name discloses the dock's Track pane, which
            // holds the controls the row has no room for. The dock is
            // always in the document (inert while closed).
            onClickOverride={isLandscape ? onToggleTrackPane : undefined}
            disclosureExpanded={isLandscape ? isTrackPaneDocked : undefined}
            disclosureControls={isLandscape ? EDITOR_DOCK_ID : undefined}
          />

          {/* Line one, right: the views. Hollow boxes that fill when open. */}
          <div className="track-tray track-view-tray" role="group" aria-label={`${track.name} views`}>
            <button
              type="button"
              className={`expand-toggle ${isNotesDocked ? 'expanded' : ''}`}
              onClick={onToggleNotes}
              disabled={!isMelodicTrack}
              title={isMelodicTrack ? 'Notes' : 'No pitch view: this is a drum track'}
              aria-label={isMelodicTrack ? `Notes: the piano roll for ${track.name}` : `No pitch view for ${track.name}`}
              aria-pressed={isNotesDocked}
              aria-expanded={isNotesDocked}
              aria-controls={EDITOR_DOCK_ID}
              data-dock-toggle={track.id}
            >
              <NotesView size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`velocity-toggle ${isVelocityExpanded ? 'expanded' : ''}`}
              onClick={onToggleVelocityLane ?? (() => setLocalLaneOpen(open => !open))}
              title="Velocity lane"
              aria-label={`${track.name} velocity lane`}
              aria-expanded={isVelocityExpanded}
              aria-controls={`velocity-panel-${track.id}`}
            >
              <LaneView size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className={`tools-toggle ${isTrackPaneDocked ? 'expanded' : ''}`}
              onClick={onOpenTrackPane}
              title="Pattern tools: opens the Track pane"
              aria-label={`Tools for ${track.name}`}
              aria-pressed={isTrackPaneDocked}
              aria-controls={EDITOR_DOCK_ID}
              data-dock-tools={track.id}
            >
              <Tools size={16} aria-hidden="true" />
            </button>
          </div>

          {/* Line two, left: state */}
          <div className="track-tray track-state-tray" role="group" aria-label={`${track.name} state`}>
            <button
              type="button"
              className={`mute-button ${track.muted ? 'active' : ''}`}
              onClick={onToggleMute}
              title="Mute track"
              aria-label="Mute"
              aria-pressed={track.muted}
            >
              M
            </button>
            <button
              type="button"
              className={`solo-button ${track.soloed ? 'active' : ''}`}
              onClick={onToggleSolo}
              title="Solo track (hear only this)"
              aria-label="Solo"
              aria-pressed={track.soloed}
            >
              S
            </button>
          </div>

          {/* Line two, middle: the values, edited in the Track pane */}
          <div className="track-tray track-value-tray" role="group" aria-label={`${track.name} values`}>
            <button
              type="button"
              className="track-value-chip track-transpose-chip"
              onClick={onOpenTrackPane}
              disabled={!isMelodicTrack}
              title={transposeTitle}
              aria-label={isMelodicTrack
                ? `Transpose ${track.name}, ${formatTranspose(track.transpose ?? 0)} semitones`
                : `${track.name} is not transposed`}
              data-testid={`track-transpose-${track.id}`}
            >
              {isMelodicTrack ? formatTranspose(track.transpose ?? 0) : '\u2014'}
            </button>
            <button
              type="button"
              className="track-value-chip track-steps-chip"
              onClick={onOpenTrackPane}
              title="Step count: opens the Track pane"
              aria-label={`Step count for ${track.name}, ${track.stepCount ?? STEPS_PER_PAGE}`}
              data-testid={`track-steps-${track.id}`}
            >
              {track.stepCount ?? STEPS_PER_PAGE}
            </button>
          </div>

          {/* Line two, right: this row's actions */}
          <div className="track-tray track-action-tray" role="group" aria-label={`${track.name} actions`}>
            {copySourceName !== null ? (
              <button
                type="button"
                className="track-action paste"
                onClick={onPaste}
                disabled={readOnly || !onPaste}
                title={`Paste ${copySourceName}'s pattern here`}
                aria-label={`Paste into ${track.name}`}
              >
                <Paste size={16} aria-hidden="true" />
              </button>
            ) : (
              <button
                type="button"
                className={`track-action ${isCopySource ? 'copy-source' : ''}`}
                onClick={onToggleCopy}
                disabled={readOnly || !onToggleCopy || (!hasSteps && !isCopySource)}
                title={isCopySource ? 'Copying: press again to cancel' : hasSteps ? 'Copy pattern' : 'Nothing to copy'}
                aria-label={isCopySource ? `Copying ${track.name}` : `Copy ${track.name}`}
                aria-pressed={isCopySource}
              >
                <Copy size={16} aria-hidden="true" />
              </button>
            )}
            <button
              type="button"
              className="track-action"
              onClick={onClear}
              disabled={readOnly || !onClear || !hasSteps}
              title="Clear pattern"
              aria-label={`Clear ${track.name} pattern`}
            >
              <Clear size={16} aria-hidden="true" />
            </button>
            <button
              type="button"
              className="track-action destructive"
              onClick={onDelete}
              disabled={readOnly || !onDelete}
              title="Delete track"
              aria-label={`Delete ${track.name} track`}
            >
              <Delete size={16} aria-hidden="true" />
            </button>
          </div>
        </div>

        {/* MIDDLE: Step grid - scrolls horizontally */}
        <div
          className="steps"
          onPointerMove={handleStepsPointerMove}
        >
          {(() => {
            // Calculate trackPlayingStep ONCE outside the map
            const trackStepCount = track.stepCount ?? STEPS_PER_PAGE;
            const trackPlayingStep = currentStep >= 0 ? currentStep % trackStepCount : -1;

            // Determine if track is audible (for playhead visibility)
            // Track is audible if: (no tracks soloed AND not muted) OR (some tracks soloed AND this one is soloed)
            const isAudible = anySoloed ? track.soloed : !track.muted;
            const showPlayhead = !HIDE_PLAYHEAD_ON_SILENT_TRACKS || isAudible;

            return track.steps.slice(0, trackStepCount).map((active, index) => {
              // Phase 31G: Dim steps outside loop region
              const isOutOfLoop = loopRegion != null && (index < loopRegion.start || index > loopRegion.end);

              return (
                <StepCell
                  key={index}
                  active={active}
                  playing={showPlayhead && trackPlayingStep === index}
                  stepIndex={index}
                  parameterLock={track.parameterLocks[index]}
                  disabled={readOnly}
                  rangeWarning={rangeWarnings?.[index] ?? null}
                  mark={stepMarks[index]}
                  swing={swing}
                  selected={dockSelectedStep === index || (selectedSteps?.has(index) ?? false)}
                  isAnchor={selectionAnchor === index}
                  hasSelection={hasSelection}
                  dimmed={isOutOfLoop}
                  isPageEnd={(index + 1) % STEPS_PER_PAGE === 0 && index < trackStepCount - 1}
                  flashColor={remoteChanges?.getFlashColor(track.id, index)}
                  onClick={stepClickHandlers[index]}
                  onSelect={stepSelectHandlers[index]}
                  onSelectToggle={stepSelectToggleHandlers[index]}
                  onSelectExtend={stepSelectExtendHandlers[index]}
                  onPaintStart={stepPaintStartHandlers[index]}
                  onPaintEnter={stepPaintEnterHandlers[index]}
                />
              );
            });
          })()}
        </div>

      </div>

      {/* Phase 31G: Velocity lane panel - a row of cells, so it stays inline */}
      <div
        id={`velocity-panel-${track.id}`}
        className={`panel-animation-container ${isVelocityExpanded ? 'expanded' : ''}`}
        aria-hidden={!isVelocityExpanded}
        inert={!isVelocityExpanded}
      >
        <div className="panel-animation-content">
          <VelocityLane
            track={track}
            onSetParameterLock={onSetParameterLock ? onSetParameterLock : () => {}}
          />
        </div>
      </div>

    </div>
  );
});
