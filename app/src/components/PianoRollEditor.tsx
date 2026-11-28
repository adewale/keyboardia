/**
 * Piano roll dock: the Notes pane's roll.
 *
 * Draws one track as note bars (ties merged, velocity as brightness) on a
 * C2..C6 pitch grid that sits on the rows' step geometry (39px pitch, 8px
 * page gap after every 16 steps; step-geometry.ts), with a proportioned
 * keyboard and a best-range rail in the left column, ghost notes from other
 * melodic tracks, and a single hit layer that turns pointer coordinates into
 * {step, midi} for placing, painting, re-pitching, resizing and removing.
 *
 * Every edit is an existing mutation: toggle step and set parameter lock.
 *
 * @see specs/PIANO-ROLL-DOCK.md (Visual Representation, Interaction Design)
 * @see specs/mocks/piano-roll-dock.html (renderDock, drawNotes, drawGhosts, bindHit)
 */
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent as ReactKeyboardEvent, PointerEvent as ReactPointerEvent } from 'react';
import { createPortal } from 'react-dom';
import type { Track, ParameterLock, ScaleState, LoopRegion } from '../types';
import { HIDE_PLAYHEAD_ON_SILENT_TRACKS } from '../types';
import { previewInstrument, signalMusicIntent } from '../audio/audioTriggers';
import { getInstrumentRange } from '../audio/instrument-ranges';
import {
  MIDI_MAX,
  MIDI_MIN,
  ROW_COUNT,
  barAt,
  computeBars,
  ghostBars,
  isBlackKey,
  keyGeometry,
  noteName,
  BASE_MIDI,
  pitchLockFor,
  isWritable,
  writableRange,
  rowClasses,
  snapToScale,
  isPitchInScale,
  trackLength,
  noteLevel,
  type NoteBar,
} from './piano-roll-bars';
import {
  STEP_GEOMETRY,
  cellWidth,
  gridWidth as stepsWidth,
  spanWidth,
  stepToX,
  xToStep,
} from './step-geometry';
import {
  barHeight,
  buildRows,
  DEFAULT_ROW_HEIGHT,
  fitRowHeight,
  frameRows,
  ghostHeight,
  MAX_ROW_HEIGHT,
  MIN_ROW_HEIGHT,
  nearestRowIndex,
  openingRowHeight,
  OVERVIEW_BELOW,
  zoomStop,
  type RollFold,
} from './piano-roll-view';
import { Add, Minus } from '../icons';
import './PianoRollEditor.css';

export interface PianoRollEditorProps {
  track: Track;                       // the docked track
  ghostTracks?: Array<{ track: Track; color: string; visible: boolean }>; // other melodic tracks
  currentStep: number;                // -1 when stopped
  anySoloed: boolean;
  scale?: ScaleState;
  loopRegion?: LoopRegion | null;
  detent?: 'compact' | 'tall';        // grid viewport height 252px / 432px
  readOnly?: boolean;
  selectedStep?: number | null;       // highlights that step's column
  onToggleStep?: (step: number) => void;
  onSetParameterLock: (step: number, lock: ParameterLock | null) => void;
  onSelectStep?: (step: number) => void;   // Shift+click or long-press on a bar/cell
  /** The opening view asks for the tall detent when the part does not fit the compact one. */
  onRaiseDetent?: () => void;
  /**
   * Where the View controls (Fit comparison, zoom, Fold) render: the dock
   * toolbar's slot. Null while that slot is not mounted; left out, they
   * render at the top of the roll.
   */
  viewToolsSlot?: HTMLElement | null;
  /** The Notes status sentence: what the roll is showing, for the dock's status strip. */
  onStatus?: (status: string) => void;
  /**
   * Open in Pan rather than Draw. The landscape editor does: a finger on its
   * grid scrolls until Pan is switched off.
   */
  startInPan?: boolean;
}

/** Audition length for keys and edits, in seconds. */
const AUDITION_SECONDS = 0.18;
/** A pointer this close to a bar's right edge resizes instead of moving. */
const RESIZE_ZONE_PX = 9;
/** Touch hold that discloses the Step pane, matching useLongPress. */
const LONG_PRESS_MS = 400;
/** How long a clicked key shows as pressed. */
const KEY_PRESS_MS = 160;
/** Space kept between a revealed cursor and the edge of the visible grid. */
const CURSOR_REVEAL_GAP_PX = 8;
/** A resized body is measured once it has stopped changing for this long. */
const BODY_SETTLE_MS = 160;

/** The grid viewport's two heights (PianoRollEditor.css, --dock-grid-h). */
const COMPACT_BODY_PX = 252;
const TALL_BODY_PX = 432;

/** The roll's 36px cells sit on the desktop rows' geometry. */
const GEOMETRY = STEP_GEOMETRY;
const CELL_W = cellWidth(GEOMETRY);
/** Left edge of a step's column in the grid, in px. */
const xOf = (step: number): number => stepToX(step, GEOMETRY);

type LineWeight = 'bar' | 'beat' | 'step';

/**
 * The grid's vertical lines, one at each cell's left edge, and a band over
 * each page gap. Explicit elements rather than a repeating gradient, because
 * the page gap makes the step pitch non-uniform.
 */
function columnLines(length: number) {
  const lines: Array<{ step: number; left: number; weight: LineWeight }> = [];
  const pageGaps: Array<{ step: number; left: number }> = [];
  for (let step = 0; step < length; step++) {
    const left = xOf(step);
    const weight: LineWeight = step % GEOMETRY.stepsPerPage === 0 ? 'bar' : step % 4 === 0 ? 'beat' : 'step';
    lines.push({ step, left, weight });
    if (step > 0 && step % GEOMETRY.stepsPerPage === 0) {
      // The page gap sits just before the boundary's bar line.
      pageGaps.push({ step, left: left - GEOMETRY.pageGap });
    }
  }
  return { lines, pageGaps };
}

const ALL_MIDI: number[] = Array.from({ length: ROW_COUNT }, (_, i) => MIDI_MAX - i);
// White keys first so black keys, drawn later, sit above them.
const KEY_ORDER: number[] = [...ALL_MIDI].sort(
  (a, b) => Number(isBlackKey(a)) - Number(isBlackKey(b)),
);

const FOLD_LABEL: Record<Exclude<RollFold, 'none'>, string> = { scale: 'Scale', used: 'Used' };

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Copy of `lock` with its pitch set; 0 is stored as no pitch, as the previous roll did. */
function withPitch(lock: ParameterLock | null | undefined, pitch: number): ParameterLock | null {
  const next: ParameterLock = { ...(lock ?? {}) };
  if (pitch === 0) delete next.pitch;
  else next.pitch = pitch;
  return Object.keys(next).length > 0 ? next : null;
}

