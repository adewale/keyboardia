/**
 * The editor dock's Step and Track panes (specs/PIANO-ROLL-DOCK.md, phases 3
 * and 5). Each has a toolbar under the dock header and, where it has more
 * than a toolbar can hold, details in the dock's body.
 *
 * Step: a picker that is always usable, the step's pitch, volume and tie
 * (inherited values shown as inherited), and one tray of step actions.
 * Track: Transpose, View, State, Pattern and Name in the toolbar; the
 * instrument, step count, FM parameters and pattern tools in the body.
 */

import { memo, useCallback, useMemo } from 'react';
import type { FMParams, ParameterLock, Track } from '../types';
import { STEPS_PER_PAGE } from '../types';
import { ParameterLockEditor } from './ParameterLockEditor';
import { PatternToolsPanel } from './PatternToolsPanel';
import { SamplePicker } from './SamplePicker';
import { StepCountDropdown } from './StepCountDropdown';
import { stepCountLabel } from './step-count-labels';
import { formatTranspose, TRANSPOSE_LIMIT } from './transpose-format';
import { computeBars } from './piano-roll-bars';
import { getInstrumentCategory, getInstrumentName } from './sample-constants';
import { previewInstrument } from '../audio/audioTriggers';
import { isDrumInstrument } from '../shared/instrument-classification';
import { Add, ChevronDown, ChevronUp, Clear, Copy, Delete, LaneView, Minus, Paste } from '../icons';

/** DOM id of the Track pane's instrument picker, for aria-controls. */
export const DOCK_INSTRUMENT_PICKER_ID = 'dock-instrument-picker';

// ---------------------------------------------------------------------------
// Step pane
// ---------------------------------------------------------------------------

interface DockStepToolsProps {
  track: Track;
  /** The selected step, or null when none is chosen yet. */
  step: number | null;
  readOnly: boolean;
  /** The picker: show this step in the Step pane. */
  onPickStep: (trackId: string, step: number) => void;
  onToggleStep: (trackId: string, step: number) => void;
  onSetParameterLock: (trackId: string, step: number, lock: ParameterLock | null) => void;
  /** Clear the step's lock; the dock then leaves the Step pane. */
  onClearLock: (trackId: string, step: number) => void;
}

