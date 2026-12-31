import { stableJson } from '../shared/stable-json';
import { captureGridEdits, hasPendingGrid, isCovered, newEditorId } from './operations';
/**
 * Session sync layer - handles saving/loading sessions from the API
 *
 * Phase 13A: Added request timeouts with AbortController
 * Phase 14: Added exponential backoff with jitter for retries
 */

import type { GridState, Track } from '../types';
import { logger } from '../utils/logger';
// Import Session types from canonical source (shared/state.ts)
import type { Session, SessionState } from '../shared/state';
import { DEFAULT_STEP_COUNT } from '../shared/constants';
import { normalizeSessionScale } from '../shared/scale-defaults';
import { normalizeSessionEffects } from '../shared/effects-defaults';

// Re-export for consumers that import from here
export type { Session, SessionState } from '../shared/state';

interface CreateSessionResponse {
  id: string;
  url: string;
}

interface RemixSessionResponse {
  id: string;
  remixedFrom: string;
  url: string;
}

interface PublishSessionResponse {
  id: string;
  immutable: boolean;
  url: string;
  sourceId: string;
}

const API_BASE = '/api/sessions';
const SAVE_DEBOUNCE_MS = 5000;

// Phase 13A: Request timeout configuration
const DEFAULT_TIMEOUT_MS = 10000; // 10 seconds for most operations
const SAVE_TIMEOUT_MS = 15000;    // 15 seconds for saves (may be larger payloads)

// Phase 14: Retry configuration with exponential backoff + jitter
const RETRY_BASE_DELAY_MS = 1000;   // Starting delay: 1 second
const RETRY_MAX_DELAY_MS = 30000;   // Cap at 30 seconds
const RETRY_JITTER = 0.25;          // ±25% jitter
const MAX_RETRIES = 3;              // Max retry attempts for transient errors
const RETRYABLE_STATUS_CODES = [408, 429, 500, 502, 503, 504]; // Status codes worth retrying

/**
 * Phase 14: Calculate retry delay with exponential backoff + jitter
 * Jitter prevents the "thundering herd" problem when server recovers
 */
function calculateRetryDelay(attempt: number, retryAfterSeconds?: number): number {
  // If server provided Retry-After, use it (with jitter)
  if (retryAfterSeconds !== undefined && retryAfterSeconds > 0) {
    const baseDelay = retryAfterSeconds * 1000;
    // Don't apply jitter if Retry-After is very long (quota reset)
    if (baseDelay > 60000) {
      return baseDelay;
    }
    const jitterRange = baseDelay * RETRY_JITTER;
    const jitter = (Math.random() * 2 - 1) * jitterRange;
    return Math.round(baseDelay + jitter);
  }

  // Exponential backoff: 1s, 2s, 4s, 8s, ... capped at 30s
  const exponentialDelay = Math.min(
    RETRY_BASE_DELAY_MS * Math.pow(2, attempt),
    RETRY_MAX_DELAY_MS
  );

  // Add jitter: ±25% randomization
  const jitterRange = exponentialDelay * RETRY_JITTER;
  const jitter = (Math.random() * 2 - 1) * jitterRange;

  return Math.round(exponentialDelay + jitter);
}

/**
 * Phase 14: Check if an error is retryable
 */
function isRetryableError(error: unknown): boolean {
  if (error instanceof Error) {
    // Network errors are retryable
    if (error.name === 'TypeError' && error.message.includes('fetch')) {
      return true;
    }
    // Timeout errors are retryable
    if (error.name === 'AbortError') {
      return true;
    }
  }
  return false;
}

/**
 * Phase 14: Parse Retry-After header (supports both seconds and HTTP-date)
 */
function parseRetryAfter(response: Response): number | undefined {
  const retryAfter = response.headers.get('Retry-After');
  if (!retryAfter) return undefined;

  // Try parsing as seconds
  const seconds = parseInt(retryAfter, 10);
  if (!isNaN(seconds)) {
    return seconds;
  }

  // Try parsing as HTTP-date
  const date = Date.parse(retryAfter);
  if (!isNaN(date)) {
    return Math.max(0, Math.ceil((date - Date.now()) / 1000));
  }

  return undefined;
}

/**
 * Phase 14: Sleep for a given duration
 */
function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Phase 13A: Fetch with timeout using AbortController
 * Phase 14: Added retry with exponential backoff + jitter
 * Prevents hung connections from blocking indefinitely
 */
