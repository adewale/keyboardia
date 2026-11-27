import { memo, useCallback } from 'react';
import type { ParameterLock } from '../types';
import { pitchBadgeText, type StepMark } from './step-marks';
import { CELL_GAP, STEP_GEOMETRY } from './step-geometry';
import { useLongPress } from '../hooks/useLongPress';
import './StepCell.css';

interface StepCellProps {
  active: boolean;
  playing: boolean;
  stepIndex: number;
  parameterLock: ParameterLock | null;
  swing: number;
  selected: boolean;
  isAnchor?: boolean; // Phase 31F: True if this step is the selection anchor
  hasSelection?: boolean; // Phase 31F: True if any selection exists (for Shift+click behavior)
  disabled?: boolean; // Published/read-only sessions stay out of keyboard editing
  dimmed?: boolean; // True if step is beyond track's stepCount
  isPageEnd?: boolean; // True if this is the last step of a 16-step page
  flashColor?: string | null; // Phase 11: Remote change attribution color
  rangeWarning?: 'out-of-range' | 'suboptimal-range' | null; // Phase 31H: Range warning for pitch
  /**
   * The lock marks this cell draws (step-marks.ts): its level, pitch badge,
   * tie and envelope fold, or the kept lock of a step that is off.
   */
  mark: StepMark;
  onClick: () => void;
  onSelect: () => void;
  // Phase 31F: Multi-select support
  onSelectToggle?: () => void; // Ctrl+Click: Toggle selection
  onSelectExtend?: () => void; // Shift+Click when selection exists: Extend selection
  // Phase 31F: Drag-to-paint support
  onPaintStart?: () => void; // Called on pointer down to start painting
  onPaintEnter?: () => void; // Called on pointer enter during painting
}