export const DockStepTools = memo(function DockStepTools({
  track,
  step,
  readOnly,
  onPickStep,
  onToggleStep,
  onSetParameterLock,
  onClearLock,
}: DockStepToolsProps) {
  const stepCount = track.stepCount ?? STEPS_PER_PAGE;
  const selected = step !== null && step >= 0 && step < stepCount ? step : null;
  const lock = selected !== null ? track.parameterLocks[selected] ?? null : null;
  const active = selected !== null && !!track.steps[selected];
  const trackId = track.id;
  const sampleId = track.sampleId;
  const isMelodic = !isDrumInstrument(sampleId);

  // A tied step sounds its attack's pitch and volume, not its own.
  const inherited = useMemo(() => {
    if (selected === null || !isMelodic || !active) return null;
    const bar = computeBars(track, stepCount).find(b => selected > b.start && selected < b.start + b.len);
    if (!bar) return null;
    const attack = track.parameterLocks[bar.start];
    return { from: bar.start, pitch: attack?.pitch ?? 0, volume: attack?.volume ?? 1 };
  }, [selected, isMelodic, active, track, stepCount]);

  const handlePitchChange = useCallback(async (pitch: number) => {
    if (selected === null || readOnly) return;
    onSetParameterLock(trackId, selected, { ...lock, pitch: pitch === 0 ? undefined : pitch });
    // Preview sound (only if audio already loaded - don't block for slider)
    await previewInstrument('preview_pitch', {
      sampleId,
      previewId: `preview-${trackId}`,
      pitch,
    });
  }, [selected, readOnly, lock, trackId, sampleId, onSetParameterLock]);

  const handleVolumeChange = useCallback((volume: number) => {
    if (selected === null || readOnly) return;
    onSetParameterLock(trackId, selected, { ...lock, volume: volume === 1 ? undefined : volume });
  }, [selected, readOnly, lock, trackId, onSetParameterLock]);

  const handleTieToggle = useCallback(() => {
    if (selected === null || readOnly) return;
    onSetParameterLock(trackId, selected, { ...lock, tie: !lock?.tie || undefined });
  }, [selected, readOnly, lock, trackId, onSetParameterLock]);

  const handleErase = () => {
    if (selected === null || readOnly) return;
    if (active) onToggleStep(trackId, selected);
    if (lock) onSetParameterLock(trackId, selected, null);
  };

  return (
    <div className="dock-pane dock-pane-step">
      <label className="dock-tool-group">
        <span className="dock-tool-label">Step</span>
        <select
          className="dock-step-picker"
          aria-label="Selected step"
          value={selected ?? ''}
          onChange={event => {
            if (event.target.value !== '') onPickStep(trackId, Number(event.target.value));
          }}
        >
          {selected === null && <option value="">Choose</option>}
          {Array.from({ length: stepCount }, (_, index) => (
            <option key={index} value={index}>{index + 1}</option>
          ))}
        </select>
      </label>
      {selected === null ? (
        <p className="dock-pane-hint">
          Choose a step here, or Shift+click or hold a cell in the {track.name} row.
        </p>
      ) : (
        <>
          <ParameterLockEditor
            step={selected}
            lock={lock}
            onPitchChange={handlePitchChange}
            onVolumeChange={handleVolumeChange}
            onTieToggle={handleTieToggle}
            onClearLock={() => onClearLock(trackId, selected)}
            disabled={readOnly}
            sampleId={sampleId}
            transpose={track.transpose ?? 0}
            inherited={inherited}
            embedded
          />
          <div className="dock-tool-tray dock-step-actions" role="group" aria-label="Step actions">
            <button
              type="button"
              className="dock-tool-button"
              onClick={() => onToggleStep(trackId, selected)}
              disabled={readOnly}
              title={active ? 'Silence this step and keep its lock' : 'Sound this step'}
            >
              {active ? 'Deactivate' : 'Activate'}
            </button>
            <button
              type="button"
              className="dock-tool-button"
              onClick={handleErase}
              disabled={readOnly || (!active && !lock)}
              title="Silence this step and clear its lock"
            >
              Erase step
            </button>
            <button
              type="button"
              className="dock-tool-button plock-clear"
              onClick={() => onClearLock(trackId, selected)}
              disabled={readOnly || !lock}
              title="Clear parameter lock"
            >
              Clear lock
            </button>
          </div>
          {inherited && (
            <span className="dock-tool-readout dock-step-inherits">
              Pitch and volume come from step {inherited.from + 1}
            </span>
          )}
        </>
      )}
    </div>
  );
});

// ---------------------------------------------------------------------------
// Track pane
// ---------------------------------------------------------------------------

/** The track edits the Track pane makes, each addressed by track id. */
export interface DockTrackActions {
  onSetTranspose: (trackId: string, transpose: number) => void;
  onSetStepCount: (trackId: string, stepCount: number) => void;
  /** Absent in a published session, which hides the instrument picker. */
  onSetInstrument?: (trackId: string, sampleId: string) => void;
  onSetFMParams: (trackId: string, fmParams: FMParams) => void;
  onRotatePattern: (trackId: string, direction: 'left' | 'right') => void;
  onInvertPattern: (trackId: string) => void;
  onReversePattern: (trackId: string) => void;
  onMirrorPattern: (trackId: string) => void;
  onEuclideanFill: (trackId: string, hits: number) => void;
  onSetTrackSwing: (trackId: string, swing: number) => void;
  onStartCopy: (trackId: string) => void;
  onCopyTo: (trackId: string) => void;
  onClearTrack: (trackId: string) => void;
  onDeleteTrack: (trackId: string) => void;
  onToggleMute: (trackId: string) => void;
  onToggleSolo: (trackId: string) => void;
  onToggleVelocityLane: (trackId: string) => void;
  /** Rename inline on the row; the dock closes so the row's name is in view. */
  onRename: (trackId: string) => void;
}

