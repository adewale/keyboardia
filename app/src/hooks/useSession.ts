/**
 * React hook for session persistence
 */

import { useEffect, useRef, useCallback, useMemo, useState } from 'react';
import type { GridState, LoadedSessionState } from '../types';
import { stableJson } from '../shared/stable-json';
import { gridReducer } from '../state/grid';
import type { Session } from '../shared/state';
import {
  getSessionIdFromUrl,
  loadSession,
  createSession,
  saveSession,
  saveSessionNow,
  flushPendingSessionSave,
  remixSession,
  sendCopy,
  publishSession,
  updateUrlWithSession,
  getCurrentSessionId,
  sessionToGridState,
  updateSessionNameViaApi,
} from '../sync/session';
import { sendSessionName, multiplayer } from '../sync/multiplayer';
import { useDebug } from '../debug/DebugContext';
import { logger } from '../utils/logger';
import { dispatchToastEvent } from '../utils/toastEvents';

export type SessionStatus = 'loading' | 'ready' | 'error' | 'saving' | 'not_found';

/**
 * Phase 13B: Session loading state machine
 *
 * Prevents race condition where auto-save could overwrite just-loaded state.
 *
 * State transitions:
 * - 'idle' → Initial state, no session loaded
 * - 'loading' → Fetching session from server
 * - 'applying' → Session loaded, waiting for React to apply state update
 * - 'ready' → State applied, auto-save enabled
 *
 * The key insight is that loadState() dispatches a reducer action, but React
 * doesn't immediately update the state. We need to wait for the state update
 * to propagate before enabling auto-save.
 */
type LoadingState = 'idle' | 'loading' | 'applying' | 'ready';

interface UseSessionResult {
  status: SessionStatus;
  sessionId: string | null;
  sessionName: string | null;
  renameSession: (name: string | null) => Promise<void>;
  remixedFrom: string | null;
  remixedFromName: string | null;
  remixCount: number;
  lastAccessedAt: number | null;
  isOrphaned: boolean;
  isPublished: boolean;
  setIsPublished: (value: boolean) => void;  // Phase 21: For WebSocket sync
  share: () => Promise<string>;
  sendCopy: () => Promise<string>;
  publish: () => Promise<string>;
  remix: () => Promise<string>;
  createNew: () => Promise<void>;
}

// 90 days in milliseconds
const ORPHAN_THRESHOLD_MS = 90 * 24 * 60 * 60 * 1000;
const MAX_TRANSITION_SAVE_ATTEMPTS = 3;

/**
 * A transition only needs to chase changes that are actually written to a
 * session. Playback position, selection, and other local-only GridState fields
 * must not keep Share/Publish/Remix/New waiting forever.
 */
type PersistedGridState = Pick<
  GridState,
  'tracks' | 'tempo' | 'swing' | 'effects' | 'scale' | 'loopRegion'
>;

function persistedStateSignature(state: PersistedGridState): string {
  return stableJson({
    tracks: state.tracks,
    tempo: state.tempo,
    swing: state.swing,
    effects: state.effects,
    scale: state.scale,
    // Preserve the serializer's distinction: undefined omits ownership,
    // whereas null is a persisted clear operation.
    loopRegion: state.loopRegion,
  });
}