export const StepCell = memo(function StepCell({ active, playing, stepIndex, parameterLock, swing, selected, isAnchor, hasSelection, disabled = false, dimmed, isPageEnd, flashColor, rangeWarning, mark, onClick, onSelect, onSelectToggle, onSelectExtend, onPaintStart, onPaintEnter }: StepCellProps) {
  // Highlight every 4th step (beat boundaries)
  const isBeatStart = stepIndex % 4 === 0;
  const isSwungStep = stepIndex % 2 === 1; // Odd steps get swung
  const hasLock = parameterLock !== null;
  // Build tooltip text for hover discovery
  const buildTooltip = (): string | undefined => {
    if (!active) return undefined;

    const pitch = parameterLock?.pitch ?? 0;
    const volume = parameterLock?.volume ?? 1;
    const volumePercent = Math.round(volume * 100);

    const pitchStr = pitch === 0 ? '0' : (pitch > 0 ? `+${pitch}` : `${pitch}`);
    const tieStr = parameterLock?.tie ? ' • Tied' : '';
    return `Step ${stepIndex + 1}\nPitch: ${pitchStr} • Vol: ${volumePercent}%${tieStr}\n[Hold or Shift+Click to edit]`;
  };

  // Visual swing offset (translate right for swung steps)
  const swingOffset = isSwungStep && swing > 0 ? (swing / 100) * 8 : 0;

  // A tied cell bridges the gutter to the cell before it: the 3px gap, the
  // 8px page gap when this cell starts a page, and whatever swing has put
  // between the two (a swung cell sits further right than its neighbour).
  const previousSwingOffset = !isSwungStep && swing > 0 && stepIndex > 0 ? (swing / 100) * 8 : 0;
  const startsPage = stepIndex > 0 && stepIndex % STEP_GEOMETRY.stepsPerPage === 0;
  const tieGap = Math.max(0, CELL_GAP + (startsPage ? STEP_GEOMETRY.pageGap : 0) + swingOffset - previousSwingOffset);

  // Long press handler for mobile P-Lock editing
  // Also handles Shift+Click for desktop backward compatibility
  const handleLongPress = useCallback(() => {
    if (active) {
      onSelect();
    }
  }, [active, onSelect]);

  // Phase 31F: Drag-to-paint uses pointer events
  // We need to compose our paint handlers with useLongPress handlers
  // - Shift+Click: Opens p-lock menu (handled by useLongPress)
  // - Regular click: Starts painting (our handler)
  // - Long press: Opens p-lock menu (useLongPress timer)
  const longPressHandlers = useLongPress({
    onLongPress: handleLongPress,
    onClick: () => {}, // No-op - paint toggle happens on pointer down
    delay: 400,
  });

  // Phase 31F: Handle pointer down - compose with useLongPress
  // NOTE: Do NOT use setPointerCapture here - it prevents pointerenter on siblings
  // See bug pattern: pointer-capture-multi-element in src/utils/bug-patterns.ts
  const handlePointerDown = useCallback((e: React.PointerEvent) => {
    // Don't start paint on right-click (used for p-lock menu)
    if (e.button !== 0) return;

    // Phase 31F: Ctrl/Cmd+Click toggles selection (doesn't paint)
    if (e.ctrlKey || (e.metaKey && !e.shiftKey)) {
      e.preventDefault();
      onSelectToggle?.();
      return;
    }

    // Phase 31F: Shift+Click behavior depends on whether selection exists
    // - With selection: Extend selection from anchor
    // - Without selection: Opens p-lock menu (backward compatible)
    if (e.shiftKey) {
      if (hasSelection && onSelectExtend) {
        e.preventDefault();
        onSelectExtend();
        return;
      }
      // No selection - fall through to p-lock menu behavior
      longPressHandlers.onPointerDown(e);
      return;
    }

    // Start useLongPress timer (for long press detection)
    longPressHandlers.onPointerDown(e);

    // Start painting (toggle this step and set paint mode)
    onPaintStart?.();
  }, [longPressHandlers, onPaintStart, onSelectToggle, onSelectExtend, hasSelection]);

  // Phase 31F: Handle pointer enter during drag-to-paint
  const handlePointerEnter = useCallback(() => {
    onPaintEnter?.();
  }, [onPaintEnter]);

  // Phase 31F: Handle pointer up - delegate to useLongPress for cleanup
  const handlePointerUp = useCallback((e: React.PointerEvent) => {
    longPressHandlers.onPointerUp(e);
  }, [longPressHandlers]);

  // Phase 31F: Handle pointer leave - delegate to useLongPress
  const handlePointerLeave = useCallback((e: React.PointerEvent) => {
    longPressHandlers.onPointerLeave(e);
  }, [longPressHandlers]);

  // Phase 31F: Handle pointer cancel - delegate to useLongPress
  const handlePointerCancel = useCallback((e: React.PointerEvent) => {
    longPressHandlers.onPointerCancel(e);
  }, [longPressHandlers]);

  // Pointer interactions toggle on pointerdown to support drag-to-paint. Native
  // keyboard activation dispatches a click with detail=0, so handle only that
  // click here and avoid double-toggling mouse/touch interactions.
  const handleNativeClick = useCallback((event: React.MouseEvent<HTMLButtonElement>) => {
    if (event.detail === 0) onClick();
  }, [onClick]);

  const classNames = [
    'step-cell',
    active && 'active',
    playing && 'playing',
    isBeatStart && 'beat-start',
    hasLock && 'has-lock',
    mark.keptLock && 'kept-lock',
    mark.tieFromPrevious && 'tie',
    mark.tieToNext && 'tie-next',
    selected && 'selected',
    isAnchor && 'anchor', // Phase 31F: Selection anchor indicator
    dimmed && 'dimmed',
    isPageEnd && 'page-end',
    flashColor && 'remote-flash',
    rangeWarning, // Phase 31H: Range warning ('out-of-range' or 'suboptimal-range')
  ].filter(Boolean).join(' ');

  // Combine styles: swing offset, the level an active cell draws, the tie
  // bridge's width and the optional flash color
  const style: React.CSSProperties = {
    transform: `translateX(${swingOffset}px)`,
    ...(mark.level !== null ? { '--note-velocity': mark.level } as React.CSSProperties : {}),
    ...(mark.tieFromPrevious ? { '--tie-gap': `${tieGap}px` } as React.CSSProperties : {}),
    ...(flashColor ? { '--flash-color': flashColor } as React.CSSProperties : {}),
  };

  return (
    <button
      className={classNames}
      data-step-index={stepIndex}
      disabled={disabled}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerEnter={handlePointerEnter}
      onPointerLeave={handlePointerLeave}
      onPointerCancel={handlePointerCancel}
      onClick={handleNativeClick}
      style={style}
      title={buildTooltip()}
      aria-label={`Step ${stepIndex + 1}, ${active ? 'active' : 'inactive'}${hasLock ? ', has parameter lock' : ''}`}
    >
      {playing && <div className="playing-indicator" data-testid="playing-indicator" />}

      {/* Tie: the bridge that fuses this cell with the one before it */}
      {mark.tieFromPrevious && <span className="step-tie-bridge" data-testid="step-tie-bridge" aria-hidden="true" />}

      {/* Pitch lock: arrow and semitones, on a note's first cell only */}
      {mark.pitch !== null && (
        <span className="step-pitch-badge" data-testid="step-pitch-badge" aria-hidden="true">
          {pitchBadgeText(mark.pitch)}
        </span>
      )}

      {/* Envelope-only lock: a corner fold */}
      {mark.envelopeOnly && <span className="step-envelope-fold" data-testid="step-envelope-fold" aria-hidden="true" />}
    </button>
  );
});