/** FM synth presets carry harmonicity and modulation index. */
function isFMSynth(sampleId: string): boolean {
  return sampleId.startsWith('tone:fm-');
}

/** Default FM params for each FM preset (based on toneSynths.ts presets). */
const FM_PRESET_DEFAULTS: Record<string, FMParams> = {
  'tone:fm-epiano': { harmonicity: 3.01, modulationIndex: 10 },
  'tone:fm-bass': { harmonicity: 2, modulationIndex: 8 },
  'tone:fm-bell': { harmonicity: 5.01, modulationIndex: 14 },
};

interface DockTrackToolsProps {
  track: Track;
  readOnly: boolean;
  /** The track a copy started from, so another track offers Paste. */
  copySourceId: string | null;
  velocityLaneOpen: boolean;
  /** Renaming is unavailable in a published session. */
  canRename: boolean;
  actions: DockTrackActions;
}

/** The Track toolbar: Transpose, View, State, Pattern and Name. */
export const DockTrackTools = memo(function DockTrackTools({
  track,
  readOnly,
  copySourceId,
  velocityLaneOpen,
  canRename,
  actions,
}: DockTrackToolsProps) {
  const trackId = track.id;
  const stepCount = track.stepCount ?? STEPS_PER_PAGE;
  const isMelodic = !isDrumInstrument(track.sampleId);
  const hasSteps = track.steps.slice(0, stepCount).some(Boolean);
  const isCopySource = copySourceId === trackId;
  const isCopyTarget = copySourceId !== null && !isCopySource;
  const transpose = Number.isFinite(track.transpose) ? track.transpose : 0;

  const stepTranspose = useCallback(async (delta: number) => {
    const next = Math.min(TRANSPOSE_LIMIT, Math.max(-TRANSPOSE_LIMIT, transpose + delta));
    if (next === transpose) return;
    actions.onSetTranspose(trackId, next);
    // Preview sound (only if audio already loaded - don't block for the button)
    await previewInstrument('preview_transpose', {
      sampleId: track.sampleId,
      previewId: `preview-${trackId}`,
      pitch: next,
    });
  }, [actions, trackId, track.sampleId, transpose]);

  return (
    <div className="dock-pane dock-pane-track">
      {isMelodic && (
        <div className="dock-tool-group">
          <span className="dock-tool-label" aria-hidden="true">Transpose</span>
          <div className="dock-tool-tray" role="group" aria-label="Transpose">
            <button
              type="button"
              className="dock-tool-button"
              onClick={() => stepTranspose(-1)}
              disabled={readOnly || transpose <= -TRANSPOSE_LIMIT}
              aria-label="Transpose down a semitone"
              title="Transpose down a semitone"
            >
              <Minus size={16} aria-hidden="true" />
            </button>
            <span
              className="dock-tool-button dock-tool-value"
              data-testid="dock-transpose-value"
              aria-label={`Transposed ${formatTranspose(transpose)} semitones`}
            >
              {formatTranspose(transpose)}
            </span>
            <button
              type="button"
              className="dock-tool-button"
              onClick={() => stepTranspose(1)}
              disabled={readOnly || transpose >= TRANSPOSE_LIMIT}
              aria-label="Transpose up a semitone"
              title="Transpose up a semitone"
            >
              <Add size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
      )}
      <div className="dock-tool-group">
        <span className="dock-tool-label" aria-hidden="true">View</span>
        <div className="dock-chips" role="group" aria-label="View">
          <button
            type="button"
            className="dock-chip dock-lane-toggle"
            aria-pressed={velocityLaneOpen}
            disabled={readOnly}
            onClick={() => actions.onToggleVelocityLane(trackId)}
            title={velocityLaneOpen ? 'Hide the velocity lane under the row' : 'Show the velocity lane under the row'}
          >
            <LaneView size={16} aria-hidden="true" />
            Velocity lane
          </button>
        </div>
      </div>
      <div className="dock-tool-group">
        <span className="dock-tool-label" aria-hidden="true">State</span>
        <div className="dock-chips" role="group" aria-label="State">
          <button
            type="button"
            className="dock-chip dock-mute"
            aria-pressed={track.muted}
            aria-label={`Mute ${track.name}`}
            title={track.muted ? 'Unmute' : 'Mute'}
            disabled={readOnly}
            onClick={() => actions.onToggleMute(trackId)}
          >
            M
          </button>
          <button
            type="button"
            className="dock-chip dock-solo"
            aria-pressed={track.soloed}
            aria-label={`Solo ${track.name}`}
            title={track.soloed ? 'Unsolo' : 'Solo'}
            disabled={readOnly}
            onClick={() => actions.onToggleSolo(trackId)}
          >
            S
          </button>
        </div>
      </div>
      <div className="dock-tool-group">
        <span className="dock-tool-label" aria-hidden="true">Pattern</span>
        <div className="dock-tool-tray dock-track-actions" role="group" aria-label="Pattern">
          {isCopyTarget ? (
            <button type="button" className="dock-tool-button paste" onClick={() => actions.onCopyTo(trackId)} disabled={readOnly} title="Paste the copied pattern here">
              <Paste size={16} aria-hidden="true" />
              Paste
            </button>
          ) : (
            <button
              type="button"
              className={`dock-tool-button${isCopySource ? ' copying' : ''}`}
              onClick={() => actions.onStartCopy(trackId)}
              disabled={readOnly || !hasSteps}
              title={isCopySource ? 'Cancel the copy' : 'Copy this pattern'}
            >
              <Copy size={16} aria-hidden="true" />
              {isCopySource ? 'Copying' : 'Copy'}
            </button>
          )}
          <button type="button" className="dock-tool-button" onClick={() => actions.onClearTrack(trackId)} disabled={readOnly || !hasSteps} title="Clear all steps">
            <Clear size={16} aria-hidden="true" />
            Clear
          </button>
          <button type="button" className="dock-tool-button destructive" onClick={() => actions.onDeleteTrack(trackId)} disabled={readOnly} title="Delete track">
            <Delete size={16} aria-hidden="true" />
            Delete
          </button>
        </div>
      </div>
      <div className="dock-tool-group">
        <span className="dock-tool-label" aria-hidden="true">Name</span>
        <button
          type="button"
          className="dock-tool-button dock-rename"
          onClick={() => actions.onRename(trackId)}
          disabled={readOnly || !canRename}
          title="Rename this track on its row"
        >
          Rename
        </button>
      </div>
    </div>
  );
});

