// @vitest-environment jsdom
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import { useReducer } from 'react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import traces from '../../../specs/formal/app-traces.json';
import { DEFAULT_EFFECTS_STATE } from '../shared/effects-defaults';
import { LEGACY_MISSING_SCALE_STATE } from '../shared/scale-defaults';
import { gridReducer } from '../state/grid';
import { flushPendingSessionSave, getCurrentSessionId } from '../sync/session';
import type { GridState, LoadedSessionState } from '../types';
import { useSession } from './useSession';
import { useMultiplayer, useMultiplayerDispatch } from './useMultiplayer';
import { ControlledWebSocket, snapshot } from '../test/ControlledWebSocket';

vi.mock('../debug/DebugContext', () => ({
  useDebug: () => ({ isDebugMode: false, setSessionInfo: vi.fn() }),
}));

const source = '11111111-1111-4111-8111-111111111111';
const destination = '22222222-2222-4222-8222-222222222222';
const initial: GridState = { tracks: [], tempo: 120, swing: 0, currentStep: -1, isPlaying: false };
const requests = vi.fn<typeof fetch>();
const writes = () => requests.mock.calls.filter(([, init]) => init?.method === 'PUT')
  .map(([url, init]) => ({ url, tempo: JSON.parse(String(init?.body)).state.tempo as number }));
const session = (id: string, tempo: number, tracks: unknown[] = []) =>
  Response.json({ id, serverSeq: 0, state: {
    tracks, tempo, swing: 0, version: 1,
    effects: DEFAULT_EFFECTS_STATE, scale: LEGACY_MISSING_SCALE_STATE, loopRegion: null,
  } });

function pendingResponse() {
  let resolve!: (value: Response) => void;
  const promise = new Promise<Response>(done => { resolve = done; });
  return { promise, resolve };
}

function useEditor(onLoad?: (grid: LoadedSessionState) => void) {
  const [state, dispatch] = useReducer(gridReducer, initial);
  const apply = (grid: LoadedSessionState) => dispatch({ type: 'LOAD_STATE', ...grid });
  const actions = useSession(state, onLoad ?? apply, () => dispatch({ type: 'RESET_STATE' }));
  return { state, actions, apply, dispatch, edit: (tempo: number) => dispatch({ type: 'SET_TEMPO', tempo }) };
}

beforeEach(() => {
  window.history.replaceState({}, '', '/s/' + source);
  vi.stubGlobal('fetch', requests.mockReset().mockImplementation(async () => Response.json({ serverSeq: 1 })));
});
afterEach(async () => {
  cleanup();
  await flushPendingSessionSave();
  vi.unstubAllGlobals();
});

it('keeps saves closed until the reducer applies the legacy grid and then saves the first edit', async () => {
  // A short track without pan is padded and normalized by the real reducer.
  const get = pendingResponse();
  requests.mockReturnValueOnce(get.promise);
  const load = vi.fn<(grid: LoadedSessionState) => void>();
  const outgoing = () => writes().map(({ url, tempo }) =>
    [url === '/api/sessions/' + source ? 1 : 0, tempo === 101 ? 1 : 0]);
  const trace: unknown[] = [{ state: { grid: initial.tracks.length, outgoing: outgoing() } }];
  const { result } = renderHook(() => useEditor(load));
  trace.push({ action: 'Navigate', state: { phase: result.current.actions.status, target: requests.mock.calls.length } });
  get.resolve(session(source, 100, [{
    id: 'a', name: 'Kick', sampleId: 'kick', steps: [true], parameterLocks: [null], volume: 1, muted: false,
  }]));
  await waitFor(() => expect(load).toHaveBeenCalledOnce());
  await flushPendingSessionSave();
  trace.push({ action: 'Resolve', params: [1], state: { grid: result.current.state.tracks.length, outgoing: outgoing() } });
  act(() => result.current.apply(load.mock.calls[0][0]));
  await flushPendingSessionSave();
  trace.push({ action: 'Apply', state: { grid: result.current.state.tracks.length, outgoing: outgoing() } });
  act(() => result.current.edit(101));
  await flushPendingSessionSave();
  trace.push({ action: 'Save', state: { grid: result.current.state.tracks.length, outgoing: outgoing() } });
  expect(trace).toEqual(traces.SessionLoad);
});