interface HoverState {
  step: number;
  midi: number;
  nearEdge: boolean;
}

/** The nearest ancestor that scrolls sideways: `.tracks` on desktop, the editor body in landscape. */
function horizontalScroller(element: HTMLElement | null): HTMLElement | null {
  for (let node = element?.parentElement ?? null; node; node = node.parentElement) {
    const overflowX = getComputedStyle(node).overflowX;
    if ((overflowX === 'auto' || overflowX === 'scroll') && node.scrollWidth > node.clientWidth) return node;
  }
  return null;
}

type DragState =
  | { kind: 'paint'; pointerId: number; lastStep: number; midi: number; placed: Map<number, number> }
  | { kind: 'move'; pointerId: number; bar: NoteBar; midi: number; moved: boolean; locks: (ParameterLock | null)[] }
  | { kind: 'resize'; pointerId: number; bar: NoteBar; len: number; changed: boolean; on: Map<number, boolean> };

type DragKind = DragState['kind'];

export const PianoRollEditor = memo(function PianoRollEditor({
  track,
  ghostTracks,
  currentStep,
  anySoloed,
  scale,
  loopRegion,
  detent = 'compact',
  readOnly = false,
  selectedStep,
  onToggleStep,
  onSetParameterLock,
  onSelectStep,
  onRaiseDetent,
  viewToolsSlot,
  onStatus,
  startInPan = false,
}: PianoRollEditorProps) {
  const length = trackLength(track);
  const gridWidth = stepsWidth(length, GEOMETRY);
  const columns = useMemo(() => columnLines(length), [length]);

  const scrollRef = useRef<HTMLDivElement>(null);
  const railRef = useRef<HTMLDivElement>(null);
  const keycolRef = useRef<HTMLDivElement>(null);
  const leftRef = useRef<HTMLDivElement>(null);
  const dragRef = useRef<DragState | null>(null);
  const longPressRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const keyPressTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const [hover, setHover] = useState<HoverState | null>(null);
  const [pressedKey, setPressedKey] = useState<number | null>(null);
  const [dragging, setDragging] = useState<{ kind: DragKind; start: number } | null>(null);
  // The volume a newly placed note takes (0..1). Local to the dock, like zoom.
  const [insertVolume, setInsertVolume] = useState(1);
  // Pan: a drag on the grid scrolls it and edits nothing. Off is Draw.
  const [pan, setPan] = useState(startInPan);
  const panRef = useRef<{ pointerId: number; x: number; y: number; top: number; left: number; across: HTMLElement | null } | null>(null);
  // The keyboard cursor: one logical step and pitch, moved with the arrows.
  const [cursor, setCursor] = useState<{ step: number; midi: number } | null>(null);
  const [gridFocused, setGridFocused] = useState(false);
  const cursorRef = useRef<HTMLDivElement>(null);
  // A sentence that stands in for the view status until the view changes.
  const [notice, setNotice] = useState<{ text: string; view: string } | null>(null);

  const bars = useMemo(() => computeBars(track, length), [track, length]);
  const range = useMemo(() => getInstrumentRange(track.sampleId), [track.sampleId]);

  // The rows this track can be written to at its transpose. The others stay
  // in the grid, visible and scrollable, but take no placement.
  const writable = useMemo(() => writableRange(track), [track]);
  const canWrite = (midi: number) => midi >= writable.lo && midi <= writable.hi;

  const rowClassList = useMemo(
    () => new Map(ALL_MIDI.map(midi => [midi, [
      ...rowClasses(midi, track.sampleId, scale),
      ...(isWritable(track, midi) ? [] : ['unwritable']),
    ].join(' ')])),
    [track, scale],
  );

  // Playhead visibility follows the previous roll: hidden on silent tracks.
  const isAudible = anySoloed ? track.soloed : !track.muted;
  const playingStep = currentStep >= 0 ? currentStep % length : -1;
  const showPlayhead = playingStep >= 0 && (!HIDE_PLAYHEAD_ON_SILENT_TRACKS || isAudible);

  const ghosts = useMemo(() => (ghostTracks ?? [])
    .filter(g => g.visible && g.track.id !== track.id)
    .map(g => ({ id: g.track.id, name: g.track.name, color: g.color, bars: ghostBars(g.track, length) })),
  [ghostTracks, track.id, length]);

  // ---------------------------------------------------------------------------
  // Vertical scroll: keys and rail follow the grid; centre on the notes.
  // ---------------------------------------------------------------------------

  const syncKeyboard = useCallback(() => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    const transform = `translateY(${-scroller.scrollTop}px)`;
    if (railRef.current) railRef.current.style.transform = transform;
    if (keycolRef.current) keycolRef.current.style.transform = transform;
  }, []);

  // ---------------------------------------------------------------------------
  // The view: which rows show, and how tall they are
  // ---------------------------------------------------------------------------

  // One row height drives keys, grid, bars, ghosts and hit testing.
  const [rowH, setRowH] = useState(DEFAULT_ROW_HEIGHT);
  // The person's Fold choice. Null follows the default: Scale while the scale
  // lock is on, chromatic otherwise.
  const [foldChoice, setFoldChoice] = useState<RollFold | null>(null);
  const fold: RollFold = foldChoice ?? (scale?.locked ? 'scale' : 'none');
  // Rows a fold showed that an edit has since emptied stay until the next
  // opening view, Fit or fold change, so the grid does not jump under the
  // pointer.
  // They belong to the fold that showed them: another fold starts clean.
  const [kept, setKept] = useState<{ fold: RollFold; rows: readonly number[] }>({ fold: 'none', rows: [] });
  // The opening view could not show the whole part at the default height:
  // the status says the rest is a scroll, or a Fit comparison, away.
  const [openClipped, setOpenClipped] = useState(false);

  const contentMidis = useMemo(() => {
    const midis = new Set<number>(bars.map(bar => bar.midi));
    for (const ghost of ghosts) for (const bar of ghost.bars) midis.add(bar.midi);
    return midis;
  }, [bars, ghosts]);

  const { rows, folded } = useMemo(() => {
    const built = buildRows(fold, scale, contentMidis, kept.fold === fold ? kept.rows : []);
    // A fold with nothing to show (Used on an empty part) falls back to the
    // chromatic rows rather than an empty grid.
    return built.length > 0 && fold !== 'none'
      ? { rows: built, folded: true }
      : { rows: ALL_MIDI as readonly number[], folded: false };
  }, [fold, scale, contentMidis, kept]);

  useEffect(() => {
    if (!folded) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Intentional: remember the rows this fold has shown, so one an edit empties stays put
    setKept(previous => (
      previous.fold === fold && previous.rows.length === rows.length
        && previous.rows.every((midi, index) => midi === rows[index])
        ? previous
        : { fold, rows }
    ));
  }, [folded, fold, rows]);

  const rowIndex = useMemo(() => new Map(rows.map((midi, index) => [midi, index])), [rows]);
  /** The shown row of `midi`, or the nearest one when a fold does not show it. */
  const indexOfMidi = useCallback(
    (midi: number) => rowIndex.get(midi) ?? nearestRowIndex(rows, midi),
    [rowIndex, rows],
  );
  const yOf = (midi: number) => indexOfMidi(midi) * rowH;
  const gridHeight = rows.length * rowH;
  const barH = barHeight(rowH);
  const barInset = (rowH - barH) / 2;
  const ghostH = ghostHeight(rowH);
  const ghostInset = (rowH - ghostH) / 2;

  // A view change sets the row height and then the scroll; the scroll waits
  // for the render that applies the height.
  const pendingScrollRef = useRef<{ top: number; smooth: boolean } | null>(null);
  const [scrollSeq, setScrollSeq] = useState(0);
  const scrollTo = useCallback((top: number, smooth: boolean) => {
    pendingScrollRef.current = { top: Math.max(0, Math.round(top)), smooth };
    setScrollSeq(seq => seq + 1);
  }, []);

  useLayoutEffect(() => {
    const scroller = scrollRef.current;
    const pending = pendingScrollRef.current;
    if (!scroller || !pending) return;
    pendingScrollRef.current = null;
    if (pending.smooth && !prefersReducedMotion() && typeof scroller.scrollTo === 'function') {
      scroller.scrollTo({ top: pending.top, behavior: 'smooth' });
    } else {
      scroller.style.scrollBehavior = 'auto';
      scroller.scrollTop = pending.top;
      scroller.style.scrollBehavior = '';
    }
    syncKeyboard();
  }, [scrollSeq, syncKeyboard]);

  /**
   * Frame the notes. `open` is the opening view: the active track at the
   * default row height, never squeezed (a short fold gets taller rows), in
   * whole pixels; when the part does not fit the compact body the dock is
   * asked to open tall, and when even that is too small the notes are
   * centred and the rest is a scroll away. `fit` is Fit comparison: the
   * active track and the enabled ghosts at the largest height that shows them
   * all, fractional, revealed from the upper edge.
   */
  const framedRef = useRef<{ body: number; raising: boolean } | null>(null);
  const frameView = useCallback((kind: 'open' | 'fit', nextFold: RollFold, smooth: boolean) => {
    const scroller = scrollRef.current;
    if (!scroller) return;
    framedRef.current = { body: scroller.clientHeight, raising: false };
    const built = buildRows(nextFold, scale, contentMidis);
    const isFolded = built.length > 0 && nextFold !== 'none';
    const fresh = isFolded ? built : ALL_MIDI;
    setKept({ fold: nextFold, rows: [] });

    const framed = kind === 'open' ? bars.map(bar => bar.midi) : [...contentMidis];
    if (framed.length === 0) {
      // Nothing to frame: the default height, centred on C4.
      setRowH(DEFAULT_ROW_HEIGHT);
      setOpenClipped(false);
      const centre = (nearestRowIndex(fresh, BASE_MIDI) + 0.5) * DEFAULT_ROW_HEIGHT;
      scrollTo(centre - scroller.clientHeight / 2, smooth);
      return;
    }
    const frame = frameRows(fresh, Math.min(...framed), Math.max(...framed), isFolded);
    let body = scroller.clientHeight;
    let height: number;
    if (kind === 'open') {
      if (detent === 'compact' && onRaiseDetent && frame.budget * DEFAULT_ROW_HEIGHT > COMPACT_BODY_PX) {
        onRaiseDetent();
        // The body grows over 200ms after a raise: frame for where it will be.
        body = TALL_BODY_PX;
        framedRef.current = { body, raising: true };
      }
      height = openingRowHeight(isFolded, frame.budget, body);
    } else {
      height = fitRowHeight(frame.budget, body);
    }
    setRowH(height);
    setOpenClipped(kind === 'open' && body > 0 && frame.budget * height > body);
    const shown = (frame.last - frame.first + 1) * height;
    scrollTo(kind === 'fit' ? frame.first * height : frame.first * height - (body - shown) / 2, smooth);
  }, [scale, contentMidis, bars, detent, onRaiseDetent, scrollTo]);

  // The opening view runs on first display, on a track switch, and when the
  // fold changes (by the person, or because the scale lock changed the default).
  const openedRef = useRef<{ trackId: string; fold: RollFold } | null>(null);
  useLayoutEffect(() => {
    const opened = openedRef.current;
    if (opened && opened.trackId === track.id && opened.fold === fold) return;
    openedRef.current = { trackId: track.id, fold };
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Intentional: the opening view measures the mounted body before it sets the row height and scroll
    frameView('open', fold, opened !== null && opened.trackId !== track.id);
  }, [track.id, fold, frameView]);

  // Fit comparison also runs when a ghost is shown or hidden, and when the
  // body changes height (Tall/Compact, a viewport resize). The body animates,
  // so it is measured once it has settled, never assumed. A body that settles
  // short of the tall height an opening view asked for gets the opening view
  // again, at its real height.
  const ghostKey = ghosts.map(ghost => ghost.id).join(' ');
  const ghostKeyRef = useRef({ trackId: track.id, key: ghostKey });
  useEffect(() => {
    const previous = ghostKeyRef.current;
    ghostKeyRef.current = { trackId: track.id, key: ghostKey };
    // A track switch changes the ghost set too; that is the opening view's.
    if (previous.trackId !== track.id || previous.key === ghostKey) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- Intentional: a ghost toggle reframes the comparison, which sets the row height
    frameView('fit', fold, false);
  }, [track.id, ghostKey, fold, frameView]);

  const refitRef = useRef<() => void>(() => {});
  useEffect(() => {
    refitRef.current = () => {
      const scroller = scrollRef.current;
      const framed = framedRef.current;
      if (!scroller || !framed || scroller.clientHeight === 0) return;
      if (Math.abs(scroller.clientHeight - framed.body) < 1) {
        // The body reached the height the view was framed for. A raise the
        // opening view asked for is over: the next change is the person's.
        framed.raising = false;
        return;
      }
      frameView(framed.raising ? 'open' : 'fit', fold, false);
    };
  }, [frameView, fold]);
  useEffect(() => {
    const scroller = scrollRef.current;
    if (!scroller || typeof ResizeObserver === 'undefined') return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    const observer = new ResizeObserver(() => {
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => refitRef.current(), BODY_SETTLE_MS);
    });
    observer.observe(scroller);
    return () => {
      if (timer) clearTimeout(timer);
      observer.disconnect();
    };
  }, []);

  const chooseFold = (choice: Exclude<RollFold, 'none'>) => {
    // Pressing the fold that is on unfolds.
    setFoldChoice(fold === choice ? 'none' : choice);
  };

  /** Manual zoom: step to the next stop, keeping the row at the body's centre. */
  const zoomBy = (direction: 1 | -1) => {
    const scroller = scrollRef.current;
    const next = zoomStop(rowH, direction);
    if (!scroller || next === rowH) return;
    const centreRow = (scroller.scrollTop + scroller.clientHeight / 2) / rowH;
    setRowH(next);
    setOpenClipped(false);
    scrollTo(centreRow * next - scroller.clientHeight / 2, false);
  };

  const hasUsedContent = contentMidis.size > 0;

  // What the roll is showing, for the dock's status strip.
  const statusText = `Showing ${track.name} at ${Number.isInteger(rowH) ? rowH : rowH.toFixed(1)}px per row`
    + (folded ? `, folded to ${fold === 'scale' ? 'the scale' : 'the pitches in use'} (${rows.length} rows)` : '')
    + (openClipped ? '; scroll for the rest of its range, or Fit comparison for all of it.' : '.');
  const shownStatus = notice && notice.view === statusText ? notice.text : statusText;
  useEffect(() => {
    onStatus?.(shownStatus);
  }, [onStatus, shownStatus]);
  const say = (text: string) => setNotice({ text, view: statusText });

  // Touch: the hit layer takes every gesture on the grid (touch-action: none)
  // for placing and dragging notes, so the grid cannot be swiped to another
  // octave. A vertical swipe on the keyboard column scrolls it instead; on a
  // phone in landscape there is no other way to reach the rows out of view.
  const keySwipeRef = useRef<{ pointerId: number; startY: number; startTop: number } | null>(null);

  const handleKeysPointerDown = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const scroller = scrollRef.current;
    if (e.pointerType !== 'touch' || !scroller) return;
    keySwipeRef.current = { pointerId: e.pointerId, startY: e.clientY, startTop: scroller.scrollTop };
    // Follow the finger, not the smooth-scroll animation.
    scroller.style.scrollBehavior = 'auto';
  }, []);

  const handleKeysPointerMove = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    const swipe = keySwipeRef.current;
    const scroller = scrollRef.current;
    if (!swipe || swipe.pointerId !== e.pointerId || !scroller) return;
    scroller.scrollTop = swipe.startTop - (e.clientY - swipe.startY);
  }, []);

  const handleKeysPointerEnd = useCallback((e: ReactPointerEvent<HTMLDivElement>) => {
    if (keySwipeRef.current?.pointerId !== e.pointerId) return;
    keySwipeRef.current = null;
    if (scrollRef.current) scrollRef.current.style.scrollBehavior = '';
  }, []);

  useEffect(() => () => {
    if (longPressRef.current) clearTimeout(longPressRef.current);
    if (keyPressTimerRef.current) clearTimeout(keyPressTimerRef.current);
  }, []);

  // ---------------------------------------------------------------------------
  // Audio
  // ---------------------------------------------------------------------------

  const audition = useCallback((midi: number) => {
    void previewInstrument('preview_pitch', {
      sampleId: track.sampleId,
      previewId: `preview-${track.id}`,
      pitch: midi - 60,
      duration: AUDITION_SECONDS,
    });
  }, [track.sampleId, track.id]);

  const handleKeyDown = useCallback((midi: number) => {
    void signalMusicIntent('chromatic_click');
    audition(midi);
    setPressedKey(midi);
    if (keyPressTimerRef.current) clearTimeout(keyPressTimerRef.current);
    keyPressTimerRef.current = setTimeout(() => setPressedKey(null), KEY_PRESS_MS);
  }, [audition]);

  // ---------------------------------------------------------------------------
  // Hit layer
  // ---------------------------------------------------------------------------

  const pointerToCell = (e: ReactPointerEvent<HTMLDivElement>) => {
    const rect = e.currentTarget.getBoundingClientRect();
    const x = Math.min(Math.max(0, e.clientX - rect.left), gridWidth - 1);
    const y = Math.min(Math.max(0, e.clientY - rect.top), gridHeight - 1);
    const step = Math.min(length - 1, Math.max(0, xToStep(x, GEOMETRY)));
    // One hit layer: the pointer's row is one of the shown rows.
    const row = Math.min(rows.length - 1, Math.max(0, Math.floor(y / rowH)));
    return { x, step, midi: rows[row] };
  };

  const nearRightEdge = (x: number, bar: NoteBar) =>
    x > xOf(bar.start) + spanWidth(bar.start, bar.len, GEOMETRY) - RESIZE_ZONE_PX;

  const updateHover = (step: number, midi: number, x: number) => {
    const bar = barAt(bars, step, midi);
    const nearEdge = !!bar && nearRightEdge(x, bar);
    setHover(prev => (prev && prev.step === step && prev.midi === midi && prev.nearEdge === nearEdge)
      ? prev
      : { step, midi, nearEdge });
  };

  const cancelLongPress = () => {
    if (longPressRef.current) {
      clearTimeout(longPressRef.current);
      longPressRef.current = null;
    }
  };

  const endDrag = (target: HTMLElement, pointerId: number) => {
    dragRef.current = null;
    setDragging(null);
    cancelLongPress();
    try {
      if (target.hasPointerCapture?.(pointerId)) target.releasePointerCapture(pointerId);
    } catch {
      // Capture already gone.
    }
  };

  /** Turn a step on at `midi`, writing a fresh pitch lock (clears stale ties). */
  const placeStep = (step: number, midi: number, alreadyOn: boolean) => {
    const pitch = pitchLockFor(track, midi);
    if (!alreadyOn) onToggleStep?.(step);
    const lock: ParameterLock = {};
    if (pitch !== 0) lock.pitch = pitch;
    if (insertVolume < 1) lock.volume = insertVolume;
    const next = Object.keys(lock).length > 0 ? lock : null;
    if (next || track.parameterLocks[step] || alreadyOn) onSetParameterLock(step, next);
  };

  /** Erase a note outright: its steps go off and every lock on them clears. */
  const eraseBar = (bar: NoteBar) => {
    for (let s = bar.start; s < bar.start + bar.len; s++) {
      if (track.steps[s]) onToggleStep?.(s);
      if (track.parameterLocks[s]) onSetParameterLock(s, null);
    }
  };

  const removeBar = (bar: NoteBar) => {
    for (let s = bar.start; s < bar.start + bar.len; s++) {
      if (track.steps[s]) onToggleStep?.(s);
      // A tie on a silent step would silently join a future note to its neighbour.
      if (s > bar.start && track.parameterLocks[s]?.tie) onSetParameterLock(s, null);
    }
  };

  const handlePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (pan) {
      // Touch scrolls natively (touch-action: auto). A mouse or pen drags.
      const scroller = scrollRef.current;
      if (e.pointerType === 'touch' || e.button !== 0 || !scroller) return;
      const across = horizontalScroller(scroller);
      panRef.current = { pointerId: e.pointerId, x: e.clientX, y: e.clientY, top: scroller.scrollTop, left: across?.scrollLeft ?? 0, across };
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // The drag still works while the pointer stays inside the layer.
      }
      return;
    }
    if (readOnly || e.button !== 0) return;
    // One drag at a time: a second finger landing mid-drag must not replace
    // the drag the first finger owns.
    if (dragRef.current && dragRef.current.pointerId !== e.pointerId) return;
    const p = pointerToCell(e);
    const bar = barAt(bars, p.step, p.midi);

    if (e.shiftKey) {
      e.preventDefault();
      onSelectStep?.(bar ? bar.start : p.step);
      return;
    }
    if (!bar && !onToggleStep) return;
    // A row this track cannot reach takes no placement: nothing is written,
    // previewed or auditioned, and no drag starts.
    if (!bar && !canWrite(p.midi)) {
      updateHover(p.step, p.midi, p.x);
      return;
    }

    e.preventDefault();
    try {
      e.currentTarget.setPointerCapture(e.pointerId);
    } catch {
      // Not every environment supports capture; the drag still works inside the layer.
    }
    void signalMusicIntent('chromatic_click');

    if (bar) {
      const resizing = nearRightEdge(p.x, bar);
      if (resizing) {
        dragRef.current = { kind: 'resize', pointerId: e.pointerId, bar, len: bar.len, changed: false, on: new Map() };
      } else {
        const locks = Array.from({ length: bar.len }, (_, i) => track.parameterLocks[bar.start + i] ?? null);
        dragRef.current = { kind: 'move', pointerId: e.pointerId, bar, midi: bar.midi, moved: false, locks };
      }
      setDragging({ kind: resizing ? 'resize' : 'move', start: bar.start });
      if (e.pointerType === 'touch' && onSelectStep) {
        const target = e.currentTarget;
        const pointerId = e.pointerId;
        longPressRef.current = setTimeout(() => {
          longPressRef.current = null;
          endDrag(target, pointerId);
          onSelectStep(bar.start);
        }, LONG_PRESS_MS);
      }
    } else {
      const midi = snapToScale(p.midi, scale, writable.lo, writable.hi);
      placeStep(p.step, midi, !!track.steps[p.step]);
      audition(midi);
      dragRef.current = { kind: 'paint', pointerId: e.pointerId, lastStep: p.step, midi, placed: new Map([[p.step, midi]]) };
      setDragging({ kind: 'paint', start: p.step });
    }
    updateHover(p.step, p.midi, p.x);
  };

  const dragTo = (drag: DragState, step: number, rawMidi: number) => {
    // Paint and re-pitch stop at the edge of the rows this track can reach:
    // an unreachable row is ignored, so the note stays where it last was.
    if (drag.kind !== 'resize' && !canWrite(rawMidi)) return;
    if (drag.kind === 'paint') {
      const midi = snapToScale(rawMidi, scale, writable.lo, writable.hi);
      if (step === drag.lastStep && midi === drag.midi) return;
      const from = Math.min(drag.lastStep, step);
      const to = Math.max(drag.lastStep, step);
      for (let s = from; s <= to; s++) {
        const placedAt = drag.placed.get(s);
        if (placedAt !== undefined) {
          if (placedAt !== midi) {
            placeStep(s, midi, true);
            drag.placed.set(s, midi);
          }
        } else if (!track.steps[s]) {
          // Paint fills empty steps only; it never overwrites another note.
          placeStep(s, midi, false);
          drag.placed.set(s, midi);
        }
      }
      if (midi !== drag.midi) audition(midi);
      drag.lastStep = step;
      drag.midi = midi;
    } else if (drag.kind === 'move') {
      const midi = snapToScale(rawMidi, scale, writable.lo, writable.hi);
      if (midi === drag.midi) return;
      const pitch = pitchLockFor(track, midi);
      drag.locks.forEach((lock, i) => onSetParameterLock(drag.bar.start + i, withPitch(lock, pitch)));
      drag.midi = midi;
      drag.moved = true;
      cancelLongPress();
      audition(midi);
    } else {
      const { bar } = drag;
      const newLen = Math.min(length - bar.start, Math.max(1, step - bar.start + 1));
      if (newLen === drag.len) return;
      const isOn = (s: number) => drag.on.get(s) ?? !!track.steps[s];
      const pitch = pitchLockFor(track, bar.midi);
      const startLock = track.parameterLocks[bar.start];
      for (let s = bar.start + drag.len; s < bar.start + newLen; s++) {
        if (!isOn(s)) onToggleStep?.(s);
        drag.on.set(s, true);
        const tied: ParameterLock = { tie: true };
        if (pitch !== 0) tied.pitch = pitch;
        if (startLock?.volume !== undefined) tied.volume = startLock.volume;
        onSetParameterLock(s, tied);
      }
      for (let s = bar.start + newLen; s < bar.start + drag.len; s++) {
        if (isOn(s)) onToggleStep?.(s);
        drag.on.set(s, false);
        onSetParameterLock(s, null);
      }
      drag.len = newLen;
      drag.changed = true;
      cancelLongPress();
    }
  };

  const handlePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const panning = panRef.current;
    if (panning) {
      const scroller = scrollRef.current;
      if (panning.pointerId !== e.pointerId || !scroller) return;
      scroller.style.scrollBehavior = 'auto';
      scroller.scrollTop = panning.top - (e.clientY - panning.y);
      scroller.style.scrollBehavior = '';
      if (panning.across) panning.across.scrollLeft = panning.left - (e.clientX - panning.x);
      return;
    }
    if (pan) return;
    const drag = dragRef.current;
    // Another pointer moving during a drag neither edits nor moves the hover.
    if (drag && drag.pointerId !== e.pointerId) return;
    const p = pointerToCell(e);
    if (drag && !readOnly) {
      // A hold only counts while the finger stays on the bar it pressed.
      if (drag.kind !== 'paint' && (p.midi !== drag.bar.midi || p.step < drag.bar.start
        || p.step >= drag.bar.start + drag.bar.len)) {
        cancelLongPress();
      }
      dragTo(drag, p.step, p.midi);
    }
    updateHover(p.step, p.midi, p.x);
  };

  const endPan = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (panRef.current?.pointerId !== e.pointerId) return false;
    panRef.current = null;
    try {
      if (e.currentTarget.hasPointerCapture?.(e.pointerId)) e.currentTarget.releasePointerCapture(e.pointerId);
    } catch {
      // Capture already gone.
    }
    return true;
  };

  const handlePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (endPan(e)) return;
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    endDrag(e.currentTarget, e.pointerId);
    // A long press that fired has already ended the drag, so an untouched
    // bar here is a tap: remove it.
    if ((drag.kind === 'move' && !drag.moved) || (drag.kind === 'resize' && !drag.changed)) {
      removeBar(drag.bar);
    }
    const p = pointerToCell(e);
    updateHover(p.step, p.midi, p.x);
  };

  // A cancelled or uncaptured pointer ends the drag without committing a tap,
  // but only when it is the pointer that owns the drag: another finger's
  // cancel must leave the first finger's drag (and its capture) alone.
  const handlePointerCancel = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (endPan(e)) return;
    const drag = dragRef.current;
    if (drag && drag.pointerId !== e.pointerId) return;
    if (drag) endDrag(e.currentTarget, drag.pointerId);
    setHover(null);
  };

  const handleLostPointerCapture = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (endPan(e)) return;
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    endDrag(e.currentTarget, drag.pointerId);
  };

  const handlePointerLeave = () => {
    if (!dragRef.current) setHover(null);
  };

  const togglePan = () => {
    // Switching mode ends whatever the pointer was doing, without a tap.
    dragRef.current = null;
    panRef.current = null;
    setDragging(null);
    cancelLongPress();
    setHover(null);
    setPan(on => !on);
    say(pan ? 'Draw: click to place a note, drag to paint or change pitch.' : 'Pan: drag to scroll. Switch Pan off to draw.');
  };

  // ---------------------------------------------------------------------------
  // Keyboard cursor
  // ---------------------------------------------------------------------------

  // The cursor always sits on a shown row: when a fold hides its pitch it
  // snaps to the nearest one, so the marker and the announced pitch agree.
  const cursorStep = Math.min(length - 1, cursor?.step ?? (selectedStep != null && selectedStep >= 0 ? selectedStep : 0));
  const cursorRow = indexOfMidi(cursor?.midi ?? bars.find(bar => bar.start >= cursorStep)?.midi ?? bars[0]?.midi ?? BASE_MIDI);
  const cursorMidi = rows[cursorRow];

  const describeCursor = (step: number, midi: number): string => {
    const bar = barAt(bars, step, midi);
    const volume = Math.round(noteLevel(bar?.vel ?? track.parameterLocks[step]?.volume ?? 1) * 100);
    const inherits = bar && bar.start !== step ? ` · inherits step ${bar.start + 1}` : '';
    return `${track.name} · Step ${step + 1} · ${noteName(midi)} · ${bar ? 'active' : 'empty'} · volume ${volume}%${inherits}. `
      + 'Enter toggles; Shift+Enter edits the step; Space plays.';
  };

  const moveCursor = (step: number, row: number) => {
    const nextStep = Math.min(length - 1, Math.max(0, step));
    const nextMidi = rows[Math.min(rows.length - 1, Math.max(0, row))];
    setCursor({ step: nextStep, midi: nextMidi });
    say(describeCursor(nextStep, nextMidi));
  };

  // Reveal the cursor by the least scroll that shows it, without recentring.
  // The visible grid is measured, not left to scrollIntoView: it excludes the
  // sticky keyboard column, so Home shows step 1 beside the keys and not
  // behind them, and nothing but the roll's own two scrollers moves.
  useLayoutEffect(() => {
    const marker = cursorRef.current;
    const scroller = scrollRef.current;
    if (!gridFocused || !cursor || !marker || !scroller) return;
    const jump = (element: HTMLElement, axis: 'scrollTop' | 'scrollLeft', value: number) => {
      const previous = element.style.scrollBehavior;
      element.style.scrollBehavior = 'auto';
      element[axis] = Math.max(0, value);
      element.style.scrollBehavior = previous;
    };
    if (scroller.clientHeight > 0) {
      const top = cursorRow * rowH;
      if (top < scroller.scrollTop) jump(scroller, 'scrollTop', top);
      else if (top + rowH > scroller.scrollTop + scroller.clientHeight) jump(scroller, 'scrollTop', top + rowH - scroller.clientHeight);
      syncKeyboard();
    }
    const across = horizontalScroller(scroller);
    if (!across) return;
    const mark = marker.getBoundingClientRect();
    const box = across.getBoundingClientRect();
    const keys = leftRef.current?.getBoundingClientRect();
    const edge = box.left + across.clientLeft;
    const visibleLeft = Math.max(edge, keys?.right ?? edge) + CURSOR_REVEAL_GAP_PX;
    const visibleRight = edge + across.clientWidth - CURSOR_REVEAL_GAP_PX;
    if (mark.left < visibleLeft) jump(across, 'scrollLeft', across.scrollLeft - (visibleLeft - mark.left));
    else if (mark.right > visibleRight) jump(across, 'scrollLeft', across.scrollLeft + (mark.right - visibleRight));
  }, [gridFocused, cursor, cursorRow, rowH, syncKeyboard]);

  const handleGridKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const bar = barAt(bars, cursorStep, cursorMidi);
    switch (e.key) {
      case 'ArrowLeft': moveCursor(cursorStep - 1, cursorRow); break;
      case 'ArrowRight': moveCursor(cursorStep + 1, cursorRow); break;
      case 'ArrowUp': moveCursor(cursorStep, cursorRow - 1); break;
      case 'ArrowDown': moveCursor(cursorStep, cursorRow + 1); break;
      case 'Home': moveCursor(0, cursorRow); break;
      case 'End': moveCursor(length - 1, cursorRow); break;
      case ' ':
        void signalMusicIntent('chromatic_click');
        audition(cursorMidi);
        break;
      case 'Enter':
        if (e.shiftKey) {
          onSelectStep?.(bar ? bar.start : cursorStep);
        } else if (!readOnly && bar) {
          removeBar(bar);
        } else if (!readOnly && onToggleStep && canWrite(cursorMidi)) {
          const midi = snapToScale(cursorMidi, scale, writable.lo, writable.hi);
          void signalMusicIntent('chromatic_click');
          placeStep(cursorStep, midi, !!track.steps[cursorStep]);
          audition(midi);
          setCursor({ step: cursorStep, midi });
        }
        break;
      case 'Delete':
      case 'Backspace':
        // Only the addressed note: an empty cursor pitch erases nothing, and
        // the key never reaches a handler that deletes a track.
        if (!readOnly && bar) eraseBar(bar);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  };

  /** Keys: one tab stop; Up and Down walk the shown rows, Enter or Space plays. */
  const handleKeyColumnKeyDown = (e: ReactKeyboardEvent<HTMLButtonElement>, midi: number) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      e.stopPropagation();
      handleKeyDown(midi);
      return;
    }
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    e.preventDefault();
    e.stopPropagation();
    const row = Math.min(rows.length - 1, Math.max(0, indexOfMidi(midi) + (e.key === 'ArrowUp' ? -1 : 1)));
    const next = keycolRef.current?.querySelector<HTMLElement>(`[data-midi="${rows[row]}"]`);
    setCursor({ step: cursorStep, midi: rows[row] });
    next?.focus();
    next?.scrollIntoView?.({ block: 'nearest' });
  };

  // ---------------------------------------------------------------------------
  // Render
  // ---------------------------------------------------------------------------

  const hoverBar = hover ? barAt(bars, hover.step, hover.midi) : undefined;
  const hoverMidi = hover?.midi ?? null;
  const showHoverGhost = !!hover && !hoverBar && !readOnly && !dragging
    && canWrite(hover.midi) && isPitchInScale(hover.midi, scale);

  let pointer: CSSProperties['cursor'] = 'crosshair';
  if (pan) pointer = 'grab';
  else if (readOnly) pointer = 'default';
  else if (hoverBar) pointer = hover?.nearEdge ? 'ew-resize' : 'grab';

  let tipText = '';
  if (hover) {
    const below = !canWrite(hover.midi)
      ? ' · out of this track\'s reach'
      : hover.midi < range.minMidi ? ' · below the instrument' : '';
    tipText = hoverBar
      ? ` · ${hoverBar.len} ${hoverBar.len === 1 ? 'step' : 'steps'} · vol ${Math.round(noteLevel(hoverBar.vel) * 100)}%${below}`
      : ` · step ${hover.step + 1}${below}`;
  }
  const tipName = hover ? noteName(hoverBar ? hoverBar.midi : hover.midi) : '';

  const optLo = Math.max(MIDI_MIN, range.optimalMin ?? range.minMidi);
  const optHi = Math.min(MIDI_MAX, range.optimalMax ?? range.maxMidi);
  const hasBracket = optLo <= optHi;

  const loopStart = loopRegion ? Math.max(0, Math.min(loopRegion.start, loopRegion.end)) : 0;
  const loopEnd = loopRegion ? Math.max(loopRegion.start, loopRegion.end) : 0;

  const showSelected = selectedStep != null && selectedStep >= 0 && selectedStep < length;

  const rootClass = [
    'piano-roll-editor',
    detent === 'tall' && 'piano-roll-editor--tall',
    readOnly && 'piano-roll-editor--readonly',
    folded && 'piano-roll-editor--folded',
    pan && 'piano-roll-editor--pan',
    // Below 12px a row is an overview: labels hide, outlines stay.
    rowH < OVERVIEW_BELOW && 'piano-roll-editor--overview',
  ].filter(Boolean).join(' ');

  // The View controls. Commands are solid chips; the Fold choices are state
  // boxes, at most one on, and pressing the one that is on unfolds.
  const bestRange = hasBracket ? `${noteName(optLo)}\u2013${noteName(optHi)} best` : null;
  const insertPercent = Math.round(insertVolume * 100);
  const viewTools = (
    <>
    <label className="dock-tool-group roll-insert-volume">
      <span className="dock-tool-label">Insertion volume</span>
      <input
        type="range"
        className="dock-tool-slider"
        min={0}
        max={100}
        step={1}
        value={insertPercent}
        disabled={readOnly}
        onChange={event => setInsertVolume(Number(event.target.value) / 100)}
        aria-label="Insertion volume"
        aria-valuetext={`${insertPercent}%`}
        title="The volume a newly placed note takes"
      />
      <span className="dock-tool-readout roll-insert-readout">{insertPercent}%</span>
    </label>
    <div className="dock-tool-group roll-view-tools" role="group" aria-label="View">
      <span className="dock-tool-label" aria-hidden="true">View</span>
      <button
        type="button"
        className="dock-tool-button"
        onClick={() => frameView('fit', fold, false)}
        title="Fit the track and its shown ghosts in the roll"
      >
        Fit comparison
      </button>
      <div className="dock-tool-tray" role="group" aria-label="Zoom">
        <button
          type="button"
          className="dock-tool-button"
          onClick={() => zoomBy(-1)}
          disabled={rowH <= MIN_ROW_HEIGHT}
          aria-label="Zoom out"
          title="Zoom out"
        >
          <Minus size={16} aria-hidden="true" />
        </button>
        <button
          type="button"
          className="dock-tool-button"
          onClick={() => zoomBy(1)}
          disabled={rowH >= MAX_ROW_HEIGHT}
          aria-label="Zoom in"
          title="Zoom in"
        >
          <Add size={16} aria-hidden="true" />
        </button>
      </div>
      <span className="dock-tool-label" aria-hidden="true">Fold</span>
      <div className="dock-chips" role="group" aria-label="Fold">
        {(['scale', 'used'] as const).map(choice => (
          <button
            key={choice}
            type="button"
            className="dock-chip"
            aria-pressed={fold === choice}
            disabled={choice === 'used' && !hasUsedContent}
            onClick={() => chooseFold(choice)}
            title={choice === 'scale'
              ? 'Show only the rows of the session\'s scale'
              : hasUsedContent ? 'Show only the pitches in use' : 'No notes to fold to yet'}
          >
            {FOLD_LABEL[choice]}
          </button>
        ))}
      </div>
      <button
        type="button"
        className="dock-chip roll-pan-toggle"
        aria-pressed={pan}
        onClick={togglePan}
        title={pan ? 'Pan is on: a drag scrolls the roll. Switch off to draw' : 'Drag to scroll the roll instead of drawing'}
      >
        Pan
      </button>
      {bestRange && <span className="dock-tool-readout roll-best-range">{bestRange}</span>}
    </div>
    </>
  );

  const gridClass = [
    'grid',
    hover && 'hovering',
    hover && !hoverBar && 'empty',
    loopRegion && 'has-loop',
    showPlayhead && 'playing',
  ].filter(Boolean).join(' ');

  return (
    <div
      className={rootClass}
      role="group"
      aria-label={`Piano roll: ${track.name}`}
      style={{ '--pitch-row-height': `${rowH}px`, '--pre-row-h': `${rowH}px` } as CSSProperties}
    >
      {viewToolsSlot === undefined
        ? <div className="roll-inline-tools">{viewTools}</div>
        : viewToolsSlot && createPortal(viewTools, viewToolsSlot)}
      <div
        className="piano-roll-editor__left"
        ref={leftRef}
        onPointerDown={handleKeysPointerDown}
        onPointerMove={handleKeysPointerMove}
        onPointerUp={handleKeysPointerEnd}
        onPointerCancel={handleKeysPointerEnd}
      >
        <div className="range-rail" ref={railRef} style={{ height: gridHeight }}>
          {hasBracket && (
            <div
              className="bracket"
              style={{
                top: indexOfMidi(optHi) * rowH + 2,
                height: Math.max(1, (indexOfMidi(optLo) - indexOfMidi(optHi) + 1) * rowH - 4),
              }}
              title={`Best range for ${track.name}: ${noteName(optLo)} to ${noteName(optHi)}`}
            />
          )}
        </div>
        <div className="keycol" ref={keycolRef} style={{ height: gridHeight }}>
          {(folded ? rows : KEY_ORDER).map(midi => {
            // Unfolded, keys keep real piano proportions at every zoom. A fold
            // has no key proportions: each row is a full-width labelled bar.
            const { top, height } = folded
              ? { top: indexOfMidi(midi) * rowH, height: rowH }
              : keyGeometry(midi, rowH);
            const name = noteName(midi);
            const cls = [
              'key',
              folded && 'folded',
              rowClassList.get(midi),
              hoverMidi === midi && 'hover',
              pressedKey === midi && 'pressed',
            ].filter(Boolean).join(' ');
            return (
              <button
                key={midi}
                type="button"
                tabIndex={midi === cursorMidi ? 0 : -1}
                className={cls}
                style={{ top, height }}
                title={name}
                aria-label={`Play ${name}`}
                data-midi={midi}
                onPointerDown={() => handleKeyDown(midi)}
                onKeyDown={event => handleKeyColumnKeyDown(event, midi)}
              >
                <span className="lbl">{name}</span>
              </button>
            );
          })}
        </div>
      </div>

      <div className="dock-scroll" ref={scrollRef} onScroll={syncKeyboard}>
        <div className={gridClass} style={{ width: gridWidth, height: gridHeight }}>
          {rows.map((midi, i) => (
            <div key={midi} className={`row ${rowClassList.get(midi)}`} data-midi={midi} style={{ top: i * rowH, height: rowH }} />
          ))}
          <div className="lines">
            {columns.pageGaps.map(g => (
              <div key={`gap-${g.step}`} className="page-gap" data-step={g.step} style={{ left: g.left, width: GEOMETRY.pageGap }} />
            ))}
            {columns.lines.map(l => (
              <div key={l.step} className={`vline ${l.weight}`} data-step={l.step} style={{ left: l.left }} />
            ))}
          </div>
          {loopRegion && (
            <>
              <div className="loop-shade" style={{ left: 0, width: xOf(loopStart) }} />
              <div className="loop-shade" style={{ left: xOf(loopEnd) + CELL_W, right: 0 }} />
            </>
          )}
          {hover && (
            <>
              <div className="hl-row" style={{ top: yOf(hover.midi), height: rowH }} />
              <div className="hl-col" style={{ left: xOf(hover.step) }} />
            </>
          )}
          {showSelected && <div className="sel-col on" style={{ left: xOf(selectedStep) }} />}

          <div className="ghosts">
            {ghosts.map(g => g.bars.map((b, i) => (
              <div
                key={`${g.id}-${i}`}
                className={b.pass > 0 ? 'gnote repeat' : 'gnote'}
                data-ghost-track={g.id}
                title={`${g.name} · ${noteName(b.midi)}`}
                style={{
                  '--gc': g.color,
                  left: xOf(b.start),
                  width: spanWidth(b.start, b.len, GEOMETRY),
                  top: yOf(b.midi) + ghostInset,
                  height: ghostH,
                  borderRadius: Math.min(4, ghostH / 2),
                } as CSSProperties}
              />
            )))}
          </div>

          <div className="notes" key={track.id}>
            {bars.map(b => {
              const playing = showPlayhead && playingStep >= b.start && playingStep < b.start + b.len;
              const cls = [
                'note',
                playing && 'playing',
                dragging && dragging.kind !== 'paint' && dragging.start === b.start && 'dragging',
              ].filter(Boolean).join(' ');
              return (
                <div
                  key={b.start}
                  className={cls}
                  data-start={b.start}
                  data-len={b.len}
                  data-midi={b.midi}
                  style={{
                    '--note-velocity': noteLevel(b.vel),
                    left: xOf(b.start),
                    width: spanWidth(b.start, b.len, GEOMETRY),
                    top: yOf(b.midi) + barInset,
                    height: barH,
                    borderRadius: Math.min(4, barH / 2),
                  } as CSSProperties}
                >
                  {b.len >= 2 ? noteName(b.midi) : null}
                </div>
              );
            })}
          </div>

          {showHoverGhost && hover && (
            <div
              className="ghost"
              style={{ left: xOf(hover.step), top: yOf(hover.midi) + barInset, height: barH, borderRadius: Math.min(4, barH / 2) }}
            />
          )}

          {showPlayhead && (
            <>
              <div className="wash" style={{ left: xOf(playingStep) }} />
              <div className="playhead" style={{ left: xOf(playingStep) }} />
            </>
          )}

          {gridFocused && (
            <div
              ref={cursorRef}
              className="cursor-cell"
              data-testid="roll-cursor"
              data-step={cursorStep}
              data-midi={cursorMidi}
              style={{ left: xOf(cursorStep), top: cursorRow * rowH, height: rowH }}
            />
          )}

          <div
            className="hit"
            style={{ cursor: pointer }}
            tabIndex={0}
            role="group"
            aria-label={`Notes timeline: ${track.name}. Arrows move the cursor; Enter toggles a note; Shift+Enter edits the step; Delete erases; Space plays the pitch.`}
            onFocus={() => {
              setGridFocused(true);
              if (!cursor) setCursor({ step: cursorStep, midi: cursorMidi });
            }}
            onBlur={() => setGridFocused(false)}
            onKeyDown={handleGridKeyDown}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={handlePointerUp}
            onPointerCancel={handlePointerCancel}
            onLostPointerCapture={handleLostPointerCapture}
            onPointerLeave={handlePointerLeave}
          />

          {hover && (
            <div className="tip" style={{ left: xOf(hover.step) + GEOMETRY.stepPitch / 2, top: yOf(hover.midi) + rowH / 2 }}>
              <b>{tipName}</b>{tipText}
            </div>
          )}
        </div>
      </div>
    </div>
  );
});