interface DockTrackDetailsProps {
  track: Track;
  readOnly: boolean;
  instrumentPickerOpen: boolean;
  actions: DockTrackActions;
  onToggleInstrumentPicker: (trackId: string, opener: HTMLElement) => void;
}

/** The Track pane's body: the instrument, step count, FM parameters and pattern tools. */
export const DockTrackDetails = memo(function DockTrackDetails({
  track,
  readOnly,
  instrumentPickerOpen,
  actions,
  onToggleInstrumentPicker,
}: DockTrackDetailsProps) {
  const trackId = track.id;
  const stepCount = track.stepCount ?? STEPS_PER_PAGE;
  const hasSteps = track.steps.some(Boolean);
  const activeStepCount = useMemo(
    () => track.steps.slice(0, stepCount).filter(Boolean).length,
    [track.steps, stepCount],
  );
  const canChangeInstrument = !!actions.onSetInstrument && !readOnly;

  const handleStepCountChange = useCallback(
    (count: number) => actions.onSetStepCount(trackId, count),
    [actions, trackId],
  );

  const fmParams = useMemo(
    () => track.fmParams ?? FM_PRESET_DEFAULTS[track.sampleId] ?? { harmonicity: 3, modulationIndex: 10 },
    [track.fmParams, track.sampleId],
  );

  const pattern = useMemo(() => ({
    onRotate: (direction: 'left' | 'right') => actions.onRotatePattern(trackId, direction),
    onInvert: () => actions.onInvertPattern(trackId),
    onReverse: () => actions.onReversePattern(trackId),
    onMirror: () => actions.onMirrorPattern(trackId),
    onEuclideanFill: (hits: number) => actions.onEuclideanFill(trackId, hits),
    onSwingChange: (swing: number) => actions.onSetTrackSwing(trackId, swing),
  }), [actions, trackId]);

  const instrumentName = getInstrumentName(track.sampleId);
  const category = getInstrumentCategory(track.sampleId) || 'fx';

  return (
    <div className="dock-details-content dock-track-details">
      <div className="dock-detail-row">
        <div className="dock-tool-group dock-detail-instrument">
          <span className="dock-tool-label">Instrument</span>
          <span className="dock-tool-readout" data-testid="dock-instrument-name">{instrumentName}</span>
          <span className="dock-detail-meta">{category} · {track.sampleId}</span>
          {canChangeInstrument && (
            <button
              type="button"
              className={`dock-tool-button dock-instrument-button${instrumentPickerOpen ? ' active' : ''}`}
              onClick={(event) => onToggleInstrumentPicker(trackId, event.currentTarget)}
              aria-expanded={instrumentPickerOpen}
              aria-controls={instrumentPickerOpen ? DOCK_INSTRUMENT_PICKER_ID : undefined}
              title={`Change instrument (currently ${instrumentName})`}
              data-testid={`dock-change-instrument-${trackId}`}
            >
              Change
              {instrumentPickerOpen
                ? <ChevronUp size={12} aria-hidden="true" />
                : <ChevronDown size={12} aria-hidden="true" />}
            </button>
          )}
        </div>
        <div className="dock-tool-group">
          <span className="dock-tool-label">Steps</span>
          <StepCountDropdown value={stepCount} onChange={handleStepCountChange} disabled={readOnly} />
          <span className="dock-detail-meta" data-testid="dock-step-length">{stepCountLabel(stepCount)}</span>
        </div>
      </div>
      {canChangeInstrument && instrumentPickerOpen && actions.onSetInstrument && (
        <div id={DOCK_INSTRUMENT_PICKER_ID} className="dock-instrument-picker">
          {/* Mounted only while open: a closed picker must not leave ~100
              instrument buttons in the document, duplicating the Add Track
              picker's accessible names. */}
          <SamplePicker
            variant="change"
            selectedSampleId={track.sampleId}
            onSelectSample={(sampleId) => actions.onSetInstrument?.(trackId, sampleId)}
            disabled={readOnly}
            previewsDisabled={readOnly}
          />
        </div>
      )}
      {isFMSynth(track.sampleId) && (
        <div className="dock-detail-row dock-tool-group dock-fm-controls">
          <label className="fm-control">
            <span className="fm-label">Harmonicity</span>
            <input
              type="range"
              min="0.5"
              max="10"
              step="0.1"
              value={fmParams.harmonicity}
              onChange={(e) => actions.onSetFMParams(trackId, { ...fmParams, harmonicity: Number(e.target.value) })}
              disabled={readOnly}
              className="fm-slider"
            />
            <span className="fm-value">{fmParams.harmonicity.toFixed(1)}×</span>
          </label>
          <label className="fm-control">
            <span className="fm-label">Mod Index</span>
            <input
              type="range"
              min="0"
              max="20"
              step="0.5"
              value={fmParams.modulationIndex}
              onChange={(e) => actions.onSetFMParams(trackId, { ...fmParams, modulationIndex: Number(e.target.value) })}
              disabled={readOnly}
              className="fm-slider"
            />
            <span className="fm-value">{fmParams.modulationIndex.toFixed(1)}</span>
          </label>
        </div>
      )}
      <div className="dock-detail-row">
        <PatternToolsPanel
          hasSteps={hasSteps}
          stepCount={stepCount}
          activeStepCount={activeStepCount}
          swing={track.swing ?? 0}
          disabled={readOnly}
          {...pattern}
        />
      </div>
    </div>
  );
});