it('saves edits in a newly created room after hydration', async () => {
  requests.mockResolvedValueOnce(session(source, 100));
  const { result } = renderHook(() => useEditor());
  await waitFor(() => expect(result.current.state.tempo).toBe(100));
  requests.mockResolvedValueOnce(Response.json({ id: destination })).mockResolvedValueOnce(session(destination, 120));
  await act(async () => result.current.actions.createNew());
  expect(result.current.actions.sessionId).toBe(destination);
  act(() => result.current.edit(135));
  await flushPendingSessionSave();
  expect(writes().at(-1)).toEqual({ url: '/api/sessions/' + destination, tempo: 135 });
});

it.each(['new', 'remix'])('persists late edits to the source before switching via %s', async kind => {
  const post = pendingResponse();
  const lateSave = pendingResponse();
  requests.mockResolvedValueOnce(session(source, 100));
  const { result } = renderHook(() => useEditor());
  await waitFor(() => expect(result.current.state.tempo).toBe(100));
  const local = () => result.current.state.tempo - 100;
  const trace: unknown[] = [{ state: { local: local(), saved: writes().length } }];
  requests.mockReturnValueOnce(post.promise).mockResolvedValueOnce(session(destination, 120))
    .mockReturnValueOnce(lateSave.promise);

  let switchRoom!: Promise<unknown>;
  act(() => { switchRoom = kind === 'new' ? result.current.actions.createNew() : result.current.actions.remix(); });
  await waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
  trace.push({ action: 'Begin', state: { capture: local() } });
  trace.push({ action: 'Reply', params: [true], state: {
    request: requests.mock.calls[1][1]?.method === 'POST' ? 'switching' : 'saving',
  } });
  act(() => result.current.edit(101));
  trace.push({ action: 'Edit', state: { local: local() } });
  await act(async () => { post.resolve(Response.json({ id: destination })); });
  const beforeSwitch = writes();
  const switched = () => getCurrentSessionId() === destination;
  trace.push({ action: 'ResolveSwitch', state: { switched: switched(), capture: beforeSwitch[0]?.tempo - 100 } });
  await act(async () => {
    lateSave.resolve(Response.json({ serverSeq: 1 }));
    await switchRoom;
  });
  expect(beforeSwitch).toEqual([{ url: '/api/sessions/' + source, tempo: 101 }]);
  trace.push({ action: 'Reply', params: [true], state: { saved: writes()[0].tempo - 100 } });
  trace.push({ action: 'ResolveSwitch', state: { switched: switched() } });
  expect(trace).toEqual(traces.EditorHandoff);
  expect(result.current.state.tempo).toBe(120);
  await flushPendingSessionSave();
  expect(writes()).toHaveLength(1);
});

it.each(['new', 'remix'])('keeps the source editable and reports a failed %s', async kind => {
  requests.mockResolvedValueOnce(session(source, 100));
  const { result } = renderHook(() => useEditor());
  await waitFor(() => expect(result.current.state.tempo).toBe(100));
  const toast = vi.fn();
  window.addEventListener('show-toast', toast);
  try {
    requests.mockResolvedValueOnce(new Response(null, { status: 400 }));
    await act(async () => {
      if (kind === 'new') await result.current.actions.createNew();
      else await expect(result.current.actions.remix()).rejects.toThrow();
    });
    expect(result.current.state.tempo).toBe(100);
    expect(getCurrentSessionId()).toBe(source);
    expect(result.current.actions.status).toBe('ready');
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      detail: { type: 'error', message: expect.stringContaining('original session') },
    }));
    act(() => result.current.edit(115));
    await flushPendingSessionSave();
    expect(writes()).toEqual([{ url: '/api/sessions/' + source, tempo: 115 }]);
  } finally {
    window.removeEventListener('show-toast', toast);
  }
});

it('retains the winning selection and its edit when an older New response arrives', async () => {
  const post = pendingResponse();
  requests.mockResolvedValueOnce(session(source, 100));
  const { result } = renderHook(() => useEditor());
  await waitFor(() => expect(result.current.state.tempo).toBe(100));
  requests.mockReturnValueOnce(post.promise).mockResolvedValueOnce(Response.json({ id: destination }))
    .mockResolvedValueOnce(session(destination, 120));
  let creating!: Promise<void>;
  act(() => { creating = result.current.actions.createNew(); });
  await waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
  await act(async () => { await result.current.actions.remix(); });
  act(() => result.current.edit(117));
  await act(async () => {
    post.resolve(Response.json({ id: '33333333-3333-4333-8333-333333333333' }));
    await creating;
  });
  expect(result.current.actions.status).toBe('ready');
  expect(result.current.state.tempo).toBe(117);
  expect(getCurrentSessionId()).toBe(destination);
  expect(window.location.pathname).toBe('/s/' + destination);
  await flushPendingSessionSave();
  expect(writes()).toEqual([{ url: '/api/sessions/' + destination, tempo: 117 }]);
});