async function fetchWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = DEFAULT_TIMEOUT_MS
): Promise<Response> {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), timeoutMs);

  try {
    const response = await fetch(url, {
      ...options,
      signal: controller.signal,
    });
    return response;
  } finally {
    clearTimeout(timeoutId);
  }
}

/**
 * Phase 14: Fetch with retry, timeout, and exponential backoff
 * Retries on transient errors (5xx, 429, network errors)
 * Respects Retry-After header from server
 */
async function fetchWithRetry(
  url: string,
  options: RequestInit = {},
  timeoutMs: number = DEFAULT_TIMEOUT_MS,
  maxRetries: number = MAX_RETRIES
): Promise<Response> {
  let lastError: Error | null = null;
  let lastResponse: Response | null = null;

  for (let attempt = 0; attempt <= maxRetries; attempt++) {
    try {
      const response = await fetchWithTimeout(url, options, timeoutMs);

      // Success or non-retryable error
      if (response.ok || !RETRYABLE_STATUS_CODES.includes(response.status)) {
        return response;
      }

      // Retryable status code - check if we should retry
      lastResponse = response;

      // Don't retry if this was the last attempt
      if (attempt >= maxRetries) {
        return response;
      }

      // Parse Retry-After header for backoff timing
      const retryAfterSeconds = parseRetryAfter(response);

      // For quota errors (503 with long Retry-After), don't retry
      if (response.status === 503 && retryAfterSeconds && retryAfterSeconds > 300) {
        logger.session.warn(`Quota exceeded, retry after ${retryAfterSeconds}s - not retrying`);
        return response;
      }

      const delay = calculateRetryDelay(attempt, retryAfterSeconds);
      logger.session.log(`Retrying ${options.method || 'GET'} ${url} in ${delay}ms (attempt ${attempt + 1}/${maxRetries}, status: ${response.status})`);
      await sleep(delay);

    } catch (error) {
      lastError = error instanceof Error ? error : new Error(String(error));

      // Don't retry if this was the last attempt
      if (attempt >= maxRetries) {
        throw lastError;
      }

      // Only retry on retryable errors
      if (!isRetryableError(error)) {
        throw lastError;
      }

      const delay = calculateRetryDelay(attempt);
      logger.session.log(`Retrying ${options.method || 'GET'} ${url} in ${delay}ms (attempt ${attempt + 1}/${maxRetries}, error: ${lastError.message})`);
      await sleep(delay);
    }
  }

  // Should not reach here, but just in case
  if (lastResponse) return lastResponse;
  throw lastError || new Error('Fetch failed after retries');
}

interface SaveView {
  seq: number;
  beforePending?: number;
}
interface PendingSessionSave {
  timeout?: ReturnType<typeof setTimeout>;
  stateJson: string;
  editIds: string[];
  writeId?: string;
  view?: SaveView;
  invalid?: boolean;
  result?: Promise<boolean>;
}

const views = new Map<string, SaveView>();
const pendingSessionSaves = new Map<string, PendingSessionSave>();
const writes = new Map<string, Promise<boolean>>();
const gridWrites = new Map<string, Set<PendingSessionSave>>();
const lastSavedStates = new Map<string, { body: string; seq?: number }>();
let currentSessionId: string | null = null;
let loadGeneration = 0;
let reading: string | undefined;

// Captures share a view only across our own serialized writes. A peer event or
// replacement snapshot creates a new object so an older body cannot borrow it.
export function observeRoomRevision(id: string, seq: number, snapshot = false): void {
  if (!Number.isSafeInteger(seq) || seq < 0) return;
  const view = views.get(id);
  if (snapshot) views.set(id, { seq });
  else if (view && seq === view.seq + 1) {
    views.set(id, hasPendingGrid(id) ? { seq, beforePending: view.beforePending ?? view.seq } : { seq });
  }
}

export function settleRoomRevision(id: string): void {
  const view = views.get(id);
  if (view?.beforePending !== undefined && !hasPendingGrid(id)) views.set(id, { seq: view.seq });
}

function capture(id: string, grid: GridState): PendingSessionSave {
  if (reading === id) {
    ++loadGeneration;
    reading = undefined;
  }
  const view = views.get(id);
  return {
    stateJson: stableJson(gridStateToSessionState(grid)),
    editIds: view ? captureGridEdits(id) : [],
    writeId: view ? newEditorId() : undefined,
    view: view?.beforePending === undefined ? view : { seq: view.beforePending },
  };
}

