/**
 * TrackNameEditor - Inline track name display and editor
 *
 * Extracted from TrackRow.tsx to reduce component complexity (NEW-002b).
 * Handles click-to-preview, double-click-to-rename interaction pattern.
 *
 * Features:
 * - Single click triggers preview callback (after 200ms delay)
 * - Double-click enters edit mode (cancels preview)
 * - Enter saves, Escape cancels
 * - Auto-focus and select-all on edit start
 * - A name wider than its box is marked `clipped` (the row fades it out) and
 *   its tooltip then starts with the full name
 */

import React, { useState, useRef, useEffect, useLayoutEffect, useCallback } from 'react';

export interface TrackNameEditorProps {
  /** Current track name */
  name: string;
  /** Original instrument name (for tooltip) */
  instrumentName: string;
  /** Sample ID for debug tooltip */
  sampleId: string;
  /** Whether rename functionality is enabled */
  canRename: boolean;
  /** Callback when name is saved */
  onSave: (name: string) => void;
  /** Callback for single-click preview (fires after 200ms delay) */
  onPreview: () => void;
  /** Optional override for single-click behavior (e.g., the landscape dock's Track pane) */
  onClickOverride?: () => void;
  /** Disclosure state when the name discloses something (the landscape dock) */
  disclosureExpanded?: boolean;
  /** ID of the element the name discloses */
  disclosureControls?: string;
  /**
   * A rename asked for from elsewhere (the dock's Rename): each new number
   * starts an inline edit, as a double-click does.
   */
  editRequest?: number;
}

/**
 * Inline track name with edit-on-double-click behavior.
 *
 * @example
 * ```tsx
 * <TrackNameEditor
 *   name={track.name}
 *   instrumentName={getInstrumentName(track.sampleId)}
 *   sampleId={track.sampleId}
 *   canRename={!!onSetName}
 *   onSave={handleNameSave}
 *   onPreview={handlePreview}
 * />
 * ```
 */
export function TrackNameEditor({
  name,
  instrumentName,
  sampleId,
  canRename,
  onSave,
  onPreview,
  onClickOverride,
  disclosureExpanded,
  disclosureControls,
  editRequest,
}: TrackNameEditorProps) {
  const [isEditing, setIsEditing] = useState(false);
  const [editingValue, setEditingValue] = useState('');
  const handledEditRequestRef = useRef(editRequest);
  useEffect(() => {
    if (editRequest === undefined || editRequest === handledEditRequestRef.current) return;
    handledEditRequestRef.current = editRequest;
    if (!canRename) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Intentional: a rename asked for from the dock starts the same inline edit a double-click does
    setEditingValue(name);
    setIsEditing(true);
  }, [editRequest, canRename, name]);
  const clickTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const displayRef = useRef<HTMLSpanElement>(null);
  // Clipping is measured, not guessed from the name's length: the text is
  // wider than its box. Re-measured when the name changes, when the box is
  // resized (desktop and landscape give it different widths) and once the
  // fonts have loaded.
  const [isClipped, setIsClipped] = useState(false);
  useLayoutEffect(() => {
    const element = displayRef.current;
    if (!element) return;
    const measure = () => setIsClipped(element.scrollWidth > element.clientWidth + 0.5);
    measure();
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(measure) : null;
    observer?.observe(element);
    let cancelled = false;
    void document.fonts?.ready.then(() => { if (!cancelled) measure(); });
    return () => {
      cancelled = true;
      observer?.disconnect();
    };
  }, [name, isEditing]);

  // Focus and select all when entering edit mode
  useEffect(() => {
    if (isEditing && inputRef.current) {
      inputRef.current.focus();
      inputRef.current.select();
    }
  }, [isEditing]);

  // Cleanup timer on unmount
  useEffect(() => {
    return () => {
      if (clickTimerRef.current) {
        clearTimeout(clickTimerRef.current);
      }
    };
  }, []);

  // Handle single click - preview after delay (or override in landscape mode)
  const handleClick = useCallback(() => {
    // Clear any pending timer
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }

    const action = onClickOverride ?? onPreview;

    // 200ms delay to distinguish from double-click
    clickTimerRef.current = setTimeout(() => {
      clickTimerRef.current = null;
      action();
    }, 200);
  }, [onPreview, onClickOverride]);

  const handleDisplayKeyDown = useCallback((event: React.KeyboardEvent) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      (onClickOverride ?? onPreview)();
    }
  }, [onClickOverride, onPreview]);

  // Handle double-click - enter edit mode
  const handleDoubleClick = useCallback(() => {
    // Cancel preview timer
    if (clickTimerRef.current) {
      clearTimeout(clickTimerRef.current);
      clickTimerRef.current = null;
    }

    if (!canRename) return;

    // Start editing
    setEditingValue(name);
    setIsEditing(true);
  }, [canRename, name]);

  // Save the new name
  const handleSave = useCallback(() => {
    const trimmed = editingValue.trim();
    if (trimmed) {
      onSave(trimmed);
    }
    setIsEditing(false);
    setEditingValue('');
  }, [editingValue, onSave]);

  // Handle keyboard events
  const handleKeyDown = useCallback((e: React.KeyboardEvent) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSave();
    } else if (e.key === 'Escape') {
      setIsEditing(false);
      setEditingValue('');
    }
  }, [handleSave]);

  // Build tooltip
  const tooltip = (() => {
    const isRenamed = name !== instrumentName;
    const debugInfo = `ID: ${sampleId}`;
    const details = isRenamed
      ? `Instrument: ${instrumentName}\n${debugInfo}\nDouble-click to rename`
      : `${debugInfo}\nDouble-click to rename`;
    // A clipped name cannot be read in the row, so its tooltip leads with it.
    return isClipped ? `${name}\n${details}` : details;
  })();

  if (isEditing) {
    return (
      <input
        ref={inputRef}
        type="text"
        className="track-name-input"
        value={editingValue}
        onChange={(e) => setEditingValue(e.target.value)}
        onBlur={handleSave}
        onKeyDown={handleKeyDown}
        maxLength={32}
      />
    );
  }

  return (
    <span
      ref={displayRef}
      className={isClipped ? 'track-name clipped' : 'track-name'}
      title={tooltip}
      onClick={handleClick}
      onDoubleClick={canRename ? handleDoubleClick : undefined}
      onKeyDown={handleDisplayKeyDown}
      role="button"
      tabIndex={0}
      aria-expanded={disclosureExpanded}
      aria-controls={disclosureControls}
    >
      {name}
    </span>
  );
}