export function useSession(
  state: GridState,
  loadState: (loaded: LoadedSessionState) => void,
  resetState: () => void
): UseSessionResult {
  const [status, setStatus] = useState<SessionStatus>('loading');
  const [sessionName, setSessionName] = useState<string | null>(null);
  const [remixedFrom, setRemixedFrom] = useState<string | null>(null);
  const [remixedFromName, setRemixedFromName] = useState<string | null>(null);
  const [remixCount, setRemixCount] = useState<number>(0);
  const [lastAccessedAt, setLastAccessedAt] = useState<number | null>(null);
  const [isOrphanedState, setIsOrphanedState] = useState<boolean>(false);
  const [isPublished, setIsPublished] = useState<boolean>(false);
  const initializedRef = useRef(false);
  const lastStateRef = useRef<string>('');
  const latestStateRef = useRef(state);
  const selectionRef = useRef(0);
  const stateRevisionRef = useRef(0);
  latestStateRef.current = state;
  const currentPersistedStateSignature = useMemo(
    () => persistedStateSignature({
      tracks: state.tracks,
      tempo: state.tempo,
      swing: state.swing,
      effects: state.effects,
      scale: state.scale,
      loopRegion: state.loopRegion,
    }),
    [state.tracks, state.tempo, state.swing, state.effects, state.scale, state.loopRegion],
  );
  const persistedStateSignatureRef = useRef(currentPersistedStateSignature);
  if (persistedStateSignatureRef.current !== currentPersistedStateSignature) {
    persistedStateSignatureRef.current = currentPersistedStateSignature;
    stateRevisionRef.current += 1;
  }

  // Phase 13B: Loading state machine to prevent race condition
  const loadingStateRef = useRef<LoadingState>('idle');
  // Store the expected state hash after load to verify state was applied
  const expectedStateHashRef = useRef<string | null>(null);

  // Debug logging
  const { isDebugMode, logState, logError, setSessionInfo } = useDebug();

  // Compare the shape React actually installs. The reducer pads short tracks,
  // adds defaults and preserves each listener's mix when track IDs match.
  const hydrate = useCallback((session: Session) => {
    const { tracks, tempo, swing, effects, scale, loopRegion } = sessionToGridState(session);
    if (!tracks || tempo === undefined || swing === undefined) {
      loadingStateRef.current = 'ready';
      return;
    }
    const loaded = { tracks, tempo, swing, effects, scale, loopRegion: loopRegion ?? null };
    const applied = gridReducer(latestStateRef.current, { type: 'LOAD_STATE', ...loaded });
    expectedStateHashRef.current = persistedStateSignature(applied);
    loadingStateRef.current = 'applying';
    loadState(loaded);
  }, [loadState]);

  // Initialize session on mount
  useEffect(() => {
    if (initializedRef.current) return;
    initializedRef.current = true;

    async function init() {
      try {
        loadingStateRef.current = 'loading';
        const urlSessionId = getSessionIdFromUrl();

        if (urlSessionId) {
          // Try to load existing session from URL
          if (isDebugMode) logState({ action: 'loading', sessionId: urlSessionId });

          const session = await loadSession(urlSessionId);
          if (session) {
            hydrate(session);
            setSessionName(session.name ?? null);
            setRemixedFrom(session.remixedFrom);
            setRemixedFromName(session.remixedFromName ?? null);
            setRemixCount(session.remixCount ?? 0);
            setLastAccessedAt(session.lastAccessedAt ?? null);
            setIsPublished(session.immutable ?? false);
            setStatus('ready');

            // Update debug info
            setSessionInfo(session.id, {
              trackCount: session.state.tracks.length,
              tempo: session.state.tempo,
              swing: session.state.swing,
            });
            if (isDebugMode) logState({ action: 'loaded', trackCount: session.state.tracks.length });
            return;
          }
          // Session not found - show error, don't auto-create
          if (isDebugMode) logError('Session not found', { sessionId: urlSessionId });
          loadingStateRef.current = 'idle';
          setStatus('not_found');
          return;
        }

        // No session in URL - create new empty session
        if (isDebugMode) logState({ action: 'creating', tracks: 0 });

        const session = await createSession({
          tracks: [],
          tempo: 120,
          swing: 0,
          version: 1,
        });
        resetState();
        hydrate(session);
        updateUrlWithSession(session.id);
        setStatus('ready');

        // Update debug info
        setSessionInfo(session.id, { trackCount: 0, tempo: 120, swing: 0 });
        if (isDebugMode) logState({ action: 'created', sessionId: session.id });
      } catch (error) {
        logger.session.error('Failed to initialize session:', error);
        if (isDebugMode) logError('Failed to initialize session', error);
        loadingStateRef.current = 'idle';
        setStatus('error');
      }
    }

    init();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Intentional: init only on mount, deps are stable
  }, []);

  // Update debug info when state changes
  useEffect(() => {
    if (status === 'ready') {
      setSessionInfo(getCurrentSessionId(), {
        trackCount: state.tracks.length,
        tempo: state.tempo,
        swing: state.swing,
      });
    }
  }, [state.tracks.length, state.tempo, state.swing, status, setSessionInfo]);

  // Calculate orphaned status when lastAccessedAt changes (pure: Date.now() only in effect)
  useEffect(() => {
    if (lastAccessedAt === null) {
      setIsOrphanedState(false);
    } else {
      setIsOrphanedState((Date.now() - lastAccessedAt) >= ORPHAN_THRESHOLD_MS);
    }
  }, [lastAccessedAt]);

  // Auto-save on state changes (debounced in saveSession)
  // Phase 13B: Use state machine to prevent race condition
  useEffect(() => {
    if (status !== 'ready') return;

    const stateJson = state.loopRegion === undefined
      ? persistedStateSignature({ ...state, loopRegion: null })
      : currentPersistedStateSignature;

    // Phase 13B: Handle 'applying' state - verify loaded state was applied
    if (loadingStateRef.current === 'applying') {
      if (stateJson === expectedStateHashRef.current) {
        // State was successfully applied, transition to ready
        loadingStateRef.current = 'ready';
        lastStateRef.current = stateJson;
        expectedStateHashRef.current = null;
        logger.session.log('State machine: applying → ready');
      }
      // Don't save yet - either state hasn't propagated or we just confirmed it
      return;
    }

    // Only allow saves when state machine is in 'ready' state
    if (loadingStateRef.current !== 'ready') {
      return;
    }

    // Skip if state hasn't changed
    if (stateJson === lastStateRef.current) return;
    lastStateRef.current = stateJson;

    // Debounced save (state object reference changes with each update but we only care about specific fields)
    saveSession(state);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- Intentional: only trigger on specific state fields
  }, [state.tracks, state.tempo, state.swing, state.effects, state.scale, state.loopRegion, status]);

  // Rename the current session (synced to other players via WebSocket)
  // Falls back to REST API when WebSocket is not connected (single-player mode)
  const renameSession = useCallback(async (name: string | null): Promise<void> => {
    const sessionId = getCurrentSessionId();
    if (!sessionId) {
      throw new Error('No active session');
    }

    const sanitizedName = name ? name.trim().slice(0, 100) || null : null;

    // Check if WebSocket is connected
    const isConnected = multiplayer.isConnected();

    if (isConnected) {
      // Send via WebSocket to sync with other players
      // This triggers set_session_name → server updates KV → broadcasts session_name_changed
      sendSessionName(sanitizedName ?? '');
    } else {
      // Fall back to REST API when disconnected (single-player mode)
      // This persists the name to KV storage without WebSocket sync
      if (!await updateSessionNameViaApi(sessionId, sanitizedName)) throw new Error('Session name could not be saved');
      if (getCurrentSessionId() !== sessionId) return;
    }

    // Update local state optimistically
    setSessionName(sanitizedName);
  }, []);

  // Subscribe to session name changes from other players
  useEffect(() => {
    const unsubscribe = multiplayer.subscribe((state) => {
      // Only update if we have a session name from multiplayer
      if (state.sessionName !== undefined) {
        setSessionName(state.sessionName);
      }
    });
    return unsubscribe;
  }, []);

  const persistBeforeTransition = useCallback(async (
    sessionId: string | null, checkSelection?: () => void,
  ): Promise<void> => {
    const flushed = await flushPendingSessionSave(sessionId ?? undefined);
    checkSelection?.();
    if (!flushed) throw new Error('Could not flush the current session before continuing');
    // Missing and published sessions have no editable destination to save.
    if (!sessionId || isPublished) return;
    // Save until one request spans a stable revision. This includes edits made
    // during either the flush or an immediate save, not merely the state from
    // the render in which the transition was clicked.
    for (let attempt = 0; attempt < MAX_TRANSITION_SAVE_ATTEMPTS; attempt += 1) {
      const revision = stateRevisionRef.current;
      const saved = await saveSessionNow(sessionId, latestStateRef.current);
      checkSelection?.();
      if (!saved) throw new Error('Could not save the current session before continuing');
      if (revision === stateRevisionRef.current) return;
    }
    throw new Error('The session kept changing while preparing this action. Please try again.');
  }, [isPublished]);

  // Sharing is also a persistence boundary: a recipient can open the URL
  // immediately, before the normal five-second debounce fires.
  const share = useCallback(async (): Promise<string> => {
    const sessionId = getCurrentSessionId();
    if (!sessionId) throw new Error('No active session');
    await persistBeforeTransition(sessionId);
    return `${window.location.origin}/s/${sessionId}`;
  }, [persistBeforeTransition]);

  // Send a copy (create remix, copy URL, stay here)
  const handleSendCopy = useCallback(async (): Promise<string> => {
    const sessionId = getCurrentSessionId();
    if (!sessionId) {
      throw new Error('No active session');
    }
    await persistBeforeTransition(sessionId);
    return sendCopy(sessionId);
  }, [persistBeforeTransition]);

  // Phase 21: Publish current session (creates immutable copy)
  // Per spec: User stays on their editable session, gets URL to published copy
  const handlePublish = useCallback(async (): Promise<string> => {
    const sessionId = getCurrentSessionId();
    if (!sessionId) {
      throw new Error('No active session');
    }

    await persistBeforeTransition(sessionId);
    const result = await publishSession(sessionId);
    // Note: We do NOT set isPublished(true) here!
    // The user stays on their original editable session.
    // isPublished only becomes true when loading a session that has immutable: true.
    return `${window.location.origin}${result.url}`;
  }, [persistBeforeTransition]);

  // Keep the source ready while switching. Moving it out of 'ready' would
  // disconnect the room and discard unconfirmed edits. App's action latch
  // disables competing switches while the source continues accepting edits.
  const prepareSwitch = useCallback(async (source: string | null, selection: number) => {
    function checkSelection() {
      if (selection !== selectionRef.current || source !== getCurrentSessionId()) {
        throw new Error('Session selection superseded');
      }
    }
    await persistBeforeTransition(source, checkSelection);
    const savedRevision = stateRevisionRef.current;
    return async () => {
      checkSelection();
      if (stateRevisionRef.current !== savedRevision) await persistBeforeTransition(source, checkSelection);
    };
  }, [persistBeforeTransition]);

  const recoverSwitch = useCallback((source: string | null, selection: number) => {
    // A late rejection must not replace the winning selection with an error.
    if (selection !== selectionRef.current || source !== getCurrentSessionId()) return;
    if (!source) {
      setStatus('error');
      return;
    }
    setStatus('ready');
    dispatchToastEvent('Could not switch sessions. You’re still in the original session.');
  }, []);

  // Remix current session (create a copy and navigate to it)
  const handleRemix = useCallback(async (): Promise<string> => {
    const sessionId = getCurrentSessionId();
    if (!sessionId) {
      throw new Error('No active session');
    }

    const selection = ++selectionRef.current;
    try {
      const beforeSelect = await prepareSwitch(sessionId, selection);
      const remixed = await remixSession(sessionId, undefined, beforeSelect);
      hydrate(remixed);
      setSessionName(remixed.name ?? null);
      updateUrlWithSession(remixed.id);
      setRemixedFrom(sessionId);
      setRemixedFromName(remixed.remixedFromName ?? null);
      setRemixCount(0);
      setLastAccessedAt(Date.now());
      setIsPublished(false);  // Remixes are always editable
      setStatus('ready');
      return `${window.location.origin}/s/${remixed.id}`;
    } catch (error) {
      recoverSwitch(sessionId, selection);
      throw error;
    }
  }, [hydrate, prepareSwitch, recoverSwitch]);

  // Create a new empty session (used from not_found state or New button)
  const createNew = useCallback(async (): Promise<void> => {
    const sourceSessionId = getCurrentSessionId();
    const selection = ++selectionRef.current;
    if (!sourceSessionId) setStatus('loading');
    try {
      const beforeSelect = await prepareSwitch(sourceSessionId, selection);

      // Create empty session on server (no tracks, default tempo/swing)
      const session = await createSession({
        tracks: [],
        tempo: 120,
        swing: 0,
        version: 1,
      }, beforeSelect);
      resetState();
      hydrate(session);
      updateUrlWithSession(session.id);
      setSessionName(null);  // Reset session name to empty (fix: was missing)
      setRemixedFrom(null);
      setRemixedFromName(null);
      setRemixCount(0);
      setLastAccessedAt(Date.now());
      setIsPublished(false);  // New sessions are always editable
      setStatus('ready');
    } catch (error) {
      logger.session.error('Failed to create session:', error);
      recoverSwitch(sourceSessionId, selection);
    }
  }, [hydrate, prepareSwitch, recoverSwitch, resetState]);

  // Flush captured writes on teardown. The write retains its original session
  // ID, so cleanup can never target a later session.
  useEffect(() => () => {
    void flushPendingSessionSave();
  }, []);

  return {
    status,
    sessionId: getCurrentSessionId(),
    sessionName,
    renameSession,
    remixedFrom,
    remixedFromName,
    remixCount,
    lastAccessedAt,
    isOrphaned: isOrphanedState,
    isPublished,
    setIsPublished,  // Phase 21: For WebSocket sync
    share,
    sendCopy: handleSendCopy,
    publish: handlePublish,
    remix: handleRemix,
    createNew,
  };
}