function gridStateToSessionState(state: GridState): SessionState {
  return {
    tracks: state.tracks,
    tempo: state.tempo,
    swing: state.swing,
    ...(state.effects ? { effects: state.effects } : {}),
    ...(state.scale ? { scale: state.scale } : {}),
    // `null` is an intentional persisted value: it clears an existing loop.
    // Only `undefined` means the caller does not own this optional field.
    ...(state.loopRegion !== undefined ? { loopRegion: state.loopRegion } : {}),
    version: 1,
  };
}

/**
 * Get session ID from URL path
 * Matches /s/{uuid}
 */
export function getSessionIdFromUrl(): string | null {
  const match = window.location.pathname.match(/^\/s\/([a-f0-9-]{36})$/);
  return match ? match[1] : null;
}

/**
 * Update URL to reflect current session
 */
export function updateUrlWithSession(sessionId: string): void {
  const newUrl = `/s/${sessionId}`;
  if (window.location.pathname !== newUrl) {
    window.history.pushState({ sessionId }, '', newUrl);
  }
}

/**
 * Create a new session
 * Phase 14: Uses retry with exponential backoff
 */
export async function createSession(
  initialState?: Partial<SessionState>,
  beforeSelect?: () => Promise<void>,
): Promise<Session> {
  const generation = ++loadGeneration;
  reading = undefined;
  const response = await fetchWithRetry(API_BASE, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ state: initialState }),
  });

  if (!response.ok) {
    throw new Error('Failed to create session');
  }

  const data = await response.json() as CreateSessionResponse;
  if (generation !== loadGeneration) throw new Error('Session selection superseded');

  // Load the full session to get timestamps
  const session = await loadSession(data.id, API_BASE, beforeSelect);
  if (!session) throw new Error('Session created but not found');

  return session;
}

/**
 * Load an existing session
 * Phase 14: Uses retry with exponential backoff
 */
export async function loadSession(
  sessionId: string,
  apiBase: string = API_BASE,
  beforeSelect?: () => Promise<void>,
): Promise<Session | null> {
  const generation = ++loadGeneration;
  reading = sessionId;
  try {
    const writing = writes.get(sessionId);
    if (writing) await writing;
    if (generation !== loadGeneration) return null;
    const response = await fetchWithRetry(`${apiBase}/${sessionId}`);
    if (generation !== loadGeneration) return null;

    if (response.status === 404) {
      return null;
    }

    if (!response.ok) {
      throw new Error('Failed to load session');
    }

    const session = await response.json() as Session;
    if (generation !== loadGeneration) return null;
    // A delayed New or Remix can span another local edit. Do not let the
    // destination own saves until the previous session has settled.
    if (beforeSelect) {
      await beforeSelect();
      if (generation !== loadGeneration) return null;
    }
    views.delete(sessionId);
    if (session.serverSeq !== undefined) observeRoomRevision(sessionId, session.serverSeq, true);
    session.state.scale = normalizeSessionScale(session.state.scale, 'legacy-session');
    currentSessionId = session.id;
    lastSavedStates.set(session.id, { body: stableJson(session.state), seq:session.serverSeq });

    return session;
  } finally {
    if (generation === loadGeneration) reading = undefined;
  }
}

/**
 * Persist a state to the destination captured when the save was requested.
 * Never resolve the destination through mutable currentSessionId here.
 */
async function persistSessionState(id: string, save: PendingSessionSave): Promise<boolean> {
  if (save.invalid) return false;
  const { stateJson, editIds, writeId, view } = save;
  const baseSeq = view?.seq;
  const known = lastSavedStates.get(id);
  if (!editIds.length && known?.body === stateJson && known.seq === baseSeq) return true;
  try {
    const response = await fetchWithRetry(
      `${API_BASE}/${id}`,
      {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          state: JSON.parse(stateJson),
          baseSeq,
          writeId,
          editIds: editIds.length ? editIds : undefined,
          envelopeV2: view ? true : undefined,
        }),
      },
      SAVE_TIMEOUT_MS,
    );
    if (!response.ok || save.invalid) return false;
    if (view && response.headers?.get('content-type')?.includes('application/json')) {
      const ack = (await response.json()) as { serverSeq?: number; writeId?: string; unchanged?: boolean };
      // A different writer could independently submit an identical grid.
      if (ack.serverSeq === view.seq + 1 && (!ack.unchanged || ack.writeId === writeId)) {
        view.seq = ack.serverSeq;
      }
    }
    lastSavedStates.set(id, { body: stateJson, seq: view?.seq });
    return true;
  } catch (error) {
    logger.session.error('Failed to save session:', error);
    return false;
  }
}