it('persists edits made during the initial flush before requesting the remix', async () => {
  const first = pendingResponse();
  requests.mockResolvedValueOnce(session(source, 100));
  const { result } = renderHook(() => useEditor());
  await waitFor(() => expect(result.current.state.tempo).toBe(100));
  requests.mockReturnValueOnce(first.promise).mockResolvedValueOnce(Response.json({ serverSeq: 2 }))
    .mockResolvedValueOnce(Response.json({ id: destination })).mockResolvedValueOnce(session(destination, 102));
  act(() => result.current.edit(101));
  let remixing!: Promise<string>;
  act(() => { remixing = result.current.actions.remix(); });
  act(() => result.current.edit(102));
  await act(async () => {
    first.resolve(Response.json({ serverSeq: 1 }));
    await remixing;
  });
  expect(requests.mock.calls.map(([, init]) => init?.method ?? 'GET')).toEqual(['GET', 'PUT', 'PUT', 'POST', 'GET']);
  expect(writes()).toEqual([101, 102].map(tempo => ({ url: '/api/sessions/' + source, tempo })));
  expect(result.current.state.tempo).toBe(102);
});

it('aborts the switch if a late edit to the source cannot be saved', async () => {
  const post = pendingResponse();
  requests.mockResolvedValueOnce(session(source, 100));
  const { result } = renderHook(() => useEditor());
  await waitFor(() => expect(result.current.state.tempo).toBe(100));
  requests.mockReturnValueOnce(post.promise).mockResolvedValueOnce(session(destination, 120))
    .mockResolvedValueOnce(new Response(null, { status: 409 }));
  let creating!: Promise<void>;
  act(() => { creating = result.current.actions.createNew(); });
  await waitFor(() => expect(requests).toHaveBeenCalledTimes(2));
  act(() => result.current.edit(101));
  await act(async () => {
    post.resolve(Response.json({ id: destination }));
    await creating;
  });
  expect(getCurrentSessionId()).toBe(source);
  expect(result.current.state.tempo).toBe(101);
  expect(window.location.pathname).toBe('/s/' + source);
});

// Match App's eligibility and editing path. A temporary non-ready status
// disconnects the socket, which retires the unconfirmed operations.
function useConnectedEditor() {
  const editor = useEditor();
  const { sessionId, status } = editor.actions;
  const room = useMultiplayer(sessionId, editor.dispatch, status === 'ready');
  const publish = useMultiplayerDispatch(editor.dispatch, room.isConnected);
  return { ...editor, edit: (tempo: number) => publish({ type: 'SET_TEMPO', tempo }) };
}

it.each(['new', 'remix'])('retains unconfirmed edits through a failed %s and a stale snapshot', async kind => {
  const sockets: ControlledWebSocket[] = [];
  vi.stubGlobal('WebSocket', class extends ControlledWebSocket {
    static CONNECTING = 0;
    static OPEN = 1;
    static CLOSING = 2;
    static CLOSED = 3;
    constructor(url: string) {
      super(url);
      sockets.push(this);
    }
  });
  const saving = pendingResponse();
  requests.mockResolvedValueOnce(session(source, 100)).mockReturnValueOnce(saving.promise);
  const { result } = renderHook(useConnectedEditor);
  await waitFor(() => expect(sockets).toHaveLength(1));
  const grant = () => ({ ...snapshot(100), resolvedEditIds: [] });
  act(() => {
    sockets[0].open();
    sockets[0].receive(grant());
  });
  act(() => result.current.edit(101));
  let switching!: Promise<unknown>;
  act(() => {
    switching = kind === 'new' ? result.current.actions.createNew() : result.current.actions.remix().catch(() => null);
  });
  act(() => result.current.edit(102));
  await act(async () => {
    saving.resolve(new Response(null, { status: 409 }));
    await switching;
  });
  const current = sockets.at(-1)!;
  act(() => {
    if (current.readyState === WebSocket.CONNECTING) current.open();
    current.receive(grant());
  });
  expect(result.current.state.tempo).toBe(102);
  expect(result.current.actions.sessionId).toBe(source);
  expect(sockets).toHaveLength(1);
  const edits = current.sent.map(body => JSON.parse(body)).filter(msg => msg.type === 'set_tempo');
  expect(edits.map(msg => msg.tempo)).toEqual([101, 102]);
});