function enqueueWrite(id: string, write: () => Promise<boolean>): Promise<boolean> {
  const previous = writes.get(id);
  const queued = previous ? previous.then(write, write) : write();
  writes.set(id, queued);
  void queued.finally(() => {
    if (writes.get(id) === queued) writes.delete(id);
  });
  return queued;
}

function queueSessionStateSave(id: string, save: PendingSessionSave): Promise<boolean> {
  let active = gridWrites.get(id);
  if (!active) gridWrites.set(id, (active = new Set()));
  active.add(save);
  save.result = enqueueWrite(id, async () => {
    const saved = await persistSessionState(id, save);
    active.delete(save);
    if (!active.size) {
      gridWrites.delete(id);
      // A subsequent flush must see failed work, even if the timer fired.
      if (!saved && !save.invalid && !pendingSessionSaves.has(id)) pendingSessionSaves.set(id, save);
    }
    return saved;
  });
  return save.result;
}

export function saveSession(state: GridState): void {
  const id = currentSessionId;
  if (!id) return;
  discardPendingSessionSave(id);
  const save = capture(id, state);
  save.timeout = setTimeout(() => {
    if (pendingSessionSaves.get(id) !== save) return;
    pendingSessionSaves.delete(id);
    void queueSessionStateSave(id, save);
  }, SAVE_DEBOUNCE_MS);
  pendingSessionSaves.set(id, save);
}

export function discardPendingSessionSave(id: string): void {
  const save = pendingSessionSaves.get(id);
  if (save?.timeout) clearTimeout(save.timeout);
  pendingSessionSaves.delete(id);
}

// Rejection can leave the revision unchanged. Invalidate even a captured
// save queued behind an earlier write before applying the correction.
export function rejectGridEdit(id: string, editId: string): void {
  function contains(save?: PendingSessionSave) {
    return (
      save && isCovered(editId, save.editIds) && save.editIds.some((first) => isCovered(first, [editId]))
    );
  }
  if (contains(pendingSessionSaves.get(id))) discardPendingSessionSave(id);
  for (const save of gridWrites.get(id) ?? []) if (contains(save)) save.invalid = true;
}

export async function flushPendingSessionSave(sessionId?: string): Promise<boolean> {
  const ids =
    sessionId !== undefined ? [sessionId] : new Set([...writes.keys(), ...pendingSessionSaves.keys()]);
  const results = await Promise.all(
    Array.from(ids, async (id) => {
      const pending = pendingSessionSaves.get(id);
      if (!pending) {
        // A queued rename can succeed after the latest grid write failed.
        // Capture both outcomes now, without absorbing later keystrokes.
        const grid = Array.from(gridWrites.get(id) ?? []).at(-1)?.result;
        const [saved, last] = await Promise.all([grid, writes.get(id)]);
        return saved !== false && last !== false;
      }
      discardPendingSessionSave(id);
      return queueSessionStateSave(id, pending);
    }),
  );
  return results.every(Boolean);
}

export async function saveSessionNow(sessionId: string, state: GridState): Promise<boolean> {
  discardPendingSessionSave(sessionId);
  return queueSessionStateSave(sessionId, capture(sessionId, state));
}

/**
 * Remix a session (create a copy and switch to it)
 * Phase 14: Uses retry with exponential backoff
 */
export async function remixSession(
  sourceId: string,
  apiBase: string = API_BASE,
  beforeSelect?: () => Promise<void>,
): Promise<Session> {
  const generation = ++loadGeneration;
  reading = undefined;
  const response = await fetchWithRetry(`${apiBase}/${sourceId}/remix`, {
    method: 'POST',
  });

  if (!response.ok) {
    throw new Error('Failed to remix session');
  }

  const data = await response.json() as RemixSessionResponse;
  if (generation !== loadGeneration) throw new Error('Session selection superseded');

  // Load the full session
  const session = await loadSession(data.id, apiBase, beforeSelect);
  if (!session) throw new Error('Remixed session not found');

  return session;
}

/**
 * Send a copy (create a remix but don't switch to it)
 * Returns the URL of the new session for clipboard
 * Phase 14: Uses retry with exponential backoff
 */
export async function sendCopy(sourceId: string): Promise<string> {
  const response = await fetchWithRetry(`${API_BASE}/${sourceId}/remix`, {
    method: 'POST',
  });

  if (!response.ok) {
    throw new Error('Failed to create copy');
  }

  const data = await response.json() as RemixSessionResponse;
  return `${window.location.origin}/s/${data.id}`;
}

/**
 * Phase 21: Publish a session (make it immutable)
 *
 * Publishing creates a permanent, frozen snapshot that cannot be edited.
 * Returns the published session data including its URL.
 */
export async function publishSession(sessionId: string): Promise<PublishSessionResponse> {
  const response = await fetchWithRetry(`${API_BASE}/${sessionId}/publish`, {
    method: 'POST',
  });

  if (!response.ok) {
    throw new Error('Failed to publish session');
  }

  const data = await response.json() as PublishSessionResponse;
  return data;
}

/**
 * Update session name via REST API
 * Used as fallback when WebSocket is not connected (single-player mode)
 */
export function updateSessionNameViaApi(sessionId: string, name: string | null): Promise<boolean> {
  const view = views.get(sessionId);
  return enqueueWrite(sessionId, () => persistTitle(sessionId, name, view));
}

async function persistTitle(sessionId: string, name: string | null, view?: SaveView): Promise<boolean> {
  try {
    const response = await fetchWithRetry(
      `${API_BASE}/${sessionId}`,
      {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, baseSeq:view?.seq, editId:view ? 'N'+newEditorId()+'.1' : undefined }),
      }
    );

    if (!response.ok) {
      logger.session.error('Failed to update session name:', response.status);
      return false;
    }

    if (view && response.headers?.get('content-type')?.includes('application/json')) {
      const ack = await response.json() as {serverSeq?:number};
      if (ack.serverSeq === view.seq + 1) view.seq = ack.serverSeq;
    }
    return true;
  } catch (error) {
    logger.session.error('Failed to update session name:', error);
    return false;
  }
}

/**
 * Get current session ID
 */
export function getCurrentSessionId(): string | null {
  return currentSessionId;
}

/**
 * Normalize a track to ensure parameterLocks is always an array
 * and convert SessionTrack (optional fields) to Track (required fields).
 * API may return objects for parameterLocks when created via curl.
 */
function normalizeTrack(track: import('../shared/state').SessionTrack): Track {
  // If parameterLocks is an object (from API), convert to array
  let parameterLocks = track.parameterLocks;
  if (!Array.isArray(parameterLocks)) {
    // Convert object to sparse array
    const arr: (typeof track.parameterLocks[number])[] = [];
    const obj = parameterLocks as Record<string, typeof track.parameterLocks[number]>;
    for (const key of Object.keys(obj)) {
      const idx = parseInt(key, 10);
      if (!isNaN(idx)) {
        arr[idx] = obj[key];
      }
    }
    parameterLocks = arr;
  }

  return {
    ...track,
    parameterLocks,
    // Ensure required fields have defaults (converting SessionTrack -> Track)
    soloed: track.soloed ?? false,
    stepCount: track.stepCount ?? DEFAULT_STEP_COUNT,
    transpose: track.transpose ?? 0,
  };
}

/**
 * Convert session state to grid state
 *
 * Carries the collaborative fields as well as the core pattern. They are
 * written only over the WebSocket, but they are part of the persisted session
 * (see specs/SESSION-NOTATION.md), so a session opened over HTTP — single
 * player, or any load before the socket connects — must restore them too.
 */
export function sessionToGridState(session: Session): Partial<GridState> {
  // Defensive null checks for malformed session data
  if (!session.state) {
    return {};
  }

  return {
    tracks: session.state.tracks?.map(normalizeTrack) ?? [],
    tempo: session.state.tempo,
    swing: session.state.swing,
    effects: normalizeSessionEffects(session.state.effects, 'legacy-session'),
    scale: normalizeSessionScale(session.state.scale, 'legacy-session'),
    loopRegion: session.state.loopRegion ?? null,
  };
}
